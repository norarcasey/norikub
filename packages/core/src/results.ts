import { z } from 'zod';

import { MAX_SEATS, MIN_SEATS } from './table.ts';
import type { Table } from './table.ts';

const seatSchema = z
  .number()
  .int()
  .min(0)
  .max(MAX_SEATS - 1);

/**
 * A finished friends' game as it is kept for one signed-in player (`KUB-38`, 1 Jan 2027): a row
 * of `norikub.results` in CruciNora's Supabase project, whose migration is in that repository.
 * The game host writes these and the page reads them back, both through this schema, so the
 * two cannot disagree about the shape. The column names are the table's, snake_case, so a row
 * goes over the wire as it is.
 *
 * `players` is what a friends' leaderboard is made from (`leaderboard.ts`): a name at a table
 * is only what somebody typed, so nothing else says that two games had the same person in them.
 */
export const resultRowSchema = z
  .strictObject({
    // guid, not uuid: Postgres takes any 8-4-4-4-12 hex, and the local stack's seeded users
    // (`1111…`) carry no RFC version bits (Hanora's HAN-23).
    user_id: z.guid(),
    /** The game, shared by every player's row of it. Drawn by the host at the deal. */
    game_id: z.guid(),
    seat: seatSchema,
    /** Every seat's name, in seat order, this player's included. */
    names: z.array(z.string()).min(MIN_SEATS).max(MAX_SEATS),
    /** The account in each seat, or null for a bot or someone not signed in. */
    players: z.array(z.guid().nullable()).min(MIN_SEATS).max(MAX_SEATS),
    /** The seats bots held. */
    bots: z.array(seatSchema),
    scores: z.array(z.number().int()).min(MIN_SEATS).max(MAX_SEATS),
    winner: seatSchema,
    ending: z.enum(['rack-emptied', 'pool-exhausted']),
    finished_at: z.iso.datetime({ offset: true }),
  })
  .refine(
    (row) =>
      row.players.length === row.names.length &&
      row.scores.length === row.names.length &&
      row.winner < row.names.length &&
      row.players[row.seat] === row.user_id,
    { message: 'the seats do not agree' },
  );
export type ResultRow = z.infer<typeof resultRowSchema>;

/**
 * The rows a finished game is kept as: one for each account at the table. An account in two
 * seats (one person, two devices) is kept once, at the first. A table with no game, or a game
 * not over, keeps nothing.
 *
 * `accounts[seat]` is the account the host verified for that seat, or null; it may be shorter
 * than the table when the last seats never said.
 */
export function resultRows(
  table: Table,
  accounts: readonly (string | null)[],
  gameId: string,
  finishedAt: Date,
): ResultRow[] {
  if (table.phase !== 'playing' || table.game.status.kind !== 'over') return [];
  const { reason, winner, scores } = table.game.status;
  const players = table.names.map((_, seat) => accounts[seat] ?? null);
  return players.flatMap((user, seat) =>
    user === null || players.indexOf(user) !== seat
      ? []
      : [
          {
            user_id: user,
            game_id: gameId,
            seat,
            names: [...table.names],
            players,
            bots: table.bots.map((bot) => bot.seat),
            scores: [...scores],
            winner,
            ending: reason,
            finished_at: finishedAt.toISOString(),
          },
        ],
  );
}
