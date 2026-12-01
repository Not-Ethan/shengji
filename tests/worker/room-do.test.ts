// The room's Durable Object (src/worker/room-do.ts) in a fake runtime:
// storage (kv and the alarm), sockets and the clock, built the same way as
// tests/audit/gap-0.test.ts. It covers what the integration tests cannot see
// from outside a real server: how long a room is kept, how often the alarm is
// written, and the limits on sockets and frames (plan Task 22a).

import { afterEach, describe, expect, it, vi } from 'vitest';

// room-do.ts imports `cloudflare:workers`, which only exists inside workerd.
vi.mock('cloudflare:workers', () => ({
  DurableObject: class {
    ctx: unknown;
    env: unknown;
    constructor(ctx: unknown, env: unknown) {
      this.ctx = ctx;
      this.env = env;
    }
  },
}));

import { botBury, botCalls, botPlay, botViewOf } from '../../src/engine/index';
import { DEAD_AFTER_MS, EMPTY_ROOM_TTL_MS, ROOM_TTL_MS } from '../../src/room/presets';
import { createRoom, expiresAt } from '../../src/room/room';
import type { Intent, RoomState, ServerMsg, View } from '../../src/room/index';
import { ALARM_SLACK_MS, FRAMES_BEFORE_HELLO, MAX_SOCKETS, SOCKET_BURST, SOCKET_REFILL_PER_S } from '../../src/worker/limits';
import { T0, act, lobbyOf, must, playUntil, seeded, tokenOf } from '../room/helpers';

const NAMES = ['Ann', 'Bo', 'Cy', 'Di'];
const BUILD = 'test'; // __BUILD_ID__ under vitest.config.ts
const HOUR = 60 * 60_000;

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

// ---------------------------------------------------------------------------
// The fake runtime.

const CLOCK = { now: 0 };

class FakeWs {
  readyState = 1; // WebSocket.OPEN
  sent: string[] = [];
  closedWith: { code: number | undefined; reason: string | undefined } | null = null;
  pinged: number | null = null; // the runtime's auto-response timestamp
  private attachment: unknown = null;
  send(text: string): void {
    if (this.readyState !== 1) throw new Error('WebSocket is closed');
    this.sent.push(text);
  }
  serializeAttachment(a: unknown): void {
    this.attachment = structuredClone(a);
  }
  deserializeAttachment(): unknown {
    return structuredClone(this.attachment);
  }
  close(code?: number, reason?: string): void {
    if (this.closedWith !== null) throw new Error('close() was already called');
    this.closedWith = { code, reason };
    this.readyState = 3;
  }
  messages(): ServerMsg[] {
    return this.sent.map((text) => JSON.parse(text) as ServerMsg);
  }
  errors(): string[] {
    return this.messages().flatMap((m) => (m.t === 'error' ? [m.error] : []));
  }
  views(): View[] {
    return this.messages().flatMap((m) => (m.t === 'view' ? [m.view] : []));
  }
}

interface RoomDOLike {
  create(code: string): Promise<boolean>;
  exists(): Promise<boolean>;
  fetch(request: Request): Promise<Response & { webSocket?: unknown }>;
  webSocketMessage(ws: FakeWs, message: string): Promise<void>;
  webSocketClose(ws: FakeWs, code: number, reason: string, wasClean: boolean): Promise<void>;
  alarm(): Promise<void>;
}

// The Workers runtime global the Durable Object hands to setWebSocketAutoResponse.
(globalThis as Record<string, unknown>).WebSocketRequestResponsePair ??= class {
  request: string;
  response: string;
  constructor(request: string, response: string) {
    this.request = request;
    this.response = response;
  }
};

// A non-literal specifier keeps the Worker sources (which need the workerd types)
// out of the tests' TypeScript project; Vitest still transforms and loads them.
const roomDoPath = '../../src/worker/room-do.ts';
type RoomDoModule = { RoomDO: new (ctx: unknown, env: unknown) => RoomDOLike };
const loadRoomDo = async (): Promise<RoomDoModule> => (await import(/* @vite-ignore */ roomDoPath)) as RoomDoModule;

