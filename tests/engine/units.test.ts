import { describe, expect, it } from 'vitest';
import { BIG_JOKER, SMALL_JOKER, SUITS, buildDeck, cardId, kindOf, makeKind, shuffle } from '../../src/engine/cards';
import type { CardId } from '../../src/engine/cards';
import { formatCards } from '../../src/engine/notation';
import { cardsInGroup, groupOf, positionOf } from '../../src/engine/order';
import type { Ctx, Group, Trump } from '../../src/engine/order';
import {
  asSingleUnit,
  candidateUnits,
  canonicalSplit,
  compareUnits,
  maximalTractors,
  sameShape,
  singleGroup,
  unitSize,
} from '../../src/engine/units';
import type { Unit } from '../../src/engine/units';
import { c, ctx, k, split, unit } from '../helpers';

const L7S = ctx(7, 'S');
const TRUMPS: readonly Trump[] = ['S', 'H', 'C', 'D', 'NT'];
const GROUPS: readonly Group[] = ['T', 'S', 'H', 'C', 'D'];
const fmt = (units: readonly Unit[]) => units.map((u) => formatCards(u.cards));
const shapes = (units: readonly Unit[]) => units.map((u) => [u.width, u.length]);
const sorted = (ids: readonly CardId[]) => [...ids].sort((a, b) => a - b);

function seededRng(seed: number): () => number {
  let s = seed;
  return () => (s = (s * 16807) % 2147483647) / 2147483647;
}

describe('the plan examples', () => {
  it('recognises sets and tractors', () => {
    expect(unit('5H 5H 6H 6H', ctx(2, 'S'))).toMatchObject({ width: 2, length: 2, group: 'H', top: 3 });
    expect(unit('3C 3C 5C 5C', ctx(4, 'S'))).toMatchObject({ width: 2, length: 2 }); // level rank skipped
    expect(unit('3D 3D 3D 4D 4D 4D', ctx(2, 'S'))).toMatchObject({ width: 3, length: 2 });
    expect(unit('9H 9H 9H', ctx(2, 'S'))).toMatchObject({ width: 3, length: 1 });
    expect(asSingleUnit(c('3D 3D 3D 4D 4D'), ctx(2, 'S'))).toBeNull();
    expect(asSingleUnit(c('3C 3C 5C 5C'), ctx(2, 'S'))).toBeNull(); // 4 is not skipped at level 2
    expect(asSingleUnit(c('AS KH'), ctx(2, 'D'))).toBeNull(); // mixed groups
  });

  it('handles the top of the trump group', () => {
    const x = ctx(7, 'S');
    expect(unit('AS AS 7H 7H 7S 7S', x)).toMatchObject({ width: 2, length: 3, top: 13 });
    expect(unit('7S 7S SJ SJ BJ BJ', x)).toMatchObject({ width: 2, length: 3, top: 15 });
    expect(asSingleUnit(c('7H 7H 7D 7D'), x)).toBeNull(); // same position
    expect(asSingleUnit(c('7H 7D'), x)).toBeNull(); // not a pair
    expect(unit('7H 7H SJ SJ', ctx(7, 'NT'))).toMatchObject({ width: 2, length: 2 });
  });

  it('splits canonically, largest unit first', () => {
    const s = split('3D 3D 3D 2D 2D', ctx(7, 'S'));
    expect(s.map((u) => [u.width, u.length])).toEqual([[2, 2], [1, 1]]);
    expect(split('AH AH QH QH', ctx(7, 'S')).map((u) => [u.width, u.length, u.top])).toEqual([[2, 1, 11], [2, 1, 9]]);
    expect(split('KH KH KH QH QH JH JH', ctx(2, 'S')).map((u) => [u.width, u.length])).toEqual([[2, 3], [1, 1]]);
    expect(formatCards(split('AH AH QH QH', ctx(7, 'S')).flatMap((u) => u.cards))).toBe('AH AH QH QH');
  });

  it('orders units: cards, then width, then top, then suit', () => {
    const x = ctx(7, 'S');
    expect(compareUnits(unit('3H 3H 4H 4H', x), unit('AH AH AH', x))).toBeLessThan(0);
    expect(compareUnits(unit('AD AD AD AD', ctx(7, 'S')), unit('3H 3H 4H 4H', x))).toBeLessThan(0);
    expect(compareUnits(unit('KH KH', x), unit('QH QH', x))).toBeLessThan(0);
    expect(compareUnits(unit('7H', x), unit('7D', x))).toBeLessThan(0);
  });

  it('finds the tractors to outline', () => {
    const x = ctx(7, 'S');
    expect(maximalTractors(c('10C 10C 10C 9C 9C 2C KS KS QS QS 4S 5H 5H 9H 9H'), x)
      .map((u) => [u.group, u.width, u.length])).toEqual([['T', 2, 2], ['C', 2, 2]]);
    expect(maximalTractors(c('3D 3D 3D 4D 4D 4D 5D 5D'), x).map((u) => [u.width, u.length])).toEqual([[3, 2], [2, 3]]);
    const nt = maximalTractors(c('2H 2H 2S 2S SJ SJ'), ctx(2, 'NT'));
    expect(nt.map((u) => u.cards.length)).toEqual([4, 4]); // two tractors, never one of six cards
    expect(maximalTractors(c('8H 8H 6H 6H'), x).map((u) => u.length)).toEqual([2]); // 7 is the level rank
  });
});

