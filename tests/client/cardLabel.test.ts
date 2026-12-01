// Card and level labels (plan Task 18): ranks, suit glyphs, card faces, the
// text of a card and the ordinal of a friend call.

import { describe, expect, it } from 'vitest';
import en from '../../src/client/i18n/en';
import zh from '../../src/client/i18n/zh';
import { translate } from '../../src/client/i18n/index';
import type { MsgKey } from '../../src/client/i18n/index';
import { callOrdinal, cardFace, cardText, isRedSuit, levelLabel, rankLabel, suitGlyph } from '../../src/client/lib/cardLabel';
import { BIG_JOKER, SMALL_JOKER, SUITS } from '../../src/engine/cards';
import { k } from '../helpers';

const VS15 = '︎';

describe('rankLabel and levelLabel', () => {
  it('writes 2 to 10 as numbers, then J Q K A', () => {
    expect([2, 3, 9, 10].map(rankLabel)).toEqual(['2', '3', '9', '10']);
    expect(rankLabel(11)).toBe('J');
    expect(rankLabel(12)).toBe('Q');
    expect(rankLabel(13)).toBe('K');
    expect(rankLabel(14)).toBe('A');
  });

  it('writes levels the same way', () => {
    expect(levelLabel(14)).toBe('A');
    expect(levelLabel(2)).toBe('2');
    expect(levelLabel(10)).toBe('10');
    expect(levelLabel(11)).toBe('J');
  });
});

describe('suitGlyph', () => {
  it('gives each suit its symbol in text presentation', () => {
    expect(suitGlyph('S')).toBe('♠' + VS15);
    expect(suitGlyph('H')).toBe('♥' + VS15);
    expect(suitGlyph('C')).toBe('♣' + VS15);
    expect(suitGlyph('D')).toBe('♦' + VS15);
    for (const suit of SUITS) expect([...suitGlyph(suit)]).toHaveLength(2);
  });

  it('knows the red suits', () => {
    expect(SUITS.filter(isRedSuit)).toEqual(['H', 'D']);
  });
});

describe('cardFace', () => {
  it('describes suited cards', () => {
    expect(cardFace(k('10H'))).toEqual({ rank: '10', suit: 'H', joker: null, red: true });
    expect(cardFace(k('AS'))).toEqual({ rank: 'A', suit: 'S', joker: null, red: false });
    expect(cardFace(k('KD'))).toMatchObject({ rank: 'K', suit: 'D', red: true });
    expect(cardFace(k('2C'))).toMatchObject({ rank: '2', suit: 'C', red: false });
  });

  it('describes the jokers: the big one red, the small one black', () => {
    expect(cardFace(BIG_JOKER)).toMatchObject({ suit: null, joker: 'big', red: true });
    expect(cardFace(SMALL_JOKER)).toMatchObject({ suit: null, joker: 'small', red: false });
  });
});

describe('cardText', () => {
  const t = (key: MsgKey) => translate('en', key);

  it('is the rank and the suit glyph', () => {
    expect(cardText(k('10H'), t)).toBe('10♥' + VS15);
    expect(cardText(k('QS'), t)).toBe('Q♠' + VS15);
  });

  it('names the jokers in the interface language', () => {
    expect(cardText(BIG_JOKER, t)).toBe(en['card.bigJoker']);
    expect(cardText(SMALL_JOKER, t)).toBe(en['card.smallJoker']);
    expect(cardText(BIG_JOKER, (key) => translate('zh', key))).toBe(zh['card.bigJoker']);
  });
});

describe('callOrdinal', () => {
  it('has words for the first three copies, a pattern after that, and "last"', () => {
    expect(callOrdinal(1)).toEqual({ key: 'call.first' });
    expect(callOrdinal(2)).toEqual({ key: 'call.second' });
    expect(callOrdinal(3)).toEqual({ key: 'call.third' });
    expect(callOrdinal(4)).toEqual({ key: 'call.nth', params: { n: 4 } });
    expect(callOrdinal(12)).toEqual({ key: 'call.nth', params: { n: 12 } });
    expect(callOrdinal('last')).toEqual({ key: 'call.last' });
  });

  it('reads well in both languages', () => {
    expect(translate('en', 'call.first')).toBe('1st');
    expect(translate('en', 'call.nth', { n: 4 })).toBe('4th');
    expect(translate('zh', 'call.nth', { n: 4 })).toContain('4');
  });
});

