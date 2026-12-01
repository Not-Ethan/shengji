// Per-player views (plan Task 14; docs/rules.md section 13; design 7.1 and 8):
// what each seat is sent, that it is complete for a player who missed what
// happened, and that nothing the player may not know is ever in it.

import { describe, expect, it } from 'vitest';
import {
  KINDS_PER_DECK,
  allowedDecks,
  botPlay,
  botViewOf,
  buildDeck,
  canonicalSplit,
  caught,
  ctxOf,
  formatCards,
  kindOf,
  pointsOf,
  sortHand,
  startRound,
  tableMath,
  trickWinner,
} from '../../src/engine/index';
import type { Call, CardId, FailedThrow, Kind, RoundState, TableMath, Trump } from '../../src/engine/index';
import * as roomIndex from '../../src/room/index';
import { SPEEDS } from '../../src/room/presets';
import { applyIntent, tick } from '../../src/room/room';
import type { Conn } from '../../src/room/room';
import type { Intent, RoomState, View } from '../../src/room/types';
import { buildView, viewCardIds } from '../../src/room/view';
import { c, k } from '../helpers';
import { NO_CONN, T0, act, env, lobbyOf, must, newRoom, playRound, seat, seeded } from './helpers';

const BUILD = 'test-build';
const NOBODY: ReadonlySet<string> = new Set();

// ---------------------------------------------------------------------------
// Helpers

const sorted = (ids: readonly CardId[]): CardId[] => [...ids].sort((a, b) => a - b);
const sameIds = (a: readonly CardId[], b: readonly CardId[]): boolean => {
  const x = sorted(a);
  const y = sorted(b);
  return x.length === y.length && x.every((id, i) => id === y[i]);
};

// Every viewer of a state: each seat's player, someone without a seat, and an
// id the room does not know.
function viewers(s: RoomState): { id: string | null; seat: number }[] {
  return [...s.players.map((p, i) => ({ id: p.id, seat: i })), { id: null, seat: -1 }, { id: 'stranger', seat: -1 }];
}

// Half the table online, so claimable and the online marks vary.
const someOnline = (s: RoomState): Set<string> => new Set(s.players.filter((_, i) => i % 2 === 0).map((p) => p.id));

// The card ids a viewer at `seat` (-1: no seat) may be sent (rules 13, and
// rules 3: identical copies cannot be told apart; plan Task 20b part A):
//   (a) their own hand,
//   (b) for the dealer, the kitty it took while burying and the cards it
//       buried while calling and playing,
//   (c) every card played to the current and the previous trick,
//   (d) the buried kitty once the round is done.
// Nothing else: kitty cards turned up under 6.4 and the cards of a failed
// throw that went back into the leader's hand travel as kinds, never as ids,
// because those cards stay in a hand.
function knowable(r: RoundState, seat: number): Set<CardId> {
  const ok = new Set<CardId>();
  const add = (ids: readonly CardId[]) => ids.forEach((id) => ok.add(id));
  const dealer = seat >= 0 && seat === r.dealer;
  if (seat >= 0) add(r.hands[seat]);
  if (dealer && r.phase === 'burying') add(r.kittyTaken);
  if (dealer && (r.phase === 'calling' || r.phase === 'playing')) add(r.kitty);
  add(shownInTricks(r));
  if (r.phase === 'done') add(r.kitty);
  return ok;
}

// The cards actually played to the current and the previous trick.
function shownInTricks(r: RoundState): CardId[] {
  const ok: CardId[] = [];
  for (const t of [r.trick, r.lastTrick]) {
    if (t === null) continue;
    for (const p of t.plays) ok.push(...p.cards);
  }
  return ok;
}

// What the view says a failed throw attempted: the kinds of its cards, in hand order.
const attemptedKinds = (attempted: readonly CardId[], x: { level: number; trump: Trump }): Kind[] => sortHand(attempted.map(kindOf), x);

// The tables the simulations cycle through: players and the decks setting.
const TABLES: { players: number; decks: 'auto' | number }[] = [
  { players: 4, decks: 'auto' },
  { players: 4, decks: 1 },
  { players: 5, decks: 3 },
  { players: 6, decks: 'auto' },
  { players: 5, decks: 1 },
  { players: 7, decks: 'auto' },
  { players: 8, decks: 5 },
  { players: 9, decks: 'auto' },
  { players: 13, decks: 6 },
  { players: 16, decks: 8 },
];

// Plays `rounds` rounds of random legal moves, every move through applyIntent
// and tick (tests/room/helpers.ts playRound). Each game plays up to three
// rounds, the host starting the next; games cycle through `tables`. `check`
// sees every state the room passes through, from the first card dealt to the
// round's end.
function simulate(rounds: number, check: (s: RoomState) => void, tables = TABLES, firstSeed = 1): number {
  let played = 0;
  for (let g = 0; played < rounds; g++) {
    const table = tables[g % tables.length];
    const seed = firstSeed + g;
    const names = Array.from({ length: table.players }, (_, i) => `P${i}`);
    let { state: s, conns } = lobbyOf(names);
    s = must(act(s, conns[0], { t: 'settings', speed: 'fast', decks: table.decks })).state;
    s = must(applyIntent(s, conns[0], { t: 'start' }, env(T0, [], seed))).state;
    let now = T0;
    for (let r = 0; r < 3 && played < rounds; r++) {
      check(s);
      const driven = playRound(s, conns, seeded(seed * 7919 + r * 104729), { now, after: check });
      s = driven.state;
      now = driven.now;
      played++;
      if (s.phase !== 'roundEnd') break;
      now += 10;
      s = must(applyIntent(s, conns[0], { t: 'nextRound' }, env(now, [], seed * 31 + r))).state;
    }
  }
  return played;
}

// A deck for this table that deals each seat the cards named for it, then
// tops every hand up to math.hand and the kitty up to math.kitty with the
// cards nobody named, lowest id first. All the text is parsed together, so
// repeats of a kind get different decks.
function deckFor(math: TableMath, named: readonly string[], kitty = ''): CardId[] {
  const texts = [...named, kitty];
  const counts = texts.map((t) => (t.trim() === '' ? 0 : t.trim().split(/\s+/).length));
  const ids = c(texts.join(' '));
  const used = new Set(ids);
  const spare = buildDeck(math.decks).filter((id) => !used.has(id));
  let at = 0;
  const groups = counts.map((n) => {
    const g = ids.slice(at, at + n);
    at += n;
    return g;
  });
  const fill = (cards: CardId[], size: number): CardId[] => {
    if (cards.length > size) throw new Error(`deckFor: ${cards.length} cards named for ${size} places`);
    while (cards.length < size) cards.push(spare.shift()!);
    return cards;
  };
  const hands = Array.from({ length: math.players }, (_, s) => fill(s < named.length ? groups[s] : [], math.hand));
  const kit = fill(groups[named.length], math.kitty);
  const stock: CardId[] = [];
  for (let t = 0; t < math.hand; t++) for (let s = 0; s < math.players; s++) stock.push(hands[s][t]);
  return [...stock, ...kit];
}

// The same deck with the two given ids exchanged (two seats, or a seat and
// the kitty, swap one card each).
function swapped(deck: readonly CardId[], a: CardId, b: CardId): CardId[] {
  const out = deck.slice();
  const i = out.indexOf(a);
  const j = out.indexOf(b);
  if (i < 0 || j < 0) throw new Error('swapped: id not in the deck');
  out[i] = b;
  out[j] = a;
  return out;
}

// These players seated (the first hosts), speed fast, the game started, the
// round replaced by one dealt from deckFor(named, kitty) (passed through
// `alter` when given), and the deal ticked to its end: the declaration window
// is open at `now`.
function dealtWith(
  names: string[],
  named: string[],
  kitty = '',
  alter: (deck: CardId[]) => CardId[] = (deck) => deck,
): { state: RoomState; conns: Conn[]; now: number } {
  let { state: s, conns } = lobbyOf(names);
  s = must(act(s, conns[0], { t: 'settings', speed: 'fast' })).state;
  s = must(act(s, conns[0], { t: 'start' })).state;
  const r = s.round!;
  s = { ...s, round: startRound({ math: r.math, levels: r.levels, dealer: r.dealer, deck: alter(deckFor(r.math, named, kitty)) }) };
  const now = s.dealTickAt! + SPEEDS.fast.tickMs * (r.math.hand - 1);
  s = tick(s, { now, rng: () => 0.5 }).state;
  expect(s.round!.phase).toBe('declaring');
  return { state: s, conns, now };
}

// The ids in this hand of the cards in the text, each id once.
function cardsIn(hand: readonly CardId[], text: string): CardId[] {
  const left = hand.slice();
  return text.split(/\s+/).map((token) => {
    const i = left.findIndex((id) => kindOf(id) === k(token));
    if (i < 0) throw new Error(`cardsIn: no ${token} left in the hand`);
    return left.splice(i, 1)[0];
  });
}

// A view with every card id replaced by its kind: what the view says under
// rules 3, where identical cards cannot be told apart.
const ID_FIELDS = new Set(['hand', 'kittyTaken', 'buried', 'cards', 'forced', 'kitty']);
function asKinds(x: unknown, key = ''): unknown {
  if (Array.isArray(x)) return ID_FIELDS.has(key) ? x.map((id: CardId) => kindOf(id)) : x.map((v) => asKinds(v));
  if (typeof x === 'object' && x !== null) return Object.fromEntries(Object.entries(x).map(([kk, v]) => [kk, asKinds(v, kk)]));
  return x;
}

// Whether two views say the same thing once copies are renamed: equal in
// every field, the card ids matched one to one by a renaming that keeps each
// card's kind. (Comparing kinds alone would let one view show two copies
// where the other shows one copy twice.)
function sameUpToCopies(a: unknown, b: unknown): boolean {
  const ab = new Map<CardId, CardId>();
  const ba = new Map<CardId, CardId>();
  const same = (x: unknown, y: unknown, key: string): boolean => {
    if (Array.isArray(x) || Array.isArray(y)) {
      if (!Array.isArray(x) || !Array.isArray(y) || x.length !== y.length) return false;
      if (!ID_FIELDS.has(key)) return x.every((v, i) => same(v, y[i], ''));
      return x.every((idA: CardId, i) => {
        const idB = y[i] as CardId;
        if (kindOf(idA) !== kindOf(idB) || (ab.get(idA) ?? idB) !== idB || (ba.get(idB) ?? idA) !== idA) return false;
        ab.set(idA, idB);
        ba.set(idB, idA);
        return true;
      });
    }
    if (typeof x === 'object' && x !== null && typeof y === 'object' && y !== null) {
      const keys = Object.keys(x).sort();
      if (JSON.stringify(keys) !== JSON.stringify(Object.keys(y).sort())) return false;
      return keys.every((kk) => same((x as Record<string, unknown>)[kk], (y as Record<string, unknown>)[kk], kk));
    }
    return x === y;
  };
  return same(a, b, '');
}

