/**
 * One sign-in for crucinora.com and every game on a subdomain of it (CRU-69).
 *
 * The session is kept in a cookie for the whole domain, where localStorage is one site's alone.
 * auth-js reads its storage again around every refresh, and gives way if it changed meanwhile, so
 * sites that share the storage share the session with no more arranging than tabs of one site need.
 *
 * Each site also keeps a copy in its own localStorage, used only while there is no cookie: it
 * carries over whoever signed in before the cookie existed, and Safari drops a cookie written by
 * a script after seven days. Signing out therefore leaves a marker in the cookie and not nothing,
 * or the copy on a site that was closed at the time would sign the person back in.
 *
 * Nothing here imports auth-js, because the games read the session before loading it. This file is
 * in CruciNora and all five games: a change to one is a change to all six. CruciNora's
 * `docs/supabase.md`, "One sign-in", is the map.
 */
const DOMAIN = 'crucinora.com';
const COOKIE = 'crucinora-session';
const SIGNED_OUT = 'signed-out';
/** The longest a browser will keep a cookie, in seconds: 400 days. */
const LASTS = 34_560_000;

export interface Store {
  getItem: (key: string) => string | null;
  setItem: (key: string, value: string) => void;
  removeItem: (key: string) => void;
}

/** What of the page this needs, so a test can stand on two sites at once. */
export interface Site {
  protocol: string;
  hostname: string;
  /** `document`, for its cookie. */
  jar: { cookie: string };
  local: Store;
}

const kept = new Map<string, string>();
/** Storage can be switched off, and then a sign-in lasts as long as the page, as in auth-js. */
const memory: Store = {
  getItem: (key) => kept.get(key) ?? null,
  setItem: (key, value) => void kept.set(key, value),
  removeItem: (key) => void kept.delete(key),
};

function thisSite(): Site {
  const { protocol, hostname } = window.location;
  let local = memory;
  try {
    window.localStorage.getItem(COOKIE);
    local = window.localStorage;
  } catch {
    // Refused.
  }
  return { protocol, hostname, jar: document, local };
}

/** A dev server, a test, or Vercel's own address for a site shares with nobody. */
function isShared({ protocol, hostname }: Site): boolean {
  return protocol === 'https:' && (hostname === DOMAIN || hostname.endsWith(`.${DOMAIN}`));
}

/** The session, `SIGNED_OUT`, or null when there is no cookie that can be read. */
function readCookie(jar: Site['jar']): string | null {
  const found = jar.cookie.split('; ').find((pair) => pair.startsWith(`${COOKIE}=`));
  if (found === undefined) return null;
  try {
    return decodeURIComponent(found.slice(COOKIE.length + 1)) || null;
  } catch {
    return null;
  }
}

function writeCookie(jar: Site['jar'], value: string): void {
  const write = (text: string, seconds: number) => {
    jar.cookie = `${COOKIE}=${text}; Domain=${DOMAIN}; Path=/; Max-Age=${seconds}; Secure; SameSite=Lax`;
  };
  write(encodeURIComponent(value), LASTS);
  // A browser drops a cookie over 4 KB without saying so, and may keep the one before it, whose
  // refresh token is spent. With none, this site goes on with its own copy.
  if (readCookie(jar) !== value) write('', 0);
}

/** Without the list of ways the account can sign in, which nothing reads, to fit in a cookie. */
function trimmed(session: string): string {
  try {
    return JSON.stringify(JSON.parse(session), (key, value: unknown) =>
      key === 'identities' ? undefined : value,
    );
  } catch {
    // Not a session: auth-js finds that out for itself, and removes it.
    return session;
  }
}

/**
 * The storage to give auth-js, whose session is under `sessionKey`. Everything else it keeps, such
 * as the secret half of a sign-in link, belongs to the site that asked and stays in localStorage.
 */
export function sharedStorage(sessionKey: string, site: Site = thisSite()): Store {
  const { jar, local } = site;
  if (!isShared(site)) return local;
  return {
    getItem: (key) => {
      const copy = local.getItem(key);
      if (key !== sessionKey) return copy;
      const shared = readCookie(jar);
      if (shared === SIGNED_OUT) {
        if (copy !== null) local.removeItem(key);
        return null;
      }
      if (shared === null) {
        if (copy !== null) writeCookie(jar, trimmed(copy));
        return copy;
      }
      if (copy !== shared) local.setItem(key, shared);
      return shared;
    },
    setItem: (key, value) => {
      if (key !== sessionKey) return local.setItem(key, value);
      const session = trimmed(value);
      local.setItem(key, session);
      writeCookie(jar, session);
    },
    removeItem: (key) => {
      local.removeItem(key);
      if (key === sessionKey) writeCookie(jar, SIGNED_OUT);
    },
  };
}

interface Auth {
  onAuthStateChange: (listener: () => void) => unknown;
  signOut: (options: { scope: 'local' }) => Promise<unknown>;
}

/**
 * Signs an open page out once the person has signed out on another site. auth-js tells the other
 * tabs of one site only, and on coming back to a tab it takes up a session it finds but says
 * nothing about one that has gone.
 */
export function followSignOut(auth: Auth, sessionKey: string, site: Site = thisSite()): void {
  if (!isShared(site)) return;
  const storage = sharedStorage(sessionKey, site);
  const isSignedIn = () => storage.getItem(sessionKey) !== null;
  let wasSignedIn = isSignedIn();
  auth.onAuthStateChange(() => {
    wasSignedIn = isSignedIn();
  });
  const look = () => {
    if (document.visibilityState !== 'visible') return;
    const left = wasSignedIn && !isSignedIn();
    wasSignedIn = isSignedIn();
    // With no session stored this asks no server: it only tells the page.
    if (left) void auth.signOut({ scope: 'local' }).catch(() => undefined);
  };
  document.addEventListener('visibilitychange', look);
  // Two windows side by side are both visible all along.
  window.addEventListener('focus', look);
}
