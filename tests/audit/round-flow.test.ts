// Rules audit probes: docs/rules.md section 5 (5.1-5.4), 11.4 and the
// first-round rules. Every test calls the functions the app really uses: the
// round state machine (src/engine/round.ts through src/engine/index.ts),
// scoreRound, and the room (applyIntent / tick / buildView).

import { describe, expect, it } from 'vitest';
import {
  allowedDecks, botCalls, botViewOf, buildDeck, bury, call, candidateUnits, cardsInGroup, closeDeclarations,
  ctxOf, dealOne, declare, declareOptions, defaultDecks, flipKitty, groupOf, kindOf, pass, play, pointsOf,
  rankOfKind, scoreRound, shuffle, someLegalFollow, startRound, suitOfKind, tableMath,
} from '../../src/engine/index';
import type { Call, CardId, RoundState, Step, TableMath } from '../../src/engine/index';
import { formatCards } from '../../src/engine/notation';
import { SPEEDS } from '../../src/room/presets';
import { applyIntent, tick } from '../../src/room/room';
import type { RoomState } from '../../src/room/types';
import { buildView, viewCardIds } from '../../src/room/view';
import { c, dealAll } from '../helpers';
import { T0, act, connAt, env, lobbyOf, must as mustRoom, playRound, playUntil, seeded } from '../room/helpers';

const must = (s: Step): RoundState => {
  if (!s.ok) throw new Error(s.error);
  return s.state;
};
const sorted = (ids: readonly CardId[]) => [...ids].sort((a, b) => a - b);
const tick0 = (state: RoomState, now: number) => tick(state, { now, rng: () => 0.5 });

// A deck for any table where seat s is dealt prefixes[s] in its first ticks and
// the kitty starts with kittyText. All the text is parsed together, so repeats
// of a kind get different decks; every other card fills in, in id order.
function arranged(math: TableMath, prefixes: string[], kittyText = ''): CardId[] {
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
}

// Independent of src: the smallest K >= N with (54D - K) divisible by N (rules 2).
function kittyByRule(n: number, d: number): number {
  for (let k = n; ; k++) if ((54 * d - k) % n === 0) return k;
}

// 11.4 as written: the next player after the dealer, in play order, on the
// winning side; the dealer itself only when nobody else won with them.
function nextDealerByRule(dealer: number, winners: readonly number[], n: number): number {
  for (let i = 1; i <= n; i++) if (winners.includes((dealer + i) % n)) return (dealer + i) % n;
  throw new Error('no winner');
}

// F simple, valid, distinct calls (kinds 0.. = 2S, 3S, …, one each, the first occurrence).
const simpleCalls = (math: TableMath): Call[] =>
  Array.from({ length: math.friends }, (_, i) => ({ kind: i, together: 1, occurrence: 1 }));

const rankToken = (rank: number) => (rank <= 10 ? String(rank) : ['J', 'Q', 'K', 'A'][rank - 11]!);

// Plays the round out with random legal moves and checks, trick by trick, the
// play order (5.4), who leads (5 step 5) and that it goes on until every hand
// is empty. Returns the finished state.
function playOut(start: RoundState, rnd: () => number): RoundState {
  let s = start;
  const n = s.math.players;
  const x = ctxOf(s);
  let expectedLeader = s.dealer!;
  let tricks = 0;
  expect(s.turn).toBe(s.dealer);
  while (s.phase === 'playing') {
    const seat = s.turn!;
    const hand = s.hands[seat]!;
    let cards: CardId[];
    if (s.trick === null) {
      expect(seat).toBe(expectedLeader);
      if (rnd() < 0.7) {
        const units = candidateUnits(hand, x);
        cards = units[Math.floor(rnd() * units.length)]!.cards;
      } else {
        const group = groupOf(kindOf(hand[Math.floor(rnd() * hand.length)]!), x);
        const inGroup = shuffle(cardsInGroup(hand, group, x), rnd);
        cards = inGroup.slice(0, 1 + Math.floor(rnd() * Math.min(4, inGroup.length)));
      }
    } else {
      cards = someLegalFollow(s.trick.units, hand, x);
    }
    // Nobody but the seat whose turn it is may play.
    const other = (seat + 1) % n;
    if (s.hands[other]!.length > 0) {
      expect(play(s, other, [s.hands[other]![0]!])).toEqual({ ok: false, error: 'not-your-turn' });
    }
    const next = must(play(s, seat, cards));
    if (next.lastTrick !== s.lastTrick && next.tricksPlayed === s.tricksPlayed + 1) {
      tricks++;
      const lt = next.lastTrick!;
      // 5.4: seat order from the leader, wrapping from the last seat to the first.
      expect(lt.plays.map((p) => p.seat)).toEqual(Array.from({ length: n }, (_, i) => (lt.leadSeat + i) % n));
      expectedLeader = lt.winner;
      if (next.phase === 'playing') expect(next.turn).toBe(lt.winner); // 5 step 5: the winner leads next
    } else {
      expect(next.turn).toBe((seat + 1) % n);
    }
    s = next;
  }
  expect(s.phase).toBe('done');
  expect(s.hands.every((h) => h.length === 0)).toBe(true);
  expect(s.tricksPlayed).toBe(tricks);
  expect(tricks).toBeGreaterThan(0);
  return s;
}

