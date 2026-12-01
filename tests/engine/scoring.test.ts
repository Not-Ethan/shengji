import { describe, expect, it } from 'vitest';
import { scoreRound } from '../../src/engine/scoring';
import { tableMath } from '../../src/engine/table';
import { c } from '../helpers';

const m = tableMath(4, 2);                                  // T = 80, S = 40
const base = { math: m, levels: [2, 2, 2, 2], dealer: 0, friends: [2], kitty: c('3D 4D 6D 8D'), lastTrickWinner: 0, lastLeadCount: 1 };
const run = (p1: number, p3: number, over: Partial<typeof base> = {}) => scoreRound({ ...base, ...over, piles: [0, p1, 0, p3] });

describe('result and level changes (docs/rules.md 11.3, two decks)', () => {
  it.each([[0, true, 3], [5, true, 2], [35, true, 2], [40, true, 1], [75, true, 1], [80, false, 0], [115, false, 0], [120, false, 1], [160, false, 2], [200, false, 3]])
    ('P=%i', (p, dealerSideWins, gain) => {
      expect(run(p, 0)).toMatchObject({ attackerPoints: p, dealerSideWins, gain });
    });

  it('uses the threshold and step of the table (three decks: T = 120, S = 60)', () => {
    const m3 = tableMath(6, 3);
    const r = (p: number) => scoreRound({
      math: m3, levels: [2, 2, 2, 2, 2, 2], dealer: 0, friends: [2, 4], piles: [0, p, 0, 0, 0, 0],
      kitty: c('3D 4D 6D 8D 9D JD'), lastTrickWinner: 0, lastLeadCount: 1,
    });
    expect(r(0)).toMatchObject({ dealerSideWins: true, gain: 3 });
    expect(r(55)).toMatchObject({ dealerSideWins: true, gain: 2 });
    expect(r(60)).toMatchObject({ dealerSideWins: true, gain: 1 });
    expect(r(115)).toMatchObject({ dealerSideWins: true, gain: 1 });
    expect(r(120)).toMatchObject({ dealerSideWins: false, gain: 0 });
    expect(r(175)).toMatchObject({ dealerSideWins: false, gain: 0 });
    expect(r(180)).toMatchObject({ dealerSideWins: false, gain: 1 });
    expect(r(300)).toMatchObject({ dealerSideWins: false, gain: 3 });
  });

  it('uses the threshold and step of the table (one deck: T = 40, S = 20)', () => {
    const m1 = tableMath(4, 1);
    const r = (p: number) => scoreRound({
      math: m1, levels: [2, 2, 2, 2], dealer: 1, friends: [3], piles: [p, 0, 0, 0],
      kitty: c('3D 4D 6D 8D 9D JD'), lastTrickWinner: 1, lastLeadCount: 1,
    });
    expect(r(15)).toMatchObject({ dealerSideWins: true, gain: 2 });
    expect(r(20)).toMatchObject({ dealerSideWins: true, gain: 1 });
    expect(r(40)).toMatchObject({ dealerSideWins: false, gain: 0 });
    expect(r(60)).toMatchObject({ dealerSideWins: false, gain: 1 });
    expect(r(100)).toMatchObject({ dealerSideWins: false, gain: 3 });
  });
});

