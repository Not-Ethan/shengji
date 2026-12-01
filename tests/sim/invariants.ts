// The driver for the whole-round simulations: random legal bots (src/engine/bot.ts)
// play rounds and games through the round state machine, and every invariant
// below is checked after every step. A broken invariant throws an Error that
// names the table, the seed label, the step and what went wrong.
//
//   1. Card conservation: hands + undealt stock + kitty + the trick in progress
//      + every finished trick are exactly the deck, no id twice.
//   2. Every bot move is accepted, and a bot's follow passes checkFollow first.
//   3. While playing, all hands have the same size at the start of each trick.
//   4. A failed throw leaves the leader holding the cards they took back.
//   5. At the end the points add up (rules 10.3, 11), the result agrees with
//      the piles and the kitty, and the sides are well formed.
//   6. The state survives JSON.parse(JSON.stringify(state)) unchanged.
//   7. No engine call changes its input state, nor the cards or calls it is
//      given (play, bury, declare, call), and none takes longer than LIMIT_MS
//      (the slowest call is recorded in the stats).
//   8. resolveLead and followRequirement, called on their own for every lead
//      and every follow, agree with what play did, and none takes longer than
//      LEAD_FOLLOW_LIMIT_MS (the slowest of each is recorded in the stats).
//
// A failed throw's forced unit is compared with referenceForced, rules 9.2
// worked out from the text. Between trumping plays (9.5) the first one with the
// highest key wins: a later one only with a higher key, never with an equal one.
//
// Plus the rules worked out again here, apart from the engine module that
// decides them, wherever that is cheap: unit order and the canonical split
// (8.1); "beaten", the standing split of small throws over every split, and the
// forced unit and named player of a failed throw (9.2); the winner of one-unit
// tricks and of tricks led as small throws (9.5); which call each play answers
// (10.2); a declaration's strength (6.2) and the kitty flip (6.4); the result,
// levels and next dealer (11). And moves that must be refused are tried at every
// step (out of turn, wrong count, not following, keeping back a card of the led
// group, not playing an owed set, mixed leads, wrong phase, not the dealer, …):
// the bots only make legal moves, so this is what checks that the engine says no.

import {
  asSingleUnit,
  botBury,
  botCalls,
  botDeclare,
  botPlay,
  botViewOf,
  bestMatch,
  buildDeck,
  bury,
  call,
  candidateUnits,
  canonicalSplit,
  cardsInGroup,
  checkFollow,
  closeDeclarations,
  ctxOf,
  dealOne,
  declarationTrump,
  declare,
  countByKind,
  followRequirement,
  formatCards,
  groupOf,
  holdsBeater,
  isDealerSide,
  kindOf,
  pass,
  play,
  pointsOf,
  positionOf,
  removeCards,
  resolveLead,
  sameShape,
  shuffle,
  singleGroup,
  startRound,
  suitOfKind,
  SUITS,
  tableMath,
  unitSize,
} from '../../src/engine/index';
import type { Call, CardId, Ctx, FollowReq, LeadResult, Play, RoundError, RoundEvent, RoundState, Step, TableMath, Unit } from '../../src/engine/index';

// No single engine call may take longer than this (plan Task 12).
export const LIMIT_MS = 250;
// No resolveLead or followRequirement call may take longer than this (plan Task 20d).
export const LEAD_FOLLOW_LIMIT_MS = 1000;

// How often a seat is asked whether it declares after each tick of the deal.
const ASK_DURING_DEAL = 0.01;
// How often the room's declaration timer runs out before everyone has passed.
const TIMER_RUNS_OUT = 0.08;
// Throws of at most this many cards are also checked by an exhaustive search.
const EXHAUSTIVE_THROW = 6;
// A throw that stands in a split other than the canonical one is checked by
// the exhaustive search up to this many cards (such throws are few, and they
// are the ones a wrong split order would get wrong).
const EXHAUSTIVE_NON_CANONICAL = 9;

export interface SimStats {
  rounds: number;
  steps: number;
  standingThrows: number;
  nonCanonicalThrows: number;
  failedThrows: number;
  tractorLeads: number;
  trumpingWins: number;
  friendsRevealed: number;
  friendWinsOwnTrick: number;
  lastCallsAnswered: number;
  multiCopyCallsAnswered: number;
  unansweredCalls: number;
  kittyBonuses: number;
  flips: number;
  firstRoundFlips: number;
  overrides: number;
  timerCloses: number;
  noTrumpRounds: number;
  attackerWins: number;
  refusals: number;
  throwFollowsOwingStructure: number; // follows to a standing throw by a player who owed a pair or more (9.4)
  throwsTrumped: number; // standing throws won by a matching trumping play (9.5)
  overtrumps: number; // tricks a later trumping play took from an earlier one with a higher key
  trumpTies: number; // later trumping plays only equal to the best one before them, so not ahead of it
  slowest: { ms: number; what: string };
  slowestLead: { ms: number; what: string }; // resolveLead
  slowestFollow: { ms: number; what: string }; // followRequirement
}

export function newStats(): SimStats {
  return {
    rounds: 0,
    steps: 0,
    standingThrows: 0,
    nonCanonicalThrows: 0,
    failedThrows: 0,
    tractorLeads: 0,
    trumpingWins: 0,
    friendsRevealed: 0,
    friendWinsOwnTrick: 0,
    lastCallsAnswered: 0,
    multiCopyCallsAnswered: 0,
    unansweredCalls: 0,
    kittyBonuses: 0,
    flips: 0,
    firstRoundFlips: 0,
    overrides: 0,
    timerCloses: 0,
    noTrumpRounds: 0,
    attackerWins: 0,
    refusals: 0,
    throwFollowsOwingStructure: 0,
    throwsTrumped: 0,
    overtrumps: 0,
    trumpTies: 0,
    slowest: { ms: 0, what: '' },
    slowestLead: { ms: 0, what: '' },
    slowestFollow: { ms: 0, what: '' },
  };
}

// Chooses the cards for the seat whose turn it is to play. It may read the
// whole state (a simulation may look at every hand); it must not change it.
export type SimPlayer = (state: RoundState, seat: number, rng: () => number) => CardId[];

export interface SimOptions {
  stats?: SimStats;
  label?: string;
  play?: SimPlayer; // the player for every seat during the tricks; the engine's botPlay when absent
  deck?: readonly CardId[]; // the deck to deal (a stacked one); a deck shuffled with `rng` when absent. One round only: playGame ignores it
}

// What the driver remembers about the round beyond the state itself.
interface Track {
  label: string;
  math: TableMath;
  stats: SimStats;
  step: number;
  finished: CardId[]; // the cards of every finished trick
  won: number[]; // trick points won by each seat, whichever side they ended on
  occurrences: number[]; // per call: occurrences of its card played by eligible players so far
  model: CallModel; // rules 10.2 worked out again, call by call
  tricks: number;
}

// Rules 10.2 read from the text, kept apart from the engine's friends module.
// The calls on one card with one number played together share one count of
// occurrences: each wants a different occurrence of that one sequence. A play
// by an eligible player answers the first call, in the dealer's order, whose
// occurrence the count reaches or passes with this play (for "last": the play
// holds a copy and no copy is left outside the dealer). A play that answers
// nothing adds its occurrences to every count. A play that answers a call adds
// to that call's count only its occurrences up to and including the answering
// one, and nothing to the count of any other card or number together.
interface CallModel {
  counts: Record<string, number>; // "kind x together" -> occurrences counted
  friend: (number | null)[]; // per call
}

const callKey = (c: { kind: number; together: number }) => `${c.kind}x${c.together}`;