// A walk over a view: calls `visit` with every key and value anywhere in it.
function walk(x: unknown, visit: (key: string, value: unknown) => void): void {
  if (Array.isArray(x)) x.forEach((v) => walk(v, visit));
  else if (typeof x === 'object' && x !== null) {
    for (const [key, value] of Object.entries(x)) {
      visit(key, value);
      walk(value, visit);
    }
  }
}

// Exact field lists of the wire types (src/room/types.ts): a view never
// carries anything more, such as tokens, other hands, the stock or call counts.
const VIEW_KEYS = ['allowedDecks', 'build', 'canJoin', 'claimable', 'code', 'decks', 'hostId', 'math', 'notices', 'phase', 'players', 'round', 'roundNumber', 'seq', 'settings', 'winners', 'you'];
const ROUND_KEYS = ['buried', 'calls', 'caught', 'dealer', 'dealt', 'declarations', 'declareEndsAt', 'firstRound', 'friends', 'hand', 'handSizes', 'kittyRevealed', 'kittySize', 'kittyTaken', 'lastTrick', 'level', 'levels', 'passed', 'phase', 'piles', 'result', 'trick', 'tricksPlayed', 'trump', 'turn'];
const TRICK_KEYS = ['failedThrow', 'leadSeat', 'plays', 'points', 'units', 'winning'];
const CALL_KEYS = ['dealerHolds', 'friend', 'kind', 'occurrence', 'together'];
const PLAYER_KEYS = ['id', 'level', 'name', 'online'];
const RESULT_KEYS = ['attackerPoints', 'dealerSideWins', 'gain', 'kitty', 'kittyBonus', 'kittyPoints', 'levelsAfter', 'multiplier', 'nextDealer', 'passedA', 'trickPoints', 'winningSeats'];
const keysOf = (x: object): string[] => Object.keys(x).sort();

// The six-player round of the "fresh view" test, up to the failed throw.
//
// Three decks, level 2. Seat 1 declares one 2♥, seat 2 overrides with 2♠2♠,
// everyone passes: seat 2 deals with ♠ trump and buries the kitty it took.
// Calls: the 1st A♥ (the dealer holds all three) and the 1st big joker (seat 0
// holds all three: the dealer holds none). The dealer throws K♥ Q♥Q♥: nobody
// else holds an A♥, so the K♥ single stands, but seat 3's K♥K♥ beats the
// pair. The throw fails, Q♥Q♥ is played, and seat 3 is named.
const SIX = ['Ann', 'Bo', 'Cy', 'Di', 'Ed', 'Fay'];
const SIX_CALLS: Call[] = [
  { kind: k('AH'), together: 1, occurrence: 1 },
  { kind: k('BJ'), together: 1, occurrence: 1 },
];
function failedThrowRound() {
  const dealt = dealtWith(SIX, ['BJ BJ BJ', '2H', '2S 2S AH AH AH KH QH QH', 'KH KH']);
  let { state: s, now } = dealt;
  const { conns } = dealt;
  const step = (seatIndex: number, intent: Intent) => {
    now += 10;
    s = must(act(s, conns[seatIndex], intent, now)).state;
  };
  step(1, { t: 'declare', cards: cardsIn(s.round!.hands[1], '2H') });
  step(2, { t: 'declare', cards: cardsIn(s.round!.hands[2], '2S 2S') });
  for (let i = 0; i < SIX.length; i++) step(i, { t: 'pass' });
  expect(s.round!.phase).toBe('burying');
  // The dealer buries what its own view marks as the kitty it took.
  step(2, { t: 'bury', cards: buildView(s, 'p3', NOBODY, BUILD).round!.kittyTaken });
  step(2, { t: 'call', calls: SIX_CALLS });
  const attempted = cardsIn(s.round!.hands[2], 'KH QH QH');
  step(2, { t: 'play', cards: attempted });
  return { state: s, conns, now, attempted };
}

// ---------------------------------------------------------------------------

