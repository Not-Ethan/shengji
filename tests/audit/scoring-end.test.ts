// Rules audit probes: docs/rules.md section 11 (11.1 the kitty, 11.2 the
// attackers' total, 11.3 result and level changes, 11.4 next dealer) and
// section 12 (winning the game), with section 4 (passing A).
//
// Every probe calls what the app really uses: scoreRound and the round state
// machine through src/engine/index.ts, and the room (applyIntent / buildView).
// Whole rounds are played from a real deal: a generator stacks the deck so the
// dealer holds the top plain spades, throws all but the last lead in the first
// trick (nobody else can beat it), and leads the chosen last unit to the last
// trick, where one chosen follower may trump it.

import { describe, expect, it } from 'vitest';
import {
  allowedDecks, bury, call, cardId, closeDeclarations, declare, formatCards, kindOf, parseKind, play, pointsOf,
  rankOfKind, scoreRound, startRound, suitOfKind, tableMath,
} from '../../src/engine/index';
import type { Call, CardId, RoundResult, RoundState, Step, TableMath } from '../../src/engine/index';
import { applyIntent } from '../../src/room/room';
import type { RoomState } from '../../src/room/types';
import { buildView } from '../../src/room/view';
import { c, dealAll, k, stackedDeck } from '../helpers';
import { act, connAt, env, lobbyOf, must as mustRoom } from '../room/helpers';

const must = (s: Step): RoundState => {
  if (!s.ok) throw new Error(s.error);
  return s.state;
};

const RANKS = ['2', '3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K', 'A'];
const tok = (rank: number, suit: string) => RANKS[rank - 2] + suit;
const tokens = (text: string) => (text.trim() === '' ? [] : text.trim().split(/\s+/));
const without = (from: readonly CardId[], remove: readonly CardId[]) => {
  const gone = new Set(remove);
  return from.filter((id) => !gone.has(id));
};

// The ids in this hand for these tokens (each id used once).
function pickFrom(hand: readonly CardId[], text: string): CardId[] {
  const out: CardId[] = [];
  for (const t of tokens(text)) {
    const id = hand.find((x) => kindOf(x) === parseKind(t) && !out.includes(x));
    if (id === undefined) throw new Error(`pickFrom: ${t} is not in the hand`);
    out.push(id);
  }
  return out;
}

// ---------------------------------------------------------------------------
// The rule text of 11.3 / 11.4 / section 4, written out independently, used
// only by the sweeps (every fixed scenario below has hand-computed numbers).

function bandOf(p: number, t: number, s: number): { dealerSideWins: boolean; gain: number } {
  if (p < t) return { dealerSideWins: true, gain: p === 0 ? 3 : p < s ? 2 : 1 };
  return { dealerSideWins: false, gain: Math.floor((p - t) / s) };
}

// ---------------------------------------------------------------------------
// The whole-round generator.

interface Scenario {
  n: number;
  d: number;
  dealer: number;
  levels: number[];
  declare: { seat: number; text: string }; // the declaration that fixes the trump (a later round: the dealer stays)
  last: string; // the dealer's lead to the last trick (top plain spades)
  kitty: string; // the K cards dealt to the kitty; the dealer buries exactly these again
  holds?: Record<number, string>; // cards placed in a follower's hand (played to the first trick)
  keep?: Record<number, string>; // a follower's cards for the last trick
  calls: { text: string; together?: number; occurrence?: number | 'last' }[];
  firstRound?: boolean; // the round starts without a dealer: the declarer (who must be `dealer`) becomes the dealer
  dealerHolds?: string; // non-spade cards dealt to the dealer (for example the card it declares with)
  bury?: string; // what the dealer buries, if not the kitty as dealt
}

interface Built {
  math: TableMath;
  deck: CardId[];
  hands: CardId[][];
  kittyIds: CardId[];
  lastIds: CardId[];
  keeps: CardId[][];
  trump: string;
  calls: Call[];
}

