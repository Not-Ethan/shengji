// Gap-0 audit probes for docs/rules.md
//   5.2 "The decks are shuffled together."
//   6.3 "It closes when every player has passed, or when a timer runs out,
//        whichever is first."
//   9.4 "of all the ways of making those choices, only the ways that end up
//        owing the most cards inside tractors count, and among those only the
//        ways owing the most cards inside sets of two or more (default)."
//
// The 5.2 and 6.3 probes drive the engine, the pure room, and the real Durable
// Object message handler and alarm (src/worker/room-do.ts) inside a fake
// runtime, so the server's "clock first" ordering and its random source are
// both under test. Only the real modules are tested here.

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

import {
  buildDeck,
  bury,
  call,
  canonicalSplit,
  checkFollow,
  closeDeclarations,
  countByKind,
  declare,
  declareOptions,
  followRequirement,
  formatCards,
  kindOf,
  parseKind,
  pass,
  play,
  rankOfKind,
  resolveDecks,
  resolveLead,
  shuffle,
  startRound,
  suitOfKind,
  tableMath,
} from '../../src/engine/index';
import type { CardId, Ctx, RoundState, Trump, Unit } from '../../src/engine/index';
import { applyIntent, nextWake, tick } from '../../src/room/room';
import { ROOM_TTL_MS, SPEEDS } from '../../src/room/presets';
import type { Intent, RoomState, ServerMsg, Speed } from '../../src/room/index';
import { c, dealAll, k, stackedDeck } from '../helpers';
import { T0, act, connAt, env, lobbyOf, must, playRound, seeded } from '../room/helpers';

const NAMES = ['Ann', 'Bo', 'Cy', 'Di', 'Ed', 'Flo', 'Gus', 'Hal', 'Ivy', 'Jo', 'Kai', 'Lu', 'Mo', 'Ned', 'Oz', 'Pia'];
const tokens = (text: string): string[] => text.trim().split(/\s+/).filter((t) => t !== '');

afterEach(() => {
  vi.restoreAllMocks();
});

// ---------------------------------------------------------------------------
// A fake Durable Object runtime: storage (kv + alarm), sockets and the clock.

const CLOCK = { now: 0 };

class FakeWs {
  readyState = 1; // WebSocket.OPEN
  sent: ServerMsg[] = [];
  private attachment: unknown = null;
  send(text: string): void {
    this.sent.push(JSON.parse(text) as ServerMsg);
  }
  serializeAttachment(a: unknown): void {
    this.attachment = structuredClone(a);
  }
  deserializeAttachment(): unknown {
    return structuredClone(this.attachment);
  }
  close(): void {
    this.readyState = 3;
  }
  errors(): string[] {
    return this.sent.filter((m) => m.t === 'error').map((m) => (m as { t: 'error'; error: string }).error);
  }
}

interface RoomDOLike {
  create(code: string): Promise<boolean>;
  webSocketMessage(ws: FakeWs, message: string): Promise<void>;
  alarm(): Promise<void>;
}

