import { describe, expect, it } from 'vitest';
import {
  BIG_JOKER,
  KINDS_PER_DECK,
  SMALL_JOKER,
  SUITS,
  buildDeck,
  cardId,
  countByKind,
  isJokerKind,
  kindOf,
  makeKind,
  pointsOf,
  pointsOfKind,
  rankOfKind,
  removeCards,
  shuffle,
  suitOfKind,
} from '../../src/engine/cards';
import { formatCards, parseCards, parseKind } from '../../src/engine/notation';
import { c } from '../helpers';

const lcg = (seed: number) => {
  let s = seed;
  return () => (s = (s * 16807) % 2147483647) / 2147483647;
};

describe('kinds and ids', () => {
  it('encodes kinds and ids', () => {
    expect(makeKind('S', 2)).toBe(0);
    expect(makeKind('D', 14)).toBe(51);
    expect(kindOf(cardId(SMALL_JOKER, 2))).toBe(52);
    expect(suitOfKind(makeKind('C', 10))).toBe('C');
    expect(rankOfKind(BIG_JOKER)).toBeNull();
  });

  it('has the documented constants', () => {
    expect(SUITS).toEqual(['S', 'H', 'C', 'D']);
    expect(KINDS_PER_DECK).toBe(54);
    expect(SMALL_JOKER).toBe(52);
    expect(BIG_JOKER).toBe(53);
  });

  it('lays out kinds as suitIndex * 13 + (rank - 2) and round-trips suit and rank', () => {
    const seen = new Set<number>();
    SUITS.forEach((suit, suitIndex) => {
      for (let rank = 2; rank <= 14; rank++) {
        const kind = makeKind(suit, rank);
        expect(kind).toBe(suitIndex * 13 + rank - 2);
        expect(suitOfKind(kind)).toBe(suit);
        expect(rankOfKind(kind)).toBe(rank);
        expect(isJokerKind(kind)).toBe(false);
        seen.add(kind);
      }
    });
    expect(seen.size).toBe(52);
    expect(Math.min(...seen)).toBe(0);
    expect(Math.max(...seen)).toBe(51);
    expect(makeKind('H', 2)).toBe(13);
    expect(makeKind('C', 2)).toBe(26);
    expect(makeKind('D', 2)).toBe(39);
  });

  it('treats only kinds 52 and 53 as jokers, with no suit and no rank', () => {
    for (const joker of [SMALL_JOKER, BIG_JOKER]) {
      expect(isJokerKind(joker)).toBe(true);
      expect(suitOfKind(joker)).toBeNull();
      expect(rankOfKind(joker)).toBeNull();
    }
    expect(isJokerKind(51)).toBe(false);
    expect(isJokerKind(0)).toBe(false);
  });

  it('rejects ranks outside 2..14', () => {
    expect(() => makeKind('S', 1)).toThrow();
    expect(() => makeKind('S', 15)).toThrow();
    expect(() => makeKind('H', 2.5)).toThrow();
    expect(() => makeKind('D', Number.NaN)).toThrow();
  });

  it('numbers card ids deck * 54 + kind, for every deck', () => {
    expect(cardId(0, 0)).toBe(0);
    expect(cardId(12, 1)).toBe(66);
    expect(cardId(BIG_JOKER, 7)).toBe(7 * 54 + 53);
    for (let deck = 0; deck < 8; deck++) {
      for (let kind = 0; kind < KINDS_PER_DECK; kind++) {
        const id = cardId(kind, deck);
        expect(id).toBe(deck * 54 + kind);
        expect(kindOf(id)).toBe(kind);
      }
    }
  });
});

