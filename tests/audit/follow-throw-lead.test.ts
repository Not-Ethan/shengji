// Rules audit probes: docs/rules.md sections 9.3 and 9.4 when the lead is a
// standing throw (several units), and the part of 9.5 that says what shape a
// trumping play must have against a throw. Every lead below comes from
// resolveLead (the function round.play uses), given the followers' hands, so
// each throw really stands against the hands it is followed with. Follows go
// through checkFollow / followRequirement, winners through trickWinner, and a
// few whole tricks through the round state machine (round.play).

import { describe, expect, it } from 'vitest';
import {
  allowedDecks, buildDeck, bury, call, canonicalSplit, cardsInGroup, checkFollow, closeDeclarations, followRequirement, formatCards,
  bestMatch, declare, groupOf, kindOf, pass, play, positionOf, resolveLead, shuffle, someLegalFollow, startRound, tableMath, trickWinner,
} from '../../src/engine/index';
import type { CardId, Ctx, Group, RoundState, Step, Suit, Unit } from '../../src/engine/index';
import { c, ctx, dealAll, k } from '../helpers';

// ---------------------------------------------------------------------------
// Contexts

const X2S = ctx(2, 'S'); // plain H: 3->0 ... A->11. trump: 3S..AS 0..11, 2H=2C=2D 12, 2S 13, SJ 14, BJ 15
const X7S = ctx(7, 'S'); // plain H: 2->0 ... 6->4, 8->5 ... A->11. trump: 7H=7C=7D 12, 7S 13, SJ 14, BJ 15
const X9S = ctx(9, 'S'); // plain H: 8->6, 10->7 (neighbours)
const XAH = ctx(14, 'H'); // plain S: 2->0 ... K->11. trump: AS=AC=AD 12, AH 13
const NT2 = ctx(2, 'NT'); // trump: every 2 -> 0, SJ 1, BJ 2
const NT5 = ctx(5, 'NT');
const NT7 = ctx(7, 'NT');

const OK = { ok: true };
const ERR = (error: string) => ({ ok: false, error });

// The lead as round.play makes it: resolveLead against the other hands. The
// leader is seat 0; `others` are seats 1, 2, ... Throws that fail are refused
// here, so every probe's throw really stands against the hands given.
function leadOf(text: string, x: Ctx, ...others: string[]): Unit[] {
  const cards = c(text);
  const hands: CardId[][] = [cards, ...others.map((h) => c(h))];
  while (hands.length < 4) hands.push([]);
  const r = resolveLead(cards, 0, hands, x);
  if (!r.ok) throw new Error(`lead refused: ${r.error}`);
  if (r.failedThrow !== null) throw new Error(`throw failed: ${text}`);
  return r.units;
}

const shapes = (units: readonly Unit[]) => units.map((u) => [u.width, u.length]);
const owedOf = (l: readonly Unit[], hand: string, x: Ctx) =>
  followRequirement(l, c(hand), x).options.map((o) => ({ t: o.tractors.map((s) => [s.width, s.length]), s: o.sets }));
const fol = (l: readonly Unit[], hand: string, p: string, x: Ctx) => checkFollow(l, c(hand), c(p), x);
const win = (l: readonly Unit[], x: Ctx, ...plays: string[]) =>
  trickWinner(l, plays.map((p, seat) => ({ seat, cards: c(p) })), x);

// ---------------------------------------------------------------------------
// 9.3

describe('§9.3 following a throw: how many cards and from where', () => {
  it('§9.3 each follower plays exactly C cards, C being every card of the throw', () => {
    const hand = '9H 8H 7H 6H 5H 3D';
    const l = leadOf('AH AH KH QH', X2S, hand);
    expect(shapes(l)).toEqual([[2, 1], [1, 1], [1, 1]]);
    expect(followRequirement(l, c(hand), X2S)).toMatchObject({ group: 'H', count: 4, playAll: false });
    expect(fol(l, hand, '9H 8H 7H 6H', X2S)).toEqual(OK);
    expect(fol(l, hand, '9H 8H 7H', X2S)).toEqual(ERR('wrong-count'));
    expect(fol(l, hand, '9H 8H 7H 6H 5H', X2S)).toEqual(ERR('wrong-count'));
    expect(fol(l, hand, '', X2S)).toEqual(ERR('wrong-count'));
  });

  it('§9.3 with fewer than C cards of the group: all of them, then any other cards (trump included)', () => {
    const hand = '9H 8H 3S 4D 5C 2H'; // 2H is a level card: trump, not a heart
    const l = leadOf('AH AH KH QH', X2S, hand);
    expect(followRequirement(l, c(hand), X2S)).toMatchObject({ playAll: true, options: [] });
    expect(followRequirement(l, c(hand), X2S).inGroup).toEqual(c('9H 8H'));
    expect(fol(l, hand, '9H 8H 3S 2H', X2S)).toEqual(OK);
    expect(fol(l, hand, '9H 8H 4D 5C', X2S)).toEqual(OK);
    expect(fol(l, hand, '9H 3S 4D 5C', X2S)).toEqual(ERR('must-play-all'));
    expect(fol(l, hand, '8H 2H 3S 4D', X2S)).toEqual(ERR('must-play-all'));
  });

  it('§9.3 with exactly C cards of the group: all of them, whatever their shape', () => {
    const hand = '9H 8H 7H 6H 3S';
    const l = leadOf('AH AH KH KH QH', X2S, hand); // tractor and single, C = 5
    expect(shapes(l)).toEqual([[2, 2], [1, 1]]);
    expect(followRequirement(l, c(hand), X2S).playAll).toBe(true); // 4 hearts < 5: short, all of them
    const exact = '9H 8H 7H 6H 5H 3S';
    expect(followRequirement(l, c(exact), X2S)).toMatchObject({ playAll: true });
    expect(fol(l, exact, '9H 8H 7H 6H 5H', X2S)).toEqual(OK);
    expect(fol(l, exact, '9H 8H 7H 6H 3S', X2S)).toEqual(ERR('must-play-all'));
  });

  it('§9.3 a void follower may play any C cards, from several groups', () => {
    const hand = '3S 4S 5D 6C 2H';
    const l = leadOf('AH AH KH QH', X2S, hand);
    expect(fol(l, hand, '3S 4S 5D 6C', X2S)).toEqual(OK);
    expect(fol(l, hand, '2H 3S 4S 5D', X2S)).toEqual(OK);
    expect(fol(l, hand, '2H 3S 6C 5D', X2S)).toEqual(OK);
  });

  it('§9.3 with more than C cards of the group, all C cards must come from it', () => {
    const hand = '9H 8H 7H 6H 5H 3S';
    const l = leadOf('AH AH KH QH', X2S, hand);
    expect(fol(l, hand, '9H 8H 7H 3S', X2S)).toEqual(ERR('must-follow'));
    expect(fol(l, hand, '9H 8H 7H 5H', X2S)).toEqual(OK);
  });

  it('§9.3 (7.1) a level card of the led suit does not count as that suit against a throw', () => {
    const hand = '7H 7H 9H 3D 4C';
    const l = leadOf('AH AH KH', X7S, hand);
    expect(followRequirement(l, c(hand), X7S).inGroup).toEqual(c('9H'));
    expect(fol(l, hand, '9H 7H 7H', X7S)).toEqual(OK);
    expect(fol(l, hand, '7H 7H 3D', X7S)).toEqual(ERR('must-play-all'));
  });

  it('§9.3 no-trump: a trump throw is followed with level cards of every suit and jokers', () => {
    const l = leadOf('BJ BJ SJ', NT5, '5S 5C SJ 3H 4H 6D');
    expect(shapes(l)).toEqual([[2, 1], [1, 1]]);
    expect(followRequirement(l, c('5S 5C SJ 3H 4H 6D'), NT5)).toMatchObject({ group: 'T', playAll: true });
    expect(fol(l, '5S 5C SJ 3H 4H 6D', '5S 5C SJ', NT5)).toEqual(OK);
    expect(fol(l, '5S 5C SJ 3H 4H 6D', '5S SJ 3H', NT5)).toEqual(ERR('must-play-all'));
    // Four trump cards: more than C, and the pair 5S 5S is owed against the led pair.
    const more = '5S 5S 5C SJ 3H';
    expect(owedOf(l, more, NT5)).toEqual([{ t: [], s: [2] }]);
    expect(fol(l, more, '5S 5S 5C', NT5)).toEqual(OK);
    expect(fol(l, more, '5S 5S SJ', NT5)).toEqual(OK);
    expect(fol(l, more, '5S 5C SJ', NT5)).toEqual(ERR('owes-structure'));
  });

  it('§9.3 short follower: the trump part of a forced make-up never wins the throw', () => {
    const hand = '9H 3S 3S 4S 4S 5D';
    const l = leadOf('AH AH KH KH QH', X2S, hand);
    expect(fol(l, hand, '9H 3S 3S 4S 4S', X2S)).toEqual(OK);
    expect(win(l, X2S, 'AH AH KH KH QH', '9H 3S 3S 4S 4S')).toBe(0);
  });
});

// ---------------------------------------------------------------------------
// 9.4