describe('the kitty (docs/rules.md 11.1) and the attackers\' total (11.2)', () => {
  it('adds the kitty only when an attacker wins the last trick', () => {
    const kitty = c('KD 5D 3D 4D');                           // 15 points
    expect(run(40, 0, { kitty, lastTrickWinner: 1, lastLeadCount: 2 })).toMatchObject({ kittyPoints: 15, multiplier: 2, kittyBonus: 30, attackerPoints: 70 });
    expect(run(40, 0, { kitty, lastTrickWinner: 2, lastLeadCount: 2 })).toMatchObject({ kittyBonus: 0, attackerPoints: 40 });
    expect(run(40, 30, { kitty, lastTrickWinner: 3, lastLeadCount: 4 })).toMatchObject({ kittyBonus: 60, attackerPoints: 130, dealerSideWins: false, gain: 1 });
  });

  it('gives the dealer winning the last trick no kitty bonus, but still reports the kitty and multiplier', () => {
    const kitty = c('KD 10D 5D 5H');                          // 30 points
    expect(run(20, 15, { kitty, lastTrickWinner: 0, lastLeadCount: 3 })).toEqual(expect.objectContaining({
      trickPoints: 35, kittyPoints: 30, multiplier: 3, kittyBonus: 0, attackerPoints: 35,
    }));
  });

  it('multiplies by the number of cards led to the last trick, for a throw too', () => {
    const kitty = c('KD 10D 5D 5H');                          // 30 points
    expect(run(0, 0, { kitty, lastTrickWinner: 3, lastLeadCount: 3 }))  // a throw of A K K
      .toMatchObject({ multiplier: 3, kittyBonus: 90, attackerPoints: 90, dealerSideWins: false, gain: 0 });
    expect(run(0, 0, { kitty, lastTrickWinner: 1, lastLeadCount: 1 }))
      .toMatchObject({ multiplier: 1, kittyBonus: 30, attackerPoints: 30, dealerSideWins: true, gain: 2 });
  });

  it('a kitty bonus can turn the result', () => {
    const kitty = c('KD 10D KH KS');                          // 40 points
    expect(run(30, 0, { kitty, lastTrickWinner: 0, lastLeadCount: 2 })).toMatchObject({ attackerPoints: 30, dealerSideWins: true, gain: 2 });
    expect(run(30, 0, { kitty, lastTrickWinner: 1, lastLeadCount: 2 })).toMatchObject({ attackerPoints: 110, dealerSideWins: false, gain: 0 });
  });

  it('adds up every attacker\'s pile and nobody else\'s', () => {
    const m6 = tableMath(6, 3);
    const r = scoreRound({
      math: m6, levels: [2, 2, 2, 2, 2, 2], dealer: 1, friends: [4, 2],
      piles: [10, 0, 25, 35, 40, 5],                          // a friend's pile never counts
      kitty: c('3D 4D 6D 8D 9D JD'), lastTrickWinner: 4, lastLeadCount: 2,
    });
    expect(r).toMatchObject({ trickPoints: 50, kittyPoints: 0, kittyBonus: 0, attackerPoints: 50 });
  });

  it('counts a kitty of point cards from several decks', () => {
    expect(run(0, 0, { kitty: c('5S 5S 10C 10C'), lastTrickWinner: 1, lastLeadCount: 1 }))
      .toMatchObject({ kittyPoints: 30, kittyBonus: 30 });
  });
});