describe('the plan examples', () => {
  it("shows a player their own hand and nobody else's", () => {
    let checked = 0;
    let midDeal = 0;
    let midPlay = 0;
    let done = 0;
    const tables = new Set<string>();
    const check = (s: RoomState) => {
      const r = s.round;
      const online = someOnline(s);
      if (r !== null) tables.add(`${r.math.players}x${r.math.decks}`);
      for (const { id, seat: p } of viewers(s)) {
        const v = buildView(s, id, online, BUILD);
        if (r === null) {
          if (v.round !== null) throw new Error('a round view without a round');
          continue;
        }
        const rv = v.round!;
        const allowed = knowable(r, p);
        const leaked = viewCardIds(v).filter((card) => !allowed.has(card));
        if (leaked.length > 0) throw new Error(`seat ${p} is shown ${formatCards(leaked)} in phase ${r.phase}`);
        if (!sameIds(rv.hand, p >= 0 ? r.hands[p] : [])) throw new Error(`seat ${p} is not shown its own hand in phase ${r.phase}`);
        if (!rv.handSizes.every((n, i) => n === r.hands[i].length)) throw new Error('hand sizes differ from the hands');
        checked++;
      }
      if (r?.phase === 'dealing' && r.dealt > 0) midDeal++;
      if (r?.phase === 'playing' && r.trick !== null) midPlay++;
      if (r?.phase === 'done') done++;
    };
    expect(simulate(30, check)).toBe(30);
    expect(checked).toBeGreaterThan(10_000);
    expect(midDeal).toBeGreaterThan(0);
    expect(midPlay).toBeGreaterThan(0);
    expect(done).toBe(30);
    // Every table was played, from four players to sixteen with eight decks.
    expect([...tables].sort()).toEqual(['13x6', '16x8', '4x1', '4x2', '5x1', '5x3', '6x3', '7x3', '8x5', '9x4']);
  }, 120_000);

  it('hides the kitty from everyone but the dealer until the round ends', () => {
    let burying = 0;
    let ends = 0;
    const check = (s: RoomState) => {
      const r = s.round;
      if (r === null) return;
      const played = new Set(shownInTricks(r));
      for (const { id, seat: p } of viewers(s)) {
        const v = buildView(s, id, NOBODY, BUILD);
        const rv = v.round!;
        const shown = new Set(viewCardIds(v));
        const isDealer = p >= 0 && p === r.dealer;
        const where = `seat ${p} in phase ${r.phase}`;
        if (r.phase === 'dealing' || r.phase === 'declaring') {
          // The set-aside kitty: nobody has it yet, the dealer of a later round included.
          if (r.kitty.some((card) => shown.has(card))) throw new Error(`${where} is shown the kitty before it is taken`);
        }
        if (r.phase === 'burying') {
          if (isDealer) {
            if (rv.kittyTaken.length !== r.math.kitty || !sameIds(rv.kittyTaken, r.kittyTaken)) throw new Error(`${where}: the dealer is not shown the kitty it took`);
          } else {
            if (rv.kittyTaken.length !== 0) throw new Error(`${where} is shown kittyTaken`);
            // Not even the cards turned up under 6.4: those are shown by kind only.
            if (r.kittyTaken.some((card) => shown.has(card))) throw new Error(`${where} is shown a kitty card`);
          }
        } else if (rv.kittyTaken.length !== 0) {
          throw new Error(`${where}: kittyTaken outside burying`);
        }
        if (r.phase === 'calling' || r.phase === 'playing') {
          // The dealer may look at what it buried (5.3); nobody else sees any of it.
          if (isDealer) {
            if (!sameIds(rv.buried, r.kitty)) throw new Error(`${where}: the dealer is not shown what it buried`);
          } else {
            if (rv.buried.length !== 0) throw new Error(`${where} is shown the buried cards`);
            if (r.kitty.some((card) => shown.has(card))) throw new Error(`${where} is shown a buried card`);
          }
          if (!isDealer && r.kittyTaken.some((card) => shown.has(card) && !played.has(card))) {
            throw new Error(`${where} is shown a card the dealer took from the kitty`);
          }
        } else if (rv.buried.length !== 0) {
          throw new Error(`${where}: buried outside calling and playing`);
        }
        if (r.phase === 'done') {
          if (rv.result === null || !sameIds(rv.result.kitty, r.kitty)) throw new Error(`${where}: the buried kitty is not shown at the end`);
          expect(rv.result).toEqual({ ...r.result, kitty: r.kitty });
        } else if (rv.result !== null) {
          throw new Error(`${where}: a result before the round is done`);
        }
      }
      if (r.phase === 'burying') burying++;
      if (r.phase === 'done') ends++;
    };
    expect(simulate(12, check, TABLES, 101)).toBe(12);
    expect(burying).toBe(12);
    expect(ends).toBe(12);
  }, 60_000);

  it('never contains a token', () => {
    const tokens = ['tok-Ann-5c1e9b', 'tok-Bo-77aa02', 'tok-Cy-e0e0e0', 'tok-Di-1f2f3f'];
    const names = ['Ann', 'Bo', 'Cy', 'Di'];
    let s = newRoom();
    const conns: Conn[] = [];
    names.forEach((name, i) => {
      const r = seat(s, name, tokens[i]);
      s = r.state;
      conns.push(r.conn);
    });
    // A second device claims Bo's seat while Bo is offline: Bo's seat now holds two tokens.
    const claimToken = 'tok-claim-9d8c7b'; // gitleaks:allow -- synthetic offline test fixture
    const greeted = must(applyIntent(s, NO_CONN, { t: 'hello', token: claimToken, build: BUILD }, env(T0)));
    s = must(applyIntent(greeted.state, greeted.conn, { t: 'claim', playerId: 'p2' }, env(T0, ['p1', 'p3', 'p4']))).state;
    expect(s.players[1].tokens).toEqual([tokens[1], claimToken]);
    const all = [...tokens, claimToken];

    let checked = 0;
    const check = (state: RoomState) => {
      for (const { id } of viewers(state)) {
        const v = buildView(state, id, someOnline(state), BUILD);
        const text = JSON.stringify(v);
        for (const token of all) if (text.includes(token)) throw new Error(`a view holds the token ${token}`);
        walk(v, (key) => {
          if (key === 'tokens' || key === 'token') throw new Error(`a view has a "${key}" field`);
        });
        checked++;
      }
    };
    check(s);
    expect(buildView(s, null, NOBODY, BUILD).notices).toEqual([{ seq: s.seq, type: 'claimed', playerId: 'p2' }]);
    s = must(act(s, conns[0], { t: 'settings', speed: 'fast' })).state;
    s = must(act(s, conns[0], { t: 'start' })).state;
    const driven = playRound(s, conns, seeded(5), { after: check });
    expect(driven.state.phase).toBe('roundEnd');
    check(driven.state);
    expect(checked).toBeGreaterThan(500);
  });

  it('a fresh view is complete', () => {
    const { state: s, attempted } = failedThrowRound();
    const r = s.round!;
    expect(r.phase).toBe('playing');

    // Seat 4 (Ed) opens the room now and sees everything public that happened.
    const v = buildView(s, 'p5', NOBODY, BUILD);
    const rv = v.round!;
    expect(rv.phase).toBe('playing');
    expect(rv.declarations).toEqual([
      { seat: 1, kind: k('2H'), count: 1 },
      { seat: 2, kind: k('2S'), count: 2 },
    ]);
    expect(rv.trump).toBe('S');
    expect(rv.dealer).toBe(2);
    expect(rv.firstRound).toBe(true);
    expect(rv.levels).toEqual([2, 2, 2, 2, 2, 2]);
    expect(rv.kittyRevealed).toEqual([]);
    expect(rv.kittyTaken).toEqual([]);
    expect(rv.buried).toEqual([]);
    expect(rv.calls).toEqual([
      { kind: k('AH'), together: 1, occurrence: 1, dealerHolds: true, friend: null },
      { kind: k('BJ'), together: 1, occurrence: 1, dealerHolds: false, friend: null },
    ]);
    expect(rv.friends).toEqual([]);
    expect(rv.turn).toBe(3);

    const qq = attempted.slice(1);
    const trick = rv.trick!;
    expect(trick.leadSeat).toBe(2);
    expect(trick.units).toEqual(r.trick!.units);
    expect(trick.units).toHaveLength(1);
    expect(trick.units[0]).toMatchObject({ width: 2, length: 1, group: 'H', kinds: [k('QH')], cards: sorted(qq) });
    expect(trick.plays).toEqual([{ seat: 2, cards: sorted(qq) }]);
    // The attempt by kind, in hand order: the K♥ went back into the dealer's
    // hand, so its id must not be shown (rules 3, 13).
    expect(trick.failedThrow).toEqual({ seat: 2, attempted: [k('KH'), k('QH'), k('QH')], forced: sorted(qq), beatenBy: 3 });
    expect(trick.winning).toBe(2);
    // The K♥ was shown and taken back: it is not among the cards played.
    expect(trick.points).toBe(0);
    expect(rv.handSizes).toEqual([26, 26, 24, 26, 26, 26]);
    expect(rv.lastTrick).toBeNull();
    expect(rv.result).toBeNull();
    expect(sameIds(viewCardIds(v), [...r.hands[4], ...qq])).toBe(true);
    expect(viewCardIds(v)).not.toContain(attempted[0]);

    // A room restored from storage gives the very same view.
    expect(buildView(JSON.parse(JSON.stringify(s)) as RoomState, 'p5', NOBODY, BUILD)).toEqual(v);
    // So does a viewer without a seat, apart from the hand.
    const outsider = buildView(s, null, NOBODY, BUILD).round!;
    expect({ ...outsider, hand: rv.hand }).toEqual(rv);
    expect(outsider.hand).toEqual([]);
  });

  it('describes the table for the lobby', () => {
    let s = newRoom();
    expect(buildView(s, null, NOBODY, 'b1')).toEqual({
      build: 'b1',
      seq: 0,
      code: 'TEST',
      phase: 'lobby',
      you: null,
      hostId: null,
      players: [],
      settings: { decks: 'auto', speed: 'normal' },
      decks: 2,
      allowedDecks: [1, 2],
      math: null,
      canJoin: true,
      claimable: [],
      roundNumber: 0,
      round: null,
      winners: null,
      notices: [],
    } satisfies View);

    s = seat(s, 'Ann', 'ta').state;
    s = seat(s, 'Bo', 'tb').state;
    const online = new Set(['p1']);
    const outsider = buildView(s, null, online, 'b1');
    expect(outsider.math).toBeNull();
    expect(outsider.decks).toBe(2);
    expect(outsider.allowedDecks).toEqual([1, 2]);
    expect(outsider.canJoin).toBe(true);
    expect(outsider.claimable).toEqual(['p2']);
    expect(buildView(s, null, new Set(['p1', 'p2']), 'b1').claimable).toEqual([]);
    expect(buildView(s, null, NOBODY, 'b1').claimable).toEqual(['p1', 'p2']);
    // A seated viewer is offered neither.
    const ann = buildView(s, 'p1', online, 'b1');
    expect(ann.canJoin).toBe(false);
    expect(ann.claimable).toEqual([]);

    for (const name of ['Cy', 'Di', 'Ed', 'Fay']) s = seat(s, name, `t-${name}`).state;
    const six = buildView(s, null, NOBODY, 'b1');
    expect(six.math).toMatchObject({ players: 6, decks: 3, hand: 26, kitty: 6, friends: 2, threshold: 120 });
    expect(six.math).toEqual(tableMath(6, 3));
    expect(six.decks).toBe(3);
    expect(six.allowedDecks).toEqual([1, 2, 3]);

    // A fixed deck count is what the table numbers use.
    s = must(act(s, { token: 'ta', playerId: 'p1' }, { t: 'settings', decks: 2 })).state;
    const fixed = buildView(s, null, NOBODY, 'b1');
    expect(fixed.settings).toEqual({ decks: 2, speed: 'normal' });
    expect(fixed.decks).toBe(2);
    expect(fixed.math).toEqual(tableMath(6, 2));
    expect(fixed.math!.hand).toBe(17);

    // A full room cannot be joined.
    for (let i = 6; i < 16; i++) s = seat(s, `P${i}`, `tp${i}`).state;
    expect(buildView(s, null, NOBODY, 'b1').canJoin).toBe(false);
  });

  it('marks who is online and who is host', () => {
    const { state: s, conns } = lobbyOf(['Ann', 'Bo', 'Cy', 'Di']);
    const online = new Set(['p1', 'p3']);
    s.players.forEach((p, i) => {
      const v = buildView(s, p.id, online, BUILD);
      expect(v.players).toEqual([
        { id: 'p1', name: 'Ann', level: 2, online: true },
        { id: 'p2', name: 'Bo', level: 2, online: false },
        { id: 'p3', name: 'Cy', level: 2, online: true },
        { id: 'p4', name: 'Di', level: 2, online: false },
      ]);
      expect(v.you).toEqual({ id: p.id, seat: i, isHost: i === 0 });
      expect(v.hostId).toBe('p1');
    });
    expect(buildView(s, null, NOBODY, BUILD).players.every((p) => !p.online)).toBe(true);
    expect(buildView(s, null, new Set(['p1', 'p2', 'p3', 'p4']), BUILD).players.every((p) => p.online)).toBe(true);

    // The host leaves: the next player hosts, and the one who left sees the room from outside.
    const left = must(act(s, conns[0], { t: 'leave' })).state;
    expect(buildView(left, 'p2', online, BUILD).you).toEqual({ id: 'p2', seat: 0, isHost: true });
    expect(buildView(left, 'p2', online, BUILD).hostId).toBe('p2');
    expect(buildView(left, 'p3', online, BUILD).you).toEqual({ id: 'p3', seat: 1, isHost: false });
    const gone = buildView(left, 'p1', online, BUILD);
    expect(gone.you).toBeNull();
    expect(gone.canJoin).toBe(true);

    // Seats follow the order the host sets.
    const reordered = must(act(s, conns[0], { t: 'reorder', order: ['p4', 'p3', 'p2', 'p1'] })).state;
    expect(buildView(reordered, 'p1', online, BUILD).you).toEqual({ id: 'p1', seat: 3, isHost: true });
    expect(buildView(reordered, 'p4', online, BUILD).you).toEqual({ id: 'p4', seat: 0, isHost: false });
    expect(buildView(reordered, null, online, BUILD).players.map((p) => [p.id, p.online])).toEqual([
      ['p4', false], ['p3', true], ['p2', false], ['p1', true],
    ]);
  });
});

