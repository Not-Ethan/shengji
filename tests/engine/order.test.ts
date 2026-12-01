import { describe, expect, it } from 'vitest';
import { BIG_JOKER, SMALL_JOKER, SUITS, buildDeck, cardId, kindOf, makeKind } from '../../src/engine/cards';
import type { Kind, Suit } from '../../src/engine/cards';
import { formatCards } from '../../src/engine/notation';
import { cardsInGroup, groupOf, plainSuitOrder, positionOf, sortHand } from '../../src/engine/order';
import type { Ctx, Group, Trump } from '../../src/engine/order';
import { c, ctx, k } from '../helpers';

const L7S = ctx(7, 'S');
const TRUMPS: readonly Trump[] = ['S', 'H', 'C', 'D', 'NT'];
const LEVELS: readonly number[] = Array.from({ length: 13 }, (_, i) => i + 2);
const ALL_KINDS: readonly Kind[] = Array.from({ length: 54 }, (_, kind) => kind);
const RED: readonly Suit[] = ['H', 'D'];

describe('groups (docs/rules.md section 7.1)', () => {
  it('puts jokers, level cards and the trump suit in TRUMP', () => {
    for (const t of ['7H', 'AS', 'SJ', 'BJ', '7S']) expect(groupOf(k(t), L7S)).toBe('T');
    expect(groupOf(k('AH'), L7S)).toBe('H');
    expect(groupOf(k('AS'), ctx(7, 'NT'))).toBe('S');
    expect(groupOf(k('7S'), ctx(7, 'NT'))).toBe('T');
  });

  it('treats a level card of a plain suit as trump, not as its printed suit', () => {
    for (const t of ['7H', '7C', '7D']) expect(groupOf(k(t), L7S)).toBe('T');
    for (const t of ['2H', '6H', '8H', 'AH']) expect(groupOf(k(t), L7S)).toBe('H');
    for (const t of ['2C', 'KC']) expect(groupOf(k(t), L7S)).toBe('C');
    for (const t of ['3D', 'QD']) expect(groupOf(k(t), L7S)).toBe('D');
  });

  it('in no-trump, TRUMP is only the jokers and the level cards', () => {
    const nt = ctx(10, 'NT');
    for (const t of ['SJ', 'BJ', '10S', '10H', '10C', '10D']) expect(groupOf(k(t), nt)).toBe('T');
    for (const suit of SUITS) for (const rank of [2, 9, 11, 14]) expect(groupOf(makeKind(suit, rank), nt)).toBe(suit);
  });

  it('uses the level rank at both ends of the ladder', () => {
    expect(groupOf(k('2C'), ctx(2, 'H'))).toBe('T');
    expect(groupOf(k('3C'), ctx(2, 'H'))).toBe('C');
    expect(groupOf(k('AD'), ctx(14, 'S'))).toBe('T');
    expect(groupOf(k('KD'), ctx(14, 'S'))).toBe('D');
  });

  it('puts every kind in exactly the right number of groups of the right size', () => {
    for (const level of LEVELS) {
      for (const trump of TRUMPS) {
        const x = ctx(level, trump);
        const sizes: Record<string, number> = {};
        for (const kind of ALL_KINDS) sizes[groupOf(kind, x)] = (sizes[groupOf(kind, x)] ?? 0) + 1;
        if (trump === 'NT') {
          expect(sizes).toEqual({ T: 6, S: 12, H: 12, C: 12, D: 12 });
        } else {
          const expected: Record<string, number> = { T: 18 };
          for (const suit of SUITS) if (suit !== trump) expected[suit] = 12;
          expect(sizes).toEqual(expected);
        }
      }
    }
  });
});