function modelAnswer(model: CallModel, calls: readonly Call[], seat: number, played: readonly CardId[], dealer: number,
  friendsBefore: readonly number[], handsAfter: readonly (readonly CardId[])[]): number | null {
  if (seat === dealer || friendsBefore.includes(seat)) return null;
  const copies = (kind: number, cards: readonly CardId[]) => cards.filter((id) => kindOf(id) === kind).length;
  const occ = (c: Call) => Math.floor(copies(c.kind, played) / c.together);
  let answered: number | null = null;
  for (let i = 0; i < calls.length && answered === null; i++) {
    const c = calls[i];
    if (model.friend[i] !== null) continue;
    if (c.occurrence === 'last') {
      if (copies(c.kind, played) > 0 && handsAfter.every((hand, x) => x === dealer || copies(c.kind, hand) === 0)) answered = i;
    } else if (occ(c) > 0 && (model.counts[callKey(c)] ?? 0) + occ(c) >= c.occurrence) {
      answered = i;
    }
  }
  if (answered === null) {
    const seen = new Set<string>();
    for (const c of calls) {
      if (seen.has(callKey(c))) continue;
      seen.add(callKey(c));
      model.counts[callKey(c)] = (model.counts[callKey(c)] ?? 0) + occ(c);
    }
    return null;
  }
  const a = calls[answered];
  const before = model.counts[callKey(a)] ?? 0;
  // A call whose occurrence was already passed is answered by this play's first one.
  model.counts[callKey(a)] = before + (a.occurrence === 'last' ? occ(a) : Math.max(1, a.occurrence - before));
  model.friend[answered] = seat;
  return answered;
}

class SimError extends Error {}

function fail(t: Track, message: string): never {
  throw new SimError(`${t.label} (N=${t.math.players} D=${t.math.decks}) step ${t.step}: ${message}`);
}

function check(t: Track, condition: boolean, message: () => string): void {
  if (!condition) fail(t, message());
}

const show = (cards: readonly CardId[]): string => `[${formatCards(cards)}]`;
const sortedIds = (cards: readonly CardId[]): string => [...cards].sort((a, b) => a - b).join(',');
const sum = (values: readonly number[]): number => values.reduce((a, b) => a + b, 0);

// ---------------------------------------------------------------------------
// Invariant 6: JSON.parse(JSON.stringify(x)) is x. Returns the first path where
// the round trip differs (an undefined field, NaN, -0, a Map, a class instance,
// a hole in an array), or null.

function jsonDiff(a: unknown, b: unknown, path: string): string | null {
  if (typeof a !== typeof b) return path;
  if (typeof a === 'number') return Object.is(a, b) ? null : path;
  if (a === null || b === null || typeof a !== 'object') return a === b ? null : path;
  if (Object.getPrototypeOf(a) !== Object.getPrototypeOf(b)) return path;
  if (Array.isArray(a)) {
    const other = b as unknown[];
    if (a.length !== other.length) return path;
    for (let i = 0; i < a.length; i++) {
      const d = jsonDiff(a[i], other[i], `${path}[${i}]`);
      if (d) return d;
    }
    return null;
  }
  const x = a as Record<string, unknown>;
  const y = b as Record<string, unknown>;
  const keys = Object.keys(x);
  if (keys.length !== Object.keys(y).length) return path;
  for (const key of keys) {
    if (!Object.prototype.hasOwnProperty.call(y, key)) return `${path}.${key}`;
    const d = jsonDiff(x[key], y[key], `${path}.${key}`);
    if (d) return d;
  }
  return null;
}

// ---------------------------------------------------------------------------
// Checks after every step

function checkState(t: Track, s: RoundState): void {
  const n = t.math.players;
  const diff = jsonDiff(s, JSON.parse(JSON.stringify(s)), 'state');
  check(t, diff === null, () => `the state does not survive a JSON round trip at ${diff}`);

  // 1. Card conservation.
  const seen = new Uint8Array(t.math.totalCards);
  let count = 0;
  const add = (ids: readonly CardId[], where: string) => {
    for (const id of ids) {
      check(t, Number.isInteger(id) && id >= 0 && id < t.math.totalCards, () => `${where} holds a bad card id ${id}`);
      check(t, seen[id] === 0, () => `card ${id} (${formatCards([id])}) is in two places, one of them ${where}`);
      seen[id] = 1;
      count++;
    }
  };
  s.hands.forEach((hand, seat) => add(hand, `seat ${seat}'s hand`));
  add(s.stock.slice(s.dealt * n), 'the undealt stock');
  add(s.kitty, 'the kitty');
  if (s.trick) for (const p of s.trick.plays) add(p.cards, 'the trick in progress');
  add(t.finished, 'the finished tricks');
  // A trick this step just finished is not yet in t.finished: it is the last trick.
  check(t, s.tricksPlayed === t.tricks || s.tricksPlayed === t.tricks + 1, () => `tricksPlayed jumped to ${s.tricksPlayed}`);
  if (s.tricksPlayed === t.tricks + 1) {
    check(t, s.lastTrick !== null, () => 'a trick finished without being stored');
    for (const p of s.lastTrick!.plays) add(p.cards, 'the trick just finished');
  }
  check(t, count === t.math.totalCards, () => `${count} cards accounted for, the deck has ${t.math.totalCards}`);

  check(t, s.hands.length === n && s.piles.length === n && s.passed.length === n, () => 'per-seat arrays have the wrong length');
  check(t, s.piles.every((p) => Number.isInteger(p) && p >= 0), () => `piles ${s.piles}`);

  // The sides: friends are distinct seats, never the dealer, one per answered call.
  if (s.dealer !== null) {
    check(t, new Set(s.friends).size === s.friends.length, () => `friends repeat: ${s.friends}`);
    check(t, s.friends.length <= t.math.friends, () => `${s.friends.length} friends, at most ${t.math.friends}`);
    check(t, !s.friends.includes(s.dealer), () => `the dealer ${s.dealer} is also a friend`);
    const answered = s.calls.filter((c) => c.friend !== null).map((c) => c.friend!);
    check(t, sortedIds(answered) === sortedIds(s.friends), () => `calls answered by ${answered}, friends ${s.friends}`);
  }

  if (s.phase === 'playing') {
    check(t, s.turn !== null && s.turn >= 0 && s.turn < n, () => `turn ${s.turn}`);
    if (s.trick === null) {
      // 3. Hands have the same size at the start of each trick.
      const sizes = s.hands.map((h) => h.length);
      check(t, sizes.every((size) => size === sizes[0] && size > 0), () => `hand sizes at the start of a trick: ${sizes}`);
    } else {
      const expectedTurn = (s.trick.leadSeat + s.trick.plays.length) % n;
      check(t, s.turn === expectedTurn, () => `turn ${s.turn}, expected ${expectedTurn}`);
    }
  }
}

// Piles (rules 10.3): an attacker's pile is every point they won so far; the
// dealer and the friends hold none. Checked once the driver has counted the
// trick a play may have finished.
function checkPiles(t: Track, s: RoundState): void {
  for (let seat = 0; seat < t.math.players; seat++) {
    const expected = isDealerSide(s, seat) ? 0 : t.won[seat];
    check(t, s.piles[seat] === expected, () => `seat ${seat}'s pile is ${s.piles[seat]}, expected ${expected}`);
  }
}

// One engine call, timed (invariant 7): the slowest is recorded.
function timed(t: Track, what: () => string, run: () => Step): Step {
  const t0 = performance.now();
  const step = run();
  const ms = performance.now() - t0;
  if (ms > t.stats.slowest.ms) t.stats.slowest = { ms, what: `${t.label} (N=${t.math.players} D=${t.math.decks}): ${what()}` };
  check(t, ms <= LIMIT_MS, () => `${what()} took ${ms.toFixed(1)} ms (limit ${LIMIT_MS} ms)`);
  return step;
}

// resolveLead and followRequirement on their own (invariant 8): the slowest of
// each is recorded, and one over LEAD_FOLLOW_LIMIT_MS fails the run.
function timedPart<T>(t: Track, slot: 'slowestLead' | 'slowestFollow', what: () => string, run: () => T): T {
  const t0 = performance.now();
  const out = run();
  const ms = performance.now() - t0;
  if (ms > t.stats[slot].ms) t.stats[slot] = { ms, what: `${t.label} (N=${t.math.players} D=${t.math.decks}): ${what()}` };
  check(t, ms <= LEAD_FOLLOW_LIMIT_MS, () => `${what()} took ${ms.toFixed(1)} ms (limit ${LEAD_FOLLOW_LIMIT_MS} ms)`);
  return out;
}

