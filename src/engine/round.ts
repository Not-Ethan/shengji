// One round, from the deal to the score (docs/rules.md section 5), tying the
// other engine modules together.
//
//   dealing     one card per seat per tick (5.2); declarations are open (6.1)
//   declaring   the window after the deal: declare, or pass; closes on all-pass
//               or when the room's timer calls closeDeclarations (6.3)
//   burying     the dealer has taken the kitty and buries as many cards (5.3)
//   calling     the dealer makes the friend calls (10.1)
//   playing     tricks, the dealer leading the first (sections 9 and 10.2)
//   done        every hand is empty and the round is scored (section 11)
//
// Every function returns a new state and never changes the one it is given.
// States are plain data: they survive JSON.parse(JSON.stringify(state)).

import { pointsOf, removeCards } from './cards';
import type { CardId, Kind } from './cards';
import { checkDeclare, declarationTrump, flipKitty } from './declare';
import type { Declaration, DeclareError } from './declare';
import { checkFollow } from './follow';
import type { FollowError } from './follow';
import { applyPlay, checkCalls, startCalls } from './friends';
import type { Call, CallError, CallState } from './friends';
import type { Ctx, Trump } from './order';
import { scoreRound } from './scoring';
import type { RoundResult } from './scoring';
import type { TableMath } from './table';
import { resolveLead } from './throw';
import type { FailedThrow } from './throw';
import { trickWinner } from './trick';
import type { Play } from './trick';
import type { Unit } from './units';

const LOWEST_LEVEL = 2;
const HIGHEST_LEVEL = 14; // A

// First round with nobody declaring: the player in seat 1 (index 0) deals (5.1).
const DEFAULT_FIRST_DEALER = 0;

export type RoundPhase = 'dealing' | 'declaring' | 'burying' | 'calling' | 'playing' | 'done';

export interface TrickState {
  leadSeat: number;
  units: Unit[]; // the lead's units: a standing throw's chosen split, or a failed throw's forced unit
  plays: Play[]; // in play order; plays[0] is the lead, as actually played
  failedThrow: FailedThrow | null;
}

export interface FinishedTrick extends TrickState {
  winner: number;
  points: number;
}

export interface RoundState {
  math: TableMath;
  levels: number[]; // every seat's level when the round began
  firstRound: boolean; // true when the round began without a dealer
  dealer: number | null;
  level: number; // the level rank
  phase: RoundPhase;
  stock: CardId[]; // the N*H cards being dealt, in deal order: tick t gives stock[t*N + seat] to seat
  dealt: number; // ticks dealt so far (cards each player holds during the deal)
  hands: CardId[][];
  kitty: CardId[]; // before the dealer takes it: the K set-aside cards. after burying: the buried cards
  kittyRevealed: CardId[]; // cards turned up under rules 6.4
  kittyTaken: CardId[]; // ids the dealer received from the kitty (to mark them while burying)
  declarations: Declaration[]; // history; the last one stands
  passed: boolean[];
  trump: Trump | null; // null until fixed
  calls: CallState[];
  friends: number[];
  piles: number[];
  turn: number | null;
  trick: TrickState | null; // the trick in progress
  lastTrick: FinishedTrick | null;
  tricksPlayed: number;
  result: RoundResult | null;
}

export type RoundEvent =
  | { type: 'declared'; seat: number; kind: Kind; count: number }
  | { type: 'trumpFixed'; trump: Trump; dealer: number; flipped: boolean }
  | { type: 'buried'; seat: number }
  | { type: 'called' }
  | { type: 'played'; seat: number }
  | { type: 'throwFailed'; seat: number; beatenBy: number }
  | { type: 'friend'; seat: number; call: number }
  | { type: 'trickWon'; seat: number; points: number }
  | { type: 'roundEnd' };

export type RoundError =
  | 'wrong-phase'
  | 'not-your-turn'
  | 'not-dealer'
  | 'bad-seat'
  | 'wrong-count'
  | 'not-in-hand'
  | 'empty'
  | 'mixed-groups'
  | DeclareError
  | CallError
  | FollowError;

