import { DurableObject } from 'cloudflare:workers';
import { z } from 'zod';

import { awayOffer, settleAway, voteAway } from '../../../packages/core/src/away.ts';
import { parse } from '../../../packages/core/src/parse.ts';
import {
  CLOSE_GONE_QUIET,
  CLOSE_UNKNOWN_SEAT,
  joinRequestSchema,
  PING,
  PONG,
  tableClientMessageSchema,
  type JoinResponse,
  type TableMessage,
} from '../../../packages/core/src/protocol.ts';
import {
  addBot,
  apply,
  botTurn,
  cancel,
  deal,
  tableViewFor,
  type Drew,
} from '../../../packages/core/src/table.ts';
import { keepConfig, keepRows, whoIs, type KeepConfig } from './keep.ts';
import { isStale, presence, SWEEP_EVERY_MS, type OpenSeat } from './presence.ts';
import {
  joinRoom,
  readRoom,
  removeBotFromRoom,
  seatAfterRemoving,
  seatOf,
  unkeptGames,
  withAccount,
  withFinishedGame,
  withoutGame,
  withoutGivenUp,
  type Room,
} from './room.ts';

/** What the object reads of the Worker's environment: where to keep finished games (`keep.ts`). */
interface TableEnv {
  readonly SUPABASE_URL?: string;
  readonly SUPABASE_SERVICE_KEY?: string;
}

/** How long a game the project did not take waits to be tried again, with no one connected. */
const RETRY_KEEP_MS = 60_000;

/** `fetch` called through a wrapper: the Workers runtime refuses it detached from the global. */
const fetcher: typeof fetch = (input, init) => fetch(input, init);

/**
 * A socket's seat and when it was accepted, set by the host when it accepted the socket. A
 * deploy closes every socket, so none from before `since` was added is left to parse.
 */
const attachmentSchema = z.object({
  seat: z.number().int().nonnegative(),
  since: z.number(),
});

/**
 * One friends' table. Cloudflare runs one instance per name (`idFromName('table:<code>')`)
 * and hands it one event at a time, so two messages sent at once are judged one after the
 * other against the table the first left behind, with no lock written here (invariant 1).
 *
 * Sockets are accepted with the Hibernation API: between messages the object is evicted from
 * memory and not billed, and the seat rides on each socket as its attachment, so it is still
 * known when the object wakes. No state is kept in a field.
 *
 * The room, the table with the turn in progress and the tokens, is one row in the object's
 * SQLite storage, written before anything is sent, so a reload, an eviction or a deploy finds
 * the turn exactly as it was reworked (invariant 3).
 *
 * Who is here (`KUB-35`, as Hanora's `HAN-5`): every socket accepted or closed sends each seat
 * the new presence, and while any socket is open an alarm sweeps out those that have gone
 * quiet (`presence.ts`), since a phone that loses signal rarely says goodbye. A table nobody
 * is connected to sets no alarm, so it costs nothing.
 *
 * A seat away on its turn (`KUB-37`): every change of presence, time or turn goes through
 * `settle`, which hands the core who is here and the time (`settleAway`); the core decides
 * when the others are asked to draw for it and when they have all agreed. The sweep is what
 * notices the minute has passed, so the question opens within 15 s of it.
 *
 * Bots in the empty seats (`KUB-36`): whenever the turn may have passed (a deal, an ended turn,
 * a draw, a draw for an away seat), `playBots` plays every bot whose turn it now is, in the same
 * event, each turn stored before every seat is told its moves and sent its view.
 *
 * A finished game is kept for each seat signed in to a CruciNora account (`KUB-38`, as Hanora's
 * `HAN-23`): a seat says whose it is with its access token, the host asks the project whose that
 * is, and storing a table whose game is over queues one row per account in the room. The project
 * is sent them once every seat has been told, and rows it did not take wait in the room for the
 * alarm, so a game is never kept by a page and never lost to one failed request.
 */
