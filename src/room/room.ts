// The room: players, seats, settings and phases around the rules engine, plus
// the deal schedule and the declaration window as deadlines in the state
// (design 7 and 8). Pure: the time, the randomness, new ids and who is online
// are passed in, and every function returns a new state without changing the
// one it is given.
//
//   lobby      players join, leave and are seated; the host sets decks and speed
//   round      a round of the engine in progress; tick() deals and closes the window
//   roundEnd   the round's result stands; the host starts the next round
//   gameOver   someone passed A; the host can reopen the lobby
//
// A connection is known by the token its device said hello with; the token
// decides the seat every time, so a connection never acts for a seat its token
// does not hold.

import {
  MAX_PLAYERS,
  MIN_PLAYERS,
  allowedDecks,
  buildDeck,
  bury,
  call,
  closeDeclarations,
  dealOne,
  declare,
  pass,
  play,
  resolveDecks,
  shuffle,
  startRound,
  tableMath,
} from '../engine/index';
import type { Call, CardId, RoundState, Step } from '../engine/index';
import { cleanName, sameName } from './names';
import { EMPTY_ROOM_TTL_MS, NOTICES_MAX, ROOM_TTL_MS, SEAT_TOKENS_MAX, SPEEDS, TOKEN_MAX } from './presets';
import type { GameEvent, Intent, PlayerRec, RoomError, RoomState, Settings, Speed } from './types';

const FIRST_LEVEL = 2;

export interface Conn { token: string | null; playerId: string | null }
export interface Env { now: number; rng: () => number; newId: () => string; online: ReadonlySet<string> }
export interface Outcome { state: RoomState; conn: Conn; events: GameEvent[]; error: RoomError | null; changed: boolean }

export function createRoom(code: string, now: number): RoomState {
  return {
    schema: 1,
    code,
    createdAt: now,
    lastActiveAt: now,
    seq: 0,
    hostId: null,
    settings: { decks: 'auto', speed: 'normal' },
    players: [],
    phase: 'lobby',
    decks: null,
    roundNumber: 0,
    round: null,
    winners: null,
    dealTickAt: null,
    declareEndsAt: null,
    notices: [],
  };
}

export function seatOf(state: RoomState, playerId: string | null): number {
  return playerId === null ? -1 : state.players.findIndex((p) => p.id === playerId);
}

// ---------------------------------------------------------------------------
// Intents arrive as JSON from clients, so their shape is checked before use.
// A settings speed is only known to be a string here; an unknown one is a
// bad setting, not a bad message.

type Parsed = Exclude<Intent, { t: 'settings' }> | { t: 'settings'; decks?: 'auto' | number; speed?: string };

function isRecord(x: unknown): x is Record<string, unknown> {
  return typeof x === 'object' && x !== null && !Array.isArray(x);
}

function isCards(x: unknown): x is CardId[] {
  return Array.isArray(x) && x.every((id) => Number.isInteger(id));
}

function isStrings(x: unknown): x is string[] {
  return Array.isArray(x) && x.every((s) => typeof s === 'string');
}

// Only the fields a call has, so nothing else is ever stored.
function parseCalls(x: unknown): Call[] | null {
  if (!Array.isArray(x)) return null;
  const calls: Call[] = [];
  for (const c of x) {
    if (!isRecord(c)) return null;
    const { kind, together, occurrence } = c;
    if (typeof kind !== 'number' || typeof together !== 'number') return null;
    if (typeof occurrence !== 'number' && occurrence !== 'last') return null;
    calls.push({ kind, together, occurrence });
  }
  return calls;
}

function parseIntent(raw: unknown): Parsed | null {
  if (!isRecord(raw)) return null;
  switch (raw.t) {
    case 'hello': {
      const { token, build } = raw;
      if (typeof token !== 'string' || token.length === 0 || token.length > TOKEN_MAX || typeof build !== 'string') return null;
      return { t: 'hello', token, build };
    }
    case 'join':
      return typeof raw.name === 'string' ? { t: 'join', name: raw.name } : null;
    case 'claim':
    case 'remove':
      return typeof raw.playerId === 'string' ? { t: raw.t, playerId: raw.playerId } : null;
    case 'leave':
    case 'start':
    case 'pass':
    case 'nextRound':
    case 'newGame':
      return { t: raw.t };
    case 'settings': {
      const { decks, speed } = raw;
      if (decks === undefined && speed === undefined) return null;
      if (decks !== undefined && decks !== 'auto' && typeof decks !== 'number') return null;
      if (speed !== undefined && typeof speed !== 'string') return null;
      const parsed: { t: 'settings'; decks?: 'auto' | number; speed?: string } = { t: 'settings' };
      if (decks !== undefined) parsed.decks = decks;
      if (speed !== undefined) parsed.speed = speed;
      return parsed;
    }
    case 'reorder':
      return isStrings(raw.order) ? { t: 'reorder', order: raw.order.slice() } : null;
    case 'declare':
    case 'bury':
    case 'play':
      return isCards(raw.cards) ? { t: raw.t, cards: raw.cards.slice() } : null;
    case 'call': {
      const calls = parseCalls(raw.calls);
      return calls === null ? null : { t: 'call', calls };
    }
    default:
      return null;
  }
}

