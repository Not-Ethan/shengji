// A player that makes random legal moves (the simulations, the integration
// bots and the end-to-end helpers use it).
//
// It decides only from what a real player at that seat can see (docs/rules.md
// section 13): its own hand, the card order in force, the table numbers, the
// phase, the dealer, the standing declaration and the units of the lead. Every
// random choice comes from the `rng` it is given (numbers in [0, 1)), so the
// same view and the same numbers always give the same move.
//
//   declaring   declares or overrides about half the times it is asked and can
//   burying     any K cards of its hand
//   calling     a mix of aces, kings, cards played together, "last" calls and
//               anything else, all valid and no two alike
//   leading     one unit usually; about one time in six, when a group of its
//               hand holds two kinds or more, a throw from that group
//   following   a legal follow: what it owes, arranged at random from whatever
//               cards form the owed shapes, then other cards of the group; when
//               void in a plain suit it trumps with matching trump about half
//               the time

import { BIG_JOKER, SUITS, kindOf, makeKind, removeCards, shuffle } from './cards';
import type { CardId, Kind } from './cards';
import { declareOptions } from './declare';
import type { Declaration } from './declare';
import { followRequirement } from './follow';
import type { Owed } from './follow';
import type { Call } from './friends';
import { groupOf, positionOf } from './order';
import type { Ctx, Group } from './order';
import { ctxOf } from './round';
import type { RoundPhase, RoundState } from './round';
import type { TableMath } from './table';
import { asSingleUnit, candidateUnits, compareUnits, sameShape } from './units';
import type { Shape, Unit } from './units';

export interface BotView {
  seat: number;
  hand: readonly CardId[];
  ctx: Ctx;
  math: TableMath;
  phase: RoundPhase;
  dealer: number | null;
  standing: Declaration | null;
  level: number;
  leadUnits: readonly Unit[] | null; // null when this seat is to lead (or no trick is being played)
}

const DECLARE_CHANCE = 0.5;
const THROW_CHANCE = 1 / 6;
const TRUMP_CHANCE = 0.6; // when void in a plain led suit
const REARRANGE_CHANCE = 0.6; // meet what is owed with other cards than the engine's example
const SAME_CARD_CHANCE = 0.25; // call a card already called again
const LONGEST_RANDOM_THROW = 8;

export function botViewOf(state: RoundState, seat: number): BotView {
  return {
    seat,
    hand: state.hands[seat],
    ctx: ctxOf(state),
    math: state.math,
    phase: state.phase,
    dealer: state.dealer,
    standing: state.declarations.length > 0 ? state.declarations[state.declarations.length - 1] : null,
    level: state.level,
    leadUnits: state.phase === 'playing' && state.trick !== null ? state.trick.units : null,
  };
}

// ---------------------------------------------------------------------------
// Small helpers

function pick<T>(items: readonly T[], rng: () => number): T {
  return items[Math.floor(rng() * items.length)];
}

// `count` of the items, chosen at random.
function sample<T>(items: readonly T[], count: number, rng: () => number): T[] {
  return count <= 0 ? [] : shuffle(items, rng).slice(0, count);
}

function idsOfKind(hand: readonly CardId[], kind: Kind): CardId[] {
  return hand.filter((id) => kindOf(id) === kind).sort((a, b) => a - b);
}

function distinctKinds(cards: readonly CardId[]): number {
  return new Set(cards.map(kindOf)).size;
}

// The hand's cards by group.
function byGroup(hand: readonly CardId[], ctx: Ctx): Map<Group, CardId[]> {
  const out = new Map<Group, CardId[]>();
  for (const id of hand) {
    const group = groupOf(kindOf(id), ctx);
    let cards = out.get(group);
    if (!cards) out.set(group, (cards = []));
    cards.push(id);
  }
  return out;
}

// ---------------------------------------------------------------------------
// Declaring, burying, calling

