import { describe, expect, it, vi } from 'vitest';

import type { ResultRow } from '../../../packages/core/src/results.ts';
import { keepConfig, keepRows, whoIs, type KeepConfig } from '../src/keep.ts';

const CONFIG: KeepConfig = { url: 'https://project.example', key: 'sb_secret_test' };
const USER = '11111111-1111-1111-1111-111111111111';
const ROW: ResultRow = {
  user_id: USER,
  game_id: '00000000-0000-0000-0000-000000000001',
  seat: 0,
  names: ['Nora', 'Aiko'],
  players: [USER, null],
  bots: [],
  scores: [12, -12],
  winner: 0,
  ending: 'pool-exhausted',
  finished_at: '2027-01-01T21:00:00.000Z',
};

/** A fetch that answers every request with `res`, and remembers what it was asked. */
function answering(res: () => Response) {
  return vi.fn<typeof fetch>(() => Promise.resolve(res()));
}
const failing = vi.fn<typeof fetch>(() => Promise.reject(new TypeError('network')));

function sent(f: ReturnType<typeof answering>) {
  const [input, init] = f.mock.calls[0] ?? [];
  const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input?.url;
  const body = typeof init?.body === 'string' ? init.body : '';
  return { url, headers: new Headers(init?.headers), init, body };
}

describe('keepConfig', () => {
  it('needs both the project and its secret key, or keeps nothing', () => {
    const env = { SUPABASE_URL: 'https://project.example/', SUPABASE_SERVICE_KEY: 'k' };
    expect(keepConfig(env)).toEqual({ url: 'https://project.example', key: 'k' });
    expect(keepConfig({ SUPABASE_URL: env.SUPABASE_URL })).toBeNull();
    expect(keepConfig({ ...env, SUPABASE_SERVICE_KEY: '' })).toBeNull();
    expect(keepConfig({ ...env, SUPABASE_URL: 'not a url' })).toBeNull();
    expect(keepConfig({})).toBeNull();
  });
});

describe('whoIs', () => {
  it('asks the project’s auth server, with the player’s own token as the bearer', async () => {
    const f = answering(() => Response.json({ id: USER, email: 'nora@example.test' }));
    expect(await whoIs(CONFIG, 'player-token', f)).toEqual({ kind: 'account', id: USER });
    const { url, headers } = sent(f);
    expect(url).toBe('https://project.example/auth/v1/user');
    expect(headers.get('Authorization')).toBe('Bearer player-token');
    expect(headers.get('apikey')).toBe(CONFIG.key);
  });

  it.each([401, 403])('takes a %i as the token being no one’s', async (status) => {
    const f = answering(() => new Response('{}', { status }));
    expect(await whoIs(CONFIG, 't', f)).toEqual({ kind: 'refused' });
  });

  it('does not know, rather than guess, when the answer is no answer', async () => {
    expect(await whoIs(CONFIG, 't', failing)).toEqual({ kind: 'unknown' });
    const down = answering(() => new Response('', { status: 503 }));
    expect(await whoIs(CONFIG, 't', down)).toEqual({ kind: 'unknown' });
    const odd = answering(() => Response.json({ id: 'not an id' }));
    expect(await whoIs(CONFIG, 't', odd)).toEqual({ kind: 'unknown' });
    const notJson = answering(() => new Response('<html>'));
    expect(await whoIs(CONFIG, 't', notJson)).toEqual({ kind: 'unknown' });
  });
});

describe('keepRows', () => {
  it('inserts a game’s rows in one request to norikub.results, as the service role', async () => {
    const f = answering(() => new Response(null, { status: 201 }));
    expect(await keepRows(CONFIG, [ROW, ROW], f)).toBe('kept');
    const { url, headers, init, body } = sent(f);
    expect(url).toBe('https://project.example/rest/v1/results');
    expect(init?.method).toBe('POST');
    expect(headers.get('Content-Profile')).toBe('norikub');
    expect(headers.get('apikey')).toBe('sb_secret_test');
    // An sb_secret_ key is not a JWT, so it is never sent as a bearer.
    expect(headers.get('Authorization')).toBeNull();
    expect(JSON.parse(body)).toHaveLength(2);
  });

  it('sends a legacy service_role key, a JWT, as the bearer too', async () => {
    const f = answering(() => new Response(null, { status: 201 }));
    await keepRows({ ...CONFIG, key: 'eyJhbGciOi.legacy.jwt' }, [ROW], f);
    expect(sent(f).headers.get('Authorization')).toBe('Bearer eyJhbGciOi.legacy.jwt');
  });

  it('asks nothing for a game no one signed in to', async () => {
    expect(await keepRows(CONFIG, [], failing)).toBe('kept');
    expect(failing).not.toHaveBeenCalled();
  });

  it('takes a duplicate as already kept: a retry of rows that landed', async () => {
    const f = answering(() => Response.json({ code: '23505' }, { status: 409 }));
    expect(await keepRows(CONFIG, [ROW], f)).toBe('kept');
  });

  it.each([408, 429, 500, 503])('tries a %i again', async (status) => {
    expect(
      await keepRows(
        CONFIG,
        [ROW],
        answering(() => new Response('', { status })),
      ),
    ).toBe('retry');
  });

  it('tries again when the project could not be reached', async () => {
    expect(await keepRows(CONFIG, [ROW], failing)).toBe('retry');
  });

  it('drops rows the project refuses for good, logging the code but never the row', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const f = answering(() =>
      Response.json({ code: '42501', details: 'Nora, Aiko' }, { status: 403 }),
    );
    expect(await keepRows(CONFIG, [ROW], f)).toBe('dropped');
    expect(log).toHaveBeenCalledWith('results refused: 403 42501');
    const bare = answering(() => new Response('', { status: 400 }));
    expect(await keepRows(CONFIG, [ROW], bare)).toBe('dropped');
    expect(log).toHaveBeenLastCalledWith('results refused: 400 no code');
    log.mockRestore();
  });
});
