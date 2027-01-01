import { describe, expect, it } from 'vitest';

import { finish } from '../../../packages/core/src/game.ts';
import { addBot, deal } from '../../../packages/core/src/table.ts';
import { isStale, presence, STALE_AFTER_MS } from '../src/presence.ts';
import {
  joinRoom,
  KEEP_TRYING_MS,
  newRoom,
  readRoom,
  removeBotFromRoom,
  seatAfterRemoving,
  seatOf,
  unkeptGames,
  withAccount,
  withFinishedGame,
  withoutGame,
  withoutGivenUp,
  type Room,
} from '../src/room.ts';

function sat(room: Room, token: string, name: string): Room {
  const joined = joinRoom(room, token, name);
  if (!joined.ok) throw new Error(`refused: ${JSON.stringify(joined.refusal)}`);
  return joined.value.room;
}

describe('the room', () => {
  it('starts empty when nothing is stored', () => {
    expect(readRoom(undefined)).toEqual(newRoom());
    expect(readRoom(null)).toEqual(newRoom());
  });

  it('gives each seat its own token, and knows a seat only by it', () => {
    const room = sat(sat(newRoom(), 't-nora', 'Nora'), 't-kit', 'Kit');
    expect(seatOf(room, 't-nora')).toBe(0);
    expect(seatOf(room, 't-kit')).toBe(1);
    expect(seatOf(room, 't-nobody')).toBeNull();
    expect(seatOf(room, '')).toBeNull();
    expect(seatOf(room, null)).toBeNull();
  });

  it('passes on the core refusing a seat, and gives out no token for it', () => {
    let room = newRoom();
    for (const name of ['A', 'B', 'C', 'D']) room = sat(room, `t-${name}`, name);
    const fifth = joinRoom(room, 't-E', 'E');
    expect(fifth.ok).toBe(false);
    expect(seatOf(room, 't-E')).toBeNull();
  });

  it('reads back exactly what it stored', () => {
    const room = sat(newRoom(), 't-nora', 'Nora');
    expect(readRoom(JSON.stringify(room))).toEqual(room);
  });

  it('reads a room stored before the stall was kept (KUB-37) as one with none', () => {
    const room = sat(newRoom(), 't-nora', 'Nora');
    const before = { table: room.table, tokens: room.tokens };
    expect(readRoom(JSON.stringify(before))).toEqual({ ...room, stall: null });
  });

  it('keeps a bot’s seat with no token, between friends’ seats, and reads it back (KUB-36)', () => {
    const nora = sat(newRoom(), 't-nora', 'Nora');
    const withBot = addBot(nora.table, 0, 'medium', 'Erik');
    if (!withBot.ok) throw new Error('no bot');
    const room = sat({ ...nora, table: withBot.value }, 't-kit', 'Kit');
    expect(room.tokens).toEqual(['t-nora', null, 't-kit']);
    expect(seatOf(room, 't-kit')).toBe(2);
    expect(readRoom(JSON.stringify(room))).toEqual(room);
    // A room stored before bots could sit has none.
    const before = { table: { phase: 'seating', names: ['Nora'] }, tokens: nora.tokens };
    expect(readRoom(JSON.stringify(before))).toEqual(nora);
  });

  it('moves every token after a bot taken off up with its seat (KUB-54)', () => {
    const nora = sat(newRoom(), 't-nora', 'Nora');
    const withBot = addBot(nora.table, 0, 'medium', 'Erik');
    if (!withBot.ok) throw new Error('no bot');
    const room = sat(sat({ ...nora, table: withBot.value }, 't-kit', 'Kit'), 't-bo', 'Bo');
    const removed = removeBotFromRoom(room, 0, 1);
    if (!removed.ok) throw new Error('not removed');
    expect(removed.value.tokens).toEqual(['t-nora', 't-kit', 't-bo']);
    expect(removed.value.table.names).toEqual(['Nora', 'Kit', 'Bo']);
    // Every friend's token opens the seat that is now theirs.
    const holders = [
      ['t-nora', 'Nora'],
      ['t-kit', 'Kit'],
      ['t-bo', 'Bo'],
    ] as const;
    for (const [token, name] of holders) {
      const seat = seatOf(removed.value, token);
      expect(seat === null ? null : removed.value.table.names[seat]).toBe(name);
    }
    expect([0, 2, 3].map((seat) => seatAfterRemoving(seat, 1))).toEqual([0, 1, 2]);
    // Refused by the core, the room is left as it was.
    expect(removeBotFromRoom(room, 2, 1).ok).toBe(false);
  });

  it('throws on a stored row that is not a room, rather than starting over on top of it', () => {
    expect(() => readRoom(JSON.stringify({ table: { phase: 'nonsense' }, tokens: [] }))).toThrow(
      /does not parse/,
    );
    expect(() => readRoom(42)).toThrow(/not text/);
  });
});