describe('§9.4 what a follower owes against a throw of mixed units', () => {
  it('§9.4 pair + single: a forceable pair is owed for the pair, and the single forces nothing more', () => {
    const hand = '9H 9H 8H 8H 3H';
    const l = leadOf('AH AH KH', X2S, hand);
    expect(owedOf(l, hand, X2S)).toEqual([{ t: [], s: [2] }]);
    expect(fol(l, hand, '9H 9H 8H', X2S)).toEqual(OK);
    expect(fol(l, hand, '8H 8H 9H', X2S)).toEqual(OK);
    expect(fol(l, hand, '9H 8H 3H', X2S)).toEqual(ERR('owes-structure'));
  });

  it('§9.4 pair + single, three decks: a triple is protected against the led pair', () => {
    const hand = '9H 9H 9H 5H 4H';
    const l = leadOf('AH AH KH', X2S, hand);
    expect(owedOf(l, hand, X2S)).toEqual([{ t: [], s: [] }]);
    expect(fol(l, hand, '5H 4H 9H', X2S)).toEqual(OK);
    expect(fol(l, hand, '9H 9H 9H', X2S)).toEqual(OK);
  });

  it('§9.4 a throw of singles owes nothing but cards of the suit', () => {
    const hand = '9H 9H 8H 8H 3H';
    const l = leadOf('AH KH', X2S, hand);
    expect(shapes(l)).toEqual([[1, 1], [1, 1]]);
    expect(owedOf(l, hand, X2S)).toEqual([{ t: [], s: [] }]);
    expect(fol(l, hand, '9H 8H', X2S)).toEqual(OK);
    expect(fol(l, hand, '3H 9H', X2S)).toEqual(OK);
  });

  it('§9.4 tractor + single: a forceable tractor is owed for the led tractor', () => {
    const hand = '3H 3H 4H 4H 9H 8H';
    const l = leadOf('AH AH KH KH QH', X2S, hand);
    expect(shapes(l)).toEqual([[2, 2], [1, 1]]);
    expect(owedOf(l, hand, X2S)).toEqual([{ t: [[2, 2]], s: [] }]);
    expect(fol(l, hand, '3H 3H 4H 4H 9H', X2S)).toEqual(OK);
    expect(fol(l, hand, '3H 3H 4H 9H 8H', X2S)).toEqual(ERR('owes-structure'));
  });

  it('§9.4 tractor + pair + single: the tractor first, then the pair', () => {
    const hand = '3H 3H 4H 4H 6H 6H 8H 7H';
    const l = leadOf('AH AH KH KH QH 9H 9H', X2S, hand);
    expect(shapes(l)).toEqual([[2, 2], [2, 1], [1, 1]]);
    expect(owedOf(l, hand, X2S)).toEqual([{ t: [[2, 2]], s: [2] }]);
    expect(fol(l, hand, '3H 3H 4H 4H 6H 6H 8H', X2S)).toEqual(OK);
    expect(fol(l, hand, '4H 4H 6H 6H 3H 3H 7H', X2S)).toEqual(OK);
    expect(fol(l, hand, '3H 3H 6H 6H 4H 8H 7H', X2S)).toEqual(ERR('owes-structure'));
    expect(fol(l, hand, '3H 3H 4H 4H 6H 8H 7H', X2S)).toEqual(ERR('owes-structure'));
  });

  it('§9.4 two pairs + single: one forceable pair per led pair, a held tractor serving as the two pairs', () => {
    const hand = '3H 3H 4H 4H 8H 7H';
    const l = leadOf('AH AH QH QH KH', X2S, hand);
    expect(shapes(l)).toEqual([[2, 1], [2, 1], [1, 1]]);
    expect(owedOf(l, hand, X2S)).toEqual([{ t: [], s: [2, 2] }]);
    expect(fol(l, hand, '3H 3H 4H 4H 8H', X2S)).toEqual(OK);
    expect(fol(l, hand, '3H 3H 4H 8H 7H', X2S)).toEqual(ERR('owes-structure'));
  });

  it('§9.4 three decks: a throw that stands in its canonical split (tractor + single) is followed as tractor + single, not as triple + pair', () => {
    const hand = '9H 9H 9H 8H 8H 3H 4H 5H';
    const l = leadOf('AH AH AH KH KH', X2S, hand);
    expect(shapes(l)).toEqual([[2, 2], [1, 1]]);
    expect(owedOf(l, hand, X2S)).toEqual([{ t: [], s: [2] }]); // the triple is protected against the led pairs
    expect(fol(l, hand, '8H 8H 3H 4H 5H', X2S)).toEqual(OK);
    expect(fol(l, hand, '9H 9H 9H 3H 4H', X2S)).toEqual(OK);
    expect(fol(l, hand, '9H 8H 3H 4H 5H', X2S)).toEqual(ERR('owes-structure'));
  });

  it('§9.4 (9.2) three decks: a throw that stands only as triple + pair is followed as triple + pair', () => {
    const follower = '9H 9H 9H 8H 8H 3H 4H 5H';
    // Seat 2 holds one ace: it beats the canonical split's single K, so the throw stands as KKK + QQ.
    const l = leadOf('KH KH KH QH QH', X2S, follower, 'AH 3D');
    expect(shapes(l)).toEqual([[3, 1], [2, 1]]);
    expect(owedOf(l, follower, X2S)).toEqual([{ t: [], s: [3, 2] }]);
    expect(fol(l, follower, '9H 9H 9H 8H 8H', X2S)).toEqual(OK);
    expect(fol(l, follower, '8H 8H 3H 4H 5H', X2S)).toEqual(ERR('owes-structure'));
    expect(fol(l, follower, '9H 9H 9H 3H 4H', X2S)).toEqual(ERR('owes-structure'));
  });

  it('§9.4 three decks: triple + pair + single owes a triple and a pair', () => {
    const hand = '8H 8H 8H 6H 6H 5H 4H';
    const l = leadOf('AH AH AH QH QH 9H', X2S, hand);
    expect(shapes(l)).toEqual([[3, 1], [2, 1], [1, 1]]);
    expect(owedOf(l, hand, X2S)).toEqual([{ t: [], s: [3, 2] }]);
    expect(fol(l, hand, '8H 8H 8H 6H 6H 4H', X2S)).toEqual(OK);
    expect(fol(l, hand, '8H 8H 8H 6H 5H 4H', X2S)).toEqual(ERR('owes-structure'));
    expect(fol(l, hand, '8H 8H 6H 6H 5H 4H', X2S)).toEqual(ERR('owes-structure'));
  });

  it('§9.4 three decks: two led triples each force a narrower pair when no triple is held', () => {
    const hand = '5H 5H 6H 6H 7H 7H 3H 4H 8H';
    const l = leadOf('AH AH AH 9H 9H 9H', X2S, hand);
    expect(shapes(l)).toEqual([[3, 1], [3, 1]]);
    expect(owedOf(l, hand, X2S)).toEqual([{ t: [], s: [2, 2] }]);
    expect(fol(l, hand, '5H 5H 6H 6H 7H 3H', X2S)).toEqual(OK);
    expect(fol(l, hand, '5H 5H 6H 3H 4H 8H', X2S)).toEqual(ERR('owes-structure'));
  });

  it('§9.4 three decks: forceable triples at neighbouring positions are owed as a triple tractor inside a throw', () => {
    const hand = '4H 4H 4H 5H 5H 5H 8H 8H 3H';
    const l = leadOf('AH AH AH KH KH KH 9H 9H', X2S, hand);
    expect(shapes(l)).toEqual([[3, 2], [2, 1]]);
    expect(owedOf(l, hand, X2S)).toEqual([{ t: [[3, 2]], s: [2] }]);
    expect(fol(l, hand, '4H 4H 4H 5H 5H 5H 8H 8H', X2S)).toEqual(OK);
    expect(fol(l, hand, '4H 4H 4H 5H 5H 8H 8H 3H', X2S)).toEqual(ERR('owes-structure'));
  });

  it('§9.4 three decks: a led pair tractor inside a throw never forces triples; a forceable pair is still owed', () => {
    const hand = '3H 3H 3H 4H 4H 4H 8H 8H 6H 5H 7H';
    const l = leadOf('AH AH KH KH QH', X2S, hand);
    expect(shapes(l)).toEqual([[2, 2], [1, 1]]);
    expect(owedOf(l, hand, X2S)).toEqual([{ t: [], s: [2] }]);
    expect(fol(l, hand, '8H 8H 6H 5H 7H', X2S)).toEqual(OK);
    expect(fol(l, hand, '3H 3H 6H 5H 7H', X2S)).toEqual(OK); // a protected pair, by choice
    expect(fol(l, hand, '3H 4H 6H 5H 7H', X2S)).toEqual(ERR('owes-structure'));
  });

  it('§9.4 four decks: quad + pair owes an exact quad and a pair; a triple is protected against the pair', () => {
    const hand = '5H 5H 5H 5H 6H 6H 6H 8H 8H 3H';
    const l = leadOf('AH AH AH AH 9H 9H', X2S, hand);
    expect(shapes(l)).toEqual([[4, 1], [2, 1]]);
    expect(owedOf(l, hand, X2S)).toEqual([{ t: [], s: [4, 2] }]);
    expect(fol(l, hand, '5H 5H 5H 5H 8H 8H', X2S)).toEqual(OK);
    expect(fol(l, hand, '5H 5H 5H 5H 6H 6H', X2S)).toEqual(OK);
    expect(fol(l, hand, '6H 6H 6H 8H 8H 3H', X2S)).toEqual(ERR('owes-structure'));
    expect(fol(l, hand, '5H 5H 5H 5H 6H 3H', X2S)).toEqual(ERR('owes-structure'));
  });

  it('§9.4 four decks: quad + pair with no quad: the quad takes the largest narrower set (a triple) first', () => {
    const hand = '6H 6H 6H 8H 8H 7H 7H 3H';
    const l = leadOf('AH AH AH AH 9H 9H', X2S, hand);
    expect(owedOf(l, hand, X2S)).toEqual([{ t: [], s: [3, 2] }]);
    expect(fol(l, hand, '6H 6H 6H 8H 8H 3H', X2S)).toEqual(OK);
    expect(fol(l, hand, '6H 6H 6H 7H 7H 8H', X2S)).toEqual(OK);
    expect(fol(l, hand, '8H 8H 7H 7H 6H 6H', X2S)).toEqual(ERR('owes-structure'));
  });

  it('§9.4 four decks: quad + pair with only pairs: the quad takes two pairs and the led pair a third', () => {
    const hand = '6H 6H 8H 8H 4H 4H 3H 5H';
    const l = leadOf('AH AH AH AH 9H 9H', X2S, hand);
    expect(owedOf(l, hand, X2S)).toEqual([{ t: [], s: [2, 2, 2] }]);
    expect(fol(l, hand, '6H 6H 8H 8H 4H 4H', X2S)).toEqual(OK);
    expect(fol(l, hand, '6H 6H 8H 8H 4H 3H', X2S)).toEqual(ERR('owes-structure'));
  });

  it('§9.4 four decks: quad + triple: step 3 takes the largest set that fits, so the quad takes the triple and the led triple only a pair', () => {
    // Taking 66 + 77 for the quad would leave 555 for the led triple and owe more set cards, but step 3
    // allows no such choice: a triple fits in the quad's four cards, so it is owed there.
    const hand = '5H 5H 5H 6H 6H 7H 7H 3H 4H 8H 9H';
    const l = leadOf('AH AH AH AH 10H 10H 10H', X2S, hand);
    expect(shapes(l)).toEqual([[4, 1], [3, 1]]);
    expect(owedOf(l, hand, X2S)).toEqual([{ t: [], s: [3, 2] }]);
    expect(fol(l, hand, '5H 5H 5H 6H 6H 3H 4H', X2S)).toEqual(OK);
    expect(fol(l, hand, '6H 6H 7H 7H 3H 4H 8H', X2S)).toEqual(ERR('owes-structure'));
    expect(fol(l, hand, '5H 5H 5H 3H 4H 8H 9H', X2S)).toEqual(ERR('owes-structure'));
  });

  it('§9.4 four decks: two led triples, four of a kind is protected and each triple forces a pair', () => {
    const hand = '5H 5H 5H 5H 6H 6H 7H 7H 3H';
    const l = leadOf('AH AH AH 10H 10H 10H', X2S, hand);
    expect(owedOf(l, hand, X2S)).toEqual([{ t: [], s: [2, 2] }]);
    expect(fol(l, hand, '6H 6H 7H 7H 3H 5H', X2S)).toEqual(OK);
    expect(fol(l, hand, '5H 5H 5H 5H 6H 6H', X2S)).toEqual(OK); // two pairs, one from the protected quad
    expect(fol(l, hand, '5H 5H 5H 6H 7H 3H', X2S)).toEqual(ERR('owes-structure'));
  });

  it('§9.4 four decks: triple + pair, four of a kind is protected against both led units', () => {
    const hand = '5H 5H 5H 5H 6H 6H 6H 7H 7H 3H';
    const l = leadOf('AH AH AH 9H 9H', X2S, hand);
    expect(owedOf(l, hand, X2S)).toEqual([{ t: [], s: [3, 2] }]);
    expect(fol(l, hand, '5H 5H 5H 7H 7H', X2S)).toEqual(OK);
    expect(fol(l, hand, '6H 6H 6H 5H 5H', X2S)).toEqual(OK);
    expect(fol(l, hand, '5H 5H 5H 5H 3H', X2S)).toEqual(ERR('owes-structure'));
    expect(fol(l, hand, '6H 6H 6H 3H 5H', X2S)).toEqual(ERR('owes-structure'));
  });

  it('§9.4 four decks: a protected quad breaks a run of forceable triples, so two triples (not a tractor) are owed', () => {
    const hand = '4H 4H 4H 5H 5H 5H 5H 6H 6H 6H 8H 8H 3H';
    const l = leadOf('AH AH AH KH KH KH 9H 9H', X2S, hand);
    expect(shapes(l)).toEqual([[3, 2], [2, 1]]);
    expect(owedOf(l, hand, X2S)).toEqual([{ t: [], s: [3, 3, 2] }]);
    expect(fol(l, hand, '4H 4H 4H 6H 6H 6H 8H 8H', X2S)).toEqual(OK);
    expect(fol(l, hand, '4H 4H 4H 5H 5H 5H 8H 8H', X2S)).toEqual(OK); // a triple from the protected quad
    expect(fol(l, hand, '4H 4H 4H 6H 6H 6H 5H 3H', X2S)).toEqual(ERR('owes-structure'));
  });

  it('§9.4 four decks: a led quad tractor with only triples and pairs owes narrower sets, never a triple tractor', () => {
    const hand = '5H 5H 5H 6H 6H 6H 9H 9H 3H';
    const l = leadOf('AH AH AH AH KH KH KH KH', X2S, hand);
    expect(shapes(l)).toEqual([[4, 2]]);
    expect(owedOf(l, hand, X2S)).toEqual([{ t: [], s: [3, 3, 2] }]);
    expect(fol(l, hand, '5H 5H 5H 6H 6H 6H 9H 9H', X2S)).toEqual(OK);
  });

  it('§9.4 level 9: the owed tractor in a throw skips the level rank (8 and 10 are neighbours)', () => {
    const hand = '8H 8H 10H 10H 4H 5H 9H 9H'; // 9H 9H are level cards: trump
    const l = leadOf('AH AH KH KH QH', X9S, hand);
    expect(followRequirement(l, c(hand), X9S).inGroup).toHaveLength(6);
    expect(owedOf(l, hand, X9S)).toEqual([{ t: [[2, 2]], s: [] }]);
    expect(fol(l, hand, '8H 8H 10H 10H 4H', X9S)).toEqual(OK);
    expect(fol(l, hand, '8H 8H 10H 4H 5H', X9S)).toEqual(ERR('owes-structure'));
    expect(fol(l, hand, '8H 8H 10H 10H 9H', X9S)).toEqual(ERR('must-follow'));
  });

  it('§9.4 level A: an owed tractor at the bottom of a plain suit (2 and 3); off-suit aces are trump', () => {
    const hand = '2S 2S 3S 3S 9S 8S AS AS';
    const l = leadOf('KS KS QS QS JS', XAH, hand);
    expect(shapes(l)).toEqual([[2, 2], [1, 1]]);
    expect(followRequirement(l, c(hand), XAH).inGroup).toHaveLength(6);
    expect(owedOf(l, hand, XAH)).toEqual([{ t: [[2, 2]], s: [] }]);
    expect(fol(l, hand, '2S 2S 3S 3S 9S', XAH)).toEqual(OK);
    expect(fol(l, hand, '2S 3S 3S 9S 8S', XAH)).toEqual(ERR('owes-structure'));
  });

  it('§9.4 level 2: a follower whose only extra card is a level 2 of the led suit holds exactly C and plays all', () => {
    const hand = '2H 2H 3H 3H 4H 4H 9H';
    const l = leadOf('AH AH KH KH QH', X2S, hand);
    expect(followRequirement(l, c(hand), X2S).playAll).toBe(true);
    expect(fol(l, hand, '3H 3H 4H 4H 9H', X2S)).toEqual(OK);
    expect(fol(l, hand, '2H 2H 3H 3H 4H', X2S)).toEqual(ERR('must-play-all'));
  });

  it('§9.4 level 7 trump throw (three decks): the owed tractor runs through the off-suit level position, one suit per position', () => {
    const hand = 'AS AS 7H 7H 7D 7D 7S 7S 3S';
    const l = leadOf('BJ BJ BJ SJ SJ', X7S, hand);
    expect(shapes(l)).toEqual([[2, 2], [1, 1]]);
    expect(owedOf(l, hand, X7S)).toEqual([{ t: [[2, 2]], s: [] }]);
    expect(fol(l, hand, 'AS AS 7H 7H 3S', X7S)).toEqual(OK);
    expect(fol(l, hand, '7D 7D 7S 7S 3S', X7S)).toEqual(OK);
    expect(fol(l, hand, 'AS AS 7S 7S 3S', X7S)).toEqual(ERR('owes-structure')); // 11 and 13 are not neighbours
    expect(fol(l, hand, '7H 7H 7D 7D 3S', X7S)).toEqual(ERR('owes-structure')); // one shared position
  });

  it('§9.4 level 7 trump throw (three decks): off-suit level pairs of different suits are separate owed pairs, never one', () => {
    const hand = 'AS AS 7H 7H 7D 7D 7C 7C KS KS 3S';
    const l = leadOf('BJ BJ BJ SJ SJ SJ 7S 7S', X7S, hand);
    expect(shapes(l)).toEqual([[3, 2], [2, 1]]);
    expect(owedOf(l, hand, X7S)).toEqual([{ t: [], s: [2, 2, 2, 2] }]);
    expect(fol(l, hand, 'AS AS 7H 7H 7D 7D 7C 7C', X7S)).toEqual(OK);
    expect(fol(l, hand, '7H 7D 7C AS AS KS KS 3S', X7S)).toEqual(ERR('owes-structure'));
  });

  it('§9.4 no-trump level 2 throw: level pairs of two suits share one position, so two pairs (not a tractor) are owed', () => {
    const hand = '2S 2S 2C 2C 2D 2H 3C';
    const l = leadOf('BJ BJ SJ SJ 2H', NT2, hand);
    expect(shapes(l)).toEqual([[2, 2], [1, 1]]);
    expect(followRequirement(l, c(hand), NT2).inGroup).toHaveLength(6);
    expect(owedOf(l, hand, NT2)).toEqual([{ t: [], s: [2, 2] }]);
    expect(fol(l, hand, '2S 2S 2C 2C 2H', NT2)).toEqual(OK);
    expect(fol(l, hand, '2S 2C 2D 2H 2S', NT2)).toEqual(ERR('owes-structure'));
  });

  it('§9.4 the choice rule through the skipped level rank: tractors taken so the second led tractor still gets one (level 7)', () => {
    // Pairs 4 5 6 8 are four neighbouring positions at level 7; Q is apart. Owing 4455 then 6688
    // makes two tractors; taking 5566 first would leave 44 and 88 as plain pairs.
    const hand = '4H 4H 5H 5H 6H 6H 8H 8H QH QH';
    const l = leadOf('AH AH KH KH 10H 10H 9H 9H', X7S, hand);
    expect(shapes(l)).toEqual([[2, 2], [2, 2]]);
    expect(owedOf(l, hand, X7S)).toEqual([{ t: [[2, 2], [2, 2]], s: [] }]);
    expect(fol(l, hand, '4H 4H 5H 5H 6H 6H 8H 8H', X7S)).toEqual(OK);
    expect(fol(l, hand, '5H 5H 6H 6H 4H 4H QH QH', X7S)).toEqual(ERR('owes-structure'));
  });

  it('§9.4 the choice rule with a run of four triples (three decks): 3344 and 5566 tractors of triples, not 4455', () => {
    const hand = '3H 3H 3H 4H 4H 4H 5H 5H 5H 6H 6H 6H 10H';
    const l = leadOf('AH AH AH KH KH KH 9H 9H 9H 8H 8H 8H', X2S, hand);
    expect(shapes(l)).toEqual([[3, 2], [3, 2]]);
    expect(owedOf(l, hand, X2S)).toEqual([{ t: [[3, 2], [3, 2]], s: [] }]);
    expect(fol(l, hand, '3H 3H 3H 4H 4H 4H 5H 5H 5H 6H 6H 6H', X2S)).toEqual(OK);
    expect(fol(l, hand, '3H 3H 3H 4H 4H 4H 5H 5H 5H 6H 6H 10H', X2S)).toEqual(ERR('owes-structure'));
  });

  it('§9.4 the rules example: led A A K K + 9 9 8 8 (it stands), holding 3 3 4 4 5 5 6 6 Q Q', () => {
    const hand = '3H 3H 4H 4H 5H 5H 6H 6H QH QH';
    const l = leadOf('AH AH KH KH 9H 9H 8H 8H', X2S, hand);
    expect(shapes(l)).toEqual([[2, 2], [2, 2]]);
    expect(owedOf(l, hand, X2S)).toEqual([{ t: [[2, 2], [2, 2]], s: [] }]);
    expect(fol(l, hand, '3H 3H 4H 4H 5H 5H 6H 6H', X2S)).toEqual(OK);
    expect(fol(l, hand, '4H 4H 5H 5H 3H 3H QH QH', X2S)).toEqual(ERR('owes-structure'));
  });

  it('§9.4 three decks: two led triples against a held triple tractor owe two triples, the tractor is not required', () => {
    const hand = '5H 5H 5H 6H 6H 6H 8H 8H 8H 3H';
    const l = leadOf('AH AH AH 10H 10H 10H', X2S, hand);
    expect(shapes(l)).toEqual([[3, 1], [3, 1]]);
    expect(owedOf(l, hand, X2S)).toEqual([{ t: [], s: [3, 3] }]);
    expect(fol(l, hand, '5H 5H 5H 8H 8H 8H', X2S)).toEqual(OK);
    expect(fol(l, hand, '5H 5H 5H 6H 6H 8H', X2S)).toEqual(ERR('owes-structure'));
  });

  it('§9.4 against a pair + pair throw, four of a kind is protected (it holds two pairs but each led unit has width 2)', () => {
    const hand = '5H 5H 5H 5H 9H 3H';
    const l = leadOf('AH AH QH QH', X2S, hand);
    expect(owedOf(l, hand, X2S)).toEqual([{ t: [], s: [] }]);
    expect(fol(l, hand, '9H 3H 5H 5H', X2S)).toEqual(OK);
  });

  it('§9.4 three decks: triple tractor + pair tractor + pair against six neighbouring pairs: three pairs, then a tractor, then a pair', () => {
    // A A K K Q Q would also be a six-card unit (2x3), but 3x2 is wider and comes first in the canonical split.
    const hand = '3H 3H 4H 4H 5H 5H 6H 6H 7H 7H 8H 8H JH';
    const l = leadOf('AH AH AH KH KH KH QH QH 10H 10H 9H 9H', X2S, hand);
    // Q (9), 10 (7), 9 (6): the Q pair is not next to the 10 pair (J between), so the split is AAAKKK, 10 10 9 9, Q Q.
    expect(shapes(l)).toEqual([[3, 2], [2, 2], [2, 1]]);
    // 3x2 first owes three pairs (step 3), chosen to leave a two-pair run; then 2x2 a tractor; then the pair the last pair.
    expect(owedOf(l, hand, X2S)).toEqual([{ t: [[2, 2]], s: [2, 2, 2, 2] }]);
  });
});

