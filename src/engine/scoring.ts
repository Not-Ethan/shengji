// The end of a round (docs/rules.md section 11) and passing A (section 12):
// the attackers' total, who won, the level changes, and the next dealer.

import { pointsOf } from './cards';
import type { CardId } from './cards';
import type { TableMath } from './table';

const LOWEST_LEVEL = 2;
const HIGHEST_LEVEL = 14; // A

export interface RoundResult {
  trickPoints: number;        // the attackers' piles added up
  kittyPoints: number;        // points among the buried cards
  multiplier: number;         // cards led to the last trick
  kittyBonus: number;         // kittyPoints * multiplier when an attacker won the last trick, else 0
  attackerPoints: number;     // P
  dealerSideWins: boolean;
  gain: number;               // levels gained by each player on the winning side
  winningSeats: number[];     // ascending
  levelsAfter: number[];      // by seat, capped at 14
  passedA: number[];          // seats whose gain took them past A, ascending
  nextDealer: number;
}

function assertSeat(seat: number, players: number, what: string): void {
  if (!Number.isInteger(seat) || seat < 0 || seat >= players) {
    throw new RangeError(`${what} must be a seat 0..${players - 1}, got ${seat}`);
  }
}

function assertLength(list: readonly unknown[], players: number, what: string): void {
  if (list.length !== players) throw new RangeError(`${what} must have one entry per seat (${players}), got ${list.length}`);
}

// Levels gained by the winning side for an attackers' total P (11.3).
function levelGain(p: number, math: TableMath): { dealerSideWins: boolean; gain: number } {
  const { threshold: t, step: s } = math;
  if (p < t) return { dealerSideWins: true, gain: p === 0 ? 3 : p < s ? 2 : 1 };
  return { dealerSideWins: false, gain: Math.floor((p - t) / s) };
}

export function scoreRound(input: {
  math: TableMath; levels: readonly number[]; dealer: number; friends: readonly number[];
  piles: readonly number[]; kitty: readonly CardId[]; lastTrickWinner: number; lastLeadCount: number;
}): RoundResult {
  const { math, levels, dealer, friends, piles, kitty, lastTrickWinner, lastLeadCount } = input;
  const n = math.players;

  assertLength(levels, n, 'levels');
  assertLength(piles, n, 'piles');
  assertSeat(dealer, n, 'dealer');
  assertSeat(lastTrickWinner, n, 'lastTrickWinner');
  for (const friend of friends) {
    assertSeat(friend, n, 'a friend');
    if (friend === dealer) throw new RangeError(`the dealer (${dealer}) cannot be a friend`);
  }
  if (new Set(friends).size !== friends.length) throw new RangeError(`friends must be distinct, got ${friends.join(', ')}`);
  for (const level of levels) {
    if (!Number.isInteger(level) || level < LOWEST_LEVEL || level > HIGHEST_LEVEL) {
      throw new RangeError(`levels must be integers ${LOWEST_LEVEL}..${HIGHEST_LEVEL}, got ${level}`);
    }
  }
  for (const pile of piles) {
    if (!Number.isInteger(pile) || pile < 0) throw new RangeError(`piles must be non-negative integers, got ${pile}`);
  }
  if (!Number.isInteger(lastLeadCount) || lastLeadCount < 1) {
    throw new RangeError(`lastLeadCount must be a positive integer, got ${lastLeadCount}`);
  }

  // Attackers: every seat that is neither the dealer nor a friend (1, 10.3).
  const dealerSide = (seat: number): boolean => seat === dealer || friends.includes(seat);

  // 11.2: only the piles of seats that are attackers at the end of the round count.
  let trickPoints = 0;
  for (let seat = 0; seat < n; seat++) if (!dealerSide(seat)) trickPoints += piles[seat];

  // 11.1: the buried cards' points, times the cards led to the last trick, when an attacker won it.
  const kittyPoints = pointsOf(kitty);
  const multiplier = lastLeadCount;
  const kittyBonus = dealerSide(lastTrickWinner) ? 0 : kittyPoints * multiplier;
  const attackerPoints = trickPoints + kittyBonus;

  // 11.3: the winning side, and how far each of its players moves up.
  const { dealerSideWins, gain } = levelGain(attackerPoints, math);
  const winningSeats: number[] = [];
  for (let seat = 0; seat < n; seat++) if (dealerSide(seat) === dealerSideWins) winningSeats.push(seat);

  // Section 4: passing A means gaining more levels than are left up to A.
  const levelsAfter = levels.slice();
  const passedA: number[] = [];
  for (const seat of winningSeats) {
    const raised = levels[seat] + gain;
    if (raised > HIGHEST_LEVEL) passedA.push(seat);
    levelsAfter[seat] = Math.min(raised, HIGHEST_LEVEL);
  }

  // 11.4: the next seat after the dealer, in play order, on the winning side; the dealer itself last.
  let nextDealer = dealer;
  for (let i = 1; i <= n; i++) {
    const seat = (dealer + i) % n;
    if (winningSeats.includes(seat)) {
      nextDealer = seat;
      break;
    }
  }

  return {
    trickPoints,
    kittyPoints,
    multiplier,
    kittyBonus,
    attackerPoints,
    dealerSideWins,
    gain,
    winningSeats,
    levelsAfter,
    passedA,
    nextDealer,
  };
}