describe('who is here', () => {
  it('marks a seat here while any device holds it open', () => {
    const open = [
      { seat: 0, since: 0, heard: null },
      { seat: 2, since: 0, heard: null },
      { seat: 2, since: 5, heard: null },
    ];
    expect(presence(4, open)).toEqual([true, false, true, false]);
    expect(presence(0, open)).toEqual([]);
  });

  it('calls a socket stale once it has been quiet too long since it opened or last pinged', () => {
    const since = 1_000;
    expect(isStale(since + STALE_AFTER_MS, { seat: 0, since, heard: null })).toBe(false);
    expect(isStale(since + STALE_AFTER_MS + 1, { seat: 0, since, heard: null })).toBe(true);
    const heard = since + 60_000;
    expect(isStale(heard + STALE_AFTER_MS, { seat: 0, since, heard })).toBe(false);
    expect(isStale(heard + STALE_AFTER_MS + 1, { seat: 0, since, heard })).toBe(true);
  });
});

describe('a finished game in the room (KUB-38)', () => {
  const NORA = '11111111-1111-1111-1111-111111111111';
  const KIT = '22222222-2222-2222-2222-222222222222';
  const GAME = '0b0e6a52-5f0c-4b8e-9d0e-3f5a2c1d7e90';
  const now = new Date('2027-01-01T12:00:00Z');

  function dealtRoom(): Room {
    const two = sat(sat(newRoom(), 't-nora', 'Nora'), 't-kit', 'Kit');
    const dealt = deal(two.table, 0, 7);
    if (!dealt.ok) throw new Error('not dealt');
    const room = withAccount(withAccount(two, 1, KIT), 0, NORA);
    return { ...room, table: dealt.value, gameId: GAME };
  }
  function overRoom(): Room {
    const room = dealtRoom();
    if (room.table.phase !== 'playing') throw new Error('not dealt');
    const game = finish(room.table.game, 1, 'rack-emptied');
    return { ...room, table: { ...room.table, game } };
  }

  it('reads a room stored before games were kept as one with nobody signed in', () => {
    const { table, tokens, stall } = sat(newRoom(), 't-nora', 'Nora');
    const read = readRoom(JSON.stringify({ table, tokens, stall }));
    expect(read).toMatchObject({ accounts: [], gameId: null, unkept: [] });
  });

  it('queues a row an account when the game is over, once, and reads it back', () => {
    const playing = dealtRoom();
    expect(withFinishedGame(playing, now)).toBe(playing);
    const queued = withFinishedGame(overRoom(), now);
    expect(queued.unkept.map((row) => [row.user_id, row.winner])).toEqual([
      [NORA, 1],
      [KIT, 1],
    ]);
    // Stored again, as every later message does: the same game is not queued twice.
    expect(withFinishedGame(queued, now)).toBe(queued);
    expect(readRoom(JSON.stringify(queued))).toEqual(queued);
  });

  it('moves each account up with its seat when a bot before it is taken off', () => {
    const nora = sat(newRoom(), 't-nora', 'Nora');
    const withBot = addBot(nora.table, 0, 'easy', 'Tatum');
    if (!withBot.ok) throw new Error('no bot');
    const room = withAccount(sat({ ...nora, table: withBot.value }, 't-kit', 'Kit'), 2, KIT);
    expect(room.accounts).toEqual([null, null, KIT]);
    const removed = removeBotFromRoom(room, 0, 1);
    if (!removed.ok) throw new Error('not removed');
    expect(removed.value.accounts).toEqual([null, KIT]);
  });

  it('batches what is waiting by game, drops one that landed, and gives up after a day', () => {
    const first = withFinishedGame(overRoom(), now);
    const OTHER = '0b0e6a52-5f0c-4b8e-9d0e-3f5a2c1d7e91';
    const later = new Date(now.getTime() + 60_000);
    const both = withFinishedGame({ ...first, gameId: OTHER }, later);
    const at = later.getTime();
    expect(unkeptGames(both, at).map((g) => [g.gameId, g.rows.length])).toEqual([
      [GAME, 2],
      [OTHER, 2],
    ]);
    expect(unkeptGames(withoutGame(both, GAME), at).map((g) => g.gameId)).toEqual([OTHER]);
    const aDayOn = now.getTime() + KEEP_TRYING_MS + 1;
    expect(unkeptGames(both, aDayOn).map((g) => g.gameId)).toEqual([OTHER]);
    expect(withoutGivenUp(both, aDayOn).unkept).toHaveLength(2);
  });
});