function isSpeed(speed: string): speed is Speed {
  return Object.hasOwn(SPEEDS, speed);
}

// ---------------------------------------------------------------------------
// Helpers on the state

function holderOf(state: RoomState, token: string | null): PlayerRec | null {
  if (token === null) return null;
  return state.players.find((p) => p.tokens.includes(token)) ?? null;
}

// The connection as the state sees it: its token, and the player holding it.
function connFor(state: RoomState, token: string | null): Conn {
  return { token, playerId: holderOf(state, token)?.id ?? null };
}

// The deck counts the lobby offers for this many players: those of a 4-player
// table until there are four.
function lobbyDecks(players: number): number[] {
  return allowedDecks(Math.max(MIN_PLAYERS, players));
}

// After a change to the roster in the lobby, a fixed deck count that is no
// longer allowed falls back to auto (design 5.2).
function withRoster(state: RoomState, players: PlayerRec[], hostId: string | null): RoomState {
  const { decks } = state.settings;
  const settings: Settings = decks !== 'auto' && !lobbyDecks(players.length).includes(decks) ? { ...state.settings, decks: 'auto' } : state.settings;
  return { ...state, players, hostId, settings };
}

// A seat's devices after one more claims it. A seat keeps at most
// SEAT_TOKENS_MAX: always its first (the original device can come back,
// design 7.1) and the newest; the ones in between are dropped and simply have
// to claim the seat again.
function withToken(tokens: readonly string[], token: string): string[] {
  const all = [...tokens, token];
  return all.length <= SEAT_TOKENS_MAX ? all : [all[0], ...all.slice(-(SEAT_TOKENS_MAX - 1))];
}

// The player leaves the room; if they were host, the first remaining player hosts.
function without(state: RoomState, playerId: string): RoomState {
  const players = state.players.filter((p) => p.id !== playerId);
  const hostId = state.hostId === playerId ? (players[0]?.id ?? null) : state.hostId;
  return withRoster(state, players, hostId);
}

function dealRound(players: number, decks: number, levels: number[], dealer: number | null, rng: () => number): RoundState {
  return startRound({ math: tableMath(players, decks), levels, dealer, deck: shuffle(buildDeck(decks), rng) });
}

// The room around a round the engine just moved on: the declaration window's
// deadline, and at the round's end the new levels and the next phase.
function afterStep(state: RoomState, round: RoundState, events: GameEvent[], now: number, declared: boolean): { state: RoomState; events: GameEvent[] } {
  let next: RoomState = { ...state, round };
  if (declared && round.phase === 'declaring') next.declareEndsAt = now + SPEEDS[state.settings.speed].windowMs;
  if (round.phase === 'burying') next.declareEndsAt = null;
  if (round.phase !== 'done' || round.result === null) return { state: next, events };

  const result = round.result;
  next = { ...next, players: next.players.map((p, seat) => ({ ...p, level: result.levelsAfter[seat] })), dealTickAt: null, declareEndsAt: null };
  if (result.passedA.length === 0) return { state: { ...next, phase: 'roundEnd' }, events };
  const winners = result.passedA.slice();
  return { state: { ...next, phase: 'gameOver', winners }, events: [...events, { type: 'gameOver', winners: winners.slice() }] };
}

function runEngine(round: RoundState, seat: number, intent: Extract<Parsed, { t: 'declare' | 'pass' | 'bury' | 'call' | 'play' }>): Step {
  switch (intent.t) {
    case 'declare':
      return declare(round, seat, intent.cards);
    case 'pass':
      return pass(round, seat);
    case 'bury':
      return bury(round, seat, intent.cards);
    case 'call':
      return call(round, seat, intent.calls);
    case 'play':
      return play(round, seat, intent.cards);
  }
}

// ---------------------------------------------------------------------------
// Intents

type Result = { ok: true; state: RoomState; events: GameEvent[] } | { ok: false; error: RoomError };

const yes = (state: RoomState, events: GameEvent[] = []): Result => ({ ok: true, state, events });
const no = (error: RoomError): Result => ({ ok: false, error });