// An engine call that must be refused with this error, leaving the state alone
// (the caller's snapshot comparison sees any change).
function refuse(t: Track, what: string, expected: RoundError, run: () => Step): void {
  const step = timed(t, () => `probe: ${what}`, run);
  check(t, !step.ok && step.error === expected, () => `${what} gave ${step.ok ? 'ok' : step.error}, expected ${expected}`);
  t.stats.refusals++;
}

// Runs one engine call: input unchanged (invariant 7), accepted (2), quick
// enough (7), and the state it returns checked. `input` is the cards or calls
// array the call is given, which must come back unchanged too.
function advance(t: Track, before: RoundState, snapshot: string, what: () => string, run: () => Step, input?: readonly unknown[]): { state: RoundState; events: RoundEvent[] } {
  const inputSnapshot = input === undefined ? '' : JSON.stringify(input);
  const step = timed(t, what, run);
  check(t, JSON.stringify(before) === snapshot, () => `${what()} changed the state it was given`);
  check(t, input === undefined || JSON.stringify(input) === inputSnapshot, () => `${what()} changed the array it was given, now ${JSON.stringify(input)}`);
  if (!step.ok) fail(t, `${what()} was refused: ${step.error}`);
  t.step++;
  t.stats.steps++;
  checkState(t, step.state);
  return { state: step.state, events: step.events };
}

// ---------------------------------------------------------------------------
// Exhaustive throw checks (rules 8.1, 9.2) for small throws

// Rules 8.1 unit order, written out again: more cards first, then the wider,
// then the higher top, then from the top down the earlier suit (♠ ♥ ♣ ♦ is
// kind order where off-suit level cards share a position). Negative when `a`
// is the larger.
function ruleOrder(a: Unit, b: Unit): number {
  const bySize = b.width * b.length - a.width * a.length;
  if (bySize !== 0) return bySize;
  if (a.width !== b.width) return b.width - a.width;
  if (a.top !== b.top) return b.top - a.top;
  for (let i = 0; i < a.kinds.length; i++) if (a.kinds[i] !== b.kinds[i]) return a.kinds[i] - b.kinds[i];
  return 0;
}

// Rules 8.1: repeatedly remove the largest unit.
function rulesCanonical(cards: readonly CardId[], ctx: Ctx): Unit[] {
  const out: Unit[] = [];
  let left = cards.slice();
  while (left.length > 0) {
    const largest = candidateUnits(left, ctx).reduce((a, b) => (ruleOrder(b, a) < 0 ? b : a));
    out.push(largest);
    left = removeCards(left, largest.cards);
  }
  return out;
}

// Every split of the cards into units, each as a list largest first.
function allSplits(cards: readonly CardId[], ctx: Ctx): Unit[][] {
  if (cards.length === 0) return [[]];
  const lowest = kindOf([...cards].sort((a, b) => kindOf(a) - kindOf(b))[0]);
  const out: Unit[][] = [];
  for (const u of candidateUnits(cards, ctx)) {
    if (!u.kinds.includes(lowest)) continue;
    for (const rest of allSplits(removeCards(cards, u.cards), ctx)) out.push([u, ...rest].sort(ruleOrder));
  }
  return out;
}

// Split order (rules 8.1): the larger unit at the first difference comes first.
function compareSplits(a: readonly Unit[], b: readonly Unit[]): number {
  for (let i = 0; i < a.length && i < b.length; i++) {
    const d = ruleOrder(a[i], b[i]);
    if (d !== 0) return d;
  }
  return a.length - b.length;
}

const splitKey = (units: readonly Unit[]): string => units.map((u) => `${u.width}x${u.length}:${u.kinds.join('.')}`).join(' ');

// Rules 9.2 "beaten", read directly and without the throw module: the seat can
// form, from its cards of the unit's group, a unit of the same shape with a
// higher top. candidateUnits forms every narrower set and every tractor of a
// narrower width, so wider and longer holdings count.
type Beats = (u: Unit, seat: number) => boolean;
function beatsFrom(hands: readonly (readonly CardId[])[], ctx: Ctx): Beats {
  const cache = new Map<string, Unit[]>();
  return (u, seat) => {
    const key = `${seat}:${u.group}`;
    let units = cache.get(key);
    if (!units) cache.set(key, (units = candidateUnits(cardsInGroup(hands[seat], u.group, ctx), ctx)));
    return units.some((v) => sameShape(v, u) && v.top > u.top);
  };
}

// The first split in split order with no unit beaten by another player, or null.
function firstStandingSplit(cards: readonly CardId[], leader: number, n: number, beats: Beats, ctx: Ctx): Unit[] | null {
  const beaten = (u: Unit) => Array.from({ length: n }, (_, seat) => seat).some((seat) => seat !== leader && beats(u, seat));
  const standing = allSplits(cards, ctx).filter((split) => !split.some(beaten));
  standing.sort(compareSplits);
  return standing[0] ?? null;
}

// Rules 9.2 (with 8.1), worked out from the text, for a throw that fails: of
// the canonical split's beaten units, those with the fewest cards; of those,
// the lowest top; of those, the first in suit order ♠ ♥ ♣ ♦, looking at the two
// units' cards from the highest position down and deciding at the first
// position where both have a card and the suits differ. Width plays no part.
// Every unit still tied at the end is returned (the rules choose no further;
// in a canonical split there is never more than one). Empty when the
// canonical split has no beaten unit. `hands` is indexed by seat and includes
// the leader's, which is ignored.
export function referenceForced(cards: readonly CardId[], leader: number, hands: readonly (readonly CardId[])[], ctx: Ctx): Unit[] {
  const beats = beatsFrom(hands, ctx);
  const beaten = rulesCanonical(cards, ctx).filter((u) => hands.some((_, seat) => seat !== leader && beats(u, seat)));
  if (beaten.length === 0) return [];
  const positions = (u: Unit) => u.cards.map((id) => positionOf(kindOf(id), ctx));
  const top = (u: Unit) => Math.max(...positions(u));
  // A unit holds one kind at each of its positions, so one suit (jokers: none, 4).
  const suitAt = (u: Unit) => {
    const at = new Map<number, number>();
    for (const id of u.cards) {
      const suit = suitOfKind(kindOf(id));
      at.set(positionOf(kindOf(id), ctx), suit === null ? 4 : SUITS.indexOf(suit));
    }
    return at;
  };
  const bySuit = (a: Unit, b: Unit) => {
    const sa = suitAt(a);
    const sb = suitAt(b);
    for (let pos = Math.max(top(a), top(b)); pos >= 0; pos--) {
      const x = sa.get(pos);
      const y = sb.get(pos);
      if (x !== undefined && y !== undefined && x !== y) return x - y;
    }
    return 0;
  };
  const fewest = Math.min(...beaten.map((u) => u.cards.length));
  const small = beaten.filter((u) => u.cards.length === fewest);
  const lowest = Math.min(...small.map(top));
  const low = small.filter((u) => top(u) === lowest);
  const first = low.reduce((a, b) => (bySuit(b, a) < 0 ? b : a));
  return low.filter((u) => bySuit(u, first) === 0);
}

// The same unit: the same shape and the same cards up to identical copies.
const sameUnit = (a: Unit, b: Unit): boolean =>
  a.width === b.width && a.length === b.length && a.cards.map(kindOf).sort((x, y) => x - y).join() === b.cards.map(kindOf).sort((x, y) => x - y).join();

// ---------------------------------------------------------------------------
// One play to a trick, checked

// The winner of a trick whose lead is one unit (rules 9.5), worked out without
// the engine's trick module: a play matches only when it is exactly one unit
// of the lead's shape.
function oneUnitWinner(lead: Unit, plays: readonly Play[], ctx: Ctx): number {
  let best = { seat: plays[0].seat, top: lead.top, trumping: false };
  for (const p of plays.slice(1)) {
    const u = asSingleUnit(p.cards, ctx);
    if (u === null || !sameShape(u, lead)) continue;
    if (u.group === lead.group) {
      if (!best.trumping && u.top > best.top) best = { seat: p.seat, top: u.top, trumping: false };
    } else if (u.group === 'T') {
      if (!best.trumping || u.top > best.top) best = { seat: p.seat, top: u.top, trumping: true };
    }
  }
  return best.seat;
}