describe('shapes', () => {
  it('measures and compares shapes', () => {
    expect(unitSize({ width: 2, length: 3 })).toBe(6);
    expect(unitSize({ width: 1, length: 1 })).toBe(1);
    expect(unitSize(unit('9H 9H 9H 9H', L7S))).toBe(4);
    expect(sameShape({ width: 2, length: 2 }, { width: 2, length: 2 })).toBe(true);
    expect(sameShape({ width: 2, length: 3 }, { width: 3, length: 2 })).toBe(false);
    expect(sameShape(unit('AH AH KH KH', L7S), unit('4D 4D 3D 3D', L7S))).toBe(true);
    expect(sameShape(unit('AH AH AH', L7S), unit('AH', L7S))).toBe(false);
  });
});

describe('singleGroup', () => {
  it('names the one group of the cards, or null when empty or mixed', () => {
    expect(singleGroup([], L7S)).toBeNull();
    expect(singleGroup(c('AH 3H'), L7S)).toBe('H');
    expect(singleGroup(c('7H AS SJ'), L7S)).toBe('T'); // a level card of a plain suit is trump
    expect(singleGroup(c('7H AH'), L7S)).toBeNull();
    expect(singleGroup(c('AS'), ctx(7, 'NT'))).toBe('S');
    expect(singleGroup(c('AS 7S'), ctx(7, 'NT'))).toBeNull();
  });
});

