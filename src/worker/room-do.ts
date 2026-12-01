// One SQLite-backed Durable Object per room (binding ROOMS in wrangler.jsonc):
// a thin shell around the pure room in src/room. It holds the room's sockets
// (the hibernation API), saves the state after every change, drives the deal
// and the declaration window with its alarm, and sends every connection the
// view its player may see (docs/rules.md section 13).
//
// The protocol is text frames of JSON: an Intent from the client, a ServerMsg
// back. The literal text `ping` is answered `pong` by the runtime itself
// (an auto-response, so a heartbeat never wakes the object) and is not JSON.
// The first message on a socket must be `hello`.
//
// A socket is live while it has shown life (a ping answered, or a message)
// within DEAD_AFTER_MS. A player is online while a live socket holds one of
// their tokens. Dead sockets are closed whenever the room handles a message,
// a close, an alarm or a new socket.
//
// Limits (src/worker/limits.ts), none of which play ever reaches: a room holds
// at most MAX_SOCKETS open sockets; a socket may send SOCKET_BURST frames at
// once and SOCKET_REFILL_PER_S a second after that, and only
// FRAMES_BEFORE_HELLO before a hello is accepted; past either it is closed
// with 1008. A room nobody sits in is deleted an hour after its last change,
// any other after thirty days (expiresAt).

import { DurableObject } from 'cloudflare:workers';
import { DEAD_AFTER_MS, ROOM_TTL_MS, applyIntent, buildView, createRoom, expiresAt, nextWake, tick } from '../room/index';
import type { GameEvent, Intent, RoomState, ServerMsg } from '../room/index';
import { FRAMES_BEFORE_HELLO, MAX_SOCKETS, alarmToSet, takeToken } from './limits';
import type { Bucket } from './limits';

const ROOM_KEY = 'room';
const SCHEMA = 1;
const MAX_FRAME_BYTES = 16 * 1024;
const CLOSE_DEAD = 4000;       // no sign of life for DEAD_AFTER_MS
const CLOSE_GONE = 4001;       // the room was deleted
const CLOSE_FLOOD = 1008;      // policy violation: too many frames
const RETRY_ALARM_MS = 1000;

// What the room remembers about one socket; it survives hibernation.
interface Attachment {
  token: string | null;      // from the socket's accepted hello
  playerId: string | null;   // the player holding that token, as of the last intent
  since: number;             // when the socket opened or last sent a message
}

// Numbers in [0, 1) from the platform's cryptographic generator.
export function secureRandom(): number {
  const word = new Uint32Array(1);
  crypto.getRandomValues(word);
  return word[0] / 0x1_0000_0000;
}

function newId(): string {
  return crypto.randomUUID();
}

function isRecord(x: unknown): x is Record<string, unknown> {
  return typeof x === 'object' && x !== null && !Array.isArray(x);
}

// A frame worth handing to the room: text of at most 16 KiB that is a JSON
// object with a string `t`. The room checks the rest of the intent's shape.
function parseFrame(message: string | ArrayBuffer): Intent | null {
  if (typeof message !== 'string' || message.length > MAX_FRAME_BYTES) return null;
  if (new TextEncoder().encode(message).byteLength > MAX_FRAME_BYTES) return null;
  let data: unknown;
  try {
    data = JSON.parse(message);
  } catch {
    return null;
  }
  return isRecord(data) && typeof data.t === 'string' ? (data as unknown as Intent) : null;
}

function attachmentOf(ws: WebSocket): Attachment {
  const a: unknown = ws.deserializeAttachment();
  if (!isRecord(a)) return { token: null, playerId: null, since: 0 };
  return {
    token: typeof a.token === 'string' ? a.token : null,
    playerId: typeof a.playerId === 'string' ? a.playerId : null,
    since: typeof a.since === 'number' ? a.since : 0,
  };
}

function holderOf(state: RoomState, token: string | null): string | null {
  if (token === null) return null;
  return state.players.find((p) => p.tokens.includes(token))?.id ?? null;
}