describe('§5.1 dealer and level rank: the first round', () => {
  it('§5.1 first round: the level rank is 2, and with nobody declaring seat 1 deals and takes the whole flipped kitty, at every table size 4-16 and deck count', () => {
    for (let n = 4; n <= 16; n++) {
      for (const d of allowedDecks(n)) {
        const math = tableMath(n, d);
        const deck = shuffle(buildDeck(d), seeded(n * 100 + d));
        let s = startRound({ math, levels: new Array<number>(n).fill(2), dealer: null, deck });
        expect(s).toMatchObject({ firstRound: true, dealer: null, level: 2 });
        s = dealAll(s);
        const kitty = s.kitty.slice();
        const handsBefore = s.hands.map((h) => h.slice());
        let step: Step | null = null;
        for (let seat = 0; seat < n; seat++) {
          step = pass(s, seat);
          s = must(step);
        }
        const flipped = flipKitty(kitty, 2);
        expect(step!.ok && step!.events, `N=${n} D=${d}`).toEqual([{ type: 'trumpFixed', trump: flipped.trump, dealer: 0, flipped: true }]);
        expect(s, `N=${n} D=${d}`).toMatchObject({ phase: 'burying', dealer: 0, level: 2, trump: flipped.trump });
        expect(s.kittyRevealed).toEqual(flipped.revealed);
        // 6.4 / 5.3: the dealer takes the whole kitty, turned-up cards included.
        expect(sorted(s.hands[0]!)).toEqual(sorted([...handsBefore[0]!, ...kitty]));
        for (let seat = 1; seat < n; seat++) expect(s.hands[seat]).toEqual(handsBefore[seat]);
      }
    }
  });

  it('§5.1 first round: the declaration standing when the window closes decides the dealer, not the first one, with three decks and the last seat winning with jokers', () => {
    const math = tableMath(6, 3);                                    // K 6, H 26, F 2
    expect(math).toMatchObject({ kitty: 6, hand: 26, friends: 2 });
    const deck = arranged(math, ['', '2H 2H 2H', '', '2S 2S', '', 'BJ BJ BJ']);
    let s = startRound({ math, levels: [2, 2, 2, 2, 2, 2], dealer: null, deck });
    s = dealOne(s);
    s = must(declare(s, 1, c('2H')));                                 // during the deal
    s = dealOne(s);
    s = must(declare(s, 3, c('2S 2S')));                              // a pair overrides
    s = dealOne(s);
    s = must(declare(s, 1, c('2H 2H 2H')));                           // overridden, overrides back
    s = must(declare(s, 5, c('BJ BJ BJ')));                           // same count, jokers beat level cards
    expect(declare(s, 1, c('2H 2H 2H'))).toEqual({ ok: false, error: 'not-stronger' });
    expect(s.phase).toBe('dealing');
    s = dealAll(s);
    const kitty = s.kitty.slice();
    const before = s.hands.map((h) => h.slice());
    for (let seat = 0; seat < 6; seat++) s = must(pass(s, seat));
    expect(s).toMatchObject({ phase: 'burying', dealer: 5, trump: 'NT', level: 2, kittyRevealed: [] });
    expect(s.kittyTaken).toEqual(kitty);
    expect(s.hands.map((h) => h.length)).toEqual([26, 26, 26, 26, 26, 32]);
    for (let seat = 0; seat < 5; seat++) expect(s.hands[seat]).toEqual(before[seat]);
    expect(bury(s, 1, s.hands[1]!.slice(0, 6))).toEqual({ ok: false, error: 'not-dealer' });
    s = must(bury(s, 5, s.hands[5]!.slice(0, 6)));
    expect(call(s, 1, simpleCalls(math))).toEqual({ ok: false, error: 'not-dealer' });
    s = must(call(s, 5, simpleCalls(math)));
    // 5 step 5: the dealer leads the first trick; the next seat after the last is the first.
    expect(s.turn).toBe(5);
    expect(play(s, 0, [s.hands[0]![0]!])).toEqual({ ok: false, error: 'not-your-turn' });
    s = must(play(s, 5, [s.hands[5]![0]!]));
    expect(s.turn).toBe(0);
  });

  it('§5.1 first round: a declaration made on the very first tick that nobody overrides makes its maker the dealer and the first leader', () => {
    const math = tableMath(4, 2);                                    // K 4, H 26
    const deck = arranged(math, ['', '', '2C']);
    let s = startRound({ math, levels: [2, 2, 2, 2], dealer: null, deck });
    expect(declare(s, 2, c('2C'))).toEqual({ ok: false, error: 'not-in-hand' }); // nothing dealt yet
    s = dealOne(s);
    s = must(declare(s, 2, c('2C')));
    s = dealAll(s);
    for (const seat of [3, 0, 1, 2]) s = must(pass(s, seat));
    expect(s).toMatchObject({ dealer: 2, trump: 'C', level: 2, phase: 'burying' });
    expect(s.hands[2]).toHaveLength(30);
    s = must(bury(s, 2, s.hands[2]!.slice(-4)));
    s = must(call(s, 2, simpleCalls(math)));
    expect(s.turn).toBe(2);
  });

  it('§5.1 first round through the room: the window timer runs out with nobody declaring, so seat 1 deals and takes the kitty', () => {
    let { state: s, conns } = lobbyOf(['Ann', 'Bo', 'Cy', 'Di', 'Ed']);
    s = mustRoom(act(s, conns[0]!, { t: 'settings', speed: 'fast' })).state;
    s = mustRoom(applyIntent(s, conns[0]!, { t: 'start' }, env(T0, [], 77))).state;
    expect(s.round!).toMatchObject({ firstRound: true, dealer: null, level: 2 });
    const H = s.round!.math.hand;                                    // 5 players, 2 decks: 20 each, kitty 8
    const dealt = tick0(s, T0 + 250 * H);
    s = dealt.state;
    expect(s.round!.phase).toBe('declaring');
    const kitty = s.round!.kitty.slice();
    const closed = tick0(s, s.declareEndsAt!);
    const flipped = flipKitty(kitty, 2);
    expect(closed.events).toEqual([{ type: 'trumpFixed', trump: flipped.trump, dealer: 0, flipped: true }]);
    expect(closed.state.round!).toMatchObject({ phase: 'burying', dealer: 0, trump: flipped.trump, level: 2 });
    expect(closed.state.round!.hands[0]).toHaveLength(H + 8);
    expect(closed.state.round!.hands.slice(1).every((h) => h.length === H)).toBe(true);
  });

  it('§5.1 first round through the room: the fourth seat declares during the deal, nobody overrides, the timer closes the window, and that seat deals and leads', () => {
    let found: { s: RoomState; conns: ReturnType<typeof lobbyOf>['conns'] } | null = null;
    for (let seed = 1; seed < 300 && found === null; seed++) {
      let { state: s, conns } = lobbyOf(['Ann', 'Bo', 'Cy', 'Di']);
      s = mustRoom(act(s, conns[0]!, { t: 'settings', speed: 'fast' })).state;
      s = mustRoom(applyIntent(s, conns[0]!, { t: 'start' }, env(T0, [], seed))).state;
      s = tick0(s, T0 + 250 * 10).state;                              // ten cards each
      const two = s.round!.hands[3]!.find((id) => rankOfKind(kindOf(id)) === 2);
      if (two === undefined) continue;
      s = mustRoom(act(s, connAt(s, conns, 3), { t: 'declare', cards: [two] }, T0 + 250 * 10 + 1)).state;
      expect(s.round!.phase).toBe('dealing');
      found = { s, conns };
    }
    let { s, conns } = found!;
    s = tick0(s, T0 + 250 * 26).state;
    expect(s.round!.phase).toBe('declaring');
    const closed = tick0(s, s.declareEndsAt!);
    expect(closed.state.round!).toMatchObject({ phase: 'burying', dealer: 3, level: 2, kittyRevealed: [] });
    s = closed.state;
    s = mustRoom(act(s, connAt(s, conns, 3), { t: 'bury', cards: s.round!.hands[3]!.slice(0, 4) }, T0 + 50_000)).state;
    s = mustRoom(act(s, connAt(s, conns, 3), { t: 'call', calls: botCalls(botViewOf(s.round!, 3), seeded(2)) }, T0 + 50_001)).state;
    expect(s.round!).toMatchObject({ phase: 'playing', turn: 3 });
    const refused = act(s, connAt(s, conns, 0), { t: 'play', cards: [s.round!.hands[0]![0]!] }, T0 + 50_002);
    expect(refused.error).toBe('not-your-turn');
  });
});

