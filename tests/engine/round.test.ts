import { describe, expect, it } from 'vitest';
import { buildDeck, kindOf, pointsOf, shuffle } from '../../src/engine/cards';
import type { CardId } from '../../src/engine/cards';
import { someLegalFollow } from '../../src/engine/follow';
import { formatCards } from '../../src/engine/notation';
import { cardsInGroup, groupOf, sortHand } from '../../src/engine/order';
import { candidateUnits } from '../../src/engine/units';
import { declareOptions } from '../../src/engine/declare';
import type { Call } from '../../src/engine/friends';
import type { TableMath } from '../../src/engine/table';
import {
  bury, call, caught, closeDeclarations, ctxOf, dealOne, declare, isDealerSide, pass, play, startRound,
} from '../../src/engine/round';
import type { RoundEvent, RoundState, Step } from '../../src/engine/round';
import { scoreRound } from '../../src/engine/scoring';
import { tableMath } from '../../src/engine/table';
import { c, ctx, dealAll, k, stackedDeck } from '../helpers';

import * as engine from '../../src/engine/index';
import * as cardsModule from '../../src/engine/cards';
import * as notationModule from '../../src/engine/notation';
import * as tableModule from '../../src/engine/table';
import * as orderModule from '../../src/engine/order';
import * as unitsModule from '../../src/engine/units';
import * as throwModule from '../../src/engine/throw';
import * as followModule from '../../src/engine/follow';
import * as trickModule from '../../src/engine/trick';
import * as declareModule from '../../src/engine/declare';
import * as friendsModule from '../../src/engine/friends';
import * as scoringModule from '../../src/engine/scoring';
import * as roundModule from '../../src/engine/round';

const m = tableMath(4, 1);
const H = ['AS KS QS JS 10S 9S 8S 7S 6S 5S 4S 3S',          // seat 0
           'AH KH QH JH 10H 9H 8H 7H 6H 5H 4H 3H',          // seat 1
           'AC KC QC JC 10C 9C 8C 7C 6C 5C 4C 3C',          // seat 2
           'AD KD QD JD 10D 9D 8D 7D 6D 5D 4D 3D'];         // seat 3
const KITTY = '2S 2H 2C 2D SJ BJ';
const fresh = (dealer: number | null = null) =>
  startRound({ math: m, levels: [2, 2, 2, 2], dealer, deck: stackedDeck(H, KITTY) });
const must = (s: Step): RoundState => { if (!s.ok) throw new Error(s.error); return s.state; };
const eventsOf = (s: Step): RoundEvent[] => { if (!s.ok) throw new Error(s.error); return s.events; };

// Plays these cards in turn order, starting with whoever's turn it is.
const playAs = (state: RoundState, ...plays: string[]): RoundState => {
  let s = state;
  for (const text of plays) s = must(play(s, s.turn!, c(text)));
  return s;
};

// The first legal follow for whoever's turn it is.
const followFor = (s: RoundState): CardId[] => someLegalFollow(s.trick!.units, s.hands[s.turn!]!, ctxOf(s));

// Dealer 0 (given), nobody declares (the kitty is turned up for the trump),
// these cards buried, and a call for the first occurrence of one card.
const ready = (hands: string[], kitty: string, buried: string, called: string): RoundState => {
  let s = must(closeDeclarations(dealAll(startRound({ math: m, levels: [2, 2, 2, 2], dealer: 0, deck: stackedDeck(hands, kitty) }))));
  s = must(bury(s, 0, c(buried)));
  return must(call(s, 0, [{ kind: k(called), together: 1, occurrence: 1 }]));
};

const seeded = (seed: number) => { let s = seed; return () => (s = (s * 48271) % 2147483647) / 2147483647; };

