import { describe, expect, it } from 'vitest';
import { BIG_JOKER, SMALL_JOKER, SUITS, buildDeck, cardId, kindOf, makeKind, removeCards, shuffle, suitOfKind } from '../../src/engine/cards';
import type { CardId } from '../../src/engine/cards';
import { formatCards } from '../../src/engine/notation';
import { cardsInGroup, groupOf, positionOf } from '../../src/engine/order';
import type { Ctx, Group, Trump } from '../../src/engine/order';
import { candidateUnits, canonicalSplit, compareUnits, sameShape, unitSize } from '../../src/engine/units';
import type { Unit } from '../../src/engine/units';
import { checkThrow, holdsBeater, resolveLead } from '../../src/engine/throw';
import { c, ctx, unit } from '../helpers';

const x = ctx(2, 'S'); // hearts, clubs, diamonds are plain; level 2
const L7S = ctx(7, 'S');
const hands = (...h: string[]) => h.map(c);
const fmt = (units: readonly Unit[]) => units.map((u) => formatCards(u.cards));
const shapes = (units: readonly Unit[]) => units.map((u) => [u.width, u.length]);
const sorted = (ids: readonly CardId[]) => [...ids].sort((a, b) => a - b);

function seededRng(seed: number): () => number {
  let s = seed;
  return () => (s = (s * 16807) % 2147483647) / 2147483647;
}

describe('the plan examples', () => {
  it('knows what beats a unit', () => {
    expect(holdsBeater(unit('QH QH', x), c('KH KH 3D'), x)).toBe(true);
    expect(holdsBeater(unit('QH QH', x), c('KH 3H AH'), x)).toBe(false);
    expect(holdsBeater(unit('QH QH', x), c('KH KH KH'), x)).toBe(true); // a triple contains a pair
    expect(holdsBeater(unit('QH QH JH JH', x), c('AH AH KH KH'), x)).toBe(true);
    expect(holdsBeater(unit('QH QH JH JH', x), c('AH AH 10H 10H'), x)).toBe(false);
    expect(holdsBeater(unit('KH', x), c('AS BJ'), x)).toBe(false); // other group
    expect(holdsBeater(unit('KH', x), c('AH'), x)).toBe(true);
    expect(holdsBeater(unit('AH', x), c('AH'), x)).toBe(false); // equal is not higher
  });

  it('fails the rules example and forces the beaten pair', () => {
    const r = checkThrow(c('AH AH QH QH'), 0, hands('AH AH QH QH', '3H 4H', 'KH KH 5H', '6H'), x);
    expect(r.stands).toBe(false);
    expect(formatCards(r.forced!.cards)).toBe('QH QH');
    expect(r.beatenBy).toBe(2);
  });

  it('does not care that a throw can be trumped', () => {
    const r = checkThrow(c('AH AH QH QH'), 0, hands('AH AH QH QH', '3S 3S 4S 4S', '5H 6H', '7H'), x);
    expect(r.stands).toBe(true);
    expect(r.units.map((u) => [u.width, u.length])).toEqual([[2, 1], [2, 1]]);
  });

  it('checks a trump throw against other trump', () => {
    const t = ctx(7, 'S');
    const r = checkThrow(c('BJ AS'), 0, hands('BJ AS', '7H 3D', '4D', '5D'), t);
    expect(r.stands).toBe(false);
    expect(formatCards(r.forced!.cards)).toBe('AS');
    expect(r.beatenBy).toBe(1);
  });

  it('uses another split when the canonical one is beaten', () => {
    // three decks: canonical is tractor KKQQJJ + single K; the single K is beaten by the ace
    const r = checkThrow(c('KH KH KH QH QH JH JH'), 0, hands('KH KH KH QH QH JH JH', 'AH 3H', '4H', '5H'), x);
    expect(r.stands).toBe(true);
    expect(r.units.map((u) => [u.width, u.length])).toEqual([[2, 2], [3, 1]]); // QQJJ + KKK, not KKK + QQ + JJ
  });

  it('forces the fewest cards, then the lowest', () => {
    const r = checkThrow(c('KH 3H 3H'), 0, hands('KH 3H 3H', 'AH 5H 5H', '4H', '6H'), x);
    expect(formatCards(r.forced!.cards)).toBe('KH');
    const r2 = checkThrow(c('KH 9H'), 0, hands('KH 9H', '4H', 'AH', '6H'), x);
    expect(formatCards(r2.forced!.cards)).toBe('9H');
    expect(r2.beatenBy).toBe(2);
  });

  it('resolves leads', () => {
    expect(resolveLead([], 0, hands('', '', '', ''), x)).toEqual({ ok: false, error: 'empty' });
    expect(resolveLead(c('AH AS'), 0, hands('AH AS', '', '', ''), x)).toEqual({ ok: false, error: 'mixed-groups' });
    const one = resolveLead(c('5H 5H 6H 6H'), 0, hands('5H 5H 6H 6H', 'AH AH KH KH', '', ''), x);
    expect(one).toMatchObject({ ok: true, failedThrow: null }); // a single unit is never a throw
    const bad = resolveLead(c('AH AH QH QH'), 0, hands('AH AH QH QH', '3H', 'KH KH', '6H'), x);
    expect(bad).toMatchObject({ ok: true, failedThrow: { seat: 0, beatenBy: 2 } });
    if (bad.ok) expect(formatCards(bad.played)).toBe('QH QH');
  });

  it('stays fast on a large failing throw', () => {
    const big = c('AH AH KH KH QH QH JH JH 10H 10H 9H 9H 8H 7H 6H 5H');
    const t0 = performance.now();
    checkThrow(big, 0, hands(formatCards(big), 'AH', '4H', '3H'), x);
    expect(performance.now() - t0).toBeLessThan(300);
  });
});