describe('§5.1 dealer and level rank: later rounds', () => {
  it('§5.1 later rounds: the level rank is the dealer\'s own level, for every seat of a 16-seat table, levels 2 to A', () => {
    const math = tableMath(16, 8);
    const levels = [2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 14, 2, 7];
    for (let dealer = 0; dealer < 16; dealer++) {
      const level = levels[dealer]!;
      const other = level === 2 ? 3 : 2;
      const declarer = (dealer + 1) % 16;
      const prefixes = new Array<string>(16).fill('');
      prefixes[declarer] = `${rankToken(other)}H ${rankToken(level)}H`;
      let s = startRound({ math, levels, dealer, deck: arranged(math, prefixes) });
      expect(s, `dealer ${dealer}`).toMatchObject({ firstRound: false, dealer, level });
      s = dealAll(s);
      // Level cards are the dealer's rank, whatever the declarer's own level.
      expect(declare(s, declarer, c(`${rankToken(other)}H`))).toEqual({ ok: false, error: 'not-level-or-joker' });
      s = must(declare(s, declarer, c(`${rankToken(level)}H`)));
      const closed = closeDeclarations(s);
      expect(closed.ok && closed.events).toEqual([{ type: 'trumpFixed', trump: 'H', dealer, flipped: false }]);
      expect(must(closed).hands[dealer]).toHaveLength(26 + 16);
    }
  });

  it('§5.1 later rounds: another seat declaring no-trump with jokers does not change the dealer (level A)', () => {
    const math = tableMath(5, 2);                                    // K 8, H 20
    const deck = arranged(math, ['SJ SJ', 'AS', '', '', '']);
    let s = dealAll(startRound({ math, levels: [3, 3, 3, 3, 14], dealer: 4, deck }));
    expect(s.level).toBe(14);
    s = must(declare(s, 1, c('AS')));
    s = must(declare(s, 0, c('SJ SJ')));
    const closed = must(closeDeclarations(s));
    expect(closed).toMatchObject({ dealer: 4, trump: 'NT', level: 14, phase: 'burying' });
    expect(closed.hands[4]).toHaveLength(28);
    expect(closed.hands[0]).toHaveLength(20);
    const called = must(call(must(bury(closed, 4, closed.hands[4]!.slice(0, 8))), 4, simpleCalls(math)));
    expect(called.turn).toBe(4);
  });

  it('§5.1 later rounds: the dealer itself may set the trump and is still the dealer; level rank 2 in a later round', () => {
    const math = tableMath(4, 1);
    const deck = arranged(math, ['', '', '', '2D']);
    let s = dealAll(startRound({ math, levels: [9, 9, 9, 2], dealer: 3, deck }));
    expect(s).toMatchObject({ level: 2, firstRound: false });
    s = must(declare(s, 3, c('2D')));
    s = must(closeDeclarations(s));
    expect(s).toMatchObject({ dealer: 3, trump: 'D', level: 2 });
  });

  it('§5.1 later rounds with nobody declaring: the known dealer in the last seat of 16 takes the kitty, flipped at level A', () => {
    const math = tableMath(16, 8);                                   // K 16, H 26
    const deck = arranged(math, new Array<string>(16).fill(''), '3D KD AC 2S');
    let s = dealAll(startRound({ math, levels: new Array<number>(16).fill(14), dealer: 15, deck }));
    const kitty = s.kitty.slice();
    s = must(closeDeclarations(s));
    expect(s).toMatchObject({ dealer: 15, trump: 'C', level: 14 });
    expect(formatCards(s.kittyRevealed)).toBe('3D KD AC');
    expect(s.hands[15]).toHaveLength(42);
    expect(s.hands[0]).toHaveLength(26);
    expect(s.kittyTaken).toEqual(kitty);
  });
});

