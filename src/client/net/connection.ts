// The client's link to its room: one WebSocket to /api/rooms/CODE/ws that says
// hello with this device's token, keeps the latest view, reconnects on its own,
// and pings so both sides can tell a live connection from a dead one
// (design 7.1–7.2, protocol in the plan's Task 15).
//
// Status:
//   connecting    the first socket is opening
//   open          a socket is open (a view follows the hello)
//   reconnecting  the socket dropped; the last view is kept while we retry
//   missing       the room does not exist; nothing more is tried
//
// A socket that never opens may mean the room is gone (the upgrade is refused
// with 404), so each such failure asks GET /api/rooms/CODE. A socket that has
// not opened CONNECT_TIMEOUT_MS after it was made is given up the same way. A
// socket that stays silent for DEAD_AFTER_MS is treated as dead even without a
// close event (a phone waking from sleep), and waking the page or coming back
// online retries at once instead of waiting out the backoff (and replaces a
// socket still connecting after CONNECTING_STALE_MS).
//
// A view from another build reloads the page, like the server's `reload`: a
// room that picks up new code keeps its sockets, so the hello's build check
// alone would never reach them. While the view has no seat for this device,
// the heartbeat is a hello rather than a ping: the room then works out again
// who is online, so a seat whose device went silent is offered here once it
// counts as offline. That lasts UNSEATED_HELLO_MS from the socket opening, the
// page waking or the seat being lost, and then it is pings again: a ping is
// answered without waking the room's object, a hello is not, and a tab left
// open at the join step must not keep a room awake for good.
//
// An error belongs to the moment it refused. Views are keyed by room phase,
// round number, round phase and whether the viewer is seated; an error that
// arrives after the view's key has moved on from the one its intent was sent
// under is dropped, and a kept error is cleared by the first view with another
// key.

import { useSyncExternalStore } from 'react';
import { normalizeCode } from '../../room/codes';
import { DEAD_AFTER_MS, HEARTBEAT_MS } from '../../room/presets';
import type { GameEvent, Intent, RoomError, View } from '../../room/types';
import { getToken } from './identity';

export type ConnStatus = 'connecting' | 'open' | 'reconnecting' | 'missing';

export interface RoomConn {
  status: ConnStatus;
  view: View | null;
  lastError: RoomError | null;
  events: { seq: number; event: GameEvent }[];
  send(intent: Intent): void;
  clearError(): void;
}

export interface RoomStore {
  subscribe(fn: () => void): () => void;
  get(): RoomConn;
  close(): void;
}

export const CONNECT_TIMEOUT_MS = 10_000; // a socket that has not opened by then is given up
export const CONNECTING_STALE_MS = 3_000; // on waking, a socket still connecting after this is replaced
export const UNSEATED_HELLO_MS = 5 * 60_000; // how long a device without a seat keeps asking who is online

const CONNECTING = 0; // WebSocket.CONNECTING
const OPEN = 1; // WebSocket.OPEN
const BACKOFF_FIRST_MS = 500;
const BACKOFF_MAX_MS = 5000;
// After asking the page to reload for a new build, do not ask again sooner
// than this (a stale cached page would otherwise reload in a loop).
const RELOAD_GAP_MS = 10_000;
const RELOAD_KEY = 'shengji.reloadAt';

type Timer = ReturnType<typeof setTimeout>;

function isRecord(x: unknown): x is Record<string, unknown> {
  return typeof x === 'object' && x !== null && !Array.isArray(x);
}

function socketUrl(code: string): string {
  const { protocol, host } = globalThis.location;
  return `${protocol === 'https:' ? 'wss:' : 'ws:'}//${host}/api/rooms/${encodeURIComponent(code)}/ws`;
}

// The moment a view shows: what an error is about. '' before any view.
function momentOf(view: View | null): string {
  if (view === null) return '';
  return `${view.phase}:${view.roundNumber}:${view.round?.phase ?? '-'}:${view.you !== null ? 'seated' : 'unseated'}`;
}