function buildScenario(sc: Scenario): Built {
  const math = tableMath(sc.n, sc.d);
  const L = sc.levels[sc.dealer];
  const trump = suitOfKind(parseKind(tokens(sc.declare.text)[0])) ?? 'NT';
  const pool = new Map<number, CardId[]>();
  for (let kind = 0; kind < 54; kind++) pool.set(kind, Array.from({ length: sc.d }, (_, deck) => cardId(kind, deck)));
  const take = (text: string): CardId[] =>
    tokens(text).map((t) => {
      const ids = pool.get(parseKind(t))!;
      if (ids.length === 0) throw new Error(`scenario: no copy of ${t} left`);
      return ids.shift()!;
    });

  const lastIds = take(sc.last);
  const dealerHand = [...lastIds, ...take(sc.dealerHolds ?? '')];
  const kittyIds = take(sc.kitty);
  if (kittyIds.length !== math.kitty) throw new Error(`scenario: the kitty must have ${math.kitty} cards, got ${kittyIds.length}`);
  for (let rank = 14; rank >= 2 && dealerHand.length < math.hand; rank--) {
    if (rank === L) continue;
    const ids = pool.get(parseKind(tok(rank, 'S')))!;
    while (ids.length > 0 && dealerHand.length < math.hand) dealerHand.push(ids.shift()!);
  }
  if (dealerHand.length !== math.hand) throw new Error('scenario: not enough plain spades for the dealer');

  const followers = Array.from({ length: sc.n }, (_, i) => (sc.dealer + i) % sc.n).slice(1);
  const hands: CardId[][] = Array.from({ length: sc.n }, () => []);
  hands[sc.dealer] = dealerHand;
  const keeps: CardId[][] = Array.from({ length: sc.n }, () => []);
  const calledKinds = new Set(sc.calls.map((x) => parseKind(x.text)));
  for (const seat of followers) {
    hands[seat].push(...take(sc.holds?.[seat] ?? ''));
    if (sc.keep?.[seat] !== undefined) {
      keeps[seat] = take(sc.keep[seat]);
      hands[seat].push(...keeps[seat]);
    }
  }
  // A plain card that can never trump: not a spade, not trump, not a level card, not called.
  const quiet = (id: CardId) => {
    const kind = kindOf(id);
    const suit = suitOfKind(kind);
    return suit !== null && suit !== 'S' && suit !== trump && rankOfKind(kind) !== L && !calledKinds.has(kind);
  };
  const quietZero = (id: CardId) => quiet(id) && pointsOf([id]) === 0;
  const nonTrump = (id: CardId) => {
    const suit = suitOfKind(kindOf(id));
    return suit !== null && suit !== trump && rankOfKind(kindOf(id)) !== L;
  };
  const lowSpade = (id: CardId) => suitOfKind(kindOf(id)) === 'S' && rankOfKind(kindOf(id)) !== L;
  const rest = () => [...pool.values()].flat().sort((a, b) => kindOf(a) - kindOf(b) || a - b);
  const grab = (...preds: ((id: CardId) => boolean)[]): CardId => {
    for (const pred of preds) {
      const id = rest().find(pred);
      if (id === undefined) continue;
      pool.get(kindOf(id))!.splice(pool.get(kindOf(id))!.indexOf(id), 1);
      return id;
    }
    throw new Error('scenario: ran out of harmless cards');
  };
  const w = lastIds.length;
  const noFirstTrick = math.hand === w;
  // Every follower's last-trick play that was not given holds a card that is not trump, so it cannot win.
  for (const seat of followers) {
    if (sc.keep?.[seat] !== undefined) continue;
    if (!noFirstTrick) {
      for (let i = 0; i < w; i++) keeps[seat].push(grab(quietZero, quiet));
      hands[seat].push(...keeps[seat]);
    } else if (!hands[seat].some((id) => quiet(id) || lowSpade(id))) {
      hands[seat].push(grab(quietZero, quiet, lowSpade));
    }
  }
  // One quiet card in every follower's first-trick play, so no first-trick play is all trump.
  if (!noFirstTrick) {
    for (const seat of followers) {
      if (hands[seat].length < math.hand && !without(hands[seat], keeps[seat]).some(nonTrump)) hands[seat].push(grab(quietZero, quiet, lowSpade));
    }
  }
  // Everything else, round robin.
  let i = 0;
  for (const id of rest()) {
    for (let tries = 0; tries < followers.length; tries++) {
      const seat = followers[i % followers.length];
      i++;
      if (hands[seat].length < math.hand) {
        hands[seat].push(id);
        break;
      }
    }
  }
  for (const seat of followers) if (hands[seat].length !== math.hand) throw new Error(`scenario: seat ${seat} has ${hands[seat].length} cards`);
  if (noFirstTrick) for (const seat of followers) keeps[seat] = hands[seat].slice();
  for (const seat of followers) if (keeps[seat].length !== w) throw new Error(`scenario: seat ${seat} keeps ${keeps[seat].length} cards`);

  const stock: CardId[] = [];
  for (let t = 0; t < math.hand; t++) for (let seat = 0; seat < sc.n; seat++) stock.push(hands[seat][t]);
  const calls: Call[] = sc.calls.map((x) => ({ kind: parseKind(x.text), together: x.together ?? 1, occurrence: x.occurrence ?? 1 }));
  return { math, deck: [...stock, ...kittyIds], hands, kittyIds, lastIds, keeps, trump, calls };
}

// Plays the scenario's round. With `stopBeforeLast`, stops before the last
// play of the last trick and returns that play too.
function runScenario(sc: Scenario, opts: { stopBeforeLast?: boolean } = {}) {
  const b = buildScenario(sc);
  let s = dealAll(startRound({ math: b.math, levels: sc.levels, dealer: sc.firstRound ? null : sc.dealer, deck: b.deck }));
  const dKinds = tokens(sc.declare.text).map(parseKind);
  const dIds: CardId[] = [];
  for (const kind of dKinds) dIds.push(s.hands[sc.declare.seat].find((id) => kindOf(id) === kind && !dIds.includes(id))!);
  s = must(declare(s, sc.declare.seat, dIds));
  s = must(closeDeclarations(s));
  expect(s.dealer).toBe(sc.dealer);
  expect(s.trump).toBe(b.trump);
  const buried = sc.bury !== undefined ? pickFrom(s.hands[sc.dealer], sc.bury) : b.kittyIds;
  s = must(bury(s, sc.dealer, buried));
  s = must(call(s, sc.dealer, b.calls));
  const order = Array.from({ length: sc.n }, (_, i) => (sc.dealer + i) % sc.n);
  if (b.math.hand > b.lastIds.length) {
    s = must(play(s, sc.dealer, without(s.hands[sc.dealer], b.lastIds)));
    for (const seat of order.slice(1)) s = must(play(s, seat, without(b.hands[seat], b.keeps[seat])));
    expect(s.lastTrick!.winner).toBe(sc.dealer);
    expect(s.turn).toBe(sc.dealer);
  }
  s = must(play(s, sc.dealer, b.lastIds));
  const followers = order.slice(1);
  const lastFollower = followers[followers.length - 1];
  for (const seat of followers) {
    if (opts.stopBeforeLast && seat === lastFollower) return { state: s, built: b, finalPlay: { seat, cards: b.keeps[seat] } };
    s = must(play(s, seat, b.keeps[seat]));
  }
  expect(s.phase).toBe('done');
  return { state: s, built: b, finalPlay: null };
}

const resultOf = (sc: Scenario): RoundResult => runScenario(sc).state.result!;


// ---------------------------------------------------------------------------