describe('holdsBeater (docs/rules.md section 9.2, "beaten")', () => {
  it('counts wider and longer holdings', () => {
    expect(holdsBeater(unit('QH QH JH JH', x), c('AH AH AH KH KH KH'), x)).toBe(true); // a triple tractor holds a pair tractor
    expect(holdsBeater(unit('QH QH JH JH', x), c('AH AH KH KH QH QH'), x)).toBe(true); // a three-pair tractor holds two-pair ones
    expect(holdsBeater(unit('QH QH JH JH', x), c('KH KH QH QH'), x)).toBe(true);
    expect(holdsBeater(unit('QH QH JH JH', x), c('QH QH JH JH'), x)).toBe(false); // the same top is not higher
    expect(holdsBeater(unit('9H 9H 9H 9H', x), c('JH JH JH JH JH'), x)).toBe(true); // five of a kind holds four
    expect(holdsBeater(unit('9H 9H 9H 9H', x), c('JH JH JH KH KH KH AH AH AH'), x)).toBe(false);
    expect(holdsBeater(unit('9H 9H 8H 8H 7H 7H', x), c('AH AH KH KH 5H 5H 4H 4H 3H 3H'), x)).toBe(false); // too short above, too low below
  });

  it('skips only the level rank when looking for a tractor', () => {
    const l4 = ctx(4, 'S');
    expect(holdsBeater(unit('2C 2C 3C 3C', l4), c('3C 3C 5C 5C'), l4)).toBe(true);
    const l9 = ctx(9, 'S');
    expect(holdsBeater(unit('2C 2C 3C 3C', l9), c('3C 3C 5C 5C'), l9)).toBe(false); // at level 9 the 4 lies between
  });

  it('reads the top of the trump group as one ladder', () => {
    expect(holdsBeater(unit('AS AS 7H 7H', L7S), c('7D 7D 7S 7S'), L7S)).toBe(true);
    expect(holdsBeater(unit('7H 7H 7S 7S', L7S), c('SJ SJ BJ BJ'), L7S)).toBe(true);
    expect(holdsBeater(unit('AS AS', L7S), c('7C 7C'), L7S)).toBe(true); // an off-suit level pair is above the trump ace
    expect(holdsBeater(unit('SJ SJ', L7S), c('BJ BJ'), L7S)).toBe(true);
    expect(holdsBeater(unit('SJ SJ', L7S), c('BJ SJ'), L7S)).toBe(false);
  });

  it('never pairs off-suit level cards of different suits', () => {
    expect(holdsBeater(unit('AS AS', L7S), c('7H 7D'), L7S)).toBe(false);
    expect(holdsBeater(unit('AS AS KS KS', L7S), c('7H 7D AS AS'), L7S)).toBe(false);
    expect(holdsBeater(unit('7H', L7S), c('7D'), L7S)).toBe(false); // same position: equal, not higher
    expect(holdsBeater(unit('7H', L7S), c('7S'), L7S)).toBe(true);
  });

  it('works in no-trump, where every level card shares the bottom of the trump group', () => {
    const nt = ctx(7, 'NT');
    expect(holdsBeater(unit('7H 7H', nt), c('7S 7S'), nt)).toBe(false);
    expect(holdsBeater(unit('7H 7H', nt), c('SJ SJ'), nt)).toBe(true);
    expect(holdsBeater(unit('7H 7H SJ SJ', nt), c('7D 7D SJ SJ BJ BJ'), nt)).toBe(true);
    expect(holdsBeater(unit('AH', nt), c('7H SJ BJ'), nt)).toBe(false); // trump does not beat a plain-suit unit
  });

  it('beats nothing with an empty hand or cards of other groups only', () => {
    expect(holdsBeater(unit('3H', x), [], x)).toBe(false);
    expect(holdsBeater(unit('3H', x), c('AS BJ 2H AD AC'), x)).toBe(false); // 2H is trump at level 2
  });
});