function sameSet(a: ReadonlySet<string>, b: ReadonlySet<string>): boolean {
  if (a.size !== b.size) return false;
  for (const x of a) if (!b.has(x)) return false;
  return true;
}

function send(ws: WebSocket, msg: ServerMsg): void {
  try {
    ws.send(JSON.stringify(msg));
  } catch {
    // the socket is closing; its close handler tells the others
  }
}

export class RoomDO extends DurableObject<Env> {
  // The room while the object is awake: undefined until read from storage,
  // null when there is no room here (or one this code cannot load).
  private room: RoomState | null | undefined = undefined;

  // Each socket's frame budget, in memory only: losing it when the object
  // hibernates is harmless, since a hibernating room's sockets were quiet.
  private readonly buckets = new WeakMap<WebSocket, Bucket>();
  private readonly framesBeforeHello = new WeakMap<WebSocket, number>();
  // Sockets closed for sending too much: whatever else they sent is not read.
  private readonly refused = new WeakSet<WebSocket>();

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('ping', 'pong'));
  }

  // -------------------------------------------------------------------------
  // RPC from the Worker

  // Makes a new room under this code; false when one is already here.
  async create(code: string): Promise<boolean> {
    if (this.ctx.storage.kv.get(ROOM_KEY) !== undefined) return false;
    const state = createRoom(code, Date.now());
    this.save(state);
    await this.schedule();
    return true;
  }

  async exists(): Promise<boolean> {
    return this.load() !== null;
  }

  // -------------------------------------------------------------------------
  // Sockets

  async fetch(request: Request): Promise<Response> {
    const state = this.load();
    if (state === null) return Response.json({ exists: false }, { status: 404 });
    // A full room says so before anything else, so that a plain GET shows it
    // too (a dev server drops a refused upgrade). Dead sockets go first.
    const now = Date.now();
    const before = this.online(state, now, { includeDead: true });
    this.closeDead(now);
    if (!sameSet(before, this.online(state, now))) this.broadcast(state, [], now);
    const open = this.ctx.getWebSockets().filter((ws) => ws.readyState === WebSocket.OPEN).length;
    if (open >= MAX_SOCKETS) return Response.json({ error: 'too-many-sockets' }, { status: 429 });
    if (request.headers.get('Upgrade')?.toLowerCase() !== 'websocket') {
      return new Response('Expected a WebSocket upgrade', { status: 426, headers: { Upgrade: 'websocket' } });
    }
    const pair = new WebSocketPair();
    const client = pair[0];
    const server = pair[1];
    this.ctx.acceptWebSocket(server);
    server.serializeAttachment({ token: null, playerId: null, since: now } satisfies Attachment);
    return new Response(null, { status: 101, webSocket: client });
  }

  async webSocketMessage(ws: WebSocket, message: string | ArrayBuffer): Promise<void> {
    const now = Date.now();
    const me = attachmentOf(ws);
    // The frame budget, before the room is even loaded.
    if (!this.withinBudget(ws, me, now)) return;
    me.since = now;
    ws.serializeAttachment(me);

    const loaded = this.load();
    if (loaded === null) {
      send(ws, { t: 'error', error: 'no-room' });
      return;
    }
    const onlineBefore = this.online(loaded, now, { includeDead: true });
    this.closeDead(now);

    // The clock first, so a missed alarm can never stall the room.
    let state = loaded;
    const events: GameEvent[] = [];
    let changed = false;
    const ticked = tick(state, { now, rng: secureRandom });
    if (ticked.changed) {
      state = ticked.state;
      events.push(...ticked.events);
      changed = true;
    }

    let answerHello = false;
    const intent = parseFrame(message);
    if (intent === null) {
      send(ws, { t: 'error', error: 'bad-message' });
    } else if (intent.t === 'hello' && typeof intent.build === 'string' && intent.build !== __BUILD_ID__) {
      send(ws, { t: 'reload' });
    } else {
      const out = applyIntent(state, { token: me.token, playerId: me.playerId }, intent, {
        now,
        rng: secureRandom,
        newId,
        online: this.online(state, now),
      });
      ws.serializeAttachment({ token: out.conn.token, playerId: out.conn.playerId, since: now } satisfies Attachment);
      if (out.error !== null) send(ws, { t: 'error', error: out.error });
      if (out.changed) {
        state = out.state;
        events.push(...out.events);
        changed = true;
      }
      answerHello = intent.t === 'hello' && out.error === null;
    }

    if (changed) this.save(state);
    const onlineAfter = this.online(state, now);
    if (changed || !sameSet(onlineBefore, onlineAfter)) this.broadcast(state, events, now);
    else if (answerHello) this.sendView(ws, state, onlineAfter, []);
    await this.schedule();
  }

  async webSocketClose(ws: WebSocket, code: number, reason: string, _wasClean: boolean): Promise<void> {
    // The runtime already answers the client's Close frame (compatibility date
    // 2026-04-07 and later); replying again is harmless and covers older dates.
    try {
      if (code >= 1000 && code < 5000 && ![1004, 1005, 1006, 1015].includes(code)) ws.close(code, reason);
      else ws.close();
    } catch {
      // already closed
    }
    await this.dropped(ws);
  }

  async webSocketError(ws: WebSocket, error: unknown): Promise<void> {
    console.error('room socket error', error instanceof Error ? error.message : String(error));
    await this.dropped(ws);
  }

  // A socket went away: the others get fresh views if that changed who is online.
  private async dropped(ws: WebSocket): Promise<void> {
    const state = this.load();
    if (state === null) return;
    const now = Date.now();
    const before = this.online(state, now, { includeDead: true, plus: ws });
    this.closeDead(now);
    if (!sameSet(before, this.online(state, now, { exclude: ws }))) this.broadcast(state, [], now, ws);
    await this.schedule();
  }

  // -------------------------------------------------------------------------
  // The clock

  async alarm(): Promise<void> {
    try {
      const now = Date.now();
      const state = this.load();
      const expiry = state !== null ? expiresAt(state) : this.storedExpiry();
      if (expiry === null) return; // nothing stored here
      if (now >= expiry) {
        for (const ws of this.ctx.getWebSockets()) {
          try {
            ws.close(CLOSE_GONE, 'room expired');
          } catch {
            // already closed
          }
        }
        await this.ctx.storage.deleteAll(); // also deletes the alarm
        this.room = null;
        return;
      }
      if (state === null) {
        // A room this code cannot load: keep it (it says so to anyone who
        // comes back) until it expires.
        await this.ctx.storage.setAlarm(expiry);
        return;
      }

      const before = this.online(state, now, { includeDead: true });
      this.closeDead(now);
      const ticked = tick(state, { now, rng: secureRandom });
      if (ticked.changed) this.save(ticked.state);
      const current = ticked.changed ? ticked.state : state;
      if (ticked.changed || !sameSet(before, this.online(current, now))) this.broadcast(current, ticked.events, now);
      await this.schedule();
    } catch (error) {
      console.error('room alarm failed', error);
      await this.ctx.storage.setAlarm(Date.now() + RETRY_ALARM_MS);
    }
  }

  // Sets the alarm for the next deal tick or window deadline, otherwise makes
  // sure it fires by the room's expiry. An alarm already set no more than
  // ALARM_SLACK_MS before the expiry is left alone (it fires early, finds the
  // room in use and comes here again), so a move during play writes the room
  // and not the alarm as well. It reads the room after its await, so whatever
  // ran in between, the alarm follows the latest state.
  private async schedule(): Promise<void> {
    const current = await this.ctx.storage.getAlarm();
    const state = this.room;
    if (state === null || state === undefined) return;
    const at = alarmToSet(current, nextWake(state), expiresAt(state));
    if (at !== null) await this.ctx.storage.setAlarm(at);
  }

  // -------------------------------------------------------------------------
  // Storage

  private load(): RoomState | null {
    if (this.room === undefined) {
      const stored: unknown = this.ctx.storage.kv.get(ROOM_KEY);
      this.room = isRecord(stored) && stored.schema === SCHEMA ? (stored as unknown as RoomState) : null;
    }
    return this.room;
  }

  private save(state: RoomState): void {
    this.room = state;
    this.ctx.storage.kv.put(ROOM_KEY, state);
  }

  // When a stored room this code cannot load expires: thirty days after its
  // last change, whoever sits in it. Null when nothing is stored.
  private storedExpiry(): number | null {
    const stored: unknown = this.ctx.storage.kv.get(ROOM_KEY);
    if (stored === undefined) return null;
    return (isRecord(stored) && typeof stored.lastActiveAt === 'number' ? stored.lastActiveAt : 0) + ROOM_TTL_MS;
  }

  // -------------------------------------------------------------------------
  // Connections

  // Whether this frame may be read: false for a socket that has run through
  // its frame budget, or sent too much before an accepted hello (it is closed
  // with 1008), and for any later frame of a socket closed that way.
  private withinBudget(ws: WebSocket, me: Attachment, now: number): boolean {
    if (this.refused.has(ws)) return false;
    const taken = takeToken(this.buckets.get(ws), now);
    this.buckets.set(ws, taken.bucket);
    let ok = taken.ok;
    if (ok && me.token === null) {
      const frames = (this.framesBeforeHello.get(ws) ?? 0) + 1;
      this.framesBeforeHello.set(ws, frames);
      ok = frames <= FRAMES_BEFORE_HELLO;
    }
    if (ok) return true;
    this.refused.add(ws);
    try {
      ws.close(CLOSE_FLOOD, 'too many messages');
    } catch {
      // already closing
    }
    return false;
  }

  private isLive(ws: WebSocket, now: number): boolean {
    if (ws.readyState !== WebSocket.OPEN) return false;
    const pinged = this.ctx.getWebSocketAutoResponseTimestamp(ws)?.getTime() ?? 0;
    return now - Math.max(pinged, attachmentOf(ws).since) < DEAD_AFTER_MS;
  }

  private closeDead(now: number): void {
    for (const ws of this.ctx.getWebSockets()) {
      if (ws.readyState !== WebSocket.OPEN || this.isLive(ws, now)) continue;
      try {
        ws.close(CLOSE_DEAD, 'no heartbeat');
      } catch {
        // already closing
      }
    }
  }

  // Sockets that may be sent views: live (or merely open, with includeDead),
  // minus `exclude`.
  private sockets(now: number, options: { includeDead?: boolean; exclude?: WebSocket } = {}): WebSocket[] {
    return this.ctx
      .getWebSockets()
      .filter((ws) => ws !== options.exclude && (options.includeDead ? ws.readyState === WebSocket.OPEN : this.isLive(ws, now)));
  }

  // The ids of the players holding a token of a live socket. `plus` counts a
  // socket that is going away as it was.
  private online(state: RoomState, now: number, options: { includeDead?: boolean; exclude?: WebSocket; plus?: WebSocket } = {}): Set<string> {
    const ids = new Set<string>();
    const sockets = this.sockets(now, options);
    if (options.plus !== undefined) sockets.push(options.plus);
    for (const ws of sockets) {
      const id = holderOf(state, attachmentOf(ws).token);
      if (id !== null) ids.add(id);
    }
    return ids;
  }

  // Every live socket that has said hello gets its own view and the events.
  private broadcast(state: RoomState, events: GameEvent[], now: number, exclude?: WebSocket): void {
    const online = this.online(state, now, { exclude });
    for (const ws of this.sockets(now, { exclude })) {
      if (attachmentOf(ws).token !== null) this.sendView(ws, state, online, events);
    }
  }

  private sendView(ws: WebSocket, state: RoomState, online: ReadonlySet<string>, events: GameEvent[]): void {
    const view = buildView(state, holderOf(state, attachmentOf(ws).token), online, __BUILD_ID__);
    send(ws, { t: 'view', view, events });
  }
}