export type Step = { ok: true; state: RoundState; events: RoundEvent[] } | { ok: false; error: RoundError };

function ok(state: RoundState, events: RoundEvent[]): Step {
  return { ok: true, state, events };
}

function fail(error: RoundError): Step {
  return { ok: false, error };
}

function isSeat(seat: number, players: number): boolean {
  return Number.isInteger(seat) && seat >= 0 && seat < players;
}

// Every id is in the hand, and none is given twice.
function distinctAndHeld(cards: readonly CardId[], hand: readonly CardId[]): boolean {
  const held = new Set(hand);
  const seen = new Set<CardId>();
  for (const id of cards) {
    if (!held.has(id) || seen.has(id)) return false;
    seen.add(id);
  }
  return true;
}

function standingOf(state: RoundState): Declaration | null {
  return state.declarations.length > 0 ? state.declarations[state.declarations.length - 1] : null;
}

// `deck` is the whole shuffled deck: the first N*H cards are dealt, the rest
// are the kitty. In a first round (no dealer yet) every level is the same, so
// the level rank is seat 0's.
export function startRound(input: {
  math: TableMath;
  levels: readonly number[];
  dealer: number | null;
  deck: readonly CardId[];
}): RoundState {
  const { math, levels, dealer, deck } = input;
  const n = math.players;
  if (levels.length !== n) throw new RangeError(`levels must have one entry per seat (${n}), got ${levels.length}`);
  for (const level of levels) {
    if (!Number.isInteger(level) || level < LOWEST_LEVEL || level > HIGHEST_LEVEL) {
      throw new RangeError(`levels must be integers ${LOWEST_LEVEL}..${HIGHEST_LEVEL}, got ${level}`);
    }
  }
  if (dealer !== null && !isSeat(dealer, n)) throw new RangeError(`dealer must be null or a seat 0..${n - 1}, got ${dealer}`);
  if (deck.length !== math.totalCards) throw new RangeError(`the deck must hold ${math.totalCards} cards, got ${deck.length}`);
  const seen = new Array<boolean>(math.totalCards).fill(false);
  for (const id of deck) {
    if (!Number.isInteger(id) || id < 0 || id >= math.totalCards || seen[id]) {
      throw new RangeError(`the deck must hold every card id 0..${math.totalCards - 1} once; ${id} is wrong`);
    }
    seen[id] = true;
  }

  const dealtCards = n * math.hand;
  return {
    math: { ...math },
    levels: levels.slice(),
    firstRound: dealer === null,
    dealer,
    level: levels[dealer ?? 0],
    phase: 'dealing',
    stock: deck.slice(0, dealtCards),
    dealt: 0,
    hands: Array.from({ length: n }, () => []),
    kitty: deck.slice(dealtCards),
    kittyRevealed: [],
    kittyTaken: [],
    declarations: [],
    passed: new Array<boolean>(n).fill(false),
    trump: null,
    calls: [],
    friends: [],
    piles: new Array<number>(n).fill(0),
    turn: null,
    trick: null,
    lastTrick: null,
    tricksPlayed: 0,
    result: null,
  };
}

// One tick of the deal: every seat receives its next card at once. The last
// tick opens the declaration window. In any other phase nothing changes.
export function dealOne(state: RoundState): RoundState {
  if (state.phase !== 'dealing') return state;
  const n = state.math.players;
  const tick = state.dealt;
  const hands = state.hands.map((hand, seat) => [...hand, state.stock[tick * n + seat]]);
  const dealt = tick + 1;
  return { ...state, hands, dealt, phase: dealt >= state.math.hand ? 'declaring' : 'dealing' };
}

