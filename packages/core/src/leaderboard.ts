import type { ResultRow } from './results.ts';

/** One person on a player's leaderboard: how the games they shared with that player went. */
export type Ranked = {
  /** The account, which is what makes them one person from one game to the next. */
  readonly player: string;
  readonly you: boolean;
  /** What they sat down as in the newest game counted. */
  readonly name: string;
  /** From 1. Two people level on wins and on win rate share a place. */
  readonly place: number;
  readonly won: number;
  readonly played: number;
};

/**
 * A player's leaderboard with friends (`KUB-13`; Nora's choices, 1 Jan 2027), from their own kept
 * games and nobody else's:
 *
 * - **Who**: the player, and every signed-in person they have finished a game with. There is no
 *   list of friends to keep, and nobody is ranked who never played them (non-goal: no global
 *   leaderboard).
 * - **Which games**: those with two or more signed-in people in them. So a friend's numbers are
 *   the games the two of them were both in, and the board says nothing of any other.
 * - **Bots** never appear. One can win a counted game, and then nobody has won it; somebody not
 *   signed in is the same, since nothing says who they are.
 * - **Order**: most wins, then the better win rate.
 */
export function leaderboard(rows: readonly ResultRow[]): Ranked[] {
  const people = new Map<string, Omit<Ranked, 'place'>>();
  // Newest first, so the first name met for a person is the one they last used.
  const newest = [...rows].sort((a, b) => Date.parse(b.finished_at) - Date.parse(a.finished_at));
  for (const row of newest) {
    const here = new Set(row.players.filter((player) => player !== null));
    if (here.size < 2) continue;
    for (const player of here) {
      const before = people.get(player);
      people.set(player, {
        player,
        you: player === row.user_id,
        name: before?.name ?? row.names[row.players.indexOf(player)] ?? '',
        won: (before?.won ?? 0) + (row.players[row.winner] === player ? 1 : 0),
        played: (before?.played ?? 0) + 1,
      });
    }
  }
  const order = [...people.values()].sort(
    (a, b) => ahead(a, b) || b.played - a.played || a.name.localeCompare(b.name),
  );
  return order.map((person) => ({
    ...person,
    place: 1 + order.findIndex((other) => ahead(other, person) === 0),
  }));
}

type Tally = { readonly won: number; readonly played: number };

/**
 * Negative when `a` ranks above `b`, 0 when they are level. The rates are compared by
 * cross-multiplying, so 1 of 3 and 2 of 6 are level exactly rather than by rounding.
 */
function ahead(a: Tally, b: Tally): number {
  return b.won - a.won || b.won * a.played - a.won * b.played;
}