describe('more of rules section 13', () => {
  it('a view does not change when cards its player may not know are moved around', () => {
    // Swapping cards between two other hands, or between another hand and a
    // kitty the viewer may not see, must leave the view exactly as it was.
    // Swapping a card of the viewer's own hand must change it.
    let hidden = 0;
    let own = 0;
    const swapped = (s: RoomState, a: { seat: number | 'kitty'; i: number }, b: { seat: number; i: number }): RoomState => {
      const r = s.round!;
      const hands = r.hands.map((h) => h.slice());
      const kitty = r.kitty.slice();
      const from = a.seat === 'kitty' ? kitty : hands[a.seat];
      const held = from[a.i];
      from[a.i] = hands[b.seat][b.i];
      hands[b.seat][b.i] = held;
      return { ...s, round: { ...r, hands, kitty } };
    };
    const check = (s: RoomState) => {
      const r = s.round;
      if (r === null) return;
      const n = r.hands.length;
      for (const { id, seat: p } of viewers(s)) {
        const view = (state: RoomState) => JSON.stringify(buildView(state, id, NOBODY, BUILD));
        const base = view(s);
        const others = [...Array(n).keys()].filter((q) => q !== p && r.hands[q].length > 0);
        if (others.length >= 2) {
          const a = others[0];
          const b = others[others.length - 1];
          if (view(swapped(s, { seat: a, i: 0 }, { seat: b, i: r.hands[b].length - 1 })) !== base) {
            throw new Error(`seat ${p}'s view changed when seats ${a} and ${b} swapped a card (phase ${r.phase})`);
          }
          hidden++;
        }
        const kittyHidden = r.phase !== 'done' && (p !== r.dealer || r.phase === 'dealing' || r.phase === 'declaring');
        if (kittyHidden && r.kitty.length > 0 && others.length > 0) {
          const q = others[0];
          if (view(swapped(s, { seat: 'kitty', i: r.kitty.length - 1 }, { seat: q, i: 0 })) !== base) {
            throw new Error(`seat ${p}'s view changed when the kitty and seat ${q} swapped a card (phase ${r.phase})`);
          }
          hidden++;
        }
        if (p >= 0 && r.hands[p].length > 0 && others.length > 0) {
          if (view(swapped(s, { seat: p, i: 0 }, { seat: others[0], i: 0 })) === base) {
            throw new Error(`seat ${p}'s view did not change when its own hand did`);
          }
          own++;
        }
      }
    };
    expect(simulate(8, check, TABLES.slice(0, 6), 201)).toBe(8);
    expect(hidden).toBeGreaterThan(1000);
    expect(own).toBeGreaterThan(1000);
  }, 60_000);

  it('shows kitty cards turned up under 6.4 to everyone for the rest of the round', () => {
    // Level 2, nobody declares: 3♠ is turned, then 2♦ (a level card) fixes ♦
    // as trump. 4♣ and 5♥ stay face down. Seat 0 deals and buries the kitty.
    const dealt = dealtWith(['Ann', 'Bo', 'Cy', 'Di'], [], '3S 2D 4C 5H');
    let { state: s, now } = dealt;
    const { conns } = dealt;
    const kitty = s.round!.kitty.slice();
    const [turned, faceDown] = [kitty.slice(0, 2), kitty.slice(2)];
    expect(formatCards(turned)).toBe('3S 2D');
    for (let i = 0; i < 4; i++) {
      now += 10;
      s = must(act(s, conns[i], { t: 'pass' }, now)).state;
    }
    expect(s.round!.phase).toBe('burying');
    expect(s.round!.trump).toBe('D');
    expect(s.round!.dealer).toBe(0);

    // By kind, in the order turned: 3♠ then 2♦.
    const turnedKinds = [k('3S'), k('2D')];
    for (const { id, seat: p } of viewers(s)) {
      const v = buildView(s, id, NOBODY, BUILD);
      const rv = v.round!;
      expect(rv.kittyRevealed).toEqual(turnedKinds);
      expect(rv.kittyTaken).toEqual(p === 0 ? kitty : []);
      // Only the dealer, who now holds them, is sent their ids.
      if (p !== 0) expect(viewCardIds(v).filter((card) => kitty.includes(card))).toEqual([]);
    }
    now += 10;
    s = must(act(s, conns[0], { t: 'bury', cards: kitty }, now)).state;

    let steps = 0;
    const check = (state: RoomState) => {
      const r = state.round!;
      for (const { id, seat: p } of viewers(state)) {
        const v = buildView(state, id, NOBODY, BUILD);
        const shown = new Set(viewCardIds(v));
        expect(v.round!.kittyRevealed).toEqual(turnedKinds);
        if (r.phase !== 'done') {
          // The dealer looks at what it buried; nobody else is sent any of it, turned up or not.
          const own = p === 0 ? kitty : [];
          if (kitty.some((card) => shown.has(card) !== own.includes(card))) throw new Error(`seat ${p} is shown the wrong buried cards in phase ${r.phase}`);
          if (p !== 0 && faceDown.some((card) => shown.has(card))) throw new Error(`seat ${p} is shown a face-down buried card`);
        }
        if (r.phase === 'done') expect(v.round!.result!.kitty).toEqual(kitty);
      }
      steps++;
    };
    check(s);
    const end = playRound(s, conns, seeded(11), { now, after: check });
    expect(end.state.round!.phase).toBe('done');
    expect(steps).toBeGreaterThan(100);
  });

  it('a failed throw stays visible in the previous trick', () => {
    const start = failedThrowRound();
    const { conns, attempted } = start;
    let { state: s, now } = start;
    // The other five follow, each with a legal play.
    while (s.round!.trick !== null) {
      const turn = s.round!.turn!;
      now += 10;
      s = must(act(s, conns[turn], { t: 'play', cards: botPlay(botViewOf(s.round!, turn), seeded(turn + 1)) }, now)).state;
    }
    const r = s.round!;
    const rv = buildView(s, 'p1', NOBODY, BUILD).round!;
    expect(rv.trick).toBeNull();
    expect(rv.tricksPlayed).toBe(1);
    const last = rv.lastTrick!;
    expect(last.failedThrow).toEqual({ seat: 2, attempted: attemptedKinds(attempted, ctxOf(r)), forced: sorted(attempted.slice(1)), beatenBy: 3 });
    expect(last.plays).toEqual(r.lastTrick!.plays);
    expect(last.units).toEqual(r.lastTrick!.units);
    expect(last.winning).toBe(r.lastTrick!.winner);
    expect(last.points).toBe(r.lastTrick!.points);
    expect(rv.turn).toBe(r.lastTrick!.winner);
  });

  it('trick.winning and trick.points follow the plays so far', () => {
    // Four players, two decks, level 2. Seat 0 declares 2♠ and deals with ♠
    // trump. Seat 2 holds no plain ♥. Seat 0 leads 5♥, seat 1 plays 10♥ (now
    // winning), seat 2 trumps with 3♠ (now winning), seat 3 plays K♥.
    const dealt = dealtWith(['Ann', 'Bo', 'Cy', 'Di'], [
      '2S 5H 3H 3H 4H 4H 6H 6H 7H',
      '10H 5H 7H 8H 8H 9H 9H JH',
      '3S',
      'KH KH 10H JH QH QH AH AH',
    ]);
    let { state: s, now } = dealt;
    const { conns } = dealt;
    const step = (seatIndex: number, intent: Intent) => {
      now += 10;
      s = must(act(s, conns[seatIndex], intent, now)).state;
    };
    step(0, { t: 'declare', cards: cardsIn(s.round!.hands[0], '2S') });
    for (let i = 0; i < 4; i++) step(i, { t: 'pass' });
    step(0, { t: 'bury', cards: s.round!.kittyTaken });
    step(0, { t: 'call', calls: [{ kind: k('AD'), together: 1, occurrence: 1 }] });
    expect(s.round!.trump).toBe('S');

    const expectTrick = (winning: number, points: number) => {
      const r = s.round!;
      const trick = buildView(s, 'p2', NOBODY, BUILD).round!.trick!;
      expect(trick.winning).toBe(winning);
      expect(trick.winning).toBe(trickWinner(r.trick!.units, r.trick!.plays, ctxOf(r)));
      expect(trick.points).toBe(points);
      expect(trick.points).toBe(pointsOf(r.trick!.plays.flatMap((p) => p.cards)));
    };
    step(0, { t: 'play', cards: cardsIn(s.round!.hands[0], '5H') });
    expectTrick(0, 5);
    step(1, { t: 'play', cards: cardsIn(s.round!.hands[1], '10H') });
    expectTrick(1, 15);
    step(2, { t: 'play', cards: cardsIn(s.round!.hands[2], '3S') });
    expectTrick(2, 15);
    step(3, { t: 'play', cards: cardsIn(s.round!.hands[3], 'KH') });

    const rv = buildView(s, 'p2', NOBODY, BUILD).round!;
    expect(rv.trick).toBeNull();
    expect(rv.lastTrick).toMatchObject({ leadSeat: 0, winning: 2, points: 25 });
    expect(rv.lastTrick!.plays.map((p) => formatCards(p.cards))).toEqual(['5H', '10H', '3S', 'KH']);
    expect(rv.piles).toEqual([0, 0, 25, 0]);
    expect(rv.caught).toBe(25);
    expect(rv.turn).toBe(2);
    expect(rv.tricksPlayed).toBe(1);
  });

  it('agrees with the round at every step of random rounds', () => {
    // The public numbers of the view, against the round state they come from.
    let checked = 0;
    const check = (s: RoomState) => {
      const r = s.round;
      if (r === null) return;
      const ctx = ctxOf(r);
      for (const { id, seat: p } of viewers(s)) {
        const v = buildView(s, id, NOBODY, BUILD);
        const rv = v.round!;
        expect(v.phase).toBe(s.phase);
        expect(v.seq).toBe(s.seq);
        expect(v.decks).toBe(s.decks);
        expect(v.math).toEqual(r.math);
        expect(v.players.map((pl) => pl.level)).toEqual(s.players.map((pl) => pl.level));
        expect(v.canJoin).toBe(false);
        expect(rv).toMatchObject({
          phase: r.phase,
          level: r.level,
          levels: r.levels,
          trump: r.trump,
          dealer: r.dealer,
          firstRound: r.firstRound,
          dealt: r.dealt,
          kittySize: r.math.kitty,
          kittyRevealed: r.kittyRevealed.map(kindOf),
          declarations: r.declarations,
          passed: r.passed,
          friends: r.friends,
          piles: r.piles,
          caught: caught(r),
          turn: r.turn,
          tricksPlayed: r.tricksPlayed,
        });
        expect(rv.declareEndsAt).toBe(r.phase === 'declaring' ? s.declareEndsAt : null);
        expect(rv.calls).toEqual(r.calls.map((cl) => ({ kind: cl.kind, together: cl.together, occurrence: cl.occurrence, dealerHolds: cl.dealerHolds, friend: cl.friend })));
        const failedView = (f: FailedThrow | null) =>
          f === null ? null : { seat: f.seat, attempted: attemptedKinds(f.attempted, ctx), forced: f.forced, beatenBy: f.beatenBy };
        if (r.trick === null) expect(rv.trick).toBeNull();
        else {
          expect(rv.trick).toEqual({
            leadSeat: r.trick.leadSeat,
            units: r.trick.units,
            plays: r.trick.plays,
            failedThrow: failedView(r.trick.failedThrow),
            winning: trickWinner(r.trick.units, r.trick.plays, ctx),
            points: pointsOf(r.trick.plays.flatMap((pl) => pl.cards)),
          });
        }
        if (r.lastTrick === null) expect(rv.lastTrick).toBeNull();
        else {
          const { winner, points, failedThrow, ...rest } = r.lastTrick;
          expect(rv.lastTrick).toEqual({ ...rest, failedThrow: failedView(failedThrow), winning: winner, points });
        }
        const dealer = p >= 0 && p === r.dealer;
        expect(rv.buried).toEqual(dealer && (r.phase === 'calling' || r.phase === 'playing') ? r.kitty : []);
        if (p >= 0) expect(v.you).toEqual({ id: s.players[p].id, seat: p, isHost: s.hostId === s.players[p].id });
        checked++;
      }
    };
    expect(simulate(4, check, TABLES.slice(0, 4), 301)).toBe(4);
    expect(checked).toBeGreaterThan(1000);
  }, 60_000);
});