interface Harness {
  dob: RoomDOLike;
  sockets: FakeWs[];
  writes: { alarm: number; put: number };
  alarmAt(): number | null;
  room(): RoomState | undefined;
  stored(): boolean;
  connect(token?: string): FakeWs;
  send(ws: FakeWs, intent: Intent): Promise<void>;
  sendRaw(ws: FakeWs, text: string): Promise<void>;
  runAlarm(): Promise<void>;
  fire(): Promise<void>;
  upgrade(): Promise<Response & { webSocket?: unknown }>;
}

async function harness(now: number, options: { initial?: RoomState; alarm?: number | null } = {}): Promise<Harness> {
  const mod = await loadRoomDo();
  CLOCK.now = now;
  vi.spyOn(Date, 'now').mockImplementation(() => CLOCK.now);
  const kv = new Map<string, unknown>();
  if (options.initial) kv.set('room', structuredClone(options.initial));
  let alarm: number | null = options.alarm ?? null;
  const writes = { alarm: 0, put: 0 };
  const sockets: FakeWs[] = [];
  const ctx = {
    storage: {
      kv: {
        get: (key: string) => (kv.has(key) ? structuredClone(kv.get(key)) : undefined),
        put: (key: string, value: unknown) => {
          writes.put++;
          kv.set(key, structuredClone(value));
        },
      },
      getAlarm: async () => alarm,
      setAlarm: async (t: number) => {
        writes.alarm++;
        alarm = t;
      },
      deleteAll: async () => {
        kv.clear();
        alarm = null;
      },
    },
    getWebSockets: () => sockets.slice(),
    acceptWebSocket: (ws: FakeWs) => void sockets.push(ws),
    setWebSocketAutoResponse: () => undefined,
    getWebSocketAutoResponseTimestamp: (ws: FakeWs) => (ws.pinged === null ? null : new Date(ws.pinged)),
  };
  const dob = new mod.RoomDO(ctx, {});
  const h: Harness = {
    dob,
    sockets,
    writes,
    alarmAt: () => alarm,
    room: () => kv.get('room') as RoomState | undefined,
    stored: () => kv.has('room'),
    // A socket the room accepted earlier; with a token, one that said hello
    // before (its attachment survives hibernation).
    connect: (token) => {
      const ws = new FakeWs();
      ws.serializeAttachment({ token: token ?? null, playerId: null, since: CLOCK.now });
      sockets.push(ws);
      return ws;
    },
    send: (ws, intent) => dob.webSocketMessage(ws, JSON.stringify(intent)),
    sendRaw: (ws, text) => dob.webSocketMessage(ws, text),
    // The alarm handler as the runtime runs it, now: getAlarm() is null inside.
    runAlarm: async () => {
      alarm = null;
      await dob.alarm();
    },
    // The alarm at its time.
    fire: async () => {
      if (alarm === null) throw new Error('no alarm is set');
      CLOCK.now = Math.max(CLOCK.now, alarm);
      await h.runAlarm();
    },
    upgrade: () => dob.fetch(new Request('https://cards.example/api/rooms/TEST/ws', { headers: { Upgrade: 'websocket' } })),
  };
  return h;
}

// What the Workers runtime has and Node does not: a socket pair, and a
// Response that can carry status 101 and the client end of the socket.
function workersFetchGlobals(): void {
  vi.stubGlobal(
    'WebSocketPair',
    class {
      0 = new FakeWs();
      1 = new FakeWs();
    },
  );
  class WorkersResponse extends Response {
    readonly webSocket: unknown;
    readonly #status: number;
    constructor(body?: BodyInit | null, init: ResponseInit & { webSocket?: unknown } = {}) {
      const { webSocket = null, ...rest } = init;
      super(body, rest.status === 101 ? { ...rest, status: 200 } : rest);
      this.#status = rest.status ?? 200;
      this.webSocket = webSocket;
    }
    override get status(): number {
      return this.#status;
    }
  }
  vi.stubGlobal('Response', WorkersResponse);
}

