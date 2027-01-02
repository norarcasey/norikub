import { lazy, Suspense, useEffect, useRef, useState } from 'react';
import type { FormEvent, ReactNode } from 'react';

import { LEVELS } from '@norikub/core/bot';
import type { Level } from '@norikub/core/bot';
import { parse } from '@norikub/core/parse';
import { joinResponseSchema, SITE_REFUSED } from '@norikub/core/protocol';
import type { JoinResponse } from '@norikub/core/protocol';
import { displayNameSchema, MAX_SEATS, refusalSchema } from '@norikub/core/table';
import { z } from 'zod';

import { seatAccount, tellAccount } from '../account/seatAccount.ts';
import { Dialog } from '../Dialog.tsx';
import type { Actions } from '../table/board.ts';
import { MenuButton, MenuDrawer } from '../Menu.tsx';
import { TableScreen } from '../table/GameScreen.tsx';
import { hostRefusalText, tableRefusalText } from '../table/messages.ts';
import {
  awayQuestion,
  botLevel,
  friendsBoard,
  isAway,
  newFriends,
  placeTile,
  probeMove,
  received,
  reconnected,
  sendAddBot,
  sendRemoveBot,
  sendAwayVote,
  sendCancel,
  sendDeal,
  sendTiles,
  sendTurn,
  takeBackTurn,
} from './friends.ts';
import { recordPlay, useFinishCounted } from '../plays.ts';
import type { Friends, Sent } from './friends.ts';
import { tableJoinUrl, tableSocketUrl } from './gameServer.ts';
import { KeptLine } from './KeptLine.tsx';
import { TableLink } from './link.ts';
import type { Link } from './link.ts';
import { forgetSeat, keepSeat, keptSeat, tableCodeOf } from './seat.ts';
import type { KeptSeat } from './seat.ts';
import './friends.css';

const LiveAccountPanel = lazy(() => import('../account/LiveAccountPanel.tsx'));
const LiveLeaderboard = lazy(() => import('../account/LiveLeaderboard.tsx'));

/** Who this device is signed in as, or null in a build with no accounts (KUB-38). */
const signedIn = seatAccount();

/**
 * What `/t/…` shows: the table its code names, or why there is none. `server` is the game
 * host this build was told of (`gameServer.ts`); a build told of none cannot seat anybody.
 */
export function FriendsPage({ pathname, server }: { pathname: string; server: URL | null }) {
  const code = tableCodeOf(pathname);
  if (code === null || server === null) {
    return (
      <Panel>
        <h2>No table here</h2>
        <p>
          {code === null
            ? 'This table link is not complete. Ask whoever sent it to send it again.'
            : 'Playing with friends is not switched on in this build yet.'}
        </p>
        <a href="/">Play the bots</a>
      </Panel>
    );
  }
  return <FriendsTable code={code} server={server} />;
}

/**
 * A friends' table at its own link, `/t/<code>` (KUB-34). Sitting down asks for a name and
 * keeps the seat's token on this device under the code; the socket that token opens is the
 * whole game, every view of it the host's (docs/online.md).
 */
