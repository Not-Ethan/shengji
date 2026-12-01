// Rules audit probes for docs/rules.md sections 2 (table size and derived
// numbers), 3 (cards and points), 4 (levels and passing A) and 12 (winning the
// game). Every expectation here is worked out from the text of docs/rules.md,
// not from the implementation's formulas.

import { describe, expect, it } from 'vitest';
import {
  BIG_JOKER,
  MAX_PLAYERS,
  MIN_PLAYERS,
  SMALL_JOKER,
  SUITS,
  allowedDecks,
  asSingleUnit,
  buildDeck,
  bury,
  call,
  closeDeclarations,
  countByKind,
  ctxOf,
  declare,
  defaultDecks,
  groupOf,
  kindOf,
  makeKind,
  pass,
  play,
  pointsOf,
  pointsOfKind,
  positionOf,
  rankOfKind,
  resolveDecks,
  scoreRound,
  shuffle,
  someLegalFollow,
  sortHand,
  startRound,
  suitOfKind,
  tableMath,
} from '../../src/engine/index';
import type { Call, CardId, RoundState, Step, TableMath } from '../../src/engine/index';
import { formatCards } from '../../src/engine/notation';
import { applyIntent, tick } from '../../src/room/room';
import { buildView } from '../../src/room/view';
import type { RoomState } from '../../src/room/types';
import { c, ctx, dealAll, k, stackedDeck } from '../helpers';
import { T0, act, env, lobbyOf, must as mustRoom, playRound, playUntil, seat, seeded } from '../room/helpers';

// ---------------------------------------------------------------------------
// The section 2 table, worked straight from its wording.

// "the smallest integer K >= N such that (54·D − K) is divisible by N"
const ruleKitty = (n: number, d: number): number => {
  for (let kitty = n; ; kitty++) if ((54 * d - kitty) % n === 0) return kitty;
};
const ruleHand = (n: number, d: number): number => (54 * d - ruleKitty(n, d)) / n;
const ruleFriends = (n: number): number => Math.floor(n / 2) - 1;
// "The app offers only deck counts for which H ≤ 33". A deck count is a
// positive integer; 12 is far past the last count any table of 4..16 can use.
const ruleAllowed = (n: number): number[] => {
  const out: number[] = [];
  for (let d = 1; d <= 40; d++) if (ruleHand(n, d) <= 33) out.push(d);
  return out;
};

const range = (from: number, to: number): number[] => Array.from({ length: to - from + 1 }, (_, i) => from + i);
const TABLES = range(4, 16);

const must = (s: Step): RoundState => {
  if (!s.ok) throw new Error(s.error);
  return s.state;
};

// The section 11.3 result and section 12 passing A, from the rules text.
function ruleResult(p: number, d: number) {
  const t = 40 * d;
  const s = 20 * d;
  if (p < t) return { dealerSideWins: true, gain: p === 0 ? 3 : p < s ? 2 : 1 };
  return { dealerSideWins: false, gain: Math.floor((p - t) / s) };
}

// 11.4: the next player after the dealer, in play order, on the winning side;
// the dealer when they won alone.
function ruleNextDealer(dealer: number, winners: readonly number[], n: number): number {
  for (let i = 1; i <= n; i++) if (winners.includes((dealer + i) % n)) return (dealer + i) % n;
  return dealer;
}

// ---------------------------------------------------------------------------
// Section 2