// A declaration (6.1, 6.2) from the cards the seat holds right now, during the
// deal or in the window after it. It clears every pass (6.3).
export function declare(state: RoundState, seat: number, cards: readonly CardId[]): Step {
  if (state.phase !== 'dealing' && state.phase !== 'declaring') return fail('wrong-phase');
  if (!isSeat(seat, state.math.players)) return fail('bad-seat');
  const checked = checkDeclare(standingOf(state), seat, cards, state.hands[seat], state.level);
  if (!checked.ok) return fail(checked.error);
  const { kind, count } = checked.declaration;
  return ok(
    { ...state, declarations: [...state.declarations, checked.declaration], passed: state.passed.map(() => false) },
    [{ type: 'declared', seat, kind, count }],
  );
}

// The seat is done declaring. When every seat has passed the window closes.
export function pass(state: RoundState, seat: number): Step {
  if (state.phase !== 'declaring') return fail('wrong-phase');
  if (!isSeat(seat, state.math.players)) return fail('bad-seat');
  const passed = state.passed.map((p, s) => p || s === seat);
  const next = { ...state, passed };
  return passed.every(Boolean) ? close(next) : ok(next, []);
}

// The window closes (on all-pass, or when the room's timer runs out).
export function closeDeclarations(state: RoundState): Step {
  if (state.phase !== 'declaring') return fail('wrong-phase');
  return close(state);
}

// 6.3, 6.4 and 5.3: fix the trump (and, in a first round, the dealer), then
// the dealer takes the kitty into their hand.
function close(state: RoundState): Step {
  const standing = standingOf(state);
  let trump: Trump;
  let kittyRevealed: CardId[] = [];
  if (standing !== null) {
    trump = declarationTrump(standing);
  } else {
    const flipped = flipKitty(state.kitty, state.level);
    trump = flipped.trump;
    kittyRevealed = flipped.revealed;
  }
  // A later round already has its dealer; a first round's is the standing declarer, or seat 0.
  const dealer = state.dealer ?? (standing !== null ? standing.seat : DEFAULT_FIRST_DEALER);
  const hands = state.hands.map((hand, seat) => (seat === dealer ? [...hand, ...state.kitty] : hand));
  return ok(
    { ...state, phase: 'burying', trump, dealer, hands, kittyRevealed, kittyTaken: state.kitty.slice(), kitty: [] },
    [{ type: 'trumpFixed', trump, dealer, flipped: standing === null }],
  );
}

// 5.3: the dealer buries exactly K cards of their choice from their hand.
export function bury(state: RoundState, seat: number, cards: readonly CardId[]): Step {
  if (state.phase !== 'burying') return fail('wrong-phase');
  if (!isSeat(seat, state.math.players)) return fail('bad-seat');
  if (seat !== state.dealer) return fail('not-dealer');
  if (cards.length !== state.math.kitty) return fail('wrong-count');
  if (!distinctAndHeld(cards, state.hands[seat])) return fail('not-in-hand');
  const hands = state.hands.map((hand, s) => (s === seat ? removeCards(hand, cards) : hand));
  return ok({ ...state, phase: 'calling', hands, kitty: cards.slice() }, [{ type: 'buried', seat }]);
}

// 10.1: the dealer's calls. "Dealer holds" is read from the hand after burying.
// The dealer then leads the first trick.
export function call(state: RoundState, seat: number, calls: readonly Call[]): Step {
  if (state.phase !== 'calling') return fail('wrong-phase');
  if (!isSeat(seat, state.math.players)) return fail('bad-seat');
  if (seat !== state.dealer) return fail('not-dealer');
  const checked = checkCalls(calls, state.math);
  if (!checked.ok) return fail(checked.error);
  return ok({ ...state, phase: 'playing', calls: startCalls(calls, state.hands[seat]), turn: seat }, [{ type: 'called' }]);
}

