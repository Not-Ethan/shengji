// The friend-call picker's options (plan Task 19; rules 10.1; design 5.6):
// which copy, how many played together, how a call is labelled, the defaults,
// and what the panel tells the dealer about each call.

import { describe, expect, it } from 'vitest';
import { translate } from '../../src/client/i18n/index';
import {
  callHint,
  callLabel,
  callProblem,
  defaultCalls,
  dealerHolds,
  kindOfParts,
  neverAnswered,
  occurrenceOptions,
  partsOfKind,
  togetherOptions,
  withTogether,
} from '../../src/client/lib/callOptions';
import { hintText } from '../../src/client/lib/hint';
import { BIG_JOKER, MAX_PLAYERS, MIN_PLAYERS, SMALL_JOKER, allowedDecks, checkCalls, groupOf, rankOfKind, suitOfKind, tableMath } from '../../src/engine/index';
import type { Call, Trump } from '../../src/engine/index';
import { c, ctx, k } from '../helpers';

describe('occurrenceOptions and togetherOptions', () => {
  it('match the plan', () => {
    expect(occurrenceOptions(1, 3)).toEqual([1, 2, 3, 'last']);
    expect(occurrenceOptions(2, 3)).toEqual([1]);
    expect(togetherOptions(3)).toEqual([1, 2, 3]);
  });

  it('"last" only for single cards; up to floor(decks / together) copies (rules 10.1)', () => {
    expect(occurrenceOptions(1, 1)).toEqual([1, 'last']);
    expect(occurrenceOptions(3, 3)).toEqual([1]);
    expect(occurrenceOptions(2, 8)).toEqual([1, 2, 3, 4]);
    expect(occurrenceOptions(3, 8)).toEqual([1, 2]);
    expect(occurrenceOptions(1, 8)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 'last']);
    expect(togetherOptions(1)).toEqual([1]);
    expect(togetherOptions(8)).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
  });

  it('every option they offer is a call checkCalls accepts', () => {
    for (let decks = 1; decks <= 10; decks++) {
      const math = { ...tableMath(4, 1), decks, friends: 1 };
      for (const together of togetherOptions(decks)) {
        for (const occurrence of occurrenceOptions(together, decks)) {
          expect(checkCalls([{ kind: k('AH'), together, occurrence }], math), `${decks} decks, ${together} together, ${occurrence}`).toEqual({ ok: true });
        }
      }
    }
  });
});

describe('callLabel', () => {
  it('names which copy', () => {
    expect(callLabel({ kind: k('AH'), together: 1, occurrence: 1 })).toEqual({ ordinalKey: 'call.first' });
    expect(callLabel({ kind: k('AH'), together: 1, occurrence: 2 })).toEqual({ ordinalKey: 'call.second' });
    expect(callLabel({ kind: k('AH'), together: 1, occurrence: 3 })).toEqual({ ordinalKey: 'call.third' });
    expect(callLabel({ kind: k('AH'), together: 1, occurrence: 4 })).toEqual({ ordinalKey: 'call.nth', ordinalParams: { n: 4 } });
    expect(callLabel({ kind: k('BJ'), together: 1, occurrence: 'last' })).toEqual({ ordinalKey: 'call.last' });
  });

  // Plan Task 22c: a call of copies played together counts pairs or sets (rules 10.2).
  it('names which pair, or which set, when copies are played together', () => {
    expect(callLabel({ kind: k('AH'), together: 2, occurrence: 1 })).toEqual({ ordinalKey: 'call.firstPair' });
    expect(callLabel({ kind: k('AH'), together: 2, occurrence: 3 })).toEqual({ ordinalKey: 'call.thirdPair' });
    expect(callLabel({ kind: k('AH'), together: 2, occurrence: 4 })).toEqual({ ordinalKey: 'call.nthPair', ordinalParams: { n: 4 } });
    expect(callLabel({ kind: k('SJ'), together: 3, occurrence: 2 })).toEqual({ ordinalKey: 'call.secondSet' });
    expect(callLabel({ kind: k('5D'), together: 4, occurrence: 1 })).toEqual({ ordinalKey: 'call.firstSet' });
    expect(translate('zh', callLabel({ kind: k('AH'), together: 2, occurrence: 2 }).ordinalKey)).toBe('第2对');
    expect(translate('zh', callLabel({ kind: k('AH'), together: 3, occurrence: 2 }).ordinalKey)).toBe('第2组');
  });
});

