# Supabase for Norikub

Norikub has no Supabase project of its own. Its tables are the `norikub` schema in
**CruciNora's** project, beside Nordle's `nordle`, Hanora's `hanora` and Principalities of
Nora's `principalities` (Nora, 22 Nov 2026, `KUB-9`: "It should use the crucinora supabase
project like we did with hanora"). One project is one bill, and one account for a player on
every site. Everything outside `norikub` — CruciNora's tables in `public`, the other games'
schemas, the auth settings, the signup switch, the email templates — belongs to someone else,
and a change there is a `CRU` ticket (or that game's).

A game against the bots needs none of it: it is played and kept on the device
(`apps/web/src/device/`). Supabase is for what is worth keeping beyond one device — games
against friends, results, a leaderboard between friends — and only for a player who signs in.

## What is kept: `norikub.results`

Every finished friends' game, one row for each player who was signed in at the table (`KUB-38`,
1 Jan 2027, as Hanora's `HAN-23`): everyone's names and scores, who won, how it ended, which seats
were bots, which account held each seat, and a `game_id` the rows of one game share.

**The game host writes it, never the page.** A result is the whole table's, so a page writing its
own would let one friend write themselves a win.

- A seat says whose it is by sending its **access token** on the socket
  (`{ type: 'account', accessToken }`) each time one opens, and after signing in at the table. The
  host asks the project's auth server (`GET /auth/v1/user`) whose token that is, and keeps the
  answer in the room, by seat, never in a view.
- The host then tells that seat's own sockets, and no others, whether its games will be kept
  (`{ type: 'account', kept }`, `KUB-56`, 2 Jan 2027, as Hanora's `HAN-32`). It says nothing when it
  has no project or the auth server gave no answer. The page shows it before the deal and under the
  scores, with **Sign in** when it is not kept.
- Storing a table whose game is over queues one row per account (`apps/game/src/room.ts`,
  `withFinishedGame`), and the host inserts them as `service_role`, one request a game. Rows the
  project did not take wait in the room, and the alarm tries again for a day.
- `authenticated` holds SELECT on its own rows and nothing else; `service_role` holds INSERT and
  nothing else. A retry that lands on rows already there is refused as a duplicate, a 409, which
  the host reads as kept.

**The friends' leaderboard** (`KUB-13`) is made on the page from those rows alone
(`packages/core/src/leaderboard.ts`), so nobody's games are read by anybody who was not in them.
Nora's choices, 1 Jan 2027: you and every signed-in person you have finished a game with; only the
games you were both in; games with bots count when two or more people were signed in, and a bot's
win is nobody's; most wins first, then win rate. Two people can therefore see different numbers for
the same friend, which is the point: each board is about the player reading it. It counts the
newest 1,000 games, the most the API returns at once.

What a friend learns of another's account is the opaque id in `players`, and only after finishing
a game with them. Email addresses are in no row and no view.

## Where Norikub's migrations live: CruciNora's repository

Not here. Since `CRU/CRU-24` (17 Nov 2026), `~/src/crucinora` is the one place the shared
project's migrations live and the only repository that pushes them: `db push` refuses while
the database holds a version the pushing repo has no file for, so a second repo pushing would
have to carry every other app's migrations byte for byte. CruciNora's `docs/supabase.md` is the
map of the whole project: which schemas exist, whose they are, and the rule — checked there —
that a game's migration touches only its own schema.

So Norikub has no local stack, no migrations, no schema CI job and no deploy-time schema check
of its own. The supabase layer's closed-signup check is not here either: signup is CruciNora's
setting, and it is open.

## Every schema change

A schema change for Norikub is worked as a Norikub ticket, in CruciNora's repository:

```bash
cd ~/src/crucinora               # a worktree of it, as for any change
npm run db:new -- norikub_<what> # <timestamp>_norikub_<what>.sql, the CLI's timestamp
# write it from supabase/patterns/owned_table.sql — in norikub, the policy in the same file;
# new checks go in supabase/tests/norikub_schema_invariants.sql and norikub_rls_behaviour.sql
npm run db:reset && npm run db:verify
```

The commit there carries `Runway: KUB/KUB-x`. Then CruciNora's Ship it: a Shipit from Nora,
since it changes production schema in a project five apps share; the push to its `main`; and
Nora runs `npm run db:push` from CruciNora's main checkout. Schema first, always: nothing
checks it at deploy time, so Norikub's code that needs it is pushed only after, from here. A
bundle that ships ahead of its schema fails for players instead of failing the deploy.

Migrations are append-only and reach production by `db push`, never the SQL editor (Nora,
21 Oct 2026, `CRU/CRU-10`). A mistake is fixed by the next migration.

## One-time setup — Nora

In this order; none of it can be done from the repo.

1. **The `norikub` schema**: `20261122222136_norikub_schema.sql` in CruciNora's
   `supabase/migrations`, which creates it and touches nothing else. Pushed with
   `npm run db:push` from CruciNora's main checkout.
2. **CruciNora's dashboard → Project Settings → Data API → Exposed schemas**: add `norikub`
   **after** `public`. Until then the API answers every Norikub request with `PGRST106`
   (schema not exposed). The first schema listed is the one a request gets when it names
   none, which is every request crucinora.com makes, so `public` stays first. The list
   applies only on **Save**.
3. **Check it**: `SUPABASE_DB_URL=… npm run db:verify:remote` in `~/src/crucinora` —
   read-only, the structural checks of every schema, Norikub's among them (the session pooler
   connection string; CruciNora's `docs/supabase.md` has it).
4. **GitHub → norarcasey/norikub → Settings → Environments → `production`**:
   `VITE_SUPABASE_URL` and `VITE_SUPABASE_ANON_KEY`, the same two values crucinora.com, Nordle
   and Hanora are built with (Project Settings → API). Both are public, in every bundle; they
   are secrets only so they live in one place, beside the Vercel ones the deploy job reads
   from the same environment. Until they exist the build has no Supabase and the page plays
   as before (`apps/web/src/env.ts`).

5. **The same environment**: `SUPABASE_SERVICE_KEY`, a **secret key** from CruciNora's Project
   Settings → API Keys (`sb_secret_…`), made for Norikub alone so that it can be revoked without
   touching another game. It is what lets the game host keep a finished game (`KUB-38`), and unlike
   the two above it is a real secret: it bypasses row-level security for the whole project. CI's
   `deploy-game` uploads it with each deploy, so it is never `wrangler secret put` from a laptop
   (invariant 5). Until it exists the host keeps nothing and plays as before.

**Not needed while sign-in is by code**: Norikub's origin in Authentication → URL
Configuration. A code is typed, not followed, so no redirect lands on Norikub's site.

**Accounts.** The account is the player's CruciNora account. CruciNora's signup is open and
sign-in is by emailed code, so a friend makes their own by typing their email. What they are
sent is CruciNora's template ("Your CruciNora sign-in code"); wording that names every game
would be a `CRU` ticket. The session is shared too
(`CRU/CRU-69`): signed in on crucinora.com or any game there is signed in on all of them in that
browser, and signing out is the same. `supabase/sharedSession.ts` in `apps/web/src` keeps it, one file in all
six repositories; CruciNora's `docs/supabase.md`, "One sign-in", is the map.

## Locally

```bash
(cd ~/src/crucinora && npm run db:start)   # CruciNora's stack, the one local stack
pnpm db:env                                # apps/web/.env.local and apps/game/.dev.vars, pointing at it
pnpm dev
```

CruciNora's stack is built from every migration, so it has the `norikub` schema beside
everyone else's, as production has; its main checkout's API is on `54721`. `db:env` asks
CruciNora's own scripts for the status, so with `CRUCINORA_DIR` set to a CruciNora worktree it
points at that worktree's stack instead: the way to run Norikub against a migration not yet on
CruciNora's `main`. Two seeded users, `one@example.test` and `two@example.test`; the code
arrives in the local mailbox at the Mailpit URL `supabase status` prints (`54724` for the main
checkout).