export function FriendsTable({ code, server }: { code: string; server: URL }) {
  const [kept, setKept] = useState<KeptSeat | null>(() => keptSeat(code));
  const [lostSeat, setLostSeat] = useState(false);
  const [friends, setFriends] = useState<Friends>(() => newFriends(rowsOf(keptSeat(code))));
  const [link, setLink] = useState<Link>('connecting');
  const [menuOpen, setMenuOpen] = useState(false);
  const [panel, setPanel] = useState<'account' | 'leaderboard' | null>(null);
  // The away seat whose question this device has put aside with "Not yet", until it is asked
  // about someone else; the bar keeps a way back to it.
  const [putAside, setPutAside] = useState<number | null>(null);
  const socket = useRef<TableLink | null>(null);
  // A cancelled table has nothing more to say: the socket closes, and the seat is forgotten so
  // this device stops offering the way back to it (KUB-52).
  const cancelled = friends.host?.phase === 'cancelled';
  useFinishCounted(
    friends.host?.phase === 'playing' ? friends.host.view.status.kind === 'over' : null,
  );
  const token = cancelled ? null : (kept?.token ?? null);

  useEffect(() => {
    if (cancelled) forgetSeat(code);
  }, [cancelled, code]);

  useEffect(() => {
    if (token === null) return;
    const link = new TableLink(tableSocketUrl(server, code, token), {
      link: setLink,
      reconnected: () => {
        setFriends(reconnected);
        void tellAccount(link, signedIn);
      },
      message: (message) => setFriends((state) => received(state, message)),
      lostSeat: () => {
        forgetSeat(code);
        setLostSeat(true);
        setKept(null);
      },
    });
    socket.current = link;
    link.start();
    // A page iOS suspended wakes with a socket that may be dead and timers that stood still:
    // check at once rather than waiting for them. Offline, probe now, so the page says it is
    // reconnecting within a pong's wait (as Hanora's HAN-5).
    const wake = () => {
      if (document.visibilityState === 'visible') link.wake();
    };
    document.addEventListener('visibilitychange', wake);
    window.addEventListener('pageshow', wake);
    window.addEventListener('online', wake);
    window.addEventListener('offline', wake);
    return () => {
      document.removeEventListener('visibilitychange', wake);
      window.removeEventListener('pageshow', wake);
      window.removeEventListener('online', wake);
      window.removeEventListener('offline', wake);
      socket.current = null;
      link.stop();
    };
  }, [code, server, token]);

  // The rack's layout is this device's, kept beside the seat so a reload finds it as it was.
  useEffect(() => {
    if (kept === null || friends.rows === null || cancelled) return;
    keepSeat(code, { ...kept, rows: friends.rows, startRows: friends.startRows });
  }, [code, kept, friends.rows, friends.startRows, cancelled]);

  if (friends.host?.phase === 'cancelled') {
    const { by, you, names } = friends.host;
    return (
      <Panel>
        <h2>Table {code}</h2>
        <p role="status">{by === you ? 'You' : (names[by] ?? 'A player')} cancelled this table.</p>
        <a href="/">Play the bots</a>
      </Panel>
    );
  }

  if (kept === null) {
    return (
      <SitDown
        code={code}
        server={server}
        lostSeat={lostSeat}
        onSeated={(seat) => {
          keepSeat(code, seat);
          setFriends(newFriends());
          setLink('connecting');
          setKept(seat);
        }}
      />
    );
  }

  // Sent on the open socket, or not made at all: a move made while the socket is down would
  // be shown and never judged.
  const dispatch = (sent: Sent) => {
    if (socket.current?.send(sent.send) === true) setFriends(sent.state);
  };

  // A turn given up to the host is the play counted, not each tile slid about on the way.
  const endTurn = (sent: Sent) => {
    recordPlay('play');
    dispatch(sent);
  };

  // Signing in is offered in both, and a game finished after it should count: the host is told
  // now rather than on the next socket.
  const closePanel = () => {
    setPanel(null);
    if (socket.current !== null) void tellAccount(socket.current, signedIn);
  };

  const onSignIn = signedIn === null ? null : () => setPanel('account');
  // Keyed, and beside the lobby as it is beside the table, so a deal while someone is typing
  // their sign-in code leaves the panel and the code where they are.
  const overlay =
    panel === null ? null : (
      <Dialog
        key="panel"
        label={panel === 'account' ? 'Account' : 'Friends’ leaderboard'}
        onClose={closePanel}
      >
        <Suspense fallback={<p className="account">Loading…</p>}>
          {panel === 'account' ? (
            <LiveAccountPanel onClose={closePanel} />
          ) : (
            <LiveLeaderboard onClose={closePanel} />
          )}
        </Suspense>
      </Dialog>
    );

  const host = friends.host;
  const status = link === 'lost' ? <span className="link-lost">Reconnecting…</span> : null;
  if (host === null) {
    return (
      <Panel>
        <h2>Table {code}</h2>
        <p role="status">{link === 'lost' ? 'Reconnecting…' : 'Connecting…'}</p>
      </Panel>
    );
  }
  if (host.phase === 'seating') {
    return (
      <>
        <Seating
          code={code}
          names={host.names}
          you={host.you}
          away={host.names.map((_, seat) => isAway(friends, seat))}
          bots={host.names.map((_, seat) => botLevel(friends, seat))}
          notes={friends.notes}
          status={status}
          kept={<KeptLine kept={friends.kept} onSignIn={onSignIn} />}
          onAddBot={(level) => dispatch(sendAddBot(friends, level))}
          onRemoveBot={(seat) => dispatch(sendRemoveBot(friends, seat))}
          onDeal={() => dispatch(sendDeal(friends))}
          onCancel={() => dispatch(sendCancel(friends))}
        />
        {overlay}
      </>
    );
  }

  const board = friendsBoard(friends);
  if (board === null) return null;
  const actions: Actions = {
    probe: (m) => probeMove(friends, m),
    place: (m, spot) => dispatch(placeTile(friends, m, spot)),
    send: (tileIds, target) => dispatch(sendTiles(friends, tileIds, target)),
    takeBack: () => dispatch(takeBackTurn(friends)),
    endTurn: () => endTurn(sendTurn(friends, { type: 'end-turn' })),
    draw: (pick) => endTurn(sendTurn(friends, { type: 'draw', pick: pick ?? null })),
  };
  // The first seat deals the next game for the same seats, as it dealt this one.
  const next =
    host.you === 0 ? (
      <button type="button" className="primary" onClick={() => dispatch(sendDeal(friends))}>
        Deal again
      </button>
    ) : (
      <p>Waiting for {host.names[0] ?? 'the first player'} to deal again.</p>
    );
  const question = awayQuestion(friends);
  const asked = question !== null && putAside !== question.seat;
  const awayName = question === null ? '' : (host.names[question.seat] ?? 'the player away');
  const barEnd = (
    <>
      {status}
      {question !== null && !asked ? (
        <button type="button" className="away-reopen" onClick={() => setPutAside(null)}>
          Draw for {awayName}?
        </button>
      ) : null}
      <MenuButton open={menuOpen} onOpen={() => setMenuOpen(true)} />
    </>
  );
  return (
    <>
      <TableScreen
        board={board}
        actions={actions}
        barEnd={barEnd}
        afterScores={
          <>
            <KeptLine kept={friends.kept} ended={friends.endedKept} onSignIn={onSignIn} />
            {next}
          </>
        }
      />
      {question !== null && asked ? (
        <AwayAsk
          name={awayName}
          agreed={question.agreed}
          waitingFor={question.waitingFor.map((seat) => host.names[seat] ?? 'another player')}
          onYes={() => dispatch(sendAwayVote(friends, true))}
          onNotYet={() => {
            if (question.agreed) dispatch(sendAwayVote(friends, false));
            setPutAside(question.seat);
          }}
        />
      ) : null}
      {menuOpen && (
        <MenuDrawer onClose={() => setMenuOpen(false)}>
          <a className="menu-item" href="/">
            Play the bots
          </a>
          {signedIn !== null && (
            <button
              type="button"
              className="menu-item"
              onClick={() => {
                setMenuOpen(false);
                setPanel('leaderboard');
              }}
            >
              Friends’ leaderboard
            </button>
          )}
          <CancelTable
            className="menu-item"
            onCancel={() => {
              setMenuOpen(false);
              dispatch(sendCancel(friends));
            }}
          />
        </MenuDrawer>
      )}
      {overlay}
    </>
  );
}