describe('§2 table size and derived numbers', () => {
  it('§2 every derived quantity follows its formula for every N from 4 to 16 and every D from 1 to 12', () => {
    for (const n of TABLES) {
      for (let d = 1; d <= 12; d++) {
        const m = tableMath(n, d);
        const where = `N=${n} D=${d}`;
        expect(m.players, where).toBe(n);
        expect(m.decks, where).toBe(d);
        expect(m.totalCards, where).toBe(54 * d);
        expect(m.kitty, where).toBe(ruleKitty(n, d));
        expect(m.hand, where).toBe(ruleHand(n, d));
        expect(m.friends, where).toBe(ruleFriends(n));
        expect(m.totalPoints, where).toBe(100 * d);
        expect(m.threshold, where).toBe(40 * d);
        expect(m.step, where).toBe(20 * d);
        // Total points in play are really 100·D: count them on the cards.
        expect(pointsOf(buildDeck(d)), where).toBe(m.totalPoints);
      }
    }
  });

  it('§2 the examples table, row by row', () => {
    const rows: [number, number, number, number, number, number, number][] = [
      [4, 2, 4, 26, 1, 80, 40],
      [5, 2, 8, 20, 1, 80, 40],
      [6, 3, 6, 26, 2, 120, 60],
      [7, 3, 8, 22, 2, 120, 60],
      [8, 4, 8, 26, 3, 160, 80],
      [15, 7, 18, 24, 6, 280, 140],
    ];
    for (const [n, d, kitty, hand, friends, threshold, step] of rows) {
      expect(tableMath(n, d), `N=${n} D=${d}`).toMatchObject({ kitty, hand, friends, threshold, step });
    }
  });

  it('§2 the examples table holds in a real room: each player is dealt H cards and K are set aside', () => {
    const rows: [number, number, number, number][] = [[4, 2, 4, 26], [5, 2, 8, 20], [6, 3, 6, 26], [7, 3, 8, 22], [8, 4, 8, 26], [15, 7, 18, 24]];
    for (const [n, d, kitty, hand] of rows) {
      let { state: s, conns } = lobbyOf(range(1, n).map((i) => `P${i}`));
      s = mustRoom(act(s, conns[0], { t: 'settings', decks: d, speed: 'fast' })).state;
      s = mustRoom(act(s, conns[0], { t: 'start' })).state;
      expect(s.decks).toBe(d);
      const dealt = tick(s, { now: T0 + 250 * hand, rng: () => 0.5 }).state;
      const r = dealt.round!;
      expect(r.phase, `N=${n}`).toBe('declaring');
      expect(r.hands.map((h) => h.length), `N=${n}`).toEqual(new Array(n).fill(hand));
      expect(r.kitty, `N=${n}`).toHaveLength(kitty);
      const v = buildView(dealt, 'p1', new Set(), 'test');
      expect(v.round!.kittySize).toBe(kitty);
      expect(v.round!.handSizes).toEqual(new Array(n).fill(hand));
    }
  });

  it('§2 F = floor(N/2) − 1 leaves the dealer side at most floor(N/2) players, the odd player going to the attackers', () => {
    for (const n of TABLES) {
      const f = tableMath(n, defaultDecks(n)).friends;
      expect(1 + f).toBe(Math.floor(n / 2));
      expect(n - (1 + f)).toBe(Math.ceil(n / 2));
    }
  });

  it('§2 the default D is floor(N/2) and gives H ≤ 26, for every table size, in the room with the "auto" setting', () => {
    for (const n of TABLES) {
      expect(defaultDecks(n)).toBe(Math.floor(n / 2));
      expect(ruleHand(n, Math.floor(n / 2))).toBeLessThanOrEqual(26);
      let { state: s, conns } = lobbyOf(range(1, n).map((i) => `P${i}`));
      expect(s.settings.decks).toBe('auto');
      const lobbyView = buildView(s, 'p1', new Set(), 'test');
      expect(lobbyView.decks, `N=${n}`).toBe(Math.floor(n / 2));
      expect(lobbyView.math, `N=${n}`).toEqual(tableMath(n, Math.floor(n / 2)));
      s = mustRoom(act(s, conns[0], { t: 'start' })).state;
      expect(s.decks, `N=${n}`).toBe(Math.floor(n / 2));
      expect(s.round!.math, `N=${n}`).toEqual(tableMath(n, Math.floor(n / 2)));
    }
  });

  it('§2 the lobby offers exactly the deck counts with H ≤ 33, for every table size (engine and room)', () => {
    for (const n of TABLES) {
      const expected = ruleAllowed(n);
      expect(allowedDecks(n), `N=${n}`).toEqual(expected);
      const { state: s, conns } = lobbyOf(range(1, n).map((i) => `P${i}`));
      expect(buildView(s, 'p1', new Set(), 'test').allowedDecks, `N=${n}`).toEqual(expected);
      for (let d = 0; d <= 13; d++) {
        const o = act(s, conns[0], { t: 'settings', decks: d });
        if (expected.includes(d)) {
          expect(o.error, `N=${n} D=${d}`).toBeNull();
          expect(o.state.settings.decks).toBe(d);
          expect(resolveDecks(d, n)).toBe(d);
          const v = buildView(o.state, 'p1', new Set(), 'test');
          expect(v.decks).toBe(d);
          expect(v.math).toEqual(tableMath(n, d));
        } else {
          expect(o.error, `N=${n} D=${d}`).toBe('bad-setting');
        }
      }
    }
  });

  it('§2 "a 4-player table may use 1 or 2 decks, and a 5-player table 1, 2 or 3": games start with each, and no more', () => {
    for (const [n, ok, bad] of [[4, [1, 2], 3], [5, [1, 2, 3], 4]] as [number, number[], number][]) {
      for (const d of ok) {
        let { state: s, conns } = lobbyOf(range(1, n).map((i) => `P${i}`));
        s = mustRoom(act(s, conns[0], { t: 'settings', decks: d })).state;
        s = mustRoom(act(s, conns[0], { t: 'start' })).state;
        expect(s.round!.math).toEqual(tableMath(n, d));
        expect(s.round!.math.hand).toBeLessThanOrEqual(33);
      }
      const { state: s, conns } = lobbyOf(range(1, n).map((i) => `P${i}`));
      expect(act(s, conns[0], { t: 'settings', decks: bad }).error).toBe('bad-setting');
      expect(ruleHand(n, bad)).toBeGreaterThan(33);
    }
  });

  it('§2 N ≥ 4: a game cannot start with three players; the app caps the table at 16', () => {
    let { state: s, conns } = lobbyOf(['A', 'B', 'C']);
    expect(act(s, conns[0], { t: 'start' }).error).toBe('too-few-players');
    s = seat(s, 'D', 'tok-D').state;
    expect(act(s, conns[0], { t: 'start' }).error).toBeNull();
    ({ state: s } = lobbyOf(range(1, 16).map((i) => `P${i}`)));
    expect(s.players).toHaveLength(MAX_PLAYERS);
    const seventeenth = applyIntent(s, { token: null, playerId: null }, { t: 'hello', token: 'late', build: 'test' }, env(T0));
    expect(applyIntent(s, seventeenth.conn, { t: 'join', name: 'Late' }, env(T0)).error).toBe('room-full');
    expect(MIN_PLAYERS).toBe(4);
  });

  it('§2 a deck count picked for a larger table that the table no longer allows falls back to the floor(N/2) default', () => {
    // Five players pick 3 decks; one leaves; a 4-player table may not use 3.
    let { state: s, conns } = lobbyOf(['A', 'B', 'C', 'D', 'E']);
    s = mustRoom(act(s, conns[0], { t: 'settings', decks: 3 })).state;
    s = mustRoom(act(s, conns[4], { t: 'leave' })).state;
    s = mustRoom(act(s, conns[0], { t: 'start' })).state;
    expect(s.decks).toBe(2);
    expect(s.round!.math.hand).toBeLessThanOrEqual(33);
  });

  it('§2 the dealer must make exactly F = floor(N/2) − 1 calls, for every table size', () => {
    for (const n of TABLES) {
      const d = 1;
      const math = tableMath(n, d);
      const f = ruleFriends(n);
      let s = dealAll(startRound({ math, levels: new Array(n).fill(2), dealer: 0, deck: shuffle(buildDeck(d), seeded(n)) }));
      s = must(closeDeclarations(s));
      expect(s.hands[0], `N=${n}`).toHaveLength(math.hand + math.kitty);
      s = must(bury(s, 0, s.hands[0].slice(0, math.kitty)));
      expect(s.hands[0], `N=${n}`).toHaveLength(math.hand);
      const calls = (count: number): Call[] => range(0, count - 1).map((kind) => ({ kind, together: 1, occurrence: 1 }));
      expect(call(s, 0, calls(f - 1)), `N=${n}`).toEqual({ ok: false, error: 'wrong-number' });
      expect(call(s, 0, calls(f + 1)), `N=${n}`).toEqual({ ok: false, error: 'wrong-number' });
      const ok = call(s, 0, calls(f));
      expect(ok.ok, `N=${n}`).toBe(true);
    }
  });

  it('§2 empty and short inputs: the dealer buries exactly K (not 0, not K − 1, not K + 1) and makes F calls (not none)', () => {
    const math = tableMath(4, 1);
    let s = must(closeDeclarations(dealAll(startRound({ math, levels: [2, 2, 2, 2], dealer: 2, deck: shuffle(buildDeck(1), seeded(77)) }))));
    expect(s.dealer).toBe(2);
    const hand = s.hands[2];
    expect(hand).toHaveLength(18);
    expect(bury(s, 2, [])).toEqual({ ok: false, error: 'wrong-count' });
    expect(bury(s, 2, hand.slice(0, 5))).toEqual({ ok: false, error: 'wrong-count' });
    expect(bury(s, 2, hand.slice(0, 7))).toEqual({ ok: false, error: 'wrong-count' });
    s = must(bury(s, 2, hand.slice(0, 6)));
    expect(s.kitty).toHaveLength(6);
    expect(call(s, 2, [])).toEqual({ ok: false, error: 'wrong-number' });
  });

  it('§2 sixteen players with one deck (K = 22, H = 2): the deal, the kitty and the burying all work', () => {
    const math = tableMath(16, 1);
    expect(math).toMatchObject({ kitty: 22, hand: 2, friends: 7 });
    let s = dealAll(startRound({ math, levels: new Array(16).fill(2), dealer: null, deck: shuffle(buildDeck(1), seeded(4)) }));
    expect(s.hands.every((h) => h.length === 2)).toBe(true);
    expect(s.kitty).toHaveLength(22);
    s = must(closeDeclarations(s));
    expect(s.hands[s.dealer!]).toHaveLength(24);
    expect(bury(s, s.dealer!, s.hands[s.dealer!].slice(0, 21))).toEqual({ ok: false, error: 'wrong-count' });
    s = must(bury(s, s.dealer!, s.hands[s.dealer!].slice(0, 22)));
    expect(s.hands.every((h) => h.length === 2)).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// Section 2 in whole rounds: every table size and every deck count the lobby
// offers, played through the room by the engine's bot, then checked against
// the rules from what everyone saw.

const roundsChecked: string[] = [];

interface Tracked {
  piles: number[];
  friends: number[];
  trickCards: CardId[];
  trickPoints: number;
  lastWinner: number;
  lastLeadCount: number;
  tricks: number;
  sawDeal: boolean;
  sawBury: boolean;
  sawCall: boolean;
}

function checkRound(s: RoomState, conns: ReturnType<typeof lobbyOf>['conns'], n: number, d: number, seed: number) {
  const math = tableMath(n, d);
  const H = ruleHand(n, d);
  const K = ruleKitty(n, d);
  const F = ruleFriends(n);
  const startLevels = s.players.map((p) => p.level);
  const startDealer = s.round!.dealer;
  const t: Tracked = { piles: new Array(n).fill(0), friends: [], trickCards: [], trickPoints: 0, lastWinner: -1, lastLeadCount: 0, tricks: 0, sawDeal: false, sawBury: false, sawCall: false };
  const where = `N=${n} D=${d} seed=${seed}`;

  // §4: the level rank is the dealer's level (level 2 in a first round, when everyone is at 2).
  expect(s.round!.level, where).toBe(startDealer === null ? 2 : startLevels[startDealer]);

  const observe = (room: RoomState) => {
    const r = room.round!;
    if (!t.sawDeal && r.phase === 'declaring') {
      t.sawDeal = true;
      if (r.hands.some((h) => h.length !== H)) throw new Error(`${where}: hands ${r.hands.map((h) => h.length)} after the deal, expected ${H}`);
      if (r.kitty.length !== K) throw new Error(`${where}: kitty ${r.kitty.length}, expected ${K}`);
    }
    if (!t.sawBury && r.phase === 'burying') {
      t.sawBury = true;
      const dealer = r.dealer!;
      if (r.hands[dealer].length !== H + K) throw new Error(`${where}: dealer holds ${r.hands[dealer].length} while burying`);
    }
    if (!t.sawCall && r.phase === 'calling') {
      t.sawCall = true;
      if (r.kitty.length !== K) throw new Error(`${where}: buried ${r.kitty.length}`);
      if (r.hands.some((h) => h.length !== H)) throw new Error(`${where}: hands ${r.hands.map((h) => h.length)} after burying`);
    }
    if (r.phase !== 'playing' && r.phase !== 'done') return;
    const dealer = r.dealer!;
    for (const f of r.friends) {
      if (!t.friends.includes(f)) {
        t.friends.push(f);
        t.piles[f] = 0; // 10.3: a new friend's captured points are thrown out
      }
    }
    if (r.tricksPlayed > t.tricks) {
      t.tricks = r.tricksPlayed;
      const lt = r.lastTrick!;
      const cards = lt.plays.flatMap((p) => p.cards);
      t.trickCards.push(...cards);
      const pts = pointsOf(cards);
      t.trickPoints += pts;
      t.lastWinner = lt.winner;
      t.lastLeadCount = lt.plays[0].cards.length;
      if (lt.winner !== dealer && !t.friends.includes(lt.winner)) t.piles[lt.winner] += pts;
    }
  };

  // Stop at the calls: F − 1 and F + 1 calls are refused through the room.
  let driven = playUntil(s, conns, seeded(seed), (x) => x.round!.phase === 'calling', { after: observe });
  s = driven.state;
  const r0 = s.round!;
  const dealerConn = conns.find((cn) => s.players.findIndex((p) => p.id === cn.playerId) === r0.dealer)!;
  const calls = (count: number): Call[] => range(0, count - 1).map((kind) => ({ kind, together: 1, occurrence: 1 }));
  expect(act(s, dealerConn, { t: 'call', calls: calls(F - 1) }, driven.now + 1).error, where).toBe('wrong-number');
  expect(act(s, dealerConn, { t: 'call', calls: calls(F + 1) }, driven.now + 1).error, where).toBe('wrong-number');
  if (startDealer !== null) expect(r0.dealer, `${where}: 5.1 later round keeps the dealer`).toBe(startDealer);

  driven = playRound(s, conns, seeded(seed + 1), { now: driven.now + 2, after: observe });
  s = driven.state;
  const r = s.round!;
  const res = r.result!;
  const dealer = r.dealer!;
  expect(r.phase, where).toBe('done');
  expect(r.calls, where).toHaveLength(F);

  // Every card was played to a trick or buried, exactly once; 100·D points in all.
  expect([...t.trickCards, ...r.kitty].sort((a, b) => a - b), where).toEqual(buildDeck(d));
  expect(t.trickPoints + pointsOf(r.kitty), where).toBe(100 * d);
  expect(r.kitty, where).toHaveLength(K);

  // 2: the dealer side never has more than floor(N/2) players.
  expect(new Set(r.friends).size, where).toBe(r.friends.length);
  expect(r.friends, where).not.toContain(dealer);
  expect(1 + r.friends.length, where).toBeLessThanOrEqual(Math.floor(n / 2));

  // 11.1–11.4, 12 recomputed from what everyone saw.
  const attacker = (seat: number) => seat !== dealer && !r.friends.includes(seat);
  let p = 0;
  for (let seat = 0; seat < n; seat++) if (attacker(seat)) p += t.piles[seat];
  if (attacker(t.lastWinner)) p += pointsOf(r.kitty) * t.lastLeadCount;
  expect(res.attackerPoints, where).toBe(p);
  const { dealerSideWins, gain } = ruleResult(p, d);
  expect(res.dealerSideWins, where).toBe(dealerSideWins);
  expect(res.gain, where).toBe(gain);
  const winners = range(0, n - 1).filter((seat) => attacker(seat) !== dealerSideWins);
  expect(res.winningSeats, where).toEqual(winners);
  const passed = winners.filter((seat) => startLevels[seat] + gain > 14);
  expect(res.passedA, where).toEqual(passed);
  expect(s.players.map((pl) => pl.level), where).toEqual(startLevels.map((lv, seat) => (winners.includes(seat) ? Math.min(14, lv + gain) : lv)));
  expect(res.nextDealer, where).toBe(ruleNextDealer(dealer, winners, n));
  if (passed.length > 0) {
    expect(s.phase, where).toBe('gameOver');
    expect(s.winners, where).toEqual(passed);
  } else {
    expect(s.phase, where).toBe('roundEnd');
    expect(s.winners, where).toBeNull();
  }
  expect(math.decks).toBe(d);
  // The observer really saw each stage.
  expect([t.sawDeal, t.sawBury, t.sawCall], where).toEqual([true, true, true]);
  expect(t.tricks, where).toBe(r.tricksPlayed);
  expect(t.tricks, where).toBeGreaterThanOrEqual(1);
  expect(t.tricks, where).toBeLessThanOrEqual(H);
  roundsChecked.push(`${n}x${d}:${t.tricks}${passed.length > 0 ? 'A' : ''}`);
  return { state: s, now: driven.now };
}

describe('§2 whole rounds at every table size and every deck count the lobby offers', () => {
  for (const n of TABLES) {
    it(`§2 N=${n}: every allowed D deals H, sets aside K, buries K, takes F calls, keeps 100·D points, and scores by the rules (first and later round)`, () => {
      for (const d of ruleAllowed(n)) for (let rep = 0; rep < 4; rep++) {
        const seed = 1000 * n + 10 * d + rep;
        let { state: s, conns } = lobbyOf(range(1, n).map((i) => `P${i}`));
        s = mustRoom(act(s, conns[0], { t: 'settings', decks: d, speed: 'fast' })).state;
        s = mustRoom(applyIntent(s, conns[0], { t: 'start' }, env(T0, [], seed))).state;
        expect(s.round!.math).toEqual(tableMath(n, d));
        const first = checkRound(s, conns, n, d, seed);
        s = first.state;
        if (s.phase !== 'roundEnd') continue;
        // A later round: give the seats mixed levels (levels belong to players), then deal again.
        const res = s.round!.result!;
        // Mixed levels high up the ladder (levels belong to players), so that passing A comes up often.
        const lv = seeded(seed + 99);
        s = { ...s, players: s.players.map((pl) => ({ ...pl, level: rep === 0 ? pl.level : 10 + Math.floor(lv() * 5) })) };
        s = mustRoom(applyIntent(s, conns[0], { t: 'nextRound' }, env(first.now + 10, [], seed + 7))).state;
        expect(s.round!.dealer).toBe(res.nextDealer);
        expect(s.round!.level).toBe(s.players[res.nextDealer].level);
        expect(s.round!.firstRound).toBe(false);
        checkRound(s, conns, n, d, seed + 3);
      }
      const here = roundsChecked.filter((x) => x.startsWith(`${n}x`));
      expect(here.length).toBeGreaterThanOrEqual(4 * ruleAllowed(n).length);
      console.log(`N=${n}: ${here.join(' ')}`);
    }, 240_000);
  }
});

// ---------------------------------------------------------------------------
// Section 3

describe('§3 cards and points', () => {
  it('§3 each deck is 52 suited cards (♠ ♥ ♣ ♦ × 2..A) plus a small and a big joker; D decks hold D identical copies of every card', () => {
    for (let d = 1; d <= 10; d++) {
      const deck = buildDeck(d);
      expect(deck).toHaveLength(54 * d);
      const byKind = countByKind(deck);
      expect(Object.keys(byKind)).toHaveLength(54);
      for (const ids of Object.values(byKind)) expect(ids).toHaveLength(d);
      const suited = deck.filter((id) => suitOfKind(kindOf(id)) !== null);
      expect(suited).toHaveLength(52 * d);
      for (const suit of SUITS) {
        for (let rank = 2; rank <= 14; rank++) {
          expect(deck.filter((id) => kindOf(id) === makeKind(suit, rank))).toHaveLength(d);
        }
      }
      expect(deck.filter((id) => kindOf(id) === SMALL_JOKER)).toHaveLength(d);
      expect(deck.filter((id) => kindOf(id) === BIG_JOKER)).toHaveLength(d);
    }
  });

  it('§3 every 5 is worth 5, every 10 and every K is worth 10, nothing else (jokers, A, J, Q, the rest) scores', () => {
    for (const suit of SUITS) {
      for (let rank = 2; rank <= 14; rank++) {
        const expected = rank === 5 ? 5 : rank === 10 || rank === 13 ? 10 : 0;
        expect(pointsOfKind(makeKind(suit, rank)), `${rank}${suit}`).toBe(expected);
      }
    }
    expect(pointsOfKind(SMALL_JOKER)).toBe(0);
    expect(pointsOfKind(BIG_JOKER)).toBe(0);
    expect(pointsOf(c('5S 5H 5C 5D 10S 10H 10C 10D KS KH KC KD'))).toBe(100);
  });

  it('§3 ranks run 2 3 … 10 J Q K A low to high inside a plain suit, with the level rank at 2 and at A', () => {
    // Level 2: 3 lowest, A highest. Level A: 2 lowest, K highest.
    const order = (level: number, ranks: number[]) => ranks.map((r) => positionOf(makeKind('H', r), ctx(level, 'S')));
    const lv2 = order(2, range(3, 14));
    const lvA = order(14, range(2, 13));
    for (let i = 1; i < lv2.length; i++) expect(lv2[i]).toBe(lv2[i - 1] + 1);
    for (let i = 1; i < lvA.length; i++) expect(lvA[i]).toBe(lvA[i - 1] + 1);
    expect(groupOf(makeKind('H', 2), ctx(2, 'S'))).toBe('T');
    expect(groupOf(makeKind('H', 14), ctx(14, 'S'))).toBe('T');
    expect(groupOf(makeKind('H', 14), ctx(2, 'S'))).toBe('H');
    expect(groupOf(makeKind('H', 2), ctx(14, 'S'))).toBe('H');
  });

  it('§3 identical means same suit and rank, or both small jokers, or both big jokers: only identical cards make a pair or wider set', () => {
    const x = ctx(7, 'S');
    expect(asSingleUnit(c('9H 9H'), x)).toMatchObject({ width: 2, length: 1 });
    expect(asSingleUnit(c('SJ SJ'), x)).toMatchObject({ width: 2, length: 1 });
    expect(asSingleUnit(c('BJ BJ BJ'), x)).toMatchObject({ width: 3, length: 1 });
    expect(asSingleUnit(c('SJ BJ'), x)).toBeNull();
    expect(asSingleUnit(c('9H 9D'), x)).toBeNull();
    // Off-suit level cards share a position but are not identical, in a suit round and in no-trump.
    expect(asSingleUnit(c('7H 7D'), x)).toBeNull();
    expect(asSingleUnit(c('7H 7D'), ctx(7, 'NT'))).toBeNull();
    expect(asSingleUnit(c('7S 7H'), ctx(7, 'NT'))).toBeNull();
    // With D decks there are D copies: ten decks make a set of ten.
    expect(asSingleUnit(c(Array(10).fill('AD').join(' ')), x)).toMatchObject({ width: 10, length: 1 });
  });

  // A level card that is also a point card still scores when an attacker wins it.
  for (const level of [5, 10, 13]) {
    it(`§3/§4 with level rank ${level} the level cards keep their points: an attacker trumping with the off-suit level card takes them`, () => {
      const R = (r: number) => (r === 14 ? 'A' : r === 13 ? 'K' : r === 12 ? 'Q' : r === 11 ? 'J' : String(r));
      const suitCards = (suit: string, skip: number[]) => range(2, 14).filter((r) => !skip.includes(r)).map((r) => R(r) + suit).join(' ');
      const L = R(level);
      const hands = [
        suitCards('S', [level]),          // dealer: every spade but the level spade
        suitCards('H', [2]),              // seat 1: every heart but 2H, so the level heart is its only trump
        suitCards('C', [level]),
        suitCards('D', [level]),
      ];
      const kitty = `${L}S 2H ${L}C ${L}D SJ BJ`;
      const math = tableMath(4, 1);
      let s = dealAll(startRound({ math, levels: [level, 2, 2, 2], dealer: 0, deck: stackedDeck(hands, kitty) }));
      expect(s.level).toBe(level);
      s = must(closeDeclarations(s)); // nobody declares: the level spade is the first level card turned up
      expect(s.trump).toBe('S');
      s = must(bury(s, 0, c('2H 2S 3S 4S 6S 7S')));
      s = must(call(s, 0, [{ kind: k('BJ'), together: 1, occurrence: 1 }])); // the dealer's own: never answered
      const seat2card = level === 13 ? 'AC' : 'KC';
      const seat3card = level === 10 ? 'AD' : '10D';
      s = must(play(s, 0, c('8S')));
      s = must(play(s, 1, c(`${L}H`)));
      s = must(play(s, 2, c(seat2card)));
      s = must(play(s, 3, c(seat3card)));
      const worth = (r: string) => (r.startsWith('5') ? 5 : r.startsWith('10') || r.startsWith('K') ? 10 : 0);
      const expected = worth(`${L}H`) + worth(seat2card) + worth(seat3card);
      expect(s.lastTrick!.winner).toBe(1);
      expect(s.lastTrick!.points).toBe(expected);
      expect(s.piles).toEqual([0, expected, 0, 0]);
    });
  }
});

// ---------------------------------------------------------------------------
// Section 4

describe('§4 levels', () => {
  it('§4 everyone starts at level 2: on joining, on starting, and after a new game', () => {
    let { state: s, conns } = lobbyOf(['A', 'B', 'C', 'D', 'E']);
    expect(s.players.every((p) => p.level === 2)).toBe(true);
    s = mustRoom(act(s, conns[0], { t: 'start' })).state;
    expect(s.round!.levels).toEqual([2, 2, 2, 2, 2]);
    expect(s.round!.level).toBe(2);
    s = { ...s, phase: 'gameOver', winners: [0], players: s.players.map((p, i) => ({ ...p, level: [14, 9, 3, 14, 7][i] })) };
    s = mustRoom(act(s, conns[0], { t: 'newGame' })).state;
    expect(s.players.map((p) => p.level)).toEqual([2, 2, 2, 2, 2]);
    s = mustRoom(act(s, conns[0], { t: 'start' })).state;
    expect(s.round!).toMatchObject({ level: 2, levels: [2, 2, 2, 2, 2], firstRound: true, dealer: null });
  });

  it('§4 the level rank is the dealer\'s level, whichever seat deals (including the last seat), and its four suits are all level cards', () => {
    const n = 6;
    const levels = [3, 14, 2, 9, 13, 11];
    const math = tableMath(n, 3);
    for (let dealer = 0; dealer < n; dealer++) {
      const s = startRound({ math, levels, dealer, deck: shuffle(buildDeck(3), seeded(dealer + 1)) });
      expect(s.level).toBe(levels[dealer]);
      for (const trump of ['S', 'H', 'C', 'D', 'NT'] as const) {
        const x = ctx(s.level, trump);
        for (const suit of SUITS) expect(groupOf(makeKind(suit, levels[dealer]), x)).toBe('T');
        // Another seat's level is just a rank this round.
        const other = levels[(dealer + 1) % n];
        if (other !== levels[dealer]) {
          for (const suit of SUITS) {
            if (suit !== trump) expect(groupOf(makeKind(suit, other), x)).toBe(suit);
          }
        }
      }
    }
  });

  it('§4 a later round: only the dealer\'s level rank can declare; another player\'s own level is not a level card', () => {
    const math = tableMath(4, 2);
    const two = (suit: string) => range(2, 14).flatMap((r) => [r, r]).map((r) => (r === 14 ? 'A' : r === 13 ? 'K' : r === 12 ? 'Q' : r === 11 ? 'J' : String(r)) + suit).join(' ');
    let s = dealAll(startRound({ math, levels: [9, 5, 2, 14], dealer: 1, deck: stackedDeck([two('S'), two('H'), two('C'), two('D')], 'SJ SJ BJ BJ') }));
    expect(s.level).toBe(5);
    expect(declare(s, 0, c('9S'))).toEqual({ ok: false, error: 'not-level-or-joker' }); // seat 0's own level
    expect(declare(s, 3, c('AD'))).toEqual({ ok: false, error: 'not-level-or-joker' }); // seat 3's own level
    s = must(declare(s, 3, c('5D 5D')));
    s = must(closeDeclarations(s));
    expect(s).toMatchObject({ dealer: 1, trump: 'D', level: 5 });
    expect(ctxOf(s)).toEqual(ctx(5, 'D'));
  });

  it('§4 levels belong to players, not teams: each winner moves up from their own level', () => {
    const r = scoreRound({
      math: tableMath(6, 3), levels: [4, 13, 2, 9, 11, 7], dealer: 3, friends: [5, 0], piles: [0, 25, 10, 0, 20, 0],
      kitty: c('3D 4D 6D 7D 8D 9D'), lastTrickWinner: 3, lastLeadCount: 1,
    });
    // P = 25 + 10 + 20 = 55 < S = 60: the dealer side gains 2 each.
    expect(r).toMatchObject({ attackerPoints: 55, dealerSideWins: true, gain: 2, winningSeats: [0, 3, 5] });
    expect(r.levelsAfter).toEqual([6, 13, 2, 11, 11, 9]);
    expect(r.passedA).toEqual([]);
  });

  it('§4 "a player at K who gains 2 levels passes A"; at Q gaining 2 reaches A and does not', () => {
    const base = { math: tableMath(4, 2), dealer: 0, friends: [2], kitty: c('3D 4D 6D 7D'), lastTrickWinner: 0, lastLeadCount: 1 };
    // P = 5: 0 < P < S = 40, so +2 for the dealer side.
    const r = scoreRound({ ...base, levels: [13, 2, 12, 2], piles: [0, 5, 0, 0] });
    expect(r).toMatchObject({ gain: 2, passedA: [0], winningSeats: [0, 2] });
    // One level short of A, gaining exactly one: reaches A, does not pass it.
    const one = scoreRound({ ...base, levels: [13, 2, 14, 2], piles: [0, 40, 0, 0] });
    expect(one).toMatchObject({ gain: 1, passedA: [2] });
    const reach = scoreRound({ ...base, levels: [13, 2, 13, 2], piles: [0, 40, 0, 0] });
    expect(reach).toMatchObject({ gain: 1, passedA: [] });
  });

  it('§4 a round at level rank A plays to its end and moves nobody past A by a zero gain', () => {
    // Attackers take exactly T: they win with no level change, so nobody passes A.
    const r = scoreRound({
      math: tableMath(5, 2), levels: [14, 14, 14, 14, 14], dealer: 2, friends: [4], piles: [30, 50, 0, 0, 0],
      kitty: c('3D 4D 6D 7D 8D 9D JD QD'), lastTrickWinner: 2, lastLeadCount: 1,
    });
    expect(r).toMatchObject({ attackerPoints: 80, dealerSideWins: false, gain: 0, winningSeats: [0, 1, 3], passedA: [], nextDealer: 3 });
  });
});

// ---------------------------------------------------------------------------
// Section 12, through the room with a stacked deal.

// Four players, one deck, a later round dealt by `dealer` with these levels,
// on this stacked deck, inside a started room. The room's round is replaced by
// the stacked one; everything after goes through applyIntent and tick.
function stackedRoom(levels: number[], dealer: number, hands: string[], kitty: string) {
  let { state: s, conns } = lobbyOf(['A', 'B', 'C', 'D']);
  s = mustRoom(act(s, conns[0], { t: 'settings', decks: 1, speed: 'fast' })).state;
  s = mustRoom(act(s, conns[0], { t: 'start' })).state;
  const math = tableMath(4, 1);
  s = {
    ...s,
    players: s.players.map((p, i) => ({ ...p, level: levels[i] })),
    roundNumber: 5,
    round: startRound({ math, levels, dealer, deck: stackedDeck(hands, kitty) }),
  };
  // Deal everything and let the declaration window run out with nobody declaring.
  s = tick(s, { now: T0 + 250 * 12, rng: () => 0.5 }).state;
  s = tick(s, { now: s.declareEndsAt!, rng: () => 0.5 }).state;
  return { state: s, conns };
}

const connOfSeat = (s: RoomState, conns: ReturnType<typeof lobbyOf>['conns'], seatIndex: number) =>
  conns.find((cn) => s.players.findIndex((p) => p.id === cn.playerId) === seatIndex)!;

// Plays out the round: a seat that leads plays leadFor(seat, state), a seat that
// follows plays followFor(seat, state) or the first legal follow.
function playOut(
  start: RoomState,
  conns: ReturnType<typeof lobbyOf>['conns'],
  leadFor: (seat: number, r: RoundState) => CardId[],
  followFor: (seat: number, r: RoundState) => CardId[] | null = () => null,
) {
  let s = start;
  let now = T0 + 100_000;
  const events: unknown[] = [];
  while (s.phase === 'round' && s.round!.phase === 'playing') {
    const r = s.round!;
    const who = r.turn!;
    const cards = r.trick === null ? leadFor(who, r) : (followFor(who, r) ?? someLegalFollow(r.trick.units, r.hands[who], ctxOf(r)));
    const o = mustRoom(applyIntent(s, connOfSeat(s, conns, who), { t: 'play', cards }, env((now += 10))));
    events.push(...o.events);
    s = o.state;
  }
  return { state: s, events };
}

describe('§12 winning the game', () => {
  it('§12 the dealer side wins with P = 0: the dealer at Q gains 3 and passes A (game over); the friend at J reaches A and does not', () => {
    // Trump spades, level Q. The dealer is dealt every trump but six low spades,
    // which are the kitty; nobody else holds a trump, so the dealer wins every trick.
    const hands = [
      'BJ SJ QS QH QC QD AS KS JS 10S 9S 8S',
      'AH KH JH 10H 9H 8H 7H 6H 5H 4H 3H 2H',
      'AC KC JC 10C 9C 8C 7C 6C 5C 4C 3C 2C',
      'AD KD JD 10D 9D 8D 7D 6D 5D 4D 3D 2D',
    ];
    let { state: s, conns } = stackedRoom([12, 11, 2, 2], 0, hands, '7S 6S 5S 4S 3S 2S');
    let r = s.round!;
    expect(r).toMatchObject({ phase: 'burying', dealer: 0, trump: 'S', level: 12 });
    s = mustRoom(act(s, connOfSeat(s, conns, 0), { t: 'bury', cards: c('7S 6S 4S 3S 2S 8S') })).state;
    s = mustRoom(act(s, connOfSeat(s, conns, 0), { t: 'call', calls: [{ kind: k('AH'), together: 1, occurrence: 1 }] })).state;
    const played = playOut(s, conns, (seat, rr) => sortHand(rr.hands[seat], ctxOf(rr)).slice(0, 1));
    s = played.state;
    r = s.round!;
    const res = r.result!;
    expect(r.friends).toEqual([1]);
    expect(res).toMatchObject({ attackerPoints: 0, dealerSideWins: true, gain: 3, winningSeats: [0, 1], levelsAfter: [14, 14, 2, 2], passedA: [0] });
    expect(s.phase).toBe('gameOver');
    expect(s.winners).toEqual([0]);
    expect(played.events.at(-1)).toEqual({ type: 'gameOver', winners: [0] });
    expect(s.players.map((p) => p.level)).toEqual([14, 14, 2, 2]);
  });

  it('§12 attackers pass A too, and two who pass A in the same round share the win', () => {
    // Trump spades, level Q. Seat 1 (an attacker) holds twelve high trumps and
    // wins every trick; the dealer's call names the dealer's own card, so the
    // dealer plays alone and every other seat is an attacker. P = 100 > T + 3S.
    const hands = [
      'AH KH JH 10H 9H 8H 7H 6H 5H 4H 3H 2H',
      'BJ SJ QS QH QC QD AS KS JS 10S 9S 8S',
      'AC KC JC 10C 9C 8C 7C 6C 5C 4C 3C 2C',
      'AD KD JD 10D 9D 8D 7D 6D 5D 4D 3D 2D',
    ];
    let { state: s, conns } = stackedRoom([12, 12, 11, 13], 0, hands, '7S 6S 5S 4S 3S 2S');
    expect(s.round!).toMatchObject({ phase: 'burying', dealer: 0, trump: 'S', level: 12 });
    s = mustRoom(act(s, connOfSeat(s, conns, 0), { t: 'bury', cards: c('2H 3H 4H 6H 7H 8H') })).state; // no points buried
    s = mustRoom(act(s, connOfSeat(s, conns, 0), { t: 'call', calls: [{ kind: k('AH'), together: 1, occurrence: 1 }] })).state;
    const played = playOut(
      s,
      conns,
      (seat, rr) => (seat === 0 ? c('AH') : sortHand(rr.hands[seat], ctxOf(rr)).slice(0, 1)),
      (seat, rr) => (seat === 1 ? sortHand(rr.hands[1], ctxOf(rr)).slice(-1) : null),
    );
    s = played.state;
    const r = s.round!;
    const res = r.result!;
    expect(r.friends).toEqual([]);
    expect(r.piles[1]).toBe(100);
    // P = 100, T = 40, S = 20: the attackers gain floor(60 / 20) = 3.
    expect(res).toMatchObject({ attackerPoints: 100, dealerSideWins: false, gain: 3, winningSeats: [1, 2, 3] });
    // Seat 1 at Q → past A; seat 2 at J → A exactly; seat 3 at K → past A; the dealer at Q lost.
    expect(res.passedA).toEqual([1, 3]);
    expect(res.levelsAfter).toEqual([12, 14, 14, 14]);
    expect(s.phase).toBe('gameOver');
    expect(s.winners).toEqual([1, 3]);
    expect(played.events.at(-1)).toEqual({ type: 'gameOver', winners: [1, 3] });
  });

  // Four players, one deck, trump spades at this level: the dealer is dealt both
  // jokers, all four level cards and the six highest other spades; the kitty is
  // the six lowest other spades; the others hold their own suits without the
  // level card. Nobody else holds a trump, so the dealer wins every trick.
  const RANK = (r: number) => (r === 14 ? 'A' : r === 13 ? 'K' : r === 12 ? 'Q' : r === 11 ? 'J' : String(r));
  function dealerHoldsEveryTrump(level: number): { hands: string[]; kitty: string } {
    const spades = range(2, 14).filter((r) => r !== level);
    const dealer = ['BJ', 'SJ', ...SUITS.map((suit) => RANK(level) + suit), ...spades.slice(6).map((r) => RANK(r) + 'S')];
    const others = ['H', 'C', 'D'].map((suit) => range(2, 14).filter((r) => r !== level).map((r) => RANK(r) + suit).join(' '));
    return { hands: [dealer.join(' '), ...others], kitty: spades.slice(0, 6).map((r) => RANK(r) + 'S').join(' ') };
  }
  function dealerSweeps(levels: number[]) {
    const level = levels[0];
    const { hands, kitty } = dealerHoldsEveryTrump(level);
    let { state: s, conns } = stackedRoom(levels, 0, hands, kitty);
    expect(s.round!).toMatchObject({ phase: 'burying', dealer: 0, trump: 'S', level });
    s = mustRoom(act(s, connOfSeat(s, conns, 0), { t: 'bury', cards: s.round!.kittyTaken.slice() })).state;
    const called = level === 14 ? 'KH' : 'AH'; // seat 1 holds it: seat 1 becomes the friend
    s = mustRoom(act(s, connOfSeat(s, conns, 0), { t: 'call', calls: [{ kind: k(called), together: 1, occurrence: 1 }] })).state;
    const played = playOut(s, conns, (seat, rr) => sortHand(rr.hands[seat], ctxOf(rr)).slice(0, 1));
    return { ...played, conns };
  }

  it('§12 a gain that reaches A exactly is not passing A: the dealer at J gains 3, the round ends and the next round is dealt', () => {
    const { state: s0, conns } = dealerSweeps([11, 2, 2, 2]);
    let s = s0;
    const res = s.round!.result!;
    expect(s.round!.friends).toEqual([1]);
    expect(res).toMatchObject({ attackerPoints: 0, dealerSideWins: true, gain: 3, winningSeats: [0, 1], levelsAfter: [14, 5, 2, 2], passedA: [], nextDealer: 1 });
    expect(s.phase).toBe('roundEnd');
    expect(s.winners).toBeNull();
    s = mustRoom(act(s, conns[0], { t: 'nextRound' }, T0 + 500_000)).state;
    // 11.4 and 4: the next dealer is seat 1, and the level rank is seat 1's new level.
    expect(s.round!).toMatchObject({ dealer: 1, level: 5, levels: [14, 5, 2, 2], firstRound: false });
  });

  it('§12 level rank A: the dealer at A and the friend at K both pass A in the same round and share the win', () => {
    const { state: s0, conns, events } = dealerSweeps([14, 13, 9, 12]);
    let s = s0;
    const res = s.round!.result!;
    expect(s.round!.friends).toEqual([1]);
    expect(res).toMatchObject({ attackerPoints: 0, dealerSideWins: true, gain: 3, winningSeats: [0, 1], passedA: [0, 1], levelsAfter: [14, 14, 9, 12] });
    expect(s.phase).toBe('gameOver');
    expect(s.winners).toEqual([0, 1]);
    expect(events.at(-1)).toEqual({ type: 'gameOver', winners: [0, 1] });
    // No further round once the game is won; a new game starts everyone at 2.
    expect(act(s, conns[0], { t: 'nextRound' }).error).toBe('wrong-phase');
    s = mustRoom(act(s, conns[0], { t: 'newGame' })).state;
    expect(s.players.map((p) => p.level)).toEqual([2, 2, 2, 2]);
    s = mustRoom(act(s, conns[0], { t: 'start' })).state;
    expect(s.round!).toMatchObject({ level: 2, levels: [2, 2, 2, 2], dealer: null, firstRound: true });
  });

  it('§12 the losing side never passes A, even from A: attackers at A lose to a P = 0 sweep', () => {
    const { state: s } = dealerSweeps([5, 2, 14, 14]);
    const res = s.round!.result!;
    expect(res).toMatchObject({ attackerPoints: 0, dealerSideWins: true, gain: 3, winningSeats: [0, 1], passedA: [], levelsAfter: [8, 5, 14, 14] });
    expect(s.phase).toBe('roundEnd');
  });

  it('§4/§11.4 the dealer in the last seat sweeps: the level rank was the dealer\'s 9, not seat 1\'s 6; the deal wraps to seat 1 at its new level', () => {
    const { hands, kitty } = dealerHoldsEveryTrump(9);
    // Rotate: seat 3 deals with the trump hand; seat 0 holds the hearts (and the called AH).
    const rotated = [hands[1], hands[2], hands[3], hands[0]];
    let { state: s, conns } = stackedRoom([6, 2, 2, 9], 3, rotated, kitty);
    expect(s.round!).toMatchObject({ phase: 'burying', dealer: 3, trump: 'S', level: 9 });
    expect(ctxOf(s.round!)).toEqual(ctx(9, 'S'));
    s = mustRoom(act(s, connOfSeat(s, conns, 3), { t: 'bury', cards: s.round!.kittyTaken.slice() })).state;
    s = mustRoom(act(s, connOfSeat(s, conns, 3), { t: 'call', calls: [{ kind: k('AH'), together: 1, occurrence: 1 }] })).state;
    s = playOut(s, conns, (seat, rr) => sortHand(rr.hands[seat], ctxOf(rr)).slice(0, 1)).state;
    const res = s.round!.result!;
    expect(s.round!.friends).toEqual([0]);
    expect(res).toMatchObject({ attackerPoints: 0, gain: 3, winningSeats: [0, 3], levelsAfter: [9, 2, 2, 12], passedA: [], nextDealer: 0 });
    expect(s.phase).toBe('roundEnd');
    s = mustRoom(act(s, conns[0], { t: 'nextRound' }, T0 + 500_000)).state;
    expect(s.round!).toMatchObject({ dealer: 0, level: 9, levels: [9, 2, 2, 12], firstRound: false });
    const v = buildView(s, 'p2', new Set(), 'test');
    expect(v.players.map((p) => p.level)).toEqual([9, 2, 2, 12]);
    expect(v.round!.level).toBe(9);
  });

  it('§4/§11.4 a dealer whose call is never answered sweeps alone, deals again, and the next level rank is their own new level', () => {
    const { hands, kitty } = dealerHoldsEveryTrump(4);
    let { state: s, conns } = stackedRoom([4, 10, 3, 7], 0, hands, kitty);
    expect(s.round!).toMatchObject({ dealer: 0, level: 4, trump: 'S' });
    s = mustRoom(act(s, connOfSeat(s, conns, 0), { t: 'bury', cards: s.round!.kittyTaken.slice() })).state;
    // The dealer calls its own big joker (one deck: the only copy): never answered.
    s = mustRoom(act(s, connOfSeat(s, conns, 0), { t: 'call', calls: [{ kind: k('BJ'), together: 1, occurrence: 1 }] })).state;
    s = playOut(s, conns, (seat, rr) => sortHand(rr.hands[seat], ctxOf(rr)).slice(0, 1)).state;
    const res = s.round!.result!;
    expect(s.round!.friends).toEqual([]);
    expect(res).toMatchObject({ attackerPoints: 0, dealerSideWins: true, gain: 3, winningSeats: [0], levelsAfter: [7, 10, 3, 7], nextDealer: 0 });
    s = mustRoom(act(s, conns[0], { t: 'nextRound' }, T0 + 500_000)).state;
    expect(s.round!).toMatchObject({ dealer: 0, level: 7, firstRound: false });
  });

  it('§12 the view tells every player who won the game', () => {
    const { state: s } = dealerSweeps([13, 12, 2, 2]);
    expect(s.phase).toBe('gameOver');
    for (const id of ['p1', 'p2', 'p3', 'p4']) {
      const v = buildView(s, id, new Set(), 'test');
      expect(v.phase).toBe('gameOver');
      expect(v.winners).toEqual([0, 1]);
      expect(v.players.map((p) => p.level)).toEqual([14, 14, 2, 2]);
      expect(v.round!.result!.passedA).toEqual([0, 1]);
    }
  });

  it('§4/§12 level rank 2: a dealer at 2 sweeping goes to 5, and the deal of the next round goes to the friend', () => {
    const { state: s } = dealerSweeps([2, 2, 2, 2]);
    const res = s.round!.result!;
    expect(res).toMatchObject({ attackerPoints: 0, gain: 3, levelsAfter: [5, 5, 2, 2], passedA: [], nextDealer: 1 });
  });
});

// Unused-import guard for helpers kept for readability.
void pass;
void formatCards;
void rankOfKind;
void ({} as TableMath);
