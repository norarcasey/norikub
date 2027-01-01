import { describe, expect, it, vi } from 'vitest';

import { tellAccount } from './seatAccount.ts';

describe('telling the host whose seat this is (KUB-38)', () => {
  const link = () => ({ send: vi.fn(() => true) });

  it('sends the token, or null when nobody is signed in', async () => {
    const to = link();
    await tellAccount(to, () => Promise.resolve('jwt'));
    await tellAccount(to, () => Promise.resolve(null));
    expect(to.send.mock.calls).toEqual([
      [[{ type: 'account', accessToken: 'jwt' }]],
      [[{ type: 'account', accessToken: null }]],
    ]);
  });

  it('says nothing for a build without accounts, or when auth will not answer', async () => {
    const to = link();
    await tellAccount(to, null);
    await tellAccount(to, () => Promise.reject(new Error('chunk failed')));
    expect(to.send).not.toHaveBeenCalled();
  });
});