describe('who moves up and who deals next (docs/rules.md 11.3, 11.4)', () => {
  it('moves the right players up and picks the next dealer', () => {
    expect(run(40, 0)).toMatchObject({ winningSeats: [0, 2], levelsAfter: [3, 2, 3, 2], nextDealer: 2 });
    expect(run(120, 0)).toMatchObject({ winningSeats: [1, 3], levelsAfter: [2, 3, 2, 3], nextDealer: 1 });
    expect(run(0, 0, { friends: [] })).toMatchObject({ winningSeats: [0], nextDealer: 0, levelsAfter: [5, 2, 2, 2] });
    expect(run(80, 0, { dealer: 3, friends: [0] })).toMatchObject({ winningSeats: [1, 2], nextDealer: 1 });
    expect(run(0, 0, { dealer: 2, friends: [0] })).toMatchObject({ winningSeats: [0, 2], nextDealer: 0 });
  });

  it('hands over the deal with no level change when the attackers win by less than a step', () => {
    expect(run(80, 15, { levels: [6, 4, 6, 9] })).toMatchObject({
      dealerSideWins: false, gain: 0, winningSeats: [1, 3], levelsAfter: [6, 4, 6, 9], nextDealer: 1, passedA: [],
    });
  });

  it('keeps the levels of the losing side and moves each winner up from their own level', () => {
    expect(run(5, 0, { levels: [3, 8, 11, 2] })).toMatchObject({ gain: 2, levelsAfter: [5, 8, 13, 2] });
    expect(run(100, 70, { levels: [3, 8, 11, 2] })).toMatchObject({ gain: 2, levelsAfter: [3, 10, 11, 4] });
  });

  it('lists the winning seats ascending whatever order the friends were found in', () => {
    const r = scoreRound({
      math: tableMath(6, 3), levels: [2, 2, 2, 2, 2, 2], dealer: 3, friends: [5, 1], piles: [0, 0, 0, 0, 0, 0],
      kitty: c('3D 4D 6D 8D 9D JD'), lastTrickWinner: 3, lastLeadCount: 1,
    });
    expect(r).toMatchObject({ winningSeats: [1, 3, 5], levelsAfter: [2, 5, 2, 5, 2, 5], nextDealer: 5 });
  });

  it('wraps round the table to find the next dealer', () => {
    // dealer 2 with friend 3 loses: the attackers are 0 and 1, and seat 0 is the next after 2 on the winning side
    expect(run(120, 0, { dealer: 2, friends: [3] })).toMatchObject({ winningSeats: [0, 1], nextDealer: 0 });
    // 5 players, dealer 4 with friend 1 holds: seat 0 is not on the winning side, seat 1 is
    const r = scoreRound({
      math: tableMath(5, 2), levels: [2, 2, 2, 2, 2], dealer: 4, friends: [1], piles: [0, 0, 10, 20, 0],
      kitty: c('3D 4D 6D 8D 9D JD 7S 8S'), lastTrickWinner: 4, lastLeadCount: 1,
    });
    expect(r).toMatchObject({ dealerSideWins: true, gain: 2, winningSeats: [1, 4], nextDealer: 1 });
  });

  it('a dealer whose calls were never answered and who wins deals again', () => {
    const r = scoreRound({
      math: tableMath(6, 3), levels: [4, 4, 4, 4, 4, 4], dealer: 4, friends: [], piles: [20, 0, 0, 10, 0, 5],
      kitty: c('3D 4D 6D 8D 9D JD'), lastTrickWinner: 0, lastLeadCount: 1,
    });
    expect(r).toMatchObject({ dealerSideWins: true, gain: 2, winningSeats: [4], nextDealer: 4, levelsAfter: [4, 4, 4, 4, 6, 4] });
  });
});

describe('passing A (docs/rules.md 4, 12)', () => {
  it('reports players who pass A', () => {
    expect(run(0, 0, { levels: [13, 2, 14, 2] })).toMatchObject({ passedA: [0, 2], levelsAfter: [14, 2, 14, 2] });
    expect(run(40, 0, { levels: [13, 2, 14, 2] })).toMatchObject({ passedA: [2], levelsAfter: [14, 2, 14, 2] });
    expect(run(40, 0, { levels: [12, 2, 12, 2] })).toMatchObject({ passedA: [] });
  });

  it('a player at K who gains 2 levels passes A; reaching A exactly does not', () => {
    expect(run(5, 0, { levels: [13, 2, 12, 2] })).toMatchObject({ gain: 2, passedA: [0], levelsAfter: [14, 2, 14, 2] });
  });

  it('attackers pass A the same way', () => {
    expect(run(160, 0, { levels: [14, 13, 14, 12] })).toMatchObject({ dealerSideWins: false, gain: 2, passedA: [1], levelsAfter: [14, 14, 14, 14] });
  });

  it('a win with no level gain never passes A, even at A', () => {
    expect(run(80, 0, { levels: [14, 14, 14, 14] })).toMatchObject({ gain: 0, passedA: [], levelsAfter: [14, 14, 14, 14] });
  });

  it('the losing side never passes A', () => {
    expect(run(200, 0, { levels: [14, 2, 14, 2] })).toMatchObject({ passedA: [], levelsAfter: [14, 5, 14, 5] });
  });
});

