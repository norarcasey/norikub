import { z } from 'zod';

import { stallSchema } from '../../../packages/core/src/away.ts';
import { parse } from '../../../packages/core/src/parse.ts';
import { resultRows, resultRowSchema } from '../../../packages/core/src/results.ts';
import type { ResultRow } from '../../../packages/core/src/results.ts';
import {
  newTable,
  removeBot,
  sitDown,
  tableSchema,
  type Outcome,
} from '../../../packages/core/src/table.ts';

/**
 * What one table's Durable Object stores, as one row: the table (seats, the game, the turn in
 * progress) and the secret each seat was given when it sat down. The rules know nothing of
 * tokens; the host knows nothing of rules.
 *
 * A token is the only thing that says who a device is, so it never goes into a view or a
 * message. A device that loses it (cleared site data) loses the seat: there is no account to
 * recover it from (docs/online.md, "Who you are").
 */
const roomSchema = z.object({
  table: tableSchema,
  /** By seat; null for a bot's seat, which no device holds (`KUB-36`). */
  tokens: z.array(z.string().min(1).nullable()),
  /**
   * The turn held up by a seat that is away, and who has agreed to draw for it (`KUB-37`,
   * `away.ts`). A room stored before it was added has none, which is what it would have been.
   */
  stall: stallSchema.nullable().default(null),
  // KUB-38, 1 Jan 2027. Each defaults, so a room stored before them still reads.
  /**
   * The account the host verified for each seat, by seat, or null. Shorter than the table when
   * the last seats never said. Never in a view: who a friend is signed in as is theirs.
   */
  accounts: z.array(z.guid().nullable()).default([]),
  /** The game being played, drawn at the deal; null before it and once its end is queued. */
  gameId: z.guid().nullable().default(null),
  /** Rows of finished games the project has not taken yet, held here until it does. */
  unkept: z.array(resultRowSchema).default([]),
});
export type Room = z.infer<typeof roomSchema>;

export function newRoom(): Room {
  return {
    table: newTable(),
    tokens: [],
    stall: null,
    accounts: [],
    gameId: null,
    unkept: [],
  };
}

/**
 * The room stored as `body`, or a new one when there is none. A row that is there and does
 * not parse is thrown on, not replaced: a fresh room written over it would end a game in
 * progress without a word, and a stored game that fails its own schema is a bug to see.
 */
export function readRoom(body: unknown): Room {
  if (body === undefined || body === null) return newRoom();
  if (typeof body !== 'string') throw new Error('the stored room is not text');
  const parsed = parse(roomSchema, JSON.parse(body));
  if (!parsed.ok) throw new Error(`the stored room does not parse: ${parsed.issues.join('; ')}`);
  return parsed.value;
}

/** Sits `name` down with `token` as the seat's secret; the core decides whether they may. */
export function joinRoom(
  room: Room,
  token: string,
  name: string,
): Outcome<{ room: Room; seat: number }> {
  const sat = sitDown(room.table, name);
  if (!sat.ok) return sat;
  // Filled out to the seat, so a bot's seat before it is a null, never a hole.
  const tokens = sat.value.table.names.map((_, seat) => room.tokens[seat] ?? null);
  tokens[sat.value.seat] = token;
  return {
    ok: true,
    value: { room: { ...room, table: sat.value.table, tokens }, seat: sat.value.seat },
  };
}

/**
 * Takes the bot in `botSeat` off for the first seat (`KUB-54`). The core moves every later
 * seat up one; the tokens move with them, so each friend's token still opens the seat that is
 * now theirs, and so does the account each signed in with (`KUB-38`). The host moves its open
 * sockets the same way.
 */
export function removeBotFromRoom(room: Room, seat: number, botSeat: number): Outcome<Room> {
  const removed = removeBot(room.table, seat, botSeat);
  if (!removed.ok) return removed;
  const tokens = room.tokens.filter((_, at) => at !== botSeat);
  const accounts = room.accounts.filter((_, at) => at !== botSeat);
  return { ok: true, value: { ...room, table: removed.value, tokens, accounts } };
}

/** The seat a socket held before `botSeat` was taken off: one up for every seat after it. */
export function seatAfterRemoving(seat: number, botSeat: number): number {
  return seat > botSeat ? seat - 1 : seat;
}

/** The seat `token` was given, or null for a token this table never gave out. */
export function seatOf(room: Room, token: string | null): number | null {
  if (token === null || token === '') return null;
  const seat = room.tokens.indexOf(token);
  return seat === -1 ? null : seat;
}

/** The room with `seat`'s account set to `account` (null: nobody signed in). */
export function withAccount(room: Room, seat: number, account: string | null): Room {
  const accounts = room.table.names.map((_, at) =>
    at === seat ? account : (room.accounts[at] ?? null),
  );
  return { ...room, accounts };
}

/**
 * The room with its game's rows queued, if that game is over and they have not been. A Norikub
 * game can end in a turn, a draw for a seat that is away or a bot's turn, so this looks at the
 * table every time it is stored rather than at each of those; clearing `gameId` is what makes
 * it once a game.
 */
export function withFinishedGame(room: Room, now: Date): Room {
  const { table, gameId } = room;
  if (gameId === null || table.phase !== 'playing' || table.game.status.kind !== 'over') {
    return room;
  }
  const rows = resultRows(table, room.accounts, gameId, now);
  return { ...room, gameId: null, unkept: [...room.unkept, ...rows] };
}

/** The room without the rows of `gameId`, which the project has taken or refused for good. */
export function withoutGame(room: Room, gameId: string): Room {
  return { ...room, unkept: room.unkept.filter((row) => row.game_id !== gameId) };
}

/** The rows not yet kept and not given up on, a batch a game, so each lands whole or not at all. */
export function unkeptGames(room: Room, now: number): { gameId: string; rows: ResultRow[] }[] {
  const waiting = room.unkept.filter((row) => !givenUp(row, now));
  return [...new Set(waiting.map((row) => row.game_id))].map((gameId) => ({
    gameId,
    rows: waiting.filter((row) => row.game_id === gameId),
  }));
}

/** The room without the rows given up on. */
export function withoutGivenUp(room: Room, now: number): Room {
  return { ...room, unkept: room.unkept.filter((row) => !givenUp(row, now)) };
}

function givenUp(row: ResultRow, now: number): boolean {
  return now - Date.parse(row.finished_at) > KEEP_TRYING_MS;
}

/** A day: long enough for an outage of the project, short enough that an object sleeps. */
export const KEEP_TRYING_MS = 24 * 60 * 60 * 1000;