/**
 * "Draw a tile for <name>?" (Nora, KUB-37): asked of everyone here once the player whose turn
 * it is has been away a minute. The host draws when all of them have said yes; until then a
 * yes can be taken back, and "Not yet" puts the question aside on this device alone.
 */
function AwayAsk({
  name,
  agreed,
  waitingFor,
  onYes,
  onNotYet,
}: {
  name: string;
  agreed: boolean;
  waitingFor: readonly string[];
  onYes: () => void;
  onNotYet: () => void;
}) {
  return (
    <div className="away-veil">
      <section
        className="lobby away-ask"
        role="alertdialog"
        aria-modal="true"
        aria-labelledby="away-ask-title"
      >
        <h2 id="away-ask-title">Draw a tile for {name}?</h2>
        <p>
          {name} has been away for over a minute on their turn. Drawing for them passes the turn on;
          anything they had moved goes back.
        </p>
        {agreed ? (
          <p role="status">
            {waitingFor.length === 0
              ? 'Drawing…'
              : `Waiting for ${listNames(waitingFor)} to agree.`}
          </p>
        ) : (
          <button type="button" className="primary" onClick={onYes}>
            Draw for {name}
          </button>
        )}
        <button type="button" onClick={onNotYet}>
          Not yet
        </button>
      </section>
    </div>
  );
}