// The winner of a trick led as a throw (rules 9.5), over every split of every
// play: only a play all of TRUMP that splits into exactly the lead's shapes can
// beat a plain-suit throw; between such plays the higher top among the units
// of the lead's largest shape, each play read in its best split, and ties to
// the earlier. Nothing beats a throw of trump.
function throwWinner(lead: readonly Unit[], plays: readonly Play[], ctx: Ctx): number {
  if (lead[0].group === 'T') return plays[0].seat;
  const shapeOf = (u: Unit) => `${u.width}x${u.length}`;
  const shapes = lead.map(shapeOf).sort().join();
  const largest = shapeOf([...lead].sort(ruleOrder)[0]);
  let best = { seat: plays[0].seat, key: -1, trumping: false };
  for (const p of plays.slice(1)) {
    if (singleGroup(p.cards, ctx) !== 'T') continue;
    let key = -1;
    for (const split of allSplits(p.cards, ctx)) {
      if (split.map(shapeOf).sort().join() !== shapes) continue;
      for (const u of split) if (shapeOf(u) === largest) key = Math.max(key, u.top);
    }
    if (key >= 0 && (!best.trumping || key > best.key)) best = { seat: p.seat, key, trumping: true };
  }
  return best.seat;
}

// `alone` is resolveLead called on its own with the same cards and hands.
function checkLead(t: Track, before: RoundState, after: RoundState, seat: number, cards: readonly CardId[], events: RoundEvent[], alone: LeadResult): void {
  const n = t.math.players;
  const ctx = ctxOf(before);
  const trick = after.trick;
  check(t, trick !== null && trick.leadSeat === seat && trick.plays.length === 1, () => 'a lead did not start a trick');
  const tr = trick!;
  const played = tr.plays[0].cards;
  check(t, alone.ok && splitKey(alone.units) === splitKey(tr.units) && sortedIds(alone.played) === sortedIds(played)
    && JSON.stringify(alone.failedThrow) === JSON.stringify(tr.failedThrow),
  () => `resolveLead on its own gives ${JSON.stringify(alone)} for the lead ${show(cards)}, the play made ${JSON.stringify(tr)}`);
  const others = before.hands.map((hand, s) => (s === seat ? [] : hand));
  const beats = beatsFrom(before.hands, ctx);
  check(t, sortedIds(after.hands[seat]) === sortedIds(removeCards(before.hands[seat], played)), () => 'the leader\'s hand lost other cards than the ones played');
  check(t, sortedIds(tr.units.flatMap((u) => u.cards)) === sortedIds(played), () => `the lead's units do not cover the played cards ${show(played)}`);
  check(t, singleGroup(cards, ctx) !== null, () => `a lead mixing groups was accepted: ${show(cards)}`);
  if (tr.units.length > 1 || tr.failedThrow !== null) {
    const canonical = canonicalSplit(cards, ctx);
    check(t, splitKey(canonical) === splitKey(rulesCanonical(cards, ctx)),
      () => `the canonical split of ${show(cards)} is ${splitKey(canonical)}, rules 8.1 give ${splitKey(rulesCanonical(cards, ctx))}`);
  }

  if (tr.failedThrow !== null) {
    // 4. A failed throw: only the forced unit is played; the rest stays in hand.
    t.stats.failedThrows++;
    const f = tr.failedThrow;
    check(t, events[0]?.type === 'throwFailed', () => 'a failed throw without its event');
    check(t, f.seat === seat && sortedIds(f.attempted) === sortedIds(cards), () => 'the failed throw records the wrong attempt');
    check(t, asSingleUnit(cards, ctx) === null, () => `a single unit was treated as a throw: ${show(cards)}`);
    check(t, sortedIds(f.forced) === sortedIds(played) && tr.units.length === 1, () => 'a failed throw did not play exactly its forced unit');
    const takenBack = removeCards(f.attempted, f.forced);
    const hand = new Set(after.hands[seat]);
    check(t, takenBack.every((id) => hand.has(id)), () => `the leader lost cards they took back: ${show(takenBack)}`);
    const forced = tr.units[0];
    check(t, canonicalSplit(cards, ctx).some((u) => splitKey([u]) === splitKey([forced])), () => 'the forced unit is not a unit of the canonical split');
    check(t, f.beatenBy !== seat && beats(forced, f.beatenBy), () => `seat ${f.beatenBy} is named but cannot beat ${show(forced.cards)}`);
    check(t, holdsBeater(forced, before.hands[f.beatenBy], ctx), () => 'holdsBeater disagrees about the named seat');
    for (let step = 1; step < n && (seat + step) % n !== f.beatenBy; step++) {
      const between = (seat + step) % n;
      check(t, !beats(forced, between), () => `seat ${between} beats the forced unit before the named seat ${f.beatenBy}`);
    }
    // The fewest cards, then the lowest top, among the beaten units of the canonical split.
    const beatenUnits = canonicalSplit(cards, ctx).filter((u) => others.some((_, s) => s !== seat && beats(u, s)));
    check(t, beatenUnits.every((u) => unitSize(u) > unitSize(forced) || (unitSize(u) === unitSize(forced) && u.top >= forced.top)),
      () => `forced ${show(forced.cards)} but ${beatenUnits.map((u) => show(u.cards)).join(' ')} are beaten`);
    // And exactly the unit rules 9.2 name, suit order included.
    const reference = referenceForced(cards, seat, before.hands, ctx);
    check(t, reference.some((u) => sameUnit(u, forced)),
      () => `the throw ${show(cards)} (level ${ctx.level}, trump ${ctx.trump}) was forced to ${show(forced.cards)}, rules 9.2 give `
        + `${reference.map((u) => show(u.cards)).join(' or ') || 'nothing'}; hands ${before.hands.map(show).join(' | ')}`);
    if (cards.length <= EXHAUSTIVE_THROW) {
      check(t, firstStandingSplit(cards, seat, n, beats, ctx) === null, () => `the throw ${show(cards)} failed but some split of it stands`);
    }
  } else if (tr.units.length > 1) {
    // A throw that stands: every card played, no unit beaten.
    t.stats.standingThrows++;
    check(t, sortedIds(played) === sortedIds(cards), () => 'a standing throw did not play all its cards');
    for (const u of tr.units) {
      check(t, !others.some((_, s) => s !== seat && beats(u, s)), () => `the standing throw ${show(cards)} has a beaten unit ${show(u.cards)}`);
    }
    const canonical = canonicalSplit(cards, ctx);
    const nonCanonical = splitKey(canonical) !== splitKey(tr.units);
    if (nonCanonical) t.stats.nonCanonicalThrows++;
    if (cards.length <= (nonCanonical ? EXHAUSTIVE_NON_CANONICAL : EXHAUSTIVE_THROW)) {
      const first = firstStandingSplit(cards, seat, n, beats, ctx);
      check(t, first !== null && splitKey(first) === splitKey(tr.units),
        () => `the throw ${show(cards)} stands as ${splitKey(tr.units)}, the first standing split is ${first ? splitKey(first) : 'none'}`);
    }
  } else {
    const u = asSingleUnit(cards, ctx);
    check(t, u !== null && splitKey([u]) === splitKey(tr.units) && sortedIds(played) === sortedIds(cards), () => `a one-unit lead ${show(cards)} was changed`);
    if (u!.length >= 2) t.stats.tractorLeads++;
  }
}