// ---------------------------------------------------------------------------
// 9.5: what shape a trumping play must have against a throw

describe('§9.5 trumping a throw: the trump play must match the throw\'s units', () => {
  it('§9.5 pair + single is trumped only by a trump pair and a trump single; the pair decides between trumpers', () => {
    const l = leadOf('AH AH KH', X2S);
    expect(win(l, X2S, 'AH AH KH', '3S 4S 5S')).toBe(0); // no pair: does not match
    expect(win(l, X2S, 'AH AH KH', '3S 4S 5S', '3S 3S 4S')).toBe(2);
    expect(win(l, X2S, 'AH AH KH', '3S 3S 4S', '5S 5S 6S')).toBe(2);
    expect(win(l, X2S, 'AH AH KH', '3S 3S BJ', '4S 4S 5S')).toBe(2); // the pair of 4s beats the pair of 3s; BJ is only the single
    expect(win(l, X2S, 'AH AH KH', '4S 4S 5S', '3S 3S BJ')).toBe(1);
  });

  it('§9.5 tractor + single: two trump pairs that are not neighbours do not match; level 9 makes 8 and 10 neighbours', () => {
    const l = leadOf('AH AH KH KH QH', X2S);
    expect(win(l, X2S, 'AH AH KH KH QH', '3S 3S 5S 5S 4S')).toBe(0);
    expect(win(l, X2S, 'AH AH KH KH QH', '3S 3S 5S 5S 4S', '6S 6S 7S 7S 8S')).toBe(2);
    expect(win(l, X2S, 'AH AH KH KH QH', '6S 6S 7S 7S 8S', '9S 9S 10S 10S 3S')).toBe(2);
    const l9 = leadOf('AH AH KH KH QH', X9S);
    expect(win(l9, X9S, 'AH AH KH KH QH', '8S 8S 10S 10S 3S')).toBe(1);
  });

  it('§9.5 three decks: a throw standing as triple + pair is trumped only by a trump triple and pair, not by the canonical shape', () => {
    // Seat 3 holds one ace (and so follows in hearts; it is left out of these partial tricks).
    const l = leadOf('KH KH KH QH QH', X2S, '', '', 'AH 3D');
    expect(shapes(l)).toEqual([[3, 1], [2, 1]]);
    expect(win(l, X2S, 'KH KH KH QH QH', '3S 3S 4S 4S 5S')).toBe(0);
    expect(win(l, X2S, 'KH KH KH QH QH', '3S 3S 4S 4S 5S', '6S 6S 6S 7S 7S')).toBe(2);
    // The triple decides: 6s beat 5s even though the 5s come with a pair of aces.
    expect(win(l, X2S, 'KH KH KH QH QH', '6S 6S 6S 7S 7S', '5S 5S 5S AS AS')).toBe(1);
    expect(win(l, X2S, 'KH KH KH QH QH', '5S 5S 5S AS AS', '6S 6S 6S 7S 7S')).toBe(2);
  });

  it('§9.5 three decks: tractor + single (AH AH AH KH KH) is matched by a triple and a pair only when they make a tractor', () => {
    const l = leadOf('AH AH AH KH KH', X2S);
    expect(shapes(l)).toEqual([[2, 2], [1, 1]]);
    expect(win(l, X2S, 'AH AH AH KH KH', '5S 5S 5S 3S 3S')).toBe(0); // 5 and 3 are not neighbours
    expect(win(l, X2S, 'AH AH AH KH KH', '5S 5S 5S 3S 3S', '7S 7S 7S 6S 6S')).toBe(2); // 7766 + 7
    expect(win(l, X2S, 'AH AH AH KH KH', '7S 7S 7S 6S 6S', '9S 9S 8S 8S 3S')).toBe(2);
  });

  it('§9.5 four decks: quad + pair is trumped only by a trump quad and pair; the quad decides', () => {
    const l = leadOf('AH AH AH AH 9H 9H', X2S);
    expect(shapes(l)).toEqual([[4, 1], [2, 1]]);
    expect(win(l, X2S, 'AH AH AH AH 9H 9H', '3S 3S 4S 4S 5S 5S', '6S 6S 6S 7S 7S 7S')).toBe(0);
    expect(win(l, X2S, 'AH AH AH AH 9H 9H', '3S 3S 4S 4S 5S 5S', '8S 8S 8S 8S 4S 4S')).toBe(2);
    expect(win(l, X2S, 'AH AH AH AH 9H 9H', '8S 8S 8S 8S 4S 4S', 'JS JS JS JS 2H 2H')).toBe(2);
    expect(win(l, X2S, 'AH AH AH AH 9H 9H', 'JS JS JS JS 3S 3S', '8S 8S 8S 8S BJ BJ')).toBe(1);
  });

  it('§9.5 four decks: tractor + pair is matched by four of a kind and a neighbour pair, read as tractor + pair', () => {
    const l = leadOf('AH AH KH KH 9H 9H', X2S);
    expect(shapes(l)).toEqual([[2, 2], [2, 1]]);
    expect(win(l, X2S, 'AH AH KH KH 9H 9H', '3S 3S 3S 3S 4S 4S')).toBe(1);
    expect(win(l, X2S, 'AH AH KH KH 9H 9H', '3S 3S 3S 3S 4S 4S', '5S 5S 6S 6S 8S 8S')).toBe(2);
    expect(win(l, X2S, 'AH AH KH KH 9H 9H', '5S 5S 6S 6S 8S 8S', '9S 9S 9S 9S 10S 10S')).toBe(2);
  });

  it('§9.5 level 7: off-suit level cards trumping a throw need one suit for a pair; the trump-suit level pair is higher', () => {
    const l = leadOf('AH AH KH', X7S);
    expect(win(l, X7S, 'AH AH KH', '7D 7C 3S')).toBe(0);
    expect(win(l, X7S, 'AH AH KH', '7D 7C 3S', '7H 7H 4S')).toBe(2);
    expect(win(l, X7S, 'AH AH KH', '7H 7H 4S', '7D 7D 5S')).toBe(1); // same position: the earlier keeps it
    expect(win(l, X7S, 'AH AH KH', '7H 7H 4S', '7S 7S 2S')).toBe(2);
  });

  it('§9.5 no-trump: level cards and jokers trump a throw, and the pair decides, not a joker single', () => {
    const l = leadOf('AH AH KH', NT7);
    expect(win(l, NT7, 'AH AH KH', '7S 7H BJ')).toBe(0);
    expect(win(l, NT7, 'AH AH KH', '7S 7S 7H', '7D 7D BJ')).toBe(1);
    expect(win(l, NT7, 'AH AH KH', '7S 7S 7H', '7D 7D BJ', 'SJ SJ 7C')).toBe(3);
  });

  it('§9.5 a play mixing the led suit and trump never wins a throw; neither does a higher play in the led suit', () => {
    const l = leadOf('AH AH KH', X2S);
    expect(win(l, X2S, 'AH AH KH', '9H 3S 3S', '4H 5H 6H', 'QH QH JH')).toBe(0);
  });

  it('§9.5 a trump throw that stood is not beaten by trump plays of the same shape', () => {
    // Both big jokers are in the throw, so nobody can beat either unit; the followers' trump plays match but lose.
    const l = leadOf('BJ BJ SJ', X2S, '2S 2S SJ 3S', '2H 2H AS 4S');
    expect(shapes(l)).toEqual([[2, 1], [1, 1]]);
    expect(win(l, X2S, 'BJ BJ SJ', '2S 2S SJ', '2H 2H AS')).toBe(0);
  });
});