describe('the plan examples', () => {
  it('deals one card per seat per tick and then opens the window', () => {
    let s = fresh();
    s = dealOne(s);
    expect(s.hands.map(h => h.length)).toEqual([1, 1, 1, 1]);
    expect(s.phase).toBe('dealing');
    s = dealAll(s);
    expect(s.phase).toBe('declaring');
    expect(s.hands.map(h => formatCards(sortHand(h, ctx(2, 'NT'))))).toEqual(H);
    expect(formatCards(s.kitty)).toBe(KITTY);
  });

  it('lets a player declare with cards dealt so far, during the deal', () => {
    let s = startRound({ math: m, levels: [2, 2, 2, 2], dealer: null,
      deck: stackedDeck(['2S KS QS JS 10S 9S 8S 7S 6S 5S 4S 3S', H[1]!, H[2]!, H[3]!], 'AS 2H 2C 2D SJ BJ') });
    expect(declare(s, 0, c('2S'))).toEqual({ ok: false, error: 'not-in-hand' });   // not dealt yet
    s = dealAll(s);
    const d = declare(s, 0, c('2S'));
    expect(d.ok && d.events).toEqual([{ type: 'declared', seat: 0, kind: k('2S'), count: 1 }]);
  });

  it('first round: the standing declarer deals; nobody declaring means seat 0 and a kitty flip', () => {
    const s = dealAll(fresh());
    const closed = must(closeDeclarations(s));
    expect(closed).toMatchObject({ dealer: 0, trump: 'S', phase: 'burying' });       // 2S is the first level card turned
    expect(formatCards(closed.kittyRevealed)).toBe('2S');
    expect(closed.hands[0]).toHaveLength(18);
    expect(closed.kittyTaken).toHaveLength(6);
  });

  it('everyone passing closes the window', () => {
    let s = dealAll(fresh());
    for (const seat of [0, 1, 2]) s = must(pass(s, seat));
    expect(s.phase).toBe('declaring');
    expect(must(pass(s, 3)).phase).toBe('burying');
  });

  it('a declaration clears passes', () => {
    let s = dealAll(startRound({ math: m, levels: [2, 2, 2, 2], dealer: null,
      deck: stackedDeck([H[0]!, '2H KH QH JH 10H 9H 8H 7H 6H 5H 4H 3H', H[2]!, H[3]!], '2S AH 2C 2D SJ BJ') }));
    s = must(pass(s, 0)); s = must(pass(s, 2));
    s = must(declare(s, 1, c('2H')));
    expect(s.passed).toEqual([false, false, false, false]);
    const closed = must(closeDeclarations(s));
    expect(closed).toMatchObject({ dealer: 1, trump: 'H' });
  });

  it('later rounds keep the given dealer whoever declares', () => {
    let s = dealAll(startRound({ math: m, levels: [5, 2, 2, 2], dealer: 0, deck: stackedDeck(H, KITTY) }));
    expect(s.level).toBe(5);
    s = must(declare(s, 3, c('5D')));
    expect(must(closeDeclarations(s))).toMatchObject({ dealer: 0, trump: 'D' });
  });

  it('burying and calling are the dealer\'s alone', () => {
    let s = must(closeDeclarations(dealAll(fresh())));                                // dealer 0, trump S
    expect(bury(s, 1, c('3H 4H 5H 6H 7H 8H'))).toEqual({ ok: false, error: 'not-dealer' });
    expect(bury(s, 0, c('3S 4S'))).toEqual({ ok: false, error: 'wrong-count' });
    s = must(bury(s, 0, c('2H 2C 2D 3S 4S 5S')));
    expect(s.phase).toBe('calling');
    expect(s.hands[0]).toHaveLength(12);
    expect(call(s, 0, [])).toEqual({ ok: false, error: 'wrong-number' });
    s = must(call(s, 0, [{ kind: k('AH'), together: 1, occurrence: 1 }]));
    expect(s).toMatchObject({ phase: 'playing', turn: 0 });
    expect(s.calls[0]).toMatchObject({ dealerHolds: false, friend: null });
  });

  it('plays a trick, reveals the friend, and scores nothing for the dealer\'s side', () => {
    let s = must(closeDeclarations(dealAll(fresh())));
    s = must(bury(s, 0, c('2H 2C 2D 3S 4S 5S')));
    s = must(call(s, 0, [{ kind: k('AH'), together: 1, occurrence: 1 }]));
    expect(play(s, 1, c('AH'))).toEqual({ ok: false, error: 'not-your-turn' });
    s = must(play(s, 0, c('KS')));                       // trump led (spades)
    const p1 = play(s, 1, c('AH'));                      // void in trump, throws off the called ace
    expect(p1.ok && p1.events).toEqual([{ type: 'played', seat: 1 }, { type: 'friend', seat: 1, call: 0 }]);
    s = must(p1); s = must(play(s, 2, c('KC')));
    const last = play(s, 3, c('KD'));
    expect(last.ok && last.events.at(-1)).toEqual({ type: 'trickWon', seat: 0, points: 30 });
    s = must(last);
    expect(s).toMatchObject({ turn: 0, tricksPlayed: 1, friends: [1], piles: [0, 0, 0, 0] });
    expect(s.lastTrick).toMatchObject({ winner: 0, points: 30 });
  });

  it('throws out a friend\'s earlier points', () => {
    // Dealer 0, trump spades (2S is the first level card in the kitty). Seat 1
    // holds the only club above the dealer's 3C and the called AH.
    let s = ready(
      ['3C AS KS QS JS 10S 9S 8S 7S 6S 5S 4S',
       'AC AH KH QH JH 10H 9H 8H 7H 6H 5H 4H',
       'KC QC JC 10C 9C 8C 7C 6C 4D 3D 2D 3H',
       '5C 4C 2C AD KD QD JD 10D 9D 8D 7D 6D'],
      '5D 3S 2S 2H SJ BJ', '3S 2H 4S 5S 6S 7S', 'AH');
    expect(s.trump).toBe('S');
    expect(formatCards(s.kittyRevealed)).toBe('5D 3S 2S');
    expect(formatCards(s.hands[0]!)).toBe('3C AS KS QS JS 10S 9S 8S 5D 2S SJ BJ');

    s = playAs(s, '3C', 'AC', 'KC', '5C');               // seat 1 wins 15 points as an attacker
    expect(s).toMatchObject({ turn: 1, piles: [0, 15, 0, 0], friends: [] });
    expect(caught(s)).toBe(15);
    expect(isDealerSide(s, 1)).toBe(false);

    const lead = play(s, 1, c('AH'));                     // the called card: seat 1 becomes the friend
    expect(eventsOf(lead)).toEqual([{ type: 'played', seat: 1 }, { type: 'friend', seat: 1, call: 0 }]);
    s = must(lead);
    expect(s).toMatchObject({ friends: [1], piles: [0, 0, 0, 0] });
    expect(s.calls[0]).toMatchObject({ friend: 1 });
    expect(caught(s)).toBe(0);
    expect(isDealerSide(s, 1)).toBe(true);

    // The friend revealed in this trick wins it: its 15 points score nothing.
    s = playAs(s, '3H', '10D', '5D');
    expect(s.lastTrick).toMatchObject({ winner: 1, points: 15 });
    expect(s).toMatchObject({ turn: 1, piles: [0, 0, 0, 0] });
  });

  it('a failed throw is forced down and recorded on the trick', () => {
    // Dealer 0 throws AC QC; seat 2 holds KC, which beats the queen. Seat 1's JC does not.
    let s = ready(
      ['AC QC AS KS QS JS 10S 9S 8S 7S 6S 5S',
       'JC 10C AH KH QH JH 10H 9H 8H 7H 6H 5H',
       'KC 9C 8C 7C 6C 5C 4C 3C 4H 3H AD KD',
       'QD JD 10D 9D 8D 7D 6D 5D 4D 3D 4S 3S'],
      KITTY, '2H 2C 2D 5S 6S 7S', '9C');
    const lead = play(s, 0, c('AC QC'));
    expect(eventsOf(lead)).toEqual([{ type: 'throwFailed', seat: 0, beatenBy: 2 }, { type: 'played', seat: 0 }]);
    s = must(lead);
    expect(s.trick).toMatchObject({
      leadSeat: 0,
      plays: [{ seat: 0, cards: c('QC') }],
      failedThrow: { seat: 0, attempted: c('AC QC'), forced: c('QC'), beatenBy: 2 },
    });
    expect(s.trick!.units.map(u => formatCards(u.cards))).toEqual(['QC']);
    expect(s.hands[0]).toHaveLength(11);                 // the ace was taken back
    expect(s.hands[0]).toContain(c('AC')[0]);
    expect(s.hands[0]).not.toContain(c('QC')[0]);
    expect(s.turn).toBe(1);

    expect(play(s, 1, c('JC 10C'))).toEqual({ ok: false, error: 'wrong-count' });   // the forced unit is one card
    s = playAs(s, 'JC', 'KC', '10D');
    expect(s.lastTrick).toMatchObject({ winner: 2, points: 20, failedThrow: { seat: 0, beatenBy: 2 } });
    expect(s).toMatchObject({ turn: 2, piles: [0, 0, 20, 0], trick: null });
  });

  it('finishes the round: last-trick multiplier, result, phase done', () => {
    for (let seed = 1; seed <= 30; seed++) {
      const deck = shuffle(buildDeck(1), seeded(seed));
      const level = 2 + (seed % 13);
      let s = dealAll(startRound({ math: m, levels: [level, level, level, level], dealer: seed % 5 === 0 ? null : seed % 4, deck }));
      s = must(closeDeclarations(s));
      const dealer = s.dealer!;
      const x = ctxOf(s);
      s = must(bury(s, dealer, sortHand(s.hands[dealer]!, x).slice(-m.kitty)));
      const target = s.hands[(dealer + 1) % 4]![0]!;
      s = must(call(s, dealer, [{ kind: kindOf(target), together: 1, occurrence: seed % 2 === 0 ? 1 : 'last' }]));

      let dealerSide = 0;                              // points in tricks won by the dealer's side
      let thrownOut = 0;                               // a friend's pile when they were revealed
      const inTricks: CardId[] = [];
      let events: RoundEvent[] = [];
      while (s.phase === 'playing') {
        const seat = s.turn!;
        const hand = s.hands[seat]!;
        const cards = s.trick === null ? [sortHand(hand, x).at(-1)!] : someLegalFollow(s.trick.units, hand, x);
        const before = JSON.stringify(s);
        const step = play(s, seat, cards);
        expect(JSON.stringify(s)).toBe(before);
        const next = must(step);
        expect(JSON.parse(JSON.stringify(next))).toEqual(next);
        events = eventsOf(step);
        for (const e of events) {
          if (e.type === 'friend') thrownOut += s.piles[e.seat]!;
          if (e.type === 'trickWon') {
            if (isDealerSide(next, e.seat)) dealerSide += e.points;
            inTricks.push(...next.lastTrick!.plays.flatMap(p => p.cards));
          }
        }
        s = next;
      }

      expect(s).toMatchObject({ phase: 'done', turn: null, trick: null, tricksPlayed: 12 });
      expect(s.hands.every(h => h.length === 0)).toBe(true);
      expect(events.slice(-2).map(e => e.type)).toEqual(['trickWon', 'roundEnd']);
      expect(s.result).not.toBeNull();
      expect(s.result!.multiplier).toBe(1);
      expect(s.result).toEqual(scoreRound({
        math: m, levels: s.levels, dealer, friends: s.friends, piles: s.piles, kitty: s.kitty,
        lastTrickWinner: s.lastTrick!.winner, lastLeadCount: 1,
      }));
      expect(s.result!.trickPoints).toBe(caught(s));
      const piles = s.piles.reduce((a, b) => a + b, 0);
      expect(piles).toBe(caught(s));
      expect(piles + dealerSide + thrownOut + pointsOf(s.kitty)).toBe(100);
      expect([...inTricks, ...s.kitty].sort((a, b) => a - b)).toEqual(buildDeck(1));
      expect(s.friends.length).toBeLessThanOrEqual(m.friends);
      expect(s.friends).not.toContain(dealer);
      for (const f of s.friends) expect(s.piles[f]).toBe(0);
    }
  });

  it('never mutates its input', () => {
    const s = dealAll(fresh()); const snap = JSON.stringify(s);
    closeDeclarations(s); pass(s, 0); declare(s, 0, c('3S'));
    expect(JSON.stringify(s)).toBe(snap);
  });
});