export class Table extends DurableObject<TableEnv> {
  /** Null when the Worker has no project to keep games in: it plays exactly as before. */
  private readonly keeping: KeepConfig | null;
  /**
   * Whether this event queued a finished game. Losing it with the object loses nothing: the rows
   * are in the room, and the alarm sends whatever it finds there.
   */
  private queued = false;

  constructor(ctx: DurableObjectState, env: TableEnv) {
    super(ctx, env);
    this.keeping = keepConfig(env);
    // Answered by the runtime itself, without waking the object or billing it.
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair(PING, PONG));
    ctx.storage.sql.exec(
      'CREATE TABLE IF NOT EXISTS room (id INTEGER PRIMARY KEY CHECK (id = 1), body TEXT NOT NULL)',
    );
  }

  private load(): Room {
    const [row] = this.ctx.storage.sql.exec('SELECT body FROM room WHERE id = 1').toArray();
    return readRoom(row?.['body']);
  }

  /**
   * Stores the room, with its game's rows queued if that is what just ended it, and returns what
   * was stored: a caller that went on with its own copy would store the game as unqueued again.
   */
  private save(given: Room): Room {
    const room = withFinishedGame(given, new Date());
    if (room.unkept.length > given.unkept.length) this.queued = true;
    this.ctx.storage.sql.exec(
      'INSERT INTO room (id, body) VALUES (1, ?) ON CONFLICT (id) DO UPDATE SET body = excluded.body',
      JSON.stringify(room),
    );
    return room;
  }

  /** The Worker sends only a table's requests (`/tables/<code>/…`), to `table:<code>`. */
  override async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname.endsWith('/join')) return this.join(await readBody(request));
    if (url.pathname.endsWith('/socket')) return this.openSocket(url.searchParams.get('token'));
    return new Response('not found', { status: 404 });
  }

  private join(body: unknown): Response {
    const request = parse(joinRequestSchema, body);
    if (!request.ok) return Response.json({ refused: 'not a name' }, { status: 400 });
    const token = crypto.randomUUID();
    const joined = joinRoom(this.load(), token, request.value.name);
    if (!joined.ok) return Response.json({ refused: joined.refusal }, { status: 409 });
    this.save(joined.value.room);
    this.broadcast(joined.value.room);
    // A new seat is away until its device connects, and the others should see that it is.
    this.settle(joined.value.room, null);
    const response: JoinResponse = { seat: joined.value.seat, token };
    return Response.json(response);
  }

  /**
   * A token this table never gave out is still answered with a socket, closed at once with a
   * code of its own: a browser shows a refused upgrade only as a bare failure, and the page
   * needs to tell "sit down again" from "try again".
   */
  private async openSocket(token: string | null): Promise<Response> {
    const [client, server] = Object.values(new WebSocketPair());
    if (client === undefined || server === undefined) throw new Error('WebSocketPair gave no pair');
    // A bot's turn left unplayed (an event that failed part-way) is played before anyone sits back.
    const room = this.playBots(this.load());
    const seat = seatOf(room, token);
    if (seat === null) {
      server.accept();
      server.close(CLOSE_UNKNOWN_SEAT, 'unknown seat');
      return new Response(null, { status: 101, webSocket: client });
    }
    this.ctx.acceptWebSocket(server);
    server.serializeAttachment({ seat, since: Date.now() });
    sendView(server, room, seat);
    this.settle(room, null);
    await this.keepQueued();
    if ((await this.ctx.storage.getAlarm()) === null) {
      await this.ctx.storage.setAlarm(Date.now() + SWEEP_EVERY_MS);
    }
    return new Response(null, { status: 101, webSocket: client });
  }

  /**
   * A refused message goes back to its sender alone and changes nothing. An accepted one is
   * stored before anyone hears of it; then a draw's place in the pool goes to every seat, so
   * each page's pile loses the same tile, and every seat is sent its own view.
   */
  override async webSocketMessage(ws: WebSocket, data: string | ArrayBuffer): Promise<void> {
    await this.judge(ws, data);
    await this.keepQueued();
  }

  private judge(ws: WebSocket, data: string | ArrayBuffer): void | Promise<void> {
    // The seat comes from the socket the host accepted, never from what was sent on it.
    const attached = parse(attachmentSchema, ws.deserializeAttachment());
    if (!attached.ok) throw new Error(`socket has no seat: ${attached.issues.join('; ')}`);
    const seat = attached.value.seat;
    const message = parse(tableClientMessageSchema, readJson(data));
    if (!message.ok) return send(ws, { type: 'refused', refusal: { kind: 'not-a-message' } });
    const room = this.load();
    const m = message.value;
    if (m.type === 'account') return this.sitAs(ws, m.accessToken);
    if (m.type === 'deal') {
      const dealt = deal(room.table, seat, freshSeed());
      if (!dealt.ok) return send(ws, { type: 'refused', refusal: dealt.refusal });
      const saved = this.save({ ...room, table: dealt.value, gameId: crypto.randomUUID() });
      this.broadcast(saved);
      // A bot may be dealt the first turn, and a seat that is away may come to have it.
      return this.settle(this.playBots(saved), null);
    }
    if (m.type === 'add-bot') {
      const added = addBot(room.table, seat, m.level, m.name);
      if (!added.ok) return send(ws, { type: 'refused', refusal: added.refusal });
      const saved = this.save({ ...room, table: added.value });
      this.broadcast(saved);
      // Presence has one seat more, a bot's, which no device will ever hold.
      return this.settle(saved, null);
    }
    if (m.type === 'remove-bot') {
      const removed = removeBotFromRoom(room, seat, m.seat);
      if (!removed.ok) return send(ws, { type: 'refused', refusal: removed.refusal });
      this.save(removed.value);
      // A socket's seat is its attachment, read on every message it sends: each one after the
      // bot's moves up with its token before anyone is told, or a friend's next message would
      // be judged as the seat they no longer hold.
      for (const open of this.open(null)) {
        const moved = seatAfterRemoving(open.seat, m.seat);
        if (moved !== open.seat) open.ws.serializeAttachment({ seat: moved, since: open.since });
      }
      this.broadcast(removed.value);
      return this.settle(removed.value, null);
    }
    if (m.type === 'cancel') {
      const cancelled = cancel(room.table, seat);
      if (!cancelled.ok) return send(ws, { type: 'refused', refusal: cancelled.refusal });
      const saved = this.save({ ...room, table: cancelled.value, stall: null });
      this.broadcast(saved);
      return this.settle(saved, null);
    }
    if (m.type === 'draw-for-away') {
      const voted = voteAway(
        room.table,
        room.stall,
        this.here(room, null),
        Date.now(),
        seat,
        m.yes,
      );
      if (!voted.ok) return send(ws, { type: 'refused', refusal: voted.refusal });
      const saved = this.save({ ...room, table: voted.value.table, stall: voted.value.stall });
      // Every message is answered to its sender with one view or one refusal (KUB-34): a vote
      // that did not carry changed no table, so its answer is the sender's view alone.
      if (voted.value.drew === null) sendView(ws, saved, seat);
      else this.tellDraw(saved, voted.value.drew);
      return this.settle(saved, null);
    }
    const applied = apply(room.table, seat, m);
    if (!applied.ok) return send(ws, { type: 'refused', refusal: applied.refusal });
    const saved = this.save({ ...room, table: applied.value.table });
    if (applied.value.drew === null) this.broadcast(saved);
    else this.tellDraw(saved, applied.value.drew);
    // The turn may have passed to a bot, or past the bots to a seat that is away, whose minute
    // starts now.
    this.settle(this.playBots(saved), null);
  }

  /**
   * Records whose account sits in the socket's seat. The id is the project's answer about the
   * token, never anything the page said. A token the project refuses unsets the seat; no answer
   * leaves it as it was. Then the seat, and only the seat, is told whether its games will be kept
   * (`KUB-56`).
   */
  private async sitAs(ws: WebSocket, accessToken: string | null): Promise<void> {
    let account: string | null = null;
    if (accessToken !== null) {
      if (this.keeping === null) return;
      const who = await whoIs(this.keeping, accessToken, fetcher);
      if (who.kind === 'unknown') return;
      if (who.kind === 'account') account = who.id;
    }
    // Both read again: while the project answered, the table may have moved on, and a bot taken
    // off may have moved this seat up (KUB-54). Only an open socket is moved with it, so one that
    // has closed no longer says which seat it was; its device says who it is when it is back.
    if (ws.readyState !== WebSocket.OPEN) return;
    const attached = parse(attachmentSchema, ws.deserializeAttachment());
    if (!attached.ok) return;
    const room = this.load();
    const { seat } = attached.value;
    if ((room.accounts[seat] ?? null) !== account) this.save(withAccount(room, seat, account));
    if (this.keeping === null) return;
    // Every device of this seat, since the seat has one account: a second device that signed out
    // has just unset it for the first too.
    for (const open of this.open(null)) {
      if (open.seat === seat) send(open.ws, { type: 'account', kept: account !== null });
    }
  }

  /** Sends the project a game this event finished, and sets the alarm if it was not taken. */
  private async keepQueued(): Promise<void> {
    if (!this.queued) return;
    this.queued = false;
    if ((await this.keep()) && (await this.ctx.storage.getAlarm()) === null) {
      await this.ctx.storage.setAlarm(Date.now() + RETRY_KEEP_MS);
    }
  }

  /**
   * Sends the project every game it has not taken yet, one request a game. True when some are
   * still waiting, to be tried again; those older than a day are given up on. The room is read
   * again after each answer, since the table plays on meanwhile.
   */
  private async keep(): Promise<boolean> {
    if (this.keeping === null) return false;
    const now = Date.now();
    let waiting = false;
    for (const { gameId, rows } of unkeptGames(this.load(), now)) {
      const outcome = await keepRows(this.keeping, rows, fetcher);
      if (outcome === 'retry') waiting = true;
      else this.save(withoutGame(this.load(), gameId));
    }
    const room = this.load();
    const kept = withoutGivenUp(room, now);
    if (kept.unkept.length < room.unkept.length) this.save(kept);
    return waiting;
  }

  /** Someone leaving can end a game: the last one not yet agreed to draw for an away seat. */
  override async webSocketClose(ws: WebSocket): Promise<void> {
    this.settle(this.load(), ws);
    await this.keepQueued();
  }

  override async webSocketError(ws: WebSocket): Promise<void> {
    this.settle(this.load(), ws);
    await this.keepQueued();
  }

  /**
   * The sweep: closes every socket that has not pinged for too long, tells the table, and
   * comes back while anyone is still connected. It also tries again to keep any finished game
   * the project did not take, and comes back for that too.
   */
  override async alarm(): Promise<void> {
    const now = Date.now();
    const quiet = this.open(null).filter((o) => isStale(now, o));
    for (const { ws } of quiet) ws.close(CLOSE_GONE_QUIET, 'gone quiet');
    const room = this.load();
    // While a turn is held up the sweep tells it every time, so the question opens on time
    // and a page that missed a frame catches up: one small frame a seat each 15 s.
    const held = room.stall !== null && awayOffer(room.stall, this.here(room, null), now) !== null;
    if (quiet.length > 0 || held) this.settle(room, null);
    this.queued = false;
    const waiting = await this.keep();
    if (this.open(null).length > 0) await this.ctx.storage.setAlarm(now + SWEEP_EVERY_MS);
    else if (waiting) await this.ctx.storage.setAlarm(now + RETRY_KEEP_MS);
  }

  /**
   * The open sockets, each with the seat it was accepted for and when it last pinged, leaving
   * out `except` (one that is closing in this same event).
   */
  private open(except: WebSocket | null): ({ ws: WebSocket } & OpenSeat)[] {
    return this.ctx.getWebSockets().flatMap((ws) => {
      if (ws === except || ws.readyState !== WebSocket.OPEN) return [];
      const attached = parse(attachmentSchema, ws.deserializeAttachment());
      if (!attached.ok) return [];
      const heard = this.ctx.getWebSocketAutoResponseTimestamp(ws)?.getTime() ?? null;
      return [{ ws, ...attached.value, heard }];
    });
  }

  /** Which seats have a device connected, leaving out `except`, which is closing. */
  private here(room: Room, except: WebSocket | null): boolean[] {
    return presence(room.table.names.length, this.open(except));
  }

  /**
   * After anything that may change who is here, the time or whose turn it is: the core
   * settles the stall (and may draw for an away seat, which is stored before it is told),
   * then every open socket is told who is here and whether a turn is held up.
   */
  private settle(room: Room, except: WebSocket | null): void {
    const now = Date.now();
    const here = this.here(room, except);
    const settled = settleAway(room.table, room.stall, here, now);
    let saved = room;
    if (settled.table !== room.table || settled.stall !== room.stall) {
      saved = this.save({ ...room, table: settled.table, stall: settled.stall });
    }
    if (settled.drew !== null) {
      this.tellDraw(saved, settled.drew, except);
      // The draw passed the turn on, perhaps to a bot; once they have played, settle again for
      // whoever has it then. That one's minute starts now, so it draws nothing more.
      const played = this.playBots(saved, except);
      if (played !== saved) return this.settle(played, except);
    }
    const offer = awayOffer(saved.stall, here, now);
    for (const { ws } of this.open(except)) {
      send(ws, { type: 'presence', here });
      send(ws, { type: 'away-turn', offer });
    }
  }

  /**
   * Every bot whose turn it is plays, one after another, until the turn reaches a person or the
   * game ends. Each turn is stored, then every seat is sent the bot's moves for the playback,
   * then where it drew from if it drew, then its own view. A table has at most three bots and
   * seat 0 is always a person, so this is at most one round; the bound only guards that.
   */
  private playBots(room: Room, except: WebSocket | null = null): Room {
    let saved = room;
    for (let turns = 0; turns < saved.table.names.length; turns++) {
      const played = botTurn(saved.table);
      if (played === null) break;
      saved = this.save({ ...saved, table: played.table });
      const told: TableMessage = { type: 'bot-turn', seat: played.seat, moves: played.moves };
      for (const open of this.open(except)) send(open.ws, told);
      if (played.drew === null) this.broadcast(saved, except);
      else this.tellDraw(saved, played.drew, except);
    }
    return saved;
  }

  /** A draw's place in the pool to every seat, so each page's pile loses the same tile; then views. */
  private tellDraw(room: Room, drew: Drew, except: WebSocket | null = null): void {
    for (const open of this.open(except)) send(open.ws, { type: 'drew', ...drew });
    this.broadcast(room, except);
  }

  /** Invariant 2: each socket is sent the view for its own seat, built by the core, one by one. */
  private broadcast(room: Room, except: WebSocket | null = null): void {
    for (const { ws, seat } of this.open(except)) sendView(ws, room, seat);
  }
}

function sendView(ws: WebSocket, room: Room, seat: number): void {
  send(ws, { type: 'view', table: tableViewFor(room.table, seat) });
}

function send(ws: WebSocket, message: TableMessage): void {
  ws.send(JSON.stringify(message));
}

/** The deal's seed: from the platform's CSPRNG, never stored or sent, so no seat can predict it. */
function freshSeed(): number {
  return crypto.getRandomValues(new Uint32Array(1))[0] ?? 0;
}

/** A request's JSON body, or undefined for none or not JSON, which no schema accepts. */
async function readBody(request: Request): Promise<unknown> {
  if (request.method !== 'POST') return undefined;
  return readJson(await request.text());
}

function readJson(data: string | ArrayBuffer): unknown {
  if (typeof data !== 'string') return undefined;
  try {
    return JSON.parse(data);
  } catch {
    // Not JSON is one more way of not being a message; the schema refuses `undefined`.
    return undefined;
  }
}
