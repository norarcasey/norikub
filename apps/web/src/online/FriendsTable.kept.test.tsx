import { act, fireEvent, render, screen } from '@testing-library/react';
import { deal, newTable, sitDown, tableViewFor } from '@norikub/core/table';
import type { Table } from '@norikub/core/table';
import type { TableMessage } from '@norikub/core/protocol';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { FriendsPage } from './FriendsTable.tsx';
import { keepSeat } from './seat.ts';

/** A build with accounts, where nobody is signed in until the test says so. */
const device = vi.hoisted((): { token: string | null } => ({ token: null }));
vi.mock('../account/seatAccount.ts', async (original) => ({
  ...(await original<object>()),
  seatAccount: () => () => Promise.resolve(device.token),
}));
vi.mock('../account/LiveAccountPanel.tsx', () => ({
  default: ({ onClose }: { onClose: () => void }) => (
    <section>
      <input aria-label="Code" />
      <button type="button" onClick={onClose}>
        Close
      </button>
    </section>
  ),
}));

class FakeSocket extends EventTarget {
  static readonly OPEN = 1;
  static last: FakeSocket | null = null;
  readonly readyState = 1;
  readonly sent: unknown[] = [];
  constructor() {
    super();
    FakeSocket.last = this;
  }
  send(data: string): void {
    this.sent.push(JSON.parse(data));
  }
  close(): void {}
  hears(message: TableMessage): void {
    this.dispatchEvent(new MessageEvent('message', { data: JSON.stringify(message) }));
  }
}

beforeEach(() => {
  device.token = null;
  vi.stubGlobal('WebSocket', FakeSocket);
  keepSeat('abcd', { token: 'a-token-of-16-or-more', seat: 1, rows: null, startRows: null });
});
afterEach(() => {
  vi.unstubAllGlobals();
  localStorage.clear();
});

function seated(): Table {
  let table = newTable();
  for (const name of ['Ana', 'Bo']) {
    const sat = sitDown(table, name);
    if (!sat.ok) throw new Error('not seated');
    table = sat.value.table;
  }
  return table;
}

it('offers sign-in before the deal, keeps the panel open through it, and tells the host after', async () => {
  render(<FriendsPage pathname="/t/abcd" server={new URL('https://game.example')} />);
  const socket = FakeSocket.last;
  if (socket === null) throw new Error('no socket');
  const table = seated();
  await act(async () => {
    socket.dispatchEvent(new Event('open'));
    await Promise.resolve();
  });
  expect(socket.sent).toEqual([{ type: 'account', accessToken: null }]);
  act(() => socket.hears({ type: 'view', table: tableViewFor(table, 1) }));
  expect(screen.queryByText(/signed in/)).toBeNull();
  act(() => socket.hears({ type: 'account', kept: false }));
  expect(screen.getByText(/You’re not signed in/)).toBeTruthy();

  fireEvent.click(screen.getByRole('button', { name: 'Sign in' }));
  const code = await screen.findByLabelText('Code');
  fireEvent.change(code, { target: { value: '1234' } });
  const dealt = deal(table, 0, 7);
  if (!dealt.ok) throw new Error('not dealt');
  act(() => socket.hears({ type: 'view', table: tableViewFor(dealt.value, 1) }));
  expect(screen.queryByText(/You’re not signed in/)).toBeNull();
  expect(screen.getByLabelText<HTMLInputElement>('Code').value).toBe('1234');

  device.token = 'token-bo';
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    await Promise.resolve();
  });
  expect(socket.sent.at(-1)).toEqual({ type: 'account', accessToken: 'token-bo' });
  expect(screen.queryByLabelText('Code')).toBeNull();
});