export function createRoomConnection(
  code: string,
  deps: { WebSocketImpl?: typeof WebSocket; token?: string; build?: string } = {},
): RoomStore {
  const SocketImpl = deps.WebSocketImpl ?? WebSocket;
  const token = deps.token ?? getToken();
  const build = deps.build ?? __BUILD_ID__;

  const listeners = new Set<() => void>();
  let socket: WebSocket | null = null;
  let opened = false; // the current socket has opened
  let connectingSince = 0; // when the current socket was made
  let stopped = false; // closed by the owner, room missing, or reloading
  let delay = BACKOFF_FIRST_MS;
  let lastHeard = 0;
  let askingSince = 0; // when the socket opened, the page woke or the seat was lost, whichever is latest
  let retryTimer: Timer | null = null;
  let connectTimer: Timer | null = null;
  let pingTimer: ReturnType<typeof setInterval> | null = null;
  let reloadTimer: Timer | null = null;
  // The moment (momentOf) of the view the last intent was sent under, or null
  // before any; and the moment of the view the kept error arrived under.
  let sentAt: string | null = null;
  let errorAt = '';

  const hello = (): string => JSON.stringify({ t: 'hello', token, build } satisfies Intent);

  const send = (intent: Intent): void => {
    if (socket && socket.readyState === OPEN) {
      socket.send(JSON.stringify(intent));
      sentAt = momentOf(snapshot.view);
    }
  };
  const clearError = (): void => {
    if (snapshot.lastError !== null) update({ lastError: null });
  };

  let snapshot: RoomConn = { status: 'connecting', view: null, lastError: null, events: [], send, clearError };

  function update(patch: Partial<RoomConn>): void {
    snapshot = { ...snapshot, ...patch };
    for (const fn of [...listeners]) fn();
  }

  function connect(): void {
    retryTimer = null;
    if (stopped) return;
    const ws = new SocketImpl(socketUrl(code));
    socket = ws;
    opened = false;
    connectingSince = Date.now();
    clearConnectTimer();
    connectTimer = setTimeout(() => {
      connectTimer = null;
      if (ws === socket && !opened) {
        // Stuck in its handshake: given up like one that failed to open.
        discardSocket();
        dropped(true);
      }
    }, CONNECT_TIMEOUT_MS);
    ws.onopen = () => {
      if (ws !== socket) return;
      opened = true;
      clearConnectTimer();
      lastHeard = Date.now();
      askingSince = lastHeard;
      ws.send(hello());
      startPinging();
      update({ status: 'open' });
    };
    ws.onmessage = (ev: MessageEvent) => {
      if (ws !== socket) return;
      lastHeard = Date.now();
      if (typeof ev.data === 'string') receive(ev.data);
    };
    ws.onclose = () => {
      if (ws === socket) dropped(!opened);
    };
    // A close event always follows an error event; the close does the work.
    ws.onerror = null;
  }

  function receive(data: string): void {
    if (data === 'pong') return;
    let msg: unknown;
    try {
      msg = JSON.parse(data);
    } catch {
      return;
    }
    if (!isRecord(msg)) return;
    if (msg.t === 'view' && isRecord(msg.view)) {
      const view = msg.view as unknown as View;
      // The room runs other code than this page: load the page again.
      if (typeof view.build === 'string' && view.build !== build) {
        reload();
        return;
      }
      const events = Array.isArray(msg.events) ? (msg.events as GameEvent[]) : [];
      delay = BACKOFF_FIRST_MS; // the connection works: the next drop retries quickly
      if (view.you === null && snapshot.view !== null && snapshot.view.you !== null) askingSince = Date.now(); // lost its seat
      const patch: Partial<RoomConn> = { view, events: events.map((event) => ({ seq: view.seq, event })) };
      // A view of another moment ends the kept error's.
      if (snapshot.lastError !== null && momentOf(view) !== errorAt) patch.lastError = null;
      update(patch);
    } else if (msg.t === 'error' && typeof msg.error === 'string') {
      if (msg.error === 'no-room') {
        markMissing();
        return;
      }
      const now = momentOf(snapshot.view);
      // It refused an intent sent under a view whose moment has passed.
      if (sentAt !== null && sentAt !== now) return;
      errorAt = now;
      update({ lastError: msg.error as RoomError });
    } else if (msg.t === 'reload') {
      reload();
    }
  }

  function clearConnectTimer(): void {
    if (connectTimer !== null) clearTimeout(connectTimer);
    connectTimer = null;
  }

  // Forgets the current socket and closes it; its late events are ignored.
  function discardSocket(): void {
    const ws = socket;
    socket = null;
    opened = false;
    stopPinging();
    clearConnectTimer();
    if (!ws) return;
    ws.onopen = ws.onmessage = ws.onclose = ws.onerror = null;
    try {
      ws.close();
    } catch {
      // Already closing.
    }
  }

  // The current socket is gone (closed, or given up before it opened): retry
  // after the backoff, and when it never opened, ask whether the room exists.
  function dropped(neverOpened: boolean): void {
    socket = null;
    opened = false;
    stopPinging();
    clearConnectTimer();
    if (stopped) return;
    if (snapshot.status !== 'reconnecting') update({ status: 'reconnecting' });
    retryTimer = setTimeout(connect, delay);
    delay = Math.min(delay * 2, BACKOFF_MAX_MS);
    if (neverOpened) void checkRoom();
  }

  async function checkRoom(): Promise<void> {
    if ((await roomExists(code)) === false && !stopped) markMissing();
  }

  function stop(): void {
    stopped = true;
    if (retryTimer !== null) clearTimeout(retryTimer);
    retryTimer = null;
    discardSocket();
    removeWakeListeners();
  }

  function markMissing(): void {
    stop();
    update({ status: 'missing' });
  }

  function reload(): void {
    stop();
    const last = Number(readSession(RELOAD_KEY));
    // Never longer than the gap itself, even if the device clock moved back.
    const wait =
      Number.isFinite(last) && last > 0 ? Math.min(RELOAD_GAP_MS, Math.max(0, last + RELOAD_GAP_MS - Date.now())) : 0;
    const go = (): void => {
      writeSession(RELOAD_KEY, String(Date.now()));
      globalThis.location.reload();
    };
    if (wait === 0) go();
    else {
      // The socket is already closed: say so while waiting.
      update({ status: 'reconnecting' });
      reloadTimer = setTimeout(go, wait);
    }
  }

  function startPinging(): void {
    stopPinging();
    pingTimer = setInterval(heartbeat, HEARTBEAT_MS);
  }

  function stopPinging(): void {
    if (pingTimer !== null) clearInterval(pingTimer);
    pingTimer = null;
  }

  // A ping, or for a while a hello while the view has no seat for this device
  // (the room answers a hello with a fresh view, and works out who is online
  // first).
  function heartbeat(): void {
    if (!socket || socket.readyState !== OPEN) return;
    const now = Date.now();
    if (now - lastHeard >= DEAD_AFTER_MS) reconnectNow();
    else {
      const asking = snapshot.view !== null && snapshot.view.you === null && now - askingSince < UNSEATED_HELLO_MS;
      socket.send(asking ? hello() : 'ping');
    }
  }

  // Gives up on the current socket (if any) and connects again without waiting.
  function reconnectNow(): void {
    discardSocket();
    if (retryTimer !== null) clearTimeout(retryTimer);
    retryTimer = null;
    delay = BACKOFF_FIRST_MS;
    if (snapshot.status !== 'reconnecting') update({ status: 'reconnecting' });
    connect();
  }

  // The page became visible or the device came back online.
  function wake(): void {
    if (stopped) return;
    if (globalThis.document?.visibilityState === 'hidden') return;
    askingSince = Date.now();
    if (socket === null) {
      reconnectNow();
    } else if (socket.readyState === OPEN) {
      if (Date.now() - lastHeard >= DEAD_AFTER_MS) reconnectNow();
      else socket.send('ping');
    } else if (socket.readyState === CONNECTING && Date.now() - connectingSince > CONNECTING_STALE_MS) {
      // Still in its handshake, likely begun before the device slept.
      reconnectNow();
    }
  }

  const doc = globalThis.document;
  const canListen = typeof globalThis.addEventListener === 'function';
  doc?.addEventListener('visibilitychange', wake);
  if (canListen) globalThis.addEventListener('online', wake);

  function removeWakeListeners(): void {
    doc?.removeEventListener('visibilitychange', wake);
    if (canListen) globalThis.removeEventListener('online', wake);
  }

  connect();

  return {
    subscribe(fn) {
      listeners.add(fn);
      return () => {
        listeners.delete(fn);
      };
    },
    get: () => snapshot,
    close() {
      stop();
      if (reloadTimer !== null) clearTimeout(reloadTimer);
      reloadTimer = null;
      listeners.clear();
    },
  };
}

