/**
 * resultsOf against a real PostgrestClient, with fetch stubbed: the query is the decision (the
 * schema, the deleted rows left out, the order), so that is what is pinned.
 */
import { PostgrestClient } from '@supabase/postgrest-js';
import { describe, expect, it } from 'vitest';

import { GAMES_COUNTED, resultsOf } from './results.ts';

const ME = '11111111-1111-1111-1111-111111111111';
const ROW = {
  user_id: ME,
  game_id: '00000000-0000-0000-0000-000000000001',
  seat: 0,
  names: ['Nora', 'Kit'],
  players: [ME, null],
  bots: [],
  scores: [12, -12],
  winner: 0,
  ending: 'rack-emptied',
  finished_at: '2027-01-01T21:30:00+00:00',
};

function answering(status: number, body: unknown) {
  const asked: { url: URL; headers: Headers }[] = [];
  const rest = new PostgrestClient('https://project.example/rest/v1', {
    schema: 'norikub',
    fetch: (input, init) => {
      const url = input instanceof Request ? input.url : input;
      asked.push({ url: new URL(url), headers: new Headers(init?.headers) });
      return Promise.resolve(Response.json(body, { status }));
    },
  });
  return { results: resultsOf(rest), asked };
}

describe('resultsOf', () => {
  it('reads the player’s live games from norikub.results, newest first', async () => {
    const { results, asked } = answering(200, [ROW]);
    expect(await results()).toEqual({ ok: true, rows: [ROW] });
    const sent = asked[0];
    if (sent === undefined) throw new Error('nothing was asked');
    expect(sent.url.pathname).toBe('/rest/v1/results');
    expect(sent.headers.get('Accept-Profile')).toBe('norikub');
    expect(sent.url.searchParams.get('deleted_at')).toBe('is.null');
    expect(sent.url.searchParams.get('order')).toBe('finished_at.desc');
    expect(sent.url.searchParams.get('limit')).toBe(String(GAMES_COUNTED));
    // Row-level security picks the player's own rows; the page names no user.
    expect(sent.url.searchParams.has('user_id')).toBe(false);
  });

  it('says what the project said when it refuses', async () => {
    const { results } = answering(406, { message: 'The schema must be one of the following' });
    expect(await results()).toEqual({
      ok: false,
      message: 'The schema must be one of the following',
    });
  });

  it('refuses rows that are not games, rather than rank by them', async () => {
    const { results } = answering(200, [{ ...ROW, winner: 7 }]);
    expect(await results()).toEqual({ ok: false, message: 'Your games could not be read.' });
  });
});