describe('asSingleUnit (docs/rules.md section 8)', () => {
  it('reads every rules section 8 example', () => {
    expect(unit('5H 5H 6H 6H', ctx(9, 'C'))).toMatchObject({ width: 2, length: 2 });
    expect(unit('3C 3C 5C 5C', ctx(4, 'H'))).toMatchObject({ width: 2, length: 2, group: 'C' });
    expect(unit('3D 3D 3D 4D 4D 4D', ctx(9, 'C'))).toMatchObject({ width: 3, length: 2 });
    expect(asSingleUnit(c('3D 3D 3D 4D 4D'), ctx(9, 'C'))).toBeNull();
    expect(unit('AS AS 7H 7H 7S 7S', L7S)).toMatchObject({ group: 'T', width: 2, length: 3 });
    expect(unit('7S 7S SJ SJ BJ BJ', L7S)).toMatchObject({ group: 'T', width: 2, length: 3 });
    expect(asSingleUnit(c('7H 7H 7D 7D'), L7S)).toBeNull();
  });

  it('reads singles and sets of any size up to the number of decks', () => {
    expect(unit('KH', L7S)).toMatchObject({ width: 1, length: 1, group: 'H', top: 10 });
    expect(unit('BJ', L7S)).toMatchObject({ width: 1, length: 1, group: 'T', top: 15 });
    expect(unit('7D', L7S)).toMatchObject({ width: 1, length: 1, group: 'T', top: 12 });
    expect(unit('QC QC', L7S)).toMatchObject({ width: 2, length: 1, top: 9 });
    expect(unit('8H 8H 8H 8H 8H 8H 8H 8H', L7S)).toMatchObject({ width: 8, length: 1, top: 5 });
  });

  it('lists the kinds from the top down and the cards kind by kind', () => {
    const u = unit('7S 7S AS AS 7H 7H', L7S);
    expect(u.kinds).toEqual([k('7S'), k('7H'), k('AS')]);
    expect(formatCards(u.cards)).toBe('7S 7S 7H 7H AS AS');
    expect(unit('3C 5C 3C 5C', ctx(4, 'H')).kinds).toEqual([k('5C'), k('3C')]);
  });

  it('keeps exactly the card ids it was given', () => {
    const ah = makeKind('H', 14);
    const kh = makeKind('H', 13);
    const ids = [cardId(kh, 3), cardId(ah, 2), cardId(kh, 0), cardId(ah, 5)];
    const u = asSingleUnit(ids, L7S);
    expect(u).not.toBeNull();
    expect(u!.cards).toEqual([cardId(ah, 2), cardId(ah, 5), cardId(kh, 0), cardId(kh, 3)]);
  });

  it('does not read one physical card twice as a pair', () => {
    const id = cardId(makeKind('H', 9), 0);
    expect(asSingleUnit([id, id], L7S)).toBeNull();
    expect(asSingleUnit([], L7S)).toBeNull();
  });

  it('needs sets of one size at consecutive positions of one group', () => {
    const x = ctx(2, 'S');
    expect(asSingleUnit(c('3H 3H 5H 5H'), x)).toBeNull(); // a gap
    expect(asSingleUnit(c('3H 4H'), x)).toBeNull(); // singles never chain
    expect(asSingleUnit(c('3H 3H 3H 4H 4H 4H 5H 5H'), x)).toBeNull(); // sizes differ
    expect(asSingleUnit(c('3H 3H 4H'), x)).toBeNull();
    expect(asSingleUnit(c('AH AH 3H 3H'), x)).toBeNull(); // no wrap from A to the bottom
    expect(unit('3H 3H 4H 4H 5H 5H 6H 6H 7H 7H', x)).toMatchObject({ width: 2, length: 5, top: 4 });
  });

  it('never makes a tractor across groups', () => {
    expect(asSingleUnit(c('AH AH 7H 7H'), L7S)).toBeNull(); // 7H is trump, not a heart
    expect(asSingleUnit(c('AS AS 7H 7H'), ctx(7, 'NT'))).toBeNull(); // AS is a plain spade in no-trump
    expect(asSingleUnit(c('6H 6H 7H 7H'), L7S)).toBeNull();
  });

  it('skips the level rank inside the trump suit too', () => {
    expect(unit('3C 3C 5C 5C', ctx(4, 'C'))).toMatchObject({ group: 'T', width: 2, length: 2, top: 2 });
    expect(unit('6S 6S 8S 8S', L7S)).toMatchObject({ group: 'T', width: 2, length: 2, top: 5 });
  });

  it('joins the trump suit, the level cards and the jokers into one ladder', () => {
    expect(unit('AS AS 7D 7D', L7S)).toMatchObject({ width: 2, length: 2, top: 12 });
    expect(unit('7C 7C 7S 7S', L7S)).toMatchObject({ width: 2, length: 2, top: 13 });
    expect(unit('SJ SJ BJ BJ', L7S)).toMatchObject({ width: 2, length: 2, top: 15 });
    expect(unit('KS KS KS AS AS AS 7H 7H 7H 7S 7S 7S SJ SJ SJ BJ BJ BJ', L7S))
      .toMatchObject({ width: 3, length: 6, top: 15 });
    expect(asSingleUnit(c('KS KS 7H 7H'), L7S)).toBeNull(); // AS lies between
  });

  it('reads the ends of the level ladder (levels 2 and A)', () => {
    expect(unit('3H 3H 4H 4H', ctx(2, 'S'))).toMatchObject({ width: 2, length: 2, top: 1 });
    expect(unit('AS AS 2H 2H', ctx(2, 'S'))).toMatchObject({ width: 2, length: 2, top: 12 });
    expect(asSingleUnit(c('AH AH 2H 2H'), ctx(2, 'S'))).toBeNull(); // 2H is trump at level 2
    expect(unit('QH QH KH KH', ctx(14, 'S'))).toMatchObject({ width: 2, length: 2, top: 11 });
    expect(unit('KS KS AH AH', ctx(14, 'S'))).toMatchObject({ width: 2, length: 2, top: 12 });
  });

  it('in no-trump: level cards share position 0 under the jokers', () => {
    const nt = ctx(7, 'NT');
    expect(unit('7D 7D SJ SJ BJ BJ', nt)).toMatchObject({ group: 'T', width: 2, length: 3, top: 2 });
    expect(asSingleUnit(c('7S 7S 7D 7D'), nt)).toBeNull();
    expect(asSingleUnit(c('7S 7D'), nt)).toBeNull();
    expect(unit('7C 7C 7C', nt)).toMatchObject({ width: 3, length: 1, top: 0 });
  });

  it('builds plain data that survives JSON', () => {
    const u = unit('AS AS 7H 7H 7S 7S', L7S);
    expect(JSON.parse(JSON.stringify(u))).toEqual(u);
    expect(Object.keys(u).sort()).toEqual(['cards', 'group', 'kinds', 'length', 'top', 'width']);
  });
});