describe('starting and dealing', () => {
  it('starts a round from the deck', () => {
    const deck = stackedDeck(H, KITTY);
    const s = startRound({ math: m, levels: [4, 7, 4, 9], dealer: 1, deck });
    expect(s).toMatchObject({
      levels: [4, 7, 4, 9], firstRound: false, dealer: 1, level: 7, phase: 'dealing', dealt: 0,
      hands: [[], [], [], []], kittyRevealed: [], kittyTaken: [], declarations: [],
      passed: [false, false, false, false], trump: null, calls: [], friends: [], piles: [0, 0, 0, 0],
      turn: null, trick: null, lastTrick: null, tricksPlayed: 0, result: null,
    });
    expect(s.stock).toEqual(deck.slice(0, 48));
    expect(s.kitty).toEqual(deck.slice(48));
    expect(JSON.parse(JSON.stringify(s))).toEqual(s);
    const first = startRound({ math: m, levels: [2, 2, 2, 2], dealer: null, deck });
    expect(first).toMatchObject({ firstRound: true, dealer: null, level: 2 });
  });

  it('rejects malformed input', () => {
    const deck = stackedDeck(H, KITTY);
    expect(() => startRound({ math: m, levels: [2, 2, 2], dealer: 0, deck })).toThrow(RangeError);
    expect(() => startRound({ math: m, levels: [2, 2, 2, 15], dealer: 0, deck })).toThrow(RangeError);
    expect(() => startRound({ math: m, levels: [2, 2, 2, 2], dealer: 4, deck })).toThrow(RangeError);
    expect(() => startRound({ math: m, levels: [2, 2, 2, 2], dealer: -1, deck })).toThrow(RangeError);
    expect(() => startRound({ math: m, levels: [2, 2, 2, 2], dealer: 0, deck: deck.slice(1) })).toThrow(RangeError);
    expect(() => startRound({ math: m, levels: [2, 2, 2, 2], dealer: 0, deck: [...deck.slice(1), deck[2]!] })).toThrow(RangeError);
    expect(() => startRound({ math: m, levels: [2, 2, 2, 2], dealer: 0, deck: buildDeck(2).slice(54) })).toThrow(RangeError);
  });

  it('deals in deal order and leaves other phases alone', () => {
    const deck = shuffle(buildDeck(1), seeded(3));
    let s = startRound({ math: m, levels: [2, 2, 2, 2], dealer: 2, deck });
    s = dealOne(dealOne(s));
    expect(s.dealt).toBe(2);
    expect(s.hands).toEqual([0, 1, 2, 3].map(seat => [deck[seat], deck[4 + seat]]));
    s = dealAll(s);
    expect(s.dealt).toBe(12);
    expect(dealOne(s)).toBe(s);
    const burying = must(closeDeclarations(s));
    expect(dealOne(burying)).toBe(burying);
  });

  it('a declaration during the deal stands and keeps the deal going', () => {
    let s = startRound({ math: m, levels: [2, 2, 2, 2], dealer: null,
      deck: stackedDeck(['2S KS QS JS 10S 9S 8S 7S 6S 5S 4S 3S', H[1]!, H[2]!, H[3]!], 'AS 2H 2C 2D SJ BJ') });
    s = dealOne(s);
    s = must(declare(s, 0, c('2S')));
    expect(s).toMatchObject({ phase: 'dealing', dealt: 1, declarations: [{ seat: 0, kind: k('2S'), count: 1 }] });
    expect(ctxOf(s)).toEqual(ctx(2, 'S'));
    s = dealAll(s);
    const closed = closeDeclarations(s);
    expect(eventsOf(closed)).toEqual([{ type: 'trumpFixed', trump: 'S', dealer: 0, flipped: false }]);
    expect(must(closed)).toMatchObject({ dealer: 0, trump: 'S', kittyRevealed: [] });
  });
});

describe('declaring', () => {
  // Two decks: 26 cards each, a kitty of 4. Every seat holds two copies of its level card.
  const m2 = tableMath(4, 2);
  const two = (suit: string, without = '') =>
    ['A', 'K', 'Q', 'J', '10', '9', '8', '7', '6', '5', '4', '3', '2'].filter(r => r !== without).flatMap(r => [r + suit, r + suit]).join(' ');
  const deck2 = stackedDeck([two('S'), two('H'), two('C'), two('D', '3') + ' SJ SJ'], '3D 3D BJ BJ');

  it('overrides with stronger declarations, lets the declarer reinforce, and the last one stands', () => {
    let s = dealAll(startRound({ math: m2, levels: [2, 2, 2, 2], dealer: null, deck: deck2 }));
    expect(ctxOf(s)).toEqual(ctx(2, 'NT'));                                     // nothing declared yet
    s = must(declare(s, 0, c('2S')));
    expect(ctxOf(s)).toEqual(ctx(2, 'S'));
    expect(declare(s, 1, c('2H'))).toEqual({ ok: false, error: 'not-stronger' });
    s = must(declare(s, 0, c('2S 2S')));                                        // reinforce
    expect(declare(s, 1, c('2H 2H'))).toEqual({ ok: false, error: 'not-stronger' });
    expect(declare(s, 0, c('SJ SJ'))).toEqual({ ok: false, error: 'not-in-hand' });
    expect(declare(s, 2, c('3C'))).toEqual({ ok: false, error: 'not-level-or-joker' });
    s = must(declare(s, 3, c('SJ SJ')));                                        // jokers beat level cards
    expect(ctxOf(s)).toEqual(ctx(2, 'NT'));
    expect(declare(s, 3, c('2D 2D'))).toEqual({ ok: false, error: 'cannot-switch' });
    expect(declare(s, 0, c('2S 2S'))).toEqual({ ok: false, error: 'not-stronger' });
    expect(s.declarations.map(d => [d.seat, d.count])).toEqual([[0, 1], [0, 2], [3, 2]]);
    const closed = closeDeclarations(s);
    expect(eventsOf(closed)).toEqual([{ type: 'trumpFixed', trump: 'NT', dealer: 3, flipped: false }]);
    const t = must(closed);
    expect(t).toMatchObject({ dealer: 3, trump: 'NT', level: 2, phase: 'burying', kitty: [], kittyRevealed: [] });
    expect(t.kittyTaken).toEqual(s.kitty);
    expect(t.hands[3]).toHaveLength(30);
    expect(t.hands[3]!.slice(-4)).toEqual(s.kitty);
    expect(ctxOf(t)).toEqual(ctx(2, 'NT'));
  });

  it('passing is only for the window, and a pass by everyone emits the trump', () => {
    let s = dealAll(fresh());
    s = must(pass(s, 2));
    expect(eventsOf(pass(s, 2))).toEqual([]);                                  // passing twice changes nothing
    expect(must(pass(s, 2)).passed).toEqual([false, false, true, false]);
    for (const seat of [0, 1]) s = must(pass(s, seat));
    const last = pass(s, 3);
    expect(eventsOf(last)).toEqual([{ type: 'trumpFixed', trump: 'S', dealer: 0, flipped: true }]);
    expect(must(last)).toMatchObject({ phase: 'burying', dealer: 0, trump: 'S' });
  });

  it('a later round with nobody declaring flips the kitty and keeps the dealer', () => {
    const closed = closeDeclarations(dealAll(startRound({
      math: m, levels: [2, 2, 3, 2], dealer: 2, deck: stackedDeck(
        ['AS KS QS JS 10S 9S 8S 7S 6S 5S 4S 2S',
         'AH QH JH 10H 9H 8H 7H 6H 5H 4H 2H SJ',
         'AC KC QC JC 10C 9C 8C 7C 6C 5C 4C 2C',
         'AD KD QD JD 10D 9D 8D 7D 6D 3D 2D BJ'], '5D KH 3S 3C 3H 4D'),
    })));
    expect(eventsOf(closed)).toEqual([{ type: 'trumpFixed', trump: 'S', dealer: 2, flipped: true }]);
    const s = must(closed);
    expect(s).toMatchObject({ dealer: 2, level: 3, trump: 'S', kitty: [] });
    expect(formatCards(s.kittyRevealed)).toBe('5D KH 3S');                     // 3S is the first level-3 card turned
    expect(formatCards(s.kittyTaken)).toBe('5D KH 3S 3C 3H 4D');
    expect(s.hands[2]).toHaveLength(18);
  });
});

