import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  CONNECTING_STALE_MS,
  CONNECT_TIMEOUT_MS,
  UNSEATED_HELLO_MS,
  createRoom,
  createRoomConnection,
  roomExists,
} from '../../src/client/net/connection';
import { getSavedName, getToken, saveName } from '../../src/client/net/identity';
import type { RoundPhase } from '../../src/engine/round';
import { DEAD_AFTER_MS, HEARTBEAT_MS, TOKEN_MAX } from '../../src/room/presets';
import type { GameEvent, RoundView, ServerMsg, View } from '../../src/room/types';
import { FRAMES_BEFORE_HELLO, SOCKET_BURST, SOCKET_REFILL_PER_S, takeToken } from '../../src/worker/limits';
import type { Bucket } from '../../src/worker/limits';

// ---------------------------------------------------------------------------
// A WebSocket stand-in the test drives by hand: it records what the client
// sends, and the test plays the server (open, frames, close).

class FakeSocket {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSING = 2;
  static readonly CLOSED = 3;
  static all: FakeSocket[] = [];

  readonly url: string;
  readyState = FakeSocket.CONNECTING;
  sent: string[] = [];
  closedByClient = false;
  onopen: ((ev: Event) => void) | null = null;
  onmessage: ((ev: MessageEvent) => void) | null = null;
  onclose: ((ev: CloseEvent) => void) | null = null;
  onerror: ((ev: Event) => void) | null = null;

  constructor(url: string | URL) {
    this.url = String(url);
    FakeSocket.all.push(this);
  }

  send(data: string): void {
    // A real socket throws while connecting and drops data once closing.
    if (this.readyState !== FakeSocket.OPEN) throw new Error(`send() on a socket in state ${this.readyState}`);
    this.sent.push(data);
  }

  close(): void {
    this.closedByClient = true;
    if (this.readyState === FakeSocket.OPEN || this.readyState === FakeSocket.CONNECTING) this.readyState = FakeSocket.CLOSING;
  }

  // --- the server's side

  serverOpen(): void {
    this.readyState = FakeSocket.OPEN;
    this.onopen?.(new Event('open'));
  }

  serverSend(msg: ServerMsg | string | object): void {
    const data = typeof msg === 'string' ? msg : JSON.stringify(msg);
    this.onmessage?.({ data } as MessageEvent);
  }

  serverClose(code = 1006): void {
    this.readyState = FakeSocket.CLOSED;
    this.onerror?.(new Event('error'));
    this.onclose?.({ code, reason: '', wasClean: false } as CloseEvent);
  }

  // The intents and pings this socket has sent, parsed.
  intents(): unknown[] {
    return this.sent.filter((s) => s !== 'ping').map((s) => JSON.parse(s));
  }

  pings(): number {
    return this.sent.filter((s) => s === 'ping').length;
  }
}

const sockets = (): FakeSocket[] => FakeSocket.all;
const latest = (): FakeSocket => FakeSocket.all[FakeSocket.all.length - 1];

function viewOf(seq: number, extra: Partial<View> = {}): View {
  return {
    build: 'b42',
    seq,
    code: '7KQ4',
    phase: 'lobby',
    you: null,
    hostId: null,
    players: [],
    settings: { decks: 'auto', speed: 'normal' },
    decks: 2,
    allowedDecks: [1, 2],
    math: null,
    canJoin: true,
    claimable: [],
    roundNumber: 0,
    round: null,
    winners: null,
    notices: [],
    ...extra,
  };
}

const viewMsg = (seq: number, events: GameEvent[] = [], extra: Partial<View> = {}): ServerMsg => ({
  t: 'view',
  view: viewOf(seq, extra),
  events,
});

const HELLO = { t: 'hello', token: 'tok-1', build: 'b42' };

function connect() {
  return createRoomConnection('7KQ4', {
    WebSocketImpl: FakeSocket as unknown as typeof WebSocket,
    token: 'tok-1',
    build: 'b42',
  });
}

// fetch, as used by roomExists / createRoom: answers GET /api/rooms/:code with
// `exists` (true → 200, false → 404, 'down' → a network error).
function fakeFetch(exists: boolean | 'down' = true) {
  return vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit): Promise<Response> => {
    if (exists === 'down') throw new TypeError('Failed to fetch');
    return new Response(JSON.stringify({ exists }), { status: exists ? 200 : 404 });
  });
}

// A Map-backed Storage for the identity tests.
function memoryStorage(): Storage {
  const data = new Map<string, string>();
  return {
    get length() {
      return data.size;
    },
    clear: () => data.clear(),
    getItem: (k: string) => data.get(k) ?? null,
    key: (i: number) => [...data.keys()][i] ?? null,
    removeItem: (k: string) => void data.delete(k),
    setItem: (k: string, v: string) => void data.set(k, String(v)),
  };
}

let reload: ReturnType<typeof vi.fn>;