describe('points', () => {
  it('counts points', () => {
    expect(pointsOf(parseCards('5S 10H KD AS 9C SJ'))).toBe(25);
    expect(pointsOf(buildDeck(3))).toBe(300);
  });

  it('scores only 5s, 10s and kings', () => {
    for (let kind = 0; kind < KINDS_PER_DECK; kind++) {
      const rank = rankOfKind(kind);
      const expected = rank === 5 ? 5 : rank === 10 || rank === 13 ? 10 : 0;
      expect(pointsOfKind(kind)).toBe(expected);
    }
    expect(pointsOfKind(SMALL_JOKER)).toBe(0);
    expect(pointsOfKind(BIG_JOKER)).toBe(0);
  });

  it('puts 100 points in every deck and none in an empty play', () => {
    for (let decks = 1; decks <= 12; decks++) expect(pointsOf(buildDeck(decks))).toBe(100 * decks);
    expect(pointsOf([])).toBe(0);
    expect(pointsOf(parseCards('KS KS KS 5D 10C 10C'))).toBe(55);
    expect(pointsOf(parseCards('JS QH AD 4C 6D 9H SJ BJ'))).toBe(0);
  });
});

describe('decks and shuffling', () => {
  it('builds decks of 54 * D ids in order', () => {
    expect(buildDeck(1)).toEqual(Array.from({ length: 54 }, (_, i) => i));
    const four = buildDeck(4);
    expect(four).toHaveLength(216);
    expect(four.every((id, i) => id === i)).toBe(true);
  });

  it('shuffles without mutating, deterministically for a given rng', () => {
    const deck = buildDeck(2);
    let s = 1;
    const rng = () => (s = (s * 16807) % 2147483647) / 2147483647;
    const a = shuffle(deck, rng);
    expect(deck).toEqual(buildDeck(2));
    expect([...a].sort((x, y) => x - y)).toEqual(deck);
    expect(a).not.toEqual(deck);
  });

  it('gives the same order for the same seed and a different one for another seed', () => {
    const deck = buildDeck(3);
    expect(shuffle(deck, lcg(42))).toEqual(shuffle(deck, lcg(42)));
    expect(shuffle(deck, lcg(42))).not.toEqual(shuffle(deck, lcg(43)));
  });

  it('is Fisher-Yates: swaps item i with item floor(rng * (i + 1)), from the end down', () => {
    // rng always 0: every step swaps with index 0.
    expect(shuffle([1, 2, 3], () => 0)).toEqual([2, 3, 1]);
    // rng just below 1: every step swaps an item with itself.
    expect(shuffle([1, 2, 3, 4, 5], () => 0.999999)).toEqual([1, 2, 3, 4, 5]);
  });

  it('returns a new array and copes with empty and one-item inputs', () => {
    const one = ['x'];
    const out = shuffle(one, lcg(5));
    expect(out).toEqual(['x']);
    expect(out).not.toBe(one);
    expect(shuffle([], lcg(5))).toEqual([]);
  });

  it('works on any item type', () => {
    const items = ['a', 'b', 'c', 'd', 'e', 'f'];
    const out = shuffle(items, lcg(9));
    expect([...out].sort()).toEqual(items);
    expect(items).toEqual(['a', 'b', 'c', 'd', 'e', 'f']);
  });

  it('makes every ordering about equally likely', () => {
    const rng = lcg(2024);
    const counts: Record<string, number> = {};
    const trials = 60_000;
    for (let t = 0; t < trials; t++) {
      const key = shuffle([0, 1, 2], rng).join('');
      counts[key] = (counts[key] ?? 0) + 1;
    }
    expect(Object.keys(counts).sort()).toEqual(['012', '021', '102', '120', '201', '210']);
    for (const n of Object.values(counts)) {
      expect(n).toBeGreaterThan(trials / 6 - 600);
      expect(n).toBeLessThan(trials / 6 + 600);
    }
  });

  it('rejects an rng value outside [0, 1)', () => {
    expect(() => shuffle([1, 2, 3], () => 1)).toThrow();
    expect(() => shuffle([1, 2, 3], () => -0.1)).toThrow();
    expect(() => shuffle([1, 2, 3], () => Number.NaN)).toThrow();
  });
});