// ---------------------------------------------------------------------------
// Whole tricks through the round state machine

const RANK_TOKEN: Record<number, string> = {
  2: '2', 3: '3', 4: '4', 5: '5', 6: '6', 7: '7', 8: '8', 9: '9', 10: '10', 11: 'J', 12: 'Q', 13: 'K', 14: 'A',
};
const tokens = (t: string) => (t.trim() === '' ? [] : t.trim().split(/\s+/));
const must = (s: Step): RoundState => {
  if (!s.ok) throw new Error(s.error);
  return s.state;
};
type Accept = ((kind: number, x: Ctx) => boolean) | null;
const notIn = (...groups: Group[]): Accept => (kind, x) => !groups.includes(groupOf(kind, x));

// A round in the playing phase, dealer 0 (a later round: every level is `level`),
// the trump fixed by the kitty's first card (the level card of `trump`), the
// kitty buried back, and harmless calls made. Seat s holds hands[s] plus filler
// cards it accepts, handed out in id order to the seats in `fillOrder`.
function playingRound(spec: {
  players: number;
  decks: number;
  level: number;
  trump: Suit;
  hands: string[];
  accept: Accept[];
  fillOrder: number[];
  declarer?: { seat: number; cards: string }; // first round of a game: this seat declares and becomes the dealer
}): RoundState {
  const math = tableMath(spec.players, spec.decks);
  const x = ctx(spec.level, spec.trump);
  const all = c([...spec.hands, RANK_TOKEN[spec.level] + spec.trump].join(' '));
  for (const id of all) if (id >= math.totalCards) throw new Error(`more copies than decks: ${formatCards([id])}`);
  let at = 0;
  const seatIds = spec.hands.map((h) => {
    const n = tokens(h).length;
    const ids = all.slice(at, at + n);
    at += n;
    return ids;
  });
  const kitty = [all[at]];
  const used = new Set(all);
  for (const id of buildDeck(spec.decks).filter((i) => !used.has(i))) {
    const seat = spec.fillOrder.find((s) => seatIds[s].length < math.hand && (spec.accept[s] === null || spec.accept[s]!(kindOf(id), x)));
    if (seat !== undefined) seatIds[seat].push(id);
    else if (kitty.length < math.kitty) kitty.push(id);
    else throw new Error(`no room for ${formatCards([id])}`);
  }
  if (seatIds.some((h) => h.length !== math.hand)) throw new Error(`short hands: ${seatIds.map((h) => h.length).join(',')}`);
  const stock: CardId[] = [];
  for (let t = 0; t < math.hand; t++) for (let s = 0; s < spec.players; s++) stock.push(seatIds[s][t]);
  const first = spec.declarer !== undefined;
  let s = startRound({ math, levels: Array(spec.players).fill(spec.level), dealer: first ? null : 0, deck: [...stock, ...kitty] });
  s = dealAll(s);
  if (first) {
    s = must(declare(s, spec.declarer!.seat, idsIn(s.hands[spec.declarer!.seat], spec.declarer!.cards)));
    for (let seat = 0; seat < spec.players && s.phase === 'declaring'; seat++) s = must(pass(s, seat));
  } else {
    s = must(closeDeclarations(s));
  }
  if (s.trump !== spec.trump) throw new Error(`trump is ${s.trump}`);
  const dealer = s.dealer!;
  s = must(bury(s, dealer, s.kittyTaken));
  const callTokens = ['3D', '4D', '5D', '6D', '8D', '9D', '10D'].slice(0, math.friends);
  return must(call(s, dealer, callTokens.map((t) => ({ kind: k(t), together: 1, occurrence: 1 }))));
}

