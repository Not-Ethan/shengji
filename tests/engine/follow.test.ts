import { describe, expect, it } from 'vitest';
import { buildDeck, cardId, kindOf, shuffle } from '../../src/engine/cards';
import type { CardId, Kind } from '../../src/engine/cards';
import { checkFollow, containsOwed, followRequirement, someLegalFollow } from '../../src/engine/follow';
import type { Owed } from '../../src/engine/follow';
import { cardsInGroup, groupOf, positionOf } from '../../src/engine/order';
import type { Ctx, Group } from '../../src/engine/order';
import { asSingleUnit, canonicalSplit, compareUnits, unitSize } from '../../src/engine/units';
import type { Shape, Unit } from '../../src/engine/units';
import { c, ctx, split, unit } from '../helpers';

const x = ctx(2, 'S'); // hearts, clubs, diamonds are plain; level 2
const lead = (t: string) => [unit(t, x)];
const ok = (l: Unit[], hand: string, play: string) => checkFollow(l, c(hand), c(play), x);
const owedShapes = (l: readonly Unit[], hand: string, y: Ctx = x) =>
  followRequirement(l, c(hand), y).options.map((o) => [o.tractors, o.sets]);
const T22: Shape = { width: 2, length: 2 };

function seeded(seed: number): () => number {
  let s = seed;
  return () => (s = (s * 16807) % 2147483647) / 2147483647;
}

describe('following (plan examples)', () => {
  it('follows a pair (rules 9.4 examples)', () => {
    expect(ok(lead('AH AH'), '5H 5H 5H 9H 8H 3D', '9H 8H')).toEqual({ ok: true });
    expect(ok(lead('AH AH'), '5H 5H 5H 9H 8H 3D', '5H 5H')).toEqual({ ok: true });
    expect(ok(lead('AH AH'), '5H 5H 5H 9H 9H', '9H 9H')).toEqual({ ok: true });
    expect(ok(lead('AH AH'), '5H 5H 5H 9H 9H', '5H 5H')).toEqual({ ok: true });
    expect(ok(lead('AH AH'), '5H 5H 5H 9H 9H', '9H 5H')).toEqual({ ok: false, error: 'owes-structure' });
  });
  it('a led triple forces out a pair', () => {
    expect(ok(lead('AH AH AH'), '9H 9H 8H 6H', '9H 9H 8H')).toEqual({ ok: true });
    expect(ok(lead('AH AH AH'), '9H 9H 8H 6H', '9H 8H 6H')).toEqual({ ok: false, error: 'owes-structure' });
  });
  it('a pair tractor never breaks triples', () => {
    expect(ok(lead('AH AH KH KH'), '3H 3H 3H 4H 4H 4H 9H 8H 7H 6H', '9H 8H 7H 6H')).toEqual({ ok: true });
    expect(ok(lead('AH AH KH KH'), '3H 3H 3H 4H 4H 4H 9H', '9H 3H 4H 4H')).toEqual({ ok: true });
  });
  it('owes the longest tractor, then pairs', () => {
    const y = ctx(2, 'H'); // spades plain here
    const l = [unit('3S 3S 4S 4S 5S 5S', y)];
    expect(checkFollow(l, c('AS AS KS KS 9S 9S 7S'), c('AS AS KS KS 9S 9S'), y)).toEqual({ ok: true });
    expect(checkFollow(l, c('AS AS KS KS 9S 9S 7S'), c('AS AS KS KS 9S 7S'), y)).toEqual({ ok: false, error: 'owes-structure' });
    const l2 = [unit('AS AS KS KS', y)];
    expect(checkFollow(l2, c('3S 3S 4S 4S 5S 5S'), c('3S 3S 4S 4S'), y)).toEqual({ ok: true });
    expect(checkFollow(l2, c('3S 3S 4S 4S 5S 5S'), c('4S 4S 5S 5S'), y)).toEqual({ ok: true });
    expect(checkFollow(l2, c('3S 3S 4S 4S 5S 5S'), c('3S 3S 5S 5S'), y)).toEqual({ ok: false, error: 'owes-structure' });
  });
  it('never splits a set to fill a smaller owed amount', () => {
    const five = [unit('AH AH AH AH AH', x)];
    expect(checkFollow(five, c('7H 7H 7H 8H 8H 8H JH 4H'), c('7H 7H 7H JH 4H'), x)).toEqual({ ok: true });
    expect(checkFollow(five, c('7H 7H 7H 8H 8H 8H JH 4H'), c('7H 7H 8H 8H JH'), x)).toEqual({ ok: false, error: 'owes-structure' });
  });
  it('against a throw, only the choices that owe the most count', () => {
    const l = split('AH AH KH KH 9H 9H 8H 8H', x);
    const hand = '3H 3H 4H 4H 5H 5H 6H 6H QH QH';
    expect(checkFollow(l, c(hand), c('3H 3H 4H 4H 5H 5H 6H 6H'), x)).toEqual({ ok: true });
    expect(checkFollow(l, c(hand), c('4H 4H 5H 5H 3H 3H QH QH'), x)).toEqual({ ok: false, error: 'owes-structure' });
  });
  it('handles short suits and voids', () => {
    expect(ok(lead('AH AH'), 'KH 3D 4D', 'KH 3D')).toEqual({ ok: true });
    expect(ok(lead('AH AH'), 'KH 3D 4D', '3D 4D')).toEqual({ ok: false, error: 'must-play-all' });
    expect(ok(lead('AH AH'), '3D 4D 5C', '3D 5C')).toEqual({ ok: true });
    expect(ok(lead('AH AH'), 'KH QH 9H 3D', 'KH 3D')).toEqual({ ok: false, error: 'must-follow' });
    expect(ok(lead('AH AH'), 'KH QH 9H', 'KH')).toEqual({ ok: false, error: 'wrong-count' });
    expect(ok(lead('AH AH'), 'KH QH 9H', 'KH 8H')).toEqual({ ok: false, error: 'not-in-hand' });
  });
  it('treats level cards as trump when following', () => {
    const t = ctx(7, 'S');
    expect(checkFollow([unit('AH', t)], c('7H 3D'), c('3D'), t)).toEqual({ ok: true }); // 7H is trump, so void in hearts
    expect(checkFollow([unit('AS', t)], c('7H 3D'), c('3D'), t)).toEqual({ ok: false, error: 'must-play-all' });
  });
  it('reports the requirement', () => {
    const r = followRequirement(lead('AH AH'), c('5H 5H 5H 9H 9H 3D'), x);
    expect(r).toMatchObject({ group: 'H', count: 2, playAll: false });
    expect(r.options.map((o) => [o.tractors, o.sets])).toEqual([[[], [2]]]);
    expect(followRequirement(lead('AH AH'), c('KH 3D 4D'), x).playAll).toBe(true);
  });
  it('always produces a legal follow, quickly', () => {
    const rng = seeded(7);
    for (let i = 0; i < 300; i++) {
      const deck = shuffle(buildDeck(4), rng);
      const hand = deck.slice(0, 26);
      const leads = [lead('AH AH'), lead('AH AH AH'), lead('AH AH KH KH'), lead('KH'), split('AH AH KH KH 9H 9H 8H 8H', x)];
      for (const l of leads) expect(checkFollow(l, hand, someLegalFollow(l, hand, x), x)).toEqual({ ok: true });
    }
  }, 5000);
});