// What followRequirement, called on its own, says the follower owes (9.3, 9.4):
// the led group and count, the follower's cards of that group, whether all of
// them must be played, and examples made of those cards in the owed amount.
// Counts the follows to a standing throw by a player who owed a pair or more.
function checkRequirement(t: Track, before: RoundState, seat: number, req: FollowReq): void {
  const ctx = ctxOf(before);
  const tr = before.trick!;
  const lead = tr.units;
  const count = sum(lead.map(unitSize));
  const inGroup = cardsInGroup(before.hands[seat], lead[0].group, ctx);
  check(t, req.group === lead[0].group && req.count === count && sortedIds(req.inGroup) === sortedIds(inGroup)
    && req.playAll === (inGroup.length <= count) && (req.options.length === 0) === req.playAll,
  () => `followRequirement for seat ${seat}: ${JSON.stringify({ group: req.group, count: req.count, playAll: req.playAll, options: req.options.length })}`);
  const held = new Set(inGroup);
  for (const o of req.options) {
    const owed = sum(o.tractors.map(unitSize)) + sum(o.sets);
    check(t, o.example.length === owed && new Set(o.example).size === owed && o.example.every((id) => held.has(id)) && owed <= count,
      () => `an owed option ${JSON.stringify({ tractors: o.tractors, sets: o.sets })} with the example ${show(o.example)} from ${show(inGroup)}`);
  }
  const owesStructure = req.options.some((o) => o.tractors.length > 0 || o.sets.length > 0);
  if (lead.length > 1 && tr.failedThrow === null && owesStructure) t.stats.throwFollowsOwingStructure++;
}

function checkFriends(t: Track, before: RoundState, after: RoundState, seat: number, played: readonly CardId[], events: RoundEvent[]): void {
  const dealer = before.dealer!;
  const eligible = seat !== dealer && !before.friends.includes(seat);
  const occurrencesNow = before.calls.map((c) => Math.floor(played.filter((id) => kindOf(id) === c.kind).length / c.together));
  if (eligible) occurrencesNow.forEach((k, i) => (t.occurrences[i] += k));

  const friendEvents = events.filter((e): e is Extract<RoundEvent, { type: 'friend' }> => e.type === 'friend');
  check(t, friendEvents.length <= 1, () => 'one play answered two calls');
  const expected = modelAnswer(t.model, before.calls, seat, played, dealer, before.friends, after.hands);
  const got = friendEvents.length === 0 ? null : friendEvents[0].call;
  check(t, got === expected, () => `seat ${seat}'s play ${show(played)} answered call ${got}, rules 10.2 say ${expected}; calls ${JSON.stringify(before.calls)}`);
  if (friendEvents.length === 0) {
    check(t, after.friends.length === before.friends.length, () => 'a friend appeared without an event');
    return;
  }
  const e = friendEvents[0];
  const answered = after.calls[e.call];
  t.stats.friendsRevealed++;
  check(t, eligible && e.seat === seat, () => `seat ${seat} answered a call but was not eligible`);
  check(t, before.calls[e.call].friend === null && answered.friend === seat, () => `call ${e.call} was answered twice or not recorded`);
  check(t, after.friends.length === before.friends.length + 1 && after.friends.includes(seat), () => 'the friend was not added');
  check(t, after.piles[seat] === 0, () => `the new friend's pile is ${after.piles[seat]}`);
  const copies = played.filter((id) => kindOf(id) === answered.kind).length;
  if (answered.occurrence === 'last') {
    t.stats.lastCallsAnswered++;
    check(t, copies >= 1, () => 'a "last" call answered by a play without the card');
    const left = after.hands.some((hand, s) => s !== dealer && hand.some((id) => kindOf(id) === answered.kind));
    check(t, !left, () => 'a "last" call answered while a copy is still out');
  } else {
    if (answered.together > 1) t.stats.multiCopyCallsAnswered++;
    check(t, copies >= answered.together, () => `a call for ${answered.together} together answered by ${copies} copies`);
    check(t, t.occurrences[e.call] >= answered.occurrence,
      () => `call ${e.call} for occurrence ${answered.occurrence} answered after ${t.occurrences[e.call]} eligible occurrences`);
  }
}

// `friendsAtLead` and `pilesBefore` are as they were when the trick was led and
// just before its last play.
function checkTrickEnd(t: Track, after: RoundState, event: Extract<RoundEvent, { type: 'trickWon' }>, friendsAtLead: readonly number[], pilesBefore: readonly number[]): void {
  const n = t.math.players;
  const last = after.lastTrick;
  check(t, last !== null && after.trick === null, () => 'a finished trick was not stored');
  const tr = last!;
  const ctx = ctxOf(after);
  const count = sum(tr.units.map(unitSize));
  check(t, tr.plays.length === n, () => `a trick of ${tr.plays.length} plays`);
  tr.plays.forEach((p, i) => {
    check(t, p.seat === (tr.leadSeat + i) % n, () => 'plays out of seat order');
    check(t, p.cards.length === count, () => `seat ${p.seat} played ${p.cards.length} cards to a ${count}-card trick`);
  });
  const all = tr.plays.flatMap((p) => p.cards);
  check(t, tr.winner === event.seat && tr.points === event.points && tr.points === pointsOf(all), () => 'the trick\'s winner or points disagree');

  const ledGroup = tr.units[0].group;
  const winning = tr.plays.find((p) => p.seat === tr.winner)!;
  if (tr.units.length === 1) {
    const expected = oneUnitWinner(tr.units[0], tr.plays, ctx);
    check(t, tr.winner === expected,
      () => `seat ${tr.winner} won a one-unit trick that seat ${expected} should win (level ${ctx.level}, trump ${ctx.trump}): ${tr.plays.map((p) => `seat ${p.seat} ${show(p.cards)}`).join(', ')}`);
  } else {
    if (tr.winner !== tr.leadSeat) {
      // A standing throw can only be beaten by trumping it.
      check(t, ledGroup !== 'T' && singleGroup(winning.cards, ctx) === 'T' && bestMatch(winning.cards, tr.units, ctx) !== null,
        () => `seat ${tr.winner} beat a standing throw without trumping it`);
    }
    if (count <= EXHAUSTIVE_THROW) {
      const expected = throwWinner(tr.units, tr.plays, ctx);
      check(t, tr.winner === expected,
        () => `seat ${tr.winner} won a throw's trick that seat ${expected} should win (level ${ctx.level}, trump ${ctx.trump}): ${tr.plays.map((p) => `seat ${p.seat} ${show(p.cards)}`).join(', ')}`);
    }
  }
  if (tr.winner !== tr.leadSeat && ledGroup !== 'T' && singleGroup(winning.cards, ctx) === 'T') t.stats.trumpingWins++;

  // Trumping plays (9.5): all TRUMP and matching the lead of a plain suit. When
  // there is one, a trumping play wins: the first with the highest key. A later
  // one takes the trick only with a higher key; an equal one leaves it with the
  // earlier play.
  if (ledGroup !== 'T') {
    let first: number | null = null;
    let best: { seat: number; key: number } | null = null;
    for (const p of tr.plays.slice(1)) {
      if (singleGroup(p.cards, ctx) !== 'T') continue;
      const match = bestMatch(p.cards, tr.units, ctx);
      if (match === null) continue;
      if (best === null) {
        first = p.seat;
        best = { seat: p.seat, key: match.key };
        continue;
      }
      if (match.key === best.key) t.stats.trumpTies++;
      if (match.key > best.key) best = { seat: p.seat, key: match.key };
    }
    if (best !== null) {
      check(t, tr.winner === best.seat,
        () => `seat ${tr.winner} won a trick that the trumping play of seat ${best!.seat} should win (level ${ctx.level}, trump ${ctx.trump}): ${tr.plays.map((p) => `seat ${p.seat} ${show(p.cards)}`).join(', ')}`);
      if (best.seat !== first) t.stats.overtrumps++;
      if (tr.units.length > 1) t.stats.throwsTrumped++;
    }
  }

  // Points go to an attacker's pile, and to nobody on the dealer's side (10.3).
  const dealerSide = isDealerSide(after, tr.winner);
  const expectedPile = dealerSide ? 0 : pilesBefore[tr.winner] + tr.points;
  check(t, after.piles[tr.winner] === expectedPile, () => `the winner's pile is ${after.piles[tr.winner]}, expected ${expectedPile}`);
  if (dealerSide && !friendsAtLead.includes(tr.winner) && tr.winner !== after.dealer) t.stats.friendWinsOwnTrick++;
  t.won[tr.winner] += tr.points;
  t.finished.push(...all);
  t.tricks++;
}

// ---------------------------------------------------------------------------
// The end of the round (invariant 5, rules 11 and 12)