interface Harness {
  dob: RoomDOLike;
  alarmAt: () => number | null;
  room: () => RoomState;
  send: (ws: FakeWs, intent: Intent) => Promise<void>;
  connect: () => FakeWs;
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
type RoomDoModule = { RoomDO: new (ctx: unknown, env: unknown) => RoomDOLike; secureRandom: () => number };
const loadRoomDo = async (): Promise<RoomDoModule> => (await import(/* @vite-ignore */ roomDoPath)) as RoomDoModule;

async function harness(now: number, initial?: RoomState): Promise<Harness> {
  const mod = await loadRoomDo();
  CLOCK.now = now;
  vi.spyOn(Date, 'now').mockImplementation(() => CLOCK.now);
  const kv = new Map<string, unknown>();
  if (initial) kv.set('room', structuredClone(initial));
  let alarm: number | null = null;
  const sockets: FakeWs[] = [];
  const ctx = {
    storage: {
      kv: {
        get: (key: string) => (kv.has(key) ? structuredClone(kv.get(key)) : undefined),
        put: (key: string, value: unknown) => void kv.set(key, structuredClone(value)),
      },
      getAlarm: async () => alarm,
      setAlarm: async (t: number) => void (alarm = t),
      deleteAll: async () => {
        kv.clear();
        alarm = null;
      },
    },
    getWebSockets: () => sockets.slice(),
    acceptWebSocket: (ws: FakeWs) => void sockets.push(ws),
    setWebSocketAutoResponse: () => undefined,
    getWebSocketAutoResponseTimestamp: () => null,
  };
  const dob = new mod.RoomDO(ctx, {});
  return {
    dob,
    alarmAt: () => alarm,
    room: () => kv.get('room') as RoomState,
    send: (ws, intent) => dob.webSocketMessage(ws, JSON.stringify(intent)),
    connect: () => {
      const ws = new FakeWs();
      ws.serializeAttachment({ token: null, playerId: null, since: CLOCK.now });
      sockets.push(ws);
      return ws;
    },
  };
}

// A room in the Durable Object with n players seated in order (socket i = seat i).
async function doLobby(h: Harness, n: number, speed: Speed = 'normal'): Promise<FakeWs[]> {
  expect(await h.dob.create('TEST')).toBe(true);
  const sockets: FakeWs[] = [];
  for (let i = 0; i < n; i++) {
    const ws = h.connect();
    await h.send(ws, { t: 'hello', token: `tok-${i}`, build: 'test' });
    await h.send(ws, { t: 'join', name: NAMES[i] });
    sockets.push(ws);
  }
  if (speed !== 'normal') await h.send(sockets[0], { t: 'settings', speed });
  for (const ws of sockets) expect(ws.errors()).toEqual([]);
  return sockets;
}

// The platform generator, made reproducible: getRandomValues fills from a seed.
function seededCrypto(seed: number): { calls: () => number } {
  const gen = seeded(seed);
  let calls = 0;
  vi.spyOn(crypto, 'getRandomValues').mockImplementation(((arr: Uint32Array) => {
    calls++;
    for (let i = 0; i < arr.length; i++) arr[i] = Math.floor(gen() * 0x1_0000_0000);
    return arr;
  }) as never);
  return { calls: () => calls };
}

// What secureRandom() returns when getRandomValues is seededCrypto(seed).
function secureReplica(seed: number): () => number {
  const gen = seeded(seed);
  return () => Math.floor(gen() * 0x1_0000_0000) / 0x1_0000_0000;
}

// The hands a deck deals: tick t gives deck[t*n + seat] to seat (5.2).
function handsOf(deck: readonly CardId[], n: number, hand: number): CardId[][] {
  return Array.from({ length: n }, (_, seat) => Array.from({ length: hand }, (_, t) => deck[t * n + seat]));
}

// ---------------------------------------------------------------------------
// Room helpers

function lobby(n: number, decks: 'auto' | number = 'auto', speed: Speed = 'normal') {
  let { state, conns } = lobbyOf(NAMES.slice(0, n));
  if (decks !== 'auto') state = must(act(state, conns[0], { t: 'settings', decks })).state;
  if (speed !== 'normal') state = must(act(state, conns[0], { t: 'settings', speed })).state;
  return { state, conns };
}

function rngEnv(now: number, rng: () => number) {
  return { now, rng, newId: () => 'unused', online: new Set<string>() };
}

function counted(rng: () => number): { rng: () => number; calls: () => number } {
  let calls = 0;
  return {
    rng: () => {
      calls++;
      return rng();
    },
    calls: () => calls,
  };
}

const dealOf = (s: RoomState): CardId[] => [...s.round!.stock, ...s.round!.kitty];
const at = (now: number) => ({ now, rng: () => 0.5 });

function startedRoom(n: number, speed: Speed, seed: number) {
  const { state, conns } = lobby(n, 'auto', speed);
  const s = must(applyIntent(state, conns[0], { t: 'start' }, env(T0, [], seed))).state;
  const dealDone = T0 + SPEEDS[speed].tickMs * s.round!.math.hand;
  return { s, conns, dealDone };
}

const levelCardOf = (hand: readonly CardId[], level: number): CardId | undefined => hand.find((id) => rankOfKind(kindOf(id)) === level);

// ===========================================================================
// 5.2 The decks are shuffled together.
// ===========================================================================

describe('§5.2 "The decks are shuffled together."', () => {
  const configs: [number, 'auto' | number][] = [
    [4, 'auto'],
    [4, 1],
    [5, 'auto'],
    [5, 3],
    [6, 'auto'],
    [7, 'auto'],
    [8, 'auto'],
    [10, 'auto'],
    [13, 'auto'],
    [16, 'auto'],
  ];

  it('§5.2 start: the first deal is every card of all D decks, shuffled by the room rng (4-16 players, 1-8 decks)', () => {
    for (const [n, setting] of configs) {
      const { state, conns } = lobby(n, setting);
      const D = resolveDecks(setting, n);
      const math = tableMath(n, D);
      for (const seed of [1, 2, 99]) {
        const r = counted(seeded(seed));
        const s = must(applyIntent(state, conns[0], { t: 'start' }, rngEnv(T0, r.rng))).state;
        expect(s.decks).toBe(D);
        expect(s.round!.stock.length).toBe(n * math.hand);
        expect(s.round!.kitty.length).toBe(math.kitty);
        expect(dealOf(s).slice().sort((a, b) => a - b)).toEqual(buildDeck(D));
        expect(dealOf(s)).toEqual(shuffle(buildDeck(D), seeded(seed)));
        expect(r.calls()).toBe(54 * D - 1); // one draw per Fisher-Yates step over all 54*D cards together
      }
    }
  });

  it('§5.2 start: another random source deals other cards, the same source the same cards', () => {
    for (const [n, setting] of [[4, 'auto'], [7, 'auto'], [5, 3]] as [number, 'auto' | number][]) {
      const { state, conns } = lobby(n, setting);
      const deals = new Set<string>();
      for (let seed = 1; seed <= 30; seed++) {
        deals.add(JSON.stringify(dealOf(must(applyIntent(state, conns[0], { t: 'start' }, rngEnv(T0, seeded(seed)))).state)));
      }
      expect(deals.size).toBe(30);
      const again = dealOf(must(applyIntent(state, conns[0], { t: 'start' }, rngEnv(T0, seeded(7)))).state);
      expect(deals.has(JSON.stringify(again))).toBe(true);
      const fixed = dealOf(must(applyIntent(state, conns[0], { t: 'start' }, rngEnv(T0, () => 0.5))).state);
      expect(deals.has(JSON.stringify(fixed))).toBe(false);
    }
  });

  it('§5.2 nextRound: each later round is dealt by the rng the room is given then, not by a fixed one (4, 5, 7, 8 players)', () => {
    for (const n of [4, 5, 7, 8]) {
      const { state, conns } = lobby(n);
      const D = resolveDecks('auto', n);
      let found: { end: RoomState; first: CardId[]; now: number } | null = null;
      for (let seed = 1; seed < 20 && found === null; seed++) {
        const s = must(applyIntent(state, conns[0], { t: 'start' }, rngEnv(T0, seeded(seed)))).state;
        const d = playRound(s, conns, seeded(seed + 100));
        if (d.state.phase === 'roundEnd') found = { end: d.state, first: dealOf(s), now: d.now + 100 };
      }
      expect(found).not.toBeNull();
      const { end, first, now } = found!;
      const deals = new Set<string>([JSON.stringify(first)]);
      for (const seed of [11, 12, 13]) {
        const r = counted(seeded(seed));
        const next = must(applyIntent(end, conns[0], { t: 'nextRound' }, rngEnv(now, r.rng))).state;
        expect(next.phase).toBe('round');
        expect(next.roundNumber).toBe(2);
        expect(dealOf(next)).toEqual(shuffle(buildDeck(D), seeded(seed)));
        expect(r.calls()).toBe(54 * D - 1);
        deals.add(JSON.stringify(dealOf(next)));
      }
      expect(deals.size).toBe(4); // three different later deals, none equal to the first
      const fixed = dealOf(must(applyIntent(end, conns[0], { t: 'nextRound' }, rngEnv(now, () => 0.5))).state);
      expect(deals.has(JSON.stringify(fixed))).toBe(false);
    }
  });

  it('§5.2 a whole game with fresh randomness each round (as the server has): no two rounds are dealt the same cards', () => {
    const { state, conns } = lobby(4);
    let s = must(applyIntent(state, conns[0], { t: 'start' }, rngEnv(T0, seeded(501)))).state;
    const deals: string[] = [JSON.stringify(dealOf(s))];
    for (let round = 2; round <= 5; round++) {
      const d = playRound(s, conns, seeded(round * 31));
      if (d.state.phase !== 'roundEnd') break;
      s = must(applyIntent(d.state, conns[0], { t: 'nextRound' }, rngEnv(d.now + 100, seeded(500 + round)))).state;
      deals.push(JSON.stringify(dealOf(s)));
    }
    expect(deals.length).toBeGreaterThanOrEqual(3);
    expect(new Set(deals).size).toBe(deals.length);
  });

  // The test helpers' `seeded` is a Lehmer generator whose first output is tiny for small
  // seeds (seed * 48271 / 2^31), which always puts one of ids 0-4 last in the deck (in the
  // kitty). That is the test generator, not the app (crypto), so the statistics use a
  // well-mixed generator.
  function mulberry32(seed: number): () => number {
    let a = seed >>> 0;
    return () => {
      a = (a + 0x6d2b79f5) >>> 0;
      let t = a;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  it('§5.2 shuffled together: copies from every deck spread evenly over the whole deal and the kitty (3 and 4 decks)', () => {
    for (const n of [6, 8]) {
      const { state, conns } = lobby(n);
      const D = resolveDecks('auto', n);
      const math = tableMath(n, D);
      const seeds = 1200;
      // byDeckAndPart[d][p]: cards of deck d dealt in the p-th 54-card stretch of the deal order.
      const byDeckAndPart = Array.from({ length: D }, () => new Array<number>(D).fill(0));
      const inKitty = new Array<number>(54 * D).fill(0);
      let allCopiesInOneHand = 0;
      for (let seed = 1; seed <= seeds; seed++) {
        const s = must(applyIntent(state, conns[0], { t: 'start' }, rngEnv(T0, mulberry32(seed)))).state;
        const deal = dealOf(s);
        deal.forEach((id, i) => byDeckAndPart[Math.floor(id / 54)][Math.floor(i / 54)]++);
        for (const id of s.round!.kitty) inKitty[id]++;
        const hands = handsOf(s.round!.stock, n, math.hand);
        if (hands.some((h) => Object.values(countByKind(h)).some((ids) => ids.length === D))) allCopiesInOneHand++;
      }
      const expected = (seeds * 54) / D;
      for (const row of byDeckAndPart) for (const count of row) expect(Math.abs(count - expected) / expected).toBeLessThan(0.05);
      const kittyExpected = (seeds * math.kitty) / (54 * D);
      for (const count of inKitty) {
        expect(count).toBeGreaterThan(kittyExpected * 0.3);
        expect(count).toBeLessThan(kittyExpected * 2.2);
      }
      // Identical copies from different decks land in one hand as often as a single shuffle predicts:
      // lambda = expected (seat, kind) pairs per deal holding all D copies.
      let falling = 1;
      for (let i = 0; i < D; i++) falling *= (math.hand - i) / (54 * D - i);
      const lambda = n * 54 * falling;
      const expectedDeals = seeds * (1 - Math.exp(-lambda));
      expect(allCopiesInOneHand).toBeGreaterThan(expectedDeals * 0.6);
      expect(allCopiesInOneHand).toBeLessThan(expectedDeals * 1.4);
    }
  });

  it('§5.2 server: secureRandom gives numbers in [0, 1) from the platform generator', async () => {
    const { secureRandom } = await loadRoomDo();
    const seen = new Set<number>();
    for (let i = 0; i < 20000; i++) {
      const r = secureRandom();
      expect(r >= 0 && r < 1).toBe(true);
      seen.add(r);
    }
    expect(seen.size).toBeGreaterThan(19900);
    const fake = seededCrypto(3);
    const replica = secureReplica(3);
    for (let i = 0; i < 10; i++) expect(secureRandom()).toBe(replica());
    expect(fake.calls()).toBe(10);
  });

  it('§5.2 server: the Durable Object deals a new game from the platform generator (4 and 7 players)', async () => {
    for (const [n, seed] of [
      [4, 21],
      [7, 22],
    ]) {
      const h = await harness(T0);
      const sockets = await doLobby(h, n);
      const fake = seededCrypto(seed);
      await h.send(sockets[0], { t: 'start' });
      expect(sockets[0].errors()).toEqual([]);
      const D = resolveDecks('auto', n);
      expect(dealOf(h.room())).toEqual(shuffle(buildDeck(D), secureReplica(seed)));
      expect(fake.calls()).toBe(54 * D - 1);
      vi.restoreAllMocks();
    }
  });

  it('§5.2 server: two rooms on the real generator are dealt different cards', async () => {
    const deals: string[] = [];
    for (let i = 0; i < 3; i++) {
      const h = await harness(T0);
      const sockets = await doLobby(h, 4);
      await h.send(sockets[0], { t: 'start' });
      deals.push(JSON.stringify(dealOf(h.room())));
    }
    expect(new Set(deals).size).toBe(3);
  });

  it('§5.2 server: nextRound in the Durable Object draws a fresh deal from the platform generator (4 and 5 players)', async () => {
    for (const n of [4, 5]) {
      const { state, conns } = lobby(n);
      const D = resolveDecks('auto', n);
      let end: RoomState | null = null;
      for (let seed = 1; seed < 20 && end === null; seed++) {
        const s = must(applyIntent(state, conns[0], { t: 'start' }, rngEnv(T0, seeded(seed)))).state;
        const d = playRound(s, conns, seeded(seed + 200));
        if (d.state.phase === 'roundEnd') end = d.state;
      }
      expect(end).not.toBeNull();
      const deals = new Set<string>([JSON.stringify(dealOf(end!))]);
      for (const seed of [31, 32]) {
        const h = await harness(end!.lastActiveAt + 1000, end!);
        const host = h.connect();
        await h.send(host, { t: 'hello', token: 'token-Ann', build: 'test' });
        const fake = seededCrypto(seed);
        await h.send(host, { t: 'nextRound' });
        expect(host.errors()).toEqual([]);
        expect(h.room().roundNumber).toBe(2);
        expect(dealOf(h.room())).toEqual(shuffle(buildDeck(D), secureReplica(seed)));
        expect(fake.calls()).toBe(54 * D - 1);
        deals.add(JSON.stringify(dealOf(h.room())));
        vi.restoreAllMocks();
      }
      expect(deals.size).toBe(3);
    }
  });
});

// ===========================================================================
// 6.3 It closes when every player has passed, or when a timer runs out,
// whichever is first.
// ===========================================================================

describe('§6.3 "It closes when every player has passed, or when a timer runs out, whichever is first."', () => {
  function dealtRound(n: number, seed: number, levels?: number[], dealer: number | null = null): RoundState {
    const D = resolveDecks('auto', n);
    const math = tableMath(n, D);
    return dealAll(startRound({ math, levels: levels ?? new Array<number>(n).fill(2), dealer, deck: shuffle(buildDeck(D), seeded(seed)) }));
  }

  it('§6.3 engine: the window closes on the last pass and not before, for 4, 5, 7, 10 and 16 players, in any order', () => {
    for (const n of [4, 5, 7, 10, 16]) {
      for (const seed of [1, 2]) {
        let r = dealtRound(n, seed * 17 + n);
        expect(r.phase).toBe('declaring');
        const order = shuffle(
          Array.from({ length: n }, (_, i) => i),
          seeded(seed + n),
        );
        for (let i = 0; i < n; i++) {
          const step = pass(r, order[i]);
          expect(step.ok).toBe(true);
          if (!step.ok) return;
          r = step.state;
          expect(r.phase).toBe(i < n - 1 ? 'declaring' : 'burying');
        }
        expect(r.dealer).toBe(0); // nobody declared in a first round: seat 1 deals (5.1)
      }
    }
  });

  it('§6.3 engine: passing is only possible once the deal is over (the window is after the last card)', () => {
    const D = 2;
    let r = startRound({ math: tableMath(4, D), levels: [2, 2, 2, 2], dealer: null, deck: shuffle(buildDeck(D), seeded(5)) });
    for (let i = 0; i < 3; i++) {
      const step = pass(r, i);
      expect(step.ok).toBe(false);
      if (!step.ok) expect(step.error).toBe('wrong-phase');
    }
    r = dealAll(r);
    expect(pass(r, 0).ok).toBe(true);
  });

  it('§6.3 engine: a declaration clears every pass, so the window then needs every pass again, the declarer\'s too (4 and 6 players)', () => {
    for (const n of [4, 6]) {
      let r: RoundState | null = null;
      let x = -1;
      for (let seed = 1; seed < 200 && r === null; seed++) {
        const cand = dealtRound(n, seed);
        const who = cand.hands.findIndex((h) => levelCardOf(h, 2) !== undefined);
        if (who >= 0) {
          r = cand;
          x = who;
        }
      }
      expect(r).not.toBeNull();
      const others = Array.from({ length: n }, (_, i) => i).filter((i) => i !== x);
      let s = r!;
      for (const o of others) s = (pass(s, o) as { state: RoundState }).state;
      expect(s.phase).toBe('declaring');
      const card = levelCardOf(s.hands[x], 2)!;
      const d = declare(s, x, [card]);
      expect(d.ok).toBe(true);
      s = (d as { state: RoundState }).state;
      expect(s.passed.every((p) => !p)).toBe(true);
      for (const o of others) {
        const p = pass(s, o);
        expect(p.ok).toBe(true);
        s = (p as { state: RoundState }).state;
        expect(s.phase).toBe('declaring');
      }
      const last = pass(s, x);
      expect(last.ok).toBe(true);
      s = (last as { state: RoundState }).state;
      expect(s.phase).toBe('burying');
      expect(s.trump).toBe(suitOfKind(kindOf(card)));
      expect(s.dealer).toBe(x);
    }
  });

  it('§6.3 engine: in later rounds (dealer at level A; no-trump by jokers with 3 decks) the window closes on the last pass, and the dealer stays', () => {
    const cases: { n: number; levels: number[]; dealer: number; wantJokers: boolean }[] = [
      { n: 5, levels: [3, 14, 7, 2, 9], dealer: 1, wantJokers: false },
      { n: 6, levels: [2, 4, 5, 2, 13, 2], dealer: 2, wantJokers: true },
    ];
    for (const { n, levels, dealer, wantJokers } of cases) {
      let found: { r: RoundState; y: number; cards: CardId[] } | null = null;
      for (let seed = 1; seed < 400 && found === null; seed++) {
        const r = dealtRound(n, seed, levels, dealer);
        for (let y = 0; y < n && found === null; y++) {
          if (y === dealer) continue;
          const options = declareOptions(null, y, r.hands[y], r.level).filter((o) => (wantJokers ? o.kind >= 52 : o.kind < 52));
          if (options.length === 0) continue;
          found = { r, y, cards: r.hands[y].filter((id) => kindOf(id) === options[0].kind).slice(0, options[0].count) };
        }
      }
      expect(found).not.toBeNull();
      const { y, cards } = found!;
      let s = found!.r;
      expect(s.level).toBe(levels[dealer]);
      s = (declare(s, y, cards) as { state: RoundState }).state;
      const order = shuffle(
        Array.from({ length: n }, (_, i) => i),
        seeded(n + 7),
      );
      for (let i = 0; i < n; i++) {
        s = (pass(s, order[i]) as { state: RoundState }).state;
        expect(s.phase).toBe(i < n - 1 ? 'declaring' : 'burying');
      }
      expect(s.dealer).toBe(dealer);
      expect(s.trump).toBe(wantJokers ? 'NT' : suitOfKind(kindOf(cards[0])));
    }
  });

  it('§6.3 engine: the timer path (closeDeclarations) closes whatever the passes', () => {
    for (const passes of [0, 1, 3]) {
      let r = dealtRound(4, 40 + passes);
      for (let i = 0; i < passes; i++) r = (pass(r, i) as { state: RoundState }).state;
      const step = closeDeclarations(r);
      expect(step.ok).toBe(true);
      if (step.ok) expect(step.state.phase).toBe('burying');
    }
  });

  it('§6.3 room: a tick before the deadline leaves the window open, a tick at the deadline closes it (every speed, 4-9 players)', () => {
    const cases: [number, Speed][] = [
      [4, 'fast'],
      [5, 'normal'],
      [6, 'slow'],
      [9, 'verySlow'],
    ];
    for (const [n, speed] of cases) {
      const { s: s0, dealDone } = startedRoom(n, speed, n);
      const s = tick(s0, at(dealDone)).state;
      expect(s.round!.phase).toBe('declaring');
      const deadline = dealDone + SPEEDS[speed].windowMs;
      expect(s.declareEndsAt).toBe(deadline);
      expect(nextWake(s)).toBe(deadline);
      expect(tick(s, at(deadline - 1)).changed).toBe(false);
      const closed = tick(s, at(deadline));
      expect(closed.state.round!.phase).toBe('burying');
      expect(closed.state.declareEndsAt).toBeNull();
      expect(nextWake(closed.state)).toBeNull();
      expect(closed.events.some((e) => e.type === 'trumpFixed')).toBe(true);
    }
  });

  it('§6.3 room: whichever is first: every player passing before the deadline closes the window at once (5 and 8 players)', () => {
    for (const [n, speed] of [
      [5, 'slow'],
      [8, 'fast'],
    ] as [number, Speed][]) {
      const { s: s0, conns, dealDone } = startedRoom(n, speed, 3);
      let s = tick(s0, at(dealDone)).state;
      const deadline = s.declareEndsAt!;
      for (let who = 0; who < n; who++) {
        const o = must(act(s, connAt(s, conns, who), { t: 'pass' }, dealDone + 100 + who));
        s = o.state;
        if (who < n - 1) {
          expect(s.round!.phase).toBe('declaring');
          expect(s.declareEndsAt).toBe(deadline);
        } else {
          expect(s.round!.phase).toBe('burying');
          expect(o.events.some((e) => e.type === 'trumpFixed')).toBe(true);
        }
      }
      expect(s.declareEndsAt).toBeNull();
      expect(nextWake(s)).toBeNull();
      expect(tick(s, at(deadline)).changed).toBe(false); // the old deadline does nothing more
    }
  });

  it('§6.3 room: whichever is first: the timer closes the window though some players never passed; later passes and declarations are refused', () => {
    for (const [n, speed] of [
      [4, 'normal'],
      [7, 'fast'],
    ] as [number, Speed][]) {
      let found: { s: RoomState; conns: ReturnType<typeof startedRoom>['conns']; dealDone: number; lateSeat: number; card: CardId } | null = null;
      for (let seed = 1; seed < 200 && found === null; seed++) {
        const r = startedRoom(n, speed, seed);
        const s = tick(r.s, at(r.dealDone)).state;
        const card = levelCardOf(s.round!.hands[n - 1], 2);
        if (card !== undefined) found = { s, conns: r.conns, dealDone: r.dealDone, lateSeat: n - 1, card };
      }
      const { conns, lateSeat, card } = found!;
      let s = found!.s;
      const deadline = s.declareEndsAt!;
      for (let who = 0; who < n - 1; who++) s = must(act(s, connAt(s, conns, who), { t: 'pass' }, found!.dealDone + 50)).state;
      expect(s.round!.phase).toBe('declaring');
      s = tick(s, at(deadline)).state;
      expect(s.round!.phase).toBe('burying');
      const latePass = act(s, connAt(s, conns, lateSeat), { t: 'pass' }, deadline + 10);
      expect(latePass.error).toBe('wrong-phase');
      expect(latePass.state).toBe(s);
      const lateDeclare = act(s, connAt(s, conns, lateSeat), { t: 'declare', cards: [card] }, deadline + 20);
      expect(lateDeclare.error).toBe('wrong-phase');
      expect(lateDeclare.state).toBe(s);
    }
  });

  it('§6.3 room: a declaration restarts the timer: the old deadline no longer closes, the new one does (5 players, first round)', () => {
    let found: { s: RoomState; conns: ReturnType<typeof startedRoom>['conns']; dealDone: number; who: number; card: CardId } | null = null;
    for (let seed = 1; seed < 200 && found === null; seed++) {
      const r = startedRoom(5, 'normal', seed);
      const s = tick(r.s, at(r.dealDone)).state;
      const who = s.round!.hands.findIndex((h) => levelCardOf(h, 2) !== undefined);
      if (who >= 0) found = { s, conns: r.conns, dealDone: r.dealDone, who, card: levelCardOf(s.round!.hands[who], 2)! };
    }
    const { conns, dealDone, who, card } = found!;
    const oldDeadline = found!.s.declareEndsAt!;
    const when = dealDone + 4000;
    const s = must(act(found!.s, connAt(found!.s, conns, who), { t: 'declare', cards: [card] }, when)).state;
    expect(s.declareEndsAt).toBe(when + SPEEDS.normal.windowMs);
    expect(tick(s, at(oldDeadline)).changed).toBe(false);
    const closed = tick(s, at(when + SPEEDS.normal.windowMs)).state;
    expect(closed.round!).toMatchObject({ phase: 'burying', dealer: who, trump: suitOfKind(kindOf(card)) });
  });

  // ------------------------------------------------------------------------
  // The server as it runs: room-do.ts with its alarm and message handler.

  it('§6.3 server: a declaration that arrives after the deadline, before the alarm ran, is refused and the window is closed (4 and 5 players)', async () => {
    for (const [n, speed, seed] of [
      [4, 'fast', 1],
      [5, 'slow', 2],
    ] as [number, Speed, number][]) {
      const D = resolveDecks('auto', n);
      const math = tableMath(n, D);
      const hands = handsOf(shuffle(buildDeck(D), secureReplica(seed)), n, math.hand);
      const who = hands.findIndex((h) => levelCardOf(h, 2) !== undefined);
      expect(who).toBeGreaterThanOrEqual(0);
      const card = levelCardOf(hands[who], 2)!;

      const h = await harness(T0);
      const sockets = await doLobby(h, n, speed);
      seededCrypto(seed);
      await h.send(sockets[0], { t: 'start' });
      const dealDone = T0 + SPEEDS[speed].tickMs * math.hand;
      CLOCK.now = dealDone;
      await h.dob.alarm();
      const deadline = dealDone + SPEEDS[speed].windowMs;
      expect(h.room().round!.phase).toBe('declaring');
      expect(h.room().declareEndsAt).toBe(deadline);
      expect(h.alarmAt()).toBe(deadline);
      expect(h.room().round!.hands[who]).toContain(card);

      CLOCK.now = deadline + 5000; // the alarm has not run yet
      await h.send(sockets[who], { t: 'declare', cards: [card] });
      expect(sockets[who].errors()).toContain('wrong-phase');
      const r = h.room();
      expect(r.round!.phase).toBe('burying');
      expect(r.round!.declarations).toEqual([]);
      expect(r.round!.dealer).toBe(0);
      expect(r.declareEndsAt).toBeNull();
      vi.restoreAllMocks();
    }
  });

  it('§6.3 server: an override sent after the deadline does not replace the standing declaration; sent before it, it does', async () => {
    const n = 4;
    const math = tableMath(n, 2);
    let pick: { seed: number; x: number; single: CardId; y: number; over: CardId[] } | null = null;
    for (let seed = 1; seed < 300 && pick === null; seed++) {
      const hands = handsOf(shuffle(buildDeck(2), secureReplica(seed)), n, math.hand);
      for (let x = 0; x < n && pick === null; x++) {
        const single = levelCardOf(hands[x], 2);
        if (single === undefined) continue;
        const standing = { seat: x, kind: kindOf(single), count: 1 };
        for (let y = 0; y < n && pick === null; y++) {
          if (y === x) continue;
          const options = declareOptions(standing, y, hands[y], 2).filter((o) => o.count >= 2);
          if (options.length === 0) continue;
          const over = hands[y].filter((id) => kindOf(id) === options[0].kind).slice(0, options[0].count);
          pick = { seed, x, single, y, over };
        }
      }
    }
    expect(pick).not.toBeNull();
    const { seed, x, single, y, over } = pick!;
    const dealDone = T0 + SPEEDS.normal.tickMs * math.hand;

    const run = async (overrideAt: (deadline: number) => number) => {
      const h = await harness(T0);
      const sockets = await doLobby(h, n);
      seededCrypto(seed);
      await h.send(sockets[0], { t: 'start' });
      CLOCK.now = dealDone;
      await h.dob.alarm();
      CLOCK.now = dealDone + 1000;
      await h.send(sockets[x], { t: 'declare', cards: [single] });
      expect(sockets[x].errors()).toEqual([]);
      const deadline = dealDone + 1000 + SPEEDS.normal.windowMs;
      expect(h.room().declareEndsAt).toBe(deadline);
      expect(h.alarmAt()).toBe(deadline); // the alarm follows the restarted timer
      CLOCK.now = overrideAt(deadline);
      await h.send(sockets[y], { t: 'declare', cards: over });
      const out = { room: h.room(), errors: sockets[y].errors() };
      vi.restoreAllMocks();
      return out;
    };

    const late = await run((deadline) => deadline + 1);
    expect(late.errors).toContain('wrong-phase');
    expect(late.room.round!).toMatchObject({ phase: 'burying', dealer: x, trump: suitOfKind(kindOf(single)) });
    expect(late.room.round!.declarations).toHaveLength(1);

    const inTime = await run((deadline) => deadline - 1);
    expect(inTime.errors).toEqual([]);
    expect(inTime.room.round!.phase).toBe('declaring');
    expect(inTime.room.round!.declarations).toHaveLength(2);
    expect(inTime.room.round!.declarations[1].seat).toBe(y);
  });

  it('§6.3 server: the alarm at the deadline closes the window, and not a moment before (6 players, 3 decks)', async () => {
    const h = await harness(T0);
    const sockets = await doLobby(h, 6, 'fast');
    seededCrypto(9);
    await h.send(sockets[0], { t: 'start' });
    const dealDone = T0 + SPEEDS.fast.tickMs * tableMath(6, 3).hand;
    CLOCK.now = dealDone;
    await h.dob.alarm();
    const deadline = h.room().declareEndsAt!;
    expect(deadline).toBe(dealDone + SPEEDS.fast.windowMs);
    expect(h.alarmAt()).toBe(deadline);
    CLOCK.now = deadline - 1;
    await h.dob.alarm();
    expect(h.room().round!.phase).toBe('declaring');
    CLOCK.now = deadline;
    await h.dob.alarm();
    expect(h.room().round!.phase).toBe('burying');
    expect(h.room().declareEndsAt).toBeNull();
    expect(h.alarmAt()).toBe(h.room().lastActiveAt + ROOM_TTL_MS);
  });

  it('§6.3 server: every player passing closes the window before the deadline, and the alarm stops waiting for it', async () => {
    const h = await harness(T0);
    const sockets = await doLobby(h, 4);
    seededCrypto(4);
    await h.send(sockets[0], { t: 'start' });
    const dealDone = T0 + SPEEDS.normal.tickMs * tableMath(4, 2).hand;
    CLOCK.now = dealDone;
    await h.dob.alarm();
    const deadline = h.room().declareEndsAt!;
    for (let who = 0; who < 4; who++) {
      CLOCK.now = dealDone + 100 * (who + 1);
      await h.send(sockets[who], { t: 'pass' });
      expect(sockets[who].errors()).toEqual([]);
      expect(h.room().round!.phase).toBe(who < 3 ? 'declaring' : 'burying');
    }
    expect(CLOCK.now).toBeLessThan(deadline);
    expect(h.room().declareEndsAt).toBeNull();
    expect(h.alarmAt()).toBe(h.room().lastActiveAt + ROOM_TTL_MS);
  });

  it('§6.3 / §6.1 server: an intent sent while deal ticks are overdue is judged after the overdue cards are dealt', async () => {
    const n = 4;
    const math = tableMath(n, 2);
    let pick: { seed: number; who: number; card: CardId; dealtBy: number } | null = null;
    for (let seed = 1; seed < 300 && pick === null; seed++) {
      const deck = shuffle(buildDeck(2), secureReplica(seed));
      for (let who = 0; who < n && pick === null; who++) {
        for (let t = 3; t < 10; t++) {
          if (rankOfKind(kindOf(deck[t * n + who])) === 2) {
            pick = { seed, who, card: deck[t * n + who], dealtBy: t + 1 };
            break;
          }
        }
      }
    }
    const { seed, who, card, dealtBy } = pick!;
    const h = await harness(T0);
    const sockets = await doLobby(h, n, 'fast');
    seededCrypto(seed);
    await h.send(sockets[0], { t: 'start' });
    expect(h.room().round!.dealt).toBe(0);
    CLOCK.now = T0 + SPEEDS.fast.tickMs * dealtBy; // no alarm ran
    await h.send(sockets[who], { t: 'declare', cards: [card] });
    expect(sockets[who].errors()).toEqual([]);
    expect(h.room().round!.dealt).toBe(dealtBy);
    expect(h.room().round!.declarations).toEqual([{ seat: who, kind: kindOf(card), count: 1 }]);
    expect(math.hand).toBeGreaterThan(dealtBy);
  });
});

// ===========================================================================
// 9.4 Choices: the ways owing the most tractor cards, then the most set cards.
// ===========================================================================

// --- An independent reading of rules 7.2, 9.4 and the containment rule. ---

type RefGroup = 'S' | 'H' | 'C' | 'D' | 'T';

// 7.1/7.2 written out again: group and position of a kind.
function refPlace(kind: number, level: number, trump: Trump): { group: RefGroup; pos: number } {
  if (kind === 52) return { group: 'T', pos: trump === 'NT' ? 1 : 14 };
  if (kind === 53) return { group: 'T', pos: trump === 'NT' ? 2 : 15 };
  const suit = (['S', 'H', 'C', 'D'] as const)[Math.floor(kind / 13)];
  const rank = (kind % 13) + 2;
  if (rank === level) return { group: 'T', pos: trump === 'NT' ? 0 : suit === trump ? 13 : 12 };
  const idx = rank < level ? rank - 2 : rank - 3;
  return { group: suit === trump ? 'T' : suit, pos: idx };
}

interface RefPile {
  kind: number;
  pos: number;
  count: number;
}
interface RefBag {
  tractors: [number, number][]; // [width, length]
  sets: number[];
}

function refKey(b: RefBag): string {
  const t = b.tractors
    .slice()
    .sort((p, q) => q[0] * q[1] - p[0] * p[1] || q[0] - p[0])
    .map(([w, l]) => `${w}x${l}`)
    .join(',');
  return t + '/' + b.sets.slice().sort((p, q) => q - p).join(',');
}

const codeKey = (o: { tractors: { width: number; length: number }[]; sets: number[] }): string =>
  refKey({ tractors: o.tractors.map((t) => [t.width, t.length] as [number, number]), sets: o.sets });

const tractorCardsOf = (b: RefBag) => b.tractors.reduce((s, [w, l]) => s + w * l, 0);
const setCardsOf = (b: RefBag) => b.sets.reduce((s, w) => s + w, 0);

function combos<T>(items: readonly T[], n: number): T[][] {
  if (n === 0) return [[]];
  const out: T[][] = [];
  for (let i = 0; i + n <= items.length; i++) for (const rest of combos(items.slice(i + 1), n - 1)) out.push([items[i], ...rest]);
  return out;
}

// Every way of working out what one led unit (width n, length len) owes, steps 1-3, every choice taken.
function refUnitWays(n: number, len: number, piles: readonly RefPile[], used0: number): { used: number; bag: RefBag }[] {
  const out: { used: number; bag: RefBag }[] = [];
  if (n < 2) return [{ used: used0, bag: { tractors: [], sets: [] } }];
  const free = (u: number, i: number) => (u & (1 << i)) === 0;
  const mask = (ix: number[]) => ix.reduce((m, i) => m | (1 << i), 0);
  const exact = (u: number, s: number) => piles.map((_, i) => i).filter((i) => free(u, i) && piles[i].count === s);

  const step3 = (u: number, owed: number, tr: [number, number][], se: number[]) => {
    for (let s = Math.min(n - 1, owed); s >= 2; s--) {
      const avail = exact(u, s);
      if (avail.length === 0) continue;
      const count = Math.min(Math.floor(owed / s), avail.length); // "repeatedly ... the largest such set"
      for (const ch of combos(avail, count)) step3(u | mask(ch), owed - count * s, tr, [...se, ...ch.map(() => s)]);
      return;
    }
    out.push({ used: u, bag: { tractors: tr, sets: se } });
  };
  const step2 = (u: number, owedSets: number, tr: [number, number][]) => {
    const avail = exact(u, n);
    const count = Math.min(owedSets, avail.length);
    for (const ch of combos(avail, count)) step3(u | mask(ch), (owedSets - count) * n, tr, ch.map(() => n));
  };
  const step1 = (u: number, owedSets: number, tr: [number, number][]) => {
    if (owedSets >= 2) {
      const atPos = new Map<number, number[]>();
      for (const i of exact(u, n)) atPos.set(piles[i].pos, [...(atPos.get(piles[i].pos) ?? []), i]);
      const positions = [...atPos.keys()].sort((p, q) => p - q);
      const runs: number[][] = [];
      for (const p of positions) {
        const last = runs[runs.length - 1];
        if (last && last[last.length - 1] === p - 1) last.push(p);
        else runs.push([p]);
      }
      const longest = Math.max(0, ...runs.map((r) => r.length));
      if (longest >= 2) {
        const L = Math.min(owedSets, longest);
        for (const run of runs) {
          for (let start = 0; start + L <= run.length; start++) {
            let choices: number[][] = [[]];
            for (let j = start; j < start + L; j++) choices = choices.flatMap((pre) => atPos.get(run[j])!.map((i) => [...pre, i]));
            for (const ch of choices) step1(u | mask(ch), owedSets - L, [...tr, [n, L]]);
          }
        }
        return;
      }
    }
    step2(u, owedSets, tr);
  };
  step1(used0, len, []);
  return out;
}

// Every distinct bag over all ways, for led units of these shapes (taken largest first, 8.1).
function refAllBags(shapes: readonly [number, number][], piles: readonly RefPile[]): RefBag[] {
  const sorted = shapes.slice().sort((p, q) => q[0] * q[1] - p[0] * p[1] || q[0] - p[0]);
  const memo = new Map<string, Map<string, RefBag>>();
  const rest = (u: number, used: number): Map<string, RefBag> => {
    if (u === sorted.length) return new Map([['/', { tractors: [], sets: [] }]]);
    const key = `${u}:${used}`;
    const hit = memo.get(key);
    if (hit) return hit;
    const out = new Map<string, RefBag>();
    for (const w of refUnitWays(sorted[u][0], sorted[u][1], piles, used)) {
      for (const b of rest(u + 1, w.used).values()) {
        const bag: RefBag = { tractors: [...w.bag.tractors, ...b.tractors], sets: [...w.bag.sets, ...b.sets] };
        out.set(refKey(bag), bag);
      }
    }
    memo.set(key, out);
    return out;
  };
  return [...rest(0, 0).values()];
}

// The bags of the ways that count: most tractor cards, then most set cards.
function refCounting(all: readonly RefBag[]): RefBag[] {
  const maxT = Math.max(...all.map(tractorCardsOf));
  const topT = all.filter((b) => tractorCardsOf(b) === maxT);
  const maxS = Math.max(...topT.map(setCardsOf));
  return topT.filter((b) => setCardsOf(b) === maxS);
}

// The play holds disjoint units of every shape in the bag (one kind per position in a tractor).
function refContains(play: ReadonlyMap<number, number>, bag: RefBag, posOf: (kind: number) => number): boolean {
  const kinds = [...play.keys()];
  const have = new Map(play);
  const reqs: [number, number][] = [
    ...bag.tractors.slice().sort((p, q) => q[0] * q[1] - p[0] * p[1] || q[0] - p[0]),
    ...bag.sets.slice().sort((p, q) => q - p).map((w) => [w, 1] as [number, number]),
  ];
  const go = (r: number): boolean => {
    if (r === reqs.length) return true;
    const [w, l] = reqs[r];
    const chain = (pos: number, chosen: number[]): boolean => {
      if (chosen.length === l) {
        for (const kd of chosen) have.set(kd, have.get(kd)! - w);
        const ok = go(r + 1);
        for (const kd of chosen) have.set(kd, have.get(kd)! + w);
        return ok;
      }
      for (const kd of kinds) if (posOf(kd) === pos && have.get(kd)! >= w && chain(pos + 1, [...chosen, kd])) return true;
      return false;
    };
    for (const p of new Set(kinds.map(posOf))) if (chain(p, [])) return true;
    return false;
  };
  return go(0);
}

// Every distinct C-card play from these cards (by kind counts), or null past `limit`.
function allPlays(cards: readonly CardId[], count: number, limit = 4000): CardId[][] | null {
  const byKind = countByKind(cards);
  const groups = Object.values(byKind);
  const out: CardId[][] = [];
  const rec = (i: number, left: number, acc: CardId[]): boolean => {
    if (left === 0) {
      out.push(acc.slice());
      return out.length <= limit;
    }
    if (i === groups.length) return true;
    const remaining = groups.slice(i).reduce((s, g) => s + g.length, 0);
    if (remaining < left) return true;
    for (let take = Math.min(left, groups[i].length); take >= 0; take--) {
      if (!rec(i + 1, left - take, [...acc, ...groups[i].slice(0, take)])) return false;
    }
    return true;
  };
  return rec(0, count, []) ? out : null;
}

interface RefCheck {
  counting: string[];
  allWays: number;
  plays: number | null;
}

// Compares the app's owed options and its legality verdicts with the reference.
function compareWithReference(units: readonly Unit[], hand: readonly CardId[], x: Ctx, label: string): RefCheck {
  const group = units[0].group;
  const C = units.reduce((s, u) => s + u.width * u.length, 0);
  const inGroup = hand.filter((id) => refPlace(kindOf(id), x.level, x.trump).group === group);
  if (inGroup.length <= C) throw new Error(`${label}: the follower must hold more than ${C} cards of the group`);
  const byKind = countByKind(inGroup);
  const piles: RefPile[] = Object.keys(byKind).map((kd) => ({
    kind: Number(kd),
    pos: refPlace(Number(kd), x.level, x.trump).pos,
    count: byKind[Number(kd)].length,
  }));
  const shapes = units.map((u) => [u.width, u.length] as [number, number]);
  const all = refAllBags(shapes, piles);
  const counting = refCounting(all);
  const refKeys = counting.map(refKey).sort();
  const req = followRequirement(units, hand, x);
  const codeKeys = req.options.map(codeKey).sort();
  expect(codeKeys, `${label}: owed options`).toEqual(refKeys);

  const posOf = (kd: number) => refPlace(kd, x.level, x.trump).pos;
  const plays = allPlays(inGroup, C);
  if (plays !== null) {
    for (const p of plays) {
      const counts = new Map<number, number>();
      for (const id of p) counts.set(kindOf(id), (counts.get(kindOf(id)) ?? 0) + 1);
      const want = counting.some((b) => refContains(counts, b, posOf));
      const got = checkFollow(units, hand, p, x).ok;
      if (got !== want) throw new Error(`${label}: play ${formatCards(p)} is ${got ? 'accepted' : 'refused'}; the reference says ${want ? 'legal' : 'illegal'}`);
    }
  }
  return { counting: refKeys, allWays: all.length, plays: plays?.length ?? null };
}

// A throw and a follower's hand, parsed together so identical cards get different ids.
// The lead goes through resolveLead against the follower's hand (the app's path), and
// must stand there with its canonical split.
function scene(leadText: string, handText: string, x: Ctx) {
  const ids = c(`${leadText} ${handText}`);
  const nLead = tokens(leadText).length;
  const lead = ids.slice(0, nLead);
  const hand = ids.slice(nLead);
  const resolved = resolveLead(lead, 0, [lead, hand], x);
  if (!resolved.ok || resolved.failedThrow !== null) throw new Error(`scene: the lead ${leadText} does not stand against ${handText}`);
  expect(resolved.units.map((u) => [u.width, u.length])).toEqual(canonicalSplit(lead, x).map((u) => [u.width, u.length]));
  return { lead, hand, units: resolved.units };
}

// Ids from `hand` for these card tokens, each id used once.
function pick(hand: readonly CardId[], text: string): CardId[] {
  const left = hand.slice();
  return tokens(text).map((t) => {
    const kind = parseKind(t);
    const i = left.findIndex((id) => kindOf(id) === kind);
    if (i < 0) throw new Error(`pick: no ${t} left in the hand`);
    return left.splice(i, 1)[0];
  });
}

function verdict(sc: ReturnType<typeof scene>, playText: string, x: Ctx): string {
  const r = checkFollow(sc.units, sc.hand, pick(sc.hand, playText), x);
  return r.ok ? 'legal' : r.error;
}

describe('§9.4 Choices: "only the ways that end up owing the most cards inside tractors count, and among those only the ways owing the most cards inside sets of two or more"', () => {
  it('§9.4 the worked example at level 2 (trump spades): only 3 3 4 4 5 5 6 6 is legal', () => {
    const x: Ctx = { level: 2, trump: 'S' };
    const sc = scene('AH AH KH KH 9H 9H 8H 8H', '3H 3H 4H 4H 5H 5H 6H 6H QH QH', x);
    expect(verdict(sc, '3H 3H 4H 4H 5H 5H 6H 6H', x)).toBe('legal');
    expect(verdict(sc, '4H 4H 5H 5H 3H 3H QH QH', x)).toBe('owes-structure');
    expect(verdict(sc, '3H 3H 4H 4H QH QH 5H 5H', x)).toBe('owes-structure'); // one tractor and two pairs
    const ref = compareWithReference(sc.units, sc.hand, x, 'L2');
    expect(ref.counting).toEqual(['2x2,2x2/']);
  });

  it('§9.4 level 4 (the skipped rank joins 3 and 5): only 3 3 5 5 6 6 7 7 is legal', () => {
    const x: Ctx = { level: 4, trump: 'S' };
    const sc = scene('AC AC KC KC 9C 9C 8C 8C', '3C 3C 5C 5C 6C 6C 7C 7C QC QC', x);
    expect(verdict(sc, '3C 3C 5C 5C 6C 6C 7C 7C', x)).toBe('legal');
    expect(verdict(sc, '5C 5C 6C 6C 3C 3C QC QC', x)).toBe('owes-structure');
    expect(verdict(sc, '6C 6C 7C 7C 3C 3C QC QC', x)).toBe('owes-structure');
    compareWithReference(sc.units, sc.hand, x, 'L4');
  });

  it('§9.4 level A (plain suits run 2..K): only 2 2 3 3 4 4 5 5 is legal', () => {
    const x: Ctx = { level: 14, trump: 'C' };
    const sc = scene('KD KD QD QD 9D 9D 8D 8D', '2D 2D 3D 3D 4D 4D 5D 5D JD JD', x);
    expect(verdict(sc, '2D 2D 3D 3D 4D 4D 5D 5D', x)).toBe('legal');
    expect(verdict(sc, '3D 3D 4D 4D 2D 2D JD JD', x)).toBe('owes-structure');
    compareWithReference(sc.units, sc.hand, x, 'LA');
  });

  it('§9.4 no-trump, level 7 (6 and 8 are neighbours): only 4 4 5 5 6 6 8 8 is legal', () => {
    const x: Ctx = { level: 7, trump: 'NT' };
    const sc = scene('AS AS KS KS 10S 10S 9S 9S', '4S 4S 5S 5S 6S 6S 8S 8S QS QS', x);
    expect(verdict(sc, '4S 4S 5S 5S 6S 6S 8S 8S', x)).toBe('legal');
    expect(verdict(sc, '5S 5S 6S 6S 4S 4S QS QS', x)).toBe('owes-structure');
    expect(verdict(sc, '6S 6S 8S 8S 4S 4S QS QS', x)).toBe('owes-structure');
    compareWithReference(sc.units, sc.hand, x, 'NT7');
  });

  it('§9.4 a trump throw at level 2, trump hearts: only the two trump tractors 3344 and 5566 are legal', () => {
    const x: Ctx = { level: 2, trump: 'H' };
    const sc = scene('AH AH KH KH 9H 9H 8H 8H', '3H 3H 4H 4H 5H 5H 6H 6H QH QH 2C', x);
    expect(verdict(sc, '3H 3H 4H 4H 5H 5H 6H 6H', x)).toBe('legal');
    expect(verdict(sc, '4H 4H 5H 5H 3H 3H QH QH', x)).toBe('owes-structure');
    expect(verdict(sc, '4H 4H 5H 5H 3H 3H 6H 2C', x)).toBe('owes-structure');
    compareWithReference(sc.units, sc.hand, x, 'T2H');
  });

  it('§9.4 three decks, two led triple tractors: only 333444555666 is legal', () => {
    const x: Ctx = { level: 2, trump: 'S' };
    const sc = scene('AH AH AH KH KH KH 9H 9H 9H 8H 8H 8H', '3H 3H 3H 4H 4H 4H 5H 5H 5H 6H 6H 6H QH QH QH', x);
    expect(verdict(sc, '3H 3H 3H 4H 4H 4H 5H 5H 5H 6H 6H 6H', x)).toBe('legal');
    expect(verdict(sc, '4H 4H 4H 5H 5H 5H 3H 3H 3H QH QH QH', x)).toBe('owes-structure');
    const ref = compareWithReference(sc.units, sc.hand, x, 'D3');
    expect(ref.counting).toEqual(['3x2,3x2/']);
  });

  it('§9.4 four decks: a protected quad is never forced, but may meet a tractor owed by choice', () => {
    const x: Ctx = { level: 2, trump: 'S' };
    const sc = scene('AH AH AH KH KH KH 9H 9H 9H 8H 8H 8H', '3H 3H 3H 3H 4H 4H 4H 5H 5H 5H 6H 6H 6H JH', x);
    const ref = compareWithReference(sc.units, sc.hand, x, 'D4');
    expect(ref.counting).toEqual(['3x2/3']);
    expect(verdict(sc, '3H 3H 3H 4H 4H 4H 5H 5H 5H JH 3H 6H', x)).toBe('legal');
    expect(verdict(sc, '3H 3H 3H 3H 4H 4H 5H 5H 6H 6H 6H JH', x)).toBe('owes-structure');
  });

  it('§9.4 three decks: the pair a led triple tractor forces out (step 3) must leave a pair tractor for the next led unit', () => {
    const x: Ctx = { level: 2, trump: 'S' };
    // A A A K K K and 10 10 9 9 are not adjacent (Q and J are missing), so the lead is a triple tractor and a pair tractor.
    const sc = scene('AH AH AH KH KH KH 10H 10H 9H 9H', '3H 3H 3H 5H 5H 6H 6H 7H 7H JH JH 10H', x);
    expect(sc.units.map((u) => [u.width, u.length])).toEqual([
      [3, 2],
      [2, 2],
    ]);
    const ref = compareWithReference(sc.units, sc.hand, x, 'step3');
    expect(ref.counting).toEqual(['2x2/3,2']);
    expect(verdict(sc, '3H 3H 3H 5H 5H 7H 7H JH JH 6H', x)).toBe('owes-structure'); // the non-counting way: four sets, no tractor
    expect(verdict(sc, '3H 3H 3H JH JH 5H 5H 6H 6H 10H', x)).toBe('legal');
    expect(verdict(sc, '3H 3H 3H 5H 5H 6H 6H 7H 7H JH', x)).toBe('legal');
  });

  it('§9.4 trump spades at level 7, three decks: the counting ways may take either suit at the shared level position', () => {
    const x: Ctx = { level: 7, trump: 'S' };
    const sc = scene('5S 5S 5S 6S 6S 6S SJ SJ BJ BJ', 'KS KS AS AS 7C 7C 7D 7D 3S 3S 9S 9S', x);
    const ref = compareWithReference(sc.units, sc.hand, x, 'shared');
    expect(ref.counting).toEqual(['2x2/2,2,2']);
    expect(verdict(sc, 'KS KS AS AS 7C 7C 7D 7D 9S 9S', x)).toBe('legal');
    expect(verdict(sc, 'AS AS 7C 7C 7D 7D 3S 3S 9S 9S', x)).toBe('legal'); // A-7C or A-7D through the shared position
    expect(verdict(sc, 'KS KS 7C 7C 7D 7D 3S 3S 9S 9S', x)).toBe('owes-structure'); // no tractor left
    expect(verdict(sc, 'KS AS AS 7C 7D 7D 3S 3S 9S 9S', x)).toBe('owes-structure');
  });

  it('§9.4 the choice of which set step 2 takes counts too: after a two-pair tractor, the led 2x3 must take the lone pair J J', () => {
    const x: Ctx = { level: 2, trump: 'S' };
    const sc = scene('AH AH KH KH QH QH 9H 9H 8H 8H', '3H 3H 4H 4H 5H 6H 6H 7H 7H JH JH', x);
    const ref = compareWithReference(sc.units, sc.hand, x, 'step2');
    expect(ref.counting).toEqual(['2x2,2x2/2']);
    expect(verdict(sc, '3H 3H 4H 4H 6H 6H 7H 7H JH JH', x)).toBe('legal');
    expect(verdict(sc, '3H 3H 4H 4H 6H 6H JH JH 7H 5H', x)).toBe('owes-structure');
    expect(verdict(sc, '3H 3H 4H 4H 6H 6H 7H 7H 5H JH', x)).toBe('owes-structure');
  });

  it('§9.4 the set-card criterion never decides: on random throws every way owes the same number of structured cards', () => {
    const rng = seeded(2026);
    const stats = { cases: 0, structured: 0, tractorCriterionDecided: 0, setCriterionDecided: 0, playsChecked: 0, ways: 0 };
    for (let attempt = 0; attempt < 20000 && stats.cases < 600; attempt++) {
      const D = 2 + Math.floor(rng() * 3);
      const level = 2 + Math.floor(rng() * 13);
      const trump = (['S', 'H', 'C', 'D', 'NT'] as const)[Math.floor(rng() * 5)];
      const x: Ctx = { level, trump };
      const plain = (['S', 'H', 'C', 'D'] as const).filter((s) => s !== trump);
      const group: RefGroup = rng() < 0.3 ? 'T' : plain[Math.floor(rng() * plain.length)];
      const kinds = Array.from({ length: 54 }, (_, i) => i)
        .filter((kd) => refPlace(kd, level, trump).group === group)
        .sort((p, q) => refPlace(p, level, trump).pos - refPlace(q, level, trump).pos || p - q);
      const lead: CardId[] = [];
      const hand: CardId[] = [];
      const structured = attempt % 2 === 1;
      if (!structured) {
        // Free: each kind independently to the leader and the follower.
        const leadWidth = 2 + Math.floor(rng() * (D - 1));
        for (const kd of kinds) {
          const u = rng();
          const a = u < 0.3 ? leadWidth : u < 0.38 ? 1 : 0;
          const pool = [0, 0, 1, 2, 2, 2, 3, 3, 4].filter((b) => b <= D - a);
          const b = pool[Math.floor(rng() * pool.length)];
          for (let d = 0; d < a; d++) lead.push(d * 54 + kd);
          for (let d = a; d < a + b; d++) hand.push(d * 54 + kd);
        }
      } else {
        // Structured: the leader holds two or three tractors or sets of one width w in the
        // upper part of the group; the follower holds exactly w copies of most lower kinds,
        // so runs and choices are common.
        const w = 2 + Math.floor(rng() * Math.min(2, D - 1));
        const split = Math.floor(kinds.length * (0.45 + rng() * 0.25));
        const upper = kinds.slice(split);
        const lower = kinds.slice(0, split);
        let i = 0;
        const unitsWanted = 2 + Math.floor(rng() * 2);
        for (let made = 0; made < unitsWanted && i < upper.length; made++) {
          const len = rng() < 0.75 ? 2 : 1;
          for (let j = 0; j < len && i < upper.length; j++, i++) for (let d = 0; d < w; d++) lead.push(d * 54 + upper[i]);
          i += 1; // a gap, so units rarely merge
        }
        const other = 1 + Math.floor(rng() * (D - 1)); // another size the follower sometimes holds
        for (const kd of lower) {
          const u = rng();
          const b = u < 0.62 ? w : u < 0.75 ? 0 : u < 0.88 ? Math.min(D, other) : 1;
          for (let d = 0; d < b; d++) hand.push(d * 54 + kd);
        }
      }
      if (lead.length < 2 || lead.length > 14) continue;
      const units = canonicalSplit(lead, x);
      const C = lead.length;
      if (hand.length <= C || hand.length > 22) continue;
      if (structured) stats.structured++;
      const byKind = countByKind(hand);
      const piles: RefPile[] = Object.keys(byKind).map((kd) => ({
        kind: Number(kd),
        pos: refPlace(Number(kd), level, trump).pos,
        count: byKind[Number(kd)].length,
      }));
      const all = refAllBags(
        units.map((u) => [u.width, u.length] as [number, number]),
        piles,
      );
      const totals = new Set(all.map((b) => tractorCardsOf(b) + setCardsOf(b)));
      expect(totals.size, `structured cards differ between ways: ${formatCards(lead)} vs ${formatCards(hand)} at ${level}/${trump}`).toBe(1);
      const maxT = Math.max(...all.map(tractorCardsOf));
      if (all.some((b) => tractorCardsOf(b) !== maxT)) stats.tractorCriterionDecided++;
      const topT = all.filter((b) => tractorCardsOf(b) === maxT);
      if (new Set(topT.map(setCardsOf)).size > 1) stats.setCriterionDecided++;
      const check = compareWithReference(units, hand, x, `random ${attempt}`);
      if (check.plays !== null) stats.playsChecked++;
      stats.ways += all.length;
      stats.cases++;
    }
    expect(stats.cases).toBe(600);
    expect(stats.structured).toBeGreaterThan(200);
    expect(stats.tractorCriterionDecided).toBeGreaterThan(30);
    expect(stats.setCriterionDecided).toBe(0);
    expect(stats.playsChecked).toBeGreaterThan(150);
  }, 180_000); // about 6 s on its own, far longer on a busy machine: 600 random throws, each checked against the reference play by play

  // ------------------------------------------------------------------------
  // Whole rounds through the round state machine (play()).

  // A full deck: these hands (padded from the cards left over, in kind order) and this kitty.
  function fullDeal(n: number, D: number, fixed: string[], kitty: string): CardId[] {
    const math = tableMath(n, D);
    const left = new Array<number>(54).fill(D);
    for (const text of [...fixed, kitty]) {
      for (const t of tokens(text)) {
        const kd = parseKind(t);
        left[kd]--;
        if (left[kd] < 0) throw new Error(`fullDeal: too many ${t}`);
      }
    }
    expect(tokens(kitty).length).toBe(math.kitty);
    const pool: string[] = [];
    left.forEach((count, kd) => {
      for (let i = 0; i < count; i++) pool.push(formatCards([kd]));
    });
    const hands = fixed.map((t) => tokens(t));
    for (const h of hands) while (h.length < math.hand) h.push(pool.shift()!);
    expect(pool).toEqual([]);
    return stackedDeck(
      hands.map((h) => h.join(' ')),
      kitty,
    );
  }

  const ok = (step: ReturnType<typeof play>): RoundState => {
    if (!step.ok) throw new Error(`refused: ${step.error}`);
    return step.state;
  };

  it('§9.4 in a round, 4 players, 2 decks, level 2, trump spades from the kitty: the follower must play 3344 5566', () => {
    const deck = fullDeal(
      4,
      2,
      ['AH AH KH KH 9H 9H 8H 8H', '3H 3H 4H 4H 5H 5H 6H 6H QH QH', '7H 10H JH', '7H 10H JH'],
      '2S 3C 4C 5C',
    );
    let r = dealAll(startRound({ math: tableMath(4, 2), levels: [2, 6, 9, 13], dealer: 0, deck }));
    r = ok(closeDeclarations(r));
    expect(r.trump).toBe('S');
    r = ok(bury(r, 0, r.kittyTaken));
    r = ok(call(r, 0, [{ kind: k('AD'), together: 1, occurrence: 1 }]));
    r = ok(play(r, 0, pick(r.hands[0], 'AH AH KH KH 9H 9H 8H 8H')));
    expect(r.trick!.failedThrow).toBeNull();
    expect(r.trick!.units.map((u) => [u.width, u.length])).toEqual([
      [2, 2],
      [2, 2],
    ]);
    const bad = play(r, 1, pick(r.hands[1], '4H 4H 5H 5H 3H 3H QH QH'));
    expect(bad.ok ? 'legal' : bad.error).toBe('owes-structure');
    const alsoBad = play(r, 1, pick(r.hands[1], '5H 5H 6H 6H 3H 3H QH QH'));
    expect(alsoBad.ok ? 'legal' : alsoBad.error).toBe('owes-structure');
    expect(play(r, 1, pick(r.hands[1], '3H 3H 4H 4H 5H 5H 6H 6H')).ok).toBe(true);
  });

  it('§9.4 in a round, 5 players, 3 decks, dealer at level A, no-trump by a pair of big jokers: the follower must play 222333444555', () => {
    const deck = fullDeal(
      5,
      3,
      [
        '6D 7D 10D',
        '6D 7D 10D',
        'KD KD KD QD QD QD 9D 9D 9D 8D 8D 8D',
        '2D 2D 2D 3D 3D 3D 4D 4D 4D 5D 5D 5D JD JD JD',
        '6D 7D 10D BJ BJ',
      ],
      '3S 4S 5S 6S 7S 8S 9S',
    );
    let r = dealAll(startRound({ math: tableMath(5, 3), levels: [5, 9, 14, 3, 2], dealer: 2, deck }));
    expect(r.level).toBe(14);
    r = ok(declare(r, 4, pick(r.hands[4], 'BJ BJ')));
    r = ok(closeDeclarations(r));
    expect(r.trump).toBe('NT');
    expect(r.dealer).toBe(2);
    r = ok(bury(r, 2, r.kittyTaken));
    r = ok(call(r, 2, [{ kind: k('AS'), together: 1, occurrence: 1 }]));
    r = ok(play(r, 2, pick(r.hands[2], 'KD KD KD QD QD QD 9D 9D 9D 8D 8D 8D')));
    expect(r.trick!.failedThrow).toBeNull();
    expect(r.trick!.units.map((u) => [u.width, u.length])).toEqual([
      [3, 2],
      [3, 2],
    ]);
    const bad = play(r, 3, pick(r.hands[3], '3D 3D 3D 4D 4D 4D 2D 2D 2D JD JD JD'));
    expect(bad.ok ? 'legal' : bad.error).toBe('owes-structure');
    expect(play(r, 3, pick(r.hands[3], '2D 2D 2D 3D 3D 3D 4D 4D 4D 5D 5D 5D')).ok).toBe(true);
  });
});