describe('what a follower owes (rules 9.4 in detail)', () => {
  it('the remaining rules examples hold', () => {
    // Led a pair, holding 5 5 5 9 8: nothing owed beyond two cards of the suit.
    expect(owedShapes(lead('AH AH'), '5H 5H 5H 9H 8H')).toEqual([[[], []]]);
    // Led A A K K, holding 3 3 3 4 4 4 9 8 7 6: the triples are protected.
    expect(owedShapes(lead('AH AH KH KH'), '3H 3H 3H 4H 4H 4H 9H 8H 7H 6H')).toEqual([[[], []]]);
    // Led A A K K, holding 3 3 3 4 4 4 and one other card: any four of those seven.
    expect(ok(lead('AH AH KH KH'), '3H 3H 3H 4H 4H 4H 9H', '3H 3H 3H 4H')).toEqual({ ok: true });
    // Led five of a kind, holding 7 7 7 8 8 8 J 4: one triple and two free cards.
    expect(owedShapes([unit('AH AH AH AH AH', x)], '7H 7H 7H 8H 8H 8H JH 4H')).toEqual([[[], [3]]]);
    expect(checkFollow([unit('AH AH AH AH AH', x)], c('7H 7H 7H 8H 8H 8H JH 4H'), c('8H 8H 8H 7H JH'), x)).toEqual({ ok: true });
    // The throw example owes two two-pair tractors, and nothing else.
    expect(owedShapes(split('AH AH KH KH 9H 9H 8H 8H', x), '3H 3H 4H 4H 5H 5H 6H 6H QH QH')).toEqual([[[T22, T22], []]]);
    // Led a tractor of three pairs, holding A A K K 9 9 7: the tractor A A K K, then the pair.
    expect(owedShapes([unit('3S 3S 4S 4S 5S 5S', ctx(2, 'H'))], 'AS AS KS KS 9S 9S 7S', ctx(2, 'H'))).toEqual([[[T22], [2]]]);
  });

  it('counts the choice of which set step 2 takes against a throw', () => {
    // First led unit, three pairs: a two-pair tractor (3344 or 6677), then one more pair (step 2).
    // Taking QQ or AA there leaves the other run whole for the second led unit; taking 66 or 77 does not.
    const l = [unit('KH KH QH QH JH JH', x), unit('9H 9H 8H 8H', x)];
    const hand = '3H 3H 4H 4H 6H 6H 7H 7H QH QH AH AH';
    expect(owedShapes(l, hand)).toEqual([[[T22, T22], [2]]]);
    expect(checkFollow(l, c(hand), c('3H 3H 4H 4H 6H 6H 7H 7H QH QH'), x)).toEqual({ ok: true });
    expect(checkFollow(l, c(hand), c('AH AH 4H 4H 6H 6H 7H 7H 3H 3H'), x)).toEqual({ ok: true });
    expect(checkFollow(l, c(hand), c('3H 3H 4H 4H 6H 6H QH QH AH AH'), x)).toEqual({ ok: false, error: 'owes-structure' });
    expect(checkFollow(l, c(hand), c('3H 3H 6H 6H 7H 7H QH QH AH AH'), x)).toEqual({ ok: false, error: 'owes-structure' });
  });

  it('counts the choice of which part of a run step 1 takes against a throw', () => {
    // A led tractor of three pairs owes a three-pair tractor from the run 3..8 (level 7: 3 4 5 6 8).
    // Taking 3-4-5 or 5-6-8 leaves a two-pair tractor for the second led unit; 4-5-6 would not.
    const t = ctx(7, 'S');
    const l = [unit('AH AH KH KH QH QH', t), unit('JH JH 10H 10H', t)];
    const hand = '3H 3H 4H 4H 5H 5H 6H 6H 8H 8H KH';
    expect(owedShapes(l, hand, t)).toEqual([[[{ width: 2, length: 3 }, T22], []]]);
    expect(checkFollow(l, c(hand), c('3H 3H 4H 4H 5H 5H 6H 6H 8H 8H'), t)).toEqual({ ok: true });
    expect(checkFollow(l, c(hand), c('3H 3H 4H 4H 5H 5H 6H 6H 8H KH'), t)).toEqual({ ok: false, error: 'owes-structure' });
  });

  it('counts the choice of narrower sets in step 3 against a throw', () => {
    // The led triple tractor owes three pairs (step 3). Taking 66 99 QQ leaves 3344 for the led pair tractor.
    const l = [unit('AH AH AH KH KH KH', x), unit('9H 9H 8H 8H', x)];
    const hand = '3H 3H 4H 4H 6H 6H 9H 9H QH QH AH AH AH AH';
    expect(owedShapes(l, hand)).toEqual([[[T22], [2, 2, 2]]]);
    expect(checkFollow(l, c(hand), c('3H 3H 4H 4H 6H 6H 9H 9H QH QH'), x)).toEqual({ ok: true });
    expect(checkFollow(l, c(hand), c('3H 3H 4H 4H 6H 6H 9H 9H AH AH'), x)).toEqual({ ok: true }); // a protected pair, by choice
    expect(checkFollow(l, c(hand), c('3H 3H 6H 6H 9H 9H QH QH AH AH'), x)).toEqual({ ok: false, error: 'owes-structure' });
  });

  it('keeps every way that owes the most when they differ', () => {
    // The led four-wide tractor owes six pairs (step 3). Leaving 2S..5S (or 3S..6S) gives the led
    // pair tractor a four-pair tractor; leaving 2S3S and 5S6S gives it two two-pair tractors.
    // Both owe eight tractor cards and twelve set cards, so either is a legal way to follow.
    const t = ctx(7, 'S');
    const l = [unit('AS AS AS AS KS KS KS KS QS QS QS QS', t), unit('BJ BJ SJ SJ 7S 7S 7H 7H', t)];
    const hand = '2S 2S 3S 3S 4S 4S 5S 5S 6S 6S 9S 9S JS JS KS KS 7H 7H 7C 7C 7D 7D SJ SJ 3D';
    const six = [2, 2, 2, 2, 2, 2];
    expect(owedShapes(l, hand, t)).toEqual(expect.arrayContaining([[[{ width: 2, length: 4 }], six], [[T22, T22], six]]));
    expect(owedShapes(l, hand, t)).toHaveLength(2);
    const pairs = ' 9S 9S JS JS KS KS 7H 7H 7C 7C 7D 7D';
    expect(checkFollow(l, c(hand), c('2S 2S 3S 3S 4S 4S 5S 5S' + pairs), t)).toEqual({ ok: true });
    expect(checkFollow(l, c(hand), c('2S 2S 3S 3S 5S 5S 6S 6S' + pairs), t)).toEqual({ ok: true });
    expect(checkFollow(l, c(hand), c('2S 2S 3S 3S 4S 4S 6S 6S' + pairs), t)).toEqual({ ok: false, error: 'owes-structure' });
    expect(checkFollow(l, c(hand), c('2S 2S 3S 3S 4S 4S 5S 5S 6S 6S SJ SJ' + pairs.slice(0, 24)), t)).toEqual({ ok: true });
  });

  it('treats off-suit level cards as one position', () => {
    const t = ctx(7, 'S');
    const l = [unit('AS AS KS KS', t)];
    expect(owedShapes(l, '7H 7H 7D 7D 3S 4S', t)).toEqual([[[], [2, 2]]]);
    expect(checkFollow(l, c('7H 7H 7D 7D 3S 4S'), c('7D 7D 7H 7H'), t)).toEqual({ ok: true });
    expect(checkFollow(l, c('7H 7H 7D 7D 3S 4S'), c('7H 7H 7D 3S'), t)).toEqual({ ok: false, error: 'owes-structure' });
  });

  it('owes a tractor through the shared level position', () => {
    const t = ctx(7, 'S');
    const l = [unit('KS KS QS QS JS JS', t)];
    const hand = 'AS AS 7H 7H 7D 7D 7S 7S 3S';
    expect(owedShapes(l, hand, t)).toEqual([[[{ width: 2, length: 3 }], []]]);
    expect(checkFollow(l, c(hand), c('AS AS 7D 7D 7S 7S'), t)).toEqual({ ok: true });
    expect(checkFollow(l, c(hand), c('AS AS 7H 7H 7S 7S'), t)).toEqual({ ok: true });
    expect(checkFollow(l, c(hand), c('AS AS 7H 7H 7D 7D'), t)).toEqual({ ok: false, error: 'owes-structure' });
    expect(checkFollow(l, c(hand), c('7H 7H 7S 7S 7D 7D'), t)).toEqual({ ok: false, error: 'owes-structure' });
  });

  it('in no-trump, level cards and jokers make owed tractors', () => {
    const nt = ctx(2, 'NT');
    const l = [unit('SJ SJ BJ BJ', nt)];
    const hand = '2H 2H SJ SJ 2C BJ 3S';
    expect(owedShapes(l, hand, nt)).toEqual([[[T22], []]]);
    expect(checkFollow(l, c(hand), c('SJ SJ 2H 2H'), nt)).toEqual({ ok: true });
    expect(checkFollow(l, c(hand), c('SJ SJ 2C BJ'), nt)).toEqual({ ok: false, error: 'owes-structure' });
    expect(checkFollow(l, c(hand), c('SJ SJ 2H 3S'), nt)).toEqual({ ok: false, error: 'must-follow' });
  });

  it('a led triple tractor owes pairs, never a pair tractor (rules 14.8)', () => {
    const l = [unit('AH AH AH KH KH KH', x)];
    expect(owedShapes(l, '3H 3H 4H 4H 5H 5H 9H')).toEqual([[[], [2, 2, 2]]]);
    expect(ok(l, '3H 3H 4H 4H 5H 5H 9H', '3H 3H 4H 4H 5H 5H')).toEqual({ ok: true });
    expect(ok(l, '3H 3H 4H 4H 5H 5H 9H', '3H 3H 4H 4H 5H 9H')).toEqual({ ok: false, error: 'owes-structure' });
  });

  it('owes forceable triple tractors against a led triple tractor', () => {
    const l = [unit('AH AH AH KH KH KH', x)];
    expect(owedShapes(l, '3H 3H 3H 4H 4H 4H 5H 5H 9H')).toEqual([[[{ width: 3, length: 2 }], []]]);
    expect(ok(l, '3H 3H 3H 4H 4H 4H 5H 5H 9H', '3H 3H 3H 4H 4H 4H')).toEqual({ ok: true });
    expect(ok(l, '3H 3H 3H 4H 4H 4H 5H 5H 9H', '3H 3H 3H 4H 4H 5H')).toEqual({ ok: false, error: 'owes-structure' });
  });

  it('does steps 2 and 3 for one led unit', () => {
    // A led triple tractor: one triple (step 2), then a pair fits in the three cards still owed (step 3).
    const l = [unit('AH AH AH KH KH KH', x)];
    const hand = '7H 7H 7H 9H 9H 5H 5H JH 4H';
    expect(owedShapes(l, hand)).toEqual([[[], [3, 2]]]);
    expect(ok(l, hand, '7H 7H 7H 5H 5H JH')).toEqual({ ok: true });
    expect(ok(l, hand, '7H 7H 7H 9H 5H JH')).toEqual({ ok: false, error: 'owes-structure' });
    expect(ok(l, hand, '9H 9H 5H 5H JH 4H')).toEqual({ ok: false, error: 'owes-structure' });
  });

  it('takes the largest narrower set that fits, then smaller ones', () => {
    const four = [unit('AH AH AH AH', x)];
    const hand = '7H 7H 7H 8H 8H 9H 9H JH';
    expect(owedShapes(four, hand)).toEqual([[[], [3]]]); // after the triple, one card is owed: no pair fits
    expect(ok(four, hand, '7H 7H 7H 8H')).toEqual({ ok: true });
    expect(ok(four, hand, '8H 8H 9H 9H')).toEqual({ ok: false, error: 'owes-structure' });
    const five = [unit('AH AH AH AH AH', x)];
    expect(owedShapes(five, '8H 8H 9H 9H JH 4H')).toEqual([[[], [2, 2]]]);
    expect(ok(five, '8H 8H 9H 9H JH 4H', '8H 8H 9H 9H JH')).toEqual({ ok: true });
    expect(ok(five, '8H 8H 9H 9H JH 4H', '8H 8H 9H JH 4H')).toEqual({ ok: false, error: 'owes-structure' });
  });

  it('lets protected cards meet what is owed', () => {
    expect(ok(lead('AH AH'), '5H 5H 5H 5H 9H 9H', '5H 5H')).toEqual({ ok: true });
    expect(ok(lead('AH AH'), '5H 5H 5H 5H 9H 9H', '5H 9H')).toEqual({ ok: false, error: 'owes-structure' });
    // Led a pair tractor: 5566 is owed (the triples are protected), and 3344 from the triples has the right shape.
    const l = lead('AH AH KH KH');
    const hand = '3H 3H 3H 4H 4H 4H 5H 5H 6H 6H';
    expect(owedShapes(l, hand)).toEqual([[[T22], []]]);
    expect(ok(l, hand, '5H 5H 6H 6H')).toEqual({ ok: true });
    expect(ok(l, hand, '3H 3H 4H 4H')).toEqual({ ok: true });
    expect(ok(l, hand, '4H 4H 5H 5H')).toEqual({ ok: true });
    expect(ok(l, hand, '3H 3H 5H 5H')).toEqual({ ok: false, error: 'owes-structure' });
  });

  it('does not force a pair from a kind held more times than led', () => {
    // Led a triple tractor and a pair; four 5s are protected against both.
    const l = [unit('AH AH AH KH KH KH', x), unit('9H 9H', x)];
    expect(owedShapes(l, '5H 5H 5H 5H 8H 7H 6H 4H 3H')).toEqual([[[], []]]);
  });

  it('a led single owes only a card of the group', () => {
    const r = followRequirement(lead('KH'), c('3H 3H 4H 4H 5H 3D'), x);
    expect(r.options).toEqual([{ tractors: [], sets: [], example: [] }]);
    expect(ok(lead('KH'), '3H 3H 4H 4H 5H 3D', '5H')).toEqual({ ok: true });
    expect(ok(lead('KH'), '3H 3H 4H 4H 5H 3D', '3D')).toEqual({ ok: false, error: 'must-follow' });
  });

  it('must play every card of the group when holding exactly as many as led', () => {
    expect(ok(lead('AH AH'), 'KH QH 3D', 'QH KH')).toEqual({ ok: true });
    expect(ok(lead('AH AH'), 'KH QH 3D', 'KH 3D')).toEqual({ ok: false, error: 'must-play-all' });
    expect(followRequirement(lead('AH AH'), c('KH QH 3D'), x)).toMatchObject({ playAll: true, options: [] });
  });

  it('rejects a card played twice', () => {
    const hand = c('KH QH 9H');
    expect(checkFollow(lead('AH AH'), hand, [hand[0], hand[0]], x)).toEqual({ ok: false, error: 'not-in-hand' });
  });

  it('checks the count before anything else', () => {
    expect(ok(lead('AH AH'), 'KH QH 9H', 'KH QH 9H')).toEqual({ ok: false, error: 'wrong-count' });
    expect(ok(lead('AH AH'), 'KH 3D', '')).toEqual({ ok: false, error: 'wrong-count' });
  });

  it('reports the requirement of a throw', () => {
    const l = split('AH AH KH KH 9H 9H 8H 8H', x);
    const r = followRequirement(l, c('3H 3H 4H 4H 5H 5H 6H 6H QH QH 2C'), x);
    expect(r).toMatchObject({ group: 'H', count: 8, playAll: false });
    expect(r.inGroup).toHaveLength(10);
    expect(r.options).toHaveLength(1);
    expect(r.options[0].example.slice().sort((a, b) => a - b)).toEqual(c('3H 3H 4H 4H 5H 5H 6H 6H').sort((a, b) => a - b));
  });

  it('plays the owed example and then the lowest cards', () => {
    const hand = c('5H 5H 5H 9H 9H AH 3D');
    const play = someLegalFollow(lead('AH AH AH'), hand, x);
    expect(play).toHaveLength(3);
    expect(checkFollow(lead('AH AH AH'), hand, play, x)).toEqual({ ok: true });
    const voidHand = c('KD 3S 4C');
    expect(someLegalFollow(lead('AH AH'), voidHand, x).sort((a, b) => a - b)).toEqual(c('3S 4C').sort((a, b) => a - b));
    const shortHand = c('KH 3S 4C');
    expect(someLegalFollow(lead('AH AH'), shortHand, x).sort((a, b) => a - b)).toEqual(c('KH 3S').sort((a, b) => a - b));
  });
});