describe('positions (docs/rules.md section 7.2)', () => {
  it('orders the trump group (level 7, trump spades)', () => {
    const pos = (t: string) => positionOf(k(t), L7S);
    expect([pos('2S'), pos('6S'), pos('8S'), pos('AS')]).toEqual([0, 4, 5, 11]);
    expect([pos('7H'), pos('7C'), pos('7D')]).toEqual([12, 12, 12]);
    expect([pos('7S'), pos('SJ'), pos('BJ')]).toEqual([13, 14, 15]);
  });

  it('skips only the level rank in plain suits', () => {
    expect(positionOf(k('3C'), ctx(4, 'S'))).toBe(1);
    expect(positionOf(k('5C'), ctx(4, 'S'))).toBe(2);
    expect(positionOf(k('3H'), ctx(2, 'S'))).toBe(0);
    expect(positionOf(k('KH'), ctx(14, 'S'))).toBe(11);
  });

  it('orders no-trump', () => {
    const nt = ctx(7, 'NT');
    expect([positionOf(k('7H'), nt), positionOf(k('7S'), nt), positionOf(k('SJ'), nt), positionOf(k('BJ'), nt)]).toEqual([0, 0, 1, 2]);
    expect(positionOf(k('AS'), nt)).toBe(11);
  });

  it('makes the ranks on either side of the level rank neighbours', () => {
    const x = ctx(4, 'S');
    expect(positionOf(k('5C'), x) - positionOf(k('3C'), x)).toBe(1);
    expect(positionOf(k('5S'), x) - positionOf(k('3S'), x)).toBe(1); // in the trump suit too
    expect(positionOf(k('3H'), ctx(4, 'NT'))).toBe(1);
    expect(positionOf(k('5H'), ctx(4, 'NT'))).toBe(2);
  });

  it('keeps the trump suit at 0..11 and the top of the trump group at 12..15 for any level', () => {
    for (const level of LEVELS) {
      for (const trump of SUITS) {
        const x = ctx(level, trump);
        const trumpSuit = [2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14]
          .filter((rank) => rank !== level)
          .map((rank) => positionOf(makeKind(trump, rank), x));
        expect(trumpSuit).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]);
        for (const suit of SUITS) {
          expect(positionOf(makeKind(suit, level), x)).toBe(suit === trump ? 13 : 12);
        }
        expect(positionOf(SMALL_JOKER, x)).toBe(14);
        expect(positionOf(BIG_JOKER, x)).toBe(15);
      }
    }
  });

  it('gives consecutive positions from 0 inside every group, rising with rank', () => {
    for (const level of LEVELS) {
      for (const trump of TRUMPS) {
        const x = ctx(level, trump);
        const byGroup: Record<string, Set<number>> = {};
        for (const kind of ALL_KINDS) (byGroup[groupOf(kind, x)] ??= new Set()).add(positionOf(kind, x));
        for (const [group, positions] of Object.entries(byGroup)) {
          const sorted = [...positions].sort((a, b) => a - b);
          expect(sorted, `level ${level} trump ${trump} group ${group}`).toEqual(sorted.map((_, i) => i));
        }
        expect(byGroup.T.size).toBe(trump === 'NT' ? 3 : 16);
        for (const suit of SUITS) {
          if (suit === trump) continue;
          const ranks = [2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14].filter((rank) => rank !== level);
          const positions = ranks.map((rank) => positionOf(makeKind(suit, rank), x));
          expect(positions).toEqual(ranks.map((_, i) => i));
        }
      }
    }
  });
});

describe('cardsInGroup', () => {
  it('picks the cards of one group, keeping their order', () => {
    const hand = c('7H AH 3H SJ 2S 7D KC 7H');
    expect(formatCards(cardsInGroup(hand, 'H', L7S))).toBe('AH 3H');
    expect(formatCards(cardsInGroup(hand, 'T', L7S))).toBe('7H SJ 2S 7D 7H');
    expect(formatCards(cardsInGroup(hand, 'C', L7S))).toBe('KC');
    expect(cardsInGroup(hand, 'D', L7S)).toEqual([]);
    expect(cardsInGroup([], 'T', L7S)).toEqual([]);
  });

  it('keeps every copy of identical cards', () => {
    const hand = c('9H 9H 9H 2C');
    expect(cardsInGroup(hand, 'H', ctx(2, 'NT'))).toEqual(hand.slice(0, 3));
  });

  it('does not change the cards it is given', () => {
    const hand = c('AH 7H 3H');
    cardsInGroup(hand, 'H', L7S);
    expect(formatCards(hand)).toBe('AH 7H 3H');
  });
});