function idsIn(hand: readonly CardId[], text: string): CardId[] {
  const taken = new Set<CardId>();
  return tokens(text).map((t) => {
    const kind = k(t);
    const id = hand.find((h) => kindOf(h) === kind && !taken.has(h));
    if (id === undefined) throw new Error(`${t} is not in ${formatCards(hand)}`);
    taken.add(id);
    return id;
  });
}
const playText = (s: RoundState, seat: number, text: string): Step => play(s, seat, idsIn(s.hands[seat], text));
const playAny = (s: RoundState, seat: number): RoundState =>
  must(play(s, seat, someLegalFollow(s.trick!.units, s.hands[seat], { level: s.level, trump: s.trump! })));

describe('§9.3-9.5 a throw followed and trumped through round.play', () => {
  it('§9.4 4 players, 2 decks: a follower owes the pair against pair + single, a void player trumps, a mixed discard cannot win', () => {
    const noHearts = notIn('H');
    let s = playingRound({
      players: 4, decks: 2, level: 2, trump: 'S',
      hands: ['AH AH KH', '9H 9H 5H 4H', '3S 3S 4S', '5S 5S 6S 3C'],
      accept: [null, noHearts, noHearts, noHearts],
      fillOrder: [1, 2, 3, 0],
    });
    const lead = playText(s, 0, 'AH AH KH');
    expect(lead.ok && lead.events.some((e) => e.type === 'throwFailed')).toBe(false);
    s = must(lead);
    expect(shapes(s.trick!.units)).toEqual([[2, 1], [1, 1]]);
    expect(playText(s, 1, '9H 5H 4H')).toEqual(ERR('owes-structure'));
    s = must(playText(s, 1, '9H 9H 4H'));
    s = must(playText(s, 2, '3S 3S 4S'));
    const mixed = must(playText(s, 3, '5S 5S 3C'));
    expect(mixed.lastTrick!.winner).toBe(2);
    expect(mixed.turn).toBe(2);
    const over = must(playText(s, 3, '5S 5S 6S'));
    expect(over.lastTrick!.winner).toBe(3);
  });

  it('§9.4 6 players, 3 decks: a throw standing as triple + pair is followed and trumped as triple + pair', () => {
    const noHearts = notIn('H');
    let s = playingRound({
      players: 6, decks: 3, level: 2, trump: 'S',
      hands: ['KH KH KH QH QH AH AH', '9H 9H 9H 8H 8H 3H 4H 5H', 'AH 6D', '6S 6S 6S 7S 7S', '3S 3S 4S 4S 5S', '8S 8S 8S 5S 5S 9S 9S 10S 10S JS'],
      accept: [null, noHearts, noHearts, noHearts, noHearts, noHearts],
      fillOrder: [1, 2, 3, 4, 5, 0],
    });
    const lead = playText(s, 0, 'KH KH KH QH QH');
    expect(lead.ok && lead.events.some((e) => e.type === 'throwFailed')).toBe(false);
    s = must(lead);
    expect(shapes(s.trick!.units)).toEqual([[3, 1], [2, 1]]);
    expect(playText(s, 1, '8H 8H 3H 4H 5H')).toEqual(ERR('owes-structure'));
    expect(playText(s, 1, '9H 9H 9H 3H 4H')).toEqual(ERR('owes-structure'));
    s = must(playText(s, 1, '9H 9H 9H 8H 8H'));
    // Seat 2's only heart is the ace: it must be played, the rest is free.
    const others2 = s.hands[2].filter((id) => kindOf(id) !== k('AH'));
    expect(play(s, 2, others2.slice(0, 5))).toEqual(ERR('must-play-all'));
    s = must(play(s, 2, [...idsIn(s.hands[2], 'AH'), ...others2.slice(0, 4)]));
    s = must(playText(s, 3, '6S 6S 6S 7S 7S'));
    s = must(playText(s, 4, '3S 3S 4S 4S 5S'));
    expect(must(playText(s, 5, '9S 9S 10S 10S JS')).lastTrick!.winner).toBe(3); // tractor + single: not this lead's shape
    expect(must(playText(s, 5, '8S 8S 8S 5S 5S')).lastTrick!.winner).toBe(5);
  });

  it('§9.4 8 players, 4 decks: quad + pair, a protected triple meets the pair, quads decide between trumpers', () => {
    const noHearts = notIn('H');
    let s = playingRound({
      players: 8, decks: 4, level: 2, trump: 'S',
      hands: [
        'AH AH AH AH 9H 9H 10H 10H 10H 10H JH JH JH JH QH QH QH QH KH KH KH KH',
        '5H 5H 5H 5H 6H 6H 6H 8H 8H 3H',
        '8S 8S 8S 8S 4S 4S',
        '3S 3S 4S 4S 5S 5S',
        'JS JS JS JS 2H 2H',
        '', '', '',
      ],
      accept: [null, noHearts, noHearts, noHearts, noHearts, null, null, null],
      fillOrder: [1, 2, 3, 4, 5, 6, 7, 0],
    });
    const lead = playText(s, 0, 'AH AH AH AH 9H 9H');
    expect(lead.ok && lead.events.some((e) => e.type === 'throwFailed')).toBe(false);
    s = must(lead);
    expect(shapes(s.trick!.units)).toEqual([[4, 1], [2, 1]]);
    expect(playText(s, 1, '6H 6H 6H 8H 8H 3H')).toEqual(ERR('owes-structure'));
    expect(playText(s, 1, '5H 5H 5H 5H 6H 3H')).toEqual(ERR('owes-structure'));
    s = must(playText(s, 1, '5H 5H 5H 5H 6H 6H'));
    s = must(playText(s, 2, '8S 8S 8S 8S 4S 4S'));
    s = must(playText(s, 3, '3S 3S 4S 4S 5S 5S'));
    s = must(playText(s, 4, 'JS JS JS JS 2H 2H'));
    for (const seat of [5, 6, 7]) s = playAny(s, seat);
    expect(s.lastTrick!.winner).toBe(4);
  });

  it('§9.3 first round: the declarer (seat index 2) deals, leads a throw, and is followed by seats 3, 0, 1 after wrapping', () => {
    const noSpades = notIn('S');
    let s = playingRound({
      players: 4, decks: 2, level: 2, trump: 'H',
      hands: ['3H 3H 4H', '5H 5H 6H', 'AS AS KS 2H', '9S 9S 5S 4S'],
      accept: [noSpades, noSpades, null, noSpades],
      fillOrder: [3, 0, 1, 2],
      declarer: { seat: 2, cards: '2H' },
    });
    expect(s.firstRound).toBe(true);
    expect(s.dealer).toBe(2);
    expect(s.turn).toBe(2);
    const lead = playText(s, 2, 'AS AS KS');
    expect(lead.ok && lead.events.some((e) => e.type === 'throwFailed')).toBe(false);
    s = must(lead);
    expect(s.turn).toBe(3);
    expect(playText(s, 3, '9S 5S 4S')).toEqual(ERR('owes-structure'));
    s = must(playText(s, 3, '9S 9S 4S'));
    s = must(playText(s, 0, '3H 3H 4H'));
    s = must(playText(s, 1, '5H 5H 6H'));
    expect(s.lastTrick!.plays.map((p) => p.seat)).toEqual([2, 3, 0, 1]);
    expect(s.lastTrick!.winner).toBe(1);
  });

  it('§9.3 5 players, 2 decks, play order wraps: a throw led by seat 3 is followed by seats 4, 0, 1, 2', () => {
    const noHearts = notIn('H');
    const noHeartsOrClubs = notIn('H', 'C');
    let s = playingRound({
      players: 5, decks: 2, level: 2, trump: 'S',
      hands: ['3C AC 3S 3S 4S', '4C 5C 6C 7D', '4D 5S 5S 6S', 'AC AH AH KH', '9H 9H 5H 4H 3D'],
      accept: [noHearts, noHearts, noHeartsOrClubs, null, noHeartsOrClubs],
      fillOrder: [1, 2, 4, 0, 3],
    });
    // Trick 1: seat 3 wins with the ace of clubs and leads the next trick.
    s = must(playText(s, 0, '3C'));
    s = must(playText(s, 1, '4C'));
    s = must(playText(s, 2, '4D'));
    s = must(playText(s, 3, 'AC'));
    s = must(playText(s, 4, '3D'));
    expect(s.lastTrick!.winner).toBe(3);
    expect(s.turn).toBe(3);
    // Trick 2: the throw.
    const lead = playText(s, 3, 'AH AH KH');
    expect(lead.ok && lead.events.some((e) => e.type === 'throwFailed')).toBe(false);
    s = must(lead);
    expect(s.turn).toBe(4);
    expect(playText(s, 4, '9H 5H 4H')).toEqual(ERR('owes-structure'));
    s = must(playText(s, 4, '9H 9H 4H'));
    expect(s.turn).toBe(0);
    s = must(playText(s, 0, '3S 3S 4S'));
    s = must(playText(s, 1, '5C 6C 7D'));
    s = must(playText(s, 2, '5S 5S 6S'));
    expect(s.lastTrick!.plays.map((p) => p.seat)).toEqual([3, 4, 0, 1, 2]);
    expect(s.lastTrick!.winner).toBe(2);
    expect(s.turn).toBe(2);
  });
});

