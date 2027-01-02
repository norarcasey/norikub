import { useCallback, useSyncExternalStore } from 'react';

import { Dialog } from '../Dialog.tsx';
import type { GameStore } from './gameStore.ts';

type Watched = Pick<GameStore, 'elsewhere' | 'onRefused'>;

/**
 * Over the whole page once another tab has saved the game (KUB-26): what is under it is an old
 * position, and the store refuses every move made on it. It cannot be closed, because there is
 * nothing to go back to; the way on is to load the game as the other tab left it.
 *
 * A reload rather than a second `load()` in place: the other tab may be running a newer build,
 * and a save this one cannot read would open the landing, ready to deal over it.
 */
export function ElsewhereNotice({
  store,
  reload = () => window.location.reload(),
}: {
  readonly store: Watched;
  readonly reload?: () => void;
}) {
  const subscribe = useCallback((changed: () => void) => watch(store, changed), [store]);
  if (!useSyncExternalStore(subscribe, store.elsewhere)) return null;
  return (
    <Dialog label="Playing in another tab" onClose={() => {}}>
      <section className="account">
        <h2>Playing in another tab</h2>
        <p>
          Your game has moved on in another tab or window, so this one shows an old position. Play
          here to carry on from the latest move.
        </p>
        <button type="button" autoFocus onClick={reload}>
          Play here
        </button>
      </section>
    </Dialog>
  );
}

/**
 * `storage` fires in every tab but the one that wrote. Coming back into view asks again, for a
 * page that was frozen while the other one played, and a refused save says so itself: nothing
 * changes on screen when a move is refused, so without it the move would vanish unexplained.
 */
function watch(store: Watched, changed: () => void): () => void {
  const stop = store.onRefused(changed);
  window.addEventListener('storage', changed);
  document.addEventListener('visibilitychange', changed);
  return () => {
    stop();
    window.removeEventListener('storage', changed);
    document.removeEventListener('visibilitychange', changed);
  };
}
