import { auth, supabase } from '../supabase/client.ts';
import { Leaderboard } from './Leaderboard.tsx';
import { accountOf } from './port.ts';
import { resultsOf } from './results.ts';

/** The leaderboard wired to the real client, loaded lazily for `LiveAccountPanel`'s reasons. */
const account = accountOf(auth);
const results = resultsOf(supabase);

export default function LiveLeaderboard({ onClose }: { readonly onClose: () => void }) {
  return <Leaderboard account={account} results={results} onClose={onClose} />;
}