describe('burying and calling', () => {
  it('buries any cards the dealer holds, kitty cards included', () => {
    let s = must(closeDeclarations(dealAll(fresh())));                         // dealer 0, trump S
    expect(bury(s, 0, c('3H 4S 5S 6S 7S 8S'))).toEqual({ ok: false, error: 'not-in-hand' });
    const twice = c('3S')[0]!;
    expect(bury(s, 0, [twice, twice, ...c('4S 5S 6S 7S')])).toEqual({ ok: false, error: 'not-in-hand' });
    expect(bury(s, 0, c('2S 2H 2C 2D SJ BJ 3S'))).toEqual({ ok: false, error: 'wrong-count' });
    const buried = bury(s, 0, c('BJ SJ 2S KS 10S 5S'));                         // jokers, trump and points may all go
    expect(eventsOf(buried)).toEqual([{ type: 'buried', seat: 0 }]);
    s = must(buried);
    expect(formatCards(s.kitty)).toBe('BJ SJ 2S KS 10S 5S');
    expect(formatCards(s.kittyTaken)).toBe(KITTY);                              // still marks what came from the kitty
    expect(formatCards(sortHand(s.hands[0]!, ctxOf(s)))).toBe('2H 2C 2D AS QS JS 9S 8S 7S 6S 4S 3S');
  });

  it('records whether the dealer holds each called card after burying', () => {
    let s = must(closeDeclarations(dealAll(fresh())));
    s = must(bury(s, 0, c('2H 2C 2D 3S 4S 5S')));
    expect(call(s, 1, [{ kind: k('AH'), together: 1, occurrence: 1 }])).toEqual({ ok: false, error: 'not-dealer' });
    expect(call(s, 0, [{ kind: k('AH'), together: 2, occurrence: 1 }])).toEqual({ ok: false, error: 'bad-together' });
    const held = call(s, 0, [{ kind: k('KS'), together: 1, occurrence: 'last' }]);
    expect(eventsOf(held)).toEqual([{ type: 'called' }]);
    expect(must(held).calls).toEqual([{ kind: k('KS'), together: 1, occurrence: 'last', count: 0, friend: null, dealerHolds: true }]);
    expect(must(call(s, 0, [{ kind: k('3S'), together: 1, occurrence: 1 }])).calls[0]).toMatchObject({ dealerHolds: false });  // buried
  });
});