describe('containsOwed', () => {
  const owed = (tractors: Shape[], sets: number[]): Owed => ({ tractors, sets, example: [] });
  it('finds owed sets and tractors in a play', () => {
    expect(containsOwed(c('5H 5H 5H 5H'), owed([], [2, 2]), x)).toBe(true); // four of a kind holds two pairs
    expect(containsOwed(c('5H 5H 5H 6H'), owed([], [2, 2]), x)).toBe(false);
    expect(containsOwed(c('5H 5H 5H 6H 6H 6H'), owed([T22], [2]), x)).toBe(false);
    expect(containsOwed(c('5H 5H 5H 5H 6H 6H'), owed([T22], [2]), x)).toBe(true);
    expect(containsOwed(c('3H 3H 3H 4H 4H 4H'), owed([{ width: 3, length: 2 }], []), x)).toBe(true);
    expect(containsOwed(c('3H 3H 3H 4H 4H 5H'), owed([{ width: 3, length: 2 }], []), x)).toBe(false);
    expect(containsOwed(c('3H 3H 5H 5H'), owed([T22], []), ctx(4, 'S'))).toBe(true); // the level rank is skipped
    expect(containsOwed(c('3H 3H 5H 5H'), owed([T22], []), x)).toBe(false);
    expect(containsOwed(c('9H 8H'), owed([], []), x)).toBe(true);
  });
  it('needs one kind per position in a tractor', () => {
    const t = ctx(7, 'S');
    expect(containsOwed(c('7H 7H 7D 7D'), owed([T22], []), t)).toBe(false);
    expect(containsOwed(c('7H 7D AS AS'), owed([T22], []), t)).toBe(false);
    expect(containsOwed(c('AS AS 7D 7D'), owed([T22], []), t)).toBe(true);
    expect(containsOwed(c('7H 7H 7D 7D'), owed([], [2, 2]), t)).toBe(true);
  });
  it('does not join tractors across groups', () => {
    // KH and the off-suit level 7H are not neighbours: 7H is trump.
    expect(containsOwed(c('AH AH 7H 7H'), owed([T22], []), ctx(7, 'S'))).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// A literal reading of rules 9.4: every choice explored, nothing pruned or
// memoised. Only usable on small hands; the real module must agree with it.

function shapeKey(tractors: readonly Shape[], sets: readonly number[]): string {
  const ts = tractors.map((t) => [t.width, t.length]).sort((a, b) => b[0] * b[1] - a[0] * a[1] || b[0] - a[0]);
  return JSON.stringify([ts, [...sets].sort((a, b) => b - a)]);
}

function referenceOptions(units: readonly Unit[], inGroup: readonly CardId[], y: Ctx): string[] {
  const counts = new Map<Kind, number>();
  for (const id of inGroup) counts.set(kindOf(id), (counts.get(kindOf(id)) ?? 0) + 1);
  const kinds = [...counts.keys()];
  const forceable = (s: number, used: ReadonlySet<Kind>) => kinds.filter((k) => !used.has(k) && counts.get(k) === s);
  const outcomes: { tractors: Shape[]; sets: number[] }[] = [];

  const go = (ui: number, used: ReadonlySet<Kind>, tractors: Shape[], sets: number[]): void => {
    if (ui === units.length) {
      outcomes.push({ tractors, sets });
      return;
    }
    const { width: n, length: len } = units[ui];
    const step3 = (u: ReadonlySet<Kind>, owedCards: number, tr: Shape[], st: number[]): void => {
      for (let s = Math.min(n - 1, owedCards); s >= 2; s--) {
        const f = forceable(s, u);
        if (f.length > 0) {
          for (const k of f) step3(new Set([...u, k]), owedCards - s, tr, [...st, s]);
          return;
        }
      }
      go(ui + 1, u, [...tractors, ...tr], [...sets, ...st]);
    };
    const step2 = (u: ReadonlySet<Kind>, owedSets: number, tr: Shape[], st: number[]): void => {
      if (n >= 2 && owedSets > 0) {
        const f = forceable(n, u);
        if (f.length > 0) {
          for (const k of f) step2(new Set([...u, k]), owedSets - 1, tr, [...st, n]);
          return;
        }
      }
      step3(u, owedSets * n, tr, st);
    };
    const step1 = (u: ReadonlySet<Kind>, owedSets: number, tr: Shape[]): void => {
      if (n >= 2 && owedSets >= 2) {
        const f = forceable(n, u);
        const chains: Kind[][] = [];
        const extend = (chain: Kind[]): void => {
          const low = positionOf(chain[chain.length - 1], y);
          for (const k of f) {
            if (positionOf(k, y) === low - 1) {
              const longer = [...chain, k];
              chains.push(longer);
              extend(longer);
            }
          }
        };
        for (const k of f) extend([k]);
        if (chains.length > 0) {
          const len2 = Math.min(Math.max(...chains.map((ch) => ch.length)), owedSets);
          for (const ch of chains.filter((h) => h.length === len2)) {
            step1(new Set([...u, ...ch]), owedSets - len2, [...tr, { width: n, length: len2 }]);
          }
          return;
        }
      }
      step2(u, owedSets, tr, []);
    };
    step1(used, len, []);
  };
  go(0, new Set(), [], []);

  const score = (o: { tractors: Shape[]; sets: number[] }) => [
    o.tractors.reduce((s, t) => s + unitSize(t), 0),
    o.sets.reduce((s, w) => s + w, 0),
  ];
  let best = [-1, -1];
  for (const o of outcomes) {
    const [t, s] = score(o);
    if (t > best[0] || (t === best[0] && s > best[1])) best = [t, s];
  }
  const keys = new Set<string>();
  for (const o of outcomes) {
    const [t, s] = score(o);
    if (t === best[0] && s === best[1]) keys.add(shapeKey(o.tractors, o.sets));
  }
  return [...keys].sort();
}

// A brute-force check that a play contains the owed units (no symmetry breaking, no memo).
function referenceContains(play: readonly CardId[], owed: Owed, y: Ctx): boolean {
  const counts = new Map<Kind, number>();
  for (const id of play) counts.set(kindOf(id), (counts.get(kindOf(id)) ?? 0) + 1);
  const reqs: Shape[] = [...owed.tractors, ...owed.sets.map((w) => ({ width: w, length: 1 }))];
  const go = (r: number): boolean => {
    if (r === reqs.length) return true;
    const { width: w, length: len } = reqs[r];
    const chains: Kind[][] = [];
    const extend = (chain: Kind[]): void => {
      if (chain.length === len) {
        chains.push(chain);
        return;
      }
      const last = chain[chain.length - 1];
      for (const [k, n] of counts) {
        if (n >= w && groupOf(k, y) === groupOf(last, y) && positionOf(k, y) === positionOf(last, y) - 1) extend([...chain, k]);
      }
    };
    for (const [k, n] of counts) if (n >= w) extend([k]);
    for (const chain of chains) {
      for (const k of chain) counts.set(k, counts.get(k)! - w);
      const found = go(r + 1);
      for (const k of chain) counts.set(k, counts.get(k)! + w);
      if (found) return true;
    }
    return false;
  };
  return go(0);
}

// Kinds of a group, lowest position first.
function kindsOfGroup(group: Group, y: Ctx): Kind[] {
  const kinds: Kind[] = [];
  for (let k = 0; k < 54; k++) if (groupOf(k, y) === group) kinds.push(k);
  return kinds.sort((a, b) => positionOf(a, y) - positionOf(b, y) || a - b);
}

// A random holding in one group: a stretch of neighbouring kinds, each held 0..decks times.
function randomHolding(group: Group, y: Ctx, decks: number, stretch: number, rng: () => number): CardId[] {
  const kinds = kindsOfGroup(group, y);
  const start = Math.floor(rng() * Math.max(1, kinds.length - stretch + 1));
  const ids: CardId[] = [];
  for (const k of kinds.slice(start, start + stretch)) {
    const n = Math.floor(rng() * (decks + 1));
    for (let d = 0; d < n; d++) ids.push(cardId(k, d));
  }
  return ids;
}

const SETUPS: readonly { y: Ctx; group: Group }[] = [
  { y: ctx(2, 'S'), group: 'H' },
  { y: ctx(9, 'D'), group: 'C' },
  { y: ctx(7, 'S'), group: 'T' },
  { y: ctx(14, 'H'), group: 'T' },
  { y: ctx(5, 'NT'), group: 'T' },
];

describe('agrees with a literal reading of the rules', () => {
  it('owes exactly what an unpruned search finds, on random throws and hands', () => {
    const rng = seeded(2026);
    let checked = 0;
    let multiUnit = 0;
    for (let i = 0; checked < 600 && i < 20000; i++) {
      const { y, group } = SETUPS[i % SETUPS.length];
      const decks = 2 + Math.floor(rng() * 4);
      const ledCards = randomHolding(group, y, decks, 2 + Math.floor(rng() * 5), rng);
      if (ledCards.length < 2 || ledCards.length > 10) continue;
      const units = canonicalSplit(ledCards, y);
      const count = ledCards.length;
      const hand = randomHolding(group, y, decks, 3 + Math.floor(rng() * 6), rng);
      if (hand.length <= count || hand.length > 16) continue;
      const req = followRequirement(units, hand, y);
      expect(req.playAll).toBe(false);
      const got = req.options.map((o) => shapeKey(o.tractors, o.sets)).sort();
      expect(got).toEqual(referenceOptions(units, hand, y));
      expect(new Set(got).size).toBe(got.length);
      for (const o of req.options) {
        const size = o.tractors.reduce((s, t) => s + unitSize(t), 0) + o.sets.reduce((s, w) => s + w, 0);
        expect(o.example).toHaveLength(size);
        expect(new Set(o.example).size).toBe(o.example.length);
        for (const id of o.example) expect(hand).toContain(id);
        expect(containsOwed(o.example, o, y)).toBe(true);
        expect(o.sets.every((w) => w >= 2)).toBe(true);
      }
      checked++;
      if (units.length > 1) multiUnit++;
    }
    expect(checked).toBe(600);
    expect(multiUnit).toBeGreaterThan(150);
  }, 20000);

  it('owes exactly what an unpruned search finds, on led tractors and wide sets', () => {
    const rng = seeded(31337);
    const SIZES = [0, 1, 2, 2, 2, 3, 3, 4];
    let checked = 0;
    let withTractors = 0;
    for (let i = 0; checked < 500 && i < 100000; i++) {
      const { y, group } = SETUPS[i % SETUPS.length];
      const kinds = kindsOfGroup(group, y);
      const units: Unit[] = [];
      const wanted = 2 + Math.floor(rng() * 2);
      for (let j = 0; j < wanted; j++) {
        const width = 2 + Math.floor(rng() * 3);
        const length = 1 + Math.floor(rng() * 3);
        const start = Math.floor(rng() * kinds.length);
        const cards = kinds.slice(start, start + length).flatMap((k) => Array.from({ length: width }, (_, d) => cardId(k, d)));
        const u = asSingleUnit(cards, y);
        if (u && u.length === length) units.push(u);
      }
      if (units.length < 2) continue;
      units.sort(compareUnits);
      const count = units.reduce((s, u) => s + unitSize(u), 0);
      if (count > 14) continue;
      const start = Math.floor(rng() * Math.max(1, kinds.length - 8));
      const hand: CardId[] = [];
      for (const k of kinds.slice(start, start + 8)) {
        const n = SIZES[Math.floor(rng() * SIZES.length)];
        for (let d = 0; d < n; d++) hand.push(cardId(k, d));
      }
      if (hand.length <= count || hand.length > 18) continue;
      const req = followRequirement(units, hand, y);
      expect(req.options.map((o) => shapeKey(o.tractors, o.sets)).sort()).toEqual(referenceOptions(units, hand, y));
      for (const o of req.options) {
        for (const id of o.example) expect(hand).toContain(id);
        expect(containsOwed(o.example, o, y)).toBe(true);
      }
      checked++;
      if (req.options.some((o) => o.tractors.length > 0)) withTractors++;
    }
    expect(checked).toBe(500);
    expect(withTractors).toBeGreaterThan(100);
  }, 30000);

  it('finds owed units in a play exactly when a brute-force search does', () => {
    const rng = seeded(99);
    let agreed = 0;
    let legal = 0;
    for (let i = 0; agreed < 1500 && i < 50000; i++) {
      const { y, group } = SETUPS[i % SETUPS.length];
      const decks = 2 + Math.floor(rng() * 3);
      const ledCards = randomHolding(group, y, decks, 2 + Math.floor(rng() * 4), rng);
      if (ledCards.length < 2 || ledCards.length > 8) continue;
      const units = canonicalSplit(ledCards, y);
      const hand = randomHolding(group, y, decks, 3 + Math.floor(rng() * 5), rng);
      if (hand.length <= ledCards.length || hand.length > 14) continue;
      const req = followRequirement(units, hand, y);
      const play = shuffle(hand, rng).slice(0, ledCards.length);
      for (const o of req.options) expect(containsOwed(play, o, y)).toBe(referenceContains(play, o, y));
      const expected = req.options.some((o) => referenceContains(play, o, y));
      expect(checkFollow(units, hand, play, y)).toEqual(expected ? { ok: true } : { ok: false, error: 'owes-structure' });
      if (expected) legal++;
      agreed++;
    }
    expect(agreed).toBe(1500);
    expect(legal).toBeGreaterThan(100);
    expect(legal).toBeLessThan(1400);
  }, 20000);
});

describe('speed on the largest hands', () => {
  it('handles random 33-card hands at 5 and 8 decks against large throws', () => {
    const rng = seeded(4242);
    const y = ctx(7, 'S');
    let worst = 0;
    const t0 = performance.now();
    for (let i = 0; i < 300; i++) {
      const decks = i % 2 === 0 ? 8 : 5;
      const group: Group = i % 3 === 0 ? 'H' : 'T';
      const pool = shuffle(buildDeck(decks), rng);
      const inGroup = pool.filter((id) => groupOf(kindOf(id), y) === group);
      const others = pool.filter((id) => groupOf(kindOf(id), y) !== group);
      const ledCards = inGroup.slice(0, 6 + Math.floor(rng() * 12));
      const units = canonicalSplit(ledCards, y);
      const hand = [...inGroup.slice(ledCards.length, ledCards.length + 33 - 3), ...others.slice(0, 3)];
      const t1 = performance.now();
      const play = someLegalFollow(units, hand, y);
      worst = Math.max(worst, performance.now() - t1);
      expect(play).toHaveLength(ledCards.length);
      expect(checkFollow(units, hand, play, y)).toEqual({ ok: true });
    }
    expect(worst).toBeLessThan(100);
    expect(performance.now() - t0).toBeLessThan(4000);
  }, 10000);

  it('stays fast where the choices multiply', () => {
    const t = ctx(7, 'S');
    // Every trump position held as exactly a pair (16 pairs) and a small joker: 33 cards.
    const pairs = c('2S 2S 3S 3S 4S 4S 5S 5S 6S 6S 8S 8S 9S 9S 10S 10S JS JS QS QS KS KS AS AS 7H 7H 7C 7C 7D 7D 7S 7S SJ');
    const tractors = [unit('AS AS KS KS', t), unit('QS QS JS JS', t), unit('10S 10S 9S 9S', t)];
    // A led four-card tractor owes four pairs by step 3; which four decides the later pair tractors.
    const quad = [unit('BJ BJ BJ BJ SJ SJ SJ SJ', t), ...tractors];
    // An eight-wide tractor owes eight pairs by step 3.
    const eight = [unit('BJ BJ BJ BJ BJ BJ BJ BJ SJ SJ SJ SJ SJ SJ SJ SJ', t), tractors[0], tractors[1]];
    // Every plain-suit position held three times, against triple tractors.
    const triples = c('3H 3H 3H 4H 4H 4H 5H 5H 5H 6H 6H 6H 8H 8H 8H 9H 9H 9H 10H 10H 10H JH JH JH QH QH QH KH KH KH AH AH AH');
    const tripleLead = [
      unit('AH AH AH KH KH KH QH QH QH', t),
      unit('JH JH JH 10H 10H 10H', t),
      unit('9H 9H 9H 8H 8H 8H', t),
      unit('6H 6H 6H', t),
    ];
    const cases: [Unit[], CardId[], string][] = [
      [quad, pairs, JSON.stringify([[[2, 2], [2, 2], [2, 2]], [2, 2, 2, 2]])],
      [eight, pairs, JSON.stringify([[[2, 2], [2, 2]], [2, 2, 2, 2, 2, 2, 2, 2]])],
      [tripleLead, triples, JSON.stringify([[[3, 3], [3, 2], [3, 2]], [3]])],
    ];
    for (const [l, hand, expected] of cases) {
      const t0 = performance.now();
      const req = followRequirement(l, hand, t);
      const elapsed = performance.now() - t0;
      expect(req.options.map((o) => shapeKey(o.tractors, o.sets))).toEqual([expected]);
      expect(checkFollow(l, hand, someLegalFollow(l, hand, t), t)).toEqual({ ok: true });
      expect(elapsed).toBeLessThan(500);
    }
  });

  it('keeps the inGroup cards in hand order', () => {
    const hand = c('9H 3D KH 2H 5H');
    expect(followRequirement(lead('AH AH'), hand, x).inGroup).toEqual(cardsInGroup(hand, 'H', x));
  });
});

describe('review probes', () => {
  it('a protected triple between two forceable pairs does not make an owed tractor', () => {
    // Led a pair tractor. 3 3 and 5 5 are forceable, 4 4 4 is protected, so no run of forceable pairs: two pairs are owed.
    const l = lead('AH AH KH KH');
    const hand = '3H 3H 4H 4H 4H 5H 5H 9H';
    expect(owedShapes(l, hand)).toEqual([[[], [2, 2]]]);
    expect(ok(l, hand, '3H 3H 5H 5H')).toEqual({ ok: true });
    expect(ok(l, hand, '3H 3H 4H 4H')).toEqual({ ok: true });
    expect(ok(l, hand, '4H 4H 4H 5H')).toEqual({ ok: false, error: 'owes-structure' });
    expect(ok(l, hand, '3H 3H 9H 4H')).toEqual({ ok: false, error: 'owes-structure' });
  });

  it('positions do not wrap from A back to the lowest rank (levels 2 and A)', () => {
    expect(owedShapes(lead('QH QH JH JH'), 'AH AH 3H 3H 5H 8D')).toEqual([[[], [2, 2]]]);
    expect(ok(lead('QH QH JH JH'), 'AH AH 3H 3H 5H 8D', 'AH AH 3H 3H')).toEqual({ ok: true });
    expect(ok(lead('QH QH JH JH'), 'AH AH 3H 3H 5H 8D', 'AH AH 3H 5H')).toEqual({ ok: false, error: 'owes-structure' });
    const a = ctx(14, 'S'); // hearts plain, 2..K
    expect(owedShapes([unit('QH QH JH JH', a)], 'KH KH 2H 2H 5H', a)).toEqual([[[], [2, 2]]]);
  });

  it('level A, trump hearts: the trump king and an off-suit ace are neighbours', () => {
    const t = ctx(14, 'H');
    const l = [unit('QH QH JH JH', t)];
    expect(owedShapes(l, 'KH KH AS AS 3H 4D', t)).toEqual([[[T22], []]]);
    expect(checkFollow(l, c('KH KH AS AS 3H 4D'), c('KH KH AS AS'), t)).toEqual({ ok: true });
    expect(checkFollow(l, c('KH KH AS AS 3H 4D'), c('KH KH AS 3H'), t)).toEqual({ ok: false, error: 'owes-structure' });
    // Two off-suit aces share a position; the ace of trump sits just above them.
    const hand = 'AS AS AC AC AH AH 3H';
    expect(owedShapes(l, hand, t)).toEqual([[[T22], []]]);
    expect(checkFollow(l, c(hand), c('AS AS AC AC'), t)).toEqual({ ok: false, error: 'owes-structure' });
    expect(checkFollow(l, c(hand), c('AC AC AH AH'), t)).toEqual({ ok: true });
    expect(checkFollow(l, c(hand), c('AS AS AH AH'), t)).toEqual({ ok: true });
  });

  it('level 2, no-trump: level pairs of two suits are not a tractor, but either one with the small jokers is', () => {
    const nt = ctx(2, 'NT');
    const l = [unit('SJ SJ BJ BJ', nt)];
    const hand = '2S 2S 2H 2H SJ SJ 3C';
    expect(owedShapes(l, hand, nt)).toEqual([[[T22], []]]);
    expect(checkFollow(l, c(hand), c('2S 2S 2H 2H'), nt)).toEqual({ ok: false, error: 'owes-structure' });
    expect(checkFollow(l, c(hand), c('2H 2H SJ SJ'), nt)).toEqual({ ok: true });
    expect(checkFollow(l, c(hand), c('2S 2S SJ SJ'), nt)).toEqual({ ok: true });
  });

  it('three decks: a led three-triple tractor owes a two-triple tractor and then a triple', () => {
    const l = [unit('AH AH AH KH KH KH QH QH QH', x)];
    const hand = '3H 3H 3H 4H 4H 4H 8H 8H 8H 9H 9H 9H JH';
    expect(owedShapes(l, hand)).toEqual([[[{ width: 3, length: 2 }], [3]]]);
    expect(ok(l, hand, '3H 3H 3H 4H 4H 4H 8H 8H 8H')).toEqual({ ok: true });
    expect(ok(l, hand, '3H 3H 3H 8H 8H 8H 9H 9H 9H')).toEqual({ ok: true });
    expect(ok(l, hand, '3H 3H 3H 8H 8H 8H 4H 4H JH')).toEqual({ ok: false, error: 'owes-structure' });
  });

  it('four decks: a led quad owes an exact quad, and a quad tractor owes a quad tractor', () => {
    const quad = lead('AH AH AH AH');
    expect(owedShapes(quad, '5H 5H 5H 5H 6H 6H 6H 9H')).toEqual([[[], [4]]]);
    expect(ok(quad, '5H 5H 5H 5H 6H 6H 6H 9H', '5H 5H 5H 5H')).toEqual({ ok: true });
    expect(ok(quad, '5H 5H 5H 5H 6H 6H 6H 9H', '6H 6H 6H 9H')).toEqual({ ok: false, error: 'owes-structure' });
    const quadTractor = [unit('AH AH AH AH KH KH KH KH', x)];
    const hand = '5H 5H 5H 5H 6H 6H 6H 6H 9H';
    expect(owedShapes(quadTractor, hand)).toEqual([[[{ width: 4, length: 2 }], []]]);
    expect(ok(quadTractor, hand, '5H 5H 5H 5H 6H 6H 6H 6H')).toEqual({ ok: true });
    expect(ok(quadTractor, hand, '5H 5H 5H 5H 6H 6H 6H 9H')).toEqual({ ok: false, error: 'owes-structure' });
  });

  it('a throw of a triple and a pair: the second triple is protected against the pair', () => {
    const l = split('AH AH AH QH QH', x);
    expect(l.map((u) => [u.width, u.length])).toEqual([[3, 1], [2, 1]]);
    const hand = '9H 9H 9H 8H 8H 8H 3H';
    expect(owedShapes(l, hand)).toEqual([[[], [3]]]);
    expect(ok(l, hand, '9H 9H 9H 8H 8H')).toEqual({ ok: true });
    expect(ok(l, hand, '8H 8H 8H 3H 9H')).toEqual({ ok: true });
    expect(ok(l, hand, '9H 9H 8H 8H 3H')).toEqual({ ok: false, error: 'owes-structure' });
  });

  it('a throw of two pairs owes two forceable pairs, one per led pair', () => {
    const l = split('AH AH QH QH', x);
    expect(l).toHaveLength(2);
    expect(owedShapes(l, '9H 9H 5H 5H 3H 4H')).toEqual([[[], [2, 2]]]);
    expect(ok(l, '9H 9H 5H 5H 3H 4H', '9H 9H 5H 5H')).toEqual({ ok: true });
    expect(ok(l, '9H 9H 5H 5H 3H 4H', '9H 9H 3H 4H')).toEqual({ ok: false, error: 'owes-structure' });
    // One forceable pair and a protected triple: only one pair is owed.
    expect(owedShapes(l, '9H 9H 6H 6H 6H 3H 4H JH')).toEqual([[[], [2]]]);
    expect(ok(l, '9H 9H 6H 6H 6H 3H 4H JH', '6H 6H 3H 4H')).toEqual({ ok: true });
    expect(ok(l, '9H 9H 6H 6H 6H 3H 4H JH', '9H 6H 3H 4H')).toEqual({ ok: false, error: 'owes-structure' });
  });

  it('a throw of a pair and a single owes only the pair', () => {
    const l = split('AH AH KH', x);
    expect(l.map((u) => [u.width, u.length])).toEqual([[2, 1], [1, 1]]);
    expect(owedShapes(l, '5H 5H 5H 9H 9H 3H')).toEqual([[[], [2]]]);
    expect(ok(l, '5H 5H 5H 9H 9H 3H', '9H 9H 3H')).toEqual({ ok: true });
    expect(ok(l, '5H 5H 5H 9H 9H 3H', '5H 5H 3H')).toEqual({ ok: true });
    expect(ok(l, '5H 5H 5H 9H 9H 3H', '9H 5H 3H')).toEqual({ ok: false, error: 'owes-structure' });
  });

  it('works out a wider led unit before an equal-sized tractor (largest first)', () => {
    // The quad comes first (same card count, wider). It takes two of the three pairs, so no tractor is left for QQJJ.
    const l = split('AH AH AH AH QH QH JH JH', x);
    expect(l.map((u) => [u.width, u.length])).toEqual([[4, 1], [2, 2]]);
    const hand = '3H 3H 4H 4H 5H 5H 9H 8H 6H';
    expect(owedShapes(l, hand)).toEqual([[[], [2, 2, 2]]]);
    expect(ok(l, hand, '3H 3H 5H 5H 4H 4H 9H 8H')).toEqual({ ok: true });
    expect(ok(l, hand, '3H 3H 4H 4H 5H 9H 8H 6H')).toEqual({ ok: false, error: 'owes-structure' });
  });

  it('off-suit level pairs: a led level pair owes a pair, and two suits are not a pair', () => {
    const t = ctx(7, 'S');
    const l = [unit('7H 7H', t)];
    expect(owedShapes(l, '7D 7D 7C 7C 3S', t)).toEqual([[[], [2]]]);
    expect(checkFollow(l, c('7D 7D 7C 7C 3S'), c('7D 7C'), t)).toEqual({ ok: false, error: 'owes-structure' });
    expect(checkFollow(l, c('7D 7D 7C 7C 3S'), c('7C 7C'), t)).toEqual({ ok: true });
    // A led single level card: another suit's level card follows it; a plain card does not.
    expect(checkFollow([unit('7H', t)], c('7D 3S 4H'), c('4H'), t)).toEqual({ ok: false, error: 'must-follow' });
    expect(checkFollow([unit('7H', t)], c('7D 3S 4H'), c('7D'), t)).toEqual({ ok: true });
  });

  it('a level card of the led plain suit does not count as that suit', () => {
    const t = ctx(7, 'S');
    expect(checkFollow([unit('AH AH', t)], c('7H 7H KH 3D'), c('KH 7H'), t)).toEqual({ ok: true });
    expect(checkFollow([unit('AH AH', t)], c('7H 7H KH 3D'), c('7H 7H'), t)).toEqual({ ok: false, error: 'must-play-all' });
  });

  it('no-trump throw: the owed tractor may run through the shared level position', () => {
    const nt = ctx(5, 'NT');
    const l = split('SJ SJ BJ BJ 5H', nt);
    expect(l.map((u) => [u.width, u.length])).toEqual([[2, 2], [1, 1]]);
    const hand = '5S 5S 5C 5C SJ SJ BJ BJ';
    expect(owedShapes(l, hand, nt)).toEqual([[[T22], []]]);
    expect(checkFollow(l, c(hand), c('5S 5S 5C 5C SJ'), nt)).toEqual({ ok: false, error: 'owes-structure' });
    expect(checkFollow(l, c(hand), c('5S 5S SJ SJ 5C'), nt)).toEqual({ ok: true });
    expect(checkFollow(l, c(hand), c('SJ SJ BJ BJ 5S'), nt)).toEqual({ ok: true });
  });

  it('containsOwed finds two tractors that share the off-suit level position', () => {
    const t = ctx(7, 'S');
    const owed = (tractors: Shape[], sets: number[]): Owed => ({ tractors, sets, example: [] });
    const play = c('AS AS 7H 7H 7D 7D 7S 7S');
    expect(containsOwed(play, owed([T22, T22], []), t)).toBe(true);
    expect(containsOwed(play, owed([{ width: 2, length: 3 }], [2]), t)).toBe(true);
    expect(containsOwed(play, owed([{ width: 2, length: 4 }], []), t)).toBe(false);
  });

  it('checks in the planned order: count, then cards in hand, then play-all', () => {
    expect(ok(lead('AH AH'), 'KH 3D 4D', 'KH 9C 3D')).toEqual({ ok: false, error: 'wrong-count' });
    expect(ok(lead('AH AH'), 'KH 3D 4D', 'KH 9C')).toEqual({ ok: false, error: 'not-in-hand' });
    expect(ok(lead('AH AH'), 'KH 3D 4D', '9C 3D')).toEqual({ ok: false, error: 'not-in-hand' });
  });

  it('does not change its inputs, and its result is plain JSON', () => {
    const l = split('AH AH KH KH 9H 9H 8H 8H', x);
    const hand = Object.freeze(c('3H 3H 4H 4H 5H 5H 6H 6H QH QH 2C 3D'));
    const before = JSON.stringify([l, hand]);
    Object.freeze(l);
    const req = followRequirement(l, hand, x);
    const play = someLegalFollow(l, hand, x);
    expect(checkFollow(l, hand, play, x)).toEqual({ ok: true });
    expect(containsOwed(Object.freeze(play.slice()), req.options[0], x)).toBe(true);
    expect(JSON.stringify([l, hand])).toBe(before);
    expect(JSON.parse(JSON.stringify(req))).toEqual(req);
  });
});
