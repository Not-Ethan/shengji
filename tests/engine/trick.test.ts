import { describe, expect, it } from 'vitest';
import { kindOf, removeCards, shuffle } from '../../src/engine/cards';
import type { CardId } from '../../src/engine/cards';
import type { Ctx } from '../../src/engine/order';
import { bestMatch, trickWinner } from '../../src/engine/trick';
import type { Play } from '../../src/engine/trick';
import { candidateUnits, sameShape, singleGroup, unitSize } from '../../src/engine/units';
import type { Shape, Unit } from '../../src/engine/units';
import { c, ctx, split, unit } from '../helpers';

// Level 2, trump spades: hearts, clubs and diamonds are plain. Positions in a
// plain suit and in the trump suit: 3 -> 0, 4 -> 1, ..., 9 -> 6, ..., A -> 11.
// TRUMP above the spades: 2H = 2C = 2D -> 12, 2S -> 13, SJ -> 14, BJ -> 15.
const x = ctx(2, 'S');
const win = (leadText: string, ...rest: string[]) =>
  trickWinner(split(leadText, x), [leadText, ...rest].map((t, seat) => ({ seat, cards: c(t) })), x);

const shapes = (units: readonly Unit[]) => units.map((u) => [u.width, u.length]);

describe('trickWinner: the plan cases', () => {
  it('singles', () => {
    expect(win('KH', 'AH', '3H', 'QH')).toBe(1);
    expect(win('AH', 'AH', '3H', '4H')).toBe(0); // equal: first played wins
    expect(win('AH', '3S', '4S', '3D')).toBe(2); // trumped, then over-trumped
    expect(win('AS', 'BJ', 'SJ', '3S')).toBe(1); // trump led
  });

  it('pairs', () => {
    expect(win('9H 9H', 'KH QH', 'JH JH', '3H 4H')).toBe(2);
    expect(win('9H 9H', '3S 4S', '3S 3S', '5S 5S')).toBe(3); // two loose trumps do not win; pairs do
    expect(win('9H 9H', '3S 3S', '3S 3S', 'AH KH')).toBe(1);
  });

  it('tractors', () => {
    expect(win('3H 3H 4H 4H 5H 5H', 'AH AH KH KH 9H 9H')).toBe(0);
    expect(win('AH AH KH KH', '4H 4H 5H 5H')).toBe(0);
    expect(win('4H 4H 5H 5H', 'AH AH KH KH')).toBe(1);
    expect(win('4H 4H 5H 5H', '3S 3S 5S 5S', '6S 6S 7S 7S')).toBe(2); // 3S 3S 5S 5S is two pairs, not a tractor: 4 lies between
  });

  it('off-suit level cards tie, the trump-suit one wins', () => {
    const t = ctx(7, 'S');
    const w = (...p: string[]) => trickWinner([unit(p[0]!, t)], p.map((s, seat) => ({ seat, cards: c(s) })), t);
    expect(w('7H', '7D', '3S')).toBe(0);
    expect(w('7H', '7D', '7S')).toBe(2);
  });

  it('throws can only be trumped, and the largest unit decides between trumpers', () => {
    expect(win('AH AH QH', 'KH KH JH', '3S 3S 4S', '5S 5S 3S')).toBe(3);
    expect(win('AH AH QH 10H', '9S 9S 3S 3S', '8S 8S 4S 5S')).toBe(1); // read as pair 99 + singles
    expect(win('AH AH QH', '3S 4S 5S', 'KH JH 9H')).toBe(0); // no pair: does not match
  });

  it('largest shape of a mixed throw', () => {
    const lead = split('AD AD AD 9D 9D 10D 10D', x); // tractor first, then the triple
    expect(shapes(lead)).toEqual([[2, 2], [3, 1]]);
    const plays = ['AD AD AD 9D 9D 10D 10D', '3S 3S 3S JS JS QS QS', 'KS KS KS 4S 4S 5S 5S'].map((t, seat) => ({
      seat,
      cards: c(t),
    }));
    expect(trickWinner(lead, plays, x)).toBe(1); // the tractor decides: Q beats 5
  });

  it('a play mixing groups never wins', () => {
    expect(win('9H 9H', 'AH AS', '3D 4D')).toBe(0);
  });
});