describe('compareUnits (docs/rules.md section 8.1)', () => {
  it('puts more cards first, then the wider unit', () => {
    expect(compareUnits(unit('3D 3D 3D 4D 4D 4D', L7S), unit('AH AH KH KH QH QH', L7S))).toBeLessThan(0);
    expect(compareUnits(unit('2C 2C 2C', L7S), unit('BJ BJ', L7S))).toBeLessThan(0);
    expect(compareUnits(unit('2C 2C', L7S), unit('BJ', L7S))).toBeLessThan(0);
  });

  it('then the higher top, across all positions of the trump group', () => {
    expect(compareUnits(unit('BJ', L7S), unit('SJ', L7S))).toBeLessThan(0);
    expect(compareUnits(unit('7S 7S', L7S), unit('7H 7H', L7S))).toBeLessThan(0);
    expect(compareUnits(unit('7D', L7S), unit('AS', L7S))).toBeLessThan(0);
  });

  it('breaks ties at the shared level position by suit order S, H, C, D', () => {
    const nt = ctx(7, 'NT');
    expect(compareUnits(unit('7S', nt), unit('7H', nt))).toBeLessThan(0);
    expect(compareUnits(unit('7H 7H', nt), unit('7C 7C', nt))).toBeLessThan(0);
    expect(compareUnits(unit('7C 7C SJ SJ', nt), unit('7D 7D SJ SJ', nt))).toBeLessThan(0);
    expect(compareUnits(unit('AS AS 7H 7H', L7S), unit('AS AS 7D 7D', L7S))).toBeLessThan(0);
  });

  it('is antisymmetric and gives 0 only for the same kinds and shape', () => {
    const a = unit('7H 7H', L7S);
    const b = unit('7D 7D', L7S);
    expect(Math.sign(compareUnits(a, b))).toBe(-Math.sign(compareUnits(b, a)));
    expect(compareUnits(a, a)).toBe(0);
    expect(compareUnits(unit('9H 9H', L7S), asSingleUnit([cardId(k('9H'), 3), cardId(k('9H'), 5)], L7S)!)).toBe(0);
  });

  it('sorts a mixed list into the rules order', () => {
    const x = ctx(2, 'S');
    const list = ['5H', 'KH KH KH QH QH QH', '5H 5H', 'AH AH KH KH QH QH', '9D 9D 9D 9D', '6H 6H 7H 7H', 'AD']
      .map((t) => unit(t, x));
    expect(fmt([...list].sort(compareUnits))).toEqual([
      'KH KH KH QH QH QH', 'AH AH KH KH QH QH', '9D 9D 9D 9D', '7H 7H 6H 6H', '5H 5H', 'AD', '5H',
    ]);
  });
});

describe('candidateUnits', () => {
  it('lists every set and every tractor, largest first', () => {
    expect(fmt(candidateUnits(c('3D 3D 3D 4D 4D 4D'), ctx(2, 'S')))).toEqual([
      '4D 4D 4D 3D 3D 3D', '4D 4D 3D 3D', '4D 4D 4D', '3D 3D 3D', '4D 4D', '3D 3D', '4D', '3D',
    ]);
  });

  it('lists every part of a long run', () => {
    expect(fmt(candidateUnits(c('KH KH QH QH JH JH'), ctx(2, 'S')))).toEqual([
      'KH KH QH QH JH JH', 'KH KH QH QH', 'QH QH JH JH', 'KH KH', 'QH QH', 'JH JH', 'KH', 'QH', 'JH',
    ]);
  });

  it('gives each suit at the shared level position its own tractor', () => {
    expect(fmt(candidateUnits(c('AS AS 7H 7H 7D 7D 7S 7S'), L7S))).toEqual([
      '7S 7S 7H 7H AS AS', '7S 7S 7D 7D AS AS',
      '7S 7S 7H 7H', '7S 7S 7D 7D', '7H 7H AS AS', '7D 7D AS AS',
      '7S 7S', '7H 7H', '7D 7D', 'AS AS',
      '7S', '7H', '7D', 'AS',
    ]);
    expect(fmt(candidateUnits(c('2H 2H 2S 2S SJ SJ'), ctx(2, 'NT')))).toEqual([
      'SJ SJ 2S 2S', 'SJ SJ 2H 2H', 'SJ SJ', '2S 2S', '2H 2H', 'SJ', '2S', '2H',
    ]);
  });

  it('never mixes groups', () => {
    expect(fmt(candidateUnits(c('AH AH 7H 7H'), L7S))).toEqual(['7H 7H', 'AH AH', '7H', 'AH']);
    const units = candidateUnits(c('AH AH KH KH 3D 3D 4D 4D AS AS 7C 7C'), L7S);
    for (const u of units) expect(singleGroup(u.cards, L7S)).toBe(u.group);
    expect(fmt(units.filter((u) => u.length > 1))).toEqual(['7C 7C AS AS', 'AH AH KH KH', '4D 4D 3D 3D']);
  });

  it('takes the lowest ids of each kind', () => {
    const nine = makeKind('H', 9);
    const units = candidateUnits([cardId(nine, 3), cardId(nine, 1), cardId(nine, 2)], L7S);
    expect(units.map((u) => u.cards)).toEqual([
      [cardId(nine, 1), cardId(nine, 2), cardId(nine, 3)],
      [cardId(nine, 1), cardId(nine, 2)],
      [cardId(nine, 1)],
    ]);
  });

  it('returns nothing for no cards', () => {
    expect(candidateUnits([], L7S)).toEqual([]);
  });
});

