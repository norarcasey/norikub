/**
 * Whether games finished at this table are kept for this player, and so count on the friends'
 * leaderboard (`KUB-56`, as Hanora's `HAN-32`), with the way to sign in when they are not. It is
 * the host's word, since the page cannot know that a token it sent was refused; nothing is shown
 * until the host has said, which a host keeping no games never does.
 *
 * `ended` is what the host had said when the game on screen finished. The two differ for someone
 * who signs in at the scores: that game is already gone, and saying it was kept would be false.
 * Left out before the deal; null when this page did not see the game end, as after a reload, and
 * then the line says nothing of that game.
 */
export function KeptLine({
  kept,
  ended,
  onSignIn,
}: {
  readonly kept: boolean | null;
  readonly ended?: boolean | null;
  /** Opens the sign-in panel; null in a build with no accounts, which has none to open. */
  readonly onSignIn: (() => void) | null;
}) {
  if (kept === null) return null;
  return (
    <div className="kept">
      <p>{keptText(kept, ended ?? null)}</p>
      {!kept && onSignIn !== null ? (
        <button type="button" onClick={onSignIn}>
          Sign in
        </button>
      ) : null}
    </div>
  );
}

function keptText(kept: boolean, ended: boolean | null): string {
  if (ended === true) return 'This game is kept for your friends’ leaderboard.';
  if (ended === false) {
    return kept
      ? 'You’re signed in now. This game was not kept, but your next one here will be.'
      : 'This game was not kept for your friends’ leaderboard. Sign in, and your next one will be.';
  }
  return kept
    ? 'You’re signed in. Games you finish here are kept for your friends’ leaderboard.'
    : 'You’re not signed in. Sign in, and games you finish here are kept for your friends’ leaderboard.';
}
