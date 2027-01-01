import { describe, expect, it } from 'vitest';

import { leaderboard } from './leaderboard.ts';
import type { ResultRow } from './results.ts';

const ME = '11111111-1111-1111-1111-111111111111';
const KIT = '22222222-2222-2222-2222-222222222222';
const AIKO = '33333333-3333-3333-3333-333333333333';

let games = 0;
/** One of my kept games: who held each seat, and the seat that won. Later calls are newer. */
function game(players: (string | null)[], winner: number, names?: string[]): ResultRow {
  const at = new Date(Date.UTC(2027, 0, 1) + games++ * 60_000);
  return {
    user_id: ME,
    game_id: `00000000-0000-0000-0000-${String(games).padStart(12, '0')}`,
    seat: players.indexOf(ME),
    names: names ?? players.map((player) => (player === null ? 'Someone' : `P${player[0]}`)),
    players,
    bots: [],
    scores: players.map(() => 0),
    winner,
    ending: 'rack-emptied',
    finished_at: at.toISOString(),
  };
}

const brief = (rows: readonly ResultRow[]) =>
  leaderboard(rows).map((r) => [r.place, r.player, r.won, r.played]);

describe('leaderboard', () => {
  it('ranks by games won, and counts each person’s games with me', () => {
    const rows = [
      game([ME, KIT], 1),
      game([KIT, ME], 0),
      game([ME, AIKO, KIT], 0),
      game([ME, AIKO], 1),
    ];
    expect(brief(rows)).toEqual([
      [1, KIT, 2, 3],
      [2, AIKO, 1, 2],
      [3, ME, 1, 4],
    ]);
    expect(leaderboard(rows).map((r) => r.you)).toEqual([false, false, true]);
  });

  it('breaks a tie on wins by win rate, and shares a place when that is level too', () => {
    // Kit and Aiko each won 1 of 2; I won 1 of 4.
    const rows = [
      game([ME, KIT], 1),
      game([ME, KIT], 0),
      game([ME, AIKO], 1),
      game([ME, AIKO, null], 2),
    ];
    expect(leaderboard(rows).map((r) => [r.place, r.won, r.played])).toEqual([
      [1, 1, 2],
      [1, 1, 2],
      [3, 1, 4],
    ]);
  });

  it('leaves out a game with nobody else signed in, and one account in both seats', () => {
    expect(leaderboard([game([ME, null], 0), game([ME, ME], 0)])).toEqual([]);
    expect(leaderboard([])).toEqual([]);
  });

  it('gives nobody the win when a bot or someone not signed in won, and never lists them', () => {
    expect(brief([game([ME, KIT, null], 2)])).toEqual([
      [1, ME, 0, 1],
      [1, KIT, 0, 1],
    ]);
  });

  it('counts an account in two seats once, winning from either', () => {
    expect(brief([game([ME, KIT, KIT], 2)])).toEqual([
      [1, KIT, 1, 1],
      [2, ME, 0, 1],
    ]);
  });

  it('calls each person by the name they last sat down as, whatever order the games come in', () => {
    const older = game([ME, KIT], 0, ['Nora', 'Kit']);
    const newer = game([KIT, ME], 1, ['Kitty', 'N']);
    for (const rows of [
      [older, newer],
      [newer, older],
    ]) {
      expect(leaderboard(rows).map((r) => r.name)).toEqual(['N', 'Kitty']);
    }
  });
});