describe('§5.2 the deal', () => {
  it('§5.2 every table size 4-16, every deck count offered: K set aside, the rest dealt one card per seat per tick until each holds H', () => {
    for (let n = 4; n <= 16; n++) {
      for (const d of allowedDecks(n)) {
        const math = tableMath(n, d);
        const K = kittyByRule(n, d);
        const H = (54 * d - K) / n;
        expect(math, `N=${n} D=${d}`).toMatchObject({ kitty: K, hand: H, totalCards: 54 * d });
        const deck = shuffle(buildDeck(d), seeded(n * 31 + d));
        let s = startRound({ math, levels: new Array<number>(n).fill(5), dealer: n - 1, deck });
        expect(s.kitty).toEqual(deck.slice(n * H));
        expect(s.kitty).toHaveLength(K);
        for (let t = 1; t <= H; t++) {
          s = dealOne(s);
          // Every seat gets its next card at the same moment.
          expect(s.hands.every((h) => h.length === t)).toBe(true);
          expect(s.phase).toBe(t === H ? 'declaring' : 'dealing');
        }
        for (let seat = 0; seat < n; seat++) {
          expect(s.hands[seat]).toEqual(Array.from({ length: H }, (_, t) => deck[t * n + seat]));
        }
        expect(sorted([...s.hands.flat(), ...s.kitty])).toEqual(buildDeck(d));
        expect(dealOne(s)).toBe(s);
      }
    }
  });

  it('§5.2 the room deals one card to every seat per tick of the speed setting, for every speed preset', () => {
    for (const speed of Object.keys(SPEEDS) as (keyof typeof SPEEDS)[]) {
      const { tickMs, windowMs } = SPEEDS[speed];
      let { state: s, conns } = lobbyOf(['Ann', 'Bo', 'Cy', 'Di', 'Ed']);
      s = mustRoom(act(s, conns[0]!, { t: 'settings', speed })).state;
      s = mustRoom(act(s, conns[0]!, { t: 'start' }, T0)).state;
      const H = s.round!.math.hand;
      expect(s.dealTickAt).toBe(T0 + tickMs);
      expect(tick0(s, T0 + tickMs - 1).changed).toBe(false);
      const three = tick0(s, T0 + 3 * tickMs);
      expect(three.events).toEqual([{ type: 'dealt' }, { type: 'dealt' }, { type: 'dealt' }]);
      expect(three.state.round!.hands.map((h) => h.length)).toEqual([3, 3, 3, 3, 3]);
      const done = tick0(three.state, T0 + H * tickMs);
      expect(done.state.round!.phase).toBe('declaring');
      expect(done.state.round!.hands.every((h) => h.length === H)).toBe(true);
      expect(done.state.declareEndsAt).toBe(T0 + H * tickMs + windowMs);
    }
  });

  it('§5.2 players see only their own cards while the cards are dealt (16 players, and a spectator sees none)', () => {
    const names = Array.from({ length: 16 }, (_, i) => `P${i + 1}`);
    let { state: s } = lobbyOf(names);
    const host = lobbyOf(names).conns[0]!;
    s = mustRoom(act(s, host, { t: 'start' }, T0)).state;
    s = tick0(s, T0 + SPEEDS.normal.tickMs * 7).state;
    const r = s.round!;
    expect(r.phase).toBe('dealing');
    for (let seat = 0; seat < 16; seat++) {
      const view = buildView(s, s.players[seat]!.id, new Set(), 'test');
      expect(view.round!.hand).toEqual(r.hands[seat]);
      expect(viewCardIds(view)).toEqual(sorted(r.hands[seat]!));
      expect(view.round!.handSizes).toEqual(new Array<number>(16).fill(7));
    }
    expect(viewCardIds(buildView(s, null, new Set(), 'test'))).toEqual([]);
  });
});

describe('§5.3 the kitty and burying', () => {
  it('§5.3 exactly K: an empty bury, K-1 and K+1 are refused; three identical level cards, three big jokers and a point card can all be buried', () => {
    const math = tableMath(5, 3);                                    // 162 cards: K 7, H 31
    expect(math).toMatchObject({ kitty: 7, hand: 31 });
    const deck = arranged(math, ['2S 2S 2S BJ BJ BJ 5D 9H', '', '', '', '']);
    let s = must(closeDeclarations(dealAll(startRound({ math, levels: [2, 2, 2, 2, 2], dealer: 0, deck }))));
    expect(s.hands[0]).toHaveLength(38);
    const seven = c('2S 2S 2S BJ BJ BJ 5D');
    expect(bury(s, 0, [])).toEqual({ ok: false, error: 'wrong-count' });
    expect(bury(s, 0, seven.slice(0, 6))).toEqual({ ok: false, error: 'wrong-count' });
    expect(bury(s, 0, [...seven, ...c('9H')])).toEqual({ ok: false, error: 'wrong-count' });
    expect(bury(s, 0, [...seven.slice(0, 6), s.hands[1]![0]!])).toEqual({ ok: false, error: 'not-in-hand' });
    const step = bury(s, 0, seven);
    expect(step.ok && step.events).toEqual([{ type: 'buried', seat: 0 }]);
    s = must(step);
    expect(s).toMatchObject({ phase: 'calling' });
    expect(s.kitty).toEqual(seven);
    expect(s.hands.map((h) => h.length)).toEqual([31, 31, 31, 31, 31]);
    for (const id of seven) expect(s.hands[0]).not.toContain(id);
  });

  it('§5.3 the dealer may bury exactly the cards the kitty gave it, or none of them', () => {
    const math = tableMath(4, 1);
    const deck = shuffle(buildDeck(1), seeded(42));
    const dealt = dealAll(startRound({ math, levels: [6, 6, 6, 6], dealer: 1, deck }));
    const own = dealt.hands[1]!.slice();
    const taken = must(closeDeclarations(dealt));
    expect(sorted(taken.kittyTaken)).toEqual(sorted(dealt.kitty));
    const back = must(bury(taken, 1, taken.kittyTaken));
    expect(sorted(back.hands[1]!)).toEqual(sorted(own));
    expect(back.kitty).toEqual(taken.kittyTaken);
    const keep = must(bury(taken, 1, own.slice(0, 6)));
    for (const id of taken.kittyTaken) expect(keep.hands[1]).toContain(id);
    expect(keep.kitty).toEqual(own.slice(0, 6));
  });

  it('§5.3 nobody but the dealer sees the kitty while burying, and after burying only the dealer\'s own view holds a buried card (nobody sees the buried points) until the round ends', () => {
    let { state: s, conns } = lobbyOf(['Ann', 'Bo', 'Cy', 'Di', 'Ed', 'Fay']);
    s = mustRoom(applyIntent(s, conns[0]!, { t: 'start' }, env(T0, [], 5))).state;
    const rnd = seeded(5);
    s = playUntil(s, conns, rnd, (x) => x.round!.phase === 'burying').state;
    const r = s.round!;
    const dealer = r.dealer!;
    for (let seat = 0; seat < 6; seat++) {
      const view = buildView(s, s.players[seat]!.id, new Set(), 'test');
      const ids = viewCardIds(view);
      if (seat === dealer) {
        for (const id of r.kittyTaken) expect(ids).toContain(id);
        expect(sorted(view.round!.kittyTaken)).toEqual(sorted(r.kittyTaken));
      } else {
        // Kitty cards turned up under 6.4 travel as kinds (rules 3), so no kitty id at all.
        for (const id of r.kittyTaken) expect(ids).not.toContain(id);
        expect(view.round!.kittyTaken).toEqual([]);
      }
    }
    const buried = r.hands[dealer]!.slice(0, r.math.kitty);
    s = mustRoom(act(s, connAt(s, conns, dealer), { t: 'bury', cards: buried }, T0 + 900_000)).state;
    for (let seat = 0; seat < 6; seat++) {
      const view = buildView(s, s.players[seat]!.id, new Set(), 'test');
      // The dealer may look at the buried cards again (5.3); nobody else sees one.
      expect(view.round!.buried).toEqual(seat === dealer ? buried : []);
      for (const id of buried) expect(viewCardIds(view).includes(id)).toBe(seat === dealer);
      expect(view.round!.result).toBeNull();
      expect(JSON.stringify(view)).not.toContain('kittyPoints');
    }
    // At the end the buried cards are what the round scored as its kitty.
    const end = playRound(s, conns, rnd, { now: T0 + 900_100 }).state;
    expect(end.round!.kitty).toEqual(buried);
    expect(end.round!.result!.kittyPoints).toBe(pointsOf(buried));
  });
});