function listNames(names: readonly string[]): string {
  if (names.length <= 1) return names.join('');
  return `${names.slice(0, -1).join(', ')} and ${names.at(-1) ?? ''}`;
}

/**
 * Calls the table off for everyone at it, after asking once (KUB-52): one stray tap would
 * otherwise end a game for every friend at the table, and nothing brings it back.
 */
function CancelTable({ className, onCancel }: { className?: string; onCancel: () => void }) {
  const [asking, setAsking] = useState(false);
  if (!asking) {
    return (
      <button type="button" className={className} onClick={() => setAsking(true)}>
        Cancel table
      </button>
    );
  }
  return (
    <div className="cancel-ask" role="group" aria-label="Cancel table">
      <p>End this table for everyone at it? It cannot be undone.</p>
      <button type="button" className={className} onClick={onCancel}>
        Yes, cancel it
      </button>
      <button type="button" className={className} onClick={() => setAsking(false)}>
        Keep the table
      </button>
    </div>
  );
}

function rowsOf(seat: KeptSeat | null) {
  if (seat === null || seat.rows === null) return null;
  return { rows: seat.rows, startRows: seat.startRows ?? seat.rows };
}

function Panel({ children }: { children: ReactNode }) {
  return (
    <div className="lobby-wrap">
      <section className="lobby">{children}</section>
    </div>
  );
}

/**
 * The host's answer to a refused join: `{ refused }`, the core's refusal as `joinRoom` gave it,
 * or the host's own words. Until KUB-52 this read a bare table refusal, which the host never
 * sends, so a full table was "answered in a way this page does not understand".
 */
const joinRefusedSchema = z.object({ refused: z.union([refusalSchema, z.string()]) });

type SatDown = { kind: 'seated'; seat: JoinResponse } | { kind: 'not seated'; text: string };

/**
 * One join, and what to tell the player when it did not seat them. Only a `fetch` that threw
 * is *could not be reached*: until KUB-47 an answer that was not JSON (a 404's `not found`)
 * and a refused origin's bare 403 said that too, and KUB-46's missing site origin passed for
 * a dropped connection.
 */
async function sitDown(url: URL, name: string): Promise<SatDown> {
  let response: Response;
  let text: string;
  try {
    response = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name }),
    });
    text = await response.text();
  } catch {
    return {
      kind: 'not seated',
      text: 'The table could not be reached. Check the connection and try again.',
    };
  }
  const body = jsonOrNull(text);
  const joined = parse(joinResponseSchema, body);
  if (response.ok && joined.ok) return { kind: 'seated', seat: joined.value };
  const refused = parse(joinRefusedSchema, body);
  if (!refused.ok) {
    return {
      kind: 'not seated',
      text: `The game host answered in a way this page does not understand (${response.status}).`,
    };
  }
  const reason = refused.value.refused;
  if (reason === SITE_REFUSED) {
    return {
      kind: 'not seated',
      text: 'This site is not allowed to open tables. Open the table link from the Norikub site.',
    };
  }
  return {
    kind: 'not seated',
    text:
      typeof reason !== 'string'
        ? hostRefusalText(reason)
        : 'The table would not seat you. Try again.',
  };
}

function jsonOrNull(text: string): unknown {
  try {
    const value: unknown = JSON.parse(text);
    return value;
  } catch {
    return null;
  }
}