describe('defaultCalls', () => {
  it('the aces of the plain suits, first copy, one card', () => {
    expect(defaultCalls(2, ctx(7, 'S'))).toEqual([
      { kind: k('AH'), together: 1, occurrence: 1 },
      { kind: k('AC'), together: 1, occurrence: 1 },
    ]);
    expect(defaultCalls(1, ctx(2, 'NT'))).toEqual([{ kind: k('AS'), together: 1, occurrence: 1 }]);
  });

  it('more calls than plain suits go on to the kings, then the queens', () => {
    const calls = defaultCalls(7, ctx(5, 'H'));
    expect(calls.map((call) => call.kind)).toEqual([k('AS'), k('AD'), k('AC'), k('KS'), k('KD'), k('KC'), k('QS')]);
  });

  it('never a trump card: at level A the plain suits\' highest card is the king', () => {
    const calls = defaultCalls(3, ctx(14, 'D'));
    expect(calls.map((call) => call.kind)).toEqual([k('KS'), k('KH'), k('KC')]);
  });

  it('pass checkCalls at every table size and deck count the lobby allows, whatever the trump and level', () => {
    const trumps: Trump[] = ['S', 'H', 'C', 'D', 'NT'];
    for (let players = MIN_PLAYERS; players <= MAX_PLAYERS; players++) {
      for (const decks of allowedDecks(players)) {
        const math = tableMath(players, decks);
        for (const trump of trumps) {
          for (let level = 2; level <= 14; level++) {
            const calls = defaultCalls(math.friends, ctx(level, trump));
            expect(checkCalls(calls, math), `${players} players, ${decks} decks, ${level}${trump}`).toEqual({ ok: true });
            for (const call of calls) expect(groupOf(call.kind, ctx(level, trump))).not.toBe('T');
          }
        }
      }
    }
  });
});

describe('a call\'s card from rank and suit, and back', () => {
  it('suits and the two jokers', () => {
    expect(kindOfParts(14, 'H')).toBe(k('AH'));
    expect(kindOfParts(10, 'C')).toBe(k('10C'));
    expect(kindOfParts(5, 'SJ')).toBe(k('SJ'));
    expect(kindOfParts(5, 'BJ')).toBe(k('BJ'));
    expect(partsOfKind(k('QD'))).toEqual({ rank: 12, suit: 'D' });
    expect(partsOfKind(k('SJ'))).toEqual({ rank: null, suit: 'SJ' });
    expect(partsOfKind(k('BJ'))).toEqual({ rank: null, suit: 'BJ' });
    for (let kind = 0; kind < 52; kind++) {
      const p = partsOfKind(kind);
      expect(p.rank).toBe(rankOfKind(kind));
      expect(p.suit).toBe(suitOfKind(kind));
      expect(kindOfParts(p.rank!, p.suit)).toBe(kind);
    }
  });
});

describe('withTogether', () => {
  it('keeps the copy when it is still allowed, else the nearest allowed one', () => {
    const call: Call = { kind: k('AH'), together: 1, occurrence: 3 };
    expect(withTogether(call, 1, 4)).toEqual(call);
    expect(withTogether(call, 2, 4)).toEqual({ kind: k('AH'), together: 2, occurrence: 2 });
    expect(withTogether(call, 4, 4)).toEqual({ kind: k('AH'), together: 4, occurrence: 1 });
    expect(withTogether({ kind: k('AH'), together: 1, occurrence: 'last' }, 2, 4)).toEqual({ kind: k('AH'), together: 2, occurrence: 1 });
    expect(withTogether({ kind: k('AH'), together: 2, occurrence: 1 }, 1, 4)).toEqual({ kind: k('AH'), together: 1, occurrence: 1 });
  });
});