// A room in the Durable Object with these players seated in order (socket i = seat i).
async function doLobby(h: Harness, names = NAMES): Promise<FakeWs[]> {
  expect(await h.dob.create('TEST')).toBe(true);
  const sockets: FakeWs[] = [];
  for (const name of names) {
    const ws = h.connect();
    await h.send(ws, { t: 'hello', token: tokenOf(name), build: BUILD });
    await h.send(ws, { t: 'join', name });
    sockets.push(ws);
  }
  for (const ws of sockets) expect(ws.errors()).toEqual([]);
  return sockets;
}

// A started four-player room (pure, from the room tests' helpers) played on to
// the playing phase.
function playingState(): RoomState {
  const { state, conns } = lobbyOf(NAMES);
  const started = must(act(state, conns[0], { t: 'start' })).state;
  const driven = playUntil(started, conns, seeded(5), (s) => s.round!.phase === 'playing');
  expect(driven.state.round!.phase).toBe('playing');
  return driven.state;
}

// ===========================================================================

describe('how long a room is kept', () => {
  it('a room nobody joined is deleted an hour after it was made, and then answers 404', async () => {
    workersFetchGlobals();
    const h = await harness(T0);
    expect(await h.dob.create('TEST')).toBe(true);
    expect(h.alarmAt()).toBe(T0 + EMPTY_ROOM_TTL_MS);
    const visitor = h.connect();
    await h.send(visitor, { t: 'hello', token: 'visitor', build: BUILD });
    expect(visitor.views()).toHaveLength(1);
    // A hello changes nothing, so the hour still counts from the start.
    expect(h.alarmAt()).toBe(T0 + EMPTY_ROOM_TTL_MS);

    await h.fire();
    expect(CLOCK.now).toBe(T0 + EMPTY_ROOM_TTL_MS);
    expect(h.stored()).toBe(false);
    expect(h.alarmAt()).toBeNull();
    expect(await h.dob.exists()).toBe(false);
    expect(visitor.closedWith).toEqual({ code: 4001, reason: 'room expired' });
    const res = await h.upgrade();
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ exists: false });
  });

  it('an alarm that comes early does not delete the empty room; it is set again for the hour', async () => {
    const h = await harness(T0);
    expect(await h.dob.create('TEST')).toBe(true);
    CLOCK.now = T0 + EMPTY_ROOM_TTL_MS - 1;
    await h.runAlarm();
    expect(h.stored()).toBe(true);
    expect(h.alarmAt()).toBe(T0 + EMPTY_ROOM_TTL_MS);
  });

  it('a room someone joined is kept for thirty days from its last change', async () => {
    const h = await harness(T0);
    expect(await h.dob.create('TEST')).toBe(true);
    CLOCK.now = T0 + 10 * 60_000;
    const ws = h.connect();
    await h.send(ws, { t: 'hello', token: tokenOf('Ann'), build: BUILD });
    await h.send(ws, { t: 'join', name: 'Ann' });
    const joinedAt = CLOCK.now;
    expect(h.room()!.lastActiveAt).toBe(joinedAt);
    expect(h.alarmAt()).toBe(joinedAt + ROOM_TTL_MS);
    // An hour after it was made it is still there.
    CLOCK.now = T0 + EMPTY_ROOM_TTL_MS + 1;
    expect(await h.dob.exists()).toBe(true);
    await h.fire();
    expect(CLOCK.now).toBe(joinedAt + ROOM_TTL_MS);
    expect(h.stored()).toBe(false);
  });

  it('a room whose last player left is deleted an hour after they left', async () => {
    const h = await harness(T0);
    const [ann] = await doLobby(h, ['Ann']);
    CLOCK.now = T0 + 5 * 60_000;
    await h.send(ann, { t: 'leave' });
    expect(ann.errors()).toEqual([]);
    expect(h.room()!.players).toEqual([]);
    expect(h.alarmAt()).toBe(CLOCK.now + EMPTY_ROOM_TTL_MS);
    await h.fire();
    expect(h.stored()).toBe(false);
  });

  it('an alarm that fires before a busy room\'s expiry (it is left up to a day early) sets it again at the expiry', async () => {
    const h = await harness(T0);
    const [ann] = await doLobby(h, ['Ann']);
    const first = h.alarmAt()!;
    expect(first).toBe(h.room()!.lastActiveAt + ROOM_TTL_MS);
    // Twelve hours later the host changes the speed: the alarm is left where it is.
    CLOCK.now = T0 + 12 * HOUR;
    const before = h.writes.alarm;
    await h.send(ann, { t: 'settings', speed: 'slow' });
    expect(h.room()!.lastActiveAt).toBe(CLOCK.now);
    expect(h.writes.alarm).toBe(before);
    expect(h.alarmAt()).toBe(first);
    // It fires at the old time, finds the room still in use, and moves on.
    await h.fire();
    expect(CLOCK.now).toBe(first);
    expect(h.stored()).toBe(true);
    expect(h.alarmAt()).toBe(T0 + 12 * HOUR + ROOM_TTL_MS);
    // Past a day of change the alarm is moved at once (Ann's old socket went
    // quiet long ago and was closed; she is back on a new one).
    CLOCK.now = T0 + 12 * HOUR + ALARM_SLACK_MS + 1;
    const back = h.connect(tokenOf('Ann'));
    await h.send(back, { t: 'settings', speed: 'fast' });
    expect(back.errors()).toEqual([]);
    expect(h.alarmAt()).toBe(CLOCK.now + ROOM_TTL_MS);
  });

  it('a room this code cannot load is kept for thirty days though nobody sits in it, as before', async () => {
    const old = { ...createRoom('TEST', T0), schema: 2 };
    const h = await harness(T0 + 1000, { initial: old as unknown as RoomState, alarm: T0 + 5000 });
    await h.fire();
    expect(h.stored()).toBe(true);
    expect(h.alarmAt()).toBe(T0 + ROOM_TTL_MS);
    expect(await h.dob.exists()).toBe(false);
    await h.fire();
    expect(h.stored()).toBe(false);
  });
});