describe('the view itself', () => {
  it('holds exactly the fields of the wire types', () => {
    const { state: s, conns } = failedThrowRound();
    const v = buildView(s, 'p3', someOnline(s), BUILD);
    expect(keysOf(v)).toEqual(VIEW_KEYS);
    expect(keysOf(v.you!)).toEqual(['id', 'isHost', 'seat']);
    expect(keysOf(v.settings)).toEqual(['decks', 'speed']);
    v.players.forEach((p) => expect(keysOf(p)).toEqual(PLAYER_KEYS));
    const rv = v.round!;
    expect(keysOf(rv)).toEqual(ROUND_KEYS);
    rv.calls.forEach((cl) => expect(keysOf(cl)).toEqual(CALL_KEYS));
    expect(keysOf(rv.trick!)).toEqual(TRICK_KEYS);
    expect(keysOf(rv.trick!.failedThrow!)).toEqual(['attempted', 'beatenBy', 'forced', 'seat']);
    rv.trick!.plays.forEach((p) => expect(keysOf(p)).toEqual(['cards', 'seat']));
    rv.trick!.units.forEach((u) => expect(keysOf(u)).toEqual(['cards', 'group', 'kinds', 'length', 'top', 'width']));

    // A finished trick and a finished round.
    const end = playRound(s, conns, seeded(3)).state;
    expect(end.phase).toBe('roundEnd');
    const ev = buildView(end, 'p1', NOBODY, BUILD).round!;
    expect(keysOf(ev)).toEqual(ROUND_KEYS);
    expect(keysOf(ev.lastTrick!)).toEqual(TRICK_KEYS);
    expect(keysOf(ev.result!)).toEqual(RESULT_KEYS);
  });

  it('viewCardIds finds every card id in the view', () => {
    // Every array held under a card field anywhere in the view. Turned-up
    // kitty cards and a failed throw's attempt are kinds, not card ids.
    const CARD_FIELDS = new Set(['hand', 'kittyTaken', 'buried', 'cards', 'forced', 'kitty']);
    const everyCard = (v: View): CardId[] => {
      const ids = new Set<CardId>();
      walk(v, (key, value) => {
        if (CARD_FIELDS.has(key) && Array.isArray(value)) value.forEach((id: CardId) => ids.add(id));
      });
      return sorted([...ids]);
    };
    let checked = 0;
    let nonEmpty = 0;
    const check = (s: RoomState) => {
      for (const { id } of viewers(s)) {
        const v = buildView(s, id, NOBODY, BUILD);
        const ids = viewCardIds(v);
        expect(ids).toEqual(everyCard(v));
        expect(new Set(ids).size).toBe(ids.length);
        if (ids.length > 0) nonEmpty++;
        checked++;
      }
    };
    const { state: s, conns } = failedThrowRound();
    check(s);
    playRound(s, conns, seeded(9), { after: check });
    simulate(2, check, TABLES.slice(0, 2), 401);
    expect(nonEmpty).toBeGreaterThan(100);
    expect(checked).toBeGreaterThan(nonEmpty);
    // Without a round there are no cards at all.
    expect(viewCardIds(buildView(newRoom(), null, NOBODY, BUILD))).toEqual([]);
  });

  it('viewCardIds reads every card field, even ones a real round never fills apart', () => {
    // In a real round the kitty the dealer took is also in its hand, and the
    // forced cards are the lead's play; here every field has its own ids. The
    // kinds (turned-up kitty cards, a failed throw's attempt) are not ids.
    const { state: s, conns } = failedThrowRound();
    const sample = buildView(s, 'p3', NOBODY, BUILD).round!.trick!.units[0];
    const end = buildView(playRound(s, conns, seeded(4)).state, 'p1', NOBODY, BUILD);
    const trickOf = (n: number) => ({
      leadSeat: 0,
      units: [{ ...sample, cards: [n] }],
      plays: [{ seat: 0, cards: [n + 1] }],
      failedThrow: { seat: 0, attempted: [40, 41], forced: [n + 3], beatenBy: 1 },
      winning: 0,
      points: 0,
    });
    const v: View = {
      ...end,
      round: {
        ...end.round!,
        hand: [5, 1],
        kittyTaken: [2],
        buried: [7, 4],
        kittyRevealed: [42, 43],
        trick: trickOf(10),
        lastTrick: trickOf(20),
        result: { ...end.round!.result!, kitty: [30, 31] },
      },
    };
    expect(viewCardIds(v)).toEqual([1, 2, 4, 5, 7, 10, 11, 13, 20, 21, 23, 30, 31]);
  });

  it('is plain data that shares nothing with the state', () => {
    const { state: s } = failedThrowRound();
    const before = JSON.stringify(s);
    const v = buildView(s, 'p3', someOnline(s), BUILD);
    expect(JSON.parse(JSON.stringify(v))).toStrictEqual(v);
    // Changing every array and object in the view leaves the state as it was.
    walk(v, (_key, value) => {
      if (Array.isArray(value)) value.push(999);
    });
    expect(JSON.stringify(s)).toBe(before);
    // Building a view changes nothing either, and the same state gives the same view.
    expect(buildView(s, 'p3', someOnline(s), BUILD)).toEqual(buildView(s, 'p3', someOnline(s), BUILD));
    expect(JSON.stringify(s)).toBe(before);
  });

  it('uses the locked deck count once the game has started', () => {
    let { state: s, conns } = lobbyOf(['Ann', 'Bo', 'Cy', 'Di', 'Ed']);
    s = must(act(s, conns[0], { t: 'settings', decks: 3 })).state;
    expect(buildView(s, null, NOBODY, BUILD).decks).toBe(3);
    s = must(act(s, conns[0], { t: 'start' })).state;
    expect(s.decks).toBe(3);
    const v = buildView(s, null, NOBODY, BUILD);
    expect(v.decks).toBe(3);
    expect(v.math).toEqual(tableMath(5, 3));
    expect(v.math).toEqual(s.round!.math);
    expect(v.allowedDecks).toEqual(allowedDecks(5));
    // The table numbers come from the deck count the game locked, not from the setting.
    const odd: RoomState = { ...s, settings: { ...s.settings, decks: 1 } };
    expect(buildView(odd, null, NOBODY, BUILD).decks).toBe(3);
    expect(buildView(odd, null, NOBODY, BUILD).math).toEqual(tableMath(5, 3));
    // After the start nobody can join, but an offline seat can still be claimed.
    expect(v.canJoin).toBe(false);
    expect(buildView(s, null, new Set(['p1', 'p2', 'p3']), BUILD).claimable).toEqual(['p4', 'p5']);
    expect(buildView(s, 'p4', NOBODY, BUILD).claimable).toEqual([]);
  });

  it('keeps the result and the buried kitty through roundEnd and gameOver, and starts the next round clean', () => {
    const { state: s, conns } = failedThrowRound();
    const end = playRound(s, conns, seeded(21)).state;
    expect(end.phase).toBe('roundEnd');
    const r = end.round!;
    for (const { id } of viewers(end)) {
      const rv = buildView(end, id, NOBODY, BUILD).round!;
      expect(rv.phase).toBe('done');
      expect(rv.kittyTaken).toEqual([]);
      expect(rv.result).toEqual({ ...r.result, kitty: r.kitty });
      expect(rv.hand).toEqual([]);
      expect(rv.turn).toBeNull();
    }
    // The same round shown at gameOver, with the winners.
    const over: RoomState = { ...end, phase: 'gameOver', winners: [2] };
    const ov = buildView(over, 'p1', NOBODY, BUILD);
    expect(ov.phase).toBe('gameOver');
    expect(ov.winners).toEqual([2]);
    expect(ov.round!.result).toEqual({ ...r.result, kitty: r.kitty });
    // The next round starts with nothing from the last one.
    const next = must(applyIntent(end, conns[0], { t: 'nextRound' }, env(T0 + 1_000_000))).state;
    const nv = buildView(next, 'p1', NOBODY, BUILD);
    expect(nv.roundNumber).toBe(2);
    expect(nv.round).toMatchObject({ phase: 'dealing', dealt: 0, hand: [], lastTrick: null, trick: null, result: null, calls: [], declarations: [] });
  });

  it('src/room/index.ts re-exports the room modules', () => {
    expect(roomIndex.buildView).toBe(buildView);
    expect(roomIndex.viewCardIds).toBe(viewCardIds);
    expect(roomIndex.applyIntent).toBe(applyIntent);
    expect(roomIndex.tick).toBe(tick);
    expect(typeof roomIndex.createRoom).toBe('function');
    expect(typeof roomIndex.nextWake).toBe('function');
    expect(typeof roomIndex.seatOf).toBe('function');
    expect(typeof roomIndex.cleanName).toBe('function');
    expect(typeof roomIndex.makeCode).toBe('function');
    expect(typeof roomIndex.normalizeCode).toBe('function');
    expect(roomIndex.CODE_ALPHABET).toBe('ABCDEFGHJKLMNPQRSTUVWXYZ23456789');
    expect(roomIndex.SPEEDS).toBe(SPEEDS);
    expect(roomIndex.HEARTBEAT_MS).toBe(10_000);
    expect(roomIndex.DEAD_AFTER_MS).toBe(30_000);
    expect(roomIndex.ROOM_TTL_MS).toBe(30 * 24 * 60 * 60 * 1000);
    expect(roomIndex.NAME_MAX).toBe(16);
  });
});

