import { afterEach, describe, expect, it, vi } from 'vitest';
import { followSignOut, sharedStorage, type Site, type Store } from './sharedSession.ts';

const KEY = 'some.auth';

const sessionOf = (refresh: string, more = {}) =>
  JSON.stringify({
    access_token: 'aaa.bbb.ccc',
    refresh_token: refresh,
    user: { id: 'user-1', email: 'one+tag@example.test', user_metadata: { name: 'Zoë; 100%' } },
    ...more,
  });

/** One browser's cookies for the domain: keeps a cookie as browsers do, 4 KB at most. */
function browser() {
  const cookies = new Map<string, string>();
  const written: string[] = [];
  return {
    written,
    clear: () => cookies.clear(),
    jar: {
      get cookie() {
        return [...cookies].map(([name, value]) => `${name}=${value}`).join('; ');
      },
      set cookie(text: string) {
        written.push(text);
        const pair = text.split('; ')[0] ?? '';
        if (pair.length > 4096) return;
        const at = pair.indexOf('=');
        if (text.includes('Max-Age=0;')) cookies.delete(pair.slice(0, at));
        else cookies.set(pair.slice(0, at), pair.slice(at + 1));
      },
    },
  };
}

function localStore(): Store {
  const items = new Map<string, string>();
  return {
    getItem: (key) => items.get(key) ?? null,
    setItem: (key, value) => void items.set(key, value),
    removeItem: (key) => void items.delete(key),
  };
}

function siteAt(hostname: string, jar: Site['jar'], protocol = 'https:'): Site {
  return { hostname, protocol, jar, local: localStore() };
}

describe('sharedStorage', () => {
  it('gives a sign-in on one site to the others, whatever each calls it', () => {
    const { jar, written } = browser();
    sharedStorage(KEY, siteAt('www.crucinora.com', jar)).setItem(KEY, sessionOf('r1'));
    const nordle = sharedStorage('nordle.auth', siteAt('nordle.crucinora.com', jar));
    expect(nordle.getItem('nordle.auth')).toBe(sessionOf('r1'));
    expect(written[0]).toMatch(
      /; Domain=crucinora\.com; Path=\/; Max-Age=34560000; Secure; SameSite=Lax$/,
    );
  });

  it('signs out of them all, and a copy left on one does not come back', () => {
    const { jar } = browser();
    const game = siteAt('nordle.crucinora.com', jar);
    const main = sharedStorage(KEY, siteAt('www.crucinora.com', jar));
    main.setItem(KEY, sessionOf('r1'));
    sharedStorage(KEY, game).getItem(KEY);
    expect(game.local.getItem(KEY)).not.toBeNull();

    main.removeItem(KEY);
    expect(sharedStorage(KEY, game).getItem(KEY)).toBeNull();
    expect(game.local.getItem(KEY)).toBeNull();
    expect(main.getItem(KEY)).toBeNull();
  });

  it('can be signed in to again after signing out', () => {
    const { jar } = browser();
    const main = sharedStorage(KEY, siteAt('www.crucinora.com', jar));
    main.removeItem(KEY);
    main.setItem(KEY, sessionOf('r2'));
    const game = sharedStorage(KEY, siteAt('nordle.crucinora.com', jar));
    expect(game.getItem(KEY)).toBe(sessionOf('r2'));
  });

  it('carries over a sign-in from before the cookie, and outlives the cookie', () => {
    const { jar, clear } = browser();
    const game = siteAt('nordle.crucinora.com', jar);
    game.local.setItem(KEY, sessionOf('old'));
    expect(sharedStorage(KEY, game).getItem(KEY)).toBe(sessionOf('old'));
    const main = sharedStorage(KEY, siteAt('www.crucinora.com', jar));
    expect(main.getItem(KEY)).toBe(sessionOf('old'));

    main.setItem(KEY, sessionOf('newer'));
    sharedStorage(KEY, game).getItem(KEY);
    clear();
    expect(sharedStorage(KEY, game).getItem(KEY)).toBe(sessionOf('newer'));
  });

  it('leaves the list of identities out', () => {
    const { jar } = browser();
    const main = sharedStorage(KEY, siteAt('crucinora.com', jar));
    main.setItem(KEY, sessionOf('r1', { identities: [{ provider: 'email' }] }));
    expect(main.getItem(KEY)).toBe(sessionOf('r1'));
  });

  it('goes on alone with a session too big for a cookie, never with the one before it', () => {
    const { jar } = browser();
    const main = sharedStorage(KEY, siteAt('www.crucinora.com', jar));
    main.setItem(KEY, sessionOf('spent'));
    const big = sessionOf('r2', { padding: 'x'.repeat(4096) });
    main.setItem(KEY, big);
    expect(main.getItem(KEY)).toBe(big);
    const game = sharedStorage(KEY, siteAt('nordle.crucinora.com', jar));
    expect(game.getItem(KEY)).toBeNull();
  });

  it('reads past a cookie it cannot decode', () => {
    const { jar } = browser();
    jar.cookie = 'crucinora-session=%E0%A4%A; Path=/';
    const game = siteAt('nordle.crucinora.com', jar);
    game.local.setItem(KEY, sessionOf('r1'));
    expect(sharedStorage(KEY, game).getItem(KEY)).toBe(sessionOf('r1'));
  });

  it('keeps everything but the session on the site', () => {
    const { jar, written } = browser();
    const site = siteAt('www.crucinora.com', jar);
    sharedStorage(KEY, site).setItem(`${KEY}-code-verifier`, '"secret"');
    expect(site.local.getItem(`${KEY}-code-verifier`)).toBe('"secret"');
    expect(written).toEqual([]);
  });

  it.each([
    ['localhost', 'https:'],
    ['www.crucinora.com', 'http:'],
    ['crucinora.vercel.app', 'https:'],
    ['notcrucinora.com', 'https:'],
    ['crucinora.com.example.test', 'https:'],
  ])('shares nothing from %s over %s', (hostname, protocol) => {
    const { jar, written } = browser();
    const site = siteAt(hostname, jar, protocol);
    sharedStorage(KEY, site).setItem(KEY, sessionOf('r1'));
    expect(site.local.getItem(KEY)).toBe(sessionOf('r1'));
    expect(written).toEqual([]);
  });
});