describe('playing', () => {
  const failedThrowHands = ['AC QC AS KS QS JS 10S 9S 8S 7S 6S 5S',
                            'JC 10C AH KH QH JH 10H 9H 8H 7H 6H 5H',
                            'KC 9C 8C 7C 6C 5C 4C 3C 4H 3H AD KD',
                            'QD JD 10D 9D 8D 7D 6D 5D 4D 3D 4S 3S'];
  const failedThrowRound = () => ready(failedThrowHands, KITTY, '2H 2C 2D 5S 6S 7S', '9C');

  it('rejects leads that are not in the hand, empty, or of two groups', () => {
    const s = failedThrowRound();
    expect(play(s, 0, c('3H'))).toEqual({ ok: false, error: 'not-in-hand' });
    const ace = c('AC')[0]!;
    expect(play(s, 0, [ace, ace])).toEqual({ ok: false, error: 'not-in-hand' });
    expect(play(s, 0, [])).toEqual({ ok: false, error: 'empty' });
    expect(play(s, 0, c('AC AS'))).toEqual({ ok: false, error: 'mixed-groups' });
  });

  it('a throw that stands is played whole, as its units, and followers owe its size', () => {
    let s = failedThrowRound();
    const lead = play(s, 0, c('AS KS'));                                       // only seat 3 holds other trump: 4S 3S
    expect(eventsOf(lead)).toEqual([{ type: 'played', seat: 0 }]);
    s = must(lead);
    expect(s.trick).toMatchObject({ leadSeat: 0, failedThrow: null, plays: [{ seat: 0, cards: c('AS KS') }] });
    expect(s.trick!.units.map(u => formatCards(u.cards))).toEqual(['AS', 'KS']);
    expect(s.hands[0]).toHaveLength(10);
    expect(play(s, 1, c('AH'))).toEqual({ ok: false, error: 'wrong-count' });
    s = playAs(s, '5H 6H', 'AD KD');                                            // void in trump: anything
    expect(play(s, 3, c('QD JD'))).toEqual({ ok: false, error: 'must-play-all' });
    expect(play(s, 3, c('4S QD'))).toEqual({ ok: false, error: 'must-play-all' });
    s = playAs(s, '4S 3S');
    expect(s.lastTrick).toMatchObject({ winner: 0, points: 25 });              // KS, 5H, KD: the dealer's, so no pile
    expect(s.piles).toEqual([0, 0, 0, 0]);
    expect(s.turn).toBe(0);
  });

  it('a follower holding the led group must follow it', () => {
    let s = failedThrowRound();
    s = playAs(s, 'AC');
    expect(play(s, 1, c('AH'))).toEqual({ ok: false, error: 'must-follow' });
    expect(play(s, 1, c('9C'))).toEqual({ ok: false, error: 'not-in-hand' });
    expect(play(s, 2, c('KC'))).toEqual({ ok: false, error: 'not-your-turn' });
  });

  it('an attacker who trumps a plain lead takes the points', () => {
    let s = failedThrowRound();
    s = playAs(s, 'AC', '10C', 'KC', '4S');                                    // seat 3 is void in clubs and trumps
    expect(s.lastTrick).toMatchObject({ winner: 3, points: 20 });
    expect(s).toMatchObject({ turn: 3, piles: [0, 0, 0, 20] });
    expect(caught(s)).toBe(20);
  });

  it('cards taken back from a failed throw do not count toward a call', () => {
    let s = failedThrowRound();                                                  // 9C is called
    s = playAs(s, 'AC QC', 'JC', 'KC', '10D');                                  // fails to QC; seat 2 wins 20
    const lead = play(s, 2, c('9C 3C'));                                        // AC and 10C beat both: forced to 3C
    expect(eventsOf(lead)).toEqual([{ type: 'throwFailed', seat: 2, beatenBy: 0 }, { type: 'played', seat: 2 }]);
    s = must(lead);
    expect(s.trick!.failedThrow).toEqual({ seat: 2, attempted: c('9C 3C'), forced: c('3C'), beatenBy: 0 });
    expect(s.friends).toEqual([]);
    expect(s.calls[0]).toMatchObject({ count: 0, friend: null });
    expect(s.hands[2]).toContain(c('9C')[0]);
    s = playAs(s, '3D', 'AC', '10C');
    expect(s).toMatchObject({ turn: 0, piles: [0, 0, 20, 0] });               // the dealer's trick scores nothing
    // Seat 2 later plays the 9C for real: they become the friend and their 20 points are thrown out.
    s = playAs(s, '8S', 'AH');
    const real = play(s, 2, c('9C'));
    expect(eventsOf(real)).toEqual([{ type: 'played', seat: 2 }, { type: 'friend', seat: 2, call: 0 }]);
    expect(must(real)).toMatchObject({ friends: [2], piles: [0, 0, 0, 0] });
  });

  it('a "last" call is answered by the play that leaves no copy outside the dealer', () => {
    let s = must(closeDeclarations(dealAll(fresh())));
    s = must(bury(s, 0, c('2H 2C 2D 3S 4S 5S')));
    s = must(call(s, 0, [{ kind: k('AH'), together: 1, occurrence: 'last' }]));
    s = playAs(s, 'KS');
    expect(eventsOf(play(s, 1, c('AH')))).toEqual([{ type: 'played', seat: 1 }, { type: 'friend', seat: 1, call: 0 }]);
    expect(eventsOf(play(s, 1, c('3H')))).toEqual([{ type: 'played', seat: 1 }]);
  });

  it('the dealer\'s own copy of a called card never answers it', () => {
    let s = must(closeDeclarations(dealAll(fresh())));
    s = must(bury(s, 0, c('2H 2C 2D 3S 4S 5S')));
    s = must(call(s, 0, [{ kind: k('KS'), together: 1, occurrence: 1 }]));
    const lead = play(s, 0, c('KS'));
    expect(eventsOf(lead)).toEqual([{ type: 'played', seat: 0 }]);
    expect(must(lead)).toMatchObject({ friends: [], calls: [{ count: 0, friend: null, dealerHolds: true }] });
  });

  it('a throw that stands on the last trick multiplies the kitty points', () => {
    let s = dealAll(startRound({ math: m, levels: [2, 2, 2, 2], dealer: 0, deck: stackedDeck(
      ['AS KS QS JS 10S 9S 8S 7S 6S 5S 4S KC',
       'AH KH QH JH 10H 9H 8H 7H 6H 5H 4H 3H',
       'AC QC JC 10C 9C 8C 7C 6C 5C 4C 3C 3S',
       'AD KD QD JD 10D 9D 8D 7D 6D 5D 4D 3D'], '2H 2S 2C 2D SJ BJ') }));
    for (const seat of [0, 1, 2, 3]) s = must(pass(s, seat));                  // nobody declares: 2H is turned up
    expect(s).toMatchObject({ trump: 'H', dealer: 0 });
    s = must(bury(s, 0, c('KC 2S 2C 2D SJ BJ')));                               // 10 points buried; keeps 2H
    s = must(call(s, 0, [{ kind: k('AS'), together: 1, occurrence: 1 }]));     // the only AS is the dealer's: they play alone
    s = playAs(s, '4S', '3H', '3S', '5D');                                      // seat 1 trumps
    expect(s.piles).toEqual([0, 5, 0, 0]);
    s = playAs(s, '4H', '4C', '4D', '2H');                                      // the dealer's 2H is the highest trump
    expect(s).toMatchObject({ turn: 0, piles: [0, 5, 0, 0] });
    s = playAs(s, '5S', '5H', '5C', '10D');
    expect(s.piles).toEqual([0, 30, 0, 0]);
    for (const lead of ['6H', '7H', '8H', '9H', '10H', 'JH', 'QH']) {           // nobody else holds trump now
      s = must(play(s, 1, c(lead)));
      for (let i = 0; i < 3; i++) s = must(play(s, s.turn!, followFor(s)));
    }
    expect(s.hands.map(h => h.length)).toEqual([2, 2, 2, 2]);
    s = must(play(s, 1, c('AH KH')));
    expect(s.trick).toMatchObject({ failedThrow: null });
    expect(s.trick!.units).toHaveLength(2);
    s = must(play(s, 2, followFor(s)));
    s = must(play(s, 3, followFor(s)));
    const end = play(s, 0, followFor(s));
    expect(eventsOf(end).slice(-2)).toEqual([{ type: 'trickWon', seat: 1, points: 30 }, { type: 'roundEnd' }]);
    s = must(end);
    expect(s).toMatchObject({ phase: 'done', turn: null, trick: null, tricksPlayed: 11, friends: [], piles: [0, 90, 0, 0] });
    expect(s.result).toEqual({
      trickPoints: 90, kittyPoints: 10, multiplier: 2, kittyBonus: 20, attackerPoints: 110,
      dealerSideWins: false, gain: 3, winningSeats: [1, 2, 3], levelsAfter: [2, 5, 5, 5], passedA: [], nextDealer: 1,
    });
    expect(play(s, 1, [])).toEqual({ ok: false, error: 'wrong-phase' });
  });
});