describe('what the dealer is told about a call', () => {
  it('whether the dealer holds at least one copy, from the hand after burying (rules 10.1)', () => {
    const hand = c('AH 3S BJ');
    expect(dealerHolds({ kind: k('AH'), together: 1, occurrence: 1 }, hand)).toBe(true);
    expect(dealerHolds({ kind: k('AC'), together: 1, occurrence: 1 }, hand)).toBe(false);
    expect(dealerHolds({ kind: k('BJ'), together: 2, occurrence: 1 }, hand)).toBe(true);
  });

  it('a call nobody else can ever answer: too few copies outside the dealer\'s hand', () => {
    // Two decks, the dealer holds both A♥: nobody else can play one.
    expect(neverAnswered({ kind: k('AH'), together: 1, occurrence: 1 }, c('AH AH'), 2)).toBe(true);
    expect(neverAnswered({ kind: k('AH'), together: 1, occurrence: 'last' }, c('AH AH'), 2)).toBe(true);
    // One held, one outside: the 1st and "last" can be answered, the 2nd cannot.
    expect(neverAnswered({ kind: k('AH'), together: 1, occurrence: 1 }, c('AH'), 2)).toBe(false);
    expect(neverAnswered({ kind: k('AH'), together: 1, occurrence: 'last' }, c('AH'), 2)).toBe(false);
    expect(neverAnswered({ kind: k('AH'), together: 1, occurrence: 2 }, c('AH'), 2)).toBe(true);
    // A pair needs two copies outside for each occurrence.
    expect(neverAnswered({ kind: k('AH'), together: 2, occurrence: 1 }, c('AH'), 3)).toBe(false);
    expect(neverAnswered({ kind: k('AH'), together: 2, occurrence: 1 }, c('AH AH'), 3)).toBe(true);
    expect(neverAnswered({ kind: k('AH'), together: 2, occurrence: 2 }, [], 4)).toBe(false);
    expect(neverAnswered({ kind: k('AH'), together: 2, occurrence: 2 }, c('AH'), 4)).toBe(true);
  });

  it('the first problem with the calls, for the hint line', () => {
    const math = tableMath(6, 3);
    const a: Call = { kind: k('AH'), together: 1, occurrence: 1 };
    const b: Call = { kind: k('AC'), together: 1, occurrence: 1 };
    expect(callProblem([a, b], c('3S'), math)).toBeNull();
    expect(callProblem([a, a], c('3S'), math)).toEqual({ key: 'call.duplicate' });
    expect(callProblem([a, b], c('AC AC AC'), math)).toEqual({ key: 'call.never', params: { n: 2 } });
    // A duplicate blocks the calls; a call nobody can answer is only a warning, so it comes second.
    expect(callProblem([b, b], c('AC AC AC'), math)).toEqual({ key: 'call.duplicate' });
  });
});

describe('review probes', () => {
  it('defaults in no-trump: the four aces, then kings (rules 10.1 allows any card; these avoid trump)', () => {
    expect(defaultCalls(7, ctx(9, 'NT')).map((call) => call.kind)).toEqual([
      k('AS'), k('AH'), k('AC'), k('AD'), k('KS'), k('KH'), k('KC'),
    ]);
  });

  it('defaults at level K skip the kings, which are trump', () => {
    expect(defaultCalls(6, ctx(13, 'S')).map((call) => call.kind)).toEqual([
      k('AH'), k('AC'), k('AD'), k('QH'), k('QC'), k('QD'),
    ]);
  });

  it('defaults are first copy, one card, and never two alike', () => {
    const calls = defaultCalls(7, ctx(14, 'H'));
    expect(calls).toHaveLength(7);
    for (const call of calls) expect({ together: call.together, occurrence: call.occurrence }).toEqual({ together: 1, occurrence: 1 });
    expect(new Set(calls.map((call) => call.kind)).size).toBe(7);
  });

  it('a "last" call stays "last" while it is still one card, and a copy above the new maximum drops to it', () => {
    const last: Call = { kind: k('BJ'), together: 1, occurrence: 'last' };
    expect(withTogether(last, 1, 3)).toEqual(last);
    expect(withTogether({ kind: k('5D'), together: 1, occurrence: 8 }, 3, 8)).toEqual({ kind: k('5D'), together: 3, occurrence: 2 });
    for (let decks = 1; decks <= 10; decks++) {
      for (const together of togetherOptions(decks)) {
        for (const occurrence of occurrenceOptions(1, decks)) {
          const next = withTogether({ kind: k('AH'), together: 1, occurrence }, together, decks);
          expect(occurrenceOptions(together, decks), `${decks} decks, ${occurrence} → ${together} together`).toContain(next.occurrence);
        }
      }
    }
  });

  it('"last" with one copy outside the dealer\'s hand can be answered; with none it cannot (rules 10.2)', () => {
    expect(neverAnswered({ kind: k('BJ'), together: 1, occurrence: 'last' }, c('BJ BJ'), 3)).toBe(false);
    expect(neverAnswered({ kind: k('BJ'), together: 1, occurrence: 'last' }, c('BJ BJ BJ'), 3)).toBe(true);
    expect(neverAnswered({ kind: k('BJ'), together: 1, occurrence: 'last' }, [], 1)).toBe(false);
  });

  it('a malformed set of calls is reported as the engine\'s error, before any warning', () => {
    const math = tableMath(6, 3);
    const a: Call = { kind: k('AH'), together: 1, occurrence: 1 };
    expect(callProblem([a], c('3S'), math)).toEqual({ key: 'error.wrong-number' });
    expect(callProblem([a, { kind: k('AC'), together: 2, occurrence: 2 }], c('AH AH AH'), math)).toEqual({ key: 'error.bad-occurrence' });
    expect(callProblem([a, { kind: k('AC'), together: 2, occurrence: 'last' }], c('3S'), math)).toEqual({ key: 'error.bad-occurrence' });
  });

  it('whether the dealer holds a copy ignores which deck it came from', () => {
    expect(dealerHolds({ kind: k('AH'), together: 1, occurrence: 1 }, [k('AH') + 54 * 5])).toBe(true);
  });
});