describe('trickWinner: more of rules 9.5', () => {
  it('returns seats, not play indices, and works on a partial trick', () => {
    const lead = split('9H 9H', x);
    const plays: Play[] = [{ seat: 2, cards: c('9H 9H') }];
    expect(trickWinner(lead, plays, x)).toBe(2);
    plays.push({ seat: 3, cards: c('JH JH') });
    expect(trickWinner(lead, plays, x)).toBe(3);
    plays.push({ seat: 0, cards: c('3D 4D') });
    expect(trickWinner(lead, plays, x)).toBe(3);
    plays.push({ seat: 1, cards: c('4S 4S') });
    expect(trickWinner(lead, plays, x)).toBe(1);
  });

  it('a play in the led group never beats a trumping play', () => {
    expect(win('9H 9H', '3S 3S', 'JH JH')).toBe(1);
    expect(win('KH', '3S', 'AH')).toBe(1);
  });

  it('cards of another plain suit cannot win, however high', () => {
    expect(win('3H', 'AD')).toBe(0);
    expect(win('3H 3H', 'AD AD', 'AC AC')).toBe(0);
  });

  it('when trump is led, plain cards cannot win', () => {
    expect(win('3S', 'AH', '4S')).toBe(2);
    expect(win('3S', 'AH', 'AD')).toBe(0);
    expect(win('3S 3S', 'AH AH', 'KC KC')).toBe(0);
  });

  it('a throw led in trump cannot be beaten by trump', () => {
    expect(shapes(split('AS AS 3S', x))).toEqual([[2, 1], [1, 1]]);
    expect(win('AS AS 3S', 'BJ BJ SJ')).toBe(0);
  });

  it('a throw led in a plain suit cannot be beaten in that suit', () => {
    expect(win('KH KH 9H', 'AH AH 10H')).toBe(0);
  });

  it('a trumping play beats any number of matching plays in the led group', () => {
    expect(win('4H 4H 5H 5H', 'AH AH KH KH', '3S 3S 4S 4S', 'QH QH JH JH')).toBe(2);
  });

  it('trumps a tractor across the shared level position (level 7, trump spades)', () => {
    const t = ctx(7, 'S');
    const lead = '4H 4H 5H 5H';
    const w = (...rest: string[]) =>
      trickWinner([unit(lead, t)], [lead, ...rest].map((s, seat) => ({ seat, cards: c(s) })), t);
    expect(w('7H 7H 7D 7D')).toBe(0); // both pairs at one position: not a tractor
    expect(w('7H 7H 7D 7D', 'AS AS 7H 7H')).toBe(2); // A then the shared level position
    expect(w('AS AS 7H 7H', '7D 7D 7S 7S')).toBe(2); // top 13 beats top 12
    expect(w('7D 7D 7S 7S', 'AS AS 7H 7H')).toBe(1); // lower top does not over-trump
    expect(w('AS AS 7H 7H', 'AS AS 7D 7D')).toBe(1); // same top: the earlier trumper keeps it
    expect(w('7S 7S SJ SJ', 'SJ SJ BJ BJ')).toBe(2);
  });

  it('off-suit level pairs: equal to each other, below the trump-suit level pair', () => {
    const t = ctx(7, 'S');
    const w = (...p: string[]) => trickWinner([unit(p[0]!, t)], p.map((s, seat) => ({ seat, cards: c(s) })), t);
    expect(w('7H 7H', '7D 7D', 'AS AS')).toBe(0);
    expect(w('7H 7H', '7D 7D', '7S 7S')).toBe(2);
    expect(w('7H 7H', '7D 7S')).toBe(0); // not a pair: does not match
  });

  it('no-trump', () => {
    const n = ctx(7, 'NT');
    const w = (...p: string[]) => trickWinner([unit(p[0]!, n)], p.map((s, seat) => ({ seat, cards: c(s) })), n);
    // a plain lead is trumped by level cards and jokers
    expect(w('9H 9H', '7H 7D')).toBe(0); // two level cards of different suits are not a pair
    expect(w('9H 9H', '7H 7D', '7S 7S', 'SJ SJ')).toBe(3);
    expect(w('9H 9H', '7S 7S', '7C 7C')).toBe(1); // every level card shares one position
    expect(w('AS', '7C')).toBe(1); // spades are a plain suit in no-trump
    // a trump lead
    expect(w('7H', '7S')).toBe(0);
    expect(w('7H', 'SJ', 'BJ')).toBe(2);
    expect(w('BJ', 'AS', 'BJ')).toBe(0);
  });

  it('a trumping play is read in the split that gives it the highest top', () => {
    const lead = split('AD AD AD 9D 9D 10D 10D', x);
    expect(shapes(lead)).toEqual([[2, 2], [3, 1]]);
    // 6655 + 44 6 is not a match; 5544 + 666 is, so the key is the top of 5544, not of 6655
    expect(bestMatch(c('4S 4S 5S 5S 6S 6S 6S'), lead, x)).toEqual({ key: 2 });
    expect(bestMatch(c('5S 5S 6S 6S 3S 3S 3S'), lead, x)).toEqual({ key: 3 });
    const plays = ['AD AD AD 9D 9D 10D 10D', '4S 4S 5S 5S 6S 6S 6S', '5S 5S 6S 6S 3S 3S 3S'].map((t, seat) => ({
      seat,
      cards: c(t),
    }));
    expect(trickWinner(lead, plays, x)).toBe(2);
  });

  it('a tie between trumpers goes to the earlier one', () => {
    const lead = split('AH AH KH KH 9H 9H', x);
    expect(shapes(lead)).toEqual([[2, 2], [2, 1]]);
    // seat 1 reads as 5544 + 33 (top 2); seat 2 as 5544 + 2H2H (top 2)
    expect(win('AH AH KH KH 9H 9H', '3S 3S 4S 4S 5S 5S', '4S 4S 5S 5S 2H 2H')).toBe(1);
    expect(win('AH AH KH KH 9H 9H', '3S 3S 4S 4S 5S 5S', '5S 5S 6S 6S 2H 2H')).toBe(2);
  });

  it('a failed throw leads its forced unit, which is a one-unit lead', () => {
    const forced = [unit('QH QH', x)];
    const plays = [{ seat: 0, cards: c('QH QH') }, { seat: 1, cards: c('3H 4H') }, { seat: 2, cards: c('KH KH') }];
    expect(trickWinner(forced, plays, x)).toBe(2);
  });

  it('does not change its inputs', () => {
    const lead = split('AH AH QH 10H', x);
    const plays: Play[] = ['AH AH QH 10H', '9S 9S 3S 3S', '8S 8S 4S 5S'].map((t, seat) => ({ seat, cards: c(t) }));
    const before = JSON.stringify({ lead, plays });
    trickWinner(lead, plays, x);
    expect(JSON.stringify({ lead, plays })).toBe(before);
  });

  it('refuses a trick with no plays or a lead with no units', () => {
    expect(() => trickWinner(split('9H 9H', x), [], x)).toThrow();
    expect(() => trickWinner([], [{ seat: 0, cards: c('9H 9H') }], x)).toThrow();
  });
});