describe('§5.4 seating and play order', () => {
  it('§5.4 seating is fixed for the whole game: reorder, leave and remove are refused during a round and between rounds, and seats keep their players', () => {
    let { state: s, conns } = lobbyOf(['Ann', 'Bo', 'Cy', 'Di']);
    s = mustRoom(act(s, conns[0]!, { t: 'reorder', order: ['p2', 'p4', 'p1', 'p3'] })).state;
    s = mustRoom(act(s, conns[0]!, { t: 'start' })).state;
    const order = s.players.map((p) => p.id);
    expect(order).toEqual(['p2', 'p4', 'p1', 'p3']);
    const tryAll = (state: RoomState) => {
      expect(act(state, conns[0]!, { t: 'reorder', order: ['p1', 'p2', 'p3', 'p4'] }).error).toBe('wrong-phase');
      expect(act(state, conns[1]!, { t: 'leave' }).error).toBe('wrong-phase');
      expect(act(state, conns[0]!, { t: 'remove', playerId: 'p3' }).error).toBe('wrong-phase');
    };
    tryAll(s);
    const d = playRound(s, conns, seeded(12));
    s = d.state;
    expect(s.phase).toBe('roundEnd');
    tryAll(s);
    s = mustRoom(act(s, conns[0]!, { t: 'nextRound' }, d.now + 10)).state;
    expect(s.players.map((p) => p.id)).toEqual(order);
    tryAll(s);
  });

  it('§5.4 / §5 step 5 / §5.1 / §11.4: whole first and second rounds at every table size 4-16: play order wraps, the dealer leads first, each winner leads next, and the next round is dealt by the rule\'s next dealer at their new level', () => {
    for (let n = 4; n <= 16; n++) {
      const d = defaultDecks(n);
      const math = tableMath(n, d);
      const rnd = seeded(1000 + n);
      // First round: random declarations during the deal and in the window.
      let s = startRound({ math, levels: new Array<number>(n).fill(2), dealer: null, deck: shuffle(buildDeck(d), rnd) });
      const tryDeclare = () => {
        const seat = Math.floor(rnd() * n);
        const options = declareOptions(s.declarations.at(-1) ?? null, seat, s.hands[seat]!, s.level);
        if (options.length === 0 || rnd() < 0.6) return;
        const o = options[Math.floor(rnd() * options.length)]!;
        s = must(declare(s, seat, s.hands[seat]!.filter((id) => kindOf(id) === o.kind).slice(0, o.count)));
      };
      while (s.phase === 'dealing') { s = dealOne(s); tryDeclare(); }
      tryDeclare();
      const standing = s.declarations.at(-1) ?? null;
      for (let seat = 0; seat < n; seat++) s = must(pass(s, seat));
      expect(s.dealer, `N=${n}`).toBe(standing === null ? 0 : standing.seat);
      expect(s.level).toBe(2);
      let dealer = s.dealer!;
      let buried = shuffle(s.hands[dealer]!, rnd).slice(0, math.kitty);
      s = must(bury(s, dealer, buried));
      s = must(call(s, dealer, simpleCalls(math)));
      s = playOut(s, rnd);
      expect(s.kitty).toEqual(buried);
      expect(s.result!.kittyPoints).toBe(pointsOf(buried));
      let res = s.result!;
      expect(res.nextDealer, `N=${n}`).toBe(nextDealerByRule(dealer, res.winningSeats, n));

      // Second round: dealt by that player at their level after the changes.
      const next = res.nextDealer;
      s = startRound({ math, levels: res.levelsAfter, dealer: next, deck: shuffle(buildDeck(d), rnd) });
      expect(s).toMatchObject({ firstRound: false, dealer: next, level: res.levelsAfter[next] });
      s = dealAll(s);
      // Someone other than the dealer declares if they can: the dealer does not change.
      for (let seat = 0; seat < n; seat++) {
        if (seat === next) continue;
        const options = declareOptions(s.declarations.at(-1) ?? null, seat, s.hands[seat]!, s.level);
        if (options.length > 0) {
          s = must(declare(s, seat, s.hands[seat]!.filter((id) => kindOf(id) === options[0]!.kind).slice(0, options[0]!.count)));
          break;
        }
      }
      s = must(closeDeclarations(s));
      expect(s.dealer).toBe(next);
      dealer = next;
      buried = s.hands[dealer]!.slice(0, math.kitty);
      s = must(bury(s, dealer, buried));
      s = must(call(s, dealer, simpleCalls(math)));
      s = playOut(s, rnd);
      res = s.result!;
      expect(res.nextDealer, `N=${n} round 2`).toBe(nextDealerByRule(dealer, res.winningSeats, n));
    }
  }, 180_000);

  it('§5.4 minimal hands: 16 players with one deck (H 2, K 22): the first round is dealt, seat 1 deals with nobody declaring, buries 22 and the round ends after the hands empty', () => {
    const math = tableMath(16, 1);
    expect(math).toMatchObject({ kitty: 22, hand: 2, friends: 7 });
    for (let seed = 1; seed <= 20; seed++) {
      const rnd = seeded(seed);
      let s = dealAll(startRound({ math, levels: new Array<number>(16).fill(2), dealer: null, deck: shuffle(buildDeck(1), rnd) }));
      for (let seat = 15; seat >= 0; seat--) s = must(pass(s, seat));
      expect(s).toMatchObject({ dealer: 0, phase: 'burying' });
      expect(s.hands[0]).toHaveLength(24);
      s = must(bury(s, 0, s.hands[0]!.slice(2)));
      expect(s.hands[0]).toHaveLength(2);
      s = must(call(s, 0, simpleCalls(math)));
      s = playOut(s, rnd);
      const res = s.result!;
      expect(res.nextDealer).toBe(nextDealerByRule(0, res.winningSeats, 16));
    }
  });
});