describe('how often the alarm is written', () => {
  it('two moves a second apart in the playing phase set the alarm once', async () => {
    const initial = playingState();
    const stale = initial.lastActiveAt - 5000; // a window deadline left over from earlier
    const h = await harness(initial.lastActiveAt + 1000, { initial, alarm: stale });
    const sockets = NAMES.map((name) => h.connect(tokenOf(name)));

    for (let move = 0; move < 2; move++) {
      const round = h.room()!.round!;
      const seat = round.turn!;
      await h.send(sockets[seat], { t: 'play', cards: botPlay(botViewOf(round, seat), seeded(move + 1)) });
      expect(sockets[seat].errors()).toEqual([]);
      expect(h.room()!.lastActiveAt).toBe(CLOCK.now);
      expect(h.alarmAt()).toBe(expiresAt(h.room()!) - 1000 * move);
      CLOCK.now += 1000;
    }
    expect(h.writes.alarm).toBe(1);
    expect(h.writes.put).toBe(2);
  });

  it('from the window closing to the end of the round the alarm is written once, however many moves; one storage row per move', async () => {
    const h = await harness(T0);
    const sockets = await doLobby(h);
    await h.send(sockets[0], { t: 'settings', speed: 'fast' });
    await h.send(sockets[0], { t: 'start' });
    // The alarm deals every card.
    while (h.room()!.round!.phase === 'dealing') {
      expect(h.alarmAt()).toBe(h.room()!.dealTickAt);
      await h.fire();
    }
    expect(h.room()!.round!.phase).toBe('declaring');
    expect(h.alarmAt()).toBe(h.room()!.declareEndsAt);

    // Everyone passes; the last pass closes the window.
    const writesBefore = h.writes.alarm;
    for (const ws of sockets) {
      CLOCK.now += 100;
      await h.send(ws, { t: 'pass' });
    }
    expect(h.room()!.round!.phase).toBe('burying');
    expect(h.writes.alarm).toBe(writesBefore + 1);
    expect(h.alarmAt()).toBe(expiresAt(h.room()!));

    const rng = seeded(9);
    let moves = 0;
    const putsBefore = h.writes.put;
    while (h.room()!.phase === 'round') {
      CLOCK.now += 1000;
      const round = h.room()!.round!;
      const seat = round.phase === 'playing' ? round.turn! : round.dealer!;
      const view = botViewOf(round, seat);
      const intent: Intent =
        round.phase === 'burying'
          ? { t: 'bury', cards: botBury(view, rng) }
          : round.phase === 'calling'
            ? { t: 'call', calls: botCalls(view, rng) }
            : { t: 'play', cards: botPlay(view, rng) };
      await h.send(sockets[seat], intent);
      expect(sockets[seat].errors()).toEqual([]);
      moves++;
    }
    expect(h.room()!.phase === 'roundEnd' || h.room()!.phase === 'gameOver').toBe(true);
    expect(moves).toBeGreaterThan(10);
    expect(h.writes.alarm).toBe(writesBefore + 1);
    expect(h.writes.put - putsBefore).toBe(moves);
    // The alarm still fires in time to keep the room: within a day of its expiry.
    expect(expiresAt(h.room()!) - h.alarmAt()!).toBeLessThanOrEqual(ALARM_SLACK_MS);
    expect(h.alarmAt()!).toBeLessThanOrEqual(expiresAt(h.room()!));
  });
});