function handle(state: RoomState, intent: Exclude<Parsed, { t: 'hello' }>, token: string, env: Env): Result {
  const me = holderOf(state, token);
  const hostError = (): RoomError | null => (me === null ? 'not-seated' : state.hostId !== me.id ? 'not-host' : null);
  const find = (playerId: string) => state.players.find((p) => p.id === playerId) ?? null;

  switch (intent.t) {
    case 'join': {
      if (me !== null) return no('already-seated');
      if (state.phase !== 'lobby') return no('game-started');
      if (state.players.length >= MAX_PLAYERS) return no('room-full');
      const name = cleanName(intent.name);
      if (name === '') return no('name-empty');
      if (state.players.some((p) => sameName(p.name, name))) return no('name-taken');
      const player: PlayerRec = { id: env.newId(), name, tokens: [token], level: FIRST_LEVEL };
      return yes(withRoster(state, [...state.players, player], state.hostId ?? player.id), [{ type: 'joined', playerId: player.id }]);
    }

    case 'claim': {
      if (me !== null) return no('already-seated');
      const target = find(intent.playerId);
      if (target === null) return no('no-such-player');
      if (env.online.has(target.id)) return no('seat-online');
      const players = state.players.map((p) => (p.id === target.id ? { ...p, tokens: withToken(p.tokens, token) } : p));
      const notices = [...state.notices, { seq: state.seq + 1, type: 'claimed' as const, playerId: target.id }].slice(-NOTICES_MAX);
      return yes({ ...state, players, notices }, [{ type: 'claimed', playerId: target.id }]);
    }

    case 'leave': {
      if (me === null) return no('not-seated');
      if (state.phase !== 'lobby') return no('wrong-phase');
      return yes(without(state, me.id), [{ type: 'left', playerId: me.id }]);
    }

    case 'remove': {
      const error = hostError();
      if (error !== null) return no(error);
      if (state.phase !== 'lobby') return no('wrong-phase');
      const target = find(intent.playerId);
      if (target === null) return no('no-such-player');
      return yes(without(state, target.id), [{ type: 'left', playerId: target.id }]);
    }

    case 'settings': {
      const error = hostError();
      if (error !== null) return no(error);
      let settings = state.settings;
      if (intent.decks !== undefined) {
        if (state.phase !== 'lobby') return no('wrong-phase');
        if (intent.decks !== 'auto' && !lobbyDecks(state.players.length).includes(intent.decks)) return no('bad-setting');
        settings = { ...settings, decks: intent.decks };
      }
      if (intent.speed !== undefined) {
        if (state.phase !== 'lobby' && state.phase !== 'roundEnd') return no('wrong-phase');
        if (!isSpeed(intent.speed)) return no('bad-setting');
        settings = { ...settings, speed: intent.speed };
      }
      if (settings.decks === state.settings.decks && settings.speed === state.settings.speed) return yes(state);
      return yes({ ...state, settings });
    }

    case 'reorder': {
      const error = hostError();
      if (error !== null) return no(error);
      if (state.phase !== 'lobby') return no('wrong-phase');
      const { order } = intent;
      const ids = new Set(state.players.map((p) => p.id));
      if (order.length !== ids.size || new Set(order).size !== order.length || !order.every((id) => ids.has(id))) return no('bad-order');
      const players = order.map((id) => find(id)!);
      if (players.every((p, i) => p === state.players[i])) return yes(state);
      return yes({ ...state, players });
    }

    case 'start': {
      const error = hostError();
      if (error !== null) return no(error);
      if (state.phase !== 'lobby') return no('wrong-phase');
      const n = state.players.length;
      if (n < MIN_PLAYERS) return no('too-few-players');
      const decks = resolveDecks(state.settings.decks, n);
      const players = state.players.map((p) => ({ ...p, level: FIRST_LEVEL }));
      const round = dealRound(n, decks, players.map((p) => p.level), null, env.rng);
      return yes(
        {
          ...state,
          players,
          phase: 'round',
          decks,
          roundNumber: 1,
          round,
          winners: null,
          dealTickAt: env.now + SPEEDS[state.settings.speed].tickMs,
          declareEndsAt: null,
        },
        [{ type: 'started' }],
      );
    }

    case 'declare':
    case 'pass':
    case 'bury':
    case 'call':
    case 'play': {
      if (me === null) return no('not-seated');
      if (state.phase !== 'round' || state.round === null) return no('wrong-phase');
      // The declaration window has closed once its deadline has come, whether
      // or not tick() has run yet (rules 6.3): no more declarations or passes.
      if ((intent.t === 'declare' || intent.t === 'pass') && state.declareEndsAt !== null && env.now >= state.declareEndsAt) return no('wrong-phase');
      const seat = seatOf(state, me.id);
      // A seat that has already passed passing again (a double tap) is accepted
      // and changes nothing: the engine would hand back an equal but new round.
      if (intent.t === 'pass' && state.round.phase === 'declaring' && state.round.passed[seat]) return yes(state);
      const step = runEngine(state.round, seat, intent);
      if (!step.ok) return no(step.error);
      const after = afterStep(state, step.state, step.events, env.now, intent.t === 'declare');
      return yes(after.state, after.events);
    }

    case 'nextRound': {
      const error = hostError();
      if (error !== null) return no(error);
      if (state.phase !== 'roundEnd' || state.round === null || state.round.result === null || state.decks === null) return no('wrong-phase');
      const levels = state.players.map((p) => p.level);
      const round = dealRound(state.players.length, state.decks, levels, state.round.result.nextDealer, env.rng);
      return yes({
        ...state,
        phase: 'round',
        roundNumber: state.roundNumber + 1,
        round,
        dealTickAt: env.now + SPEEDS[state.settings.speed].tickMs,
        declareEndsAt: null,
      });
    }

    case 'newGame': {
      const error = hostError();
      if (error !== null) return no(error);
      if (state.phase !== 'gameOver') return no('wrong-phase');
      return yes({
        ...state,
        players: state.players.map((p) => ({ ...p, level: FIRST_LEVEL })),
        phase: 'lobby',
        decks: null,
        roundNumber: 0,
        round: null,
        winners: null,
        dealTickAt: null,
        declareEndsAt: null,
      });
    }
  }
}