describe('§5 the dealer leads the first trick', () => {
  it('§5 step 5: whichever seat of a 7-player table deals, the dealer leads the first trick and nobody else may', () => {
    const math = tableMath(7, 3);                                    // K 8, H 22, F 2
    expect(math).toMatchObject({ kitty: 8, hand: 22, friends: 2 });
    for (let dealer = 0; dealer < 7; dealer++) {
      let s = dealAll(startRound({ math, levels: new Array<number>(7).fill(5), dealer, deck: shuffle(buildDeck(3), seeded(dealer + 3)) }));
      s = must(closeDeclarations(s));
      s = must(bury(s, dealer, s.hands[dealer]!.slice(0, 8)));
      s = must(call(s, dealer, simpleCalls(math)));
      expect(s.turn).toBe(dealer);
      for (let seat = 0; seat < 7; seat++) {
        if (seat !== dealer) expect(play(s, seat, [s.hands[seat]![0]!])).toEqual({ ok: false, error: 'not-your-turn' });
      }
      const led = must(play(s, dealer, [s.hands[dealer]![0]!]));
      expect(led.trick!.leadSeat).toBe(dealer);
      expect(led.turn).toBe((dealer + 1) % 7);
    }
  });
});

describe('§11.4 next dealer', () => {
  it('§11.4 against the rule as written, for random dealers, friends and totals at every table size 4-16 and deck count', () => {
    const rnd = seeded(4242);
    for (let n = 4; n <= 16; n++) {
      for (const d of allowedDecks(n)) {
        const math = tableMath(n, d);
        for (let trial = 0; trial < 30; trial++) {
          const dealer = Math.floor(rnd() * n);
          const others = shuffle(Array.from({ length: n }, (_, i) => i).filter((x) => x !== dealer), rnd);
          const friends = others.slice(0, Math.floor(rnd() * (math.friends + 1)));
          const attackers = others.slice(friends.length);
          const p = 5 * Math.floor(rnd() * (math.totalPoints / 5 + 1));
          const piles = new Array<number>(n).fill(0);
          piles[attackers[Math.floor(rnd() * attackers.length)]!] = p;
          const levels = Array.from({ length: n }, () => 2 + Math.floor(rnd() * 13));
          const r = scoreRound({ math, levels, dealer, friends, piles, kitty: c('3D'), lastTrickWinner: dealer, lastLeadCount: 1 });
          const dealerSideWins = p < math.threshold;
          const winners = dealerSideWins ? [dealer, ...friends] : attackers;
          expect(r.dealerSideWins).toBe(dealerSideWins);
          expect(sorted(r.winningSeats)).toEqual(sorted(winners));
          expect(r.nextDealer, `N=${n} D=${d} dealer=${dealer} friends=${friends} P=${p}`).toBe(nextDealerByRule(dealer, winners, n));
          if (dealerSideWins && friends.length === 0) expect(r.nextDealer).toBe(dealer); // wins alone: deals again
          if (!dealerSideWins) expect(r.nextDealer).not.toBe(dealer);
          // The next round's level rank is the new dealer's level after the changes.
          if (r.passedA.length === 0) {
            const nextRound = startRound({ math, levels: r.levelsAfter, dealer: r.nextDealer, deck: buildDeck(d) });
            expect(nextRound.level).toBe(r.levelsAfter[r.nextDealer]);
          }
        }
      }
    }
  });

  it('§11.4 the dealer\'s side wins and its only friend sits before the dealer: the deal wraps round to that friend, at the friend\'s new level', () => {
    const math = tableMath(7, 3);                                    // T 120, S 60
    const levels = [4, 6, 9, 4, 4, 11, 4];
    const r = scoreRound({ math, levels, dealer: 5, friends: [2], piles: [0, 30, 0, 0, 0, 0, 25], kitty: c('3D'), lastTrickWinner: 5, lastLeadCount: 1 });
    expect(r).toMatchObject({ dealerSideWins: true, gain: 2, winningSeats: [2, 5], nextDealer: 2, levelsAfter: [4, 6, 11, 4, 4, 13, 4] });
    expect(startRound({ math, levels: r.levelsAfter, dealer: r.nextDealer, deck: buildDeck(3) }).level).toBe(11);
  });

  it('§11.4 the attackers win with no level change: the first attacker after the dealer deals, at their unchanged level', () => {
    const math = tableMath(5, 2);                                    // T 80, S 40
    const levels = [7, 10, 3, 12, 5];
    const r = scoreRound({ math, levels, dealer: 1, friends: [2], piles: [40, 0, 0, 0, 75], kitty: c('3D'), lastTrickWinner: 4, lastLeadCount: 1 });
    expect(r).toMatchObject({ attackerPoints: 115, dealerSideWins: false, gain: 0, winningSeats: [0, 3, 4], nextDealer: 3, levelsAfter: levels });
    expect(startRound({ math, levels: r.levelsAfter, dealer: r.nextDealer, deck: buildDeck(2) }).level).toBe(12);
  });

  it('§11.4 a dealer in the last seat who wins alone deals again at the new level; one who loses alone hands the deal to seat 1', () => {
    const math = tableMath(16, 8);                                   // T 320, S 160
    const levels = new Array<number>(16).fill(3);
    const piles = (p: number) => { const a = new Array<number>(16).fill(0); a[7] = p; return a; };
    const won = scoreRound({ math, levels, dealer: 15, friends: [], piles: piles(0), kitty: c('3D'), lastTrickWinner: 15, lastLeadCount: 1 });
    expect(won).toMatchObject({ dealerSideWins: true, gain: 3, winningSeats: [15], nextDealer: 15 });
    expect(startRound({ math, levels: won.levelsAfter, dealer: won.nextDealer, deck: buildDeck(8) }).level).toBe(6);
    const lost = scoreRound({ math, levels, dealer: 15, friends: [], piles: piles(320), kitty: c('3D'), lastTrickWinner: 7, lastLeadCount: 1 });
    expect(lost).toMatchObject({ dealerSideWins: false, gain: 0, nextDealer: 0 });
    expect(lost.winningSeats).toEqual(Array.from({ length: 15 }, (_, i) => i));
  });

  it('§11.4 a dealer with friends on the winning side does not deal again, even when the friend is the seat furthest round', () => {
    const math = tableMath(6, 3);
    const r = scoreRound({ math, levels: [2, 2, 2, 2, 2, 2], dealer: 3, friends: [2], piles: [0, 0, 0, 0, 0, 0], kitty: c('3D'), lastTrickWinner: 3, lastLeadCount: 1 });
    expect(r).toMatchObject({ dealerSideWins: true, winningSeats: [2, 3], nextDealer: 2 });
  });

  it('§11.4 through the room, over several rounds of a 7-player game: each next round is dealt by the rule\'s next dealer at that player\'s level after the changes', () => {
    let { state: s, conns } = lobbyOf(['A1', 'A2', 'A3', 'A4', 'A5', 'A6', 'A7']);
    s = mustRoom(applyIntent(s, conns[0]!, { t: 'start' }, env(T0, [], 3))).state;
    const rnd = seeded(303);
    let now = T0;
    for (let round = 1; round <= 4 && s.phase !== 'gameOver'; round++) {
      expect(s.roundNumber).toBe(round);
      expect(s.round!.firstRound).toBe(round === 1);
      const before = s.players.map((p) => p.level);
      const given = s.round!.dealer;
      expect(s.round!.level).toBe(given === null ? 2 : before[given]);
      const d = playRound(s, conns, rnd, { now });
      s = d.state;
      now = d.now + 1000;
      const res = s.round!.result!;
      const dealer = s.round!.dealer!;
      if (given !== null) expect(dealer).toBe(given);
      expect(res.nextDealer).toBe(nextDealerByRule(dealer, res.winningSeats, 7));
      if (s.phase === 'gameOver') break;
      s = mustRoom(applyIntent(s, conns[0]!, { t: 'nextRound' }, env(now, [], 900 + round))).state;
      expect(s.round!).toMatchObject({ dealer: res.nextDealer, level: res.levelsAfter[res.nextDealer], levels: res.levelsAfter, firstRound: false });
    }
  });
});

