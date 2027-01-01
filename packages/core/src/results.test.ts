import { describe, expect, it } from 'vitest';

import { finish } from './game.ts';
import { parse } from './parse.ts';
import { resultRows, resultRowSchema } from './results.ts';
import { addBot, deal, newTable, sitDown } from './table.ts';
import type { Table } from './table.ts';

const GAME = '0b0e6a52-5f0c-4b8e-9d0e-3f5a2c1d7e90';
const A = '11111111-1111-1111-1111-111111111111';
const B = '22222222-2222-2222-2222-222222222222';
const WHEN = new Date('2027-01-01T21:30:00Z');

function seated(...names: string[]): Table {
  return names.reduce((table, name) => {
    const sat = sitDown(table, name);
    if (!sat.ok) throw new Error(JSON.stringify(sat.refusal));
    return sat.value.table;
  }, newTable());
}

function dealt(table: Table): Extract<Table, { phase: 'playing' }> {
  const result = deal(table, 0, 7);
  if (!result.ok || result.value.phase !== 'playing') throw new Error('not dealt');
  return result.value;
}

/** The dealt table, over as the engine would end it, won by `winner`. */
function over(table: Table, winner = 1): Table {
  const playing = dealt(table);
  return { ...playing, game: finish(playing.game, winner, 'pool-exhausted') };
}

describe('resultRows', () => {
  const three = over(seated('Nora', 'Aiko', 'Kit'));

  it('keeps the game once for each signed-in seat, saying who held each and who won', () => {
    const rows = resultRows(three, [A, null, B], GAME, WHEN);
    if (three.phase !== 'playing' || three.game.status.kind !== 'over') throw new Error('over');
    expect(rows).toEqual([
      {
        user_id: A,
        game_id: GAME,
        seat: 0,
        names: ['Nora', 'Aiko', 'Kit'],
        players: [A, null, B],
        bots: [],
        scores: three.game.status.scores,
        winner: 1,
        ending: 'pool-exhausted',
        finished_at: '2027-01-01T21:30:00.000Z',
      },
      expect.objectContaining({ user_id: B, seat: 2 }),
    ]);
    for (const row of rows) expect(parse(resultRowSchema, row).ok).toBe(true);
  });

  it('says which seats bots held', () => {
    const withBot = addBot(seated('Nora', 'Kit'), 0, 'hard', 'Michael');
    if (!withBot.ok) throw new Error('no bot');
    const rows = resultRows(over(withBot.value), [A, B], GAME, WHEN);
    expect(rows[0]).toMatchObject({ bots: [2], players: [A, B, null] });
  });

  it('keeps one account in two seats once, at the first', () => {
    expect(resultRows(three, [null, A, A], GAME, WHEN).map((row) => row.seat)).toEqual([1]);
  });

  it('keeps nothing when nobody is signed in, or the game is not over, or not dealt', () => {
    expect(resultRows(three, [], GAME, WHEN)).toEqual([]);
    expect(resultRows(dealt(seated('Nora', 'Kit')), [A, B], GAME, WHEN)).toEqual([]);
    expect(resultRows(seated('Nora', 'Kit'), [A, B], GAME, WHEN)).toEqual([]);
  });
});

describe('resultRowSchema', () => {
  const row = resultRows(over(seated('Nora', 'Kit')), [A, B], GAME, WHEN)[0];

  it('reads a row as PostgREST returns it, the time with an offset', () => {
    const returned = { ...row, finished_at: '2027-01-01T21:30:00+00:00' };
    expect(parse(resultRowSchema, returned).ok).toBe(true);
  });

  it.each([
    ['a winner past the table', { winner: 2 }],
    ['a seat that is not the player’s', { seat: 1 }],
    ['a score missing', { scores: [5] }],
    ['a seat with no word on who held it', { players: [A] }],
    ['one name', { names: ['Nora'] }],
    ['an ending the rules do not have', { ending: 'resigned' }],
    ['a user that is not an id', { user_id: 'nora' }],
    ['a column the table does not have', { extra: 1 }],
  ])('refuses %s', (_, change) => {
    expect(parse(resultRowSchema, { ...row, ...change }).ok).toBe(false);
  });
});
