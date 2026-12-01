// A player for the simulations that throws (plan Task 20d).
//
// The engine bot (src/engine/bot.ts) leads a throw about one time in six, and
// mostly a random one, so at a big table a throw that stands is rare. This
// player, when it leads and some group of its hand holds two kinds or more
// (so two units or more), nearly always leads several units of one group:
//
//   sure    more often than not, units that no other hand can beat (a
//           simulation may read the other hands; a real player may not). Such
//           a throw always stands, in some split. Most of the time it first
//           looks for two such units whose cards split canonically with a
//           beaten unit (K K K + Q Q is canonically K K Q Q + K, and the single
//           K may be beaten), so the throw stands only in another split (rules
//           9.2); otherwise it picks units one at a time from what is left.
//   risky   otherwise, units or cards of one group picked without looking at
//           the other hands: the top of the group, a few units, a random
//           handful, or the whole group. It may stand or fail.
//
// Following, and everything before the tricks, is the engine bot's. Every
// random choice comes from the `rng` it is given, so the same state and the
// same numbers always give the same move.

import {
  asSingleUnit,
  botPlay,
  botViewOf,
  candidateUnits,
  canonicalSplit,
  compareUnits,
  ctxOf,
  groupOf,
  holdsBeater,
  kindOf,
  positionOf,
  removeCards,
  shuffle,
} from '../../src/engine/index';
import type { CardId, Ctx, Group, RoundState, Unit } from '../../src/engine/index';

export interface ThrowBotOptions {
  throwChance: number; // when a group holds two kinds or more: lead several units
  sureChance: number; // of those throws, the share built to stand
  hiddenChance: number; // a sure throw standing only in a non-canonical split, when one is found
}

export const THROW_BOT_DEFAULTS: ThrowBotOptions = { throwChance: 0.92, sureChance: 0.6, hiddenChance: 0.9 };

// Sure throws tried per lead, and the most units in one.
const SURE_TRIES = 12;
const MOST_UNITS = 5;
// The largest random handful or top-of-the-group pick in a risky throw.
const LONGEST_RISKY = 10;

const pick = <T>(items: readonly T[], rng: () => number): T => items[Math.floor(rng() * items.length)];

// The hand's groups that hold two kinds or more, each as its cards (hand order).
function throwableGroups(hand: readonly CardId[], ctx: Ctx): CardId[][] {
  const byGroup = new Map<Group, CardId[]>();
  for (const id of hand) {
    const g = groupOf(kindOf(id), ctx);
    let cards = byGroup.get(g);
    if (!cards) byGroup.set(g, (cards = []));
    cards.push(id);
  }
  return [...byGroup.values()].filter((cards) => new Set(cards.map(kindOf)).size >= 2);
}

// Whether another hand can beat the unit (rules 9.2). It depends only on the
// unit's group, shape and top, so each is looked up once per lead.
function beatenBy(state: RoundState, seat: number, ctx: Ctx): (u: Unit) => boolean {
  const seen = new Map<string, boolean>();
  return (u) => {
    const key = `${u.group}:${u.width}x${u.length}@${u.top}`;
    let beaten = seen.get(key);
    if (beaten === undefined) {
      beaten = state.hands.some((hand, s) => s !== seat && holdsBeater(u, hand, ctx));
      seen.set(key, beaten);
    }
    return beaten;
  };
}

// Units picked one at a time at random from what is left of `group`, each
// passing `allowed`, up to `count` of them. Null when fewer than two were found
// or the cards picked happen to form one unit.
function unitsFrom(group: readonly CardId[], count: number, allowed: (u: Unit) => boolean, ctx: Ctx, rng: () => number): CardId[] | null {
  let left = group.slice();
  const chosen: CardId[] = [];
  let units = 0;
  while (units < count) {
    const options = candidateUnits(left, ctx).filter(allowed);
    if (options.length === 0) break;
    const u = pick(options, rng);
    chosen.push(...u.cards);
    left = removeCards(left, u.cards);
    units++;
  }
  return units >= 2 && asSingleUnit(chosen, ctx) === null ? chosen : null;
}

