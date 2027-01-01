import type { ResultRow } from '@norikub/core/results';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import { Leaderboard } from './Leaderboard.tsx';
import type { Account } from './port.ts';
import type { Results } from './results.ts';

const ME = '11111111-1111-1111-1111-111111111111';
const KIT = '22222222-2222-2222-2222-222222222222';
const won: ResultRow = {
  user_id: ME,
  game_id: '00000000-0000-0000-0000-000000000001',
  seat: 0,
  names: ['Nora', 'Kit', 'Erik'],
  players: [ME, KIT, null],
  bots: [2],
  scores: [-10, 30, -20],
  winner: 1,
  ending: 'rack-emptied',
  finished_at: '2027-01-01T21:30:00.000Z',
};

/** An account whose sign-in and sign-out the test makes happen with `become`. */
function fake(signedIn: string | null) {
  const listeners = new Set<(email: string | null) => void>();
  const account: Account = {
    current: () => Promise.resolve(signedIn),
    watch: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    sendCode: () => Promise.resolve({ ok: true }),
    verifyCode: () => Promise.resolve({ ok: true }),
    signOut: () => Promise.resolve({ ok: true }),
  };
  return { account, become: (email: string | null) => listeners.forEach((l) => l(email)) };
}

const settle = () =>
  act(async () => {
    await Promise.resolve();
  });
const answering = (rows: readonly ResultRow[]) =>
  vi.fn<Results>(() => Promise.resolve({ ok: true, rows }));

describe('the friends’ leaderboard (KUB-13)', () => {
  it('lists you and your friends, most wins first, and no bot', async () => {
    const { account } = fake('nora@example.test');
    render(<Leaderboard account={account} results={answering([won])} onClose={() => {}} />);
    await settle();
    const rows = screen
      .getAllByRole('row')
      .map((row) => [...row.children].map((c) => c.textContent));
    expect(rows).toEqual([
      ['Place', 'Player', 'Won', 'Played'],
      ['1', 'Kit', '1', '1'],
      ['2', 'Nora (you)', '0', '1'],
    ]);
  });

  it('asks for no games before sign-in, offers it, and shows the board once signed in', async () => {
    const { account, become } = fake(null);
    const results = answering([won]);
    render(<Leaderboard account={account} results={results} onClose={() => {}} />);
    await settle();
    expect(results).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Sign in' }));
    await settle();
    expect(screen.getByLabelText('Email')).toBeTruthy();
    act(() => become('nora@example.test'));
    await settle();
    expect(screen.getByRole('table')).toBeTruthy();
    act(() => become(null));
    expect(screen.queryByRole('table')).toBeNull();
  });

  it('says how a game comes to count when none has', async () => {
    const { account } = fake('nora@example.test');
    const alone = { ...won, players: [ME, null, null] };
    render(<Leaderboard account={account} results={answering([alone])} onClose={() => {}} />);
    await settle();
    expect(screen.getByText(/at least two people signed in/)).toBeTruthy();
  });

  it('says why the games could not be read', async () => {
    const { account } = fake('nora@example.test');
    const results: Results = () => Promise.resolve({ ok: false, message: 'offline' });
    render(<Leaderboard account={account} results={results} onClose={() => {}} />);
    await settle();
    expect(screen.getByRole('alert').textContent).toBe('offline');
  });
});