describe('canonicalSplit (docs/rules.md section 8.1)', () => {
  it('reads the rules example: 3D3D3D 2D2D is the tractor 3D3D2D2D and the single 3D', () => {
    const s = split('3D 3D 3D 2D 2D', L7S);
    expect(fmt(s)).toEqual(['3D 3D 2D 2D', '3D']);
  });

  it('takes the largest unit each time', () => {
    expect(fmt(split('3D 3D 3D 4D 4D', ctx(2, 'S')))).toEqual(['4D 4D 3D 3D', '3D']);
    expect(shapes(split('AD AD AD 9D 9D 10D 10D', ctx(2, 'S')))).toEqual([[2, 2], [3, 1]]);
    expect(fmt(split('AH KH KH', L7S))).toEqual(['KH KH', 'AH']); // the "A K K" throw of rules 11.1
    expect(fmt(split('3D 3D 3D 4D 4D 4D 5D 5D', L7S))).toEqual(['4D 4D 4D 3D 3D 3D', '5D 5D']);
  });

  it('chooses spades first at the shared level position', () => {
    expect(fmt(split('7D 7C 7H', L7S))).toEqual(['7H', '7C', '7D']);
    expect(fmt(split('7D 7D 7H 7H AS AS', L7S))).toEqual(['7H 7H AS AS', '7D 7D']);
    expect(fmt(split('2H 2H 2S 2S SJ SJ', ctx(2, 'NT')))).toEqual(['SJ SJ 2S 2S', '2H 2H']);
  });

  it('handles wide sets', () => {
    expect(shapes(split('AH AH AH AH AH AH AH AH', L7S))).toEqual([[8, 1]]);
    expect(shapes(split('AH AH AH AH AH KH KH KH KH KH', L7S))).toEqual([[5, 2]]);
  });

  it('returns nothing for no cards and refuses cards of more than one group', () => {
    expect(canonicalSplit([], L7S)).toEqual([]);
    expect(() => canonicalSplit(c('AH 7H'), L7S)).toThrow();
  });

  it('does not change the cards it is given', () => {
    const cards = c('3D 2D 3D 2D 3D');
    const copy = cards.slice();
    canonicalSplit(cards, L7S);
    expect(cards).toEqual(copy);
  });
});

describe('maximalTractors (design section 6.3)', () => {
  it('outlines only tractors: not pairs, not triples', () => {
    expect(maximalTractors(c('AH AH AH KH 9H 9H 3D 3D'), L7S)).toEqual([]);
    expect(maximalTractors([], L7S)).toEqual([]);
  });

  it('outlines the whole run once, not its parts', () => {
    expect(fmt(maximalTractors(c('KH KH QH QH JH JH'), ctx(2, 'S')))).toEqual(['KH KH QH QH JH JH']);
  });

  it('covers exactly w copies at each position, the lowest ids', () => {
    const five = makeKind('H', 5);
    const six = makeKind('H', 6);
    const seven = makeKind('H', 7);
    const hand = [0, 1, 2, 3].flatMap((d) => [cardId(five, d), cardId(six, d)]).concat([cardId(seven, 4), cardId(seven, 6)]);
    const units = maximalTractors(hand, ctx(2, 'S'));
    expect(shapes(units)).toEqual([[4, 2], [3, 2], [2, 3]]);
    expect(units[2].cards).toEqual([cardId(seven, 4), cardId(seven, 6), cardId(six, 0), cardId(six, 1), cardId(five, 0), cardId(five, 1)]);
    expect(units[1].cards).toEqual([0, 1, 2].map((d) => cardId(six, d)).concat([0, 1, 2].map((d) => cardId(five, d))));
  });

  it('draws one outline per suit at the shared level position', () => {
    const x = L7S;
    expect(fmt(maximalTractors(c('KS KS AS AS 7H 7H 7C 7C 7S 7S SJ SJ'), x))).toEqual([
      'SJ SJ 7S 7S 7H 7H AS AS KS KS',
      'SJ SJ 7S 7S 7C 7C AS AS KS KS',
    ]);
    expect(fmt(maximalTractors(c('7H 7H 7D 7D'), x))).toEqual([]);
  });

  it('keeps trump and plain tractors apart, trump first when larger', () => {
    expect(fmt(maximalTractors(c('AH AH KH KH 7H 7H 7S 7S'), L7S))).toEqual(['7S 7S 7H 7H', 'AH AH KH KH']);
  });

  it('never lists the same cards twice', () => {
    for (const text of ['3D 3D 3D 4D 4D 4D 5D 5D', 'AS AS 7H 7H 7D 7D 7S 7S SJ SJ', '2H 2H 2S 2S 2C 2C 2D 2D SJ SJ BJ BJ']) {
      const keys = maximalTractors(c(text), L7S).map((u) => sorted(u.cards).join(','));
      expect(new Set(keys).size).toBe(keys.length);
    }
  });
});