describe('phases and seats', () => {
  const AH = [{ kind: k('AH'), together: 1, occurrence: 1 }];

  it('refuses every action outside its phase', () => {
    const dealing = fresh();
    expect(pass(dealing, 0)).toEqual({ ok: false, error: 'wrong-phase' });
    expect(closeDeclarations(dealing)).toEqual({ ok: false, error: 'wrong-phase' });
    expect(bury(dealing, 0, [])).toEqual({ ok: false, error: 'wrong-phase' });
    expect(call(dealing, 0, AH)).toEqual({ ok: false, error: 'wrong-phase' });
    expect(play(dealing, 0, [])).toEqual({ ok: false, error: 'wrong-phase' });

    const declaring = dealAll(fresh());
    expect(bury(declaring, 0, c('3S 4S 5S 6S 7S 8S'))).toEqual({ ok: false, error: 'wrong-phase' });
    expect(call(declaring, 0, AH)).toEqual({ ok: false, error: 'wrong-phase' });
    expect(play(declaring, 0, c('3S'))).toEqual({ ok: false, error: 'wrong-phase' });

    const burying = must(closeDeclarations(declaring));
    expect(declare(burying, 0, c('2S'))).toEqual({ ok: false, error: 'wrong-phase' });
    expect(pass(burying, 0)).toEqual({ ok: false, error: 'wrong-phase' });
    expect(closeDeclarations(burying)).toEqual({ ok: false, error: 'wrong-phase' });
    expect(call(burying, 0, AH)).toEqual({ ok: false, error: 'wrong-phase' });
    expect(play(burying, 0, c('3S'))).toEqual({ ok: false, error: 'wrong-phase' });

    const calling = must(bury(burying, 0, c('2H 2C 2D 3S 4S 5S')));
    expect(bury(calling, 0, c('6S 7S 8S 9S 10S JS'))).toEqual({ ok: false, error: 'wrong-phase' });
    expect(declare(calling, 0, c('2S'))).toEqual({ ok: false, error: 'wrong-phase' });
    expect(play(calling, 0, c('KS'))).toEqual({ ok: false, error: 'wrong-phase' });

    const playing = must(call(calling, 0, AH));
    expect(call(playing, 0, AH)).toEqual({ ok: false, error: 'wrong-phase' });
    expect(bury(playing, 0, c('6S 7S 8S 9S 10S JS'))).toEqual({ ok: false, error: 'wrong-phase' });
    expect(declare(playing, 0, c('2S'))).toEqual({ ok: false, error: 'wrong-phase' });
    expect(pass(playing, 0)).toEqual({ ok: false, error: 'wrong-phase' });
  });

  it('refuses seats that are not at the table', () => {
    const declaring = dealAll(fresh());
    expect(declare(declaring, 4, c('2S'))).toEqual({ ok: false, error: 'bad-seat' });
    expect(declare(fresh(), -1, [])).toEqual({ ok: false, error: 'bad-seat' });
    expect(pass(declaring, 1.5)).toEqual({ ok: false, error: 'bad-seat' });
    const burying = must(closeDeclarations(declaring));
    expect(bury(burying, 4, c('2H 2C 2D 3S 4S 5S'))).toEqual({ ok: false, error: 'bad-seat' });
    const calling = must(bury(burying, 0, c('2H 2C 2D 3S 4S 5S')));
    expect(call(calling, -1, AH)).toEqual({ ok: false, error: 'bad-seat' });
    const playing = must(call(calling, 0, AH));
    expect(play(playing, 4, c('KS'))).toEqual({ ok: false, error: 'bad-seat' });
    expect(play(playing, Number.NaN, c('KS'))).toEqual({ ok: false, error: 'bad-seat' });
  });

  it('no step mutates its input, and every state survives JSON', () => {
    const check = (s: RoundState, step: (s: RoundState) => Step | RoundState): RoundState => {
      const before = JSON.stringify(s);
      const out = step(s);
      expect(JSON.stringify(s)).toBe(before);
      const next = 'phase' in out ? out : must(out);
      expect(JSON.parse(JSON.stringify(next))).toEqual(next);
      return next;
    };
    let s = check(startRound({ math: m, levels: [2, 2, 2, 2], dealer: null,
      deck: stackedDeck(['2S KS QS JS 10S 9S 8S 7S 6S 5S 4S 3S', H[1]!, H[2]!, H[3]!], 'AS 2H 2C 2D SJ BJ') }), dealOne);
    s = check(s, (x) => declare(x, 0, c('2S')));
    s = dealAll(s);
    s = check(s, (x) => pass(x, 1));
    s = check(s, closeDeclarations);
    s = check(s, (x) => bury(x, 0, c('2H 2C 2D 3S 4S 5S')));
    s = check(s, (x) => call(x, 0, AH));
    s = check(s, (x) => play(x, 0, c('KS')));
    s = check(s, (x) => play(x, 1, c('AH')));
    s = check(s, (x) => play(x, 2, c('KC')));
    s = check(s, (x) => play(x, 3, c('KD')));
    expect(s.tricksPlayed).toBe(1);
  });
});

describe('src/engine/index.ts', () => {
  it('re-exports everything from every engine module', () => {
    const modules = [cardsModule, notationModule, tableModule, orderModule, unitsModule, throwModule, followModule,
      trickModule, declareModule, friendsModule, scoringModule, roundModule];
    const all = engine as unknown as Record<string, unknown>;
    for (const mod of modules) {
      for (const [name, value] of Object.entries(mod)) expect(all[name], name).toBe(value);
    }
  });
});