// The cards of a declaration or override it is allowed to make now, about half
// the times there is one; otherwise null.
export function botDeclare(view: BotView, rng: () => number): CardId[] | null {
  if (view.phase !== 'dealing' && view.phase !== 'declaring') return null;
  const options = declareOptions(view.standing, view.seat, view.hand, view.level);
  if (options.length === 0 || rng() >= DECLARE_CHANCE) return null;
  const choice = pick(options, rng);
  return idsOfKind(view.hand, choice.kind).slice(0, choice.count);
}

// Any math.kitty cards of the hand (any card may be buried, rules 5.3).
export function botBury(view: BotView, rng: () => number): CardId[] {
  return sample(view.hand, view.math.kitty, rng);
}

function randomCall(decks: number, rng: () => number): Call {
  const occurrence = (together: number) => 1 + Math.floor(rng() * Math.floor(decks / together));
  const anyKind = () => Math.floor(rng() * (BIG_JOKER + 1));
  const r = rng();
  if (r < 0.3) return { kind: makeKind(pick(SUITS, rng), 14), together: 1, occurrence: occurrence(1) };
  if (r < 0.5) return { kind: makeKind(pick(SUITS, rng), 13), together: 1, occurrence: occurrence(1) };
  if (r < 0.7 && decks >= 2) {
    const together = rng() < 0.75 ? 2 : 2 + Math.floor(rng() * (decks - 1));
    const kind = rng() < 0.8 ? makeKind(pick(SUITS, rng), 10 + Math.floor(rng() * 5)) : anyKind();
    return { kind, together, occurrence: occurrence(together) };
  }
  if (r < 0.88) return { kind: anyKind(), together: 1, occurrence: 'last' };
  return { kind: anyKind(), together: 1, occurrence: occurrence(1) };
}

// Another call on a card already called ("the 1st and the 2nd A♥"), with any
// valid number together and occurrence.
function againCall(earlier: Call, decks: number, rng: () => number): Call {
  const together = rng() < 0.5 ? earlier.together : 1 + Math.floor(rng() * decks);
  const occurrence = together === 1 && rng() < 0.2 ? 'last' : 1 + Math.floor(rng() * Math.floor(decks / together));
  return { kind: earlier.kind, together, occurrence };
}

const sameCall = (a: Call, b: Call) => a.kind === b.kind && a.together === b.together && a.occurrence === b.occurrence;

// math.friends valid calls, no two alike.
export function botCalls(view: BotView, rng: () => number): Call[] {
  const { friends, decks } = view.math;
  const calls: Call[] = [];
  for (let tries = 0; calls.length < friends && tries < 1000; tries++) {
    const next = calls.length > 0 && rng() < SAME_CARD_CHANCE ? againCall(pick(calls, rng), decks, rng) : randomCall(decks, rng);
    if (!calls.some((c) => sameCall(c, next))) calls.push(next);
  }
  // Never needed in practice: a "last" call on each kind in turn is always free somewhere.
  for (let kind = 0; calls.length < friends; kind++) {
    const next: Call = { kind, together: 1, occurrence: 'last' };
    if (!calls.some((c) => sameCall(c, next))) calls.push(next);
  }
  return calls;
}

// ---------------------------------------------------------------------------
// Playing

export function botPlay(view: BotView, rng: () => number): CardId[] {
  return view.leadUnits === null ? botLead(view, rng) : botFollow(view, view.leadUnits, rng);
}

function botLead(view: BotView, rng: () => number): CardId[] {
  const { hand, ctx } = view;
  const throwable = [...byGroup(hand, ctx).values()].filter((cards) => distinctKinds(cards) >= 2);
  if (throwable.length > 0 && rng() < THROW_CHANCE) return throwFrom(pick(throwable, rng), ctx, rng);
  return pick(candidateUnits(hand, ctx), rng).cards.slice();
}