describe('bestMatch', () => {
  const twoPairs = split('AH AH QH QH', x);

  it('is null unless the cards are one group split exactly into the lead shapes', () => {
    expect(shapes(twoPairs)).toEqual([[2, 1], [2, 1]]);
    expect(bestMatch([], twoPairs, x)).toBeNull();
    expect(bestMatch(c('3S 3S 4H 4H'), twoPairs, x)).toBeNull(); // mixed groups
    expect(bestMatch(c('3S 3S 9S'), twoPairs, x)).toBeNull(); // too few cards
    expect(bestMatch(c('3S 3S 9S 9S 9S'), twoPairs, x)).toBeNull(); // too many cards
    expect(bestMatch(c('3S 3S 3S 4S'), twoPairs, x)).toBeNull(); // a triple and a single are not two pairs
    expect(bestMatch(c('3S 4S 5S 6S'), twoPairs, x)).toBeNull();
    const pairId = c('3S')[0];
    expect(bestMatch([pairId, pairId], [unit('9H 9H', x)], x)).toBeNull(); // one card twice is not a pair
  });

  it('gives the top of a one-unit match', () => {
    expect(bestMatch(c('JH JH'), split('9H 9H', x), x)).toEqual({ key: 8 });
    expect(bestMatch(c('3S 3S'), split('9H 9H', x), x)).toEqual({ key: 0 }); // any group: trickWinner decides about groups
    expect(bestMatch(c('BJ'), split('3H', x), x)).toEqual({ key: 15 });
    expect(bestMatch(c('2S 2S 2H 2H'), split('4H 4H 5H 5H', x), x)).toEqual({ key: 13 });
    expect(bestMatch(c('2H 2H 2D 2D'), split('4H 4H 5H 5H', x), x)).toBeNull();
  });

  it('may split wider holdings into the lead shapes', () => {
    expect(bestMatch(c('3S 3S 3S 3S'), twoPairs, x)).toEqual({ key: 0 }); // four of a kind as two pairs
    expect(bestMatch(c('4S 4S 5S 5S'), twoPairs, x)).toEqual({ key: 2 }); // a tractor as two pairs
    expect(bestMatch(c('9S 9S 9S 3S'), split('AH AH QH 10H', x), x)).toEqual({ key: 6 }); // a triple as a pair and a single
  });

  it('uses the largest lead shape for the key', () => {
    const lead = split('AH AH QH 10H', x); // pair + two singles
    expect(bestMatch(c('3S 3S BJ SJ'), lead, x)).toEqual({ key: 0 }); // the pair counts, not the joker singles
    expect(bestMatch(c('9S 9S 3S 3S'), lead, x)).toEqual({ key: 6 }); // the pair of nines, not of threes
  });

  it('keys a throw of singles by its highest card', () => {
    const singles = split('AH QH 10H', x);
    expect(shapes(singles)).toEqual([[1, 1], [1, 1], [1, 1]]);
    expect(bestMatch(c('3S 9S 5S'), singles, x)).toEqual({ key: 6 });
    expect(bestMatch(c('3S 3S 3S'), singles, x)).toEqual({ key: 0 });
  });

  it('agrees with an exhaustive search over every split', () => {
    // all trump at level 2 / spades: runs of neighbouring kinds in several copies, and the
    // shared level position (2H = 2D), so that plays often have several matching splits
    const pool = c(
      '3S 3S 3S 3S 4S 4S 4S 4S 5S 5S 5S 5S 6S 6S 6S 6S KS KS AS AS AS 2H 2H 2H 2D 2D 2S 2S 2S SJ SJ SJ BJ BJ',
    );
    const leads = [
      'AH AH QH QH',
      'AH AH QH 10H',
      'AH AH KH KH 9H 9H',
      'AH AH AH QH QH',
      'AH AH AH KH KH KH 9H',
      'AD AD AD 9D 9D 10D 10D',
      '9H 9H 10H 10H',
      'AH AH AH',
      'AH QH 10H',
      'AH AH QH QH 9H 9H 7H 7H',
      'AH AH KH KH QH QH 9H 9H 8H 8H',
    ].map((t) => split(t, x));
    const rng = seeded(11);
    let matched = 0;
    let total = 0;
    for (const lead of leads) {
      for (let i = 0; i < 60; i++) {
        for (const play of samplePlays(lead, pool, rng, x)) {
          const expected = exhaustiveKey(play, lead, x);
          const got = bestMatch(play, lead, x);
          expect(got === null ? null : got.key).toBe(expected);
          total++;
          if (expected !== null) matched++;
        }
      }
    }
    expect(total).toBeGreaterThan(1500);
    expect(matched).toBeGreaterThan(total / 3); // the comparison is not only about non-matches
    expect(total - matched).toBeGreaterThan(total / 5); // nor only about matches
  });

  it('stays fast on big tables (8 decks)', () => {
    const big = (text: string) => split(text, x);
    const leads = [
      big('AH AH AH KH KH KH QH QH QH 9H 9H 7H 7H 5H 3H'),
      big('AH AH QH QH 10H 10H 8H 8H 6H 6H 4H 4H KH 9H 5H'),
      big('AH AH AH AH KH KH KH KH 10H 10H 10H 8H 8H 8H 6H 6H 4H 4H'),
      big('AH AH KH KH QH QH JH JH 10H 10H 9H 9H 8H 8H 5H 5H 3H 3H'),
    ];
    expect(leads.map(shapes)).toEqual([
      [[3, 3], [2, 1], [2, 1], [1, 1], [1, 1]],
      [[2, 1], [2, 1], [2, 1], [2, 1], [2, 1], [2, 1], [1, 1], [1, 1], [1, 1]],
      [[4, 2], [3, 1], [3, 1], [2, 1], [2, 1]],
      [[2, 7], [2, 1], [2, 1]],
    ]);
    // every trump card at level 2 / spades, eight decks
    const kinds = ['3S', '4S', '5S', '6S', '7S', '8S', '9S', '10S', 'JS', 'QS', 'KS', 'AS', '2H', '2C', '2D', '2S', 'SJ', 'BJ'];
    const pool = c(kinds.flatMap((t) => Array<string>(8).fill(t)).join(' '));
    // dense plays: a few neighbouring kinds in many copies, so that many splits exist
    const dense = c(['3S', '4S', '5S', '6S', '7S'].flatMap((t) => Array<string>(8).fill(t)).join(' '));
    // five kinds held three times each: five pairs, one short of what the second lead needs
    const shortOfPairs = c(['3S', '4S', '5S', '6S', '7S'].flatMap((t) => Array<string>(3).fill(t)).join(' '));
    const rng = seeded(5);
    let slowest = 0;
    let spent = 0;
    let calls = 0;
    let matched = 0;
    const time = (play: readonly CardId[], lead: readonly Unit[]) => {
      const t0 = performance.now();
      if (bestMatch(play, lead, x) !== null) matched++;
      const took = performance.now() - t0;
      slowest = Math.max(slowest, took);
      spent += took;
      calls++;
    };
    expect(bestMatch(shortOfPairs, leads[1], x)).toBeNull();
    time(shortOfPairs, leads[1]);
    for (const lead of leads) {
      for (let i = 0; i < 20; i++) {
        for (const from of [pool, dense]) for (const play of samplePlays(lead, from, rng, x)) time(play, lead);
      }
    }
    expect(calls).toBeGreaterThan(350);
    expect(matched).toBeGreaterThan(calls / 4);
    expect(slowest).toBeLessThan(300);
    expect(spent).toBeLessThan(2000);
  }, 15000);
});