describe('checkThrow (docs/rules.md section 9.2)', () => {
  it('keeps the canonical split when nothing beats it', () => {
    const cards = c('AH AH AH KH KH 9H');
    const r = checkThrow(cards, 1, hands('3H', formatCards(cards), '4H 4H', 'AS AS'), x);
    expect(r).toEqual({ stands: true, units: canonicalSplit(cards, x), forced: null, beatenBy: null });
  });

  it('reads the rules 8.1 example as a throw: the triple and the pair stand when the single 3 does not', () => {
    // canonical is 3D3D2D2D + 3D; the 5D beats the single 3D, but nobody holds a pair or a triple
    const r = checkThrow(c('3D 3D 3D 2D 2D'), 0, hands('3D 3D 3D 2D 2D', '5D', '6D 9D', 'AS AS'), L7S);
    expect(r.stands).toBe(true);
    expect(fmt(r.units)).toEqual(['3D 3D 3D', '2D 2D']);
  });

  it('covers exactly the thrown cards with the chosen split', () => {
    const cards = c('KH QH KH JH KH QH JH');
    const r = checkThrow(cards, 0, hands(formatCards(cards), 'AH 3H', '4H', '5H'), x);
    expect(r.stands).toBe(true);
    expect(sorted(r.units.flatMap((u) => u.cards))).toEqual(sorted(cards));
    expect(fmt(r.units)).toEqual(['QH QH JH JH', 'KH KH KH']);
  });

  it('breaks ties at the shared level position by suit order', () => {
    const fails = checkThrow(c('7D 7H'), 0, hands('7D 7H', '3D', '7S', '4D'), L7S);
    expect(fails.stands).toBe(false);
    expect(formatCards(fails.forced!.cards)).toBe('7H'); // same size, same top: hearts before diamonds
    expect(fails.beatenBy).toBe(2);
    const stands = checkThrow(c('7D 7H'), 0, hands('7D 7H', '7C', 'AS', '4D'), L7S); // 7C only ties
    expect(stands.stands).toBe(true);
    expect(fmt(stands.units)).toEqual(['7H', '7D']);
    const nt = checkThrow(c('7D 7C BJ'), 0, hands('7D 7C BJ', 'SJ', '', ''), ctx(7, 'NT'));
    expect(formatCards(nt.forced!.cards)).toBe('7C');
  });

  it('forces only a beaten unit, however small the unbeaten ones are', () => {
    const r = checkThrow(c('AH KH KH'), 0, hands('AH KH KH', 'AH AH', '3H', '4H'), x);
    expect(r.stands).toBe(false);
    expect(formatCards(r.forced!.cards)).toBe('KH KH');
    expect(r.beatenBy).toBe(1);
    expect(fmt(r.units)).toEqual(['KH KH', 'AH']); // the canonical split
  });

  it('forces the lowest of several beaten units of the same size', () => {
    const r = checkThrow(c('JH JH 9H 9H 6H 6H'), 0, hands('JH JH 9H 9H 6H 6H', 'QH QH'), x);
    expect(formatCards(r.forced!.cards)).toBe('6H 6H');
  });

  it('names the first player after the leader who beats the forced unit, wrapping round', () => {
    const cards = c('QH 5H 5H');
    // seat 1 beats only the pair, seat 3 beats the forced single; the leader sits at 2
    const r = checkThrow(cards, 2, hands('AH', '6H 6H', 'QH 5H 5H', '3H 4H', 'KH'), x);
    expect(formatCards(r.forced!.cards)).toBe('QH');
    expect(r.beatenBy).toBe(4);
    const wrap = checkThrow(cards, 2, hands('AH', '6H 6H', 'QH 5H 5H', '3H 4H', '2H'), x);
    expect(wrap.beatenBy).toBe(0);
  });

  it('ignores the leader\'s own hand', () => {
    const r = checkThrow(c('KH QH'), 0, hands('AH AH KH QH', '3H', '4H', '5H'), x);
    expect(r.stands).toBe(true);
    expect(fmt(r.units)).toEqual(['KH', 'QH']);
  });

  it('handles wide sets with many decks', () => {
    const cards = c('AH AH AH AH KH');
    const stands = checkThrow(cards, 0, hands('AH AH AH AH KH', 'QH QH QH', '3H', 'JH'), x);
    expect(stands).toMatchObject({ stands: true, forced: null });
    expect(shapes(stands.units)).toEqual([[4, 1], [1, 1]]);
    const fails = checkThrow(cards, 0, hands('AH AH AH AH KH', 'QH QH QH', '3H', 'AH'), x);
    expect(formatCards(fails.forced!.cards)).toBe('KH');
    expect(fails.beatenBy).toBe(3);
  });

  it('prefers the coarser split that stands', () => {
    // canonical AAAA KKKK (width 4, length 2) is beaten by nothing: it stands as one tractor
    const cards = c('KH KH KH KH AH AH AH AH');
    expect(shapes(checkThrow(cards, 0, hands(formatCards(cards), 'QH QH QH QH', 'JH JH JH JH'), x).units)).toEqual([[4, 2]]);
    // the throw 9999 8888 + 3: the 3 is beaten, and no split saves it
    const r = checkThrow(c('9H 9H 9H 9H 8H 8H 8H 8H 3H'), 0, hands('9H 9H 9H 9H 8H 8H 8H 8H 3H', '4H'), x);
    expect(r.stands).toBe(false);
    expect(formatCards(r.forced!.cards)).toBe('3H');
  });

  it('refuses cards that are not a non-empty set of one group', () => {
    expect(() => checkThrow([], 0, hands('', ''), x)).toThrow();
    expect(() => checkThrow(c('AH AS'), 0, hands('AH AS', ''), x)).toThrow();
  });

  it('does not change its inputs and returns plain data', () => {
    const cards = c('KH KH KH QH QH JH JH');
    const hs = hands('KH KH KH QH QH JH JH', 'AH 3H', '4H', '5H');
    const before = JSON.stringify([cards, hs]);
    const r = checkThrow(cards, 0, hs, x);
    expect(JSON.stringify([cards, hs])).toBe(before);
    expect(JSON.parse(JSON.stringify(r))).toEqual(r);
  });
});