describe('frames per socket', () => {
  it(`${SOCKET_BURST} frames at one instant are handled; the next closes the socket with 1008 and is not handled`, async () => {
    const h = await harness(T0);
    const [ann, bo] = await doLobby(h, ['Ann', 'Bo']);
    const flood = h.connect();
    await h.send(flood, { t: 'hello', token: tokenOf('Ann'), build: BUILD }); // frame 1
    const seq = h.room()!.seq;
    for (let i = 1; i < SOCKET_BURST; i++) await h.send(flood, { t: 'settings', speed: i % 2 === 1 ? 'fast' : 'normal' });
    expect(flood.closedWith).toBeNull();
    expect(h.room()!.seq).toBe(seq + SOCKET_BURST - 1);
    const sentBefore = flood.sent.length;
    await h.send(flood, { t: 'settings', speed: 'slow' });
    expect(flood.closedWith).toEqual({ code: 1008, reason: 'too many messages' });
    expect(flood.sent).toHaveLength(sentBefore);
    expect(h.room()!.seq).toBe(seq + SOCKET_BURST - 1);
    expect(h.room()!.settings.speed).not.toBe('slow');

    // Later frames on it are not handled either, even once the budget has refilled.
    CLOCK.now += 20_000;
    await h.send(flood, { t: 'settings', speed: 'slow' });
    expect(h.room()!.settings.speed).not.toBe('slow');

    // The room carries on for everyone else: Ann's own socket included.
    await h.send(ann, { t: 'settings', speed: 'slow' });
    expect(ann.errors()).toEqual([]);
    expect(h.room()!.settings.speed).toBe('slow');
    expect(bo.views().at(-1)!.settings.speed).toBe('slow');
  });

  it(`one second later it may send ${SOCKET_REFILL_PER_S} more`, async () => {
    const h = await harness(T0);
    await doLobby(h, ['Ann']);
    const ws = h.connect();
    for (let i = 0; i < SOCKET_BURST; i++) await h.send(ws, { t: 'hello', token: tokenOf('Ann'), build: BUILD });
    CLOCK.now += 1000;
    for (let i = 0; i < SOCKET_REFILL_PER_S; i++) await h.send(ws, { t: 'hello', token: tokenOf('Ann'), build: BUILD });
    expect(ws.closedWith).toBeNull();
    expect(ws.views()).toHaveLength(SOCKET_BURST + SOCKET_REFILL_PER_S);
    await h.send(ws, { t: 'hello', token: tokenOf('Ann'), build: BUILD });
    expect(ws.closedWith?.code).toBe(1008);
  });

  it('a player acting at a brisk human pace for a whole evening is never cut off', async () => {
    const h = await harness(T0);
    const [ann] = await doLobby(h, ['Ann']);
    for (let i = 0; i < 2000; i++) {
      CLOCK.now += 1000 / SOCKET_REFILL_PER_S;
      await h.send(ann, { t: 'settings', speed: i % 2 === 0 ? 'fast' : 'normal' });
    }
    expect(ann.closedWith).toBeNull();
    expect(ann.errors()).toEqual([]);
  });

  it('each socket has its own budget', async () => {
    const h = await harness(T0);
    await doLobby(h, ['Ann', 'Bo']);
    const [a, b] = [h.connect(), h.connect()];
    for (let i = 0; i <= SOCKET_BURST; i++) await h.send(a, { t: 'hello', token: tokenOf('Ann'), build: BUILD });
    expect(a.closedWith?.code).toBe(1008);
    expect(a.views()).toHaveLength(SOCKET_BURST);
    for (let i = 0; i < SOCKET_BURST; i++) await h.send(b, { t: 'hello', token: tokenOf('Ann'), build: BUILD });
    expect(b.closedWith).toBeNull();
    expect(b.views()).toHaveLength(SOCKET_BURST);
  });

  it(`${FRAMES_BEFORE_HELLO} frames before an accepted hello are answered; the next closes the socket with 1008`, async () => {
    const h = await harness(T0);
    await doLobby(h, ['Ann']);
    const ws = h.connect();
    for (let i = 0; i < FRAMES_BEFORE_HELLO; i++) await h.sendRaw(ws, i % 2 === 0 ? 'garbage' : JSON.stringify({ t: 'join', name: 'Eve' }));
    expect(ws.errors()).toEqual(Array.from({ length: FRAMES_BEFORE_HELLO }, () => 'bad-message'));
    expect(ws.closedWith).toBeNull();
    await h.send(ws, { t: 'hello', token: 'too-late', build: BUILD });
    expect(ws.closedWith).toEqual({ code: 1008, reason: 'too many messages' });
    expect(ws.sent).toHaveLength(FRAMES_BEFORE_HELLO);
  });

  it('a hello the room refused (an old build, an empty token) is not an accepted hello', async () => {
    const h = await harness(T0);
    await doLobby(h, ['Ann']);
    const ws = h.connect();
    await h.send(ws, { t: 'hello', token: 'old-tab', build: 'old' });
    await h.send(ws, { t: 'hello', token: '', build: BUILD });
    await h.send(ws, { t: 'hello', token: 'old-tab', build: 'old' });
    await h.send(ws, { t: 'hello', token: '', build: BUILD });
    await h.send(ws, { t: 'hello', token: 'old-tab', build: 'old' });
    expect(ws.messages()).toEqual([{ t: 'reload' }, { t: 'error', error: 'bad-message' }, { t: 'reload' }, { t: 'error', error: 'bad-message' }, { t: 'reload' }]);
    await h.send(ws, { t: 'hello', token: 'old-tab', build: 'old' });
    expect(ws.closedWith?.code).toBe(1008);
  });

  it('after an accepted hello only the socket budget counts', async () => {
    const h = await harness(T0);
    await doLobby(h, ['Ann']);
    const ws = h.connect();
    for (let i = 0; i < FRAMES_BEFORE_HELLO - 1; i++) await h.sendRaw(ws, 'garbage');
    await h.send(ws, { t: 'hello', token: 'visitor', build: BUILD });
    expect(ws.views()).toHaveLength(1);
    for (let i = 0; i < SOCKET_BURST - FRAMES_BEFORE_HELLO; i++) await h.sendRaw(ws, 'garbage');
    expect(ws.closedWith).toBeNull();
    expect(ws.errors()).toHaveLength(SOCKET_BURST - 1);
  });

  it('a socket that said hello before the room hibernated is not held to the limit before hello', async () => {
    const h = await harness(T0);
    await doLobby(h, ['Ann']);
    const ws = h.connect(tokenOf('Ann'));
    for (let i = 0; i < FRAMES_BEFORE_HELLO * 3; i++) await h.send(ws, { t: 'settings', speed: i % 2 === 0 ? 'fast' : 'normal' });
    expect(ws.closedWith).toBeNull();
    expect(ws.errors()).toEqual([]);
  });

  it('a seated socket closed for flooding counts as gone once its close comes back', async () => {
    const h = await harness(T0);
    const [ann, bo] = await doLobby(h, ['Ann', 'Bo']);
    for (let i = 0; i <= SOCKET_BURST; i++) await h.sendRaw(bo, 'garbage');
    expect(bo.closedWith?.code).toBe(1008);
    // The runtime reports the closing handshake.
    await h.dob.webSocketClose(bo, 1008, 'too many messages', true);
    expect(ann.views().at(-1)!.players.map((p) => p.online)).toEqual([true, false]);
  });
});