describe('review probes', () => {
  // A trick whose lead is the canonical split of the first play, at any ctx, with seats 0, 1, 2, ...
  const winAt = (cx: Ctx, leadText: string, ...rest: string[]) =>
    trickWinner(split(leadText, cx), [leadText, ...rest].map((t, seat) => ({ seat, cards: c(t) })), cx);

  it('level A: aces are trump, kings top the plain suits, off-suit aces tie below the trump-suit ace', () => {
    const a = ctx(14, 'H');
    expect(winAt(a, 'KS', 'QS')).toBe(0);
    expect(winAt(a, 'KS', 'AS')).toBe(1); // AS is a level card: trump, not a spade
    expect(winAt(a, 'KS', 'QS', '2H', 'AD', 'AC', 'AH')).toBe(5); // 2H trumps, AD over-trumps, AC ties, AH wins
    expect(winAt(a, 'KS', 'AD', 'AC')).toBe(1);
    // the trump-suit K and an off-suit A are neighbours
    expect(winAt(a, '3S 3S 4S 4S', 'QH QH KH KH', 'KH KH AS AS', 'AD AD AH AH')).toBe(3);
    expect(winAt(a, '3S 3S 4S 4S', 'KH KH AS AS', 'QH QH KH KH')).toBe(1);
  });

  it('level 2: the plain A is top of its suit and the trump-suit A neighbours the off-suit 2s', () => {
    const t = ctx(2, 'H');
    expect(shapes(split('KS KS AS AS', t))).toEqual([[2, 2]]);
    expect(winAt(t, 'KS KS AS AS', 'AH AH 2S 2S')).toBe(1); // trump tractor: AH (11), 2S (12)
    expect(winAt(t, '3S', '2H', '2D', '2S')).toBe(1); // 2H (trump-suit level) beats 2D, 2S
    expect(winAt(x, '3H', '2H', '2D')).toBe(1); // level 2, trump spades: 2H and 2D tie
    expect(winAt(x, '3H', '2H', '2D', '2S')).toBe(3);
  });

  it('level 3: the plain and trump-suit tractors skip the level rank', () => {
    const t = ctx(3, 'S');
    expect(shapes(split('2H 2H 4H 4H', t))).toEqual([[2, 2]]);
    expect(winAt(t, '2H 2H 4H 4H', '4H 4H 5H 5H')).toBe(1);
    expect(winAt(t, '2H 2H 4H 4H', '3H 3H 4H 4H')).toBe(0); // 3H is trump: mixed groups
    expect(winAt(t, '2H 2H 4H 4H', '2S 2S 4S 4S', 'AH AH KH KH')).toBe(1);
  });

  it('no-trump: level cards and jokers form tractors, and only a matching one trumps', () => {
    const n = ctx(7, 'NT');
    expect(shapes(split('7H 7H SJ SJ', n))).toEqual([[2, 2]]);
    expect(winAt(n, '3S 3S 4S 4S', '7D 7D 7C 7C', '7H 7H SJ SJ', 'SJ SJ BJ BJ')).toBe(3);
    expect(winAt(n, '3S 3S 4S 4S', '7D 7D 7C 7C')).toBe(0); // one shared position: not a tractor
    expect(winAt(n, '3S 3S 4S 4S', '7H 7H SJ SJ', '7S 7S SJ SJ')).toBe(1); // same top: the earlier keeps it
    // a trump-led tractor in no-trump
    expect(winAt(n, '7H 7H SJ SJ', '7S 7S SJ SJ')).toBe(0);
    expect(winAt(n, '7H 7H SJ SJ', '7S 7S SJ SJ', 'SJ SJ BJ BJ')).toBe(2);
  });

  it('three decks: triples', () => {
    expect(winAt(x, '9H 9H 9H', '10H 10H 10H', 'JH JH JH')).toBe(2);
    expect(winAt(x, '9H 9H 9H', '10H 10H 10H', '3S 3S 3S', '3S 3S 4S', '4S 4S 4S', 'AH AH AH')).toBe(4);
    expect(winAt(x, '9H 9H 9H', '3S 3S 2H', '2H 2D 2C')).toBe(0); // no triple: no match
  });

  it('three decks: a width-3 tractor is matched only by a width-3 tractor of the same length', () => {
    const lead = '3H 3H 3H 4H 4H 4H';
    expect(shapes(split(lead, x))).toEqual([[3, 2]]);
    expect(winAt(x, lead, 'JH JH JH QH QH QH', '5S 5S 6S 6S 7S 7S', '5S 5S 5S 7S 7S 7S')).toBe(1);
    expect(winAt(x, lead, 'JH JH JH QH QH QH', '5S 5S 5S 6S 6S 6S', 'QH QH QH KH KH KH')).toBe(2);
    expect(winAt(x, lead, '5S 5S 5S 6S 6S 6S', '2H 2H 2H 2S 2S 2S')).toBe(2); // 2H (12) and 2S (13) neighbour
  });

  it('four decks: a quad outranks a tractor of the same size, so it decides between trumpers', () => {
    const lead = split('AH AH AH AH 9H 9H 10H 10H', x);
    expect(shapes(lead)).toEqual([[4, 1], [2, 2]]);
    const plays = ['AH AH AH AH 9H 9H 10H 10H', '3S 3S 3S 3S QS QS KS KS', '4S 4S 4S 4S 5S 5S 6S 6S'].map((t, seat) => ({
      seat,
      cards: c(t),
    }));
    expect(trickWinner(lead, plays, x)).toBe(2); // quad 4S beats quad 3S, whatever the tractors
    expect(bestMatch(c('3S 3S 3S 3S QS QS KS KS'), lead, x)).toEqual({ key: 0 });
    expect(bestMatch(c('3S 3S 3S 3S 4S 4S 4S 4S'), lead, x)).toBeNull(); // two quads: no tractor left
  });

  it('two pairs led: the higher of each trumper\'s two pairs decides, a tractor read as two pairs', () => {
    expect(winAt(x, 'AH AH QH QH', '9S 9S 3S 3S', '5S 5S 6S 6S')).toBe(1);
    expect(winAt(x, 'AH AH QH QH', '5S 5S 6S 6S', '3S 3S 9S 9S')).toBe(2);
  });

  it('a tractor-and-single throw: the tractor decides, not a joker single', () => {
    expect(shapes(split('AH AH KH KH 9H', x))).toEqual([[2, 2], [1, 1]]);
    expect(winAt(x, 'AH AH KH KH 9H', '3S 3S 4S 4S BJ', '5S 5S 6S 6S 3S')).toBe(2);
    expect(winAt(x, 'AH AH KH KH 9H', '5S 5S 6S 6S 3S', '3S 3S 4S 4S BJ')).toBe(1);
  });

  it('a throw of singles: the highest card of each trumper decides', () => {
    expect(winAt(x, 'AH KH 9H', '3S 4S 5S', 'BJ 3S 4S', '2S 3S 4S')).toBe(2);
  });

  it('the shared level position inside a trumped throw (level 7, trump spades)', () => {
    const t = ctx(7, 'S');
    const lead = 'AH AH KH KH 9H 9H';
    expect(shapes(split(lead, t))).toEqual([[2, 2], [2, 1]]);
    expect(bestMatch(c('AS AS 7H 7H 7D 7D'), split(lead, t), t)).toEqual({ key: 12 });
    expect(bestMatch(c('7H 7H 7D 7D 7C 7C'), split(lead, t), t)).toBeNull(); // three pairs at one position
    expect(winAt(t, lead, 'AS AS 7H 7H 7D 7D', '7C 7C 7S 7S 3S 3S')).toBe(2);
    expect(winAt(t, lead, '7C 7C 7S 7S 3S 3S', 'AS AS 7H 7H 7D 7D')).toBe(1);
    // a trump-led tractor across the shared position
    expect(winAt(t, 'AS AS 7H 7H', 'AS AS 7D 7D', 'KS KS AS AS')).toBe(0);
    expect(winAt(t, 'AS AS 7H 7H', 'AS AS 7D 7D', '7D 7D 7S 7S')).toBe(2);
  });

  it('seats wrap around: the lead need not be seat 0', () => {
    const lead = split('9H 9H', x);
    const plays: Play[] = [
      { seat: 3, cards: c('9H 9H') },
      { seat: 0, cards: c('3S 3S') },
      { seat: 1, cards: c('JH JH') },
      { seat: 2, cards: c('4S 4S') },
    ];
    expect(trickWinner(lead, plays, x)).toBe(2);
    expect(trickWinner(lead, plays.slice(0, 3), x)).toBe(0);
    expect(trickWinner(lead, plays.slice(0, 1), x)).toBe(3);
  });

  it('an empty play cannot win and does not throw', () => {
    const plays: Play[] = [
      { seat: 0, cards: c('9H') },
      { seat: 1, cards: [] },
    ];
    expect(trickWinner(split('9H', x), plays, x)).toBe(0);
  });

  it('keys by the lead\'s largest unit even when the units are not given largest first', () => {
    const lead = [unit('QH', x), unit('AH AH', x)];
    expect(bestMatch(c('3S 3S BJ'), lead, x)).toEqual({ key: 0 });
    const plays = ['AH AH QH', '3S 3S BJ', '4S 4S 3S'].map((t, seat) => ({ seat, cards: c(t) }));
    expect(trickWinner(lead, plays, x)).toBe(2);
  });
});