describe('resolveLead', () => {
  it('plays a single unit as it is, even one that others can beat', () => {
    const r = resolveLead(c('9H 9H'), 0, hands('9H 9H 3D', 'AH AH', '', ''), x);
    expect(r).toEqual({ ok: true, units: [unit('9H 9H', x)], played: c('9H 9H'), failedThrow: null });
  });

  it('plays all the cards of a throw that stands, in its chosen split', () => {
    const cards = c('KH KH KH QH QH JH JH');
    const r = resolveLead(cards, 0, hands('KH KH KH QH QH JH JH 3D', 'AH 3H', '4H', '5H'), x);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.failedThrow).toBeNull();
    expect(fmt(r.units)).toEqual(['QH QH JH JH', 'KH KH KH']);
    expect(sorted(r.played)).toEqual(sorted(cards));
  });

  it('records a failed throw and plays only the forced unit', () => {
    const cards = c('AH AH QH QH');
    const r = resolveLead(cards, 1, hands('3H', 'AH AH QH QH', '4H', 'KH KH'), x);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(fmt(r.units)).toEqual(['QH QH']);
    expect(formatCards(r.played)).toBe('QH QH');
    expect(r.failedThrow).toEqual({ seat: 1, attempted: cards, forced: r.played, beatenBy: 3 });
    expect(JSON.parse(JSON.stringify(r))).toEqual(r);
  });

  it('treats level cards as trump when checking groups', () => {
    expect(resolveLead(c('7H AH'), 0, hands('7H AH', '', '', ''), L7S)).toEqual({ ok: false, error: 'mixed-groups' });
    const trump = resolveLead(c('7H AS SJ'), 0, hands('7H AS SJ', '3D', '', ''), L7S);
    expect(trump).toMatchObject({ ok: true, failedThrow: null });
    if (trump.ok) expect(fmt(trump.units)).toEqual(['SJ', '7H', 'AS']);
  });

  it('treats two off-suit level cards of different suits as a throw, not a pair', () => {
    const r = resolveLead(c('7H 7D'), 0, hands('7H 7D', '7S', '', ''), L7S);
    expect(r).toMatchObject({ ok: true, failedThrow: { seat: 0, beatenBy: 1 } });
    if (r.ok) expect(formatCards(r.played)).toBe('7H');
  });
});

// A slow reference read straight from the rules, to check the search against.
// "Beaten": some other hand can form a unit of the same shape with a higher top.
function beatenRef(u: Unit, hs: readonly CardId[][], leader: number, seat: number | null, x: Ctx): boolean {
  return hs.some((h, s) => s !== leader && (seat === null || s === seat) &&
    candidateUnits(cardsInGroup(h, u.group, x), x).some((v) => sameShape(v, u) && v.top > u.top));
}

// Every split, each listed largest unit first.
function allSplits(cards: readonly CardId[], x: Ctx, bound: Unit | null = null): Unit[][] {
  if (cards.length === 0) return [[]];
  const out: Unit[][] = [];
  for (const u of candidateUnits(cards, x)) {
    if (bound !== null && compareUnits(u, bound) < 0) continue;
    for (const rest of allSplits(removeCards(cards, u.cards), x, u)) out.push([u, ...rest]);
  }
  return out;
}

// Split order (rules 8.1): unit by unit, the larger unit at the first difference comes first.
function splitOrder(a: readonly Unit[], b: readonly Unit[]): number {
  for (let i = 0; i < Math.min(a.length, b.length); i++) {
    const d = compareUnits(a[i], b[i]);
    if (d !== 0) return d;
  }
  return a.length - b.length;
}

type Outcome = 'canonical' | 'other' | 'fails';

// checkThrow against the reference: the first unbeaten split in split order
// when there is one; otherwise the canonical split, the forced unit picked by
// the rules' tie-breaks, and the first player after the leader who beats it.
function crossCheck(cards: readonly CardId[], leader: number, hs: readonly CardId[][], x: Ctx): Outcome {
  const r = checkThrow(cards, leader, hs, x);
  const valid = allSplits(cards, x).sort(splitOrder).filter((s) => s.every((u) => !beatenRef(u, hs, leader, null, x)));
  const canonical = canonicalSplit(cards, x);
  const label = `${formatCards(cards)} | level ${x.level} trump ${x.trump} | leader ${leader} | ${hs.map((h) => formatCards(h)).join(' / ')}`;
  if (valid.length > 0) {
    expect(r.stands, label).toBe(true);
    expect(fmt(r.units), label).toEqual(fmt(valid[0]));
    expect(r.forced, label).toBeNull();
    expect(r.beatenBy, label).toBeNull();
    expect(sorted(r.units.flatMap((u) => u.cards)), label).toEqual(sorted(cards));
    return splitOrder(valid[0], canonical) === 0 ? 'canonical' : 'other';
  }
  expect(r.stands, label).toBe(false);
  expect(fmt(r.units), label).toEqual(fmt(canonical));
  const beaten = canonical.filter((u) => beatenRef(u, hs, leader, null, x));
  // Rules 9.2: the fewest cards, then the lowest top, then suit order ♠ ♥ ♣ ♦ (rules 8.1):
  // going down from the shared top, the first cards that differ are compared by suit.
  const suitRank = (kind: number) => {
    const suit = suitOfKind(kind);
    return suit === null ? SUITS.length : SUITS.indexOf(suit);
  };
  const suitOrder = (a: Unit, b: Unit) => {
    for (let i = 0; i < Math.min(a.kinds.length, b.kinds.length); i++) {
      if (a.kinds[i] !== b.kinds[i]) return suitRank(a.kinds[i]) - suitRank(b.kinds[i]);
    }
    return 0;
  };
  const forced = [...beaten].sort((a, b) => unitSize(a) - unitSize(b) || a.top - b.top || suitOrder(a, b))[0];
  expect(formatCards(r.forced!.cards), label).toBe(formatCards(forced.cards));
  let named = -1;
  for (let step = 1; step < hs.length && named < 0; step++) {
    const seat = (leader + step) % hs.length;
    if (beatenRef(forced, hs, leader, seat, x)) named = seat;
  }
  expect(r.beatenBy, label).toBe(named);
  return 'fails';
}