function SitDown({
  code,
  server,
  lostSeat,
  onSeated,
}: {
  code: string;
  server: URL;
  lostSeat: boolean;
  onSeated: (seat: KeptSeat) => void;
}) {
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [said, setSaid] = useState<string | null>(
    lostSeat ? 'This device’s seat at the table was not found. Sit down again.' : null,
  );

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const parsed = parse(displayNameSchema, name);
    if (!parsed.ok) {
      setSaid('Type a name of up to 24 letters.');
      return;
    }
    setBusy(true);
    setSaid(null);
    const said = await sitDown(tableJoinUrl(server, code), parsed.value);
    setBusy(false);
    if (said.kind === 'seated') onSeated({ ...said.seat, rows: null, startRows: null });
    else setSaid(said.text);
  };

  return (
    <Panel>
      <h2>Table {code}</h2>
      <form onSubmit={(event) => void submit(event)}>
        <label htmlFor="sit-name">Your name</label>
        <input
          id="sit-name"
          autoComplete="nickname"
          maxLength={24}
          value={name}
          onChange={(event) => setName(event.target.value)}
        />
        <button type="submit" className="primary" disabled={busy}>
          Sit down
        </button>
      </form>
      <p role="status">{said}</p>
      <a href="/">Play the bots instead</a>
    </Panel>
  );
}

const LEVEL_LABELS: Readonly<Record<Level, string>> = {
  easy: 'Easy',
  medium: 'Medium',
  hard: 'Hard',
};

function Seating({
  code,
  names,
  you,
  away,
  bots,
  notes,
  status,
  kept,
  onAddBot,
  onRemoveBot,
  onDeal,
  onCancel,
}: {
  code: string;
  names: readonly string[];
  you: number;
  away: readonly boolean[];
  /** The level of the bot in each seat, or null for a person (`KUB-36`). */
  bots: readonly (Level | null)[];
  notes: Friends['notes'];
  status: ReactNode;
  /** Whether the game will be kept for this player, said before the deal (`KUB-56`). */
  kept: ReactNode;
  onAddBot: (level: Level) => void;
  /** Takes the bot in a seat off again, before the deal (`KUB-54`). */
  onRemoveBot: (seat: number) => void;
  onDeal: () => void;
  onCancel: () => void;
}) {
  const link = `${window.location.origin}/t/${code}`;
  const [copied, setCopied] = useState(false);
  const refused = notes.flatMap((note) =>
    note.kind === 'host' && note.refusal.kind === 'table'
      ? [tableRefusalText(note.refusal.refusal)]
      : [],
  );
  return (
    <Panel>
      <h2>Table {code}</h2>
      <p>Send this link to the friends you are playing with:</p>
      <p className="lobby-link">{link}</p>
      <button
        type="button"
        onClick={() => {
          void navigator.clipboard?.writeText(link).then(() => setCopied(true));
        }}
      >
        {copied ? 'Copied' : 'Copy the link'}
      </button>
      <h3>At the table</h3>
      <ol aria-label="Seated">
        {names.map((name, seat) => (
          <li key={seat}>
            {name}
            {seat === you ? ' (you)' : ''}
            {bots[seat] ? ` · ${bots[seat]} bot` : ''}
            {away[seat] === true ? ' · away' : ''}
            {you === 0 && bots[seat] ? (
              <button
                type="button"
                className="remove-bot"
                aria-label={`Take ${name} off the table`}
                onClick={() => onRemoveBot(seat)}
              >
                Take off
              </button>
            ) : null}
          </li>
        ))}
      </ol>
      {you === 0 && names.length < MAX_SEATS ? (
        <div className="add-bot" role="group" aria-label="Add a bot">
          <span>Add a bot:</span>
          {LEVELS.map((level) => (
            <button key={level} type="button" onClick={() => onAddBot(level)}>
              {LEVEL_LABELS[level]}
            </button>
          ))}
        </div>
      ) : null}
      {kept}
      {you === 0 ? (
        <button type="button" className="primary" disabled={names.length < 2} onClick={onDeal}>
          Deal
        </button>
      ) : null}
      <p role="status">
        {refused.length > 0
          ? refused.join(' ')
          : you === 0
            ? names.length < 2
              ? 'Deal once someone else has sat down, or add a bot.'
              : ''
            : `Waiting for ${names[0] ?? 'the first player'} to deal.`}
      </p>
      {status}
      <CancelTable onCancel={onCancel} />
    </Panel>
  );
}