describe('sockets per room', () => {
  it(`with ${MAX_SOCKETS} sockets open the next upgrade is refused with 429, and no socket is accepted`, async () => {
    workersFetchGlobals();
    const h = await harness(T0);
    expect(await h.dob.create('TEST')).toBe(true);
    for (let i = 0; i < MAX_SOCKETS - 1; i++) h.connect();
    const accepted = await h.upgrade();
    expect(accepted.status).toBe(101);
    expect(accepted.webSocket).toBeInstanceOf(FakeWs);
    expect(h.sockets).toHaveLength(MAX_SOCKETS);

    const refused = await h.upgrade();
    expect(refused.status).toBe(429);
    expect(await refused.json()).toEqual({ error: 'too-many-sockets' });
    expect(h.sockets).toHaveLength(MAX_SOCKETS);
    // A plain GET is told the same, which is what shows locally (vite dev drops a refused upgrade).
    const plain = await h.dob.fetch(new Request('https://cards.example/api/rooms/TEST/ws'));
    expect(plain.status).toBe(429);
  });

  it('closed sockets do not count', async () => {
    workersFetchGlobals();
    const h = await harness(T0);
    expect(await h.dob.create('TEST')).toBe(true);
    for (let i = 0; i < MAX_SOCKETS; i++) h.connect();
    expect((await h.upgrade()).status).toBe(429);
    h.sockets[10].close(1000, 'bye');
    expect((await h.upgrade()).status).toBe(101);
    expect((await h.upgrade()).status).toBe(429);
  });

  it('dead sockets are closed first, then the upgrade is accepted; the table is told who went offline', async () => {
    workersFetchGlobals();
    const h = await harness(T0);
    const players = await doLobby(h, ['Ann', 'Bo']);
    for (const ws of players) ws.pinged = T0;
    const quiet: FakeWs[] = [];
    for (let i = 0; i < MAX_SOCKETS - 2; i++) quiet.push(h.connect());
    expect((await h.upgrade()).status).toBe(429);

    // Bo's phone and three quiet sockets go silent; Ann keeps pinging.
    CLOCK.now = T0 + DEAD_AFTER_MS + 1;
    players[0].pinged = CLOCK.now - 1000;
    for (const ws of quiet.slice(3)) ws.pinged = CLOCK.now - 1000;
    const res = await h.upgrade();
    expect(res.status).toBe(101);
    expect(players[1].closedWith).toEqual({ code: 4000, reason: 'no heartbeat' });
    for (const ws of quiet.slice(0, 3)) expect(ws.closedWith).toEqual({ code: 4000, reason: 'no heartbeat' });
    for (const ws of quiet.slice(3)) expect(ws.closedWith).toBeNull();
    expect(players[0].closedWith).toBeNull();
    expect(players[0].views().at(-1)!.players.map((p) => p.online)).toEqual([true, false]);
    expect(h.sockets.filter((ws) => ws.readyState === 1)).toHaveLength(MAX_SOCKETS - 3);
  });
});