describe('followSignOut', () => {
  const listeners: [EventTarget, string, EventListenerOrEventListenerObject][] = [];
  afterEach(() => {
    for (const [target, name, listener] of listeners.splice(0)) {
      target.removeEventListener(name, listener);
    }
    vi.restoreAllMocks();
  });

  function open(hostname: string, jar: Site['jar']) {
    for (const target of [window, document]) {
      const add = target.addEventListener.bind(target);
      vi.spyOn(target, 'addEventListener').mockImplementation(
        (name: string, listener: EventListenerOrEventListenerObject | null) => {
          if (listener === null) return;
          listeners.push([target, name, listener]);
          add(name, listener);
        },
      );
    }
    const signOut = vi.fn(() => Promise.resolve());
    followSignOut({ onAuthStateChange: () => undefined, signOut }, KEY, siteAt(hostname, jar));
    return signOut;
  }

  it('tells an open page that the person signed out on another site, once', () => {
    const { jar } = browser();
    const main = sharedStorage(KEY, siteAt('www.crucinora.com', jar));
    main.setItem(KEY, sessionOf('r1'));
    const signOut = open('nordle.crucinora.com', jar);
    window.dispatchEvent(new Event('focus'));
    expect(signOut).not.toHaveBeenCalled();

    main.removeItem(KEY);
    document.dispatchEvent(new Event('visibilitychange'));
    window.dispatchEvent(new Event('focus'));
    expect(signOut).toHaveBeenCalledTimes(1);
    expect(signOut).toHaveBeenCalledWith({ scope: 'local' });
  });

  it('says nothing to a page nobody was signed in on', () => {
    const signOut = open('nordle.crucinora.com', browser().jar);
    window.dispatchEvent(new Event('focus'));
    expect(signOut).not.toHaveBeenCalled();
  });
});