beforeEach(() => {
  FakeSocket.all = [];
  reload = vi.fn();
  vi.stubGlobal('location', { protocol: 'https:', host: 'cards.example', reload });
  vi.stubGlobal('fetch', fakeFetch(true));
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

// ---------------------------------------------------------------------------

describe('createRoomConnection', () => {
  it('says hello on open and exposes the view it is sent', () => {
    const conn = connect();
    expect(sockets()).toHaveLength(1);
    const sock = latest();
    expect(sock.url).toBe('wss://cards.example/api/rooms/7KQ4/ws');
    expect(conn.get()).toMatchObject({ status: 'connecting', view: null, lastError: null, events: [] });
    expect(sock.sent).toEqual([]);

    const seen = vi.fn();
    conn.subscribe(seen);
    sock.serverOpen();
    expect(sock.intents()).toEqual([HELLO]);
    expect(conn.get().status).toBe('open');
    expect(seen).toHaveBeenCalled();

    const joined: GameEvent = { type: 'joined', playerId: 'p1' };
    sock.serverSend(viewMsg(3, [joined]));
    expect(conn.get().view).toEqual(viewOf(3));
    expect(conn.get().events).toEqual([{ seq: 3, event: joined }]);
    conn.close();
  });

  it('uses ws: on a plain-http page', () => {
    vi.stubGlobal('location', { protocol: 'http:', host: 'localhost:5173', reload });
    const conn = connect();
    expect(latest().url).toBe('ws://localhost:5173/api/rooms/7KQ4/ws');
    conn.close();
  });

  it('says hello with this device\'s token and the build id by default', () => {
    const conn = createRoomConnection('7KQ4', { WebSocketImpl: FakeSocket as unknown as typeof WebSocket });
    latest().serverOpen();
    expect(latest().intents()).toEqual([{ t: 'hello', token: getToken(), build: __BUILD_ID__ }]);
    expect(__BUILD_ID__).toBe('test');
    conn.close();
  });

  it('gives the same snapshot until something changes, and notifies subscribers of changes', () => {
    const conn = connect();
    const first = conn.get();
    expect(conn.get()).toBe(first);
    const seen = vi.fn();
    const off = conn.subscribe(seen);
    latest().serverOpen();
    expect(conn.get()).not.toBe(first);
    expect(seen).toHaveBeenCalledTimes(1);
    off();
    latest().serverSend(viewMsg(1));
    expect(seen).toHaveBeenCalledTimes(1);
    conn.close();
  });

  it('sends intents as JSON, and drops them while the socket is not open', () => {
    vi.useFakeTimers();
    const conn = connect();
    conn.get().send({ t: 'join', name: 'Wei' }); // still connecting: dropped, no throw
    latest().serverOpen();
    conn.get().send({ t: 'join', name: 'Wei' });
    expect(latest().intents()).toEqual([HELLO, { t: 'join', name: 'Wei' }]);
    latest().serverClose();
    conn.get().send({ t: 'start' }); // reconnecting: dropped
    vi.advanceTimersByTime(500);
    latest().serverOpen();
    expect(latest().intents()).toEqual([HELLO]);
    conn.close();
  });

  it('pairs each event with the seq of the view it came with, and replaces them with each view', () => {
    const conn = connect();
    latest().serverOpen();
    const a: GameEvent = { type: 'started' };
    const b: GameEvent = { type: 'played', seat: 2 };
    latest().serverSend(viewMsg(7, [a, b]));
    expect(conn.get().events).toEqual([
      { seq: 7, event: a },
      { seq: 7, event: b },
    ]);
    latest().serverSend(viewMsg(8));
    expect(conn.get().events).toEqual([]);
    conn.close();
  });

  it('reconnects after a close and says hello again with the same token', () => {
    vi.useFakeTimers();
    const conn = connect();
    const first = latest();
    first.serverOpen();
    first.serverSend(viewMsg(1));
    first.serverClose(1006);
    expect(conn.get().status).toBe('reconnecting');
    expect(sockets()).toHaveLength(1);

    vi.advanceTimersByTime(499);
    expect(sockets()).toHaveLength(1);
    vi.advanceTimersByTime(1);
    expect(sockets()).toHaveLength(2);

    const second = latest();
    expect(second.url).toBe(first.url);
    expect(conn.get().status).toBe('reconnecting');
    second.serverOpen();
    expect(second.intents()).toEqual([HELLO]);
    expect(conn.get().status).toBe('open');
    conn.close();
  });

  it('backs off from 0.5 s, doubling to at most 5 s, and starts again after a view', async () => {
    vi.useFakeTimers();
    const conn = connect();
    latest().serverOpen();
    latest().serverSend(viewMsg(1));
    latest().serverClose();
    for (const delay of [500, 1000, 2000, 4000, 5000, 5000]) {
      const count = sockets().length;
      await vi.advanceTimersByTimeAsync(delay - 1);
      expect(sockets(), `waiting ${delay} ms`).toHaveLength(count);
      await vi.advanceTimersByTimeAsync(1);
      expect(sockets(), `after ${delay} ms`).toHaveLength(count + 1);
      latest().serverClose(); // fails before opening
    }
    // A socket that opens but closes before any view does not reset the delay.
    await vi.advanceTimersByTimeAsync(5000);
    latest().serverOpen();
    latest().serverClose();
    let count = sockets().length;
    await vi.advanceTimersByTimeAsync(4999);
    expect(sockets()).toHaveLength(count);
    await vi.advanceTimersByTimeAsync(1);
    expect(sockets()).toHaveLength(count + 1);
    // A view proves the connection works: the next drop waits 0.5 s again.
    latest().serverOpen();
    latest().serverSend(viewMsg(2));
    latest().serverClose();
    count = sockets().length;
    await vi.advanceTimersByTimeAsync(500);
    expect(sockets()).toHaveLength(count + 1);
    conn.close();
  });

  it('keeps the last view while reconnecting, and surfaces errors', () => {
    vi.useFakeTimers();
    const conn = connect();
    latest().serverOpen();
    latest().serverSend(viewMsg(5));
    const view = conn.get().view;
    expect(view).not.toBeNull();

    latest().serverSend({ t: 'error', error: 'name-taken' });
    expect(conn.get().lastError).toBe('name-taken');
    expect(conn.get().view).toBe(view);
    expect(conn.get().status).toBe('open');

    // A new view does not hide an error nobody has seen yet.
    latest().serverSend(viewMsg(6));
    expect(conn.get().lastError).toBe('name-taken');
    const view6 = conn.get().view;

    conn.get().clearError();
    expect(conn.get().lastError).toBeNull();

    latest().serverClose();
    expect(conn.get().status).toBe('reconnecting');
    expect(conn.get().view).toBe(view6);
    vi.advanceTimersByTime(500);
    latest().serverOpen();
    expect(conn.get().view).toBe(view6);
    latest().serverSend({ t: 'error', error: 'not-your-turn' });
    expect(conn.get().lastError).toBe('not-your-turn');
    latest().serverSend(viewMsg(9));
    expect(conn.get().view?.seq).toBe(9);
    conn.close();
  });

  it('reports the same error twice as two changes', () => {
    const conn = connect();
    latest().serverOpen();
    const seen = vi.fn();
    conn.subscribe(seen);
    latest().serverSend({ t: 'error', error: 'not-your-turn' });
    const first = conn.get();
    latest().serverSend({ t: 'error', error: 'not-your-turn' });
    expect(conn.get()).not.toBe(first);
    expect(seen).toHaveBeenCalledTimes(2);
    conn.close();
  });

  it('pings on the heartbeat interval', () => {
    vi.useFakeTimers();
    const conn = connect();
    vi.advanceTimersByTime(HEARTBEAT_MS * 2);
    expect(latest().pings()).toBe(0); // never before the socket opens
    latest().serverOpen();
    const before = conn.get();

    vi.advanceTimersByTime(HEARTBEAT_MS - 1);
    expect(latest().pings()).toBe(0);
    vi.advanceTimersByTime(1);
    expect(latest().pings()).toBe(1);
    expect(latest().sent[latest().sent.length - 1]).toBe('ping');

    latest().serverSend('pong'); // the auto-response is not JSON and changes nothing
    expect(conn.get()).toBe(before);
    vi.advanceTimersByTime(HEARTBEAT_MS);
    expect(latest().pings()).toBe(2);
    latest().serverSend('pong');

    conn.close();
    vi.advanceTimersByTime(HEARTBEAT_MS * 3);
    expect(latest().pings()).toBe(2);
  });

  it('stops pinging a closed socket and pings the new one', () => {
    vi.useFakeTimers();
    const conn = connect();
    const first = latest();
    first.serverOpen();
    first.serverClose();
    vi.advanceTimersByTime(500);
    const second = latest();
    second.serverOpen();
    vi.advanceTimersByTime(HEARTBEAT_MS);
    expect(first.pings()).toBe(0);
    expect(second.pings()).toBe(1);
    conn.close();
  });

  it('drops a socket that has gone silent and connects again at once', () => {
    vi.useFakeTimers();
    const conn = connect();
    const first = latest();
    first.serverOpen();
    first.serverSend(viewMsg(1));
    // Pongs keep it alive.
    for (let i = 0; i < 6; i++) {
      vi.advanceTimersByTime(HEARTBEAT_MS);
      first.serverSend('pong');
    }
    expect(sockets()).toHaveLength(1);
    // Then nothing comes back for DEAD_AFTER_MS.
    vi.advanceTimersByTime(DEAD_AFTER_MS - 1);
    expect(sockets()).toHaveLength(1);
    vi.advanceTimersByTime(HEARTBEAT_MS);
    expect(first.closedByClient).toBe(true);
    expect(sockets()).toHaveLength(2);
    expect(conn.get().status).toBe('reconnecting');
    expect(conn.get().view?.seq).toBe(1);

    // The old socket's close event, when it finally comes, changes nothing.
    latest().serverOpen();
    expect(latest().intents()).toEqual([HELLO]);
    first.serverClose();
    vi.advanceTimersByTime(10_000);
    expect(sockets()).toHaveLength(2);
    expect(conn.get().status).toBe('open');
    conn.close();
  });

  it('reconnects at once when the page becomes visible or the device comes back online', () => {
    vi.useFakeTimers();
    const doc = Object.assign(new EventTarget(), { visibilityState: 'visible' as DocumentVisibilityState });
    const win = new EventTarget();
    vi.stubGlobal('document', doc);
    vi.stubGlobal('addEventListener', win.addEventListener.bind(win));
    vi.stubGlobal('removeEventListener', win.removeEventListener.bind(win));

    const conn = connect();
    latest().serverOpen();
    latest().serverSend(viewMsg(1));
    latest().serverClose();
    // Failing again and again pushes the wait up to 4 s…
    for (const delay of [500, 1000, 2000]) {
      vi.advanceTimersByTime(delay);
      latest().serverClose();
    }
    expect(sockets()).toHaveLength(4);
    // …but waking the page connects now.
    doc.visibilityState = 'hidden';
    doc.dispatchEvent(new Event('visibilitychange'));
    expect(sockets()).toHaveLength(4);
    doc.visibilityState = 'visible';
    doc.dispatchEvent(new Event('visibilitychange'));
    expect(sockets()).toHaveLength(5);

    latest().serverClose();
    win.dispatchEvent(new Event('online'));
    expect(sockets()).toHaveLength(6);

    // An open socket that has been quiet a while is pinged on wake; one that
    // has been silent past the dead limit is replaced.
    latest().serverOpen();
    latest().serverSend(viewMsg(2));
    const open = latest();
    vi.advanceTimersByTime(5000);
    doc.dispatchEvent(new Event('visibilitychange'));
    expect(open.pings()).toBe(1);
    expect(sockets()).toHaveLength(6);
    // A phone asleep: timers do not run, then the clock jumps.
    vi.setSystemTime(Date.now() + DEAD_AFTER_MS + 60_000);
    doc.dispatchEvent(new Event('visibilitychange'));
    expect(open.closedByClient).toBe(true);
    expect(sockets()).toHaveLength(7);

    conn.close();
    doc.dispatchEvent(new Event('visibilitychange'));
    win.dispatchEvent(new Event('online'));
    expect(sockets()).toHaveLength(7);
  });

  it('reports a room that does not exist and stops trying', async () => {
    vi.useFakeTimers();
    const fetchMock = fakeFetch(false);
    vi.stubGlobal('fetch', fetchMock);
    const conn = connect();
    latest().serverClose(); // the upgrade was refused (404) before opening
    await vi.advanceTimersByTimeAsync(0);
    expect(fetchMock).toHaveBeenCalledWith('/api/rooms/7KQ4');
    expect(conn.get().status).toBe('missing');
    await vi.advanceTimersByTimeAsync(60_000);
    expect(sockets()).toHaveLength(1);
    conn.close();
  });

  it('keeps trying when the room exists or cannot be checked', async () => {
    vi.useFakeTimers();
    vi.stubGlobal('fetch', fakeFetch('down'));
    const conn = connect();
    latest().serverClose();
    await vi.advanceTimersByTimeAsync(500);
    expect(conn.get().status).toBe('reconnecting');
    expect(sockets()).toHaveLength(2);

    vi.stubGlobal('fetch', fakeFetch(true));
    latest().serverClose();
    await vi.advanceTimersByTimeAsync(1000);
    expect(conn.get().status).toBe('reconnecting');
    expect(sockets()).toHaveLength(3);
    conn.close();
  });

  it('does not check for the room when an open socket drops', async () => {
    vi.useFakeTimers();
    const fetchMock = fakeFetch(true);
    vi.stubGlobal('fetch', fetchMock);
    const conn = connect();
    latest().serverOpen();
    latest().serverSend(viewMsg(1));
    latest().serverClose();
    await vi.advanceTimersByTimeAsync(0);
    expect(fetchMock).not.toHaveBeenCalled();
    conn.close();
  });

  it('treats a no-room error as a missing room', () => {
    vi.useFakeTimers();
    const conn = connect();
    latest().serverOpen();
    latest().serverSend({ t: 'error', error: 'no-room' });
    expect(conn.get().status).toBe('missing');
    expect(latest().closedByClient).toBe(true);
    latest().serverClose();
    vi.advanceTimersByTime(60_000);
    expect(sockets()).toHaveLength(1);
    conn.close();
  });

  it('reloads the page when the server runs a different build', () => {
    vi.useFakeTimers();
    const conn = connect();
    latest().serverOpen();
    latest().serverSend({ t: 'reload' });
    expect(reload).toHaveBeenCalledTimes(1);
    latest().serverClose();
    vi.advanceTimersByTime(60_000);
    expect(sockets()).toHaveLength(1);
    conn.close();
  });

  it('does not reload over and over: a second reload within 10 s waits', () => {
    vi.useFakeTimers();
    const session = memoryStorage();
    vi.stubGlobal('sessionStorage', session);
    session.setItem('shengji.reloadAt', String(Date.now() - 4000));
    const conn = connect();
    latest().serverOpen();
    latest().serverSend({ t: 'reload' });
    expect(reload).not.toHaveBeenCalled();
    vi.advanceTimersByTime(5999);
    expect(reload).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(reload).toHaveBeenCalledTimes(1);
    expect(Number(session.getItem('shengji.reloadAt'))).toBe(Date.now());
    conn.close();
  });

  it('ignores frames it does not understand', () => {
    const conn = connect();
    latest().serverOpen();
    latest().serverSend(viewMsg(1));
    const before = conn.get();
    for (const frame of ['garbage', '[1,2]', 'null', '42', '{"t":"what"}', '{"t":"view"}', '{"t":"view","view":null}', '{"t":"error"}']) {
      expect(() => latest().serverSend(frame), frame).not.toThrow();
    }
    expect(conn.get()).toBe(before);
    conn.close();
  });

  it('close stops reconnecting, pinging and notifying', () => {
    vi.useFakeTimers();
    const conn = connect();
    const seen = vi.fn();
    conn.subscribe(seen);
    latest().serverOpen();
    seen.mockClear();
    conn.close();
    expect(latest().closedByClient).toBe(true);
    latest().serverSend(viewMsg(3));
    latest().serverClose();
    vi.advanceTimersByTime(60_000);
    expect(sockets()).toHaveLength(1);
    expect(latest().pings()).toBe(0);
    expect(seen).not.toHaveBeenCalled();
    expect(conn.get().view).toBeNull();
  });

  it('close while waiting to reconnect cancels the wait', () => {
    vi.useFakeTimers();
    const conn = connect();
    latest().serverOpen();
    latest().serverClose();
    conn.close();
    vi.advanceTimersByTime(60_000);
    expect(sockets()).toHaveLength(1);
  });
});

describe('review probes', () => {
  it('never puts the device token in the socket URL (design 7.1: tokens never appear in a URL)', () => {
    const conn = createRoomConnection('7KQ4', {
      WebSocketImpl: FakeSocket as unknown as typeof WebSocket,
      token: 'secret-token-0123456789',
      build: 'b42',
    });
    expect(latest().url).not.toContain('secret-token-0123456789');
    latest().serverOpen();
    expect(latest().intents()).toEqual([{ t: 'hello', token: 'secret-token-0123456789', build: 'b42' }]);
    conn.close();
  });

  it('a wake-up reconnect replaces the pending backoff retry: no second socket when the old wait runs out', () => {
    vi.useFakeTimers();
    const doc = Object.assign(new EventTarget(), { visibilityState: 'visible' as DocumentVisibilityState });
    vi.stubGlobal('document', doc);
    const conn = connect();
    latest().serverOpen();
    latest().serverSend(viewMsg(1));
    latest().serverClose(); // a retry is now pending in 500 ms
    expect(sockets()).toHaveLength(1);
    doc.dispatchEvent(new Event('visibilitychange'));
    expect(sockets()).toHaveLength(2);
    // Well past the old wait, and short of the new socket's own handshake limit.
    vi.advanceTimersByTime(CONNECT_TIMEOUT_MS - 1);
    expect(sockets()).toHaveLength(2);
    latest().serverOpen();
    expect(latest().intents()).toEqual([HELLO]);
    conn.close();
  });

  it('a socket given up as silent can no longer change the view', () => {
    vi.useFakeTimers();
    const conn = connect();
    const first = latest();
    first.serverOpen();
    first.serverSend(viewMsg(1));
    vi.advanceTimersByTime(DEAD_AFTER_MS + HEARTBEAT_MS);
    expect(sockets()).toHaveLength(2);
    first.serverSend(viewMsg(99));
    first.serverSend({ t: 'error', error: 'no-room' });
    expect(conn.get().view?.seq).toBe(1);
    expect(conn.get().status).toBe('reconnecting');
    conn.close();
  });

  it('send after close is dropped without throwing', () => {
    const conn = connect();
    latest().serverOpen();
    conn.close();
    expect(() => conn.get().send({ t: 'start' })).not.toThrow();
    expect(latest().intents()).toEqual([HELLO]);
  });

  it('a reload message reloads within 10 s even when the saved reload time is in the future (clock moved back)', () => {
    vi.useFakeTimers();
    const session = memoryStorage();
    vi.stubGlobal('sessionStorage', session);
    session.setItem('shengji.reloadAt', String(Date.now() + 60 * 60 * 1000));
    const conn = connect();
    latest().serverOpen();
    latest().serverSend({ t: 'reload' });
    vi.advanceTimersByTime(10_000);
    expect(reload).toHaveBeenCalledTimes(1);
    conn.close();
  });
});

// ---------------------------------------------------------------------------
// Task 22b: faults a group meets in normal play (final review).

const SEATED = { id: 'p1', seat: 0, isHost: false };

// A round in some phase, as a seated player sees it (only the phase matters here).
function roundOf(phase: RoundPhase): RoundView {
  return {
    phase,
    level: 2,
    levels: [2, 2, 2, 2],
    trump: null,
    dealer: 0,
    firstRound: true,
    dealt: 0,
    handSizes: [0, 0, 0, 0],
    hand: [],
    kittySize: 8,
    kittyTaken: [],
    buried: [],
    kittyRevealed: [],
    declarations: [],
    passed: [false, false, false, false],
    declareEndsAt: null,
    calls: [],
    friends: [],
    piles: [0, 0, 0, 0],
    caught: 0,
    turn: null,
    trick: null,
    lastTrick: null,
    tricksPlayed: 0,
    result: null,
  };
}

// The view of round `roundNumber` in `phase`, for a seated player.
const roundMsg = (seq: number, phase: RoundPhase, roundNumber = 1): ServerMsg =>
  viewMsg(seq, [], { phase: 'round', roundNumber, round: roundOf(phase), you: SEATED, canJoin: false });

describe('a view from another build', () => {
  it('reloads the page and is not applied', () => {
    vi.useFakeTimers();
    const conn = connect();
    const sock = latest();
    sock.serverOpen();
    sock.serverSend(viewMsg(1));
    const view = conn.get().view;
    expect(view?.seq).toBe(1);

    // The room picked up new code while this socket stayed connected.
    sock.serverSend({ t: 'view', view: viewOf(2, { build: 'b43', players: [{ id: 'p9', name: 'New', level: 2, online: true }] }), events: [{ type: 'joined', playerId: 'p9' }] });
    expect(reload).toHaveBeenCalledTimes(1);
    expect(conn.get().view).toBe(view);
    expect(conn.get().events).toEqual([]);
    expect(sock.closedByClient).toBe(true);
    sock.serverClose();
    vi.advanceTimersByTime(60_000);
    expect(sockets()).toHaveLength(1);
    conn.close();
  });

  it('is not applied when it is the first view either', () => {
    vi.useFakeTimers();
    const conn = connect();
    latest().serverOpen();
    latest().serverSend({ t: 'view', view: viewOf(1, { build: 'b43' }), events: [] });
    expect(reload).toHaveBeenCalledTimes(1);
    expect(conn.get().view).toBeNull();
    conn.close();
  });

  it('waits out the reload guard like a reload message', () => {
    vi.useFakeTimers();
    const session = memoryStorage();
    vi.stubGlobal('sessionStorage', session);
    session.setItem('shengji.reloadAt', String(Date.now() - 4000));
    const conn = connect();
    latest().serverOpen();
    latest().serverSend(viewMsg(1));
    latest().serverSend({ t: 'view', view: viewOf(2, { build: 'b43' }), events: [] });
    expect(reload).not.toHaveBeenCalled();
    expect(conn.get().status).toBe('reconnecting');
    expect(conn.get().view?.seq).toBe(1);
    vi.advanceTimersByTime(5999);
    expect(reload).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(reload).toHaveBeenCalledTimes(1);
    expect(sockets()).toHaveLength(1);
    conn.close();
  });
});

describe('a visitor without a seat keeps asking for a while', () => {
  it('says hello on the heartbeat while the view has no seat, and pings once seated', () => {
    vi.useFakeTimers();
    const conn = connect();
    const sock = latest();
    sock.serverOpen();
    sock.serverSend(viewMsg(1)); // you: null
    vi.advanceTimersByTime(HEARTBEAT_MS);
    expect(sock.pings()).toBe(0);
    expect(sock.sent).toEqual([JSON.stringify(HELLO), JSON.stringify(HELLO)]); // the same JSON as on open

    sock.serverSend(viewMsg(2, [], { you: SEATED }));
    vi.advanceTimersByTime(HEARTBEAT_MS);
    expect(sock.pings()).toBe(1);
    expect(sock.intents()).toEqual([HELLO, HELLO]);

    // Removed from the lobby: without a seat again, so asking again.
    sock.serverSend(viewMsg(3));
    vi.advanceTimersByTime(HEARTBEAT_MS);
    expect(sock.intents()).toEqual([HELLO, HELLO, HELLO]);
    expect(sock.pings()).toBe(1);
    conn.close();
  });

  it('pings while it has no view yet (its hello is already on the way)', () => {
    vi.useFakeTimers();
    const conn = connect();
    latest().serverOpen();
    vi.advanceTimersByTime(HEARTBEAT_MS);
    expect(latest().intents()).toEqual([HELLO]);
    expect(latest().pings()).toBe(1);
    conn.close();
  });

  it('still gives up a silent socket: a hello nobody answers proves nothing', () => {
    vi.useFakeTimers();
    const conn = connect();
    const first = latest();
    first.serverOpen();
    first.serverSend(viewMsg(1));
    vi.advanceTimersByTime(DEAD_AFTER_MS - 1);
    expect(sockets()).toHaveLength(1);
    vi.advanceTimersByTime(HEARTBEAT_MS);
    expect(first.closedByClient).toBe(true);
    expect(sockets()).toHaveLength(2);
    conn.close();
  });

  it("stays well inside the server's frame limits", () => {
    vi.useFakeTimers();
    const conn = connect();
    const sock = latest();
    sock.serverOpen();
    // The room's limits count frames from the first one, the hello on open.
    // A ping never reaches the room's code (the runtime answers it), so only
    // the hellos count.
    const stamps = [Date.now()];
    sock.serverSend(viewMsg(1));
    // Ten minutes at the join step, the room answering each hello with a view
    // and each ping with a pong.
    for (let i = 0; i < 60; i++) {
      const before = sock.sent.length;
      vi.advanceTimersByTime(HEARTBEAT_MS);
      expect(sock.sent.length - before, `heartbeat ${i}`).toBe(1);
      if (sock.sent[sock.sent.length - 1] === 'ping') sock.serverSend('pong');
      else {
        stamps.push(Date.now());
        sock.serverSend(viewMsg(1));
      }
    }
    expect(sockets()).toHaveLength(1);
    // Every other frame is a hello, and the room accepts a hello with a good
    // token and build: only the first frame ever counts against FRAMES_BEFORE_HELLO.
    expect(sock.sent.every((frame) => frame === 'ping' || frame === JSON.stringify(HELLO))).toBe(true);
    expect(stamps).toHaveLength(UNSEATED_HELLO_MS / HEARTBEAT_MS);
    expect(FRAMES_BEFORE_HELLO).toBeGreaterThan(1);
    // Run through the server's own per-socket budget, the bucket never drops below one frame short of full.
    let bucket: Bucket | undefined;
    let lowest = SOCKET_BURST;
    for (const at of stamps) {
      const taken = takeToken(bucket, at);
      expect(taken.ok).toBe(true);
      bucket = taken.bucket;
      lowest = Math.min(lowest, bucket.tokens);
    }
    expect(lowest).toBeGreaterThanOrEqual(SOCKET_BURST - 1);
    expect(1000 / HEARTBEAT_MS).toBeLessThan(SOCKET_REFILL_PER_S);
    conn.close();
  });

  // A hello wakes the room's object, and one every heartbeat would keep a room
  // awake (and counted against the free plan's daily allowance) for as long
  // as anybody left a tab open at the join step.
  it('asks for UNSEATED_HELLO_MS after its socket opened, then only pings', () => {
    vi.useFakeTimers();
    const conn = connect();
    const sock = latest();
    sock.serverOpen();
    sock.serverSend(viewMsg(1));
    const asks = UNSEATED_HELLO_MS / HEARTBEAT_MS; // the hello on open, and each heartbeat before the time is up
    for (let i = 0; i < asks - 1; i++) {
      vi.advanceTimersByTime(HEARTBEAT_MS);
      sock.serverSend(viewMsg(1));
    }
    expect(sock.intents()).toHaveLength(asks);
    expect(sock.pings()).toBe(0);
    for (let i = 0; i < 12; i++) {
      vi.advanceTimersByTime(HEARTBEAT_MS);
      sock.serverSend('pong');
    }
    expect(sock.intents()).toHaveLength(asks);
    expect(sock.pings()).toBe(12);
    expect(sockets()).toHaveLength(1);
    conn.close();
  });

  it('starts asking again when the page wakes', () => {
    vi.useFakeTimers();
    const doc = Object.assign(new EventTarget(), { visibilityState: 'visible' as DocumentVisibilityState });
    vi.stubGlobal('document', doc);
    const conn = connect();
    const sock = latest();
    sock.serverOpen();
    sock.serverSend(viewMsg(1));
    for (let t = 0; t < UNSEATED_HELLO_MS + HEARTBEAT_MS; t += HEARTBEAT_MS) {
      vi.advanceTimersByTime(HEARTBEAT_MS);
      sock.serverSend('pong');
    }
    const asked = sock.intents().length;
    const pinged = sock.pings();
    expect(sock.sent[sock.sent.length - 1]).toBe('ping');

    // Hidden: nothing changes.
    doc.visibilityState = 'hidden';
    doc.dispatchEvent(new Event('visibilitychange'));
    vi.advanceTimersByTime(HEARTBEAT_MS);
    sock.serverSend('pong');
    expect(sock.intents()).toHaveLength(asked);

    // Back: the wake's own ping, then hellos again on the heartbeat.
    doc.visibilityState = 'visible';
    doc.dispatchEvent(new Event('visibilitychange'));
    expect(sock.pings()).toBe(pinged + 2);
    vi.advanceTimersByTime(HEARTBEAT_MS);
    sock.serverSend(viewMsg(1));
    vi.advanceTimersByTime(HEARTBEAT_MS);
    sock.serverSend(viewMsg(1));
    expect(sock.intents()).toHaveLength(asked + 2);
    expect(sock.pings()).toBe(pinged + 2);
    expect(sockets()).toHaveLength(1);
    conn.close();
  });

  it('starts asking again when it loses its seat, and on a new socket', () => {
    vi.useFakeTimers();
    const conn = connect();
    const sock = latest();
    sock.serverOpen();
    sock.serverSend(viewMsg(1, [], { you: SEATED }));
    // Seated for longer than the asking lasts: pings only.
    for (let t = 0; t < UNSEATED_HELLO_MS + HEARTBEAT_MS; t += HEARTBEAT_MS) {
      vi.advanceTimersByTime(HEARTBEAT_MS);
      sock.serverSend('pong');
    }
    expect(sock.intents()).toEqual([HELLO]);
    // Removed from the lobby.
    sock.serverSend(viewMsg(2));
    vi.advanceTimersByTime(HEARTBEAT_MS);
    sock.serverSend(viewMsg(2));
    expect(sock.intents()).toEqual([HELLO, HELLO]);
    // A view that still has no seat does not start the time again.
    for (let t = 0; t < UNSEATED_HELLO_MS; t += HEARTBEAT_MS) {
      vi.advanceTimersByTime(HEARTBEAT_MS);
      if (sock.sent[sock.sent.length - 1] === 'ping') sock.serverSend('pong');
      else sock.serverSend(viewMsg(2));
    }
    expect(sock.sent[sock.sent.length - 1]).toBe('ping');
    expect(sock.intents()).toHaveLength(UNSEATED_HELLO_MS / HEARTBEAT_MS); // the hello on open, then 29 after losing the seat

    // The socket drops; the next one asks afresh.
    sock.serverClose();
    vi.advanceTimersByTime(500);
    const next = latest();
    expect(next).not.toBe(sock);
    next.serverOpen();
    next.serverSend(viewMsg(2));
    vi.advanceTimersByTime(HEARTBEAT_MS);
    expect(next.intents()).toEqual([HELLO, HELLO]);
    expect(next.pings()).toBe(0);
    conn.close();
  });
});

describe('an error belongs to the moment it refused', () => {
  it('drops an error that arrives after the room has moved to another phase', () => {
    const conn = connect();
    latest().serverOpen();
    latest().serverSend(roundMsg(10, 'declaring'));
    conn.get().send({ t: 'pass' });
    // The window closed before the pass arrived: the room sends the next phase, then the refusal.
    latest().serverSend(roundMsg(11, 'burying'));
    latest().serverSend({ t: 'error', error: 'wrong-phase' });
    expect(conn.get().lastError).toBeNull();
    expect(conn.get().view?.round?.phase).toBe('burying');
    conn.close();
  });

  it('clears an error when a view of another phase follows it', () => {
    const conn = connect();
    latest().serverOpen();
    latest().serverSend(roundMsg(10, 'declaring'));
    conn.get().send({ t: 'pass' });
    latest().serverSend({ t: 'error', error: 'wrong-phase' });
    expect(conn.get().lastError).toBe('wrong-phase');
    latest().serverSend(roundMsg(11, 'burying'));
    expect(conn.get().lastError).toBeNull();
    conn.close();
  });

  it('drops the refusal of a second join once the first has seated the viewer', () => {
    const conn = connect();
    latest().serverOpen();
    latest().serverSend(viewMsg(3)); // no seat
    conn.get().send({ t: 'join', name: 'Tess' });
    conn.get().send({ t: 'join', name: 'Tess' });
    latest().serverSend(viewMsg(4, [], { you: SEATED, canJoin: false }));
    latest().serverSend({ t: 'error', error: 'already-seated' });
    expect(conn.get().lastError).toBeNull();
    conn.close();
  });

  it('keeps an error through later views of the same phase', () => {
    const conn = connect();
    latest().serverOpen();
    latest().serverSend(roundMsg(20, 'playing'));
    conn.get().send({ t: 'play', cards: [3] });
    latest().serverSend({ t: 'error', error: 'not-your-turn' });
    // Others play on: the same phase, so the refusal stays until it is seen.
    latest().serverSend(roundMsg(21, 'playing'));
    latest().serverSend(roundMsg(22, 'playing'));
    expect(conn.get().view?.seq).toBe(22);
    expect(conn.get().lastError).toBe('not-your-turn');
    conn.get().clearError();
    expect(conn.get().lastError).toBeNull();
    latest().serverSend(roundMsg(23, 'playing'));
    expect(conn.get().lastError).toBeNull();
    conn.close();
  });

  it('keeps an error that arrives in the same phase as its send, even after views in between', () => {
    const conn = connect();
    latest().serverOpen();
    latest().serverSend(roundMsg(20, 'playing'));
    conn.get().send({ t: 'play', cards: [3] });
    latest().serverSend(roundMsg(21, 'playing'));
    latest().serverSend({ t: 'error', error: 'not-your-turn' });
    expect(conn.get().lastError).toBe('not-your-turn');
    conn.close();
  });

  it('a new round clears it even in the same round phase, and so does the start of the game', () => {
    const conn = connect();
    latest().serverOpen();
    latest().serverSend(viewMsg(5, [], { you: SEATED }));
    conn.get().send({ t: 'start' });
    latest().serverSend({ t: 'error', error: 'too-few-players' });
    expect(conn.get().lastError).toBe('too-few-players');
    latest().serverSend(roundMsg(6, 'dealing'));
    expect(conn.get().lastError).toBeNull();

    latest().serverSend(roundMsg(40, 'playing', 1));
    conn.get().send({ t: 'play', cards: [3] });
    latest().serverSend({ t: 'error', error: 'not-your-turn' });
    expect(conn.get().lastError).toBe('not-your-turn');
    latest().serverSend(roundMsg(41, 'playing', 2));
    expect(conn.get().lastError).toBeNull();
    conn.close();
  });

  it('losing the seat clears it', () => {
    const conn = connect();
    latest().serverOpen();
    latest().serverSend(viewMsg(5, [], { you: SEATED }));
    conn.get().send({ t: 'settings', speed: 'fast' });
    latest().serverSend({ t: 'error', error: 'not-host' });
    expect(conn.get().lastError).toBe('not-host');
    latest().serverSend(viewMsg(6)); // removed by the host
    expect(conn.get().lastError).toBeNull();
    conn.close();
  });

  it('judges an error by the latest send', () => {
    const conn = connect();
    latest().serverOpen();
    latest().serverSend(roundMsg(10, 'declaring'));
    conn.get().send({ t: 'pass' });
    latest().serverSend(roundMsg(11, 'burying'));
    conn.get().send({ t: 'bury', cards: [1, 2, 3, 4, 5, 6, 7, 8] });
    latest().serverSend({ t: 'error', error: 'not-in-hand' });
    expect(conn.get().lastError).toBe('not-in-hand');
    conn.close();
  });

  it('a send dropped while the socket is down does not change whose moment it is', () => {
    vi.useFakeTimers();
    const conn = connect();
    latest().serverOpen();
    latest().serverSend(roundMsg(10, 'declaring'));
    latest().serverClose();
    conn.get().send({ t: 'pass' }); // dropped: not sent
    vi.advanceTimersByTime(500);
    latest().serverOpen();
    latest().serverSend(roundMsg(11, 'burying'));
    // An error with no send since this phase began is about this phase.
    latest().serverSend({ t: 'error', error: 'not-dealer' });
    expect(conn.get().lastError).toBe('not-dealer');
    conn.close();
  });
});

describe('a socket stuck in its handshake', () => {
  it('is given up CONNECT_TIMEOUT_MS after connect(), with the room check, and another is tried', async () => {
    vi.useFakeTimers();
    const fetchMock = fakeFetch(true);
    vi.stubGlobal('fetch', fetchMock);
    const conn = connect();
    const first = latest();
    await vi.advanceTimersByTimeAsync(CONNECT_TIMEOUT_MS - 1);
    expect(first.closedByClient).toBe(false);
    expect(conn.get().status).toBe('connecting');
    expect(fetchMock).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(1);
    expect(first.closedByClient).toBe(true);
    expect(conn.get().status).toBe('reconnecting');
    expect(fetchMock).toHaveBeenCalledWith('/api/rooms/7KQ4');
    expect(sockets()).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(499);
    expect(sockets()).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(sockets()).toHaveLength(2);

    // The abandoned socket's late events change nothing.
    first.serverOpen();
    first.serverSend(viewMsg(5));
    first.serverClose();
    expect(conn.get().view).toBeNull();
    expect(sockets()).toHaveLength(2);

    // The next one hangs too: given up again, and the wait has doubled.
    const second = latest();
    await vi.advanceTimersByTimeAsync(CONNECT_TIMEOUT_MS);
    expect(second.closedByClient).toBe(true);
    await vi.advanceTimersByTimeAsync(999);
    expect(sockets()).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(1);
    expect(sockets()).toHaveLength(3);
    latest().serverOpen();
    expect(latest().intents()).toEqual([HELLO]);
    expect(conn.get().status).toBe('open');
    conn.close();
  });

  it('is not given up when it opens in time', () => {
    vi.useFakeTimers();
    const conn = connect();
    vi.advanceTimersByTime(CONNECT_TIMEOUT_MS - 1);
    latest().serverOpen();
    latest().serverSend(viewMsg(1));
    for (let i = 0; i < 6; i++) {
      vi.advanceTimersByTime(HEARTBEAT_MS);
      latest().serverSend(viewMsg(1));
    }
    expect(sockets()).toHaveLength(1);
    expect(latest().closedByClient).toBe(false);
    expect(conn.get().status).toBe('open');
    conn.close();
  });

  it('is given up after a reconnect too, keeping the last view', async () => {
    vi.useFakeTimers();
    const fetchMock = fakeFetch(true);
    vi.stubGlobal('fetch', fetchMock);
    const conn = connect();
    latest().serverOpen();
    latest().serverSend(viewMsg(1));
    latest().serverClose(1006);
    expect(fetchMock).not.toHaveBeenCalled(); // an open socket dropped: no room check
    await vi.advanceTimersByTimeAsync(500);
    const stuck = latest();
    expect(sockets()).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(CONNECT_TIMEOUT_MS);
    expect(stuck.closedByClient).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(conn.get().status).toBe('reconnecting');
    expect(conn.get().view?.seq).toBe(1);
    await vi.advanceTimersByTimeAsync(1000);
    expect(sockets()).toHaveLength(3);
    conn.close();
  });

  it('can turn out to be a room that no longer exists', async () => {
    vi.useFakeTimers();
    vi.stubGlobal('fetch', fakeFetch(false));
    const conn = connect();
    await vi.advanceTimersByTimeAsync(CONNECT_TIMEOUT_MS);
    await vi.advanceTimersByTimeAsync(0);
    expect(conn.get().status).toBe('missing');
    await vi.advanceTimersByTimeAsync(60_000);
    expect(sockets()).toHaveLength(1);
    conn.close();
  });

  it('close() cancels the handshake limit', () => {
    vi.useFakeTimers();
    const conn = connect();
    conn.close();
    vi.advanceTimersByTime(CONNECT_TIMEOUT_MS * 3);
    expect(sockets()).toHaveLength(1);
    expect(reload).not.toHaveBeenCalled();
  });

  it('on waking, one connecting for more than CONNECTING_STALE_MS is replaced; a younger one is left alone', () => {
    vi.useFakeTimers();
    const doc = Object.assign(new EventTarget(), { visibilityState: 'visible' as DocumentVisibilityState });
    const win = new EventTarget();
    vi.stubGlobal('document', doc);
    vi.stubGlobal('addEventListener', win.addEventListener.bind(win));
    vi.stubGlobal('removeEventListener', win.removeEventListener.bind(win));

    const conn = connect();
    latest().serverOpen();
    latest().serverSend(viewMsg(1));
    latest().serverClose();
    vi.advanceTimersByTime(500);
    const stuck = latest();
    expect(sockets()).toHaveLength(2);

    // Exactly the limit: still young enough.
    vi.advanceTimersByTime(CONNECTING_STALE_MS);
    doc.dispatchEvent(new Event('visibilitychange'));
    win.dispatchEvent(new Event('online'));
    expect(sockets()).toHaveLength(2);
    expect(stuck.closedByClient).toBe(false);

    vi.advanceTimersByTime(1);
    win.dispatchEvent(new Event('online'));
    expect(stuck.closedByClient).toBe(true);
    expect(sockets()).toHaveLength(3);
    expect(conn.get().status).toBe('reconnecting');
    expect(conn.get().view?.seq).toBe(1);

    // The replacement is young: waking again leaves it alone.
    doc.dispatchEvent(new Event('visibilitychange'));
    expect(sockets()).toHaveLength(3);
    latest().serverOpen();
    expect(latest().intents()).toEqual([HELLO]);
    expect(conn.get().status).toBe('open');
    conn.close();
  });

  it('a phone that slept through a handshake replaces the socket on waking, once', () => {
    vi.useFakeTimers();
    const doc = Object.assign(new EventTarget(), { visibilityState: 'visible' as DocumentVisibilityState });
    vi.stubGlobal('document', doc);
    const conn = connect(); // the first socket: never opens
    const stuck = latest();
    // Asleep: timers do not run, then the clock jumps.
    vi.setSystemTime(Date.now() + 60_000);
    doc.dispatchEvent(new Event('visibilitychange'));
    expect(stuck.closedByClient).toBe(true);
    expect(sockets()).toHaveLength(2);
    // The replacement opens; the abandoned socket's handshake limit, when it
    // passes, does not drop it.
    latest().serverOpen();
    latest().serverSend(viewMsg(1));
    vi.advanceTimersByTime(CONNECT_TIMEOUT_MS * 2);
    expect(sockets()).toHaveLength(2);
    expect(latest().closedByClient).toBe(false);
    expect(conn.get().status).toBe('open');
    conn.close();
  });
});

describe('review probes', () => {
  // Task 22b, review round 1.

  it('a heartbeat hello is not a send: the refusal of a join sent before it is still shown', () => {
    vi.useFakeTimers();
    const conn = connect();
    const sock = latest();
    sock.serverOpen();
    sock.serverSend(viewMsg(3));
    conn.get().send({ t: 'join', name: 'Wei' });
    vi.advanceTimersByTime(HEARTBEAT_MS);
    expect(sock.intents()).toEqual([HELLO, { t: 'join', name: 'Wei' }, HELLO]);
    sock.serverSend(viewMsg(3)); // the hello's answer: the same moment
    sock.serverSend({ t: 'error', error: 'name-taken' });
    expect(conn.get().lastError).toBe('name-taken');
    // Later hellos' answers, still the same moment, keep it.
    vi.advanceTimersByTime(HEARTBEAT_MS);
    sock.serverSend(viewMsg(3));
    expect(conn.get().lastError).toBe('name-taken');
    conn.close();
  });

  it('each socket has its own handshake limit: one made on waking is not cut short by the old deadline', () => {
    vi.useFakeTimers();
    const doc = Object.assign(new EventTarget(), { visibilityState: 'visible' as DocumentVisibilityState });
    vi.stubGlobal('document', doc);
    const conn = connect();
    const first = latest();
    vi.advanceTimersByTime(CONNECTING_STALE_MS + 1);
    doc.dispatchEvent(new Event('visibilitychange'));
    expect(first.closedByClient).toBe(true);
    expect(sockets()).toHaveLength(2);
    const second = latest();
    // Past the first socket's deadline, short of the second's.
    vi.advanceTimersByTime(CONNECT_TIMEOUT_MS - 1);
    expect(second.closedByClient).toBe(false);
    expect(sockets()).toHaveLength(2);
    vi.advanceTimersByTime(1);
    expect(second.closedByClient).toBe(true);
    expect(conn.get().status).toBe('reconnecting');
    vi.advanceTimersByTime(500);
    expect(sockets()).toHaveLength(3);
    conn.close();
  });

  it('a view from another build on a later socket reloads too; nothing pings or reconnects afterwards', () => {
    vi.useFakeTimers();
    const session = memoryStorage();
    vi.stubGlobal('sessionStorage', session);
    session.setItem('shengji.reloadAt', String(Date.now() - 1000)); // the guard holds the reload for 9 s
    const conn = connect();
    latest().serverOpen();
    latest().serverSend(viewMsg(1));
    latest().serverClose();
    vi.advanceTimersByTime(500);
    const sock = latest();
    sock.serverOpen();
    sock.serverSend({ t: 'view', view: viewOf(2, { build: 'b43' }), events: [] });
    expect(conn.get().view?.seq).toBe(1);
    const sent = sock.sent.length;
    vi.advanceTimersByTime(HEARTBEAT_MS * 3);
    expect(sock.sent).toHaveLength(sent);
    expect(sockets()).toHaveLength(2);
    expect(reload).toHaveBeenCalledTimes(1);
    conn.close();
  });

  it('a kept error outlives a reconnect when the room is still at the same moment', () => {
    vi.useFakeTimers();
    const conn = connect();
    latest().serverOpen();
    latest().serverSend(roundMsg(20, 'playing'));
    conn.get().send({ t: 'play', cards: [3] });
    latest().serverSend({ t: 'error', error: 'not-your-turn' });
    latest().serverClose();
    vi.advanceTimersByTime(500);
    latest().serverOpen();
    latest().serverSend(roundMsg(20, 'playing'));
    expect(conn.get().lastError).toBe('not-your-turn');
    // And a refusal sent before the drop, arriving after the room moved on, is dropped.
    conn.get().send({ t: 'play', cards: [4] });
    latest().serverSend(roundMsg(21, 'done'));
    expect(conn.get().lastError).toBeNull();
    latest().serverSend({ t: 'error', error: 'not-your-turn' });
    expect(conn.get().lastError).toBeNull();
    conn.close();
  });

  it('a claim sent without a seat, refused after the seat came back to its owner, is shown', () => {
    const conn = connect();
    latest().serverOpen();
    latest().serverSend(viewMsg(7, [], { phase: 'round', roundNumber: 1, round: null, canJoin: false, claimable: ['p2'] }));
    conn.get().send({ t: 'claim', playerId: 'p2' });
    // The owner's device spoke first: a view where the seat is no longer claimable, same moment.
    latest().serverSend(viewMsg(8, [], { phase: 'round', roundNumber: 1, round: null, canJoin: false, claimable: [] }));
    latest().serverSend({ t: 'error', error: 'seat-online' });
    expect(conn.get().lastError).toBe('seat-online');
    conn.close();
  });
});

describe('room HTTP API', () => {
  it('creates a room and returns its code', async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ code: '7KQ4' }), { status: 201 }));
    vi.stubGlobal('fetch', fetchMock);
    await expect(createRoom()).resolves.toBe('7KQ4');
    expect(fetchMock).toHaveBeenCalledWith('/api/rooms', { method: 'POST' });
  });

  it('fails to create on a server error or a malformed answer', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('nope', { status: 500 })));
    await expect(createRoom()).rejects.toThrow();
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ code: 'bad!' }), { status: 201 })));
    await expect(createRoom()).rejects.toThrow();
    vi.stubGlobal('fetch', vi.fn(async () => new Response('not json', { status: 201 })));
    await expect(createRoom()).rejects.toThrow();
    vi.stubGlobal('fetch', fakeFetch('down'));
    await expect(createRoom()).rejects.toThrow();
  });

  it('says whether a room exists, or null when it cannot tell', async () => {
    vi.stubGlobal('fetch', fakeFetch(true));
    await expect(roomExists('7KQ4')).resolves.toBe(true);
    vi.stubGlobal('fetch', fakeFetch(false));
    await expect(roomExists('7KQ4')).resolves.toBe(false);
    vi.stubGlobal('fetch', fakeFetch('down'));
    await expect(roomExists('7KQ4')).resolves.toBeNull();
    vi.stubGlobal('fetch', vi.fn(async () => new Response('', { status: 503 })));
    await expect(roomExists('7KQ4')).resolves.toBeNull();
  });
});