// One play to the trick in progress, by the seat whose turn it is.
//
// A lead is checked as a throw against every other hand (9.2): a failed throw
// plays only its forced unit, and the cards taken back stay in the hand. A
// follow must be legal against the lead's units (9.3, 9.4). The cards actually
// played may answer a call (10.2); a new friend's pile is thrown out (10.3).
// When every seat has played, the winner (9.5) takes the trick's points into
// their pile unless they are on the dealer's side, and leads next. After the
// last trick the round is scored with the number of cards led to it (11.1).
export function play(state: RoundState, seat: number, cards: readonly CardId[]): Step {
  if (state.phase !== 'playing') return fail('wrong-phase');
  const n = state.math.players;
  if (!isSeat(seat, n)) return fail('bad-seat');
  if (seat !== state.turn) return fail('not-your-turn');
  const hand = state.hands[seat];
  if (!distinctAndHeld(cards, hand)) return fail('not-in-hand');

  const ctx = ctxOf(state);
  const events: RoundEvent[] = [];
  let played: CardId[];
  let trick: TrickState;
  if (state.trick === null) {
    const lead = resolveLead(cards, seat, state.hands, ctx);
    if (!lead.ok) return fail(lead.error);
    played = lead.played;
    trick = { leadSeat: seat, units: lead.units, plays: [{ seat, cards: played }], failedThrow: lead.failedThrow };
    if (lead.failedThrow !== null) events.push({ type: 'throwFailed', seat, beatenBy: lead.failedThrow.beatenBy });
  } else {
    const followed = checkFollow(state.trick.units, hand, cards, ctx);
    if (!followed.ok) return fail(followed.error);
    played = cards.slice();
    trick = { ...state.trick, plays: [...state.trick.plays, { seat, cards: played }] };
  }
  events.push({ type: 'played', seat });

  const hands = state.hands.map((h, s) => (s === seat ? removeCards(h, played) : h));
  const dealer = state.dealer!; // fixed once the declaration window closed
  const answer = applyPlay(state.calls, { seat, played, dealer, friends: state.friends, handsAfter: hands });
  let friends = state.friends;
  let piles = state.piles;
  if (answer.answered !== null) {
    friends = [...friends, seat];
    piles = piles.map((p, s) => (s === seat ? 0 : p));
    events.push({ type: 'friend', seat, call: answer.answered });
  }
  const next: RoundState = { ...state, hands, calls: answer.calls, friends, piles, trick };

  if (trick.plays.length < n) return ok({ ...next, turn: (seat + 1) % n }, events);

  const winner = trickWinner(trick.units, trick.plays, ctx);
  const points = pointsOf(trick.plays.flatMap((p) => p.cards));
  if (!isDealerSide(next, winner)) piles = piles.map((p, s) => (s === winner ? p + points : p));
  const finished: RoundState = {
    ...next,
    piles,
    trick: null,
    lastTrick: { ...trick, winner, points },
    tricksPlayed: state.tricksPlayed + 1,
  };
  events.push({ type: 'trickWon', seat: winner, points });

  if (!hands.every((h) => h.length === 0)) return ok({ ...finished, turn: winner }, events);

  const result = scoreRound({
    math: state.math,
    levels: state.levels,
    dealer,
    friends,
    piles,
    kitty: state.kitty,
    lastTrickWinner: winner,
    lastLeadCount: trick.plays[0].cards.length,
  });
  events.push({ type: 'roundEnd' });
  return ok({ ...finished, phase: 'done', turn: null, result }, events);
}

// The card order in force: the level rank, and the fixed trump, or while
// declarations are open the standing declaration's trump, or no-trump.
export function ctxOf(state: RoundState): Ctx {
  const standing = standingOf(state);
  return { level: state.level, trump: state.trump ?? (standing !== null ? declarationTrump(standing) : 'NT') };
}

// The dealer and every revealed friend.
export function isDealerSide(state: RoundState, seat: number): boolean {
  return seat === state.dealer || state.friends.includes(seat);
}

// The points the current attackers have captured so far.
export function caught(state: RoundState): number {
  let total = 0;
  state.piles.forEach((pile, seat) => {
    if (!isDealerSide(state, seat)) total += pile;
  });
  return total;
}