describe('the result as data', () => {
  it('never mutates its input and survives JSON', () => {
    const input = {
      math: m, levels: [5, 6, 7, 8], dealer: 1, friends: [3], piles: [40, 0, 30, 0],
      kitty: c('KD 5D 3D 4D'), lastTrickWinner: 0, lastLeadCount: 2,
    };
    const snap = JSON.stringify(input);
    const r = scoreRound(input);
    expect(JSON.stringify(input)).toBe(snap);
    expect(JSON.parse(JSON.stringify(r))).toEqual(r);
    expect(r).toEqual({
      trickPoints: 70, kittyPoints: 15, multiplier: 2, kittyBonus: 30, attackerPoints: 100,
      dealerSideWins: false, gain: 0, winningSeats: [0, 2], levelsAfter: [5, 6, 7, 8], passedA: [], nextDealer: 2,
    });
  });

  it('does not share arrays with its input', () => {
    const levels = [2, 2, 2, 2];
    const r = scoreRound({ ...base, levels, piles: [0, 80, 0, 0] });   // gain 0: levelsAfter equals levels
    expect(r.levelsAfter).toEqual(levels);
    expect(r.levelsAfter).not.toBe(levels);
  });
});

describe('bad input', () => {
  it('rejects inputs that do not fit the table', () => {
    expect(() => scoreRound({ ...base, levels: [2, 2, 2], piles: [0, 0, 0, 0] })).toThrow(RangeError);
    expect(() => scoreRound({ ...base, piles: [0, 0, 0] })).toThrow(RangeError);
    expect(() => scoreRound({ ...base, dealer: 4, piles: [0, 0, 0, 0] })).toThrow(RangeError);
    expect(() => scoreRound({ ...base, friends: [0], piles: [0, 0, 0, 0] })).toThrow(RangeError);   // the dealer
    expect(() => scoreRound({ ...base, friends: [2, 2], piles: [0, 0, 0, 0] })).toThrow(RangeError);
    expect(() => scoreRound({ ...base, friends: [-1], piles: [0, 0, 0, 0] })).toThrow(RangeError);
    expect(() => scoreRound({ ...base, lastTrickWinner: 7, piles: [0, 0, 0, 0] })).toThrow(RangeError);
    expect(() => scoreRound({ ...base, lastLeadCount: 0, piles: [0, 0, 0, 0] })).toThrow(RangeError);
    expect(() => scoreRound({ ...base, levels: [2, 2, 15, 2], piles: [0, 0, 0, 0] })).toThrow(RangeError);
    expect(() => scoreRound({ ...base, piles: [0, -5, 0, 0] })).toThrow(RangeError);
  });
});