// ---------------------------------------------------------------------------
// An independent literal reading of 9.3 and 9.4, compared on random throws that
// stand (from resolveLead on dealt hands) at 2, 3 and 4 decks.

type Bag = { t: number[][]; s: number[] };
const bagKey = (b: Bag) =>
  JSON.stringify([[...b.t].sort((p, q) => q[0] * q[1] - p[0] * p[1] || q[0] - p[0]), [...b.s].sort((p, q) => q - p)]);

function combos<T>(arr: readonly T[], m: number): T[][] {
  if (m === 0) return [[]];
  if (arr.length < m) return [];
  const [head, ...tail] = arr;
  return [...combos(tail, m - 1).map((r) => [head, ...r]), ...combos(tail, m)];
}

// The ways of owing (rules 9.4 steps 1-3 for each led unit, largest first), then
// only the ways owing the most tractor cards, then the most set cards.
function literalOwed(units: readonly Unit[], groupCards: readonly CardId[], x: Ctx): string[] {
  const count = new Map<number, number>();
  for (const id of groupCards) count.set(kindOf(id), (count.get(kindOf(id)) ?? 0) + 1);
  const kinds = [...count.keys()].sort((a, b) => a - b);
  const pos = (kind: number) => positionOf(kind, x);
  const forceable = (used: ReadonlySet<number>, size: number) => kinds.filter((kk) => !used.has(kk) && count.get(kk) === size);
  const ways: Bag[] = [];
  const unit = (ui: number, used: ReadonlySet<number>, bag: Bag): void => {
    if (ui === units.length) {
      ways.push(bag);
      return;
    }
    const n = units[ui].width;
    const len = units[ui].length;
    if (n < 2) {
      unit(ui + 1, used, bag); // a single is met by any card of the group
      return;
    }
    const step3 = (u: ReadonlySet<number>, cards: number, t: number[][], s: number[]): void => {
      for (let size = Math.min(n - 1, cards); size >= 2; size--) {
        const f = forceable(u, size);
        if (f.length > 0) {
          for (const pick of combos(f, Math.min(f.length, Math.floor(cards / size)))) {
            step3(new Set([...u, ...pick]), cards - pick.length * size, t, [...s, ...pick.map(() => size)]);
          }
          return;
        }
      }
      unit(ui + 1, u, { t: [...bag.t, ...t], s: [...bag.s, ...s] });
    };
    const step2 = (u: ReadonlySet<number>, owedSets: number, t: number[][]): void => {
      const f = forceable(u, n);
      const m = Math.min(owedSets, f.length);
      for (const pick of combos(f, m)) step3(new Set([...u, ...pick]), (owedSets - m) * n, t, pick.map(() => n));
    };
    const step1 = (u: ReadonlySet<number>, owedSets: number, t: number[][]): void => {
      if (owedSets >= 2) {
        const f = forceable(u, n);
        const chains: number[][] = [];
        const grow = (chain: number[]) => {
          if (chain.length >= 2) chains.push(chain);
          for (const kk of f) if (pos(kk) === pos(chain[chain.length - 1]) + 1) grow([...chain, kk]);
        };
        for (const kk of f) grow([kk]);
        if (chains.length > 0) {
          const l = Math.min(owedSets, Math.max(...chains.map((ch) => ch.length)));
          for (const ch of chains.filter((h) => h.length === l)) step1(new Set([...u, ...ch]), owedSets - l, [...t, [n, l]]);
          return;
        }
      }
      step2(u, owedSets, t);
    };
    step1(used, len, []);
  };
  unit(0, new Set(), { t: [], s: [] });
  const score = (b: Bag) => [b.t.reduce((a, [w, l]) => a + w * l, 0), b.s.reduce((a, w) => a + w, 0)];
  let best = [-1, -1];
  for (const b of ways) {
    const [t, s] = score(b);
    if (t > best[0] || (t === best[0] && s > best[1])) best = [t, s];
  }
  return [...new Set(ways.filter((b) => score(b)[0] === best[0] && score(b)[1] === best[1]).map(bagKey))].sort();
}