describe('properties on random hands', () => {
  const rng = seededRng(11);
  const deals: { hand: CardId[]; x: Ctx }[] = [];
  for (let i = 0; i < 150; i++) {
    const decks = 2 + (i % 7); // 2..8 decks
    const x = ctx(2 + Math.floor(rng() * 13), TRUMPS[Math.floor(rng() * TRUMPS.length)]);
    const size = 10 + Math.floor(rng() * 24); // 10..33 cards
    // Every other hand comes from a few kinds only (the jokers, the level cards and
    // four neighbouring ranks of two suits), so wide sets and tractors are common.
    const low = 2 + Math.floor(rng() * 10);
    const twoSuits = [SUITS[i % 4], SUITS[(i + 1) % 4]];
    const few = new Set([SMALL_JOKER, BIG_JOKER, ...SUITS.map((s) => makeKind(s, x.level))]);
    for (const s of twoSuits) for (let r = low; r < low + 4; r++) few.add(makeKind(s, r));
    const pool = i % 2 === 0 ? buildDeck(decks).filter((id) => few.has(kindOf(id))) : buildDeck(decks);
    deals.push({ hand: shuffle(pool, rng).slice(0, size), x });
  }

  it('candidateUnits: every unit is exactly one unit of the given cards, largest first', () => {
    for (const { hand, x } of deals) {
      const units = candidateUnits(hand, x);
      for (let i = 0; i < units.length; i++) {
        const u = units[i];
        expect(asSingleUnit(u.cards, x)).toEqual(u);
        for (const id of u.cards) expect(hand).toContain(id);
        if (i > 0) expect(compareUnits(units[i - 1], u)).toBeLessThan(0);
      }
    }
  });

  it('canonicalSplit: covers exactly the cards, with valid units, largest first', () => {
    for (const { hand, x } of deals) {
      for (const group of GROUPS) {
        const cards = cardsInGroup(hand, group, x);
        const units = canonicalSplit(cards, x);
        expect(sorted(units.flatMap((u) => u.cards))).toEqual(sorted(cards));
        for (let i = 0; i < units.length; i++) {
          expect(asSingleUnit(units[i].cards, x)).toEqual(units[i]);
          if (i > 0) expect(compareUnits(units[i - 1], units[i])).toBeLessThanOrEqual(0);
          // each step took the largest unit of what was left
          const left = units.slice(i).flatMap((u) => u.cards);
          expect(compareUnits(units[i], candidateUnits(left, x)[0])).toBe(0);
        }
      }
    }
  });

  it('maximalTractors: maximal, w copies each, and covering every tractor held', () => {
    const widthsSeen = new Set<number>();
    for (const { hand, x } of deals) {
      const outlines = maximalTractors(hand, x);
      for (const t of outlines) widthsSeen.add(t.width);
      const held = (group: Group, pos: number, width: number) =>
        hand.some((id) => groupOf(kindOf(id), x) === group && positionOf(kindOf(id), x) === pos
          && hand.filter((other) => kindOf(other) === kindOf(id)).length >= width);
      for (let i = 0; i < outlines.length; i++) {
        const t = outlines[i];
        expect(t.width).toBeGreaterThanOrEqual(2);
        expect(t.length).toBeGreaterThanOrEqual(2);
        expect(asSingleUnit(t.cards, x)).toEqual(t);
        expect(held(t.group, t.top + 1, t.width)).toBe(false);
        expect(held(t.group, t.top - t.length, t.width)).toBe(false);
        if (i > 0) expect(compareUnits(outlines[i - 1], t)).toBeLessThan(0);
      }
      for (const u of candidateUnits(hand, x)) {
        if (u.length < 2) continue;
        const covered = outlines.some((t) => t.group === u.group && t.width === u.width && u.kinds.every((kd) => t.kinds.includes(kd)));
        expect(covered, `${formatCards(u.cards)} in ${formatCards(hand)}`).toBe(true);
      }
    }
    // the deals are rich enough to exercise pair and triple tractors
    expect(widthsSeen.has(2) && widthsSeen.has(3)).toBe(true);
  });
});