describe('§11.1 the kitty, through whole rounds', () => {
  it('§11.1 a pair led to the last trick and trumped by an attacker: the buried points ×2 go to the attackers (2 decks, 4 players, level 9, friend found mid-round)', () => {
    const m = tableMath(4, 2);
    const two = (suit: string) => RANKS.slice().reverse().flatMap((r) => [r + suit, r + suit]).join(' ');
    let s = dealAll(startRound({ math: m, levels: [9, 5, 7, 3], dealer: 0, deck: stackedDeck([two('S'), two('H'), two('C'), two('D')], 'SJ SJ BJ BJ') }));
    s = must(declare(s, 1, c('9H')));
    s = must(closeDeclarations(s));
    expect(s).toMatchObject({ dealer: 0, trump: 'H', level: 9 });
    s = must(bury(s, 0, c('KS KS 5S 5S')));                         // 30 points buried
    s = must(call(s, 0, [{ kind: k('5C'), together: 1, occurrence: 1 }]));
    const t = (...plays: string[]) => { for (const p of plays) s = must(play(s, s.turn!, pickFrom(s.hands[s.turn!], p))); };
    t('BJ BJ', '2H 2H', '9C 9C', '9D 9D');
    t('SJ SJ', '3H 3H', '2C 2C', '2D 2D');
    t('9S 9S', '4H 4H', '3C 3C', '3D 3D');
    const leads = ['AS AS', 'QS QS', 'JS JS', '8S 8S', '7S 7S', '6S 6S', '4S 4S', '3S 3S', '2S 2S'];
    const h1 = ['5H 6H', '5H 6H', '7H 8H', '7H 8H', '9H 10H', '9H 10H', 'JH QH', 'JH AH', 'QH AH'];
    const r2 = ['4C 4C', '5C 5C', '6C 6C', '7C 7C', '8C 8C', '10C 10C', 'JC JC', 'QC QC', 'AC AC'];
    const r3 = ['4D 4D', '5D 5D', '6D 6D', '7D 7D', '8D 8D', '10D 10D', 'JD JD', 'QD QD', 'AD AD'];
    leads.forEach((lead, i) => t(lead, h1[i], r2[i], r3[i]));
    expect(s).toMatchObject({ friends: [2], piles: [0, 0, 0, 0], turn: 0, tricksPlayed: 12 });
    t('10S 10S', 'KH KH', 'KC KC', 'KD KD');
    expect(s.lastTrick).toMatchObject({ winner: 1, points: 80 });
    expect(s.phase).toBe('done');
    expect(s.result).toEqual({
      trickPoints: 80, kittyPoints: 30, multiplier: 2, kittyBonus: 60, attackerPoints: 140,
      dealerSideWins: false, gain: 1, winningSeats: [1, 3], levelsAfter: [9, 6, 7, 4], passedA: [], nextDealer: 1,
    });
  });

  // Six players, three decks, level K (a point card is the level rank), trump hearts.
  const sixThree = (over: Partial<Scenario> = {}): Scenario => ({
    n: 6, d: 3, dealer: 5, levels: [3, 7, 12, 2, 9, 13],
    declare: { seat: 2, text: 'KH' },
    last: 'AS AS AS QS QS QS',                                      // a tractor of triples across the level rank K
    kitty: 'KC KD 10C 10D 5C 5D',                                   // 50 points; the Ks are level cards and still score
    holds: { 2: 'KH', 3: '9D 9D 9D' },
    keep: { 0: 'AH AH AH QH QH QH' },                               // a trump tractor of triples
    calls: [{ text: '9D' }, { text: 'AS' }],                        // seat 3 answers the first; the second is never answered
    ...over,
  });

  it('§11.1 a tractor of triples led to the last trick (6 cards) and trumped by an attacker: kitty ×6 (3 decks, level K inside the tractor, dealer in the last seat)', () => {
    expect(resultOf(sixThree())).toEqual({
      trickPoints: 0, kittyPoints: 50, multiplier: 6, kittyBonus: 300, attackerPoints: 300,
      dealerSideWins: false, gain: 3, winningSeats: [0, 1, 2, 4], levelsAfter: [6, 10, 14, 2, 12, 13], passedA: [2], nextDealer: 0,
    });
  });

  it('§11.1 the same last trick won by the friend: the kitty scores nothing, P = 0, the dealer\'s side gains 3', () => {
    const r = resultOf(sixThree({ keep: { 3: 'AH AH AH QH QH QH' } }));
    expect(r).toEqual({
      trickPoints: 0, kittyPoints: 50, multiplier: 6, kittyBonus: 0, attackerPoints: 0,
      dealerSideWins: true, gain: 3, winningSeats: [3, 5], levelsAfter: [3, 7, 12, 5, 9, 14], passedA: [5], nextDealer: 3,
    });
  });

  it('§11.1 the same last trick won by the dealer (nobody trumps): the kitty scores nothing', () => {
    const r = resultOf(sixThree({ keep: {} }));
    expect(r).toMatchObject({ kittyPoints: 50, multiplier: 6, kittyBonus: 0, attackerPoints: 0, dealerSideWins: true, gain: 3 });
  });

  it('§11.1 / §10.3 a friend revealed in the last trick, which an attacker wins: the attackers still get the kitty', () => {
    const { state } = runScenario(sixThree({ holds: { 2: 'KH' }, keep: { 0: 'AH AH AH QH QH QH', 3: '9D 9D 9D 4D 4D 4D' } }));
    expect(state.friends).toEqual([3]);
    expect(state.lastTrick!.winner).toBe(0);
    expect(state.result).toMatchObject({ kittyBonus: 300, attackerPoints: 300, dealerSideWins: false, gain: 3, winningSeats: [0, 1, 2, 4], nextDealer: 0 });
  });

  it('§11.1 eight decks, sixteen players: a set of eight led to the last trick and trumped by eight small jokers: kitty ×8 (no-trump, level 2)', () => {
    const r = resultOf({
      n: 16, d: 8, dealer: 15, levels: [14, 13, 12, 11, 10, 9, 8, 7, 6, 5, 4, 3, 2, 2, 2, 2],
      declare: { seat: 4, text: 'BJ BJ' },
      last: 'AS AS AS AS AS AS AS AS',
      kitty: 'KC KC KC KC KC KC KC KC 10C 10C 10C 10C 10C 10C 10C 10C',  // 160 points
      holds: { 3: '9D 9D 9D 9D 9D 9D 9D 9D', 4: 'BJ BJ', 7: '9H 9H 9H 9H 9H 9H 9H 9H', 11: '8D 8D 8D 8D 8D 8D 8D 8D' },
      keep: { 0: 'SJ SJ SJ SJ SJ SJ SJ SJ' },
      calls: [{ text: '9D' }, { text: '9H' }, { text: '8D' }, { text: 'AS' }, { text: 'AS', occurrence: 2 }, { text: 'AS', occurrence: 3 }, { text: 'AS', occurrence: 4 }],
    });
    expect(r).toEqual({
      trickPoints: 0, kittyPoints: 160, multiplier: 8, kittyBonus: 1280, attackerPoints: 1280,
      dealerSideWins: false, gain: 6,
      winningSeats: [0, 1, 2, 4, 5, 6, 8, 9, 10, 12, 13, 14],
      levelsAfter: [14, 14, 14, 11, 14, 14, 14, 7, 12, 11, 10, 3, 8, 8, 8, 2],
      passedA: [0, 1, 2, 4, 5], nextDealer: 0,
    });
  });

  it('§11.1 eight decks: the same set of eight won by the dealer scores nothing; the deal goes to the first friend after the dealer', () => {
    const r = resultOf({
      n: 16, d: 8, dealer: 15, levels: [14, 13, 12, 11, 10, 9, 8, 7, 6, 5, 4, 3, 2, 2, 2, 2],
      declare: { seat: 4, text: 'BJ BJ' },
      last: 'AS AS AS AS AS AS AS AS',
      kitty: 'KC KC KC KC KC KC KC KC 10C 10C 10C 10C 10C 10C 10C 10C',
      holds: { 3: '9D 9D 9D 9D 9D 9D 9D 9D', 4: 'BJ BJ', 7: '9H 9H 9H 9H 9H 9H 9H 9H', 11: '8D 8D 8D 8D 8D 8D 8D 8D' },
      calls: [{ text: '9D' }, { text: '9H' }, { text: '8D' }, { text: 'AS' }, { text: 'AS', occurrence: 2 }, { text: 'AS', occurrence: 3 }, { text: 'AS', occurrence: 4 }],
    });
    expect(r).toEqual({
      trickPoints: 0, kittyPoints: 160, multiplier: 8, kittyBonus: 0, attackerPoints: 0,
      dealerSideWins: true, gain: 3, winningSeats: [3, 7, 11, 15],
      levelsAfter: [14, 13, 12, 14, 10, 9, 8, 10, 6, 5, 4, 6, 2, 2, 2, 5],
      passedA: [], nextDealer: 3,
    });
  });

  // Four players, one deck, level A: the dealer (seat 4) holds all twelve plain spades.
  const fourOne = (over: Partial<Scenario> = {}): Scenario => ({
    n: 4, d: 1, dealer: 3, levels: [5, 9, 13, 14],
    declare: { seat: 1, text: 'AH' },
    last: 'KS QS',                                                  // a throw of two singles
    kitty: '10C 10D 5C 5D KC KD',                                   // 50 points
    holds: { 1: 'AH' },
    keep: { 0: 'KH QH' },
    calls: [{ text: 'KS' }],                                        // only the dealer holds it: never answered
    ...over,
  });

  it('§11.1 a throw of two singles led to the last trick and trumped: kitty ×2 (one deck, level A, the dealer alone)', () => {
    expect(resultOf(fourOne())).toEqual({
      trickPoints: 20, kittyPoints: 50, multiplier: 2, kittyBonus: 100, attackerPoints: 120,
      dealerSideWins: false, gain: 4, winningSeats: [0, 1, 2], levelsAfter: [9, 13, 14, 14], passedA: [2], nextDealer: 0,
    });
  });

  it('§11.3 P = 0 although an attacker won the last trick (no points anywhere): the dealer alone gains 3, passes A and deals again', () => {
    const r = resultOf(fourOne({ last: 'QS JS', keep: { 0: 'QH JH' }, kitty: '2C 3C 4C 2D 3D 4D' }));
    expect(r).toEqual({
      trickPoints: 0, kittyPoints: 0, multiplier: 2, kittyBonus: 0, attackerPoints: 0,
      dealerSideWins: true, gain: 3, winningSeats: [3], levelsAfter: [5, 9, 13, 14], passedA: [3], nextDealer: 3,
    });
  });

  it('§11.3 P = T exactly from the kitty bonus alone: the attackers win with no level change and take the deal', () => {
    const r = resultOf(fourOne({ last: 'QS JS', keep: { 0: 'QH JH' }, kitty: '10C 5C 5D 2C 3C 4C' }));   // 20 × 2 = 40 = T
    expect(r).toMatchObject({ kittyBonus: 40, attackerPoints: 40, dealerSideWins: false, gain: 0, winningSeats: [0, 1, 2], levelsAfter: [5, 9, 13, 14], passedA: [], nextDealer: 0 });
  });

  it('§11.3 P = T − 10 from the kitty bonus: the dealer\'s side gains 1', () => {
    const r = resultOf(fourOne({ last: 'QS JS', keep: { 0: 'QH JH' }, kitty: '10C 5C 2D 2C 3C 4C' }));    // 15 × 2 = 30
    expect(r).toMatchObject({ kittyBonus: 30, attackerPoints: 30, dealerSideWins: true, gain: 1, winningSeats: [3], passedA: [3], nextDealer: 3 });
  });

  // Five players, two decks, level 10 (a point card is the level rank), trump clubs.
  const fiveTwo = (over: Partial<Scenario> = {}): Scenario => ({
    n: 5, d: 2, dealer: 0, levels: [10, 4, 6, 12, 13],
    declare: { seat: 4, text: '10C' },
    last: 'AS AS KS KS',                                            // a two-pair tractor
    kitty: '10H 10H KH KH 5H 5H 5D 5D',                             // 60 points; the 10s are level cards
    holds: { 4: '10C', 2: '9D 9D' },
    keep: { 3: 'AC AC KC KC' },
    calls: [{ text: '9D', together: 2, occurrence: 1 }],            // a pair of 9D played together
    ...over,
  });

  it('§11.1 a two-pair tractor led to the last trick and trumped: kitty ×4 (rules example), level 10 cards in the kitty still score', () => {
    expect(resultOf(fiveTwo())).toEqual({
      trickPoints: 40, kittyPoints: 60, multiplier: 4, kittyBonus: 240, attackerPoints: 280,
      dealerSideWins: false, gain: 5, winningSeats: [1, 3, 4], levelsAfter: [10, 9, 6, 14, 14], passedA: [3, 4], nextDealer: 1,
    });
  });

  it('§11.1 a throw of A K K led to the last trick and trumped by a matching A K K of trump: kitty ×3 (rules example); reaching A exactly is not passing it', () => {
    const r = resultOf(fiveTwo({ last: 'AS KS KS', keep: { 3: 'AC KC KC' }, levels: [10, 11, 6, 2, 3] }));
    expect(r).toEqual({
      trickPoints: 40, kittyPoints: 60, multiplier: 3, kittyBonus: 180, attackerPoints: 220,
      dealerSideWins: false, gain: 3, winningSeats: [1, 3, 4], levelsAfter: [10, 14, 6, 5, 6], passedA: [], nextDealer: 1,
    });
  });

  it('§11.1 a triple led to the last trick and trumped by three big jokers: kitty ×3 (7 players, 3 decks, no-trump)', () => {
    const r = resultOf({
      n: 7, d: 3, dealer: 2, levels: [12, 14, 8, 13, 5, 2, 9],
      declare: { seat: 5, text: 'SJ SJ' },
      last: 'AS AS AS',
      kitty: 'KH KH KH 10D 10D 10D 5C 5C',                         // 70 points
      holds: { 5: 'SJ SJ', 4: 'JD JD JD' },
      keep: { 1: 'BJ BJ BJ' },
      calls: [{ text: 'JD', occurrence: 2 }, { text: 'AS' }],
    });
    expect(r).toEqual({
      trickPoints: 0, kittyPoints: 70, multiplier: 3, kittyBonus: 210, attackerPoints: 210,
      dealerSideWins: false, gain: 1, winningSeats: [0, 1, 3, 5, 6], levelsAfter: [13, 14, 8, 14, 5, 3, 10], passedA: [1], nextDealer: 3,
    });
  });

  it('§11.1 / §11.4 the first round of a game: the declarer deals, buries the card it declared with, and the attackers who trump the last throw take the buried points ×2', () => {
    const r = resultOf({
      n: 4, d: 1, dealer: 2, levels: [2, 2, 2, 2], firstRound: true,
      declare: { seat: 2, text: '2H' }, dealerHolds: '2H',
      last: 'KS QS', kitty: 'AS 10C 10D 5C 5D KC', bury: '2H 10C 10D 5C 5D KC',   // 40 points buried; the dealer keeps AS
      keep: { 3: 'AH KH' }, calls: [{ text: 'KS' }],
    });
    // P = 20 (KS + KH) + 40 × 2 = 100 → floor((100 − 40) / 20) = 3 for seats 0, 1, 3; the next dealer is seat 3
    expect(r).toEqual({
      trickPoints: 20, kittyPoints: 40, multiplier: 2, kittyBonus: 80, attackerPoints: 100,
      dealerSideWins: false, gain: 3, winningSeats: [0, 1, 3], levelsAfter: [5, 5, 2, 5], passedA: [], nextDealer: 3,
    });
  });

  it('§11.1 the first round in no-trump: the declarer of two big jokers deals and buries both jokers; the dealer alone keeps the deal with a shutout', () => {
    const r = resultOf({
      n: 5, d: 2, dealer: 1, levels: [2, 2, 2, 2, 2], firstRound: true,
      declare: { seat: 1, text: 'BJ BJ' }, dealerHolds: 'BJ BJ',
      last: 'KS KS', kitty: 'AS AS 3C 4C 6C 8C 9C JC', bury: 'BJ BJ 3C 4C 6C 8C 9C JC',
      calls: [{ text: 'KS', together: 2, occurrence: 1 }],
    });
    expect(r).toEqual({
      trickPoints: 0, kittyPoints: 0, multiplier: 2, kittyBonus: 0, attackerPoints: 0,
      dealerSideWins: true, gain: 3, winningSeats: [1], levelsAfter: [2, 5, 2, 2, 2], passedA: [], nextDealer: 1,
    });
  });

  it('§11.1 the buried cards are shown to everyone at the end of the round (the room view), and not before', () => {
    const sc = sixThree();
    const { state: before, built, finalPlay } = runScenario(sc, { stopBeforeLast: true });
    const room = roomAround(before, sc);
    for (let seat = 0; seat < 6; seat++) expect(buildView(room.state, room.state.players[seat].id, new Set(), 'test').round!.result).toBeNull();
    const after = mustRoom(applyIntent(room.state, connAt(room.state, room.conns, finalPlay!.seat), { t: 'play', cards: finalPlay!.cards }, env(5000)));
    for (let seat = 0; seat < 6; seat++) {
      const v = buildView(after.state, after.state.players[seat].id, new Set(), 'test');
      expect([...v.round!.result!.kitty].sort((a, b) => a - b)).toEqual([...built.kittyIds].sort((a, b) => a - b));
    }
    expect(buildView(after.state, null, new Set(), 'test').round!.result!.kitty).toHaveLength(6);
  });
});

