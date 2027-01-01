# Playing friends online

Decided in `KUB-12`, 22 Nov 2026: **one Cloudflare Durable Object per table, as Hanora
does it.** Nora reviews it with the ticket. The core's half (`KUB-32`) and the host
(`KUB-33`) are built; the tickets that build the rest are listed at the end.

## Why not compare the hosts again

Hanora asked the same question a week earlier (`HAN/HAN-1`, 15 Nov 2026) against the same
three constraints Norikub has: hidden racks (here invariant 2), one judge of every move
(invariant 1), and a game that survives a reload (invariant 3). It compared a Durable Object
per game, Vercel functions over Upstash Redis, a new Supabase project, a schema in a shared
Supabase project and PartyKit, with each provider's limits read on the day; Hanora's
`docs/game-host.md` has the comparison and the reasons the others lost. The Durable Object won
at $0 a month on the Workers Free plan.

It has since been played for real. Hanora's host has deployed through CI since 16 Nov 2026
(`hanora-game.noratsu.workers.dev`), and Nora's note on this ticket is _"We did this with
Hanora and it worked really well."_ Nothing about Norikub changes the comparison: its data
already lives in CruciNora's project (invariant 8), so a game kept there would have the same
problems Hanora found (rules in Deno or Postgres, a row per seat's view behind row-level
security), and Norikub's sockets would be cut at 300 s on Vercel exactly as Hanora's would.

What Norikub needs that Hanora did not is in **What is Norikub's own**, below.

## The shape

- **`apps/game`**, a Cloudflare Worker named `norikub-game`, on the same Cloudflare account
  as Hanora's. Each table is one object, `idFromName('table:<code>')`, which Cloudflare runs
  as one instance handed one event at a time, so two messages at once are judged one after the
  other with no lock written here. The object stores the table, the game and each seat's
  token as one row in its SQLite storage, **written before anything is sent** (invariant 3).
- **It runs `packages/core` by relative path**, the copy the page runs. Core imports only
  zod, so it runs in a Worker unchanged, as Hanora's does. The messages both sides send are a
  zod schema in `packages/core/src/protocol.ts`, so each parses the other with one schema.
- **Each socket is sent its own seat's view** (`seatView`), never the game. The other racks
  and the pool never leave the object, so invariant 2 holds for people as it already holds for
  the bots. The seat rides on the socket as its server-side attachment, from the token it
  connected with; a seat named in a message is ignored.
- **The Worker checks every socket's `Origin`** against the site's (`SITE_ORIGINS`, plus any
  `http://localhost` port), since `*.workers.dev` is a second origin. Another origin's
  request is refused with `{ refused: 'site' }` and CORS headers naming it, so the refused page
  can say _this site is not allowed_ rather than _could not be reached_; it touches no table.
  CI's `check-origins` holds every production domain of the Vercel project to the deployed
  host after each deploy (`KUB-47`).
- **CI deploys it** in a `deploy-game` job behind `gate`, as Hanora's does, and never a
  `wrangler deploy` from the laptop: invariant 5 then covers both hosts.
- **`pnpm dev`** runs Vite and `wrangler dev` together, with no account.

## Deploying it

Built in `KUB-33`. `apps/game/wrangler.jsonc` names the Worker `norikub-game` and its object
class `Table`, created by a `new_sqlite_classes` migration (the Free plan has only SQLite
objects). `pnpm dev` runs Vite and `wrangler dev` together; the page finds the host at
`VITE_GAME_SERVER`, or `http://localhost:8787` in dev (`apps/web/src/online/gameServer.ts`).
`apps/game/test/worker.test.ts` starts the Worker in workerd through the pinned wrangler's
`createTestHarness` and runs in the gate.

### Turning it on (Nora)

On the Cloudflare account Hanora's host is already on (`noratsu.workers.dev`):

1. An API token from the "Edit Cloudflare Workers" template, limited to that account.
   Hanora's token works if it is scoped to the account rather than to one Worker.
2. In GitHub, this repository's environment `production`: secrets `CLOUDFLARE_API_TOKEN`
   and `CLOUDFLARE_ACCOUNT_ID`. Then the repository variable `ENABLE_CLOUDFLARE_DEPLOY` =
   `true`.
3. Push (or re-run CI on `main`). The `deploy-game` log prints the Worker's address,
   `https://norikub-game.noratsu.workers.dev`.
4. Set the repository variable `GAME_SERVER_URL` to that address, and re-run CI so the page
   is built knowing it.