describe('review probes', () => {
  it('A of the trump suit and the trump-suit level card are not neighbours (rules 7.2)', () => {
    // A♠ (11), then the off-suit level cards (12), then 7♠ (13)
    expect(asSingleUnit(c('AS AS 7S 7S'), L7S)).toBeNull();
    expect(asSingleUnit(c('AH AH 7H 7H'), ctx(7, 'H'))).toBeNull();
    expect(maximalTractors(c('AS AS 7S 7S'), L7S)).toEqual([]);
    expect(maximalTractors(c('AH AH 7H 7H'), L7S)).toEqual([]); // AH plain, 7H trump
  });

  it('level A with a trump suit: K, off-suit aces, ace of trump, jokers form one ladder', () => {
    const x = ctx(14, 'S');
    expect(unit('AH AH AS AS', x)).toMatchObject({ group: 'T', width: 2, length: 2, top: 13 });
    expect(unit('KS KS AD AD AS AS SJ SJ BJ BJ', x)).toMatchObject({ group: 'T', width: 2, length: 5, top: 15 });
    expect(asSingleUnit(c('AH AH AD AD'), x)).toBeNull();
  });

  it('level 2 in no-trump, and the level rank skipped in a no-trump plain suit', () => {
    expect(unit('2D 2D SJ SJ BJ BJ', ctx(2, 'NT'))).toMatchObject({ group: 'T', width: 2, length: 3, top: 2 });
    expect(asSingleUnit(c('AS AS 2S 2S'), ctx(2, 'NT'))).toBeNull();
    expect(unit('AS AS QS QS', ctx(13, 'NT'))).toMatchObject({ group: 'S', width: 2, length: 2, top: 11 });
    expect(asSingleUnit(c('BJ BJ 7H 7H'), ctx(7, 'NT'))).toBeNull(); // the small joker lies between
    expect(asSingleUnit(c('7H 7H 7D 7D SJ SJ'), ctx(7, 'NT'))).toBeNull();
    expect(asSingleUnit(c('BJ BJ 2S 2S'), L7S)).toBeNull(); // no wrap inside the trump group
  });

  it('reads quads and wider tractors with many decks', () => {
    const x = ctx(2, 'S');
    expect(unit('8H 8H 8H 8H 9H 9H 9H 9H', x)).toMatchObject({ width: 4, length: 2, top: 6 });
    expect(unit('8H 6H 8H 6H 8H 6H 8H 6H 8H 6H', L7S)).toMatchObject({ width: 5, length: 2, top: 5 }); // 7 skipped
    expect(asSingleUnit(c('8H 8H 8H 8H 9H 9H 9H'), x)).toBeNull();
  });

  it('orders equal-sized units: a 6-set, then 3x2, then 2x3 (rules 8.1)', () => {
    const x = ctx(2, 'S');
    const six = unit('4C 4C 4C 4C 4C 4C', x);
    const threeByTwo = unit('5D 5D 5D 6D 6D 6D', x);
    const twoByThree = unit('QH QH KH KH AH AH', x);
    expect(fmt([twoByThree, threeByTwo, six].sort(compareUnits))).toEqual([
      '4C 4C 4C 4C 4C 4C', '6D 6D 6D 5D 5D 5D', 'AH AH KH KH QH QH',
    ]);
    // a higher top wins whatever positions lie below it
    expect(compareUnits(unit('7H 7H AS AS', L7S), unit('AS AS KS KS', L7S))).toBeLessThan(0);
  });

  it('canonical split prefers more cards over a wider set', () => {
    const x = ctx(2, 'S');
    expect(fmt(split('9H 9H 9H 9H 8H 8H 7H 7H', x))).toEqual(['9H 9H 8H 8H 7H 7H', '9H 9H']);
    expect(shapes(split('9H 9H 9H 9H 8H 8H 8H 8H 7H 7H', x))).toEqual([[4, 2], [2, 1]]);
    expect(fmt(split('3D 3D 3D 2D 2D', ctx(9, 'D')))).toEqual(['3D 3D 2D 2D', '3D']); // the rules example in trump
    expect(fmt(split('AS AS 2H 2H 2S 2S SJ', ctx(2, 'S')))).toEqual(['2S 2S 2H 2H AS AS', 'SJ']);
  });

  it('three decks at the shared level position: spades-first tie-break, then the rest', () => {
    expect(fmt(split('AS AS AS 7H 7H 7H 7D 7D 7D', L7S))).toEqual(['7H 7H 7H AS AS AS', '7D 7D 7D']);
    // the 4-card tractor takes clubs before diamonds; then the triple (3 cards) before the single
    expect(fmt(split('7D 7D 7D 7C 7C 7C 7S 7S', L7S))).toEqual(['7S 7S 7C 7C', '7D 7D 7D', '7C']);
    expect(fmt(maximalTractors(c('AS AS AS 7H 7H 7H 7D 7D'), L7S))).toEqual([
      '7H 7H 7H AS AS AS', '7H 7H AS AS', '7D 7D AS AS',
    ]);
  });

  it('no-trump with every suit\'s level pair under the jokers', () => {
    const nt = ctx(2, 'NT');
    const hand = c('2D 2D 2C 2C 2H 2H 2S 2S SJ SJ BJ BJ');
    expect(fmt(maximalTractors(hand, nt))).toEqual([
      'BJ BJ SJ SJ 2S 2S', 'BJ BJ SJ SJ 2H 2H', 'BJ BJ SJ SJ 2C 2C', 'BJ BJ SJ SJ 2D 2D',
    ]);
    expect(fmt(canonicalSplit(hand, nt))).toEqual(['BJ BJ SJ SJ 2S 2S', '2H 2H', '2C 2C', '2D 2D']);
    expect(fmt(split('2D 2C 2H 2S', nt))).toEqual(['2S', '2H', '2C', '2D']);
    expect(fmt(candidateUnits(hand, nt).filter((u) => u.length === 2))).toEqual([
      'BJ BJ SJ SJ', 'SJ SJ 2S 2S', 'SJ SJ 2H 2H', 'SJ SJ 2C 2C', 'SJ SJ 2D 2D',
    ]);
  });

  it('candidateUnits over several groups: the complete list in the plan order', () => {
    expect(fmt(candidateUnits(c('AH AH KH 7D 7D AS AS'), L7S))).toEqual([
      '7D 7D AS AS', '7D 7D', 'AS AS', 'AH AH', '7D', 'AS', 'AH', 'KH',
    ]);
  });

  it('never changes its inputs (frozen arrays) and returns plain JSON', () => {
    const cards = Object.freeze(c('AS AS AS 7H 7H 7H 7D 7D 7S 7S SJ'));
    const x = Object.freeze(ctx(7, 'S'));
    const outputs = [
      candidateUnits(cards, x),
      canonicalSplit(cards, x),
      maximalTractors(cards, x),
      [asSingleUnit(c('7S 7S 7H 7H AS AS'), x)!],
    ];
    expect(singleGroup(cards, x)).toBe('T');
    for (const units of outputs) {
      expect(units.length).toBeGreaterThan(0);
      expect(JSON.parse(JSON.stringify(units))).toEqual(units);
      for (const u of units) for (const v of Object.values(u)) expect(v).not.toBeUndefined();
    }
  });

  it('the unit helper throws on cards that are not one unit', () => {
    expect(() => unit('3H 4H', L7S)).toThrow('not a unit');
  });

  it('candidateUnits lists exactly the sub-multisets that read as one unit (brute force)', () => {
    const rng = seededRng(29);
    let tractorsSeen = 0;
    for (let i = 0; i < 150; i++) {
      const decks = 2 + (i % 3);
      const level = [2, 7, 14][i % 3];
      const x = ctx(level, TRUMPS[Math.floor(rng() * TRUMPS.length)]);
      // jokers, every level card, the top of spades and the bottom of hearts
      const kinds = new Set([SMALL_JOKER, BIG_JOKER, ...SUITS.map((s) => makeKind(s, level))]);
      for (const r of [12, 13, 14, 3, 4, 5]) if (r !== level) kinds.add(makeKind(r >= 12 ? 'S' : 'H', r));
      const pool = buildDeck(decks).filter((id) => kinds.has(kindOf(id)));
      const hand = shuffle(pool, rng).slice(0, 8 + Math.floor(rng() * 7));
      const byKind = new Map<number, CardId[]>();
      for (const id of sorted(hand)) byKind.set(kindOf(id), [...(byKind.get(kindOf(id)) ?? []), id]);
      let combos: CardId[][] = [[]];
      for (const ids of byKind.values()) {
        combos = combos.flatMap((prefix) => Array.from({ length: ids.length + 1 }, (_, n) => [...prefix, ...ids.slice(0, n)]));
      }
      const expected = combos
        .map((cs) => asSingleUnit(cs, x))
        .filter((u): u is Unit => u !== null)
        .map((u) => JSON.stringify(u))
        .sort();
      const actual = candidateUnits(hand, x).map((u) => JSON.stringify(u));
      tractorsSeen += candidateUnits(hand, x).filter((u) => u.length > 1).length;
      expect([...actual].sort(), formatCards(hand)).toEqual(expected);
    }
    expect(tractorsSeen).toBeGreaterThan(40);
  });
});

describe('speed on big tables', () => {
  it('splits a whole 8-deck trump group and a 33-card hand quickly', () => {
    const x = ctx(7, 'S');
    const deck = buildDeck(8);
    const t0 = performance.now();
    const trump = cardsInGroup(deck, 'T', x);
    expect(shapes(canonicalSplit(trump, x))).toEqual([[8, 16], [8, 1], [8, 1]]);
    const rng = seededRng(5);
    for (let i = 0; i < 50; i++) {
      const hand = shuffle(deck, rng).slice(0, 33);
      for (const group of GROUPS) canonicalSplit(cardsInGroup(hand, group, x), x);
      maximalTractors(hand, x);
    }
    expect(performance.now() - t0).toBeLessThan(1000);
  });
});