// Plan Task 20b E2: the dealer's hint line while calling describes the call
// that is selected (rules 10.2), not only a first single.
describe('callHint', () => {
  const VS = '\uFE0E';
  const call = (text: string, together: number, occurrence: number | 'last'): Call => ({ kind: k(text), together, occurrence });
  const en = (c0: Call) => hintText('en', callHint(c0));
  const zh = (c0: Call) => hintText('zh', callHint(c0));

  it('a first single: the first other player to play it joins', () => {
    expect(callHint(call('AH', 1, 1))).toEqual({ key: 'call.hint.first', params: { card: `A♥${VS}` } });
    expect(en(call('AH', 1, 1))).toBe(`Your own copies never count. The first other player to play A♥${VS} joins your side.`);
  });

  it('an nth single: whoever plays that copy, the dealer\'s own not counted', () => {
    expect(callHint(call('KS', 1, 2))).toEqual({ key: 'call.hint.nth', params: { card: `K♠${VS}`, ordinalKey: 'call.second' } });
    expect(en(call('KS', 1, 2))).toBe(`Your own copies never count. Whoever plays the 2nd K♠${VS} joins your side.`);
    expect(en(call('10D', 1, 5))).toBe(`Your own copies never count. Whoever plays the 5th 10♦${VS} joins your side.`);
    expect(zh(call('KS', 1, 3))).toContain(`第3张K♠${VS}`);
  });

  // Rules 10.2: answered by the play after which no player other than the
  // dealer holds a copy. Buried copies are held by nobody, so the hint speaks
  // of what other players hold, not of every copy outside the dealer's hand.
  it('"last": whoever plays the last copy another player holds', () => {
    expect(callHint(call('QC', 1, 'last'))).toEqual({ key: 'call.hint.last', params: { card: `Q♣${VS}` } });
    expect(en(call('QC', 1, 'last'))).toBe(`Your own copies never count. Whoever plays the last Q♣${VS} that another player holds joins your side.`);
    expect(zh(call('QC', 1, 'last'))).toContain(`别人手里的最后一张Q♣${VS}`);
  });

  it('copies played together count only when played together in one play', () => {
    expect(callHint(call('10S', 2, 1))).toEqual({ key: 'call.hint.together', params: { card: `10♠${VS}`, count: 2, ordinalKey: 'call.firstPair' } });
    expect(en(call('10S', 2, 1))).toBe(`Your own copies never count. Whoever plays the 1st 10♠${VS} ×2, played together in one play, joins your side.`);
    expect(en(call('AH', 3, 2))).toBe(`Your own copies never count. Whoever plays the 2nd A♥${VS} ×3, played together in one play, joins your side.`);
    expect(en(call('AH', 2, 4))).toContain('4th');
    expect(zh(call('10S', 2, 1))).toContain('一起');
  });

  // Plan Task 22c: in Chinese a call of copies played together names which
  // pair or which set (rules 10.2 counts floor(k / m) occurrences), never
  // which single card.
  it('in Chinese, which pair or which set, and how many cards it is', () => {
    expect(callHint(call('AH', 2, 2))).toEqual({ key: 'call.hint.together', params: { card: `A♥${VS}`, count: 2, ordinalKey: 'call.secondPair' } });
    expect(zh(call('AH', 2, 2))).toBe(`你自己的牌不算。谁在一手牌里一起出了第2对A♥${VS}（2 张），谁就成为你的朋友。`);
    expect(zh(call('KS', 3, 1))).toBe(`你自己的牌不算。谁在一手牌里一起出了第1组K♠${VS}（3 张），谁就成为你的朋友。`);
    expect(zh(call('AH', 2, 4))).toContain('第4对');
    expect(zh(call('5D', 4, 2))).toContain('第2组');
    expect(callHint(call('KS', 3, 1)).params).toMatchObject({ ordinalKey: 'call.firstSet' });
    // A single card is still "张".
    expect(zh(call('KS', 1, 2))).toContain(`第2张K♠${VS}`);
  });

  it('no call of copies played together reads as a single card in Chinese, and no single call as a pair or set', () => {
    for (const decks of [2, 4, 8]) {
      for (const together of togetherOptions(decks)) {
        for (const occurrence of occurrenceOptions(together, decks)) {
          const text = zh({ kind: k('AH'), together, occurrence });
          if (together === 1) expect(text, `${together} × ${occurrence}`).not.toMatch(/第\d+[对组]|最后一[对组]/);
          else {
            expect(text, `${together} × ${occurrence}`).not.toMatch(/第\d+张|最后一张/);
            expect(text).toMatch(together === 2 ? /第\d+对/ : /第\d+组/);
          }
        }
      }
    }
  });

  it('jokers by name, in either language', () => {
    expect(callHint({ kind: BIG_JOKER, together: 1, occurrence: 1 })).toEqual({ key: 'call.hint.first', params: { cardKey: 'card.bigJoker' } });
    expect(en({ kind: BIG_JOKER, together: 1, occurrence: 1 })).toContain(translate('en', 'card.bigJoker'));
    expect(zh({ kind: SMALL_JOKER, together: 2, occurrence: 1 })).toContain(translate('zh', 'card.smallJoker'));
  });

  it('every call the picker can make reads in both languages with nothing left unfilled', () => {
    for (const decks of [1, 3, 8]) {
      for (const kind of [k('2S'), k('AH'), SMALL_JOKER, BIG_JOKER]) {
        for (const together of togetherOptions(decks)) {
          for (const occurrence of occurrenceOptions(together, decks)) {
            for (const text of [en({ kind, together, occurrence }), zh({ kind, together, occurrence })]) {
              expect(text).not.toMatch(/[{}]/);
              expect(text.length).toBeGreaterThan(10);
            }
          }
        }
      }
    }
  });
});

