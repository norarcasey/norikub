import type { TableClientMessage } from '@norikub/core/protocol';

import { env } from '../env.ts';
import { hasStoredSession } from '../supabase/session.ts';

/** The signed-in account's current access token, or null when nobody is signed in here. */
export type SeatAccount = () => Promise<string | null>;

/**
 * Who this device is signed in as, for a friends' table to tell the game host (`KUB-38`, as
 * Hanora's `HAN-23`), so a game finished there is kept for the account. Null for a build without
 * Supabase: such a page has no accounts, and says nothing.
 *
 * auth-js is loaded only when there is a session to read, so a friend who only follows a link
 * never loads it. `getSession` refreshes a token that has expired, so what is sent is current.
 */
export function seatAccount(): SeatAccount | null {
  if (env === null) return null;
  return async () => {
    if (!hasStoredSession()) return null;
    const { auth } = await import('../supabase/client.ts');
    return (await auth.getSession()).data.session?.access_token ?? null;
  };
}

/**
 * Tells the host whose this seat is. Said on every socket that opens, so a seat taken before
 * signing in counts and a sign-out elsewhere is heard on the next one. A link that has closed
 * meanwhile sends nothing, and its next socket says it again.
 */
export async function tellAccount(
  link: { readonly send: (messages: readonly TableClientMessage[]) => boolean },
  account: SeatAccount | null,
): Promise<void> {
  if (account === null) return;
  let accessToken: string | null;
  try {
    accessToken = await account();
  } catch {
    // auth-js would not load or answer: say nothing, and the host keeps what it had.
    return;
  }
  link.send([{ type: 'account', accessToken }]);
}
