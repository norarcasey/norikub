import { parse } from '@norikub/core/parse';
import { resultRowSchema } from '@norikub/core/results';
import type { ResultRow } from '@norikub/core/results';
import type { PostgrestClient } from '@supabase/postgrest-js';
import { z } from 'zod';

export type ResultsOutcome =
  | { readonly ok: true; readonly rows: readonly ResultRow[] }
  | { readonly ok: false; readonly message: string };

/** What the leaderboard asks for: the signed-in player's own finished friends' games. */
export type Results = () => Promise<ResultsOutcome>;

/**
 * The newest games counted. It is also the most the project's API answers with in one request,
 * so asking for more would be cut short without a word.
 */
export const GAMES_COUNTED = 1000;

const COLUMNS = 'user_id, game_id, seat, names, players, bots, scores, winner, ending, finished_at';

/**
 * The player's kept games (`norikub.results`, `KUB-38`). Row-level security returns only the
 * signed-in player's own, so nothing here filters by user: a filter would only be a second copy
 * of the policy that could be wrong.
 */
export function resultsOf(rest: Pick<PostgrestClient, 'from'>): Results {
  return async () => {
    const { data, error } = await rest
      .from('results')
      .select(COLUMNS)
      .is('deleted_at', null)
      .order('finished_at', { ascending: false })
      .limit(GAMES_COUNTED);
    if (error !== null) return { ok: false, message: error.message };
    const rows = parse(z.array(resultRowSchema), data);
    if (!rows.ok) return { ok: false, message: 'Your games could not be read.' };
    return { ok: true, rows: rows.value };
  };
}