describe('review probes', () => {
  it('attackers win with the dealer mid-table: the next dealer is the first attacker after the dealer, not the lowest seat', () => {
    // dealer 1, friend 2; attackers 0 and 3. 11.4: the next player after seat 1 on the winning side is seat 3.
    const r = scoreRound({
      math: m, levels: [2, 2, 2, 2], dealer: 1, friends: [2], piles: [60, 0, 0, 60],
      kitty: c('3D 4D 6D 8D'), lastTrickWinner: 1, lastLeadCount: 1,
    });
    expect(r).toMatchObject({ attackerPoints: 120, dealerSideWins: false, gain: 1, winningSeats: [0, 3], nextDealer: 3, levelsAfter: [3, 2, 2, 3] });
  });

  it('dealer side wins with friends on both sides of the dealer: the deal goes to the next friend after the dealer', () => {
    const r = scoreRound({
      math: tableMath(6, 3), levels: [2, 2, 2, 2, 2, 2], dealer: 2, friends: [0, 4], piles: [0, 0, 0, 0, 0, 0],
      kitty: c('3D 4D 6D 8D 9D JD'), lastTrickWinner: 2, lastLeadCount: 1,
    });
    expect(r).toMatchObject({ gain: 3, winningSeats: [0, 2, 4], nextDealer: 4, levelsAfter: [5, 2, 5, 2, 5, 2] });
  });

  it('a dealer playing alone who loses hands the deal to the next seat, wrapping from the last seat', () => {
    expect(run(120, 0, { dealer: 3, friends: [] })).toMatchObject({ winningSeats: [0, 1, 2], nextDealer: 0, levelsAfter: [3, 3, 3, 2] });
  });

  it('16 players, 8 decks (T = 320, S = 160): boundaries, sorted winners and wrap-around', () => {
    const m16 = tableMath(16, 8);
    const levels = new Array<number>(16).fill(2);
    const friends = [3, 7, 11, 0, 1, 2, 4];                 // seven friends, found in any order
    const piles = (p: number) => { const a = new Array<number>(16).fill(0); a[5] = p; return a; };
    const r = (p: number) => scoreRound({ math: m16, levels, dealer: 15, friends, piles: piles(p), kitty: c('3D'), lastTrickWinner: 15, lastLeadCount: 1 });
    expect(r(0)).toMatchObject({ dealerSideWins: true, gain: 3, winningSeats: [0, 1, 2, 3, 4, 7, 11, 15], nextDealer: 0 });
    expect(r(155)).toMatchObject({ dealerSideWins: true, gain: 2 });
    expect(r(160)).toMatchObject({ dealerSideWins: true, gain: 1 });
    expect(r(315)).toMatchObject({ dealerSideWins: true, gain: 1 });
    expect(r(320)).toMatchObject({ dealerSideWins: false, gain: 0, winningSeats: [5, 6, 8, 9, 10, 12, 13, 14], nextDealer: 5 });
    expect(r(475)).toMatchObject({ dealerSideWins: false, gain: 0 });
    expect(r(480)).toMatchObject({ dealerSideWins: false, gain: 1 });
    expect(r(640)).toMatchObject({ dealerSideWins: false, gain: 2 });
    expect(friends).toEqual([3, 7, 11, 0, 1, 2, 4]);         // input order untouched
  });

  it('a large attackers\' gain: reaching A exactly from 2 is not passing it, one more level is', () => {
    const m1 = tableMath(4, 1);                              // T = 40, S = 20
    const r = (p: number) => scoreRound({
      math: m1, levels: [2, 2, 2, 2], dealer: 0, friends: [2], piles: [0, p, 0, 0],
      kitty: c('3D'), lastTrickWinner: 0, lastLeadCount: 1,
    });
    expect(r(280)).toMatchObject({ gain: 12, passedA: [], levelsAfter: [2, 14, 2, 14] });
    expect(r(300)).toMatchObject({ gain: 13, passedA: [1, 3], levelsAfter: [2, 14, 2, 14] });
  });

  it('kitty points count only 5, 10 and K, never jokers or level cards, and a wide last lead multiplies them', () => {
    const kitty = c('SJ BJ 5H 10S KC 2D 2S AH');            // 25 points
    expect(run(0, 0, { kitty, lastTrickWinner: 1, lastLeadCount: 8 })).toMatchObject({ kittyPoints: 25, multiplier: 8, kittyBonus: 200, attackerPoints: 200, dealerSideWins: false, gain: 3 });
  });

  it('five players: every attacker\'s pile counts, and a friend found on the last trick takes no kitty bonus', () => {
    const r = scoreRound({
      math: tableMath(5, 2), levels: [2, 2, 2, 2, 2], dealer: 0, friends: [3], piles: [0, 25, 30, 0, 20],
      kitty: c('KD KD 10H 10H 5S 5S 3C 4C'), lastTrickWinner: 3, lastLeadCount: 2,
    });
    expect(r).toMatchObject({ trickPoints: 75, kittyPoints: 50, kittyBonus: 0, attackerPoints: 75, dealerSideWins: true, gain: 1, winningSeats: [0, 3], nextDealer: 3 });
  });

  it('returns fresh arrays that do not alias the friends input', () => {
    const friends = [2];
    const r = scoreRound({ ...base, friends, piles: [0, 0, 0, 0] });
    expect(r.winningSeats).toEqual([0, 2]);
    r.winningSeats.push(9);
    expect(friends).toEqual([2]);
  });
});
