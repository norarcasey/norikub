import { z } from 'zod';

import { parse } from '../../../packages/core/src/parse.ts';
import type { ResultRow } from '../../../packages/core/src/results.ts';

/**
 * The game host's two calls to CruciNora's Supabase project (`KUB-38`, 1 Jan 2027, Hanora's
 * `HAN-23` with the schema changed): who a seat's access token belongs to, and keeping a finished game for those accounts. The host is
 * the writer because it runs the engine that decides who won (invariant 1); a page writing its own
 * table's result would let one friend write a win for themselves.
 *
 * Both calls carry the project's secret key, a Worker secret that CI's `deploy-game` uploads
 * with each deploy (invariant 5). Without it, or without the URL, the host keeps nothing and
 * the game plays as before, which is how `wrangler dev` and the tests run unless told otherwise.
 */
export interface KeepConfig {
  readonly url: string;
  readonly key: string;
}

const configSchema = z.object({
  SUPABASE_URL: z.url(),
  SUPABASE_SERVICE_KEY: z.string().min(1),
});

/** The configuration from the Worker's environment, or null when it cannot keep anything. */
export function keepConfig(env: unknown): KeepConfig | null {
  const parsed = parse(configSchema, env);
  if (!parsed.ok) return null;
  return {
    url: parsed.value.SUPABASE_URL.replace(/\/+$/, ''),
    key: parsed.value.SUPABASE_SERVICE_KEY,
  };
}

/**
 * `apikey` is how the gateway knows the project and the role. The bearer is a JWT: a legacy
 * service_role key is one and goes in both, while an `sb_secret_` key is not one and the
 * gateway, given it in `apikey` alone, supplies the role's own.
 */
function serviceHeaders(config: KeepConfig): Record<string, string> {
  return config.key.startsWith('sb_')
    ? { apikey: config.key }
    : { apikey: config.key, Authorization: `Bearer ${config.key}` };
}

export type Who =
  | { readonly kind: 'account'; readonly id: string }
  /** The project says the token is no one's: expired past refreshing, signed out, forged. */
  | { readonly kind: 'refused' }
  /** No answer worth believing either way. The seat keeps whatever it had. */
  | { readonly kind: 'unknown' };

const userSchema = z.object({ id: z.guid() });

/**
 * Whose `accessToken` is, according to the project's auth server. Asked rather than checked
 * against the project's signing keys here: the local stack signs with a shared secret and
 * production may use asymmetric keys, and the auth server answers for either, with no second
 * secret on the Worker. It also refuses the token of a session that has been signed out, which
 * a signature alone would still pass. One request each time a seat says who it is.
 */
export async function whoIs(
  config: KeepConfig,
  accessToken: string,
  fetcher: typeof fetch,
): Promise<Who> {
  let res: Response;
  try {
    res = await fetcher(`${config.url}/auth/v1/user`, {
      headers: { apikey: config.key, Authorization: `Bearer ${accessToken}` },
    });
  } catch {
    return { kind: 'unknown' };
  }
  if (res.status === 401 || res.status === 403) return { kind: 'refused' };
  if (!res.ok) return { kind: 'unknown' };
  const user = parse(userSchema, await res.json().catch(() => undefined));
  return user.ok ? { kind: 'account', id: user.value.id } : { kind: 'unknown' };
}

/**
 * - `kept`: the rows are in the table, now or from an earlier try.
 * - `dropped`: the project refused them for good, and asking again would get the same answer.
 * - `retry`: no answer, or one that may change.
 */
export type KeepOutcome = 'kept' | 'dropped' | 'retry';

/**
 * Inserts one game's rows in one statement, so they land together or not at all. A retry of
 * rows already there is refused as a duplicate (409, `unique (user_id, game_id)`), which means
 * they are kept: the grant is INSERT only, and the ignore-duplicates upsert would need SELECT
 * too. A 409 is also how PostgREST answers an account deleted since it sat down (a foreign key),
 * which no retry fixes either. Every other refusal from the project but a timeout or a rate
 * limit is for good, and is dropped with its reason in the log.
 */
export async function keepRows(
  config: KeepConfig,
  rows: readonly ResultRow[],
  fetcher: typeof fetch,
): Promise<KeepOutcome> {
  if (rows.length === 0) return 'kept';
  let res: Response;
  try {
    res = await fetcher(`${config.url}/rest/v1/results`, {
      method: 'POST',
      headers: {
        ...serviceHeaders(config),
        'Content-Type': 'application/json',
        // The schema is CruciNora's project's, shared; Norikub's tables are in `norikub`.
        'Content-Profile': 'norikub',
        Prefer: 'return=minimal',
      },
      body: JSON.stringify(rows),
    });
  } catch {
    return 'retry';
  }
  if (res.ok) return 'kept';
  if (res.status === 409) return 'kept';
  if (res.status === 408 || res.status === 429 || res.status >= 500) return 'retry';
  // The status and the project's code only: the body can echo a row back, and a row names
  // the players.
  console.error(`results refused: ${res.status} ${await errorCode(res)}`);
  return 'dropped';
}

async function errorCode(res: Response): Promise<string> {
  const body: unknown = await res.json().catch(() => undefined);
  const parsed = parse(z.object({ code: z.string() }), body);
  return parsed.ok ? parsed.value.code : 'no code';
}