// ---------------------------------------------------------------------------

describe('§11.1 / §11.3 / §11.4 every table size and every deck count the app offers, through whole rounds', () => {
  // Level 7, trump hearts. The dealer is in the last seat; seat 0 trumps the last trick with a set of hearts as wide as the
  // dealer's set of aces (up to 3); one friend in the middle of the table; every other call is on a card nobody else can play.
  const tables: [number, number][] = [];
  for (let n = 4; n <= 16; n++) for (const d of allowedDecks(n)) if (tableMath(n, d).hand <= 12 * d) tables.push([n, d]);

  const sweep = (n: number, d: number, trumper: 'attacker' | 'friend') => {
    const math = tableMath(n, d);
    let w = Math.min(d, 3);
    let last = Array(w).fill('AS').join(' ');
    let trumpSet = Array(w).fill('AH').join(' ');
    if (math.hand - w === 1) {
      // A first trick of one card per player is too small to keep every play harmless: lead the whole hand instead.
      if (math.hand !== 2 || d !== 1) throw new Error(`unexpected table ${n}/${d}`);
      w = 2;
      last = 'AS KS';
      trumpSet = 'AH KH';
    }
    const dealer = n - 1;
    const friend = Math.floor(n / 2);
    const levels = Array.from({ length: n }, (_, i) => 2 + ((i * 5) % 13));
    levels[dealer] = 7;
    const kittyKinds = ['KC', '10C', '5C', 'SJ', 'BJ', '7S', '7C', '7D', '2H', '3H', '4H', '5H', '6H', '8H', '9H', '10H', 'JH', 'QH',
      'KD', '10D', '5D', '2S', '3S', '4S', '5S', '6S', '2C', '3C', '4C', '6C', '8C', '9C', 'JC', 'QC', 'AC', '2D', '3D', '4D', '6D', '8D', 'JD', 'QD', 'AD'];
    const kittyTokens: string[] = [];
    for (const t of kittyKinds) for (let x = 0; x < d && kittyTokens.length < math.kitty; x++) kittyTokens.push(t);
    const kittyCount = (t: string) => kittyTokens.filter((x) => x === t).length;
    // Calls that can never be answered: on aces of spades (the dealer's own) and on kinds wholly buried.
    const dead: { text: string; together?: number; occurrence?: number | 'last' }[] = [];
    const deadKinds = ['AS', ...kittyKinds.filter((t) => kittyCount(t) === d)];
    for (const t of deadKinds) {
      for (let o = 1; o <= d; o++) dead.push({ text: t, occurrence: o });
      dead.push({ text: t, occurrence: 'last' });
    }
    const calls = [{ text: '9D' }, ...dead.slice(0, math.friends - 1)];
    const keep: Record<number, string> = {};
    if (trumper === 'attacker') keep[0] = trumpSet;
    if (trumper === 'friend') keep[friend] = trumpSet;
    const sc: Scenario = {
      n, d, dealer, levels,
      declare: { seat: 1, text: '7H' },
      last,
      kitty: kittyTokens.join(' '),
      holds: { 1: '7H', [friend]: Array(d).fill('9D').join(' ') },
      keep,
      calls,
    };
    const kittyPoints = pointsOf(c(kittyTokens.join(' ')));
    return { sc, w, dealer, friend, levels, kittyPoints, math };
  };

  it.each(tables)('§11.1 / §11.3 / §11.4 %i players, %i decks: an attacker trumps the last trick, P = buried points × cards led', (n, d) => {
    const { sc, w, dealer, friend, levels, kittyPoints, math } = sweep(n, d, 'attacker');
    const { state, built } = runScenario(sc);
    const r = state.result!;
    expect(state.friends).toEqual([friend]);
    expect(state.lastTrick!.winner).toBe(0);
    const lastPoints = pointsOf([...built.lastIds, ...built.keeps.flat()]);
    const p = kittyPoints * w + lastPoints;
    const band = bandOf(p, math.threshold, math.step);
    expect(math.threshold).toBe(40 * d);
    expect(math.step).toBe(20 * d);
    const winners = band.dealerSideWins ? [friend, dealer] : Array.from({ length: n }, (_, i) => i).filter((i) => i !== friend && i !== dealer);
    const after = levels.map((lv, i) => (winners.includes(i) ? Math.min(14, lv + band.gain) : lv));
    const passed = winners.filter((i) => levels[i] + band.gain > 14);
    expect(r).toEqual({
      trickPoints: lastPoints, kittyPoints, multiplier: w, kittyBonus: kittyPoints * w, attackerPoints: p,
      dealerSideWins: band.dealerSideWins, gain: band.gain, winningSeats: winners, levelsAfter: after, passedA: passed,
      nextDealer: band.dealerSideWins ? friend : 0,
    });
  });

  const withFirstTrick = tables.filter(([n, d]) => tableMath(n, d).hand > 2);
  it.each(withFirstTrick)('§11.1 / §11.3 / §11.4 %i players, %i decks: the friend trumps the last trick, the kitty scores nothing and the friend deals next', (n, d) => {
    const { sc, dealer, friend, levels } = sweep(n, d, 'friend');
    const r = runScenario(sc).state.result!;
    expect(r).toMatchObject({
      kittyBonus: 0, attackerPoints: 0, dealerSideWins: true, gain: 3, winningSeats: [friend, dealer], nextDealer: friend,
      levelsAfter: levels.map((lv, i) => (i === friend || i === dealer ? Math.min(14, lv + 3) : lv)),
    });
  });
});