function seeded(seed: number): () => number {
  let s = seed;
  return () => (s = (s * 16807) % 2147483647) / 2147483647;
}

// Three plays with as many cards as the lead, drawn from `pool`: random cards
// (they rarely match); cards built from random units of the lead's shapes
// (they match, often in several ways); and that built play with one card
// swapped for another card of the pool (it may or may not match).
function samplePlays(lead: readonly Unit[], pool: readonly CardId[], rng: () => number, x: Ctx): CardId[][] {
  const pick = <T,>(items: readonly T[]): T => items[Math.floor(rng() * items.length)];
  const size = lead.reduce((n, u) => n + unitSize(u), 0);
  const plays = [shuffle(pool, rng).slice(0, size)];
  let left = shuffle(pool, rng);
  const built: CardId[] = [];
  for (const u of lead) {
    const options = candidateUnits(left, x).filter((v) => sameShape(v, u));
    if (options.length === 0) return plays;
    const chosen = pick(options);
    built.push(...chosen.cards);
    left = removeCards(left, chosen.cards);
  }
  const swapped = built.slice();
  swapped[Math.floor(rng() * swapped.length)] = pick(left);
  plays.push(built, swapped);
  return plays;
}

// Every way of splitting `cards` into units with the lead's shapes, tried
// smallest shape first (the opposite order to the implementation), with no
// shortcuts: the highest top among the units of the lead's largest shape, or
// null when no split exists. Memoised on the remaining kinds.
function exhaustiveKey(cards: readonly CardId[], lead: readonly Unit[], x: Ctx): number | null {
  const order = lead.map((u): Shape => ({ width: u.width, length: u.length }));
  order.sort((a, b) => unitSize(a) - unitSize(b) || a.width - b.width);
  const keyShape = order[order.length - 1];
  const memo = new Map<string, number | null>();
  const go = (remaining: readonly CardId[], index: number): number | null => {
    if (index === order.length) return remaining.length === 0 ? -Infinity : null;
    const id = index + '|' + remaining.map((card) => kindOf(card)).sort((a, b) => a - b).join(',');
    if (memo.has(id)) return memo.get(id)!;
    let best: number | null = null;
    for (const u of candidateUnits(remaining, x)) {
      if (!sameShape(u, order[index])) continue;
      const rest = go(removeCards(remaining, u.cards), index + 1);
      if (rest === null) continue;
      const here = sameShape(u, keyShape) ? Math.max(rest, u.top) : rest;
      if (best === null || here > best) best = here;
    }
    memo.set(id, best);
    return best;
  };
  if (singleGroup(cards, x) === null) return null;
  return go(cards, 0);
}