function checkResult(t: Track, s: RoundState): void {
  const { math } = t;
  const n = math.players;
  const r = s.result;
  check(t, r !== null && s.turn === null && s.trick === null, () => 'a finished round without its result');
  check(t, s.hands.every((h) => h.length === 0), () => 'the round ended with cards in hand');
  check(t, s.tricksPlayed === t.tricks, () => `tricksPlayed ${s.tricksPlayed}, counted ${t.tricks}`);
  const res = r!;
  const dealer = s.dealer!;
  const attackers = Array.from({ length: n }, (_, seat) => seat).filter((seat) => !isDealerSide(s, seat));
  const attackerPiles = sum(attackers.map((seat) => s.piles[seat]));
  const dealerSidePoints = sum(Array.from({ length: n }, (_, seat) => (isDealerSide(s, seat) ? t.won[seat] : 0)));
  check(t, attackerPiles + dealerSidePoints + pointsOf(s.kitty) === 100 * math.decks,
    () => `points do not add up: attackers ${attackerPiles} + dealer's side ${dealerSidePoints} + kitty ${pointsOf(s.kitty)}`);
  check(t, s.friends.every((f) => s.piles[f] === 0) && s.piles[dealer] === 0, () => 'a friend or the dealer kept points');

  const last = s.lastTrick!;
  const kittyPoints = pointsOf(s.kitty);
  const multiplier = last.plays[0].cards.length;
  const kittyBonus = isDealerSide(s, last.winner) ? 0 : kittyPoints * multiplier;
  check(t, res.trickPoints === attackerPiles, () => `trickPoints ${res.trickPoints}, attackers' piles ${attackerPiles}`);
  check(t, res.kittyPoints === kittyPoints && res.multiplier === multiplier && res.kittyBonus === kittyBonus,
    () => `kitty ${res.kittyPoints} x ${res.multiplier} = ${res.kittyBonus}, expected ${kittyPoints} x ${multiplier} = ${kittyBonus}`);
  check(t, res.attackerPoints === res.trickPoints + res.kittyBonus, () => 'attackerPoints is not trickPoints + kittyBonus');

  // 11.3 and 11.4, worked out again.
  const p = res.attackerPoints;
  const dealerSideWins = p < math.threshold;
  const gain = dealerSideWins ? (p === 0 ? 3 : p < math.step ? 2 : 1) : Math.floor((p - math.threshold) / math.step);
  const winners = Array.from({ length: n }, (_, seat) => seat).filter((seat) => isDealerSide(s, seat) === dealerSideWins);
  check(t, res.dealerSideWins === dealerSideWins && res.gain === gain, () => `P=${p}: dealerSideWins ${res.dealerSideWins} gain ${res.gain}`);
  check(t, res.winningSeats.join() === winners.join(), () => `winningSeats ${res.winningSeats}, expected ${winners}`);
  for (let seat = 0; seat < n; seat++) {
    const raised = winners.includes(seat) ? s.levels[seat] + gain : s.levels[seat];
    check(t, res.levelsAfter[seat] === Math.min(raised, 14), () => `seat ${seat} goes to level ${res.levelsAfter[seat]}`);
    check(t, res.passedA.includes(seat) === raised > 14, () => `seat ${seat}: passedA is wrong`);
  }
  let next = dealer;
  for (let i = 1; i <= n; i++) {
    if (winners.includes((dealer + i) % n)) {
      next = (dealer + i) % n;
      break;
    }
  }
  check(t, res.nextDealer === next, () => `nextDealer ${res.nextDealer}, expected ${next}`);

  t.stats.unansweredCalls += s.calls.filter((c) => c.friend === null).length;
  if (res.kittyBonus > 0) t.stats.kittyBonuses++;
  if (!dealerSideWins) t.stats.attackerWins++;
}

// ---------------------------------------------------------------------------
// Moves that must be refused. The bots only make legal moves, so these probes
// are what checks that the engine says no, with the right error, and changes
// nothing. Each needs nothing from the engine to know the move is wrong.

const pickOf = <T>(items: readonly T[], rng: () => number): T => items[Math.floor(rng() * items.length)];

function probePlay(t: Track, s: RoundState, seat: number, cards: readonly CardId[], rng: () => number): void {
  const n = t.math.players;
  const hand = s.hands[seat];
  // Another seat still holding cards (in the last trick, those who played hold none).
  const holding = Array.from({ length: n }, (_, x) => x).filter((x) => x !== seat && s.hands[x].length > 0);
  if (holding.length > 0) {
    const other = pickOf(holding, rng);
    const theirs = s.hands[other][0];
    refuse(t, `seat ${other} plays out of turn`, 'not-your-turn', () => play(s, other, [theirs]));
    refuse(t, `seat ${seat} plays seat ${other}'s card`, 'not-in-hand', () => play(s, seat, [...cards.slice(1), theirs]));
  }
  refuse(t, `seat ${seat} plays one card twice`, 'not-in-hand', () => play(s, seat, [cards[0], cards[0]]));
  const ctx = ctxOf(s);
  if (s.trick === null) {
    refuse(t, 'an empty lead', 'empty', () => play(s, seat, []));
    const groups = [...new Set(hand.map((id) => groupOf(kindOf(id), ctx)))];
    if (groups.length >= 2) {
      const mixed = groups.slice(0, 2).map((g) => pickOf(cardsInGroup(hand, g, ctx), rng));
      refuse(t, `a lead mixing groups ${show(mixed)}`, 'mixed-groups', () => play(s, seat, mixed));
    }
    return;
  }
  const lead = s.trick.units;
  const count = sum(lead.map(unitSize));
  const inGroup = cardsInGroup(hand, lead[0].group, ctx);
  const outside = hand.filter((id) => groupOf(kindOf(id), ctx) !== lead[0].group);
  refuse(t, 'a follow one card short', 'wrong-count', () => play(s, seat, cards.slice(1)));
  if (inGroup.length > count && outside.length > 0) {
    // Holding more of the led group than were led: every card must come from it (9.3).
    const swapped = cards.slice();
    swapped[Math.floor(rng() * count)] = pickOf(outside, rng);
    refuse(t, `a follow ${show(swapped)} with a card from outside the led group`, 'must-follow', () => play(s, seat, swapped));
  }
  const unplayed = outside.filter((id) => !cards.includes(id));
  if (inGroup.length > 0 && inGroup.length <= count && unplayed.length > 0) {
    // Holding no more of the led group than were led: all of it must be played (9.3).
    const swapped = cards.map((id) => (id === inGroup[0] ? pickOf(unplayed, rng) : id));
    refuse(t, `a follow ${show(swapped)} keeping back a card of the led group`, 'must-play-all', () => play(s, seat, swapped));
  }
  if (lead.length === 1 && lead[0].length === 1 && lead[0].width >= 2 && inGroup.length > count) {
    // A led set of width w owes a set of w when the follower holds some card exactly
    // w times (9.4 step 2); w cards of w different kinds hold no such set.
    const w = lead[0].width;
    const byKind = countByKind(inGroup);
    const kinds = Object.keys(byKind).map(Number);
    if (kinds.some((kind) => byKind[kind].length === w) && kinds.length >= w) {
      const loose = kinds.slice(0, w).map((kind) => byKind[kind][0]);
      refuse(t, `a follow ${show(loose)} without the owed set of ${w}`, 'owes-structure', () => play(s, seat, loose));
    }
  }
}

// Once per round, in each phase before playing.
function probeDealing(t: Track, s: RoundState): void {
  refuse(t, 'a pass during the deal', 'wrong-phase', () => pass(s, 0));
  refuse(t, 'closing the window during the deal', 'wrong-phase', () => closeDeclarations(s));
  refuse(t, 'a play during the deal', 'wrong-phase', () => play(s, 0, s.hands[0].slice(0, 1)));
}

function probeDeclaring(t: Track, s: RoundState, rng: () => number): void {
  const seat = Math.floor(rng() * t.math.players);
  const plain = s.hands[seat].filter((id) => kindOf(id) < 52 && (kindOf(id) % 13) + 2 !== s.level);
  if (plain.length > 0) refuse(t, 'declaring with a card that is no level card or joker', 'not-level-or-joker', () => declare(s, seat, [plain[0]]));
  refuse(t, 'burying during the window', 'wrong-phase', () => bury(s, seat, s.hands[seat].slice(0, t.math.kitty)));
}