// Several units from one group (two kinds or more): the whole group, its top
// cards, or cards at random. A pick that happens to be one unit gets another
// card, or, when it is the whole group as one tractor, loses one.
function throwFrom(group: readonly CardId[], ctx: Ctx, rng: () => number): CardId[] {
  const size = 2 + Math.floor(rng() * (Math.min(group.length, LONGEST_RANDOM_THROW) - 1));
  const style = rng();
  let chosen: CardId[];
  if (style < 0.2) {
    chosen = group.slice();
  } else if (style < 0.6) {
    const highFirst = [...group].sort((a, b) => positionOf(kindOf(b), ctx) - positionOf(kindOf(a), ctx) || a - b);
    chosen = highFirst.slice(0, size);
  } else {
    chosen = sample(group, size, rng);
  }
  const one = asSingleUnit(chosen, ctx);
  if (one !== null) {
    const taken = new Set(chosen);
    const kinds = new Set(one.kinds);
    // Another card of the group breaks a tractor; a set needs a card of another kind.
    const extra = group.filter((id) => !taken.has(id) && (one.length > 1 || !kinds.has(kindOf(id))));
    if (extra.length > 0) chosen.push(pick(extra, rng));
    else chosen.splice(Math.floor(rng() * chosen.length), 1);
  }
  return chosen;
}

function botFollow(view: BotView, lead: readonly Unit[], rng: () => number): CardId[] {
  const { hand, ctx } = view;
  const req = followRequirement(lead, hand, ctx);
  if (req.playAll) {
    const inGroup = new Set(req.inGroup);
    const others = hand.filter((id) => !inGroup.has(id));
    const short = req.count - req.inGroup.length;
    if (req.inGroup.length === 0 && req.group !== 'T' && rng() < TRUMP_CHANCE) {
      const trumping = matchingPlay(lead, others.filter((id) => groupOf(kindOf(id), ctx) === 'T'), ctx, rng);
      if (trumping !== null) return trumping;
    }
    return [...req.inGroup, ...sample(others, short, rng)];
  }
  const owed = pick(req.options, rng);
  const shaped = (rng() < REARRANGE_CHANCE ? arrangeOwed(owed, req.inGroup, ctx, rng) : null) ?? owed.example;
  const taken = new Set(shaped);
  const rest = req.inGroup.filter((id) => !taken.has(id));
  return [...shaped, ...sample(rest, req.count - shaped.length, rng)];
}

// Cards from `pool` forming each of `shapes` in turn, each picked at random
// among the units of that shape still free, or null when a pick runs out.
function unitsOfShapes(shapes: readonly Shape[], pool: readonly CardId[], ctx: Ctx, rng: () => number): CardId[] | null {
  let left = pool.slice();
  const chosen: CardId[] = [];
  for (const shape of shapes) {
    const fits = candidateUnits(left, ctx).filter((u) => sameShape(u, shape));
    if (fits.length === 0) return null;
    const u = pick(fits, rng);
    chosen.push(...u.cards);
    left = removeCards(left, u.cards);
  }
  return chosen;
}

// What is owed, met by any cards of the group that form the owed shapes
// (rules 9.4: protected cards may be played by choice).
function arrangeOwed(owed: Owed, inGroup: readonly CardId[], ctx: Ctx, rng: () => number): CardId[] | null {
  return unitsOfShapes([...owed.tractors, ...owed.sets.map((width) => ({ width, length: 1 }))], inGroup, ctx, rng);
}

// Trump cards split into exactly the lead's shapes (a trumping play, rules
// 9.5), or null when the random picks cannot make one.
function matchingPlay(lead: readonly Unit[], trumps: readonly CardId[], ctx: Ctx, rng: () => number): CardId[] | null {
  const shapes = [...lead].sort(compareUnits).map((u) => ({ width: u.width, length: u.length }));
  return unitsOfShapes(shapes, trumps, ctx, rng);
}