describe('review probes', () => {
  it('no-trump: off-suit level cards share a position, so the earlier one keeps winning; the lead wraps from the last seat to seat 0', () => {
    // Four players, two decks, level 2. Seat 3 declares two small jokers
    // (no-trump, 6.1) and deals. In no-trump every suit's level card shares
    // one position (7.2): seat 3 leads 2♥; seat 0 follows with 2♠ (its only
    // trump) and does not take the lead, because ties go to the earlier play
    // (9.5); seat 1's big joker does; seat 2's 2♣ does not.
    const dealt = dealtWith(['Ann', 'Bo', 'Cy', 'Di'], ['2S', 'BJ', '2C', 'SJ SJ 2H']);
    let { state: s, now } = dealt;
    const { conns } = dealt;
    const step = (seatIndex: number, intent: Intent) => {
      now += 10;
      s = must(act(s, conns[seatIndex], intent, now)).state;
    };
    step(3, { t: 'declare', cards: cardsIn(s.round!.hands[3], 'SJ SJ') });
    for (let i = 0; i < 4; i++) step(i, { t: 'pass' });
    expect(s.round!.phase).toBe('burying');
    step(3, { t: 'bury', cards: s.round!.kittyTaken });
    step(3, { t: 'call', calls: [{ kind: k('AS'), together: 1, occurrence: 1 }] });
    const look = () => buildView(s, null, NOBODY, BUILD).round!;
    expect(look()).toMatchObject({ trump: 'NT', dealer: 3, turn: 3, declarations: [{ seat: 3, kind: k('SJ'), count: 2 }] });
    expect(look().calls).toEqual([{ kind: k('AS'), together: 1, occurrence: 1, dealerHolds: false, friend: null }]);

    step(3, { t: 'play', cards: cardsIn(s.round!.hands[3], '2H') });
    expect(look().trick).toMatchObject({ leadSeat: 3, winning: 3, points: 0 });
    expect(look().turn).toBe(0);
    step(0, { t: 'play', cards: cardsIn(s.round!.hands[0], '2S') });
    expect(look().trick).toMatchObject({ winning: 3, points: 0 });
    expect(look().turn).toBe(1);
    step(1, { t: 'play', cards: cardsIn(s.round!.hands[1], 'BJ') });
    expect(look().trick).toMatchObject({ winning: 1, points: 0 });
    step(2, { t: 'play', cards: cardsIn(s.round!.hands[2], '2C') });
    const rv = look();
    expect(rv.trick).toBeNull();
    expect(rv.lastTrick).toMatchObject({ leadSeat: 3, winning: 1, points: 0 });
    expect(rv.lastTrick!.plays.map((p) => [p.seat, formatCards(p.cards)])).toEqual([[3, '2H'], [0, '2S'], [1, 'BJ'], [2, '2C']]);
    expect(rv.turn).toBe(1);
  });

  it('three decks: the trick in progress names the rules winner for triples and tractors, trumping and over-trumping, around the table', () => {
    // Six players, three decks, level 2, ♠ trump. The trick is laid on the
    // table by hand; the view must name who is winning after every play (9.5)
    // and count the points among the cards played so far.
    const { state: base } = failedThrowRound();
    const r0 = base.round!;
    const ctx = ctxOf(r0);
    expect(ctx).toEqual({ level: 2, trump: 'S' });
    const run = (leadSeat: number, texts: string[], winners: number[], points: number[]) => {
      const counts = texts.map((t) => t.split(' ').length);
      const ids = c(texts.join(' '));
      let at = 0;
      const plays = texts.map((_, i) => {
        const cards = ids.slice(at, at + counts[i]);
        at += counts[i];
        return { seat: (leadSeat + i) % 6, cards };
      });
      const units = canonicalSplit(plays[0].cards, ctx);
      expect(units).toHaveLength(1);
      for (let i = 0; i < plays.length; i++) {
        const s: RoomState = {
          ...base,
          round: { ...r0, trick: { leadSeat, units, plays: plays.slice(0, i + 1), failedThrow: null }, turn: (leadSeat + i + 1) % 6 },
        };
        const trick = buildView(s, 'p1', NOBODY, BUILD).round!.trick!;
        expect({ play: i, winning: trick.winning, points: trick.points }).toEqual({ play: i, winning: winners[i], points: points[i] });
      }
    };
    // Seat 4 leads a triple of A♥. Seat 5's K♥K♥Q♥ is not a triple; seat 0
    // trumps with a triple; seat 1 over-trumps; seat 2's 2♥2♥2♦ is not a
    // triple (off-suit level cards of different suits are not identical, 8);
    // seat 3's three small jokers over-trump again.
    run(4, ['AH AH AH', 'KH KH QH', '3S 3S 3S', '4S 4S 4S', '2H 2H 2D', 'SJ SJ SJ'], [4, 4, 0, 1, 1, 3], [0, 20, 20, 20, 20, 20]);
    // Seat 5 leads the tractor A♥A♥K♥K♥. Seat 0 trumps with 5♠5♠6♠6♠; seat 1's
    // 9♠9♠9♠8♠ holds no pair tractor; seat 2's A♠A♠2♥2♥ is a tractor (A♠ and
    // the off-suit level cards are neighbours, 8) with a higher top; seat 3's
    // 2♣2♣2♦2♦ is not a tractor (one position); seat 4's 2♠2♠ + two small
    // jokers is a tractor with a higher top still.
    run(5, ['AH AH KH KH', '5S 5S 6S 6S', '9S 9S 9S 8S', 'AS AS 2H 2H', '2C 2C 2D 2D', '2S 2S SJ SJ'], [5, 0, 0, 2, 2, 4], [20, 30, 30, 30, 30, 30]);
  });

  it('a kitty turned up in full (6.4, no level card) is shown to everyone; cards the dealer buries from its own hand stay hidden until the end', () => {
    // Four players, two decks, level 2, nobody declares. The kitty is all
    // four jokers: every card is turned, and the round is no-trump. Seat 0
    // deals, keeps the jokers and buries four cards of its own.
    const dealt = dealtWith(['Ann', 'Bo', 'Cy', 'Di'], [], 'SJ SJ BJ BJ');
    let { state: s, now } = dealt;
    const { conns } = dealt;
    const kitty = s.round!.kitty.slice();
    expect(formatCards(kitty)).toBe('SJ SJ BJ BJ');
    for (let i = 0; i < 4; i++) {
      now += 10;
      s = must(act(s, conns[i], { t: 'pass' }, now)).state;
    }
    expect(s.round!).toMatchObject({ phase: 'burying', trump: 'NT', dealer: 0 });
    const jokers = [k('SJ'), k('SJ'), k('BJ'), k('BJ')];
    for (const { id, seat: p } of viewers(s)) {
      const rv = buildView(s, id, NOBODY, BUILD).round!;
      expect(rv.kittyRevealed).toEqual(jokers);
      expect(rv.trump).toBe('NT');
      expect(rv.kittyTaken).toEqual(p === 0 ? kitty : []);
      expect(rv.handSizes).toEqual([30, 26, 26, 26]);
    }
    const buried = cardsIn(s.round!.hands[0], '3S 4S 5S 6S');
    now += 10;
    s = must(act(s, conns[0], { t: 'bury', cards: buried }, now)).state;
    now += 10;
    s = must(act(s, conns[0], { t: 'call', calls: [{ kind: k('3C'), together: 1, occurrence: 'last' }] }, now)).state;
    expect(buildView(s, 'p2', NOBODY, BUILD).round!.calls).toEqual([{ kind: k('3C'), together: 1, occurrence: 'last', dealerHolds: false, friend: null }]);

    let steps = 0;
    const check = (state: RoomState) => {
      const r = state.round!;
      const played = new Set(shownInTricks(r));
      for (const { id, seat: p } of viewers(state)) {
        const v = buildView(state, id, NOBODY, BUILD);
        const shown = new Set(viewCardIds(v));
        expect(v.round!.kittyRevealed).toEqual(jokers);
        // The jokers stay in the dealer's hand until played: nobody else gets their ids before that.
        if (p !== 0 && kitty.some((card) => shown.has(card) && !played.has(card))) throw new Error(`seat ${p} is shown a turned-up joker it may not place, in phase ${r.phase}`);
        if (r.phase !== 'done' && p !== 0 && buried.some((card) => shown.has(card))) throw new Error(`seat ${p} is shown a buried card in phase ${r.phase}`);
        if (r.phase === 'done') expect(v.round!.result!.kitty).toEqual(buried);
      }
      steps++;
    };
    check(s);
    const end = playRound(s, conns, seeded(17), { now, after: check });
    expect(end.state.round!.phase).toBe('done');
    // At least one play per trick: 26 tricks of a 26-card hand, four seats (throws make fewer).
    expect(steps).toBeGreaterThan(26);
  });

  it('the lobby numbers follow the table in rules section 2 as players join', () => {
    // N, D (the default floor(N/2)), K, H, F, T, S from rules section 2.
    const table: Record<number, [number, number, number, number, number, number]> = {
      4: [2, 4, 26, 1, 80, 40],
      5: [2, 8, 20, 1, 80, 40],
      6: [3, 6, 26, 2, 120, 60],
      7: [3, 8, 22, 2, 120, 60],
      8: [4, 8, 26, 3, 160, 80],
      15: [7, 18, 24, 6, 280, 140],
    };
    let s = newRoom();
    for (let n = 1; n <= 16; n++) {
      s = seat(s, `P${n}`, `tok-${n}`).state;
      const v = buildView(s, null, NOBODY, BUILD);
      if (n < 4) {
        expect(v.math).toBeNull();
        expect(v.decks).toBe(2);
        expect(v.allowedDecks).toEqual([1, 2]);
      }
      // "a 4-player table may use 1 or 2 decks, and a 5-player table 1, 2 or 3"
      if (n === 4) expect(v.allowedDecks).toEqual([1, 2]);
      if (n === 5) expect(v.allowedDecks).toEqual([1, 2, 3]);
      if (n >= 4) {
        expect(v.allowedDecks).toContain(Math.floor(n / 2));
        expect(v.math!.hand).toBeLessThanOrEqual(26);
      }
      const row = table[n];
      if (row !== undefined) {
        const [decks, kitty, hand, friends, threshold, stepSize] = row;
        expect(v.decks).toBe(decks);
        expect(v.math).toMatchObject({ players: n, decks, kitty, hand, friends, threshold, step: stepSize, totalPoints: 100 * decks });
      }
      expect(v.canJoin).toBe(n < 16);
    }
  });

  it('after newGame the lobby view has no round, no cards, no winners and levels back at 2', () => {
    const { state: s, conns } = failedThrowRound();
    const end = playRound(s, conns, seeded(21)).state;
    expect(end.phase).toBe('roundEnd');
    const over: RoomState = { ...end, phase: 'gameOver', winners: [2] };
    const lobby = must(applyIntent(over, conns[0], { t: 'newGame' }, env(T0 + 2_000_000))).state;
    for (const { id } of viewers(lobby)) {
      const v = buildView(lobby, id, NOBODY, BUILD);
      expect(v).toMatchObject({ phase: 'lobby', round: null, roundNumber: 0, winners: null, decks: 3, allowedDecks: allowedDecks(6), canJoin: id === null || id === 'stranger' });
      expect(v.math).toEqual(tableMath(6, 3));
      expect(viewCardIds(v)).toEqual([]);
      expect(v.players.every((p) => p.level === 2)).toBe(true);
    }
  });

  it('level A rounds: no view ever shows a card its player may not know', () => {
    // Every player at A (level 14), so the level cards are the aces; the round
    // is driven by the bot to its end (game over unless the attackers took
    // between T and T + S, which moves nobody: 11.3).
    let checked = 0;
    for (const seed of [3, 4, 5]) {
      const { state: s0, conns } = failedThrowRound();
      const end = playRound(s0, conns, seeded(seed)).state;
      expect(end.phase).toBe('roundEnd');
      const atA: RoomState = { ...end, players: end.players.map((p) => ({ ...p, level: 14 })) };
      const next = must(applyIntent(atA, conns[0], { t: 'nextRound' }, env(T0 + 3_000_000, [], seed))).state;
      expect(buildView(next, null, NOBODY, BUILD).round!.level).toBe(14);
      const check = (state: RoomState) => {
        const r = state.round!;
        for (const { id, seat: p } of viewers(state)) {
          const v = buildView(state, id, NOBODY, BUILD);
          const allowed = knowable(r, p);
          const leaked = viewCardIds(v).filter((card) => !allowed.has(card));
          if (leaked.length > 0) throw new Error(`seat ${p} is shown ${formatCards(leaked)} in phase ${r.phase}`);
          checked++;
        }
      };
      const done = playRound(next, conns, seeded(seed * 13), { now: T0 + 3_000_000, after: check });
      const result = done.state.round!.result!;
      expect(done.state.phase).toBe(result.passedA.length > 0 ? 'gameOver' : 'roundEnd');
      expect(buildView(done.state, null, NOBODY, BUILD).winners).toEqual(result.passedA.length > 0 ? result.passedA : null);
    }
    expect(checked).toBeGreaterThan(1000);
  });
});

// ---------------------------------------------------------------------------
// Plan Task 20b.

// One game of a few rounds per table and seed, every move through applyIntent
// and tick. Odd seeds start with a round in which nobody declares (the kitty
// is turned up, rules 6.4); the next round is played the other way.
function simulateEach(
  tables: { players: number; decks: 'auto' | number }[],
  seeds: readonly number[],
  roundsEach: number,
  check: (s: RoomState) => void,
): number {
  let played = 0;
  for (const [g, table] of tables.entries()) {
    for (const seed of seeds) {
      const names = Array.from({ length: table.players }, (_, i) => `P${i}`);
      let { state: s, conns } = lobbyOf(names);
      s = must(act(s, conns[0], { t: 'settings', speed: 'fast', decks: table.decks })).state;
      s = must(applyIntent(s, conns[0], { t: 'start' }, env(T0, [], seed * 101 + g))).state;
      let now = T0;
      for (let r = 0; r < roundsEach; r++) {
        check(s);
        const quiet = (seed + r) % 2 === 1;
        const driven = playRound(s, conns, seeded(seed * 7919 + g * 31 + r), { now, after: check, declare: !quiet });
        s = driven.state;
        now = driven.now + 10;
        played++;
        if (s.phase !== 'roundEnd') break;
        s = must(applyIntent(s, conns[0], { t: 'nextRound' }, env(now, [], seed * 13 + r))).state;
      }
    }
  }
  return played;
}