describe('card lists', () => {
  it('groups ids by kind, ids ascending', () => {
    expect(countByKind(parseCards('AS 2S AS'))).toEqual({ 12: [12, 66], 0: [0] });
    expect(countByKind([66, 12, 120])).toEqual({ 12: [12, 66, 120] });
    expect(countByKind(parseCards('SJ BJ SJ'))).toEqual({ 52: [52, 106], 53: [53] });
    expect(countByKind([])).toEqual({});
  });

  it('countByKind does not mutate its input', () => {
    const ids = [66, 12, 0];
    countByKind(ids);
    expect(ids).toEqual([66, 12, 0]);
  });

  it('removes cards, keeping the order of the rest', () => {
    const hand = parseCards('AS KS QS JS 10S');
    expect(removeCards(hand, parseCards('QS AS'))).toEqual(parseCards('KS JS 10S'));
    expect(hand).toEqual(parseCards('AS KS QS JS 10S'));
    const copy = removeCards(hand, []);
    expect(copy).toEqual(hand);
    expect(copy).not.toBe(hand);
  });

  it('removes the exact copy asked for, not another deck of the same kind', () => {
    // 12 is the ace of spades from deck 0, 66 the one from deck 1.
    expect(removeCards([12, 66, 0], [66])).toEqual([12, 0]);
  });

  it('throws when a card to remove is missing', () => {
    expect(() => removeCards(parseCards('AS KS'), parseCards('QS'))).toThrow();
    expect(() => removeCards([12, 0], [66])).toThrow();
    expect(() => removeCards([12], [12, 12])).toThrow();
    expect(() => removeCards([], [0])).toThrow();
  });
});

describe('notation', () => {
  it('parses and formats', () => {
    expect(parseCards('AS AS 10H SJ BJ')).toEqual([12, 66, 21, 52, 53]);
    expect(formatCards([12, 66, 21, 52, 53])).toBe('AS AS 10H SJ BJ');
    expect(() => parseCards('1S')).toThrow();
    expect(parseCards('')).toEqual([]);
    expect(parseCards('  ')).toEqual([]);
  });

  it('parses every token to its kind', () => {
    const ranks = ['2', '3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K', 'A'];
    for (const suit of SUITS) {
      ranks.forEach((r, i) => expect(parseKind(`${r}${suit}`)).toBe(makeKind(suit, i + 2)));
    }
    expect(parseKind('SJ')).toBe(SMALL_JOKER);
    expect(parseKind('BJ')).toBe(BIG_JOKER);
  });

  it('rejects anything that is not a token', () => {
    for (const bad of ['1S', '11S', '0H', 'AX', 'S', '10', 'A', 'JJ', 'SJS', 'TS', 'as', 'sj', '', ' AS', 'AS ', '10 H']) {
      expect(() => parseKind(bad), bad).toThrow();
    }
    expect(() => parseCards('AS 1 0H')).toThrow();
    expect(() => parseCards('AS,KS')).toThrow();
  });

  it('gives the n-th repeat of a kind deck n-1, wherever the repeats are', () => {
    expect(parseCards('SJ SJ SJ')).toEqual([52, 106, 160]);
    expect(parseCards('AS 2S AS 2S AS')).toEqual([12, 0, 66, 54, 120]);
    expect(parseCards('7H 7D 7H')).toEqual([18, 44, 72]);
  });

  it('accepts any whitespace between tokens', () => {
    expect(parseCards('  AS\tKS\n\nQS   JS  ')).toEqual(parseCards('AS KS QS JS'));
  });

  it('formats every kind with its token and keeps the given order', () => {
    expect(formatCards(buildDeck(1))).toBe(
      '2S 3S 4S 5S 6S 7S 8S 9S 10S JS QS KS AS ' +
        '2H 3H 4H 5H 6H 7H 8H 9H 10H JH QH KH AH ' +
        '2C 3C 4C 5C 6C 7C 8C 9C 10C JC QC KC AC ' +
        '2D 3D 4D 5D 6D 7D 8D 9D 10D JD QD KD AD SJ BJ',
    );
    expect(formatCards([53, 0, 107])).toBe('BJ 2S BJ');
    expect(formatCards([])).toBe('');
  });

  it('round-trips whole decks', () => {
    for (let decks = 1; decks <= 8; decks++) {
      const deck = buildDeck(decks);
      expect(parseCards(formatCards(deck))).toEqual(deck);
    }
    const text = 'BJ 10C 10C 5D SJ AS 2H 10C';
    expect(formatCards(parseCards(text))).toBe(text);
  });

  it('exposes parseCards as c() in the test helpers', () => {
    expect(c).toBe(parseCards);
    expect(c('AS AS')).toEqual([12, 66]);
  });
});