// ---------------------------------------------------------------------------

describe('§11.3 result bands with every deck count (scoreRound)', () => {
  const pairs: [number, number][] = [];
  for (let d = 1; d <= 10; d++) for (let n = 4; n <= 16; n++) if (allowedDecks(n).includes(d)) pairs.push([n, d]);

  it.each(pairs)('§11.3 %i players, %i decks: every band boundary, who moves and by how much', (n, d) => {
    const math = tableMath(n, d);
    const T = 40 * d;
    const S = 20 * d;
    const dealer = (n * 7 + d) % n;
    const friends = Array.from({ length: math.friends }, (_, i) => (dealer + 1 + 2 * i) % n);
    const attacker = Array.from({ length: n }, (_, i) => i).find((i) => i !== dealer && !friends.includes(i))!;
    const levels = Array.from({ length: n }, () => 2);
    const cases: [number, boolean, number][] = [
      [0, true, 3], [5, true, 2], [S - 5, true, 2], [S, true, 1], [T - 5, true, 1],
      [T, false, 0], [T + S - 5, false, 0], [T + S, false, 1], [T + 2 * S - 5, false, 1], [T + 2 * S, false, 2], [T + 7 * S + 5, false, 7],
    ];
    for (const [p, dealerSideWins, gain] of cases) {
      const piles = new Array<number>(n).fill(0);
      piles[attacker] = p;
      const r = scoreRound({ math, levels, dealer, friends, piles, kitty: [], lastTrickWinner: dealer, lastLeadCount: 1 });
      expect({ p, dealerSideWins: r.dealerSideWins, gain: r.gain }).toEqual({ p, dealerSideWins, gain });
      const side = dealerSideWins ? [dealer, ...friends] : Array.from({ length: n }, (_, i) => i).filter((i) => i !== dealer && !friends.includes(i));
      expect(r.winningSeats).toEqual([...side].sort((a, b) => a - b));
      expect(r.levelsAfter).toEqual(levels.map((lv, i) => (side.includes(i) ? Math.min(14, lv + gain) : lv)));
    }
  });

  it('§11.3 the two-deck worked example, band by band, "and each further 40 adds one"', () => {
    const m = tableMath(4, 2);
    const rows: [number, boolean, number][] = [
      [0, true, 3], [5, true, 2], [35, true, 2], [40, true, 1], [75, true, 1], [80, false, 0], [115, false, 0],
      [120, false, 1], [155, false, 1], [160, false, 2], [195, false, 2], [200, false, 3], [235, false, 3], [240, false, 4], [400, false, 8],
    ];
    for (const [p, dealerSideWins, gain] of rows) {
      const r = scoreRound({ math: m, levels: [2, 2, 2, 2], dealer: 1, friends: [3], piles: [p, 0, 0, 0], kitty: [], lastTrickWinner: 1, lastLeadCount: 1 });
      expect({ p, dealerSideWins: r.dealerSideWins, gain: r.gain }).toEqual({ p, dealerSideWins, gain });
    }
  });

  it('§11.3 a big win made of a kitty bonus far beyond 100·D: every attacker gains floor((P − T) / S)', () => {
    const m = tableMath(5, 3);                                       // T 120, S 60, K 7
    const kitty = c('KH KH KH 10D 10D 10D 5C');                     // 65 points
    const r = scoreRound({ math: m, levels: [2, 3, 4, 5, 6], dealer: 2, friends: [4], piles: [100, 0, 0, 200, 0], kitty, lastTrickWinner: 3, lastLeadCount: 31 });
    // P = 300 + 65 × 31 = 2315 → floor(2195 / 60) = 36
    expect(r).toMatchObject({ kittyBonus: 2015, attackerPoints: 2315, dealerSideWins: false, gain: 36, winningSeats: [0, 1, 3], levelsAfter: [14, 14, 4, 14, 6], passedA: [0, 1, 3], nextDealer: 3 });
  });
});