function probeBurying(t: Track, s: RoundState, dealer: number, rng: () => number): void {
  const k = t.math.kitty;
  const other = (dealer + 1 + Math.floor(rng() * (t.math.players - 1))) % t.math.players;
  const hand = s.hands[dealer];
  refuse(t, 'a declaration after the window closed', 'wrong-phase', () => declare(s, dealer, hand.slice(0, 1)));
  refuse(t, `seat ${other} buries for the dealer`, 'not-dealer', () => bury(s, other, s.hands[other].slice(0, k)));
  refuse(t, 'burying one card short', 'wrong-count', () => bury(s, dealer, hand.slice(0, k - 1)));
  refuse(t, 'burying another player\'s card', 'not-in-hand', () => bury(s, dealer, [...hand.slice(0, k - 1), s.hands[other][0]]));
  refuse(t, 'burying one card twice', 'not-in-hand', () => bury(s, dealer, [...hand.slice(0, k - 1), hand[0]]));
  refuse(t, 'calling before burying', 'wrong-phase', () => call(s, dealer, []));
}

function probeCalling(t: Track, s: RoundState, dealer: number, calls: readonly Call[]): void {
  const other = (dealer + 1) % t.math.players;
  refuse(t, `seat ${other} calls for the dealer`, 'not-dealer', () => call(s, other, calls));
  refuse(t, 'one call too many', 'wrong-number', () => call(s, dealer, [...calls, calls[0]]));
  if (calls.length >= 2) refuse(t, 'the same call twice', 'duplicate', () => call(s, dealer, [calls[0], ...calls.slice(0, -1)]));
  refuse(t, 'a play before calling', 'wrong-phase', () => play(s, dealer, s.hands[dealer].slice(0, 1)));
}

function probeDone(t: Track, s: RoundState): void {
  refuse(t, 'a play after the round', 'wrong-phase', () => play(s, 0, []));
  refuse(t, 'a declaration after the round', 'wrong-phase', () => declare(s, 0, []));
}

// ---------------------------------------------------------------------------
// Rounds and games

function tryDeclare(t: Track, s: RoundState, seat: number, rng: () => number): RoundState {
  const snapshot = JSON.stringify(s);
  const cards = botDeclare(botViewOf(s, seat), rng);
  if (cards === null) {
    check(t, JSON.stringify(s) === snapshot, () => 'botDeclare changed the state');
    return s;
  }
  const standing = s.declarations.at(-1);
  probeDeclare(t, s, seat);
  const r = advance(t, s, snapshot, () => `declare seat ${seat} ${show(cards)}`, () => declare(s, seat, cards), cards);
  check(t, r.events.length === 1 && r.events[0].type === 'declared' && r.state.passed.every((p) => !p), () => 'a declaration did not clear the passes');
  // Rules 6.1 and 6.2, read directly.
  const kind = kindOf(cards[0]);
  const count = cards.length;
  const joker = kind >= 52;
  const strength = kind === 53 ? 2 : kind === 52 ? 1 : 0;
  check(t, cards.every((id) => kindOf(id) === kind) && (joker ? count >= 2 : (kind % 13) + 2 === s.level),
    () => `an accepted declaration ${show(cards)} is not identical level cards or a set of jokers`);
  if (standing !== undefined) {
    const was = standing.kind === 53 ? 2 : standing.kind === 52 ? 1 : 0;
    const stronger = standing.seat === seat
      ? kind === standing.kind && count > standing.count
      : count > standing.count || (count === standing.count && strength > was);
    check(t, stronger, () => `seat ${seat}'s ${show(cards)} replaced seat ${standing.seat}'s ${standing.count} x ${formatCards([standing.kind])}`);
    if (standing.seat !== seat) t.stats.overrides++;
  }
  return r.state;
}

// Declarations that must be refused (6.2): the standing declarer switching, and
// level cards of another suit in the same number.
function probeDeclare(t: Track, s: RoundState, seat: number): void {
  const standing = s.declarations.at(-1);
  if (standing === undefined) return;
  const hand = s.hands[seat];
  const levelKinds = [...new Set(hand.map(kindOf))].filter((k) => k < 52 && (k % 13) + 2 === s.level && k !== standing.kind);
  if (standing.seat === seat && levelKinds.length > 0) {
    refuse(t, 'the standing declarer switching suits', 'cannot-switch', () => declare(s, seat, hand.filter((id) => kindOf(id) === levelKinds[0]).slice(0, 1)));
  }
  if (standing.seat !== seat && standing.kind < 52) {
    for (const k of levelKinds) {
      const same = hand.filter((id) => kindOf(id) === k).slice(0, standing.count);
      if (same.length === standing.count) {
        refuse(t, `${show(same)} against the standing ${standing.count} x ${formatCards([standing.kind])}`, 'not-stronger', () => declare(s, seat, same));
        break;
      }
    }
  }
}