describe('identical copies cannot be told apart (rules 3 and 13; plan Task 20b part A)', () => {
  it('every card id in every view is the viewer\'s own, the dealer\'s own kitty or buried cards, a card played to the current or the previous trick, or the buried kitty at the end', () => {
    let checked = 0;
    let failedThrows = 0;
    let turnedUp = 0;
    let declared = 0;
    const tables = [
      { players: 4, decks: 2 },
      { players: 4, decks: 1 },
      { players: 5, decks: 2 },
      { players: 6, decks: 3 },
      { players: 8, decks: 4 },
    ];
    const check = (s: RoomState) => {
      const r = s.round;
      if (r === null) return;
      const x = ctxOf(r);
      for (const { id, seat: p } of viewers(s)) {
        const v = buildView(s, id, someOnline(s), BUILD);
        const rv = v.round!;
        const allowed = knowable(r, p);
        const leaked = viewCardIds(v).filter((card) => !allowed.has(card));
        if (leaked.length > 0) throw new Error(`seat ${p} is sent ${formatCards(leaked)} in phase ${r.phase}`);
        // Turned-up kitty cards: kinds, in the order turned.
        if (JSON.stringify(rv.kittyRevealed) !== JSON.stringify(r.kittyRevealed.map(kindOf))) throw new Error(`seat ${p}: kittyRevealed is not the kinds turned up`);
        // A failed throw: the kinds attempted in hand order, and the ids of the cards actually played.
        for (const [shown, real] of [[rv.trick, r.trick], [rv.lastTrick, r.lastTrick]] as const) {
          const f = real?.failedThrow ?? null;
          const fv = shown?.failedThrow ?? null;
          if (f === null || fv === null) {
            if (f !== fv) throw new Error(`seat ${p}: a failed throw is missing or invented`);
            continue;
          }
          if (JSON.stringify(fv.attempted) !== JSON.stringify(attemptedKinds(f.attempted, x))) throw new Error(`seat ${p}: attempted is not the kinds in hand order`);
          if (!sameIds(fv.forced, shown!.plays[0].cards)) throw new Error(`seat ${p}: forced is not the lead as played`);
        }
        for (const kind of [...rv.kittyRevealed, ...(rv.trick?.failedThrow?.attempted ?? []), ...(rv.lastTrick?.failedThrow?.attempted ?? [])]) {
          if (!Number.isInteger(kind) || kind < 0 || kind >= KINDS_PER_DECK) throw new Error(`seat ${p} is sent ${kind} where a kind belongs`);
        }
        checked++;
      }
      if (r.trick !== null && r.trick.failedThrow !== null && r.trick.plays.length === 1) failedThrows++;
      if (r.phase === 'burying') {
        if (r.kittyRevealed.length > 0) turnedUp++;
        else declared++;
      }
    };
    expect(simulateEach(tables, [1, 2, 3], 2, check)).toBe(30);
    expect(checked).toBeGreaterThan(10_000);
    expect(failedThrows).toBeGreaterThan(0);
    expect(turnedUp).toBeGreaterThan(0);
    expect(declared).toBeGreaterThan(0);
  }, 120_000);

  // Four players, two decks, level 2. Seat 0 declares 2♠ and deals. Every
  // heart is placed: seat 0 A♥A♥ Q♥Q♥, seat 2 K♥K♥ 3♥3♥, seats 1 and 3 one
  // each of 4♥–J♥ and a 2♥. In history B seat 0's second A♥ is exchanged for
  // seat 3's 3♣. Trick 1: seat 0 throws A♥ Q♥Q♥; seat 2's K♥K♥ beats the
  // pair, so the throw fails, Q♥Q♥ is led and seat 2 is named; seat 2 wins.
  // Trick 2: seat 2 leads 3♥, seat 3 plays 7♥, and seat 0 plays an A♥: in A
  // the copy it never showed, in B the very one it showed and took back.
  const THROW_NAMED = ['2S AH AH QH QH', '4H 5H 6H 7H 8H 9H 10H JH 2H', 'KH KH 3H 3H', '4H 5H 6H 7H 8H 9H 10H JH 2H 3C'];
  const THROW_KITTY = '6C 7C 8C 9C';
  const throwIds = c([...THROW_NAMED, THROW_KITTY].join(' '));
  const [AH0, AH1, QH0, QH1] = throwIds.slice(1, 5);
  const C3 = throwIds[5 + 9 + 4 + 9];

  interface Game {
    state: RoomState;
    conns: Conn[];
    now: number;
  }
  const stepIn = (g: Game, seatIndex: number, intent: Intent): void => {
    g.now += 10;
    g.state = must(act(g.state, g.conns[seatIndex], intent, g.now)).state;
  };
  const playText = (g: Game, seatIndex: number, text: string): void => stepIn(g, seatIndex, { t: 'play', cards: cardsIn(g.state.round!.hands[seatIndex], text) });
  const passAll = (g: Game): void => g.state.players.forEach((_, i) => stepIn(g, i, { t: 'pass' }));
  const seen = (g: Game, seatIndex: number | null): View => buildView(g.state, seatIndex === null ? null : g.state.players[seatIndex].id, NOBODY, BUILD);
  const FOUR = ['Ann', 'Bo', 'Cy', 'Di'];

  function failedThrowGame(history: 'A' | 'B'): Game {
    expect(formatCards([AH0, AH1, QH0, QH1, C3])).toBe('AH AH QH QH 3C');
    const g: Game = dealtWith(FOUR, THROW_NAMED, THROW_KITTY, history === 'A' ? undefined : (deck) => swapped(deck, AH1, C3));
    stepIn(g, 0, { t: 'declare', cards: cardsIn(g.state.round!.hands[0], '2S') });
    passAll(g);
    stepIn(g, 0, { t: 'bury', cards: g.state.round!.kittyTaken });
    stepIn(g, 0, { t: 'call', calls: [{ kind: k('BJ'), together: 1, occurrence: 1 }] });
    stepIn(g, 0, { t: 'play', cards: [AH0, QH0, QH1] });
    expect(g.state.round!.trick!.failedThrow).toEqual({ seat: 0, attempted: [AH0, QH0, QH1], forced: sorted([QH0, QH1]), beatenBy: 2 });
    return g;
  }

  it('the copy-renaming comparison tells two copies from one copy shown twice', () => {
    const [a1, a2] = c('AH AH');
    expect(sameUpToCopies({ cards: [a1], kitty: [a2] }, { cards: [a2], kitty: [a1] })).toBe(true);
    expect(sameUpToCopies({ cards: [a1], kitty: [a2] }, { cards: [a2], kitty: [a2] })).toBe(false);
    expect(sameUpToCopies({ cards: [a1] }, { cards: c('KH') })).toBe(false);
    expect(sameUpToCopies({ cards: [a1], seat: 1 }, { cards: [a2], seat: 2 })).toBe(false);
  });

  it('a failed throw: the A♥ taken back cannot be told from another A♥ played later from the same hand', () => {
    const a = failedThrowGame('A');
    const b = failedThrowGame('B');
    // Every seat, the thrower and the named player included, is sent the attempt by kind.
    for (const seat of [0, 1, 2, 3, null]) {
      expect(seen(a, seat).round!.trick!.failedThrow).toEqual({ seat: 0, attempted: [k('AH'), k('QH'), k('QH')], forced: sorted([QH0, QH1]), beatenBy: 2 });
    }
    for (const g of [a, b]) {
      playText(g, 1, '4H 6H');
      playText(g, 2, 'KH KH');
      playText(g, 3, '4H 6H');
      expect(g.state.round!.lastTrick!.winner).toBe(2);
      playText(g, 2, '3H');
      playText(g, 3, '7H');
    }
    stepIn(a, 0, { t: 'play', cards: [AH1] });
    stepIn(b, 0, { t: 'play', cards: [AH0] });
    expect(formatCards(a.state.round!.hands[3])).not.toContain('AH');
    expect(formatCards(b.state.round!.hands[3])).toContain('AH');
    expect(a.state.round!.hands[0]).toContain(AH0);

    for (const seat of [1, 2, null]) {
      const va = seen(a, seat);
      const vb = seen(b, seat);
      // The histories differ only in hidden hands and in which copy was played ...
      expect(asKinds(va)).toEqual(asKinds(vb));
      expect(sameUpToCopies(va, vb)).toBe(true);
      // ... and the attempt is sent exactly alike.
      expect(va.round!.lastTrick!.failedThrow!.attempted).toEqual([k('AH'), k('QH'), k('QH')]);
      expect(va.round!.lastTrick!.failedThrow!.attempted).toEqual(vb.round!.lastTrick!.failedThrow!.attempted);
      // Nothing in A's view names the A♥ still in seat 0's hand.
      expect(viewCardIds(va)).not.toContain(AH0);
      expect(viewCardIds(va).filter((id) => a.state.round!.hands[0].includes(id))).toEqual([]);
    }
  });

  it('a failed throw is shown with its trick and the next, then goes (rules 9.2, 13)', () => {
    const g = failedThrowGame('A');
    playText(g, 1, '4H 6H');
    playText(g, 2, 'KH KH');
    playText(g, 3, '4H 6H');
    for (const seat of [0, 1, 2, 3, null]) expect(seen(g, seat).round!.lastTrick!.failedThrow).not.toBeNull();
    playText(g, 2, '3H');
    playText(g, 3, '7H');
    stepIn(g, 0, { t: 'play', cards: [AH1] });
    for (const seat of [0, 1, 2, 3, null]) expect(seen(g, seat).round!.lastTrick!.failedThrow).not.toBeNull();
    playText(g, 1, '8H');
    expect(g.state.round!.tricksPlayed).toBe(2);
    for (const seat of [0, 1, 2, 3, null]) {
      const rv = seen(g, seat).round!;
      expect(rv.trick).toBeNull();
      expect(rv.lastTrick!.failedThrow).toBeNull();
    }
  });

  // Four players, two decks, level 2, nobody declares. The kitty turns up 3♠
  // then 2♦ (a level card): diamonds are trump and seat 0 deals. History A:
  // seat 0 was dealt the other 3♠. History B: seat 1 was (it exchanged its 4♠
  // for seat 0's 3♠). Seat 0 buries 2♦ 4♣ 5♥ 9♣, keeps the turned-up 3♠, calls
  // the 1st big joker and leads a 3♠: in A the copy it was dealt, in B the one
  // turned up.
  const KITTY_NAMED = ['3S 9C', '4S'];
  const KITTY_TEXT = '3S 2D 4C 5H';
  const kittyIds = c([...KITTY_NAMED, KITTY_TEXT].join(' '));
  const S3_DEALT = kittyIds[0];
  const S4 = kittyIds[2];
  const S3_KITTY = kittyIds[3];

  function kittyGame(history: 'A' | 'B', lead: CardId): Game {
    expect(formatCards([S3_DEALT, S4, S3_KITTY])).toBe('3S 4S 3S');
    const g: Game = dealtWith(FOUR, KITTY_NAMED, KITTY_TEXT, history === 'A' ? undefined : (deck) => swapped(deck, S3_DEALT, S4));
    passAll(g);
    expect(g.state.round!).toMatchObject({ phase: 'burying', trump: 'D', dealer: 0 });
    expect(g.state.round!.kittyRevealed).toEqual([S3_KITTY, kittyIds[4]]);
    stepIn(g, 0, { t: 'bury', cards: cardsIn(g.state.round!.hands[0], '2D 4C 5H 9C') });
    stepIn(g, 0, { t: 'call', calls: [{ kind: k('BJ'), together: 1, occurrence: 1 }] });
    stepIn(g, 0, { t: 'play', cards: [lead] });
    return g;
  }

  it('a kitty card turned up: the dealer\'s later lead of that card cannot be told from another copy', () => {
    const a = kittyGame('A', S3_DEALT);
    const b = kittyGame('B', S3_KITTY);
    expect(formatCards(b.state.round!.hands[1])).toContain('3S');
    expect(formatCards(a.state.round!.hands[1])).not.toContain('3S');
    expect(a.state.round!.hands[0]).toContain(S3_KITTY);
    for (const seat of [2, 3, null]) {
      const va = seen(a, seat);
      const vb = seen(b, seat);
      expect(asKinds(va)).toEqual(asKinds(vb));
      expect(sameUpToCopies(va, vb)).toBe(true);
      expect(va.round!.kittyRevealed).toEqual([k('3S'), k('2D')]);
      expect(va.round!.kittyRevealed).toEqual(vb.round!.kittyRevealed);
      // A's view holds nothing that names the turned-up 3♠ still in the dealer's hand.
      expect(viewCardIds(va)).not.toContain(S3_KITTY);
      expect(viewCardIds(va).filter((id) => a.state.round!.hands[0].includes(id))).toEqual([]);
    }
    // The dealer, too, is sent the turned-up cards as kinds (it knows its own ids from its hand).
    expect(seen(a, 0).round!.kittyRevealed).toEqual([k('3S'), k('2D')]);
  });
});

