import { beforeEach, expect, it, vi } from 'vitest';

import { counter, type Deps } from './plays.ts';

const CONFIG = { VITE_SUPABASE_URL: 'https://x.test/', VITE_SUPABASE_ANON_KEY: 'public-key' };
const SESSION_KEY = 'norikub.auth';

const calls: { url: string; init: RequestInit }[] = [];
let day = '2027-01-01';

function deps(over: Partial<Deps> = {}): Deps {
  return {
    live: true,
    config: CONFIG,
    hash: () => '',
    storage: () => localStorage,
    today: () => day,
    fetch: (url, init) => {
      calls.push({ url, init });
      return Promise.resolve(new Response(null, { status: 204 }));
    },
    signedIn: () => localStorage.getItem(SESSION_KEY) !== null,
    token: () => Promise.resolve('their-token'),
    ...over,
  };
}

const settled = () => new Promise((resolve) => setTimeout(resolve, 0));
const bearer = (i: number) => new Headers(calls[i]?.init.headers).get('Authorization');

beforeEach(() => {
  calls.length = 0;
  day = '2027-01-01';
  localStorage.clear();
});

it('says each thing once a day, to CruciNora’s function, as the same browser', async () => {
  const record = counter(deps());
  record('open');
  record('play');
  record('play');
  await settled();
  day = '2027-01-02';
  record('play');
  await settled();
  expect(calls.map((c) => c.url)).toEqual(Array(3).fill('https://x.test/rest/v1/rpc/record_play'));
  const bodies = calls.map((c) => (typeof c.init.body === 'string' ? c.init.body : ''));
  expect(bodies[0]).toMatch(/^\{"p_game":"norikub","p_anon_id":"[0-9a-f-]{36}","p_kind":"open"\}$/);
  expect(bodies[1]).toBe(bodies[0]?.replace('"open"', '"play"'));
  expect(bodies[2]).toBe(bodies[1]);
  expect(new Headers(calls[0]?.init.headers).get('Content-Profile')).toBe('public');
});

it('asks for a token only when signed in, and says a play again once signed in', async () => {
  const token = vi.fn(() => Promise.resolve('their-token'));
  const record = counter(deps({ token }));
  record('play');
  await settled();
  expect(token).not.toHaveBeenCalled();
  expect(bearer(0)).toBe('Bearer public-key');
  localStorage.setItem(SESSION_KEY, '{}');
  record('play');
  await settled();
  expect(bearer(1)).toBe('Bearer their-token');
});

it('tries again at the next move when one could not be sent', async () => {
  const fetch = vi.fn(() => Promise.reject(new Error('offline')));
  const record = counter(deps({ fetch }));
  record('play');
  await settled();
  record('play');
  await settled();
  expect(fetch).toHaveBeenCalledTimes(2);
});

it('counts nothing off the real site, in a build without Supabase, or with no storage', async () => {
  counter(deps({ live: false }))('open');
  counter(deps({ config: null }))('open');
  const refused = () => {
    throw new Error('storage refused');
  };
  counter(deps({ storage: refused }))('open');
  await settled();
  expect(calls).toEqual([]);
});

it('leaves out a browser opened once at #uncounted, until #counted', async () => {
  counter(deps({ hash: () => '#uncounted' }))('open');
  counter(deps())('play');
  await settled();
  expect(calls).toEqual([]);
  counter(deps({ hash: () => '#counted' }))('open');
  await settled();
  expect(calls).toHaveLength(1);
});