// One intent from one connection. A refused intent returns the very same state
// with `error` set; an accepted one that changes the state bumps `seq` and sets
// `lastActiveAt`. `hello` only identifies the connection. Every other intent
// needs a hello first (`bad-message`) and acts for the seat whose player holds
// the connection's token; the returned `conn` says who that is now.
export function applyIntent(state: RoomState, conn: Conn, intent: Intent, env: Env): Outcome {
  const parsed = parseIntent(intent);
  const refuse = (error: RoomError, c: Conn): Outcome => ({ state, conn: c, events: [], error, changed: false });

  if (parsed === null) return refuse('bad-message', conn.token === null ? { token: null, playerId: null } : connFor(state, conn.token));
  if (parsed.t === 'hello') return { state, conn: connFor(state, parsed.token), events: [], error: null, changed: false };
  if (conn.token === null) return refuse('bad-message', { token: null, playerId: null });

  const result = handle(state, parsed, conn.token, env);
  if (!result.ok) return refuse(result.error, connFor(state, conn.token));
  if (result.state === state) return { state, conn: connFor(state, conn.token), events: [], error: null, changed: false };
  const next: RoomState = { ...result.state, seq: state.seq + 1, lastActiveAt: env.now };
  return { state: next, conn: connFor(next, conn.token), events: result.events, error: null, changed: true };
}

// The clock. In a round: every card due by `now` is dealt (one `dealt` event
// each), and when the last is dealt the declaration window opens for
// windowMs from now; a window whose deadline has come is closed. Nothing else
// is due, or a second call with the same `now`, changes nothing.
export function tick(state: RoomState, env: { now: number; rng: () => number }): { state: RoomState; events: GameEvent[]; changed: boolean } {
  const unchanged = { state, events: [], changed: false };
  if (state.phase !== 'round' || state.round === null) return unchanged;
  const { now } = env;
  const { tickMs, windowMs } = SPEEDS[state.settings.speed];
  let next = state;
  let events: GameEvent[] = [];

  let round = state.round;
  let { dealTickAt, declareEndsAt } = state;
  while (round.phase === 'dealing' && dealTickAt !== null && now >= dealTickAt) {
    round = dealOne(round);
    events.push({ type: 'dealt' });
    dealTickAt += tickMs;
    if (round.phase !== 'dealing') {
      dealTickAt = null;
      declareEndsAt = now + windowMs;
    }
  }
  if (events.length > 0) next = { ...next, round, dealTickAt, declareEndsAt };

  if (round.phase === 'declaring' && declareEndsAt !== null && now >= declareEndsAt) {
    const step = closeDeclarations(round);
    if (step.ok) {
      const after = afterStep(next, step.state, [...events, ...step.events], now, false);
      next = after.state;
      events = after.events;
    }
  }

  if (next === state) return unchanged;
  return { state: { ...next, seq: state.seq + 1, lastActiveAt: now }, events, changed: true };
}

// When the room next needs tick(): the next card while dealing, the end of the
// declaration window while it is open, otherwise never (null).
export function nextWake(state: RoomState): number | null {
  if (state.phase !== 'round' || state.round === null) return null;
  if (state.round.phase === 'dealing') return state.dealTickAt;
  if (state.round.phase === 'declaring') return state.declareEndsAt;
  return null;
}

// When the room may be deleted: ROOM_TTL_MS after its last change, or
// EMPTY_ROOM_TTL_MS after it while nobody sits in it.
export function expiresAt(state: RoomState): number {
  return state.lastActiveAt + (state.players.length === 0 ? EMPTY_ROOM_TTL_MS : ROOM_TTL_MS);
}