// Brute force: the play's cards hold disjoint units of every owed shape.
function holds(play: readonly CardId[], bag: Bag, x: Ctx): boolean {
  const count = new Map<number, number>();
  for (const id of play) count.set(kindOf(id), (count.get(kindOf(id)) ?? 0) + 1);
  const reqs = [...bag.t.map(([w, l]) => [w, l]), ...bag.s.map((w) => [w, 1])];
  const go = (r: number): boolean => {
    if (r === reqs.length) return true;
    const [w, l] = reqs[r];
    const chains: number[][] = [];
    const grow = (chain: number[]) => {
      if (chain.length === l) {
        chains.push(chain);
        return;
      }
      const last = chain[chain.length - 1];
      for (const [kk, n] of count) {
        if (n >= w && groupOf(kk, x) === groupOf(last, x) && positionOf(kk, x) === positionOf(last, x) + 1) grow([...chain, kk]);
      }
    };
    for (const [kk, n] of count) if (n >= w) grow([kk]);
    for (const ch of chains) {
      for (const kk of ch) count.set(kk, count.get(kk)! - w);
      const ok = go(r + 1);
      for (const kk of ch) count.set(kk, count.get(kk)! + w);
      if (ok) return true;
    }
    return false;
  };
  return go(0);
}

function literalLegal(units: readonly Unit[], hand: readonly CardId[], playIds: readonly CardId[], x: Ctx): boolean {
  const group = units[0].group;
  const C = units.reduce((a, u) => a + u.width * u.length, 0);
  if (playIds.length !== C) return false;
  const inGroup = cardsInGroup(hand, group, x);
  if (inGroup.length <= C) return inGroup.every((id) => playIds.includes(id));
  if (playIds.some((id) => groupOf(kindOf(id), x) !== group)) return false;
  return literalOwed(units, inGroup, x).some((key) => {
    const [t, s] = JSON.parse(key) as [number[][], number[]];
    return holds(playIds, { t, s }, x);
  });
}

function seeded(seed: number): () => number {
  let s = seed;
  return () => (s = (s * 48271) % 2147483647) / 2147483647;
}

describe('§9.4 agrees with an independent literal reading on dealt hands (2, 3 and 4 decks, every table size)', () => {
  it('§9.4 owed options and legality of random plays match, for throws that stand against the real hands', () => {
    const rng = seeded(9041);
    const trumps = ['S', 'H', 'C', 'D', 'NT'] as const;
    let compared = 0;
    let throws = 0;
    let plays = 0;
    let legalSeen = 0;
    const stats = { decks: new Set<number>(), trumpThrows: 0, noTrump: 0, nonCanonical: 0, owedTractor: 0, owedWide: 0, severalWays: 0 };
    for (let iter = 0; iter < 60000 && compared < 1500; iter++) {
      const players = 4 + Math.floor(rng() * 13);
      const deckChoices = allowedDecks(players).filter((d) => d >= 2 && d <= 4);
      if (deckChoices.length === 0) continue;
      const decks = deckChoices[Math.floor(rng() * deckChoices.length)];
      const math = tableMath(players, decks);
      const x: Ctx = { level: 2 + Math.floor(rng() * 13), trump: trumps[Math.floor(rng() * trumps.length)] };
      const deck = shuffle(buildDeck(decks), rng);
      const hands = Array.from({ length: players }, (_, s) => deck.slice(s * math.hand, (s + 1) * math.hand));
      const leader = Math.floor(rng() * players);
      const groups = [...new Set(hands[leader].map((id) => groupOf(kindOf(id), x)))];
      const group = groups[Math.floor(rng() * groups.length)];
      // A throw-like lead: the leader's sets in that group, taken whole, a few kinds.
      const mine = cardsInGroup(hands[leader], group, x);
      const byKind = new Map<number, CardId[]>();
      for (const id of mine) byKind.set(kindOf(id), [...(byKind.get(kindOf(id)) ?? []), id]);
      // Mostly the leader's highest kinds (so that the throw often stands), sometimes any.
      const byTop = [...byKind.keys()].sort((a, b) => positionOf(b, x) - positionOf(a, x));
      const kindList = (rng() < 0.75 ? byTop : shuffle(byTop, rng)).slice(0, 2 + Math.floor(rng() * 4));
      const ledCards = kindList.flatMap((kk) => byKind.get(kk)!.slice(0, 1 + Math.floor(rng() * byKind.get(kk)!.length)));
      if (ledCards.length < 2 || ledCards.length > 12) continue;
      const lead = resolveLead(ledCards, leader, hands, x);
      if (!lead.ok || lead.failedThrow !== null || lead.units.length < 2) continue;
      throws++;
      stats.decks.add(decks);
      if (group === 'T') stats.trumpThrows++;
      if (x.trump === 'NT') stats.noTrump++;
      if (JSON.stringify(shapes(lead.units)) !== JSON.stringify(shapes(canonicalSplit(ledCards, x)))) stats.nonCanonical++;
      const C = ledCards.length;
      for (let step = 1; step < players; step++) {
        const seat = (leader + step) % players;
        const hand = hands[seat];
        const inGroup = cardsInGroup(hand, group, x);
        if (inGroup.length > 18) continue;
        const req = followRequirement(lead.units, hand, x);
        if (!req.playAll) {
          const got = req.options.map((o) => bagKey({ t: o.tractors.map((s) => [s.width, s.length]), s: o.sets })).sort();
          expect({ hand: formatCards(inGroup), lead: formatCards(ledCards), x, owed: got }).toEqual({
            hand: formatCards(inGroup), lead: formatCards(ledCards), x, owed: literalOwed(lead.units, inGroup, x),
          });
          if (req.options.some((o) => o.tractors.length > 0)) stats.owedTractor++;
          if (req.options.some((o) => o.tractors.some((t) => t.width >= 3) || o.sets.some((w) => w >= 3))) stats.owedWide++;
          if (req.options.length > 1) stats.severalWays++;
        }
        compared++;
        for (let p = 0; p < 6; p++) {
          const pool = p % 2 === 0 && inGroup.length >= C ? inGroup : hand;
          const playIds = shuffle(pool, rng).slice(0, C);
          const expected = literalLegal(lead.units, hand, playIds, x);
          const got = checkFollow(lead.units, hand, playIds, x);
          expect({ hand: formatCards(inGroup), play: formatCards(playIds), lead: formatCards(ledCards), ok: got.ok }).toEqual({
            hand: formatCards(inGroup), play: formatCards(playIds), lead: formatCards(ledCards), ok: expected,
          });
          plays++;
          if (expected) legalSeen++;
        }
        const legal = someLegalFollow(lead.units, hand, x);
        expect(checkFollow(lead.units, hand, legal, x)).toEqual(OK);
      }
    }
    console.log(JSON.stringify({ throws, compared, plays, legalSeen, ...stats, decks: [...stats.decks] }));
    expect(throws).toBeGreaterThan(100);
    expect(compared).toBeGreaterThan(400);
    expect(legalSeen).toBeGreaterThan(plays / 10);
    expect([...stats.decks].sort()).toEqual([2, 3, 4]);
  }, 60000);
});