describe('review probes', () => {
  it('encodes the level ranks 2 and A in every suit', () => {
    expect(SUITS.map((s) => makeKind(s, 2))).toEqual([0, 13, 26, 39]);
    expect(SUITS.map((s) => makeKind(s, 14))).toEqual([12, 25, 38, 51]);
    expect([12, 25, 38, 51].map(rankOfKind)).toEqual([14, 14, 14, 14]);
    expect([0, 13, 26, 39].map(suitOfKind)).toEqual(['S', 'H', 'C', 'D']);
  });

  it('scores point cards from any deck copy', () => {
    // 5S from decks 0, 1, 2; 10S from decks 0, 1; KS from decks 0, 1.
    expect(pointsOf([3, 57, 111, 8, 62, 11, 65])).toBe(15 + 20 + 20);
    // Every copy of a 5, 10 or K in an 8-deck shoe scores the same as deck 0's.
    for (let deck = 0; deck < 8; deck++) {
      for (let kind = 0; kind < KINDS_PER_DECK; kind++) {
        expect(pointsOf([cardId(kind, deck)])).toBe(pointsOfKind(kind));
      }
    }
  });

  it('keeps off-suit level cards of different suits as different kinds', () => {
    // 7H and 7D share a position as off-suit level cards but are not identical.
    const ids = parseCards('7H 7D 7H 7D 7H');
    expect(ids).toEqual([18, 44, 72, 98, 126]);
    expect(countByKind(ids)).toEqual({ 18: [18, 72, 126], 44: [44, 98] });
  });

  it('handles quads and wider sets with many decks', () => {
    expect(parseCards('9C 9C 9C 9C')).toEqual([33, 87, 141, 195]);
    expect(countByKind(parseCards('9C 9C 9C 9C 2S'))).toEqual({ 0: [0], 33: [33, 87, 141, 195] });
    const eightBig = parseCards(Array(8).fill('BJ').join(' '));
    expect(eightBig).toEqual(Array.from({ length: 8 }, (_, d) => d * 54 + 53));
    expect(formatCards(eightBig)).toBe(Array(8).fill('BJ').join(' '));
  });

  it('never gives two cards from one parse the same id', () => {
    const tokens: string[] = [];
    for (let d = 0; d < 6; d++) tokens.push('AS', '10H', 'SJ', 'BJ', '2D', '7C');
    const ids = parseCards(shuffle(tokens, lcg(77)).join(' '));
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('removeCards does not change the list of cards to remove', () => {
    const remove = [66, 12];
    removeCards([12, 0, 66], remove);
    expect(remove).toEqual([66, 12]);
  });

  it('removeCards takes away each copy of a repeated id once', () => {
    // Not a real hand, but removeCards counts occurrences.
    expect(removeCards([12, 12, 0], [12])).toEqual([12, 0]);
  });

  it('shuffle keeps repeated items and calls rng once per swap', () => {
    let calls = 0;
    const base = lcg(3);
    const counted = () => {
      calls++;
      return base();
    };
    const items = [1, 1, 2, 2, 2, 3];
    const out = shuffle(items, counted);
    expect([...out].sort()).toEqual(items);
    expect(calls).toBe(items.length - 1);
  });

  it('a 3-deck count survives a JSON round trip', () => {
    const byKind = countByKind(buildDeck(3));
    expect(JSON.parse(JSON.stringify(byKind))).toEqual(byKind);
    expect(Object.keys(byKind)).toHaveLength(54);
    expect(byKind[53]).toEqual([53, 107, 161]);
  });
});