function readSession(key: string): string | null {
  try {
    return globalThis.sessionStorage?.getItem(key) ?? null;
  } catch {
    return null;
  }
}

function writeSession(key: string, value: string): void {
  try {
    globalThis.sessionStorage?.setItem(key, value);
  } catch {
    // Without session storage the reload is simply not rate-limited.
  }
}

// ---------------------------------------------------------------------------
// React: one shared connection per room code. A component subscribing keeps it
// open; when the last one unsubscribes it closes a moment later, so React's
// StrictMode unmount-and-remount (or a quick re-render) does not open a second
// socket.

const RELEASE_MS = 1000;

interface Shared {
  store: RoomStore;
  users: number;
  timer: Timer | null;
  subscribe(fn: () => void): () => void;
}

const shared = new Map<string, Shared>();

function release(code: string, entry: Shared): void {
  if (entry.timer !== null) clearTimeout(entry.timer);
  entry.timer = setTimeout(() => {
    entry.timer = null;
    if (entry.users > 0) return;
    entry.store.close();
    if (shared.get(code) === entry) shared.delete(code);
  }, RELEASE_MS);
}

function sharedConnection(code: string): Shared {
  const existing = shared.get(code);
  if (existing) return existing;
  const store = createRoomConnection(code);
  const entry: Shared = {
    store,
    users: 0,
    timer: null,
    subscribe(fn) {
      entry.users++;
      if (entry.timer !== null) clearTimeout(entry.timer);
      entry.timer = null;
      const off = store.subscribe(fn);
      return () => {
        off();
        entry.users--;
        if (entry.users === 0) release(code, entry);
      };
    },
  };
  shared.set(code, entry);
  release(code, entry); // closed again if no component ever subscribes
  return entry;
}

export function useRoom(code: string): RoomConn {
  const entry = sharedConnection(code);
  return useSyncExternalStore(entry.subscribe, entry.store.get, entry.store.get);
}

// ---------------------------------------------------------------------------
// The room HTTP API.

// POST /api/rooms → 201 { code }. Throws when the server cannot be reached or
// answers anything else.
export async function createRoom(): Promise<string> {
  const res = await fetch('/api/rooms', { method: 'POST' });
  if (!res.ok) throw new Error(`creating a room failed: HTTP ${res.status}`);
  const body: unknown = await res.json();
  const code = isRecord(body) && typeof body.code === 'string' ? normalizeCode(body.code) : null;
  if (code === null) throw new Error('creating a room failed: no code in the answer');
  return code;
}

// GET /api/rooms/:code → true (200), false (404), or null when it cannot tell.
export async function roomExists(code: string): Promise<boolean | null> {
  try {
    const res = await fetch(`/api/rooms/${encodeURIComponent(code)}`);
    if (res.status === 404) return false;
    return res.ok ? true : null;
  } catch {
    return null;
  }
}