## What is Norikub's own

### A turn is shared while it is played

Hanora's moves are one message each, judged as they arrive. A Norikub turn is long, and the
table is reworked freely on the way (invariant 4), so the object holds the **turn in
progress**, the core's `Turn`, beside the game:

| The page sends        | The object runs           | Then                                     |
| --------------------- | ------------------------- | ---------------------------------------- |
| `{type:'move', move}` | `move(turn, move)`        | stores the turn, sends every seat a view |
| `{type:'take-back'}`  | `takeBack(turn)`          | the same                                 |
| `{type:'end-turn'}`   | `endTurn(turn)`           | faults to the sender alone; else stores  |
| `{type:'draw', pick}` | `drawInstead(turn, pick)` | the new game, stored, then views         |

Only the seat whose turn it is may send any of them; anything else is refused to its sender
alone. The page applies its own moves at once with the same `move`, so a drag feels as it does
against the bots, and takes the object's view when it comes; since both ran one copy of the
rules, they only disagree when the page was stale, and then the object's wins.

**Every seat sees the table being reworked, live**, as at a real table: the working table
and the mover's working tile count. The mover's working rack is in the mover's view alone.
This means a tile put down and taken back is seen by the others for a moment, which is also
true at a real table. If Nora would rather the others see only the judged end of each turn,
the object sends them the turn's `start` instead and nothing else changes.

Because the turn is stored, a reload, a lost signal or a second device puts the mover back
with the table exactly as they had reworked it: invariant 3 holds mid-turn, which the bot game
on one device already does through `resumeTurn`.

How the mover's own rack is laid out (the three rows and their slots, `KUB-20`, `KUB-22`) is
not a game move, so it stays on the device and never reaches the object.

### Drawing by pick

`draw(game, pick)` takes a place in the pool. The pool is shuffled once at the deal and only
ever loses tiles, so a place says nothing about the tile there, and the object can tell every
seat where a tile was taken from (`drewAt`) so each page's scattered pile (`KUB-25`) loses the
same tile. The tile itself goes to the drawer's view alone, and the face-down flight (`KUB-21`)
goes to everyone else.

### The deal

Seats are taken in the order friends sit down, two to four. The first seat deals once two
or more are seated, as in Hanora; the object deals with a seed from
`crypto.getRandomValues` that it neither stores nor sends (the dealt pool is in the game).
Who plays first is a random seat at the deal, so sitting down first is not an advantage.

### Bots at a friends' table

Built in `KUB-36`, 23 Nov 2026. Before the deal the first seat can give the next empty seat to
a bot (`{type:'add-bot', level, name}`), easy, medium or hard, playing as the first of that
level's characters not already at the table, as in the bot game. A bot takes a seat as a friend
sitting down would, so a friend who comes after it sits after it; the table keeps
`bots: [{seat, level}]`, and a bot's seat has no token, so no device can speak for it. One
friend and bots is a table too, though the bot game on the device is the better way to play it.

Whenever the turn may have passed (a deal, an ended turn, a draw, a draw for an away seat), the
object plays every bot whose turn it now is, in the same event: core's `botTurn` runs
`takeBotTurn`, the same call the bot game makes on the device, so the bot is handed its seat's
`seatView` and nothing more (invariant 2), and what it proposes goes through the engine like
any player's turn. Each turn is stored, then every seat is sent `bot-turn` with its moves
(empty when it drew), then `drew` if it drew, then its view. The turn therefore only ever rests
with a person, and a bot is never away: it is not asked about, nor asked to vote, when a person
is away on their turn.

The page plays a bot's turn back from those moves: it never saw the bot's rack, so it takes the
tiles the bot played from the table in the view that follows, and replays the moves over the
table the turn began with through core's `move`. Bots that play one after another are shown one
after another, after the turn that passed to them, rather than each replacing the last.

`apps/game/test/worker.test.ts` plays two friends and two bots to the end through the host in
workerd; `packages/core/src/table.test.ts` plays twenty such games and checks every bot was
handed exactly its seat view and no tile of another rack or the pool; `e2e/bots.spec.ts`
plays one through two browsers.

## Invites

A table is a link, `/t/<code>`, made by whoever starts it and sent to friends by whatever they
already use to talk. There is no list of tables, no endpoint that finds one and no way to
reach a table except its code, so non-goal 2 (no strangers, no matchmaking) holds by
construction. The code is random and long enough not to be guessed; a friend who has it sits
down by name.

