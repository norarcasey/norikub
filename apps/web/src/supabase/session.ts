import { sharedStorage } from './sharedSession.ts';

/**
 * Where auth-js keeps this origin's session (client.ts's `storageKey`). Its own module, with
 * nothing else in it, so a screen can ask whether anyone is signed in here without loading
 * auth-js to find out, as Hanora's does (HAN-23 there).
 */
export const AUTH_STORAGE_KEY = 'norikub.auth';

/**
 * Whether there is a session at all, this site's or one shared by another on the domain. Not
 * whether it is valid: auth-js decides that, and is loaded to, only when this says there is
 * something to decide.
 */
export function hasStoredSession(): boolean {
  try {
    return sharedStorage(AUTH_STORAGE_KEY).getItem(AUTH_STORAGE_KEY) !== null;
  } catch {
    // Storage refused (a private window, blocked site data): no session can have been kept.
    return false;
  }
}