describe('plain suit order', () => {
  it('lists the three or four plain suits for display', () => {
    expect(plainSuitOrder('S')).toEqual(['H', 'C', 'D']);
    expect(plainSuitOrder('H')).toEqual(['S', 'D', 'C']);
    expect(plainSuitOrder('C')).toEqual(['H', 'S', 'D']);
    expect(plainSuitOrder('D')).toEqual(['S', 'H', 'C']);
    expect(plainSuitOrder('NT')).toEqual(['S', 'H', 'C', 'D']);
  });

  it('alternates colour and leaves out the trump suit', () => {
    for (const trump of TRUMPS) {
      const order = plainSuitOrder(trump);
      if (trump !== 'NT') expect(order).not.toContain(trump);
      for (let i = 1; i < order.length; i++) expect(RED.includes(order[i])).not.toBe(RED.includes(order[i - 1]));
    }
  });

  it('returns a fresh array each time', () => {
    const first = plainSuitOrder('S');
    first.reverse();
    expect(plainSuitOrder('S')).toEqual(['H', 'C', 'D']);
  });
});

describe('sortHand (design section 6.4)', () => {
  it('sorts a hand for display', () => {
    expect(formatCards(sortHand(c('3H AS 7H BJ 7S SJ KS 7D AH 2C 7H'), L7S)))
      .toBe('BJ SJ 7S 7H 7H 7D AS KS AH 3H 2C');
    expect(plainSuitOrder('H')).toEqual(['S', 'D', 'C']);
  });

  it('sorts a no-trump hand: jokers, level cards by suit, then the four suits', () => {
    expect(formatCards(sortHand(c('3D 7D AS 2H BJ KC 7S SJ 7H 7C 9S'), ctx(7, 'NT'))))
      .toBe('BJ SJ 7S 7H 7C 7D AS 9S 2H KC 3D');
  });

  it('orders the off-suit level cards S, H, C, D and the plain suits by trump', () => {
    expect(formatCards(sortHand(c('2H 5C 3S 5S AD 5H 5D 4C 2D'), ctx(5, 'D'))))
      .toBe('5D 5S 5H 5C AD 2D 3S 2H 4C');
    expect(formatCards(sortHand(c('4D QC 9H 9S 9D 9C 3H AS JC'), ctx(9, 'C'))))
      .toBe('9C 9S 9H 9D QC JC 3H AS 4D');
  });

  it('places level cards in TRUMP, never in their printed suit, at both ends of the ladder', () => {
    expect(formatCards(sortHand(c('3S 2S AS 2H 3H'), ctx(2, 'H')))).toBe('2H 2S 3H AS 3S');
    expect(formatCards(sortHand(c('KD AD AC 2C AS'), ctx(14, 'S')))).toBe('AS AC AD 2C KD');
  });

  it('keeps identical cards together, in id order, whatever order they come in', () => {
    const nine = makeKind('H', 9);
    const hand = [cardId(nine, 2), cardId(makeKind('H', 3), 0), cardId(nine, 0), cardId(BIG_JOKER, 1), cardId(nine, 1), cardId(BIG_JOKER, 0)];
    expect(sortHand(hand, L7S)).toEqual([
      cardId(BIG_JOKER, 0), cardId(BIG_JOKER, 1),
      cardId(nine, 0), cardId(nine, 1), cardId(nine, 2),
      cardId(makeKind('H', 3), 0),
    ]);
  });

  it('does not change the cards it is given, and handles an empty hand', () => {
    const hand = c('2C AS BJ');
    const copy = hand.slice();
    sortHand(hand, L7S);
    expect(hand).toEqual(copy);
    expect(sortHand([], L7S)).toEqual([]);
  });

  it('sorts a whole multi-deck pack into one block per group, each from high to low', () => {
    const deck = buildDeck(3);
    for (const level of [2, 7, 14]) {
      for (const trump of TRUMPS) {
        const x: Ctx = ctx(level, trump);
        const sorted = sortHand(deck, x);
        expect([...sorted].sort((a, b) => a - b)).toEqual(deck);
        const blocks: Group[] = [];
        for (const id of sorted) {
          const g = groupOf(kindOf(id), x);
          if (blocks[blocks.length - 1] !== g) blocks.push(g);
        }
        expect(blocks).toEqual(['T', ...plainSuitOrder(trump)]);
        for (let i = 1; i < sorted.length; i++) {
          const [a, b] = [sorted[i - 1], sorted[i]];
          if (groupOf(kindOf(a), x) !== groupOf(kindOf(b), x)) continue;
          expect(positionOf(kindOf(a), x)).toBeGreaterThanOrEqual(positionOf(kindOf(b), x));
          if (kindOf(a) === kindOf(b)) expect(a).toBeLessThan(b);
        }
      }
    }
  });
});

