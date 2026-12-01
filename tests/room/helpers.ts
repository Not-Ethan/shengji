// Shorthands for the room tests: an Env with a seeded rng and readable ids,
// seating players, and a driver that plays a room's round to its end with the
// engine's random bot, every move going through applyIntent and tick.

import { botBury, botCalls, botDeclare, botPlay, botViewOf } from '../../src/engine/index';
import { applyIntent, createRoom, seatOf, tick } from '../../src/room/room';
import type { Conn, Env, Outcome } from '../../src/room/room';
import type { GameEvent, Intent, RoomState } from '../../src/room/types';

// The simulations' generator: numbers in (0, 1), the same for the same seed.
export const seeded = (seed: number): (() => number) => {
  let s = seed;
  return () => (s = (s * 48271) % 2147483647) / 2147483647;
};

export const CODE = 'TEST';
export const T0 = 1000;
export const NO_CONN: Conn = { token: null, playerId: null };

// newId hands out p1, p2, … in order; newRoom and lobbyOf start again at p1.
let lastId = 0;
export function resetIds(): void {
  lastId = 0;
}

// env(now): the room's clock, a seeded rng, ids p1, p2, …, and the ids of the
// players whose devices are online.
export function env(now: number, online: Iterable<string> = [], seed = 1): Env {
  return { now, rng: seeded(seed), newId: () => `p${++lastId}`, online: new Set(online) };
}

export const tokenOf = (name: string): string => `token-${name}`;

export function newRoom(now = T0): RoomState {
  resetIds();
  return createRoom(CODE, now);
}

// The outcome, or an Error naming the refusal.
export function must(o: Outcome): Outcome {
  if (o.error !== null) throw new Error(`refused: ${o.error}`);
  return o;
}

// One intent from this connection at this time.
export function act(state: RoomState, conn: Conn, intent: Intent, now = T0, online: Iterable<string> = []): Outcome {
  return applyIntent(state, conn, intent, env(now, online));
}

// A fresh connection that has said hello with this token.
export function hello(state: RoomState, token: string, now = T0): Conn {
  return must(applyIntent(state, NO_CONN, { t: 'hello', token, build: 'test' }, env(now))).conn;
}

// hello + join.
export function seat(state: RoomState, name: string, token: string, e: Env = env(T0)): { state: RoomState; conn: Conn } {
  const greeted = must(applyIntent(state, NO_CONN, { t: 'hello', token, build: 'test' }, e));
  const joined = must(applyIntent(greeted.state, greeted.conn, { t: 'join', name }, e));
  return { state: joined.state, conn: joined.conn };
}

// A new room with these players seated in this order (tokens from tokenOf).
// The first is the host.
export function lobbyOf(names: readonly string[], now = T0): { state: RoomState; conns: Conn[] } {
  let state = newRoom(now);
  const conns: Conn[] = [];
  for (const name of names) {
    const r = seat(state, name, tokenOf(name), env(now));
    state = r.state;
    conns.push(r.conn);
  }
  return { state, conns };
}

// The connection of whoever sits in this seat now.
export function connAt(state: RoomState, conns: readonly Conn[], seatIndex: number): Conn {
  const conn = conns.find((c) => seatOf(state, c.playerId) === seatIndex);
  if (!conn) throw new Error(`no connection for seat ${seatIndex}`);
  return conn;
}

export interface Driven {
  state: RoomState;
  events: GameEvent[];
  now: number;
}

// Drives the room with the engine's random bot until `stop` says so or the
// room leaves the round phase: the deal is ticked on its own clock (a seat now
// and then declares during it), in the window each seat that has not passed
// declares or passes (now and then the timer runs out first), the dealer buries
// and calls, and whoever's turn it is plays. Every move must be accepted.
// `after` sees the state after every accepted step. With `declare: false`
// nobody declares: everyone passes, so the kitty is turned up (rules 6.4).
export function playUntil(
  state: RoomState,
  conns: readonly Conn[],
  rng: () => number,
  stop: (s: RoomState) => boolean,
  options: { now?: number; after?: (s: RoomState) => void; declare?: boolean } = {},
): Driven {
  let s = state;
  let now = options.now ?? state.lastActiveAt;
  const declaring = options.declare ?? true;
  const events: GameEvent[] = [];
  const step = (o: { state: RoomState; events: GameEvent[] }) => {
    s = o.state;
    events.push(...o.events);
    options.after?.(s);
  };
  // Neither applyIntent nor tick may change the state it is given.
  const unchanged = (before: RoomState, snapshot: string, what: string) => {
    if (JSON.stringify(before) !== snapshot) throw new Error(`${what} changed the state it was given`);
  };
  const move = (seatIndex: number, intent: Intent) => {
    now += 10;
    const before = s;
    const snapshot = JSON.stringify(before);
    const o = applyIntent(before, connAt(before, conns, seatIndex), intent, env(now));
    unchanged(before, snapshot, `seat ${seatIndex} ${intent.t}`);
    if (o.error !== null) throw new Error(`seat ${seatIndex} ${intent.t} was refused: ${o.error}`);
    if (!o.changed) throw new Error(`seat ${seatIndex} ${intent.t} changed nothing`);
    step(o);
  };
  const advanceClock = (to: number) => {
    now = Math.max(now, to);
    const before = s;
    const snapshot = JSON.stringify(before);
    const t = tick(before, { now, rng });
    unchanged(before, snapshot, `a tick at ${now}`);
    if (!t.changed) throw new Error(`a tick at ${now} changed nothing`);
    step(t);
  };

  for (let guard = 0; s.phase === 'round' && !stop(s); guard++) {
    if (guard > 100_000) throw new Error('the round never ended');
    const r = s.round!;
    const n = r.math.players;
    switch (r.phase) {
      case 'dealing': {
        advanceClock(s.dealTickAt!);
        const after = s.round!;
        if (declaring && after.phase === 'dealing' && rng() < 0.05) {
          const who = Math.floor(rng() * n);
          const cards = botDeclare(botViewOf(after, who), rng);
          if (cards !== null) move(who, { t: 'declare', cards });
        }
        break;
      }
      case 'declaring': {
        if (rng() < 0.05) {
          advanceClock(s.declareEndsAt!);
          break;
        }
        const who = r.passed.findIndex((p) => !p);
        const cards = declaring ? botDeclare(botViewOf(r, who), rng) : null;
        move(who, cards !== null ? { t: 'declare', cards } : { t: 'pass' });
        break;
      }
      case 'burying':
        move(r.dealer!, { t: 'bury', cards: botBury(botViewOf(r, r.dealer!), rng) });
        break;
      case 'calling':
        move(r.dealer!, { t: 'call', calls: botCalls(botViewOf(r, r.dealer!), rng) });
        break;
      case 'playing':
        move(r.turn!, { t: 'play', cards: botPlay(botViewOf(r, r.turn!), rng) });
        break;
      case 'done':
        throw new Error('the round is done but the room is still in the round phase');
    }
  }
  return { state: s, events, now };
}

// The round in progress, played to its end.
export function playRound(
  state: RoomState,
  conns: readonly Conn[],
  rng: () => number,
  options: { now?: number; after?: (s: RoomState) => void; declare?: boolean } = {},
): Driven {
  return playUntil(state, conns, rng, () => false, options);
}
