import { lazy, Suspense, useState } from 'react';

import { AccountPanel } from './account/AccountPanel.tsx';
import { Leaderboard } from './account/Leaderboard.tsx';
import type { Account } from './account/port.ts';
import type { Results } from './account/results.ts';
import { Dialog } from './Dialog.tsx';
import { env } from './env.ts';
import { gameServer } from './online/gameServer.ts';
import { lastTable, newTableCode } from './online/seat.ts';
import './online/friends.css';
import { standing } from '@norikub/core/match';

import { Landing } from './Landing.tsx';
import { MenuButton, MenuDrawer } from './Menu.tsx';
import type { Saved } from './device/gameStore.ts';
import { recordPlay, useFinishCounted } from './plays.ts';
import { UpdateNotice } from './pwa/UpdateNotice.tsx';
import { GameScreen } from './table/GameScreen.tsx';
import { GameSetup } from './table/GameSetup.tsx';
import { matchLine } from './table/messages.ts';
import { FIRST_SETUP, inProgress, newSession, nextGame, setupOf } from './table/session.ts';
import type { Session, Setup } from './table/session.ts';

// auth-js arrives in this chunk, fetched only when the panel is first opened (KUB-29).
const LiveAccountPanel = lazy(() => import('./account/LiveAccountPanel.tsx'));
const LiveLeaderboard = lazy(() => import('./account/LiveLeaderboard.tsx'));

const NO_RESULTS: Results = () => Promise.resolve({ ok: true, rows: [] });

/**
 * `initial` is the game saved on the device. It is shown first while it is in progress; a
 * finished one, or none, opens on the landing, which offers its setup again (KUB-42). A test
 * passes `seed` instead to start at a known deal. `onSave` is handed every session before it
 * is shown (invariant 3), so the state on the device is never behind the screen; one it refuses,
 * because another tab has the game, is not shown at all (KUB-26). `account`
 * left out is the real one, when the build has the Supabase values; null offers no sign-in.
 */