## Cancelling a table

Built in `KUB-52`, 22 Nov 2026. Any seated player can call the table off for everyone, from
the seating panel or the game bar's menu, after one "are you sure": before the deal, mid-game
or between games. Not the first seat alone, though it deals: friends who have stopped should
not need whoever started the table to be there to end it.

It is a third phase of the core's table, `cancelled`, which keeps the names and who called it
off. It is for good: every later sit-down, deal, move and second cancel is refused with the
table refusal `cancelled`, so the code never becomes a fresh table that a stale link seats
someone at. The object keeps the row rather than deleting it, so a device that was offline
learns on its next connect that the table was cancelled. On a cancelled view the page closes
its socket and forgets its seat, so "Back to your game" stops offering the table.

## Who you are, and why sign-in is not needed to play

Sitting down answers a **seat token**, kept in the device's own storage under the table's
code. Reconnecting with it puts the device back in its seat; a token the table never gave out
is answered with a socket closed at once with its own close code, so the page can tell "sit
down again" from "try again". A device that loses its token (cleared site data) loses the seat.

The ticket said online play needs sign-in first. It does not, as Hanora found: a seat is a
token, not an account. **Sign-in (`KUB-29`) is needed only to keep results between games**,
which is what the friends' leaderboard (`KUB-13`) is built from. Built in `KUB-38`, 1 Jan 2027, as
Hanora's `HAN-23` (`docs/supabase.md`, "What is kept"): a seat says whose it is with its access
token, the object asks CruciNora's project whose that is, and however the game ends (a turn, a
draw for an away seat, a bot's turn) the object writes one row per signed-in seat to
`norikub.results`, with the service key as a Worker secret uploaded by `deploy-game`.

## Who is here, and a player who is away

As Hanora (`HAN-5`): each socket accepted or closed sends every seat who is connected; a seat
with no device connected shows as away, never gone. Pages ping every 25 s, answered by the
runtime without waking the object, and while any socket is open an alarm closes sockets
silent for 50 s, because a phone that loses signal rarely closes its socket. Hanora measured
a lost device shown as away in 59 s and back in its seat 30 ms after the network returned.

Built in `KUB-35`, 22 Nov 2026: `apps/game/src/presence.ts` is Hanora's, unchanged, and the
page's socket is `apps/web/src/online/link.ts` (Hanora's `TableConnection`): a ping met by
nothing within 10 s, or a socket that hears nothing within 10 s of opening, is dropped and
tried again, and a page that wakes, comes online or goes offline checks at once and skips any
backoff. The opponents in the game bar, and the seated list before the deal, say who is away.
An installed app opens at `/`, so the start screen (`KUB-42`) and the bot game's bar both
offer **Back to your game** for the last table the device holds a seat at.

Measured with `e2e/presence.spec.ts` (`pnpm e2e`), two Chromium contexts through
`wrangler dev`, twice, on 22 Nov 2026:

| What                                                    | Took           |
| ------------------------------------------------------- | -------------- |
| A closed page shown away to the others                  | 13 ms, 13 ms   |
| The page reopened from "Back to your game", in its seat | 246 ms, 264 ms |
| An offline page saying "Reconnecting…" to its player    | 10.4 s, 10.4 s |
| An offline device shown away to the others              | 59.3 s, 58.9 s |
| Back online, shown here again to the others             | 25 ms, 26 ms   |

The offline time is the sweep's: up to 50 s since the socket was last heard, found at the
next 15 s sweep. It and `e2e/away.spec.ts` (`KUB-37`) are the slow tests in `pnpm e2e`,
about a minute and a quarter each, and the only tests of the sweep against the real runtime.

What Hanora never needed, and Norikub does: in a turn-based game, **an away player stalls
everyone**.

## A player who is away on their turn

Nora's choice (`KUB-37`, 22 Nov 2026): no turn limit and no bot standing in. Once the player
whose turn it is has been away a minute, everyone else at the table is asked **"Draw a tile
for <name>?"**, and when every one of them has said yes the host draws for that player, just
as if they had pressed Draw: whatever they had moved on the table goes back, unjudged, and
the turn passes on. A yes can be taken back; "Not yet" puts the question aside on that device,
with a button in the game bar to bring it back. A player who returns before then plays their
own turn and the question goes away.