describe('§9.4 agrees with the literal reading on dense one-group holdings (throws that stand, 2-4 decks)', () => {
  // Kinds of a group, lowest position first.
  const kindsOf = (group: Group, y: Ctx) => {
    const out: number[] = [];
    for (let kk = 0; kk < 54; kk++) if (groupOf(kk, y) === group) out.push(kk);
    return out.sort((a, b) => positionOf(a, y) - positionOf(b, y) || a - b);
  };
  const SETUPS: { y: Ctx; group: Group }[] = [
    { y: X2S, group: 'H' }, { y: X2S, group: 'T' }, { y: X7S, group: 'T' }, { y: X7S, group: 'D' },
    { y: X9S, group: 'C' }, { y: XAH, group: 'S' }, { y: XAH, group: 'T' }, { y: NT2, group: 'T' },
    { y: NT7, group: 'H' }, { y: ctx(14, 'NT'), group: 'T' }, { y: ctx(3, 'C'), group: 'T' },
  ];

  it('§9.4 owed options and the legality of random plays match on dense holdings', () => {
    const rng = seeded(77);
    const stats = { compared: 0, nonCanonical: 0, owedTractor: 0, owedWide: 0, severalWays: 0, legal: 0, plays: 0 };
    for (let iter = 0; iter < 200000 && stats.compared < 1500; iter++) {
      const { y, group } = SETUPS[iter % SETUPS.length];
      const decks = 2 + Math.floor(rng() * 3);
      const kinds = kindsOf(group, y);
      const left = new Map(kinds.map((kk) => [kk, decks]));
      const take = (kk: number, n: number): CardId[] => {
        const have = left.get(kk)!;
        const m = Math.min(n, have);
        left.set(kk, have - m);
        return Array.from({ length: m }, (_, i) => (decks - have + i) * 54 + kk);
      };
      // The throw: random sets from the top few positions.
      const top = kinds.slice(-(3 + Math.floor(rng() * 4)));
      const ledCards = top.flatMap((kk) => (rng() < 0.3 ? [] : take(kk, 1 + Math.floor(rng() * decks))));
      if (ledCards.length < 2 || ledCards.length > 14) continue;
      // The follower: dense sets anywhere in the group.
      const SIZES = [0, 0, 1, 2, 2, 2, 3, 3, 4];
      const start = Math.floor(rng() * Math.max(1, kinds.length - 9));
      const follower = kinds.slice(start, start + 9).flatMap((kk) => take(kk, SIZES[Math.floor(rng() * SIZES.length)]));
      // Someone else: a few random cards of the group, sometimes beating part of the canonical split.
      const other = kinds.flatMap((kk) => (rng() < 0.15 ? take(kk, 1 + Math.floor(rng() * 2)) : []));
      const C = ledCards.length;
      if (follower.length <= C || follower.length > 20) continue;
      const lead = resolveLead(ledCards, 0, [ledCards, follower, other, []], y);
      if (!lead.ok || lead.failedThrow !== null || lead.units.length < 2) continue;
      if (JSON.stringify(shapes(lead.units)) !== JSON.stringify(shapes(canonicalSplit(ledCards, y)))) stats.nonCanonical++;
      const req = followRequirement(lead.units, follower, y);
      const got = req.options.map((o) => bagKey({ t: o.tractors.map((s) => [s.width, s.length]), s: o.sets })).sort();
      expect({ lead: formatCards(ledCards), follower: formatCards(follower), y, owed: got }).toEqual({
        lead: formatCards(ledCards), follower: formatCards(follower), y, owed: literalOwed(lead.units, follower, y),
      });
      if (req.options.some((o) => o.tractors.length > 0)) stats.owedTractor++;
      if (req.options.some((o) => o.tractors.some((t) => t.width >= 3) || o.sets.some((w) => w >= 3))) stats.owedWide++;
      if (req.options.length > 1) stats.severalWays++;
      for (let p = 0; p < 8; p++) {
        // Half the plays start from an owed example and change a few cards, so that legal plays are common.
        const base = p % 2 === 0 ? [...req.options[0].example] : [];
        const rest = shuffle(follower.filter((id) => !base.includes(id)), rng);
        const playIds = shuffle([...base.slice(0, Math.max(0, base.length - (p % 4))), ...rest], rng).slice(0, C);
        const expected = literalLegal(lead.units, follower, playIds, y);
        expect({ lead: formatCards(ledCards), follower: formatCards(follower), play: formatCards(playIds), ok: checkFollow(lead.units, follower, playIds, y).ok }).toEqual({
          lead: formatCards(ledCards), follower: formatCards(follower), play: formatCards(playIds), ok: expected,
        });
        stats.plays++;
        if (expected) stats.legal++;
      }
      stats.compared++;
    }
    console.log(JSON.stringify(stats));
    expect(stats.compared).toBe(1500);
    expect(stats.owedTractor).toBeGreaterThan(100);
    expect(stats.owedWide).toBeGreaterThan(100);
    expect(stats.legal).toBeGreaterThan(stats.plays / 10);
  }, 120000);
});

// ---------------------------------------------------------------------------
// 9.5 against an exhaustive reading: every way of splitting a trump play into
// the throw's shapes, the highest top of the lead's largest shape.

type MyUnit = { width: number; length: number; kinds: number[]; top: number };

function myUnits(count: ReadonlyMap<number, number>, x: Ctx): MyUnit[] {
  const out: MyUnit[] = [];
  const kinds = [...count.keys()];
  for (const kk of kinds) for (let w = 1; w <= count.get(kk)!; w++) out.push({ width: w, length: 1, kinds: [kk], top: positionOf(kk, x) });
  const grow = (chain: number[], w: number) => {
    if (chain.length >= 2) out.push({ width: w, length: chain.length, kinds: chain, top: positionOf(chain[chain.length - 1], x) });
    const last = chain[chain.length - 1];
    for (const kk of kinds) {
      if (count.get(kk)! >= w && groupOf(kk, x) === groupOf(last, x) && positionOf(kk, x) === positionOf(last, x) + 1) grow([...chain, kk], w);
    }
  };
  const widest = Math.max(0, ...count.values());
  for (let w = 2; w <= widest; w++) for (const kk of kinds) if (count.get(kk)! >= w) grow([kk], w);
  return out;
}

function exhaustiveKey(play: readonly CardId[], lead: readonly Unit[], x: Ctx): number | null {
  if (play.length === 0 || new Set(play.map((id) => groupOf(kindOf(id), x))).size !== 1) return null;
  const need = lead.map((u) => [u.width, u.length]).sort((a, b) => b[0] * b[1] - a[0] * a[1] || b[0] - a[0]);
  if (need.reduce((s, [w, l]) => s + w * l, 0) !== play.length) return null;
  const keyShape = need[0];
  const count = new Map<number, number>();
  for (const id of play) count.set(kindOf(id), (count.get(kindOf(id)) ?? 0) + 1);
  let best: number | null = null;
  const go = (i: number, key: number) => {
    if (i === need.length) {
      if (best === null || key > best) best = key;
      return;
    }
    const [w, l] = need[i];
    for (const u of myUnits(count, x)) {
      if (u.width !== w || u.length !== l) continue;
      if (u.kinds.some((kk) => count.get(kk)! < w)) continue;
      for (const kk of u.kinds) count.set(kk, count.get(kk)! - w);
      go(i + 1, w === keyShape[0] && l === keyShape[1] ? Math.max(key, u.top) : key);
      for (const kk of u.kinds) count.set(kk, count.get(kk)! + w);
    }
  };
  go(0, -1);
  return best;
}

describe('§9.5 trumping a throw agrees with an exhaustive reading (2-4 decks, level 2/7/9/A, no-trump)', () => {
  const SETUPS: { y: Ctx; led: Group }[] = [
    { y: X2S, led: 'H' }, { y: X7S, led: 'H' }, { y: X9S, led: 'C' }, { y: XAH, led: 'S' },
    { y: NT7, led: 'H' }, { y: NT2, led: 'D' }, { y: ctx(14, 'NT'), led: 'S' }, { y: ctx(3, 'D'), led: 'C' },
  ];
  const kindsOf = (group: Group, y: Ctx) => {
    const out: number[] = [];
    for (let kk = 0; kk < 54; kk++) if (groupOf(kk, y) === group) out.push(kk);
    return out.sort((a, b) => positionOf(a, y) - positionOf(b, y) || a - b);
  };

  it('§9.5 bestMatch keys and trick winners match on random throws and trump plays', () => {
    const rng = seeded(5150);
    let leads = 0;
    let matched = 0;
    let unmatched = 0;
    let tricks = 0;
    for (let iter = 0; iter < 100000 && leads < 400; iter++) {
      const { y, led } = SETUPS[iter % SETUPS.length];
      const decks = 2 + Math.floor(rng() * 3);
      const plain = kindsOf(led, y);
      const top = plain.slice(-(3 + Math.floor(rng() * 3)));
      const ledCards = top.flatMap((kk) => {
        const n = rng() < 0.3 ? 0 : 1 + Math.floor(rng() * decks);
        return Array.from({ length: n }, (_, d) => d * 54 + kk);
      });
      if (ledCards.length < 2 || ledCards.length > 10) continue;
      const lead = resolveLead(ledCards, 0, [ledCards, [], [], []], y);
      if (!lead.ok || lead.failedThrow !== null || lead.units.length < 2) continue;
      leads++;
      const C = ledCards.length;
      const trumpKinds = kindsOf('T', y);
      const plays: { seat: number; cards: CardId[] }[] = [{ seat: 0, cards: ledCards }];
      const used = new Map<number, number>();
      for (let seat = 1; seat <= 4; seat++) {
        // A trump play of C cards: a short run of neighbouring trump kinds in random numbers of copies.
        const start = Math.floor(rng() * Math.max(1, trumpKinds.length - 4));
        const ids: CardId[] = [];
        for (let tries = 0; tries < 40 && ids.length < C; tries++) {
          const kk = trumpKinds[start + Math.floor(rng() * Math.min(5, trumpKinds.length - start))];
          const have = used.get(kk) ?? 0;
          if (have >= decks) continue;
          const n = Math.min(decks - have, C - ids.length, 1 + Math.floor(rng() * decks));
          for (let d = 0; d < n; d++) ids.push((have + d) * 54 + kk);
          used.set(kk, have + n);
        }
        if (ids.length !== C) continue;
        const want = exhaustiveKey(ids, lead.units, y);
        const got = bestMatch(ids, lead.units, y);
        expect({ lead: formatCards(ledCards), play: formatCards(ids), y, key: got === null ? null : got.key }).toEqual({
          lead: formatCards(ledCards), play: formatCards(ids), y, key: want,
        });
        if (want === null) unmatched++;
        else matched++;
        plays.push({ seat, cards: ids });
      }
      if (plays.length < 3) continue;
      // The winner by 9.5 as written: the lead stands in its own group; the first matching trump play
      // takes it; a later one only with a strictly higher key.
      let winner = 0;
      let bestKey: number | null = null;
      for (const p of plays.slice(1)) {
        const key = exhaustiveKey(p.cards, lead.units, y);
        if (key !== null && (bestKey === null || key > bestKey)) {
          winner = p.seat;
          bestKey = key;
        }
      }
      expect(trickWinner(lead.units, plays, y)).toBe(winner);
      tricks++;
    }
    console.log(JSON.stringify({ leads, matched, unmatched, tricks }));
    expect(leads).toBe(400);
    expect(matched).toBeGreaterThan(150);
    expect(unmatched).toBeGreaterThan(150);
  }, 120000);
});
