import { leaderboard } from '@norikub/core/leaderboard';
import { useEffect, useState } from 'react';

import { AccountPanel } from './AccountPanel.tsx';
import type { Account } from './port.ts';
import type { Results, ResultsOutcome } from './results.ts';
import './account.css';

/**
 * Who has won most among the people you play with (`KUB-13`). Each player has their own, made by
 * the core from the games kept for them alone (`leaderboard.ts`): only people they have finished
 * a game with are on it, and only the games they were in are counted.
 *
 * Signing in is offered here because a friend who comes for the board is the one who needs it:
 * games are kept only for players who are signed in.
 */
export function Leaderboard({
  account,
  results,
  onClose,
}: {
  readonly account: Account;
  readonly results: Results;
  readonly onClose: () => void;
}) {
  // Undefined until auth has answered.
  const [email, setEmail] = useState<string | null | undefined>(undefined);
  const [signingIn, setSigningIn] = useState(false);

  useEffect(() => {
    let live = true;
    const show = (signedIn: string | null) => {
      if (live) setEmail(signedIn);
    };
    const stop = account.watch(show);
    void account.current().then(show);
    return () => {
      live = false;
      stop();
    };
  }, [account]);

  if (email === null && signingIn) {
    return <AccountPanel account={account} onClose={() => setSigningIn(false)} />;
  }
  return (
    <section className="account" aria-labelledby="leaderboard-title">
      <h2 id="leaderboard-title">Friends’ leaderboard</h2>
      {email === undefined && <p>Loading…</p>}
      {email === null && (
        <>
          <p>
            Sign in to see who has won most among the friends you play with. Games are counted from
            when you and a friend are both signed in.
          </p>
          <button type="button" onClick={() => setSigningIn(true)}>
            Sign in
          </button>
        </>
      )}
      {/* Keyed, so another account's games are never shown while this one's are on their way. */}
      {typeof email === 'string' && <Board key={email} results={results} />}
      <button type="button" className="account-quiet" onClick={onClose}>
        Close
      </button>
    </section>
  );
}

function Board({ results }: { readonly results: Results }) {
  const [shown, setShown] = useState<ResultsOutcome | null>(null);
  useEffect(() => {
    let live = true;
    void results().then((outcome) => {
      if (live) setShown(outcome);
    });
    return () => {
      live = false;
    };
  }, [results]);

  if (shown === null) return <p>Loading…</p>;
  if (!shown.ok) {
    return (
      <p className="account-error" role="alert">
        {shown.message}
      </p>
    );
  }
  const ranked = leaderboard(shown.rows);
  if (ranked.length === 0) {
    return (
      <p>
        No games yet. A game counts when it is finished at a friends’ table with at least two people
        signed in.
      </p>
    );
  }
  return (
    <>
      <table className="leaderboard">
        <thead>
          <tr>
            <th scope="col">
              <span className="visually-hidden">Place</span>
            </th>
            <th scope="col">Player</th>
            <th scope="col">Won</th>
            <th scope="col">Played</th>
          </tr>
        </thead>
        <tbody>
          {ranked.map((person) => (
            <tr key={person.player} className={person.you ? 'leaderboard-you' : undefined}>
              <td>{person.place}</td>
              <th scope="row">
                {person.name}
                {person.you ? ' (you)' : ''}
              </th>
              <td>{person.won}</td>
              <td>{person.played}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="leaderboard-note">
        Only games you played in are counted, so a friend’s wins are the ones at a table with you.
      </p>
    </>
  );
}