describe('review probes', () => {
  it('the declaration window closed by the alarm itself leaves the alarm at the room\'s expiry (getAlarm is null inside the handler)', async () => {
    const h = await harness(T0);
    const sockets = await doLobby(h);
    await h.send(sockets[0], { t: 'settings', speed: 'fast' });
    await h.send(sockets[0], { t: 'start' });
    while (h.room()!.round!.phase === 'dealing') await h.fire();
    expect(h.room()!.round!.phase).toBe('declaring');
    const deadline = h.room()!.declareEndsAt!;
    expect(h.alarmAt()).toBe(deadline);
    await h.fire();
    expect(CLOCK.now).toBe(deadline);
    expect(h.room()!.round!.phase).not.toBe('declaring');
    expect(h.alarmAt()).toBe(expiresAt(h.room()!));
    expect(h.alarmAt()).toBe(deadline + ROOM_TTL_MS);
  });

  it('a stale wake alarm still pending when a move closes the window is replaced by the expiry', async () => {
    const h = await harness(T0);
    const sockets = await doLobby(h);
    await h.send(sockets[0], { t: 'settings', speed: 'fast' });
    await h.send(sockets[0], { t: 'start' });
    while (h.room()!.round!.phase === 'dealing') await h.fire();
    const deadline = h.room()!.declareEndsAt!;
    // The alarm is late: a frame after the deadline closes the window first.
    CLOCK.now = deadline + 10;
    await h.send(sockets[1], { t: 'pass' });
    expect(h.room()!.round!.phase).not.toBe('declaring');
    expect(h.alarmAt()).toBe(expiresAt(h.room()!));
  });

  it('a socket still closing does not count against MAX_SOCKETS', async () => {
    workersFetchGlobals();
    const h = await harness(T0);
    expect(await h.dob.create('TEST')).toBe(true);
    for (let i = 0; i < MAX_SOCKETS; i++) h.connect();
    expect((await h.upgrade()).status).toBe(429);
    h.sockets[5].readyState = 2; // CLOSING
    expect((await h.upgrade()).status).toBe(101);
  });

  it('a full room that does not exist any more answers 404, not 429', async () => {
    workersFetchGlobals();
    const h = await harness(T0);
    for (let i = 0; i < MAX_SOCKETS; i++) h.connect();
    expect((await h.upgrade()).status).toBe(404);
  });

  it('a refused upgrade leaves the room, its alarm and its storage as they were', async () => {
    workersFetchGlobals();
    const h = await harness(T0);
    expect(await h.dob.create('TEST')).toBe(true);
    for (let i = 0; i < MAX_SOCKETS; i++) h.connect();
    const before = { room: h.room(), alarm: h.alarmAt(), writes: { ...h.writes } };
    CLOCK.now += 1000;
    expect((await h.upgrade()).status).toBe(429);
    expect(h.room()).toEqual(before.room);
    expect(h.alarmAt()).toBe(before.alarm);
    expect(h.writes).toEqual(before.writes);
  });

  it('frames from a visitor who never sits do not keep an empty room past its hour', async () => {
    const h = await harness(T0);
    expect(await h.dob.create('TEST')).toBe(true);
    const visitor = h.connect();
    await h.send(visitor, { t: 'hello', token: 'visitor-token', build: BUILD });
    for (let i = 0; i < 20; i++) {
      CLOCK.now += 60_000;
      await h.send(visitor, { t: 'settings', speed: 'slow' });
    }
    expect(visitor.errors()).toEqual(Array.from({ length: 20 }, () => 'not-seated'));
    expect(h.alarmAt()).toBe(T0 + EMPTY_ROOM_TTL_MS);
    await h.fire();
    expect(h.stored()).toBe(false);
  });

  it('a socket flooding before its hello does not get a view from a hello it sends as the sixth frame', async () => {
    const h = await harness(T0);
    await doLobby(h, ['Ann']);
    const ws = h.connect();
    for (let i = 0; i < FRAMES_BEFORE_HELLO; i++) await h.sendRaw(ws, 'x');
    await h.send(ws, { t: 'hello', token: tokenOf('Ann'), build: BUILD });
    expect(ws.views()).toEqual([]);
    expect(ws.closedWith?.code).toBe(1008);
  });

  it('after a hibernation wake (a new object, the same storage and sockets) a hello\'d socket gets a fresh budget and is not held to the before-hello limit', async () => {
    const h = await harness(T0);
    const [ann] = await doLobby(h, ['Ann']);
    for (let i = 0; i < SOCKET_BURST - 5; i++) await h.send(ann, { t: 'settings', speed: i % 2 === 0 ? 'fast' : 'normal' });
    expect(ann.closedWith).toBeNull();
    // Wake as a new object over the same storage and sockets.
    const mod = await loadRoomDo();
    const ctx = (h.dob as unknown as { ctx: unknown }).ctx;
    const woke = new mod.RoomDO(ctx, {});
    for (let i = 0; i < SOCKET_BURST; i++) await woke.webSocketMessage(ann, JSON.stringify({ t: 'settings', speed: i % 2 === 0 ? 'fast' : 'normal' }));
    expect(ann.closedWith).toBeNull();
    expect(ann.errors()).toEqual([]);
  });
});