- **The rules are the core's** (`packages/core/src/away.ts`, invariant 1): who is asked (the
  seats that are here, other than the away one), when (`AWAY_TURN_MS`, a minute from the
  later of the turn reaching the seat and the seat going away, so a player who stepped out
  during the others' turns still gets their minute), and when it carries. If the last one who
  had not agreed goes away too, everyone still here has agreed, and it carries.
- **The host keeps the stall** (whose turn, since when, who said yes) in its room row beside
  the table, since it is about presence and time, which a `Table` does not hold. Every change
  of presence, turn or vote goes through the host's `settle`, which tells every seat
  `{type:'away-turn', offer}` with the presence; the 15 s sweep is what notices the minute has
  passed, so the question opens 60–75 s after a closed page. A phone that lost signal is only
  known to be away 50–65 s later, so for it the question comes about two minutes after it went.
- A vote is `{type:'draw-for-away', yes}`, answered to its sender with one view or one
  refusal like every other message (`no-away-turn` when nobody is to be drawn for).

`e2e/away.spec.ts` (`pnpm e2e`) plays it with three browsers: the mover closes their page, the
question opened for the other two after 60–75 s, one yes waited for the other, and the player
who left came back to fifteen tiles and the turn gone on.

## What it costs

**$0 a month**, on the same free plan Hanora uses, if Hanora's estimates hold here: they are
estimates against Cloudflare's published limits read on 15 Nov 2026, not a measured bill. The
two apps share one account's free daily limits.

The one thing Norikub sends more of is moves. A four-player game of about 40 turns each with
about ten moves a turn (a guess, not measured) is about 1,600 moves: 1,600 rows written of the
free 100,000 a day, and 80 billed requests (incoming socket messages count one per 20). That is
under two percent of a day's rows per game. If it ever mattered, a turn's moves could be stored
every few moves instead of every one, at the price of a reload losing the last few.

## Not decided here

- **Moves made with no signal** (`KUB-11`). A move made with no signal meets a game that may have
  moved on; turns are ordered, so it is refused, never merged. The first cut needs a signal.
- **The Mac app** loads the page, so it plays online with no change of its own (invariant 7).
- **Lifting this into a layer** (`SKILL/SKILL-20`). Norikub would be the second app on the
  shape, which is the evidence that ticket waits for; it is copied from Hanora's `apps/game`
  here rather than waiting for the layer.

## The tickets that build it

Filed from `KUB-12`, in order:

1. `KUB-32` The turn shared between seats, in core: each seat's view of a turn in progress
   and the protocol, with no host yet. Built: `packages/core/src/view.ts` (`turnView`),
   `table.ts` (seating, the deal, `apply`, `tableViewFor`) and `protocol.ts`. Sitting down is
   the page's `POST /tables/<code>/join`, as in Hanora, since its answer carries the seat's
   token; the socket carries `deal` and the four turn messages.
2. `KUB-33` The game host in `apps/game`, deployed by CI. Needs Nora: the Cloudflare secrets
   in this repository's `production` environment and a **Shipit**.
3. `KUB-34` The page's table at `/t/<code>`: start a table, send the link, sit down by name,
   deal and play. The bot game on the device stays as it is. Built: the table screen draws a
   `Board` (`apps/web/src/table/board.ts`), one seat's sight of the game, which the bot game
   makes from its session and a friends' table from the host's view
   (`apps/web/src/online/friends.ts`), so the screen never holds a `Game` it could leak. The
   mover's page runs core's `move` on its own view (`moveInView`) and counts the messages the
   host has not answered; every message is answered to its sender with exactly one view or
   one refusal, so the host's view is shown again as soon as the count is back to nought.
   `e2e/friends.spec.ts` (`pnpm e2e`, in `verify`) plays a whole game with three browsers
   through `wrangler dev` and reads every frame each was sent. `bot-turn` is parsed and not
   yet played back: no host sends it until `KUB-36`, whose playback can take each played
   tile from the table in the view that follows, since a bot's moves name tiles by id. It
   does, since `KUB-36`.
4. `KUB-35` Who is here, and coming back to your seat. Built: see "Who is here", above.
5. `KUB-36` Bots in the empty seats of a friends' table. Built: see "Bots at a friends' table",
   above.
6. `KUB-37` A player who is away does not stall the table (Nora's choice). Built: see "A
   player who is away on their turn", above.
7. `KUB-38` Finished online games kept for signed-in seats, after `KUB-29`, for `KUB-13`. Built: see
   "Who you are", above.