describe('review probes', () => {
  // A deck for any table where seat s is dealt prefixes[s] first and the kitty
  // starts with kittyText. All the text is parsed together, so repeats of a
  // kind get different decks; every other card fills in, in id order.
  const arranged = (math: TableMath, prefixes: string[], kittyText = ''): CardId[] => {
    const all = c([...prefixes, kittyText].join(' '));
    let at = 0;
    const per = prefixes.map((p) => {
      const len = p.trim() === '' ? 0 : p.trim().split(/\s+/).length;
      const ids = all.slice(at, at + len);
      at += len;
      return ids;
    });
    const kittyIds = all.slice(at);
    const used = new Set(all);
    const rest = buildDeck(math.decks).filter((id) => !used.has(id));
    const stock: CardId[] = [];
    for (let t = 0; t < math.hand; t++) {
      for (let seat = 0; seat < math.players; seat++) stock.push(per[seat]?.[t] ?? rest.shift()!);
    }
    return [...stock, ...kittyIds, ...rest];
  };

  it('play order wraps from the last seat back to seat 0', () => {
    let s = dealAll(startRound({ math: m, levels: [2, 2, 2, 2], dealer: 3, deck: stackedDeck(H, KITTY) }));
    s = must(closeDeclarations(s));                                             // 2S turned up: trump S, dealer 3
    expect(s).toMatchObject({ dealer: 3, trump: 'S' });
    s = must(bury(s, 3, c('3D 4D 6D 7D 8D 9D')));
    s = must(call(s, 3, [{ kind: k('AH'), together: 1, occurrence: 1 }]));
    expect(s.turn).toBe(3);
    expect(play(s, 0, c('3S'))).toEqual({ ok: false, error: 'not-your-turn' });
    s = must(play(s, 3, c('AD')));
    expect(s.turn).toBe(0);
    s = must(play(s, 0, c('3S')));                                              // void in diamonds: trumps
    expect(s.turn).toBe(1);
    s = must(play(s, 1, c('3H')));
    expect(s.turn).toBe(2);
    const last = play(s, 2, c('3C'));
    expect(eventsOf(last).at(-1)).toEqual({ type: 'trickWon', seat: 0, points: 0 });
    s = must(last);
    expect(s.lastTrick!.plays.map((p) => p.seat)).toEqual([3, 0, 1, 2]);
    expect(s).toMatchObject({ turn: 0, tricksPlayed: 1, trick: null });
  });

  it('level A: aces are the level cards, off-suit aces share a position and the first played wins', () => {
    let s = dealAll(startRound({ math: m, levels: [14, 3, 3, 3], dealer: 0, deck: stackedDeck(H, KITTY) }));
    expect(s.level).toBe(14);
    expect(declare(s, 0, c('3S'))).toEqual({ ok: false, error: 'not-level-or-joker' });   // 3 is the other seats' level, not the rank
    s = must(declare(s, 1, c('AH')));
    expect(declare(s, 0, c('AS'))).toEqual({ ok: false, error: 'not-stronger' });
    s = must(closeDeclarations(s));
    expect(s).toMatchObject({ dealer: 0, trump: 'H', level: 14, kittyRevealed: [] });
    expect(ctxOf(s)).toEqual(ctx(14, 'H'));
    s = must(bury(s, 0, c('2S 2H 2C 2D 3S 4S')));
    s = must(call(s, 0, [{ kind: k('KH'), together: 1, occurrence: 1 }]));
    s = must(play(s, 0, c('AS')));                                              // an off-suit level card: trump
    // Seat 1 plays the level card of the trump suit: it beats every off-suit ace.
    const high = playAs(s, 'AH');
    expect(play(high, 2, c('KC'))).toEqual({ ok: false, error: 'must-play-all' }); // AC is seat 2's only trump
    expect(playAs(high, 'AC', 'AD').lastTrick).toMatchObject({ winner: 1, points: 0 });
    // Seat 1 plays low: AS, AC and AD tie, and the ace played first wins.
    const low = playAs(s, '3H', 'AC', 'AD');
    expect(low.lastTrick).toMatchObject({ winner: 0, points: 0 });
    expect(low.turn).toBe(0);
  });

  it('no-trump: every level card shares one position and the one played first wins', () => {
    const m2 = tableMath(4, 2);
    const two = (suit: string, without = '') =>
      ['A', 'K', 'Q', 'J', '10', '9', '8', '7', '6', '5', '4', '3', '2'].filter(r => r !== without).flatMap(r => [r + suit, r + suit]).join(' ');
    let s = dealAll(startRound({ math: m2, levels: [2, 2, 2, 2], dealer: null,
      deck: stackedDeck([two('S'), two('H'), two('C'), two('D', '3') + ' SJ SJ'], '3D 3D BJ BJ') }));
    s = must(declare(s, 3, c('SJ SJ')));
    s = must(closeDeclarations(s));
    expect(s).toMatchObject({ dealer: 3, trump: 'NT', level: 2 });
    expect(ctxOf(s)).toEqual(ctx(2, 'NT'));
    s = must(bury(s, 3, c('4D 4D 6D 6D')));
    s = must(call(s, 3, [{ kind: k('AS'), together: 2, occurrence: 1 }]));
    s = must(play(s, 3, c('2D')));
    expect(play(s, 0, c('AS'))).toEqual({ ok: false, error: 'must-follow' });   // 2S 2S are seat 0's trump
    s = playAs(s, '2S', '2H', '2C');
    expect(s.lastTrick).toMatchObject({ winner: 3, points: 0 });
    expect(s.turn).toBe(3);
  });

  it('three decks: triples override pairs, jokers override level cards, big over small, and the last one deals', () => {
    const m3 = tableMath(4, 3);
    const deck = arranged(m3, ['2S 2S 2S', '2H 2H BJ BJ BJ', 'SJ SJ SJ', '2D 2D 2D']);
    let s = startRound({ math: m3, levels: [2, 2, 2, 2], dealer: null, deck });
    s = dealAll(s);
    expect(s.hands.map((h) => h.length)).toEqual([39, 39, 39, 39]);
    s = must(declare(s, 0, c('2S')));
    s = must(declare(s, 1, c('2H 2H')));
    s = must(declare(s, 2, c('SJ SJ')));
    expect(declare(s, 3, c('2D 2D'))).toEqual({ ok: false, error: 'not-stronger' });
    s = must(declare(s, 3, c('2D 2D 2D')));
    expect(declare(s, 0, c('2S 2S 2S'))).toEqual({ ok: false, error: 'not-stronger' });
    s = must(declare(s, 2, c('SJ SJ SJ')));
    s = must(declare(s, 1, c('BJ BJ BJ')));
    expect(declare(s, 1, c('2H 2H'))).toEqual({ ok: false, error: 'cannot-switch' });
    expect(ctxOf(s)).toEqual(ctx(2, 'NT'));
    const closed = closeDeclarations(s);
    expect(eventsOf(closed)).toEqual([{ type: 'trumpFixed', trump: 'NT', dealer: 1, flipped: false }]);
    expect(must(closed).hands[1]).toHaveLength(45);
  });

  it('the kitty scores nothing when a friend revealed in the last trick wins it', () => {
    let s = dealAll(startRound({ math: m, levels: [2, 2, 2, 2], dealer: 0, deck: stackedDeck(
      ['AS KS QS JS 10S 9S 8S 7S 6S 5S 4S KC',
       'AH KH QH JH 10H 9H 8H 7H 6H 5H 4H 3H',
       'AC QC JC 10C 9C 8C 7C 6C 5C 4C 3C 3S',
       'AD KD QD JD 10D 9D 8D 7D 6D 5D 4D 3D'], '2H 2S 2C 2D SJ BJ') }));
    for (const seat of [0, 1, 2, 3]) s = must(pass(s, seat));                  // 2H turned up: trump H
    s = must(bury(s, 0, c('KC 2S 2C 2D SJ BJ')));                               // 10 points buried
    s = must(call(s, 0, [{ kind: k('AH'), together: 1, occurrence: 1 }]));
    s = playAs(s, '4S', '3H', '3S', '5D');
    s = playAs(s, '4H', '4C', '4D', '2H');
    s = playAs(s, '5S', '5H', '5C', '10D');
    expect(s).toMatchObject({ turn: 1, piles: [0, 30, 0, 0] });
    for (const lead of ['6H', '7H', '8H', '9H', '10H', 'JH', 'QH', 'KH']) {
      s = must(play(s, 1, c(lead)));
      for (let i = 0; i < 3; i++) s = must(play(s, s.turn!, followFor(s)));
    }
    expect(s.hands.map((h) => h.length)).toEqual([1, 1, 1, 1]);
    expect(s.piles[1]).toBeGreaterThan(30);
    s = must(play(s, 1, c('AH')));                                              // the friend is revealed in the last trick
    expect(s).toMatchObject({ friends: [1], piles: [0, 0, 0, 0] });
    for (let i = 0; i < 3; i++) s = must(play(s, s.turn!, followFor(s)));
    expect(s).toMatchObject({ phase: 'done', tricksPlayed: 12, piles: [0, 0, 0, 0] });
    expect(s.lastTrick!.winner).toBe(1);
    expect(s.result).toEqual({
      trickPoints: 0, kittyPoints: 10, multiplier: 1, kittyBonus: 0, attackerPoints: 0,
      dealerSideWins: true, gain: 3, winningSeats: [0, 1], levelsAfter: [5, 5, 2, 2], passedA: [], nextDealer: 1,
    });
  });

  it('a friend revealed in a trick an attacker wins: the attacker takes the points, the friend\'s pile is thrown out', () => {
    let s = ready(
      ['AS KS QS JS 10S 9S 8S 7S 3C 5C 3H 3D',
       'AH KH QH JH 10H 9H 8H 7H 6H 5H 4H 6S',
       'AC KC QC JC 10C 9C 8C 7C 6C 4C 4D 5S',
       'AD KD QD JD 10D 9D 8D 7D 6D 5D 4S 3S'],
      KITTY, '2S 2H 2C 2D SJ BJ', 'KC');
    expect(s.trump).toBe('S');
    s = playAs(s, '3C', '4H', 'AC', '5D');                                      // seat 2 wins 5 as an attacker
    expect(s).toMatchObject({ turn: 2, piles: [0, 0, 5, 0] });
    const lead = play(s, 2, c('KC'));                                           // the called card, led
    expect(eventsOf(lead)).toEqual([{ type: 'played', seat: 2 }, { type: 'friend', seat: 2, call: 0 }]);
    s = must(lead);
    expect(s.piles).toEqual([0, 0, 0, 0]);
    s = playAs(s, '4S', '5C', '5H');                                            // seat 3 trumps
    expect(s.lastTrick).toMatchObject({ winner: 3, points: 20 });
    expect(s).toMatchObject({ turn: 3, friends: [2], piles: [0, 0, 0, 20] });
    expect(caught(s)).toBe(20);
  });

  it('six players, two calls: one play answers only the earlier call, and the other call gains nothing', () => {
    const m6 = tableMath(6, 1);
    expect(m6).toMatchObject({ kitty: 6, hand: 8, friends: 2 });
    let s = dealAll(startRound({ math: m6, levels: [2, 2, 2, 2, 2, 2], dealer: 0, deck: stackedDeck(
      ['AS KS QS JS 10S 9S 8S 7S',
       '6S 5S 4S 3S 3C 4C 5C 6C',
       'AH KH QH JH 10H 9H 8H 7H',
       'AC KC QC JC 10C 9C 8C 7C',
       'AD KD QD JD 10D 9D 8D 7D',
       '6H 5H 4H 3H 6D 5D 4D 3D'], '2D 2S 2H 2C SJ BJ') }));
    s = must(closeDeclarations(s));
    expect(s).toMatchObject({ dealer: 0, trump: 'D' });
    s = must(bury(s, 0, c('2S 2H 2C SJ BJ 2D')));
    s = must(call(s, 0, [{ kind: k('KH'), together: 1, occurrence: 1 }, { kind: k('AH'), together: 1, occurrence: 1 }]));
    s = must(play(s, 0, c('AS KS')));                                           // a throw that stands
    expect(s.trick).toMatchObject({ failedThrow: null });
    s = playAs(s, '6S 5S');
    const both = play(s, 2, c('AH KH'));                                        // holds both called cards
    expect(eventsOf(both)).toEqual([{ type: 'played', seat: 2 }, { type: 'friend', seat: 2, call: 0 }]);
    s = must(both);
    expect(s.calls[1]).toMatchObject({ count: 0, friend: null });
    s = playAs(s, '7C 8C', '7D 8D', '3H 4H');                                   // seat 4 trumps; seat 5 ends the trick
    expect(s.lastTrick).toMatchObject({ winner: 4, points: 25 });
    expect(s.lastTrick!.plays.map((p) => p.seat)).toEqual([0, 1, 2, 3, 4, 5]);
    expect(s).toMatchObject({ turn: 4, friends: [2], piles: [0, 0, 0, 0, 25, 0] });
  });

  it('random rounds at many table sizes keep every card and every point, with throws and declarations', () => {
    const tables: [number, number][] = [[4, 1], [4, 2], [5, 2], [5, 3], [6, 3], [7, 3], [8, 4], [10, 5]];
    let failedThrows = 0;
    let standingThrows = 0;
    let friendsSeen = 0;
    let noTrump = 0;
    for (const [n, d] of tables) {
      const math = tableMath(n, d);
      for (let seed = 1; seed <= 5; seed++) {
        const rnd = seeded(seed * 7919 + n * 131 + d);
        const firstRound = seed === 1;
        const levels = Array.from({ length: n }, () => (firstRound ? 2 : 2 + Math.floor(rnd() * 13)));
        let s = startRound({ math, levels, dealer: firstRound ? null : Math.floor(rnd() * n), deck: shuffle(buildDeck(d), rnd) });
        const tryDeclare = () => {
          const seat = Math.floor(rnd() * n);
          const options = declareOptions(s.declarations.at(-1) ?? null, seat, s.hands[seat]!, s.level);
          if (options.length === 0 || rnd() < 0.7) return;
          const o = options[Math.floor(rnd() * options.length)]!;
          s = must(declare(s, seat, s.hands[seat]!.filter((id) => kindOf(id) === o.kind).slice(0, o.count)));
        };
        while (s.phase === 'dealing') { s = dealOne(s); tryDeclare(); }
        tryDeclare();
        for (let seat = 0; seat < n; seat++) s = must(pass(s, seat));
        expect(s.phase).toBe('burying');
        const dealer = s.dealer!;
        if (s.trump === 'NT') noTrump++;
        const x = ctxOf(s);
        s = must(bury(s, dealer, shuffle(s.hands[dealer]!, rnd).slice(0, math.kitty)));
        const calls: Call[] = [];
        while (calls.length < math.friends) {
          const others = s.hands.filter((_, seat) => seat !== dealer);
          const hand = others[Math.floor(rnd() * others.length)]!;
          const kind = kindOf(hand[Math.floor(rnd() * hand.length)]!);
          const together = 1 + Math.floor(rnd() * Math.min(2, d));
          const occurrence: number | 'last' = together === 1 && rnd() < 0.3 ? 'last' : 1 + Math.floor(rnd() * Math.floor(d / together));
          if (!calls.some((q) => q.kind === kind && q.together === together && q.occurrence === occurrence)) calls.push({ kind, together, occurrence });
        }
        s = must(call(s, dealer, calls));

        let dealerSide = 0;
        let thrownOut = 0;
        const inTricks: CardId[] = [];
        while (s.phase === 'playing') {
          const seat = s.turn!;
          const hand = s.hands[seat]!;
          let cards: CardId[];
          if (s.trick === null) {
            if (rnd() < 0.5) {
              const units = candidateUnits(hand, x);
              cards = units[Math.floor(rnd() * units.length)]!.cards;
            } else {
              const group = groupOf(kindOf(hand[Math.floor(rnd() * hand.length)]!), x);
              const inGroup = shuffle(cardsInGroup(hand, group, x), rnd);
              cards = inGroup.slice(0, 1 + Math.floor(rnd() * Math.min(5, inGroup.length)));
            }
          } else {
            cards = someLegalFollow(s.trick.units, hand, x);
          }
          const before = JSON.stringify(s);
          const step = play(s, seat, cards);
          expect(JSON.stringify(s)).toBe(before);
          const next = must(step);
          expect(new Set(next.hands.map((h) => h.length)).size).toBeLessThanOrEqual(2);
          if (s.trick === null) {
            const t = next.trick!;
            if (t.failedThrow !== null) {
              failedThrows++;
              expect(t.failedThrow.attempted).toEqual(cards);
              expect(t.plays[0]!.cards).toEqual(t.failedThrow.forced);
              expect(next.hands[seat]!.length).toBe(hand.length - t.failedThrow.forced.length);
              expect(t.failedThrow.beatenBy).not.toBe(seat);
            } else {
              if (t.units.length > 1) standingThrows++;
              expect(t.plays[0]!.cards).toEqual(cards);
            }
          }
          for (const e of eventsOf(step)) {
            if (e.type === 'friend') { thrownOut += s.piles[e.seat]!; friendsSeen++; }
            if (e.type === 'trickWon') {
              const lt = next.lastTrick!;
              expect(lt.plays.map((p) => p.seat)).toEqual(Array.from({ length: n }, (_, i) => (lt.leadSeat + i) % n));
              expect(lt.plays.every((p) => p.cards.length === lt.plays[0]!.cards.length)).toBe(true);
              expect(lt.points).toBe(pointsOf(lt.plays.flatMap((p) => p.cards)));
              if (isDealerSide(next, e.seat)) dealerSide += e.points;
              inTricks.push(...lt.plays.flatMap((p) => p.cards));
            }
          }
          s = next;
        }

        expect(s.hands.every((h) => h.length === 0)).toBe(true);
        expect([...inTricks, ...s.kitty].sort((a, b) => a - b)).toEqual(buildDeck(d));
        const piles = s.piles.reduce((a, b) => a + b, 0);
        expect(piles + dealerSide + thrownOut + pointsOf(s.kitty)).toBe(math.totalPoints);
        expect(s.result).toEqual(scoreRound({
          math, levels: s.levels, dealer, friends: s.friends, piles: s.piles, kitty: s.kitty,
          lastTrickWinner: s.lastTrick!.winner, lastLeadCount: s.lastTrick!.plays[0]!.cards.length,
        }));
        expect(new Set(s.friends).size).toBe(s.friends.length);
        expect(s.friends).not.toContain(dealer);
        expect(s.friends.length).toBeLessThanOrEqual(math.friends);
        for (const f of s.friends) expect(s.piles[f]).toBe(0);
        expect(s.calls.filter((q) => q.friend !== null).map((q) => q.friend).sort()).toEqual([...s.friends].sort());
        expect(JSON.parse(JSON.stringify(s))).toEqual(s);
      }
    }
    expect(failedThrows).toBeGreaterThan(0);
    expect(standingThrows).toBeGreaterThan(0);
    expect(friendsSeen).toBeGreaterThan(0);
    expect(noTrump).toBeGreaterThan(0);
  }, 60000);
});