export function App({
  initial,
  seed,
  onSave = () => 'kept',
  account,
  results = NO_RESULTS,
  friends = gameServer(import.meta.env),
}: {
  initial?: Session | undefined;
  seed?: number;
  onSave?: (session: Session) => Saved;
  account?: Account | null;
  /** The kept games the leaderboard is made from, for a test that passes its own `account`. */
  results?: Results;
  /** The game host, or null for a build that cannot seat friends and so does not offer to. */
  friends?: URL | null;
}) {
  // Null is the landing: nothing in progress to show.
  const [session, setSession] = useState<Session | null>(() =>
    initial !== undefined
      ? inProgress(initial)
        ? initial
        : null
      : seed === undefined
        ? null
        : newSession(seed),
  );
  // What Play now deals: the setup of the game saved, then of each one dealt here.
  const [last, setLast] = useState<Setup>(() =>
    initial === undefined ? FIRST_SETUP : setupOf(initial),
  );
  const [accountOpen, setAccountOpen] = useState(false);
  const [leaderboardOpen, setLeaderboardOpen] = useState(false);
  const [dealOpen, setDealOpen] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  // The drawer gives way to what was picked from it, rather than staying open under it.
  const openFromMenu = (open: (value: boolean) => void) => {
    setMenuOpen(false);
    open(true);
  };
  useFinishCounted(session === null ? null : session.game.status.kind === 'over');
  const [tableCode] = useState(() => newTableCode());
  const [backTo] = useState(lastTable);
  const change = (next: Session) => {
    if (onSave(next) === 'elsewhere') return;
    setSession(next);
  };
  const deal = (setup: Setup) => {
    setDealOpen(false);
    setLast(setup);
    change(newSession(Date.now(), setup));
  };
  const next = () => {
    const dealt = session === null ? null : nextGame(session, Date.now());
    if (dealt !== null) change(dealt);
  };
  const friendsLink = friends === null ? null : `/t/${tableCode}`;
  // The last friends' table this device sits at (KUB-35): an installed app opens here, not there.
  const backLink = friends === null || backTo === null ? null : `/t/${backTo}`;
  // A build without the values does not offer sign-in at all, and plays as before.
  const offered = account === undefined ? env !== null : account !== null;
  const closeLeaderboard = () => setLeaderboardOpen(false);
  const leaderboard = leaderboardOpen && (
    <Dialog label="Friends’ leaderboard" onClose={closeLeaderboard}>
      {account === undefined || account === null ? (
        <Suspense fallback={<p className="account">Loading…</p>}>
          <LiveLeaderboard onClose={closeLeaderboard} />
        </Suspense>
      ) : (
        <Leaderboard account={account} results={results} onClose={closeLeaderboard} />
      )}
    </Dialog>
  );
  if (session === null) {
    return (
      <main>
        <UpdateNotice />
        <h1 className="visually-hidden">Norikub</h1>
        <Landing
          last={last}
          onDeal={deal}
          friendsLink={friendsLink}
          backLink={backLink}
          onLeaderboard={offered ? () => setLeaderboardOpen(true) : null}
        />
        {leaderboard}
      </main>
    );
  }
  const { game, match } = session;
  const line = matchLine(match.format, standing(match, game.status, game.players.length));
  return (
    <main>
      <UpdateNotice />
      <h1 className="visually-hidden">Norikub</h1>
      <GameScreen
        session={session}
        onChange={(next) => {
          recordPlay('play');
          change(next);
        }}
        onNewGame={deal}
        onNextGame={next}
        barEnd={
          <>
            {line !== null && <span className="match-line">{line}</span>}
            <MenuButton open={menuOpen} onOpen={() => setMenuOpen(true)} />
          </>
        }
      />
      {menuOpen && (
        <MenuDrawer onClose={() => setMenuOpen(false)}>
          <button type="button" className="menu-item" onClick={() => openFromMenu(setDealOpen)}>
            New game
          </button>
          {backLink !== null && (
            <a className="menu-item" href={backLink}>
              Back to your game
            </a>
          )}
          {offered && (
            <button
              type="button"
              className="menu-item"
              onClick={() => openFromMenu(setLeaderboardOpen)}
            >
              Friends’ leaderboard
            </button>
          )}
          {offered && (
            <button
              type="button"
              className="menu-item"
              onClick={() => openFromMenu(setAccountOpen)}
            >
              Account
            </button>
          )}
        </MenuDrawer>
      )}
      {dealOpen && (
        <Dialog label="New game" onClose={() => setDealOpen(false)}>
          <section className="account">
            <h2>New game</h2>
            {game.status.kind === 'playing' && (
              <p>
                {match.format.kind === 'single'
                  ? 'This game is given up, and a new one dealt as set up here.'
                  : 'This match is given up, and a new one dealt as set up here.'}
              </p>
            )}
            <GameSetup initial={setupOf(session)} action="Deal a new game" onDeal={deal} />
            {friendsLink !== null && (
              // One place to start a game, with bots or with friends (Nora, KUB-50). A new table
              // is a new link; going there leaves this game saved as it is.
              <div className="new-game-friends">
                <p>Or start a table and send its link to friends.</p>
                <a className="play-friends" href={friendsLink}>
                  Play friends
                </a>
              </div>
            )}
          </section>
        </Dialog>
      )}
      {leaderboard}
      {accountOpen && (
        <Dialog label="Account" onClose={() => setAccountOpen(false)}>
          {account === undefined || account === null ? (
            <Suspense fallback={<p className="account">Loading…</p>}>
              <LiveAccountPanel onClose={() => setAccountOpen(false)} />
            </Suspense>
          ) : (
            <AccountPanel account={account} onClose={() => setAccountOpen(false)} />
          )}
        </Dialog>
      )}
    </main>
  );
}