// ---------------------------------------------------------------------------

describe('§11.2 the attackers\' total (scoreRound)', () => {
  it('§11.2 only the piles of players who are attackers at the end count; a friend\'s or the dealer\'s pile never does', () => {
    const m = tableMath(8, 4);
    const r = scoreRound({
      math: m, levels: [2, 2, 2, 2, 2, 2, 2, 2], dealer: 6, friends: [7, 0, 3],
      piles: [50, 10, 20, 70, 30, 40, 90, 60], kitty: c('5S 5S'), lastTrickWinner: 2, lastLeadCount: 3,
    });
    // attackers 1, 2, 4, 5: 10 + 20 + 30 + 40 = 100, kitty 10 × 3 = 30
    expect(r).toMatchObject({ trickPoints: 100, kittyPoints: 10, kittyBonus: 30, attackerPoints: 130, dealerSideWins: true, gain: 1, winningSeats: [0, 3, 6, 7], nextDealer: 7 });
  });

  it('§11.1 the kitty bonus is the buried points × cards led whether or not the attackers then win', () => {
    const m = tableMath(4, 1);                                       // T 40, S 20
    const r = scoreRound({ math: m, levels: [2, 2, 2, 2], dealer: 0, friends: [2], piles: [0, 0, 0, 0], kitty: c('5S 3D 4D 6D 7D 8D'), lastTrickWinner: 3, lastLeadCount: 1 });
    expect(r).toMatchObject({ kittyBonus: 5, attackerPoints: 5, dealerSideWins: true, gain: 2 });
  });
});