// Review round 1 of plan Task 22c: the dealer's hint names which pair or which
// set for jokers and wide sets too, and single calls keep counting cards.
describe('review probes', () => {
  const VS = '︎';
  const zh = (c0: Call) => hintText('zh', callHint(c0));
  const en = (c0: Call) => hintText('en', callHint(c0));

  it('a second pair of big jokers, in Chinese', () => {
    expect(callHint({ kind: BIG_JOKER, together: 2, occurrence: 2 })).toEqual({
      key: 'call.hint.together',
      params: { cardKey: 'card.bigJoker', count: 2, ordinalKey: 'call.secondPair' },
    });
    expect(zh({ kind: BIG_JOKER, together: 2, occurrence: 2 })).toBe('你自己的牌不算。谁在一手牌里一起出了第2对大王（2 张），谁就成为你的朋友。');
  });

  it('eight small jokers together (eight decks): the first set', () => {
    expect(zh({ kind: SMALL_JOKER, together: 8, occurrence: 1 })).toBe('你自己的牌不算。谁在一手牌里一起出了第1组小王（8 张），谁就成为你的朋友。');
    expect(en({ kind: SMALL_JOKER, together: 8, occurrence: 1 })).toBe(
      `Your own copies never count. Whoever plays the 1st ${translate('en', 'card.smallJoker')} ×8, played together in one play, joins your side.`,
    );
  });

  it('the fourth pair and the second set of four carry their number', () => {
    expect(callHint({ kind: k('10S'), together: 2, occurrence: 4 }).params).toMatchObject({ ordinalKey: 'call.nthPair', n: 4 });
    expect(zh({ kind: k('10S'), together: 2, occurrence: 4 })).toContain(`第4对10♠${VS}（2 张）`);
    expect(zh({ kind: k('10S'), together: 4, occurrence: 2 })).toContain(`第2组10♠${VS}（4 张）`);
  });

  it('single calls keep counting cards: the twelfth copy at twelve decks, and "last"', () => {
    expect(callLabel({ kind: k('AH'), together: 1, occurrence: 12 })).toEqual({ ordinalKey: 'call.nth', ordinalParams: { n: 12 } });
    expect(zh({ kind: k('AH'), together: 1, occurrence: 12 })).toContain(`第12张A♥${VS}`);
    expect(callLabel({ kind: k('AH'), together: 1, occurrence: 'last' })).toEqual({ ordinalKey: 'call.last' });
    expect(zh({ kind: k('AH'), together: 1, occurrence: 'last' })).toBe(`你自己的牌不算。谁出了别人手里的最后一张A♥${VS}，谁就成为你的朋友。`);
  });
});
