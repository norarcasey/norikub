import { AuthClient } from '@supabase/auth-js';
import { PostgrestClient } from '@supabase/postgrest-js';

import { env } from '../env.ts';
import { AUTH_STORAGE_KEY } from './session.ts';
import { followSignOut, sharedStorage } from './sharedSession.ts';

/**
 * The Supabase client, assembled from the two pieces an app like this uses.
 *
 * `createClient` builds five — auth, PostgREST, realtime, storage, functions — and
 * realtime is constructed eagerly. Nora Bene measured the three it never called at
 * 23.8 kB gzipped on the critical path (PERF-2 there). The cost of wiring it here instead:
 * two packages Supabase treats as internals become direct dependencies, pinned to one
 * version together, and the header rules below are this app's to get right. Every RLS
 * decision rests on them — a request carrying the wrong bearer is either an empty screen
 * or somebody else's rows — so client.test.ts asserts each one.
 *
 * The account is the player's CruciNora account, the project being shared, and so is the session:
 * signed in on crucinora.com or any game there is signed in on all of them, and so is signing
 * out (Nora, CRU/CRU-69, in place of a sign-in per site). `sharedSession.ts` keeps it, in a
 * cookie for the whole domain. Anywhere else, a dev server included, it is in localStorage.
 */
if (env === null) {
  // Reached only by an import that skipped the `env !== null` check. Whatever first imports
  // this loads it lazily, behind that check, so a build without the values never gets here.
  throw new Error('Supabase is not configured');
}
const base = env.VITE_SUPABASE_URL.replace(/\/+$/, '');
const key = env.VITE_SUPABASE_ANON_KEY;

export const auth = new AuthClient({
  url: `${base}/auth/v1`,
  // The key twice, because the headers mean different things: `apikey` is how the gateway
  // routes and rate-limits, the bearer is who you are. Before a session exists the key is
  // both, which is what lets a stranger reach the sign-in endpoint at all.
  headers: { Authorization: `Bearer ${key}`, apikey: key },
  storageKey: AUTH_STORAGE_KEY,
  storage: sharedStorage(AUTH_STORAGE_KEY),
  persistSession: true,
  autoRefreshToken: true,
  detectSessionInUrl: true,
  flowType: 'pkce',
});
followSignOut(auth, AUTH_STORAGE_KEY);

/**
 * Every data request carries the key, and the signed-in user's token when there is one.
 * The token is read per request rather than held, because the refresh loop rotates it and
 * a copy would go stale.
 */
async function authedFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const headers = new Headers(init?.headers);
  if (!headers.has('apikey')) headers.set('apikey', key);
  if (!headers.has('Authorization')) {
    const { data } = await auth.getSession();
    headers.set('Authorization', `Bearer ${data.session?.access_token ?? key}`);
  }
  return fetch(input, { ...init, headers });
}

/**
 * The project is CruciNora's, shared with Nordle, Hanora and Principalities of Nora, and
 * Norikub's tables are in the `norikub` schema, so every request names it (PostgREST's
 * Accept-Profile / Content-Profile). Left as public, a table name Norikub chose could reach
 * one of CruciNora's.
 */
const rest = new PostgrestClient(`${base}/rest/v1`, { fetch: authedFetch, schema: 'norikub' });

/**
 * What the app calls. Deliberately narrow: anything not here is something the app does
 * not do yet, and adding it is a decision rather than a default.
 */
export const supabase = {
  from: rest.from.bind(rest),
  rpc: rest.rpc.bind(rest),
  auth,
};