// ---------------------------------------------------------------------------

describe('§11.4 next dealer (scoreRound)', () => {
  it('§11.4 at every table size, with the dealer in every seat: the next winning seat after the dealer in play order', () => {
    for (let n = 4; n <= 16; n++) {
      const math = tableMath(n, allowedDecks(n)[0]);
      for (let dealer = 0; dealer < n; dealer++) {
        // friends just before the dealer (wrapping), so the dealer side's next dealer is found only by wrapping all the way round
        const friends = Array.from({ length: math.friends }, (_, i) => (dealer - 1 - i + 2 * n) % n);
        const attackers = Array.from({ length: n }, (_, i) => i).filter((i) => i !== dealer && !friends.includes(i));
        const base = { math, levels: new Array<number>(n).fill(2), dealer, friends, kitty: [] as CardId[], lastTrickWinner: dealer, lastLeadCount: 1 };
        const holds = scoreRound({ ...base, piles: new Array<number>(n).fill(0) });
        const firstAfter = (set: number[]) => { for (let i = 1; i <= n; i++) if (set.includes((dealer + i) % n)) return (dealer + i) % n; return -1; };
        expect(holds.nextDealer, `n=${n} dealer=${dealer}`).toBe(firstAfter([dealer, ...friends]));
        const piles = new Array<number>(n).fill(0);
        piles[attackers[0]] = math.threshold;
        const loses = scoreRound({ ...base, piles });
        expect(loses.dealerSideWins).toBe(false);
        expect(loses.nextDealer, `n=${n} dealer=${dealer}`).toBe(firstAfter(attackers));
      }
    }
  });

  it('§11.4 the dealer\'s side wins with friends: the deal passes to the next friend, not back to the dealer', () => {
    const r = scoreRound({ math: tableMath(4, 2), levels: [2, 2, 2, 2], dealer: 1, friends: [0], piles: [0, 0, 0, 0], kitty: [], lastTrickWinner: 1, lastLeadCount: 1 });
    expect(r).toMatchObject({ winningSeats: [0, 1], nextDealer: 0 });
  });
});

// ---------------------------------------------------------------------------

describe('§4 / §12 passing A (scoreRound)', () => {
  const m = tableMath(4, 2);
  const run = (levels: number[], p: number) =>
    scoreRound({ math: m, levels, dealer: 0, friends: [2], piles: [0, p, 0, 0], kitty: [], lastTrickWinner: 0, lastLeadCount: 1 });

  it('§4 a player at Q who gains 3 passes A; at J who gains 3 reaches A and does not', () => {
    expect(run([12, 2, 11, 2], 0)).toMatchObject({ gain: 3, passedA: [0], levelsAfter: [14, 2, 14, 2] });
  });

  it('§4 a player at A who gains 1 passes A', () => {
    expect(run([14, 2, 10, 2], 40)).toMatchObject({ gain: 1, passedA: [0], levelsAfter: [14, 2, 11, 2] });
  });

  it('§12 several players on the winning side pass A in one round: all of them are listed', () => {
    expect(run([2, 13, 2, 14], 160)).toMatchObject({ dealerSideWins: false, gain: 2, passedA: [1, 3], levelsAfter: [2, 14, 2, 14] });
  });

  it('§12 an attacker at A whose side wins with no level gain does not win the game', () => {
    expect(run([2, 14, 2, 14], 115)).toMatchObject({ dealerSideWins: false, gain: 0, passedA: [] });
  });
});

// ---------------------------------------------------------------------------
// The room around a round from the generator, just before its last play.