describe('against a slow reference on random deals', () => {
  const TRUMPS: readonly Trump[] = ['S', 'H', 'C', 'D', 'NT'];
  const GROUPS: readonly Group[] = ['T', 'S', 'H', 'C', 'D'];

  it('agrees on random parts of dealt hands', () => {
    const rng = seededRng(29);
    const seen: Record<Outcome, number> = { canonical: 0, other: 0, fails: 0 };
    for (let i = 0; i < 400; i++) {
      const decks = 2 + (i % 3); // 2..4
      const players = 4 + (i % 3);
      const x = ctx(2 + Math.floor(rng() * 13), TRUMPS[Math.floor(rng() * TRUMPS.length)]);
      // A few kinds only (the jokers, the level cards and four neighbouring ranks of
      // two suits), so sets, tractors and beaters are common.
      const low = 2 + Math.floor(rng() * 10);
      const few = new Set([SMALL_JOKER, BIG_JOKER, ...SUITS.map((s) => makeKind(s, x.level))]);
      for (const s of [SUITS[i % 4], SUITS[(i + 1) % 4]]) for (let r = low; r < low + 4; r++) few.add(makeKind(s, r));
      const pool = shuffle(buildDeck(decks).filter((id) => few.has(kindOf(id))), rng);
      const size = Math.floor(pool.length / players);
      const hs = Array.from({ length: players }, (_, s) => pool.slice(s * size, (s + 1) * size));
      const leader = Math.floor(rng() * players);
      const groups = GROUPS.filter((g) => cardsInGroup(hs[leader], g, x).length >= 2);
      if (groups.length === 0) continue;
      const inGroup = cardsInGroup(hs[leader], groups[Math.floor(rng() * groups.length)], x);
      const cards = shuffle(inGroup, rng).slice(0, 2 + Math.floor(rng() * Math.min(8, inGroup.length - 1)));
      seen[crossCheck(cards, leader, hs, x)]++;
    }
    expect(seen.canonical).toBeGreaterThan(10);
    expect(seen.fails).toBeGreaterThan(100);
  }, 20000);

  it('agrees on throws built so that another split often has to stand in for the canonical one', () => {
    // A throw of a few neighbouring kinds in 1..4 copies each, against players holding
    // mostly single cards from anywhere in the group: the canonical split often leaves
    // a beaten single that a coarser recombination absorbs.
    const rng = seededRng(31);
    const seen: Record<Outcome, number> = { canonical: 0, other: 0, fails: 0 };
    for (let i = 0; i < 400; i++) {
      const x = ctx(2 + Math.floor(rng() * 13), TRUMPS[Math.floor(rng() * TRUMPS.length)]);
      const group = GROUPS[Math.floor(rng() * GROUPS.length)];
      const kinds = buildDeck(1)
        .filter((kind) => groupOf(kind, x) === group)
        .sort((a, b) => positionOf(a, x) - positionOf(b, x) || a - b);
      if (kinds.length < 3) continue; // the trump suit's own plain group is empty
      const length = 2 + Math.floor(rng() * 3);
      const start = Math.floor(rng() * (kinds.length - length + 1));
      const cards: CardId[] = [];
      for (const kind of kinds.slice(start, start + length)) {
        const copies = 1 + Math.floor(rng() * 4);
        for (let d = 0; d < copies && cards.length < 10; d++) cards.push(cardId(kind, d));
      }
      const others = Array.from({ length: 3 }, () => {
        const hand: CardId[] = [];
        for (let j = 0; j < 3; j++) {
          const kind = kinds[Math.floor(rng() * kinds.length)];
          const copies = rng() < 0.75 ? 1 : 2;
          for (let d = 0; d < copies; d++) hand.push(cardId(kind, 4 + hand.length));
        }
        return hand;
      });
      const leader = i % 4;
      const hs = [...others.slice(0, leader), cards, ...others.slice(leader)];
      seen[crossCheck(cards, leader, hs, x)]++;
    }
    expect(seen.canonical).toBeGreaterThan(30);
    expect(seen.other).toBeGreaterThan(30);
    expect(seen.fails).toBeGreaterThan(100);
  }, 20000);
});