describe('§5 kitty points stay with the dealer', () => {
  it('§5.3 a trick in progress and every view leave the kitty out of the attackers\' points until the round ends', () => {
    let { state: s, conns } = lobbyOf(['Ann', 'Bo', 'Cy', 'Di']);
    s = mustRoom(applyIntent(s, conns[0]!, { t: 'start' }, env(T0, [], 9))).state;
    const rnd = seeded(9);
    s = playUntil(s, conns, rnd, (x) => x.round!.phase === 'playing' && x.round!.tricksPlayed === 3).state;
    const r = s.round!;
    for (let seat = 0; seat < 4; seat++) {
      const view = buildView(s, s.players[seat]!.id, new Set(), 'test');
      expect(view.round!.caught).toBe(r.piles.reduce((a, p, i) => (i === r.dealer || r.friends.includes(i) ? a : a + p), 0));
      expect(view.round!.result).toBeNull();
      // Only the dealer's own view holds the buried cards (5.3), and nothing holds their points.
      const ids = new Set(viewCardIds(view));
      for (const id of r.kitty) expect(ids.has(id)).toBe(seat === r.dealer);
      expect(JSON.stringify(view)).not.toMatch(/kittyPoints|kittyBonus/);
    }
  });
});

describe('§5 step 5 tricks until every hand is empty', () => {
  it('§5 step 5: a throw of the dealer\'s whole hand that fails does not end the round; the cards taken back are played in a further trick (16 players, one deck, H 2)', () => {
    const math = tableMath(16, 1);                                   // K 22, H 2, F 7
    const prefixes = new Array<string>(16).fill('');
    prefixes[0] = 'AH QH';
    prefixes[5] = 'KH 3C';
    const deck = arranged(math, prefixes, '2S');
    let s = dealAll(startRound({ math, levels: new Array<number>(16).fill(2), dealer: 0, deck }));
    s = must(closeDeclarations(s));                                  // nobody declares: 2S turned up first
    expect(s).toMatchObject({ dealer: 0, trump: 'S' });
    expect(formatCards(s.kittyRevealed)).toBe('2S');
    s = must(bury(s, 0, s.kittyTaken));                              // keeps AH QH
    expect(formatCards(s.hands[0]!)).toBe('AH QH');
    s = must(call(s, 0, simpleCalls(math)));
    s = must(play(s, 0, c('AH QH')));                                // KH beats the queen: forced to QH
    expect(s.trick!.failedThrow).toMatchObject({ seat: 0, forced: c('QH'), beatenBy: 5 });
    expect(formatCards(s.hands[0]!)).toBe('AH');
    while (s.trick !== null) s = must(play(s, s.turn!, someLegalFollow(s.trick.units, s.hands[s.turn!]!, ctxOf(s))));
    expect(s.phase).toBe('playing');
    expect(s.tricksPlayed).toBe(1);
    expect(s.hands.every((h) => h.length === 1)).toBe(true);
    expect(s.turn).toBe(s.lastTrick!.winner);
    // The last trick: one card each, led by the winner of the first.
    s = must(play(s, s.turn!, s.hands[s.turn!]!));
    while (s.phase === 'playing') s = must(play(s, s.turn!, someLegalFollow(s.trick!.units, s.hands[s.turn!]!, ctxOf(s))));
    expect(s).toMatchObject({ phase: 'done', tricksPlayed: 2 });
    expect(s.result!.multiplier).toBe(1);
    expect(s.result!.nextDealer).toBe(nextDealerByRule(0, s.result!.winningSeats, 16));
  });
});

