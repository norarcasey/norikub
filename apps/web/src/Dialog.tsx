import { useEffect } from 'react';
import type { ReactNode } from 'react';

import './account/account.css';

/**
 * Over the table rather than in place of it, unlike Hanora's home page: the game screen holds
 * a bot's turn mid-playback and the tiles tapped so far, and unmounting it would lose both
 * (KUB-29). A tap on the veil or Escape closes it, as Close does. The new-game picker opens
 * the same way (KUB-41).
 */
export function Dialog({
  label,
  onClose,
  children,
}: {
  readonly label: string;
  readonly onClose: () => void;
  readonly children: ReactNode;
}) {
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);
  return (
    <div
      className="account-veil"
      role="dialog"
      aria-modal="true"
      aria-label={label}
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      {children}
    </div>
  );
}