describe('review probes', () => {
  const LA = ctx(14, 'S'); // level A, trump spades
  const nt7 = ctx(7, 'NT');

  it('judges "beaten" hand by hand: two players\' cards never add up to a beater', () => {
    const cards = c('AH QH QH JH JH');
    const split = checkThrow(cards, 0, hands('AH QH QH JH JH', 'KH KH', 'AH AH', '3D'), x);
    expect(split).toMatchObject({ stands: true, forced: null, beatenBy: null });
    expect(fmt(split.units)).toEqual(['QH QH JH JH', 'AH']);
    const together = checkThrow(cards, 0, hands('AH QH QH JH JH', 'KH KH AH AH', '', ''), x);
    expect(together.stands).toBe(false);
    expect(formatCards(together.forced!.cards)).toBe('QH QH JH JH');
    expect(together.beatenBy).toBe(1);
  });

  it('does not count a level card in its printed suit (level A, and no-trump)', () => {
    // at level A the AH is trump, so it cannot beat the KH of a hearts throw
    expect(checkThrow(c('KH QH'), 0, hands('KH QH', 'AH', 'AD AC', '3H'), LA)).toMatchObject({ stands: true });
    // in no-trump at level 7 the 7H is trump, so it cannot beat the 6H
    expect(checkThrow(c('AH 6H'), 0, hands('AH 6H', '7H 7H', '', ''), nt7)).toMatchObject({ stands: true });
    expect(checkThrow(c('AH 6H'), 0, hands('AH 6H', '7H', '8H', ''), nt7)).toMatchObject({ stands: false, beatenBy: 2 });
  });

  it('joins the top of the trump suit to the off-suit level cards at level A', () => {
    expect(unit('KS KS AH AH', LA)).toMatchObject({ width: 2, length: 2, top: 12 });
    expect(holdsBeater(unit('QS QS JS JS', LA), c('KS KS AD AD'), LA)).toBe(true);
    expect(holdsBeater(unit('KS KS AH AH', LA), c('KS KS AD AD'), LA)).toBe(false); // same top
    expect(holdsBeater(unit('KS KS AH AH', LA), c('AD AD AS AS'), LA)).toBe(true);
  });

  it('reads level 2 with trump hearts: off-suit 2s sit above the trump ace', () => {
    const h2 = ctx(2, 'H');
    const tractor = resolveLead(c('AH AH 2S 2S'), 0, hands('AH AH 2S 2S', 'SJ SJ BJ BJ', '', ''), h2);
    expect(tractor).toMatchObject({ ok: true, failedThrow: null }); // one tractor, so never a throw
    if (tractor.ok) expect(shapes(tractor.units)).toEqual([[2, 2]]);
    // a single off-suit 2 beats the KH; the tractor 2C2C AHAH stands on its own, but the KH cannot
    const r = checkThrow(c('2C 2C AH AH KH'), 0, hands('2C 2C AH AH KH', '2D 2D 3H', '', ''), h2);
    expect(r.stands).toBe(false);
    expect(fmt(r.units)).toEqual(['2C 2C AH AH', 'KH']);
    expect(formatCards(r.forced!.cards)).toBe('KH');
    expect(r.beatenBy).toBe(1);
  });

  it('needs a real pair at the shared level position for a beating tractor', () => {
    expect(holdsBeater(unit('KS KS QS QS', L7S), c('AS AS 7H 7D 7S 7S'), L7S)).toBe(false);
    expect(holdsBeater(unit('KS KS QS QS', L7S), c('AS AS 7D 7D'), L7S)).toBe(true);
  });

  it('splits two off-suit level pairs by suit order and forces only the beaten pair', () => {
    const cards = c('AS AS 7H 7H 7D 7D');
    const fails = checkThrow(cards, 0, hands('AS AS 7H 7H 7D 7D', '3D', 'SJ SJ', '4C'), L7S);
    expect(fails.stands).toBe(false);
    expect(fmt(fails.units)).toEqual(['7H 7H AS AS', '7D 7D']);
    expect(formatCards(fails.forced!.cards)).toBe('7D 7D');
    expect(fails.beatenBy).toBe(2);
    // a 7C pair only ties the 7D pair
    const stands = checkThrow(cards, 0, hands('AS AS 7H 7H 7D 7D', '3D', '7C 7C', '4C'), L7S);
    expect(stands).toMatchObject({ stands: true, forced: null, beatenBy: null });
    expect(fmt(stands.units)).toEqual(['7H 7H AS AS', '7D 7D']);
  });

  it('treats equal level pairs at the bottom of the no-trump group as ties', () => {
    const r = checkThrow(c('7H 7H SJ SJ BJ'), 0, hands('7H 7H SJ SJ BJ', '7S 7S SJ SJ', 'AS', '3D'), nt7);
    expect(r).toMatchObject({ stands: true, forced: null, beatenBy: null });
    expect(fmt(r.units)).toEqual(['SJ SJ 7H 7H', 'BJ']);
  });

  it('handles triple tractors and wider sets with many decks', () => {
    expect(holdsBeater(unit('QH QH QH JH JH JH', x), c('AH AH AH AH KH KH KH'), x)).toBe(true);
    expect(holdsBeater(unit('QH QH QH JH JH JH', x), c('AH AH KH KH KH KH'), x)).toBe(false);
    expect(holdsBeater(unit('9H 9H 9H 8H 8H 8H 7H 7H 7H', x), c('KH KH KH KH QH QH QH QH JH JH JH 10H 10H 10H'), x)).toBe(true);
    expect(holdsBeater(unit('9H 9H 9H 9H 9H', x), c('10H 10H 10H 10H 10H 10H'), x)).toBe(true);
    expect(holdsBeater(unit('9H 9H 9H 9H 9H', x), c('10H 10H 10H 10H JH JH JH JH'), x)).toBe(false);
    expect(holdsBeater(unit('KH KH KH KH KH KH KH KH', x), c('AH AH AH AH AH AH AH AH'), x)).toBe(true);
    const cards = c('QH QH QH JH JH JH AH');
    const stands = checkThrow(cards, 0, hands('QH QH QH JH JH JH AH', 'KH KH KH AH AH', '3H'), x);
    expect(stands).toMatchObject({ stands: true, forced: null });
    expect(fmt(stands.units)).toEqual(['QH QH QH JH JH JH', 'AH']);
    const fails = checkThrow(cards, 0, hands('QH QH QH JH JH JH AH', 'KH KH KH AH AH AH', '3H'), x);
    expect(fails.stands).toBe(false);
    expect(formatCards(fails.forced!.cards)).toBe('QH QH QH JH JH JH'); // the only beaten unit, however big
    expect(fails.beatenBy).toBe(1);
  });

  it('wraps from the last seat to seat 0 when naming the player', () => {
    const r = checkThrow(c('AH QH'), 3, hands('KH', '3H', '4H', 'AH QH'), x);
    expect(r).toMatchObject({ stands: false, beatenBy: 0 });
    expect(formatCards(r.forced!.cards)).toBe('QH');
  });

  it('lets a minimal throw stand when nobody else holds the group', () => {
    const r = checkThrow(c('4H 3H'), 0, hands('4H 3H', '', 'AS', '2H'), x);
    expect(r).toMatchObject({ stands: true, forced: null, beatenBy: null });
    expect(fmt(r.units)).toEqual(['4H', '3H']);
  });

  it('never writes to its inputs (frozen arrays)', () => {
    const freeze = (ids: CardId[]) => Object.freeze(ids);
    const cards = freeze(c('KH KH KH QH QH JH JH'));
    const standing = Object.freeze(hands('KH KH KH QH QH JH JH', 'AH 3H', '4H', '5H').map(freeze));
    const failing = Object.freeze(hands('KH KH KH QH QH JH JH', 'AH AH AH KH', '4H', '5H').map(freeze));
    expect(() => resolveLead(cards, 0, standing, x)).not.toThrow();
    expect(() => resolveLead(cards, 0, failing, x)).not.toThrow();
    expect(resolveLead(cards, 0, failing, x)).toMatchObject({ ok: true, failedThrow: { seat: 0, beatenBy: 1 } });
  });

  it('breaks a same-size, same-top tie by suit order even when the widths differ (rules 9.2)', () => {
    // Four decks, level 7, trump spades. The canonical split is 7D7D7D7D, then 7H7H ASAS:
    // both 4 cards with top 12 (the shared off-suit level position), and 7S7S7S7S SJSJ beats both.
    // Rules 9.2: fewest cards (tie), then the lowest top (tie), then suit order: hearts before diamonds.
    // Width is not one of the forced unit's tie-breaks.
    const r = checkThrow(c('7D 7D 7D 7D 7H 7H AS AS'), 0, hands('7D 7D 7D 7D 7H 7H AS AS', '7S 7S 7S 7S SJ SJ', '3D', '4D'), L7S);
    expect(r.stands).toBe(false);
    expect(fmt(r.units)).toEqual(['7D 7D 7D 7D', '7H 7H AS AS']);
    expect(formatCards(r.forced!.cards)).toBe('7H 7H AS AS');
    expect(r.beatenBy).toBe(1);
    // The mirror image: now the quad is the hearts unit, so suit order forces the quad.
    const mirror = checkThrow(c('7H 7H 7H 7H 7D 7D AS AS'), 0, hands('7H 7H 7H 7H 7D 7D AS AS', '7S 7S 7S 7S SJ SJ', '3D', '4D'), L7S);
    expect(mirror.stands).toBe(false);
    expect(fmt(mirror.units)).toEqual(['7H 7H 7H 7H', '7D 7D AS AS']);
    expect(formatCards(mirror.forced!.cards)).toBe('7H 7H 7H 7H');
    expect(mirror.beatenBy).toBe(1);
  });

  it('applies suit order where tied units first differ, even below a shared top card (rules 8.1, 9.2)', () => {
    // Seven decks, level 7, trump spades. The canonical split is the wider 7S7S7S 7C7C7C, then
    // 7S7S 7H7H ASAS: both 6 cards, both topped by 7S. They first differ at the shared off-suit
    // level position, 7C against 7H, and suit order puts hearts first. 7S7S SJSJSJ BJBJBJ beats
    // both, and every other split has a beaten unit too.
    const cards = c('7S 7S 7S 7S 7S 7C 7C 7C 7H 7H AS AS');
    const r = checkThrow(cards, 0, hands(formatCards(cards), '7S 7S SJ SJ SJ BJ BJ BJ', '3D', '4D'), L7S);
    expect(r.stands).toBe(false);
    expect(fmt(r.units)).toEqual(['7S 7S 7S 7C 7C 7C', '7S 7S 7H 7H AS AS']);
    expect(formatCards(r.forced!.cards)).toBe('7S 7S 7H 7H AS AS');
    expect(r.beatenBy).toBe(1);
  });

  it('forces the spade first among tied level singles at the bottom of the no-trump group (rules 9.2)', () => {
    // Level 7, no-trump: every 7 shares position 0 of the trump group. All three singles are
    // beaten by the small joker: same size, same top, so suit order picks the spade.
    const r = checkThrow(c('7D 7S 7H'), 0, hands('7D 7S 7H', '3D', 'SJ', ''), nt7);
    expect(r.stands).toBe(false);
    expect(fmt(r.units)).toEqual(['7S', '7H', '7D']);
    expect(formatCards(r.forced!.cards)).toBe('7S');
    expect(r.beatenBy).toBe(2);
    // with nobody holding trump above them, the throw stands, listed in suit order
    const stands = checkThrow(c('7D 7S'), 0, hands('7D 7S', '7C 7H', 'AH', ''), nt7);
    expect(stands).toMatchObject({ stands: true, forced: null, beatenBy: null });
    expect(fmt(stands.units)).toEqual(['7S', '7D']);
  });

  it('lets the lower top decide between beaten units of the same size but different widths', () => {
    // Four decks, level 2, trump spades. Quad and two-pair tractor both hold 4 cards.
    const low = checkThrow(c('3H 3H 3H 3H QH QH KH KH'), 0, hands('3H 3H 3H 3H QH QH KH KH', 'AH AH AH AH KH KH', '4D', '5D'), x);
    expect(low.stands).toBe(false);
    expect(fmt(low.units)).toEqual(['3H 3H 3H 3H', 'KH KH QH QH']);
    expect(formatCards(low.forced!.cards)).toBe('3H 3H 3H 3H'); // the quad is wider but lower
    expect(low.beatenBy).toBe(1);
    const high = checkThrow(c('KH KH KH KH 3H 3H 4H 4H'), 0, hands('KH KH KH KH 3H 3H 4H 4H', '4D', 'AH AH AH AH 5H 5H 6H 6H', '5D'), x);
    expect(high.stands).toBe(false);
    expect(fmt(high.units)).toEqual(['KH KH KH KH', '4H 4H 3H 3H']);
    expect(formatCards(high.forced!.cards)).toBe('4H 4H 3H 3H');
    expect(high.beatenBy).toBe(2);
  });

  it('reads a wide tractor across the top of the trump group, never adding up different suits at the shared position', () => {
    const wide = unit('AS AS AS 7H 7H 7H 7S 7S 7S SJ SJ SJ', L7S);
    expect(wide).toMatchObject({ width: 3, length: 4, top: 14 });
    expect(holdsBeater(wide, c('7C 7C 7C 7S 7S 7S SJ SJ SJ BJ BJ BJ'), L7S)).toBe(true);
    expect(holdsBeater(wide, c('KS KS KS AS AS AS 7D 7D 7D 7S 7S 7S'), L7S)).toBe(false); // top 13 is lower
    expect(holdsBeater(wide, c('7D 7D 7H 7C 7S 7S 7S SJ SJ SJ BJ BJ BJ'), L7S)).toBe(false); // 7D 7D 7H 7C is no triple
    expect(holdsBeater(wide, c('7D 7D 7D 7H 7S 7S 7S SJ SJ SJ BJ BJ BJ'), L7S)).toBe(true);
  });

  it('treats every ace as trump at level A in no-trump', () => {
    const LANT = ctx(14, 'NT');
    expect(checkThrow(c('KH QH'), 0, hands('KH QH', 'AH AD', 'SJ', ''), LANT)).toMatchObject({ stands: true });
    const r = checkThrow(c('KH QH'), 0, hands('KH QH', 'AH AD', 'KH', ''), LANT); // an equal KH only ties the KH
    expect(r).toMatchObject({ stands: false, beatenBy: 2 });
    expect(formatCards(r.forced!.cards)).toBe('QH');
  });
});