describe('§5.3 / §13 / §11.1 what the dealer and everyone see of the kitty after burying', () => {
  it('§5.3 / §13: after burying, the dealer\'s own view shows the buried cards again (and only to it) but no longer which cards came from the kitty', () => {
    let { state: s, conns } = lobbyOf(['Ann', 'Bo', 'Cy', 'Di']);
    s = mustRoom(applyIntent(s, conns[0]!, { t: 'start' }, env(T0, [], 14))).state;
    const rnd = seeded(14);
    s = playUntil(s, conns, rnd, (x) => x.round!.phase === 'burying').state;
    const dealer = s.round!.dealer!;
    const taken = s.round!.kittyTaken.slice();
    expect(taken.length).toBe(4);
    const buried = s.round!.hands[dealer]!.slice(-s.round!.math.kitty);
    s = mustRoom(act(s, connAt(s, conns, dealer), { t: 'bury', cards: buried }, T0 + 900_000)).state;
    // Calling, then the first tricks: the dealer can still look at what it buried.
    const check = (st: RoomState) => {
      const view = buildView(st, st.players[dealer]!.id, new Set(), 'test');
      expect(view.round!.kittyTaken).toEqual([]);
      expect(view.round!.buried).toEqual(buried);
      const ids = new Set(viewCardIds(view));
      for (const id of buried) expect(ids.has(id)).toBe(true);
      // Kitty cards the dealer kept are just cards of its hand: nothing marks them.
      if (st.round!.phase === 'calling') for (const id of taken) if (!buried.includes(id)) expect(view.round!.hand).toContain(id);
      expect(JSON.stringify(view)).not.toMatch(/kittyPoints|kittyBonus/);
      for (let seat = 0; seat < 4; seat++) {
        if (seat === dealer) continue;
        const other = buildView(st, st.players[seat]!.id, new Set(), 'test');
        expect(other.round!.buried).toEqual([]);
        expect(other.round!.kittyTaken).toEqual([]);
        for (const id of buried) expect(viewCardIds(other)).not.toContain(id);
      }
    };
    expect(s.round!.phase).toBe('calling');
    check(s);
    s = playUntil(s, conns, rnd, (x) => x.round!.phase === 'playing' && x.round!.tricksPlayed === 2, { now: T0 + 900_100 }).state;
    expect(s.round!.phase).toBe('playing');
    check(s);
  });

  it('§5.3 / §11.1: at the end of the round only the buried cards are shown; kitty cards the dealer kept are never shown as kitty cards', () => {
    let { state: s, conns } = lobbyOf(['Ann', 'Bo', 'Cy', 'Di']);
    s = mustRoom(applyIntent(s, conns[0]!, { t: 'start' }, env(T0, [], 15))).state;
    const rnd = seeded(15);
    s = playUntil(s, conns, rnd, (x) => x.round!.phase === 'burying').state;
    const dealer = s.round!.dealer!;
    const taken = s.round!.kittyTaken.slice();
    const own = s.round!.hands[dealer]!.filter((id) => !taken.includes(id));
    const buried = own.slice(0, 4);                                  // keeps every kitty card
    s = mustRoom(act(s, connAt(s, conns, dealer), { t: 'bury', cards: buried }, T0 + 900_000)).state;
    s = playRound(s, conns, rnd, { now: T0 + 900_100 }).state;
    const other = (dealer + 1) % 4;
    const view = buildView(s, s.players[other]!.id, new Set(), 'test');
    expect(view.round!.result!.kitty).toEqual(buried);
    expect(view.round!.kittyTaken).toEqual([]);
  });
});

describe('§5.1 the first round in the room views', () => {
  it('§5.1 first round: nobody is shown as dealer until the window closes; then the standing declarer (seat 3) is the dealer for everyone', () => {
    let found: { s: RoomState; conns: ReturnType<typeof lobbyOf>['conns']; two: CardId } | null = null;
    for (let seed = 1; seed < 300 && found === null; seed++) {
      let { state: s, conns } = lobbyOf(['Ann', 'Bo', 'Cy', 'Di', 'Ed']);
      s = mustRoom(act(s, conns[0]!, { t: 'settings', speed: 'fast' })).state;
      s = mustRoom(applyIntent(s, conns[0]!, { t: 'start' }, env(T0, [], seed))).state;
      s = tick0(s, T0 + 250 * 20).state;                               // the deal is over
      const two = s.round!.hands[2]!.find((id) => rankOfKind(kindOf(id)) === 2);
      if (two !== undefined) found = { s, conns, two };
    }
    let { s, conns, two } = found!;
    expect(s.round!.phase).toBe('declaring');
    for (let seat = 0; seat < 5; seat++) expect(buildView(s, s.players[seat]!.id, new Set(), 'test').round!.dealer).toBeNull();
    s = mustRoom(act(s, connAt(s, conns, 2), { t: 'declare', cards: [two] }, T0 + 250 * 20 + 5)).state;
    for (const seat of [0, 1, 2, 3, 4]) s = mustRoom(act(s, connAt(s, conns, seat), { t: 'pass' }, T0 + 250 * 20 + 10 + seat)).state;
    expect(s.round!).toMatchObject({ phase: 'burying', dealer: 2, level: 2, trump: suitOfKind(kindOf(two)) });
    for (let seat = 0; seat < 5; seat++) expect(buildView(s, s.players[seat]!.id, new Set(), 'test').round!.dealer).toBe(2);
    expect(s.round!.hands[2]).toHaveLength(20 + 8);
  });
});