// Two unbeaten units of width two or more whose cards together split
// canonically with a beaten unit: the canonical split merges part of one into
// the other (KKK + QQ is canonically KKQQ + K, and the single K may be beaten),
// so the throw stands only in another split. Needs three decks or more.
function hiddenThrows(group: readonly CardId[], beaten: (u: Unit) => boolean, ctx: Ctx): CardId[][] {
  const out: CardId[][] = [];
  for (const a of candidateUnits(group, ctx)) {
    if (a.width < 2 || beaten(a)) continue;
    for (const b of candidateUnits(removeCards(group, a.cards), ctx)) {
      // Each pair once: b is never larger than a.
      if (b.width < 2 || beaten(b) || compareUnits(b, a) < 0) continue;
      const cards = [...a.cards, ...b.cards];
      if (asSingleUnit(cards, ctx) === null && canonicalSplit(cards, ctx).some(beaten)) out.push(cards);
    }
  }
  return out;
}

// A throw of units no other hand can beat, or null when none is found. The
// same cards split as the units picked have no beaten unit, so the throw stands.
export function sureThrow(state: RoundState, seat: number, rng: () => number, options: ThrowBotOptions = THROW_BOT_DEFAULTS): CardId[] | null {
  const ctx = ctxOf(state);
  const groups = throwableGroups(state.hands[seat], ctx);
  if (groups.length === 0) return null;
  const beaten = beatenBy(state, seat, ctx);
  if (rng() < options.hiddenChance) {
    const hidden = groups.flatMap((group) => hiddenThrows(group, beaten, ctx));
    if (hidden.length > 0) return pick(hidden, rng);
  }
  const found: CardId[][] = [];
  for (let i = 0; i < SURE_TRIES; i++) {
    const count = 2 + Math.floor(rng() * (MOST_UNITS - 1));
    const cards = unitsFrom(pick(groups, rng), count, (u) => !beaten(u), ctx, rng);
    if (cards !== null) found.push(cards);
  }
  return found.length === 0 ? null : pick(found, rng);
}

// Several units of one group picked without looking at the other hands, or
// null when no group holds two kinds.
export function riskyThrow(state: RoundState, seat: number, rng: () => number): CardId[] | null {
  const ctx = ctxOf(state);
  const groups = throwableGroups(state.hands[seat], ctx);
  if (groups.length === 0) return null;
  const group = pick(groups, rng);
  const size = 2 + Math.floor(rng() * (Math.min(group.length, LONGEST_RISKY) - 1));
  const style = rng();
  let chosen: CardId[];
  if (style < 0.35) {
    // The group's highest cards.
    chosen = [...group].sort((a, b) => positionOf(kindOf(b), ctx) - positionOf(kindOf(a), ctx) || a - b).slice(0, size);
  } else if (style < 0.7) {
    // A few units of the group, beaten or not.
    chosen = unitsFrom(group, 2 + Math.floor(rng() * (MOST_UNITS - 1)), () => true, ctx, rng) ?? group.slice(0, size);
  } else if (style < 0.9) {
    chosen = shuffle(group, rng).slice(0, size);
  } else {
    chosen = group.slice();
  }
  return asThrow(chosen, group, ctx, rng);
}

// A pick that happens to be one unit gets another card of the group that
// breaks it up, or, when there is none (the whole group is one tractor), loses one.
function asThrow(chosen: CardId[], group: readonly CardId[], ctx: Ctx, rng: () => number): CardId[] {
  const one = asSingleUnit(chosen, ctx);
  if (one === null) return chosen;
  const taken = new Set(chosen);
  const kinds = new Set(one.kinds);
  const extra = group.filter((id) => !taken.has(id) && (one.length > 1 || !kinds.has(kindOf(id))));
  if (extra.length > 0) return [...chosen, pick(extra, rng)];
  const out = chosen.slice();
  out.splice(Math.floor(rng() * out.length), 1);
  return out;
}

// The move for the seat whose turn it is in the playing phase.
export function throwBotPlay(state: RoundState, seat: number, rng: () => number, options: ThrowBotOptions = THROW_BOT_DEFAULTS): CardId[] {
  const view = botViewOf(state, seat);
  if (view.leadUnits !== null) return botPlay(view, rng);
  if (throwableGroups(view.hand, view.ctx).length > 0 && rng() < options.throwChance) {
    const cards = (rng() < options.sureChance ? sureThrow(state, seat, rng, options) : null) ?? riskyThrow(state, seat, rng);
    if (cards !== null) return cards;
  }
  return botPlay(view, rng);
}