describe('identity', () => {
  it('creates a token once and keeps it in localStorage', () => {
    const storage = memoryStorage();
    vi.stubGlobal('localStorage', storage);
    const token = getToken();
    expect(token).toMatch(/^[0-9a-f]{32}$/);
    expect(storage.getItem('shengji.token')).toBe(token);
    expect(getToken()).toBe(token);
  });

  it('reuses a token already saved on the device', () => {
    const storage = memoryStorage();
    storage.setItem('shengji.token', 'saved-token-from-before-0123');
    vi.stubGlobal('localStorage', storage);
    expect(getToken()).toBe('saved-token-from-before-0123');
  });

  it('replaces a saved token the server would refuse', () => {
    for (const bad of ['', 'short', 'x'.repeat(TOKEN_MAX + 1), 'has spaces in it, too many']) {
      const storage = memoryStorage();
      storage.setItem('shengji.token', bad);
      vi.stubGlobal('localStorage', storage);
      const token = getToken();
      expect(token, bad).not.toBe(bad);
      expect(token.length).toBeLessThanOrEqual(TOKEN_MAX);
      expect(storage.getItem('shengji.token')).toBe(token);
    }
  });

  it('keeps one token for the page when storage is missing or throws', () => {
    vi.stubGlobal('localStorage', undefined);
    const token = getToken();
    expect(getToken()).toBe(token);
    vi.stubGlobal('localStorage', {
      getItem: () => {
        throw new Error('SecurityError');
      },
      setItem: () => {
        throw new Error('QuotaExceededError');
      },
    });
    expect(getToken()).toBe(token);
    expect(getSavedName()).toBe('');
    expect(() => saveName('Wei')).not.toThrow();
  });

  it('remembers the name', () => {
    vi.stubGlobal('localStorage', memoryStorage());
    expect(getSavedName()).toBe('');
    saveName('梅梅');
    expect(getSavedName()).toBe('梅梅');
    expect(localStorage.getItem('shengji.name')).toBe('梅梅');
  });
});