// Plan Task 22c: which one of a call's card is meant, in the unit the call
// counts (rules 10.1–10.2): single cards, pairs for two together, sets for
// three or more.
describe('callOrdinal, in the unit the call counts', () => {
  const zhOf = (o: { key: MsgKey; params?: Record<string, number> }) => translate('zh', o.key, o.params);
  const enOf = (o: { key: MsgKey; params?: Record<string, number> }) => translate('en', o.key, o.params);

  it('counts single cards when one card is called, as it always did', () => {
    expect(callOrdinal(2)).toEqual({ key: 'call.second' });
    for (const occurrence of [1, 2, 3, 4, 9, 'last'] as const) expect(callOrdinal(occurrence, 1)).toEqual(callOrdinal(occurrence));
    expect(zhOf(callOrdinal(2, 1))).toBe('第2张');
    expect(zhOf(callOrdinal('last', 1))).toBe('最后一张');
  });

  it('counts pairs when two are called together', () => {
    expect(callOrdinal(1, 2)).toEqual({ key: 'call.firstPair' });
    expect(callOrdinal(2, 2)).toEqual({ key: 'call.secondPair' });
    expect(callOrdinal(3, 2)).toEqual({ key: 'call.thirdPair' });
    expect(callOrdinal(4, 2)).toEqual({ key: 'call.nthPair', params: { n: 4 } });
    expect(callOrdinal('last', 2)).toEqual({ key: 'call.lastPair' });
  });

  it('counts sets when three or more are called together', () => {
    expect(callOrdinal(1, 3)).toEqual({ key: 'call.firstSet' });
    expect(callOrdinal(2, 3)).toEqual({ key: 'call.secondSet' });
    expect(callOrdinal(3, 3)).toEqual({ key: 'call.thirdSet' });
    expect(callOrdinal(5, 3)).toEqual({ key: 'call.nthSet', params: { n: 5 } });
    expect(callOrdinal('last', 3)).toEqual({ key: 'call.lastSet' });
    // Four of a kind and wider are sets too (eight decks: up to eight together).
    expect(callOrdinal(1, 4)).toEqual({ key: 'call.firstSet' });
    expect(callOrdinal(2, 4)).toEqual({ key: 'call.secondSet' });
    expect(callOrdinal(1, 8)).toEqual({ key: 'call.firstSet' });
  });

  it('in Chinese, pairs are 对 and sets are 组, never 张', () => {
    expect([1, 2, 3, 4].map((n) => zhOf(callOrdinal(n, 2)))).toEqual(['第1对', '第2对', '第3对', '第4对']);
    expect(zhOf(callOrdinal('last', 2))).toBe('最后一对');
    expect([1, 2, 3, 6].map((n) => zhOf(callOrdinal(n, 3)))).toEqual(['第1组', '第2组', '第3组', '第6组']);
    expect(zhOf(callOrdinal('last', 5))).toBe('最后一组');
    for (const together of [2, 3, 4, 8]) {
      for (const occurrence of [1, 2, 3, 4, 'last'] as const) expect(zhOf(callOrdinal(occurrence, together))).not.toContain('张');
    }
  });

  it('in English the words do not change: the ×n beside the card says how many', () => {
    for (const together of [1, 2, 3, 6]) {
      expect([1, 2, 3, 4, 11].map((n) => enOf(callOrdinal(n, together)))).toEqual(['1st', '2nd', '3rd', '4th', '11th']);
      expect(enOf(callOrdinal('last', together))).toBe('Last');
    }
  });
});

describe('review probes', () => {
  it('labels every rank and level 2 to A', () => {
    expect([2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14].map(levelLabel)).toEqual(['2', '3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K', 'A']);
  });

  it('the text-presentation selector is U+FE0E', () => {
    for (const suit of SUITS) expect(suitGlyph(suit).codePointAt(1)).toBe(0xfe0e);
  });

  it('every suited kind has a face matching its rank and suit', () => {
    for (const suit of SUITS) {
      for (let rank = 2; rank <= 14; rank++) {
        const face = cardFace(k(`${rankLabel(rank)}${suit}`));
        expect(face).toEqual({ rank: rankLabel(rank), suit, joker: null, red: suit === 'H' || suit === 'D' });
      }
    }
  });
});

// Review round 1 of plan Task 22c: every call the picker can make, at every
// deck count the lobby allows, names its unit (rules 10.1-10.2).
describe('review probes', () => {
  const zhOf = (o: { key: MsgKey; params?: Record<string, number> }) => translate('zh', o.key, o.params);
  const enOf = (o: { key: MsgKey; params?: Record<string, number> }) => translate('en', o.key, o.params);

  it('an explicit undefined together counts single cards', () => {
    for (const occurrence of [1, 2, 3, 7, 'last'] as const) expect(callOrdinal(occurrence, undefined)).toEqual(callOrdinal(occurrence, 1));
  });

  it('1 to 12 decks: 张 for one card, 对 for two together, 组 for three or more, with the right number', () => {
    for (let decks = 1; decks <= 12; decks++) {
      for (let together = 1; together <= decks; together++) {
        const most = Math.floor(decks / together);
        const options: (number | 'last')[] = Array.from({ length: most }, (_, i) => i + 1);
        if (together === 1) options.push('last');
        for (const occurrence of options) {
          const label = `${decks} decks, ${together} together, ${occurrence}`;
          const word = together === 1 ? '张' : together === 2 ? '对' : '组';
          const expected = occurrence === 'last' ? `最后一${word}` : `第${occurrence}${word}`;
          expect(zhOf(callOrdinal(occurrence, together)), label).toBe(expected);
          // English is the same for every unit.
          expect(enOf(callOrdinal(occurrence, together)), label).toBe(enOf(callOrdinal(occurrence)));
        }
      }
    }
  });
});