function roomAround(round: RoundState, sc: Scenario): { state: RoomState; conns: ReturnType<typeof lobbyOf>['conns'] } {
  const names = Array.from({ length: sc.n }, (_, i) => `P${i}`);
  let { state, conns } = lobbyOf(names);
  state = mustRoom(act(state, conns[0], { t: 'settings', decks: sc.d })).state;
  state = mustRoom(act(state, conns[0], { t: 'start' })).state;
  state = {
    ...state,
    players: state.players.map((p, i) => ({ ...p, level: sc.levels[i] })),
    round,
    dealTickAt: null,
    declareEndsAt: null,
  };
  return { state, conns };
}

describe('§11.3 / §11.4 / §12 through the room', () => {
  it('§12 a round in which an attacker passes A ends the game; that player is the winner and the levels are applied', () => {
    const sc: Scenario = {
      n: 6, d: 3, dealer: 5, levels: [3, 7, 12, 2, 9, 13],
      declare: { seat: 2, text: 'KH' }, last: 'AS AS AS QS QS QS', kitty: 'KC KD 10C 10D 5C 5D',
      holds: { 2: 'KH', 3: '9D 9D 9D' }, keep: { 0: 'AH AH AH QH QH QH' }, calls: [{ text: '9D' }, { text: 'AS' }],
    };
    const { state: before, finalPlay } = runScenario(sc, { stopBeforeLast: true });
    const room = roomAround(before, sc);
    const o = mustRoom(applyIntent(room.state, connAt(room.state, room.conns, finalPlay!.seat), { t: 'play', cards: finalPlay!.cards }, env(5000)));
    expect(o.state.phase).toBe('gameOver');
    expect(o.state.winners).toEqual([2]);
    expect(o.state.players.map((p) => p.level)).toEqual([6, 10, 14, 2, 12, 13]);
    expect(o.events.at(-1)).toEqual({ type: 'gameOver', winners: [2] });
    expect(act(o.state, room.conns[0], { t: 'nextRound' }).error).toBe('wrong-phase');
  });

  it('§12 a round in which the dealer and a friend both pass A: they share the win', () => {
    const sc: Scenario = {
      n: 6, d: 3, dealer: 5, levels: [3, 7, 12, 13, 9, 14],
      declare: { seat: 2, text: 'AH' }, last: 'KS KS KS QS QS QS', kitty: '3C 3C 3C 3D 3D 3D',
      holds: { 2: 'AH', 3: '9D 9D 9D' }, keep: { 3: 'KH KH KH QH QH QH' }, calls: [{ text: '9D' }, { text: 'KS' }],
    };
    const { state: before, finalPlay } = runScenario(sc, { stopBeforeLast: true });
    const room = roomAround(before, sc);
    const o = mustRoom(applyIntent(room.state, connAt(room.state, room.conns, finalPlay!.seat), { t: 'play', cards: finalPlay!.cards }, env(5000)));
    expect(o.state.round!.result).toMatchObject({ attackerPoints: 0, dealerSideWins: true, gain: 3, winningSeats: [3, 5], passedA: [3, 5] });
    expect(o.state.phase).toBe('gameOver');
    expect(o.state.winners).toEqual([3, 5]);
  });

  it('§11.4 / §5.1 a round with no one passing A: the next round is dealt by the next winner after the dealer, at that player\'s new level', () => {
    const sc: Scenario = {
      n: 5, d: 2, dealer: 0, levels: [10, 4, 6, 8, 9],
      declare: { seat: 4, text: '10C' }, last: 'AS AS KS KS', kitty: '10H 10H KH KH 5H 5H 5D 5D',
      holds: { 4: '10C', 2: '9D 9D' }, keep: { 3: 'AC AC KC KC' }, calls: [{ text: '9D', together: 2, occurrence: 1 }],
    };
    const { state: before, finalPlay } = runScenario(sc, { stopBeforeLast: true });
    const room = roomAround(before, sc);
    const o = mustRoom(applyIntent(room.state, connAt(room.state, room.conns, finalPlay!.seat), { t: 'play', cards: finalPlay!.cards }, env(5000)));
    // P = 40 + 60 × 4 = 280 → attackers 1, 3, 4 gain 5: 4 → 9, 8 → 13, 9 → 14
    expect(o.state.phase).toBe('roundEnd');
    expect(o.state.round!.result).toMatchObject({ gain: 5, winningSeats: [1, 3, 4], levelsAfter: [10, 9, 6, 13, 14], passedA: [], nextDealer: 1 });
    expect(o.state.players.map((p) => p.level)).toEqual([10, 9, 6, 13, 14]);
    const next = mustRoom(act(o.state, room.conns[0], { t: 'nextRound' }, 6000));
    expect(next.state.round).toMatchObject({ dealer: 1, level: 9, firstRound: false, levels: [10, 9, 6, 13, 14], phase: 'dealing' });
  });

  it('§5.1 / §11.4 after the first round of a game, the second is dealt by the first winner after the first round\'s dealer, at that player\'s new level', () => {
    const sc: Scenario = {
      n: 4, d: 1, dealer: 2, levels: [2, 2, 2, 2], firstRound: true,
      declare: { seat: 2, text: '2H' }, dealerHolds: '2H',
      last: 'KS QS', kitty: 'AS 10C 10D 5C 5D KC', bury: '2H 10C 10D 5C 5D KC',
      keep: { 3: 'AH KH' }, calls: [{ text: 'KS' }],
    };
    const { state: before, finalPlay } = runScenario(sc, { stopBeforeLast: true });
    expect(before.firstRound).toBe(true);
    const room = roomAround(before, sc);
    const o = mustRoom(applyIntent(room.state, connAt(room.state, room.conns, finalPlay!.seat), { t: 'play', cards: finalPlay!.cards }, env(5000)));
    expect(o.state.phase).toBe('roundEnd');
    expect(o.state.players.map((p) => p.level)).toEqual([5, 5, 2, 5]);
    const next = mustRoom(act(o.state, room.conns[0], { t: 'nextRound' }, 6000));
    expect(next.state.roundNumber).toBe(2);
    expect(next.state.round).toMatchObject({ dealer: 3, level: 5, firstRound: false, levels: [5, 5, 2, 5] });
  });
});

// Keeps formatCards in use for debugging output.
void formatCards;