describe('the dealer can look at what it buried (rules 5.3 and 13; plan Task 20b part B)', () => {
  it('the dealer\'s fresh view during calling and play holds exactly what it buried, also from a restored room; nobody else\'s does; at the end everyone has result.kitty instead', () => {
    const dealt = dealtWith(['Ann', 'Bo', 'Cy', 'Di'], ['2S'], 'AH KH 10H 5H');
    let { state: s, now } = dealt;
    const { conns } = dealt;
    const step = (seatIndex: number, intent: Intent) => {
      now += 10;
      s = must(act(s, conns[seatIndex], intent, now)).state;
    };
    step(0, { t: 'declare', cards: cardsIn(s.round!.hands[0], '2S') });
    for (let i = 0; i < 4; i++) step(i, { t: 'pass' });
    expect(buildView(s, 'p1', NOBODY, BUILD).round!.buried).toEqual([]); // not yet buried
    // The dealer buries the kitty it took, in its own order.
    const buried = s.round!.kittyTaken.slice().reverse();
    expect(formatCards(sortHand(buried, { level: 2, trump: 'S' }))).toBe('AH KH 10H 5H');
    step(0, { t: 'bury', cards: buried });
    const look = (state: RoomState, id: string | null) => buildView(state, id, NOBODY, BUILD);
    const others = ['p2', 'p3', 'p4', null, 'stranger'];
    const checkMidRound = (state: RoomState) => {
      for (const room of [state, JSON.parse(JSON.stringify(state)) as RoomState]) {
        const mine = look(room, 'p1');
        expect(mine.round!.buried).toEqual(buried);
        for (const id of buried) expect(viewCardIds(mine)).toContain(id);
        for (const id of others) {
          const v = look(room, id);
          expect(v.round!.buried).toEqual([]);
          expect(viewCardIds(v).filter((card) => buried.includes(card))).toEqual([]);
        }
      }
    };
    expect(s.round!.phase).toBe('calling');
    checkMidRound(s);
    step(0, { t: 'call', calls: [{ kind: k('BJ'), together: 1, occurrence: 1 }] });
    expect(s.round!.phase).toBe('playing');
    checkMidRound(s);
    let steps = 0;
    const end = playRound(s, conns, seeded(5), {
      now,
      after: (state) => {
        if (state.round!.phase === 'playing') checkMidRound(state);
        steps++;
      },
    });
    expect(steps).toBeGreaterThan(50);
    expect(end.state.round!.phase).toBe('done');
    for (const id of ['p1', ...others]) {
      const rv = look(end.state, id).round!;
      expect(rv.buried).toEqual([]);
      expect(rv.result!.kitty).toEqual(buried);
    }
  });
});

describe('every player\'s level when the round began (plan Task 20b part C)', () => {
  it('is in every view at every step, the same for everyone, and stays the levels before the round once the result has moved them on', () => {
    let { state: s, conns } = lobbyOf(['Ann', 'Bo', 'Cy', 'Di', 'Ed']);
    s = must(act(s, conns[0], { t: 'settings', speed: 'fast' })).state;
    s = must(act(s, conns[0], { t: 'start' })).state;
    let checked = 0;
    const check = (state: RoomState) => {
      const r = state.round!;
      for (const { id } of viewers(state)) {
        expect(buildView(state, id, NOBODY, BUILD).round!.levels).toEqual(r.levels);
        checked++;
      }
    };
    let driven = playRound(s, conns, seeded(8), { after: check });
    expect(driven.state.phase).toBe('roundEnd');
    expect(buildView(driven.state, 'p1', NOBODY, BUILD).round!.levels).toEqual([2, 2, 2, 2, 2]);
    // A later round from mixed levels, one player at K and one at A.
    const mixed = [13, 3, 14, 2, 7];
    s = { ...driven.state, players: driven.state.players.map((p, i) => ({ ...p, level: mixed[i] })) };
    s = must(applyIntent(s, conns[0], { t: 'nextRound' }, env(driven.now + 1000, [], 3))).state;
    check(s);
    expect(buildView(s, null, NOBODY, BUILD).round!.levels).toEqual(mixed);
    driven = playRound(s, conns, seeded(9), { now: driven.now + 1000, after: check });
    const done = driven.state;
    const result = done.round!.result!;
    for (const { id } of viewers(done)) {
      const v = buildView(done, id, NOBODY, BUILD);
      expect(v.round!.levels).toEqual(mixed);
      expect(v.players.map((p) => p.level)).toEqual(result.levelsAfter);
    }
    expect(checked).toBeGreaterThan(200);
  });
});

// ---------------------------------------------------------------------------
// Review probes for plan Task 20b (review round 1).

describe('review probes', () => {
  // Rules 3 and 13 on the wide tables the main invariant run does not reach:
  // three to eight decks, so triples, quads and wide tractors, the kitty turned
  // up when nobody declares, and a round at level A (the level card is an ace,
  // so the plain suits run 2 … K).
  it('rules 3 and 13 with three to eight decks: no view, at any step, holds the id of a card in another hand or in the hidden kitty; turned-up cards and failed throws are kinds', () => {
    const tables = [
      { players: 5, decks: 3 },
      { players: 7, decks: 3 },
      { players: 10, decks: 5 },
      { players: 13, decks: 6 },
      { players: 16, decks: 8 },
    ];
    let checked = 0;
    let turned = 0;
    let atA = 0;
    const check = (s: RoomState) => {
      const r = s.round;
      if (r === null) return;
      const x = ctxOf(r);
      for (const { id, seat: p } of viewers(s)) {
        const v = buildView(s, id, NOBODY, BUILD);
        const rv = v.round!;
        const ids = new Set(viewCardIds(v));
        const allowed = knowable(r, p);
        const leaked = [...ids].filter((card) => !allowed.has(card));
        if (leaked.length > 0) throw new Error(`seat ${p} is sent ${formatCards(leaked)} in phase ${r.phase}`);
        // The direct form of the rule: nothing from a hand that is not the viewer's.
        r.hands.forEach((hand, q) => {
          if (q === p) return;
          const theirs = hand.filter((card) => ids.has(card));
          if (theirs.length > 0) throw new Error(`seat ${p} is sent ${formatCards(theirs)} from seat ${q}'s hand in phase ${r.phase}`);
        });
        if (r.phase !== 'done' && !(p >= 0 && p === r.dealer)) {
          const hidden = [...r.kitty, ...r.kittyTaken].filter((card) => ids.has(card) && !shownInTricks(r).includes(card));
          if (hidden.length > 0) throw new Error(`seat ${p} is sent kitty cards ${formatCards(hidden)} in phase ${r.phase}`);
        }
        expect(rv.kittyRevealed).toEqual(r.kittyRevealed.map(kindOf));
        for (const [shown, real] of [[rv.trick, r.trick], [rv.lastTrick, r.lastTrick]] as const) {
          const f = real?.failedThrow ?? null;
          if (f === null) continue;
          expect(shown!.failedThrow!.attempted).toEqual(attemptedKinds(f.attempted, x));
          expect(shown!.failedThrow!.forced).toEqual(f.forced);
        }
        checked++;
      }
      if (r.phase === 'burying' && r.kittyRevealed.length > 0) turned++;
      if (r.phase === 'playing' && r.level === 14) atA++;
    };
    for (const [g, table] of tables.entries()) {
      const names = Array.from({ length: table.players }, (_, i) => `P${i}`);
      let { state: s, conns } = lobbyOf(names);
      s = must(act(s, conns[0], { t: 'settings', speed: 'fast', decks: table.decks })).state;
      s = must(applyIntent(s, conns[0], { t: 'start' }, env(T0, [], 500 + g))).state;
      expect(s.decks).toBe(table.decks);
      // Nobody declares: the kitty is turned up (6.4).
      let driven = playRound(s, conns, seeded(900 + g), { now: T0, after: check, declare: false });
      expect(driven.state.phase).toBe('roundEnd');
      // Everyone at A for the next round.
      s = { ...driven.state, players: driven.state.players.map((p) => ({ ...p, level: 14 })) };
      s = must(applyIntent(s, conns[0], { t: 'nextRound' }, env(driven.now + 10, [], 700 + g))).state;
      expect(s.round!.level).toBe(14);
      driven = playRound(s, conns, seeded(1100 + g), { now: driven.now + 10, after: check });
      expect(driven.state.round!.phase).toBe('done');
    }
    // Every quiet round turns the kitty up; a level-A round may too, when the bots do not declare.
    expect(turned).toBeGreaterThanOrEqual(tables.length);
    expect(atA).toBeGreaterThan(0);
    expect(checked).toBeGreaterThan(20_000);
  }, 120_000);
});