describe('speed on big tables (plan review focus 3)', () => {
  it('checks whole-group throws at 16 players and 8 decks quickly', () => {
    const rng = seededRng(3);
    const TRUMPS: readonly Trump[] = ['S', 'H', 'NT'];
    const GROUPS: readonly Group[] = ['T', 'S', 'H', 'C', 'D'];
    let slowest = 0;
    for (let deal = 0; deal < 10; deal++) {
      const x = ctx(2 + Math.floor(rng() * 13), TRUMPS[deal % TRUMPS.length]);
      const deck = shuffle(buildDeck(8), rng);
      const hs = Array.from({ length: 16 }, (_, s) => deck.slice(s * 26, (s + 1) * 26));
      for (let seat = 0; seat < 16; seat++) {
        for (const g of GROUPS) {
          const cards = cardsInGroup(hs[seat], g, x);
          if (cards.length < 2) continue;
          const t0 = performance.now();
          const r = checkThrow(cards, seat, hs, x);
          slowest = Math.max(slowest, performance.now() - t0);
          if (r.stands) expect(sorted(r.units.flatMap((u) => u.cards))).toEqual(sorted(cards));
          else expect(r.beatenBy).not.toBeNull();
        }
      }
    }
    expect(slowest).toBeLessThan(300);
  }, 20000);

  it('stays fast on long many-deck throws that no split saves', () => {
    const cases: [string, string[]][] = [
      // triples from 3 to K with only a pair of 7s: every kind can be covered by some
      // unbeaten unit, but no split covers them all
      ['3H 3H 3H 4H 4H 4H 5H 5H 5H 6H 6H 6H 7H 7H 8H 8H 8H 9H 9H 9H 10H 10H 10H JH JH JH QH QH QH KH KH KH',
        ['AH AH AH KH KH KH QH QH QH', 'AH 3H']],
      // pairs and triples mixed, with a beater for every short shape
      ['3H 3H 3H 4H 4H 5H 5H 5H 6H 6H 7H 7H 7H 8H 8H 9H 9H 9H 10H 10H JH JH JH QH QH KH KH KH',
        ['AH AH AH AH KH KH KH KH QH QH QH QH', 'AH', 'AH AH']],
      ['3H 3H 3H 3H 4H 4H 4H 5H 5H 5H 5H 6H 6H 6H 7H 7H 7H 7H 8H 8H 8H 9H 9H 9H 9H 10H 10H 10H JH JH JH JH',
        ['AH AH AH AH KH KH KH KH QH QH QH QH', 'AH AH AH', 'AD']],
    ];
    for (const [throwText, others] of cases) {
      const cards = c(throwText);
      const t0 = performance.now();
      const r = checkThrow(cards, 0, [cards, ...others.map(c)], x);
      expect(performance.now() - t0, throwText).toBeLessThan(300);
      expect(r.stands, throwText).toBe(false);
    }
  });
});
