import { useEffect, useRef } from 'react';

import { sharedStorage } from './supabase/sharedSession.ts';

/**
 * Counts who plays, signed in or not, for the stats page on crucinora.com (`CRU/CRU-62`).
 *
 * Without it a game nobody signs in to looks the same as a game nobody plays. It says three
 * things, each at most once a day for a browser: the page opened, the person made a move, a game
 * they were in ended. With them go a random id this browser keeps and, when signed in, the
 * session. Nothing about the game or the person.
 *
 * CruciNora's `record_play` is the one thing outside this game's schema that the site calls, so
 * it is called here with a plain fetch and not through `supabase/client.ts`, whose every request
 * names the schema. This file is the same in all five games but for its two constants; CruciNora's
 * `docs/supabase.md`, "Counting plays", is the map.
 */
const GAME = 'norikub';
/** Where auth-js keeps the session (`supabase/client.ts`), read to ask whether there is one. */
const SESSION_KEY = 'norikub.auth';

export type Kind = 'open' | 'play' | 'finish';

export type Deps = {
  /** The real site. A dev server, a test or a build served on a laptop is nobody playing. */
  readonly live: boolean;
  /** Null in a build without the Supabase values, which counts nothing. */
  readonly config: {
    readonly VITE_SUPABASE_URL: string;
    readonly VITE_SUPABASE_ANON_KEY: string;
  } | null;
  readonly hash: () => string;
  readonly storage: () => Pick<Storage, 'getItem' | 'setItem'>;
  readonly today: () => string;
  readonly fetch: (url: string, init: RequestInit) => Promise<Response>;
  /** Whether a session is stored, here or by another site on the domain. */
  readonly signedIn: () => boolean;
  /** The signed-in person's token. Asked only when a session is stored, since it loads auth-js. */
  readonly token: () => Promise<string | null>;
};

/** Never throws and never waits: counting must not get in the way of a move. */
export function counter(deps: Deps): (kind: Kind) => void {
  const said = new Set<string>();
  return (kind) => {
    const { config } = deps;
    try {
      // Before the rest, so that the address works wherever it is opened.
      if (uncounted(deps.hash(), deps.storage()) || !deps.live || config === null) return;
      const signedIn = deps.signedIn();
      // Said again after a sign-in, so the server learns whose browser this is.
      const key = `${deps.today()} ${kind} ${signedIn ? 'signed in' : 'signed out'}`;
      if (said.has(key)) return;
      said.add(key);
      void send(deps, config, kind, browserId(deps.storage()), signedIn).catch(() => {
        // Offline, most likely. The next move tries again.
        said.delete(key);
      });
    } catch {
      // Storage refused (a private window): with nowhere to keep an id, every visit would count
      // as somebody new.
    }
  };
}

async function send(
  deps: Deps,
  config: NonNullable<Deps['config']>,
  kind: Kind,
  id: string,
  signedIn: boolean,
): Promise<void> {
  const key = config.VITE_SUPABASE_ANON_KEY;
  const token = signedIn ? await deps.token() : null;
  const url = `${config.VITE_SUPABASE_URL.replace(/\/+$/, '')}/rest/v1/rpc/record_play`;
  const response = await deps.fetch(url, {
    method: 'POST',
    headers: {
      apikey: key,
      Authorization: `Bearer ${token ?? key}`,
      'Content-Type': 'application/json',
      'Content-Profile': 'public',
    },
    body: JSON.stringify({ p_game: GAME, p_anon_id: id, p_kind: kind }),
    // A game's last move is often followed by closing the page.
    keepalive: true,
  });
  if (!response.ok) throw new Error(`record_play answered ${response.status}`);
}

/**
 * Whether this browser asked to be left out: opening the site at `#uncounted` does it for good,
 * and `#counted` undoes it. For Nora's own browsers where she has not signed in.
 */
function uncounted(hash: string, storage: Pick<Storage, 'getItem' | 'setItem'>): boolean {
  const key = `${GAME}.uncounted`;
  if (hash === '#uncounted') storage.setItem(key, 'yes');
  if (hash === '#counted') storage.setItem(key, 'no');
  return storage.getItem(key) === 'yes';
}

function browserId(storage: Pick<Storage, 'getItem' | 'setItem'>): string {
  const key = `${GAME}.browser`;
  const kept = storage.getItem(key);
  if (kept !== null) return kept;
  const made = crypto.randomUUID();
  storage.setItem(key, made);
  return made;
}

/** Read here and not from `env.ts`, which throws in some games when a build has no values. */
function configured(): Deps['config'] {
  const url: unknown = import.meta.env['VITE_SUPABASE_URL'];
  const key: unknown = import.meta.env['VITE_SUPABASE_ANON_KEY'];
  if (typeof url !== 'string' || typeof key !== 'string' || url === '' || key === '') return null;
  return { VITE_SUPABASE_URL: url, VITE_SUPABASE_ANON_KEY: key };
}

export const recordPlay = counter({
  live: import.meta.env.PROD && window.location.protocol === 'https:',
  config: configured(),
  hash: () => window.location.hash,
  storage: () => window.localStorage,
  today: () => new Date().toISOString().slice(0, 10),
  fetch: (url, init) => fetch(url, init),
  signedIn: () => sharedStorage(SESSION_KEY).getItem(SESSION_KEY) !== null,
  token: async () => {
    const { auth } = await import('./supabase/client.ts');
    return (await auth.getSession()).data.session?.access_token ?? null;
  },
});

/**
 * Counts a finish when a game on screen goes from being played to over. `over` is null while
 * there is no game, so one that was already over when the page opened is not finished again.
 */
export function useFinishCounted(over: boolean | null): void {
  const was = useRef(over);
  useEffect(() => {
    if (was.current === false && over === true) recordPlay('finish');
    was.current = over;
  }, [over]);
}