export function playRound(
  math: TableMath,
  levels: readonly number[],
  dealer: number | null,
  rng: () => number,
  options: SimOptions = {},
): { state: RoundState; steps: number; stats: SimStats } {
  const stats = options.stats ?? newStats();
  const n = math.players;
  const t: Track = {
    label: options.label ?? 'round',
    math,
    stats,
    step: 0,
    finished: [],
    won: new Array<number>(n).fill(0),
    occurrences: [],
    model: { counts: {}, friend: [] },
    tricks: 0,
  };

  let s = startRound({ math, levels, dealer, deck: options.deck ?? shuffle(buildDeck(math.decks), rng) });
  checkState(t, s);
  check(t, s.level === levels[dealer ?? 0] && s.firstRound === (dealer === null), () => 'the round started with the wrong level rank');

  // The deal. Now and then a seat considers declaring with what it holds so far.
  while (s.phase === 'dealing') {
    const before = s;
    if (before.dealt === 1) {
      const snapshot = JSON.stringify(before);
      probeDealing(t, before);
      check(t, JSON.stringify(before) === snapshot, () => 'a refused move changed the state');
    }
    s = advance(t, before, JSON.stringify(before), () => 'dealOne', () => ({ ok: true, state: dealOne(before), events: [] })).state;
    check(t, s.hands.every((h) => h.length === s.dealt), () => `hands of ${s.hands.map((h) => h.length)} after ${s.dealt} ticks`);
    for (let seat = 0; seat < n; seat++) if (rng() < ASK_DURING_DEAL) s = tryDeclare(t, s, seat, rng);
  }

  // The window: every seat that has not passed declares or passes, until all have
  // passed; now and then the room's timer closes it first.
  let closing: RoundEvent[] = [];
  {
    const snapshot = JSON.stringify(s);
    probeDeclaring(t, s, rng);
    check(t, JSON.stringify(s) === snapshot, () => 'a refused move changed the state');
  }
  for (let sweep = 0; s.phase === 'declaring'; sweep++) {
    check(t, sweep < 200, () => 'the declaration window never closed');
    if (rng() < TIMER_RUNS_OUT) {
      const before = s;
      const r = advance(t, before, JSON.stringify(before), () => 'closeDeclarations', () => closeDeclarations(before));
      s = r.state;
      closing = r.events;
      stats.timerCloses++;
      break;
    }
    const start = Math.floor(rng() * n);
    for (let i = 0; i < n && s.phase === 'declaring'; i++) {
      const seat = (start + i) % n;
      if (s.passed[seat]) continue;
      const declared = tryDeclare(t, s, seat, rng);
      if (declared !== s) {
        s = declared;
        continue;
      }
      const before = s;
      const r = advance(t, before, JSON.stringify(before), () => `pass seat ${seat}`, () => pass(before, seat));
      s = r.state;
      closing = r.events;
    }
  }

  // The trump is fixed and the dealer has the kitty.
  const standing = s.declarations.at(-1) ?? null;
  const fixed = closing.find((e): e is Extract<RoundEvent, { type: 'trumpFixed' }> => e.type === 'trumpFixed');
  check(t, s.phase === 'burying' && fixed !== undefined, () => 'the window closed without fixing the trump');
  const theDealer = s.dealer!;
  check(t, theDealer === (dealer ?? standing?.seat ?? 0) && fixed!.dealer === theDealer, () => `dealer ${theDealer} after the window`);
  check(t, fixed!.flipped === (standing === null) && fixed!.trump === s.trump, () => 'the trumpFixed event disagrees with the state');
  if (standing !== null) {
    check(t, s.trump === declarationTrump(standing) && s.kittyRevealed.length === 0, () => 'the trump is not the standing declaration\'s');
  } else {
    // Rules 6.4, read directly: turn up to the first level card; else the highest
    // rank (the earliest on ties) gives the suit; an all-joker kitty is no-trump.
    const taken = s.kittyTaken;
    const firstLevel = taken.findIndex((id) => kindOf(id) < 52 && (kindOf(id) % 13) + 2 === s.level);
    let suit: string = 'NT';
    let highest = 0;
    for (const id of firstLevel >= 0 ? [taken[firstLevel]] : taken) {
      const k = kindOf(id);
      if (k < 52 && (k % 13) + 2 > highest) {
        highest = (k % 13) + 2;
        suit = SUITS[Math.floor(k / 13)];
      }
    }
    const revealed = firstLevel >= 0 ? taken.slice(0, firstLevel + 1) : taken;
    check(t, s.trump === suit && sortedIds(s.kittyRevealed) === sortedIds(revealed) && s.kittyRevealed.every((id, i) => id === revealed[i]),
      () => `kitty ${show(taken)} turned up as ${show(s.kittyRevealed)} for ${s.trump}, expected ${show(revealed)} for ${suit}`);
    stats.flips++;
    if (s.firstRound) stats.firstRoundFlips++;
  }
  if (s.trump === 'NT') stats.noTrumpRounds++;
  check(t, s.kittyTaken.length === math.kitty && s.hands[theDealer].length === math.hand + math.kitty, () => 'the dealer did not take the kitty');
  check(t, s.hands.every((h, seat) => seat === theDealer || h.length === math.hand), () => 'a non-dealer hand changed size');

  // Burying.
  {
    const before = s;
    const snapshot = JSON.stringify(before);
    const cards = botBury(botViewOf(before, theDealer), rng);
    probeBurying(t, before, theDealer, rng);
    const r = advance(t, before, snapshot, () => `bury ${show(cards)}`, () => bury(before, theDealer, cards), cards);
    s = r.state;
    check(t, sortedIds(s.kitty) === sortedIds(cards) && s.hands[theDealer].length === math.hand, () => 'burying did not move the cards');
  }

  // Calling.
  {
    const before = s;
    const snapshot = JSON.stringify(before);
    const calls = botCalls(botViewOf(before, theDealer), rng);
    probeCalling(t, before, theDealer, calls);
    const r = advance(t, before, snapshot, () => `call ${JSON.stringify(calls)}`, () => call(before, theDealer, calls), calls);
    s = r.state;
    check(t, s.turn === theDealer && s.calls.length === math.friends, () => 'the dealer does not lead after calling');
    s.calls.forEach((c, i) => {
      const holds = s.hands[theDealer].some((id) => kindOf(id) === c.kind);
      check(t, c.dealerHolds === holds && c.count === 0 && c.friend === null, () => `call ${i} starts wrong: ${JSON.stringify(c)}`);
    });
    t.occurrences = s.calls.map(() => 0);
    t.model = { counts: {}, friend: s.calls.map(() => null) };
    checkPiles(t, s);
  }

  // The tricks.
  let friendsAtLead: readonly number[] = [];
  while (s.phase === 'playing') {
    const seat = s.turn!;
    const before = s;
    const snapshot = JSON.stringify(before);
    if (before.trick === null) friendsAtLead = before.friends;
    const view = botViewOf(before, seat);
    check(t, (view.leadUnits === null) === (before.trick === null), () => 'the bot view gets the lead wrong');
    const cards = options.play ? options.play(before, seat, rng) : botPlay(view, rng);
    const cardsSnapshot = JSON.stringify(cards);
    if (view.leadUnits !== null) {
      const legal = checkFollow(view.leadUnits, view.hand, cards, view.ctx);
      check(t, legal.ok, () => `the follow ${show(cards)} from ${show(view.hand)} to ${view.leadUnits!.map((u) => show(u.cards)).join(' + ')} is illegal: ${legal.ok ? '' : legal.error}`);
    }
    // 8. The lead resolved, or what the follower owes worked out, on its own.
    let alone: LeadResult | null = null;
    if (before.trick === null) {
      alone = timedPart(t, 'slowestLead', () => `resolveLead seat ${seat} ${show(cards)}`, () => resolveLead(cards, seat, before.hands, view.ctx));
    } else {
      const lead = before.trick.units;
      const req = timedPart(t, 'slowestFollow',
        () => `followRequirement seat ${seat} holding ${show(before.hands[seat])} to ${lead.map((u) => show(u.cards)).join(' + ')}`,
        () => followRequirement(lead, before.hands[seat], view.ctx));
      checkRequirement(t, before, seat, req);
    }
    check(t, JSON.stringify(cards) === cardsSnapshot, () => `the cards ${cardsSnapshot} were changed before they were played`);
    probePlay(t, before, seat, cards, rng);
    const r = advance(t, before, snapshot, () => `play seat ${seat} ${show(cards)}`, () => play(before, seat, cards), cards);
    const after = r.state;
    const events = r.events;

    const types = events.map((e) => e.type).join(' ');
    check(t, /^(throwFailed )?played( friend)?( trickWon( roundEnd)?)?$/.test(types), () => `events out of order: ${types}`);
    check(t, events.every((e) => e.type !== 'played' || e.seat === seat), () => 'the played event names the wrong seat');
    if (before.trick === null) {
      checkLead(t, before, after, seat, cards, events, alone!);
    } else {
      const inTrick = after.trick ?? after.lastTrick!;
      check(t, sortedIds(inTrick.plays[before.trick.plays.length].cards) === sortedIds(cards), () => 'the follow was not recorded as played');
      check(t, sortedIds(after.hands[seat]) === sortedIds(removeCards(before.hands[seat], cards)), () => 'the follower\'s hand is wrong');
    }
    const trick = after.trick ?? after.lastTrick!;
    const played = trick.plays.find((p) => p.seat === seat)!.cards;
    checkFriends(t, before, after, seat, played, events);

    const won = events.find((e): e is Extract<RoundEvent, { type: 'trickWon' }> => e.type === 'trickWon');
    if (won) checkTrickEnd(t, after, won, friendsAtLead, before.piles);
    checkPiles(t, after);
    check(t, events.some((e) => e.type === 'roundEnd') === (after.phase === 'done'), () => 'roundEnd without the end, or the end without roundEnd');
    s = after;
  }

  check(t, s.phase === 'done', () => `the round stopped in phase ${s.phase}`);
  checkResult(t, s);
  {
    const snapshot = JSON.stringify(s);
    probeDone(t, s);
    check(t, JSON.stringify(s) === snapshot, () => 'a refused move changed the state');
  }
  stats.rounds++;
  return { state: s, steps: t.step, stats };
}

// Rounds until someone passes A (rules 12), each round starting from the last
// one's levels and next dealer.
export function playGame(
  players: number,
  decks: number,
  rng: () => number,
  options: SimOptions = {},
): { winners: number[]; rounds: number; levels: number[] } {
  const math = tableMath(players, decks);
  let levels: number[] = new Array<number>(players).fill(2);
  let dealer: number | null = null;
  // A stacked deck is for one round; every round of a game is shuffled.
  const { deck: _oneRoundOnly, ...perRound } = options;
  for (let rounds = 1; rounds <= 1000; rounds++) {
    const label = `${options.label ?? 'game'} round ${rounds}`;
    const { state } = playRound(math, levels, dealer, rng, { ...perRound, label });
    const result = state.result!;
    if (dealer !== null && state.dealer !== dealer) throw new SimError(`${label}: the dealer changed from ${dealer} to ${state.dealer}`);
    if (result.passedA.length > 0) return { winners: result.passedA, rounds, levels: result.levelsAfter };
    levels = result.levelsAfter;
    dealer = result.nextDealer;
  }
  throw new SimError(`${options.label ?? 'game'}: nobody passed A in 1000 rounds`);
}