describe('review probes', () => {
  it('reads the top of the trump group exactly as the rules example (L=7, trump spades)', () => {
    // docs/rules.md 7.2: "... K♠, A♠, (7♥ = 7♣ = 7♦), 7♠, small joker, big joker"
    const order = ['KS', 'AS', '7H', '7C', '7D', '7S', 'SJ', 'BJ'].map((t) => positionOf(k(t), L7S));
    expect(order).toEqual([10, 11, 12, 12, 12, 13, 14, 15]);
  });

  it('makes the rules section 8 tractor examples consecutive, and 7H/7D equal', () => {
    // A♠A♠ 7♥7♥ 7♠7♠ is a tractor of length 3; 7♠7♠ SJSJ BJBJ is a tractor of length 3.
    const p = (t: string) => positionOf(k(t), L7S);
    expect([p('7H') - p('AS'), p('7S') - p('7H')]).toEqual([1, 1]);
    expect([p('SJ') - p('7S'), p('BJ') - p('SJ')]).toEqual([1, 1]);
    expect(p('7H')).toBe(p('7D'));
    for (const t of ['AS', '7H', '7S', 'SJ', 'BJ']) expect(groupOf(k(t), L7S)).toBe('T');
    // L=4: 3♣3♣ 5♣5♣ is a tractor because the level rank is skipped.
    expect(positionOf(k('5C'), ctx(4, 'H')) - positionOf(k('3C'), ctx(4, 'H'))).toBe(1);
  });

  it('puts the off-suit level cards directly above the top of the trump suit at levels 2 and A', () => {
    for (const trump of SUITS) {
      const l2 = ctx(2, trump);
      expect(positionOf(makeKind(trump, 14), l2)).toBe(11);
      expect(positionOf(makeKind(trump, 3), l2)).toBe(0);
      const lA = ctx(14, trump);
      expect(positionOf(makeKind(trump, 13), lA)).toBe(11);
      expect(positionOf(makeKind(trump, 2), lA)).toBe(0);
      for (const suit of SUITS) {
        expect(positionOf(makeKind(suit, 2), l2)).toBe(suit === trump ? 13 : 12);
        expect(positionOf(makeKind(suit, 14), lA)).toBe(suit === trump ? 13 : 12);
      }
    }
  });

  it('in no-trump at every level: all four level cards share position 0, then small joker 1, big joker 2', () => {
    for (const level of LEVELS) {
      const nt = ctx(level, 'NT');
      for (const suit of SUITS) {
        expect(groupOf(makeKind(suit, level), nt)).toBe('T');
        expect(positionOf(makeKind(suit, level), nt)).toBe(0);
      }
      expect(groupOf(SMALL_JOKER, nt)).toBe('T');
      expect(groupOf(BIG_JOKER, nt)).toBe('T');
      expect(positionOf(SMALL_JOKER, nt)).toBe(1);
      expect(positionOf(BIG_JOKER, nt)).toBe(2);
      for (const suit of SUITS) {
        const top = level === 14 ? 13 : 14;
        const bottom = level === 2 ? 3 : 2;
        expect(groupOf(makeKind(suit, top), nt)).toBe(suit);
        expect(positionOf(makeKind(suit, top), nt)).toBe(11);
        expect(positionOf(makeKind(suit, bottom), nt)).toBe(0);
      }
    }
  });

  it('cardsInGroup with the trump suit letter finds nothing: those cards are TRUMP', () => {
    const hand = c('AS 2S 7S 7H AH SJ');
    expect(cardsInGroup(hand, 'S', L7S)).toEqual([]);
    expect(formatCards(cardsInGroup(hand, 'T', L7S))).toBe('AS 2S 7S 7H SJ');
    expect(formatCards(cardsInGroup(hand, 'T', ctx(7, 'NT')))).toBe('7S 7H SJ');
    expect(formatCards(cardsInGroup(hand, 'S', ctx(7, 'NT')))).toBe('AS 2S');
  });

  it('groups and positions depend only on the kind, never on the deck (8 decks)', () => {
    const deck = buildDeck(8);
    for (const trump of TRUMPS) {
      const x = ctx(9, trump);
      const t = cardsInGroup(deck, 'T', x);
      expect(t.length).toBe((trump === 'NT' ? 6 : 18) * 8);
      for (const suit of SUITS) {
        expect(cardsInGroup(deck, suit, x).length).toBe(suit === trump ? 0 : 12 * 8);
      }
      const oneDeckT = cardsInGroup(buildDeck(1), 'T', x);
      expect(t.map(kindOf)).toEqual(Array.from({ length: 8 }, () => oneDeckT).flat());
    }
  });

  it('sorts an 8-deck pack with all copies of a kind adjacent and the result independent of input order', () => {
    const deck = buildDeck(8);
    let s = 7;
    const rng = () => (s = (s * 16807) % 2147483647) / 2147483647;
    const shuffled = [...deck];
    for (let i = shuffled.length - 1; i > 0; i--) {
      const j = Math.floor(rng() * (i + 1));
      [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
    }
    for (const x of [ctx(2, 'NT'), ctx(14, 'D'), ctx(8, 'H')]) {
      const a = sortHand(deck, x);
      const b = sortHand(shuffled, x);
      expect(b).toEqual(a);
      expect(sortHand(a, x)).toEqual(a);
      // each kind forms exactly one run of 8 cards
      const runs: Kind[] = [];
      for (const id of a) if (runs[runs.length - 1] !== kindOf(id)) runs.push(kindOf(id));
      expect(runs.length).toBe(54);
      expect(new Set(runs).size).toBe(54);
    }
  });

  it('orders shared-position level cards S, H, C, D with copies together, in suit trump and no-trump', () => {
    expect(formatCards(sortHand(c('7D 7C 7H 7S 7D 7S'), ctx(7, 'NT')))).toBe('7S 7S 7H 7C 7D 7D');
    expect(formatCards(sortHand(c('7D 7C 7H 7S 7D 7S 7H SJ'), ctx(7, 'H')))).toBe('SJ 7H 7H 7S 7S 7C 7D 7D');
  });

  it('sorts a full no-trump hand at level 2: jokers, level cards, then S H C D from A down', () => {
    expect(formatCards(sortHand(c('3D 2D AS SJ 2S BJ AD 3S 2H AH 3C AC SJ'), ctx(2, 'NT'))))
      .toBe('BJ SJ SJ 2S 2H 2D AS 3S AH AC 3C AD 3D');
  });

  it('returns new arrays and leaves a frozen ctx and frozen input alone', () => {
    const x = Object.freeze(ctx(7, 'S'));
    const hand = Object.freeze(c('AH 7H 3S'));
    const sorted = sortHand(hand, x);
    expect(sorted).not.toBe(hand);
    expect(cardsInGroup(hand, 'H', x)).not.toBe(hand);
    expect(JSON.parse(JSON.stringify(x))).toEqual(x);
  });
});
