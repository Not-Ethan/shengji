// Rules audit probes: docs/rules.md section 10 (10.1 calling, 10.2 answering a
// call, 10.3 points and friends). Every test goes through the functions the app
// really uses: the round state machine (call / play through src/engine/index.ts)
// and, for what players see, the room (applyIntent / buildView).

import { describe, expect, it } from 'vitest';
import {
  allowedDecks, buildDeck, bury, call, candidateUnits, caught, checkFollow, closeDeclarations, ctxOf, declare, defaultDecks,
  isDealerSide, kindOf, play, someLegalFollow, startRound, tableMath,
} from '../../src/engine/index';

const candidateUnitsOf = candidateUnits;
import type { Call, CardId, RoundEvent, RoundState, Step, TableMath } from '../../src/engine/index';
import { formatCards } from '../../src/engine/notation';
import { applyIntent } from '../../src/room/room';
import type { RoomState } from '../../src/room/types';
import { buildView } from '../../src/room/view';
import { c, dealAll, k, stackedDeck } from '../helpers';
import { T0, act, connAt, env, lobbyOf, must as mustRoom } from '../room/helpers';

// ---------------------------------------------------------------------------
// Helpers

const must = (s: Step): RoundState => {
  if (!s.ok) throw new Error(s.error);
  return s.state;
};
const tokens = (text: string): string[] => text.trim().split(/\s+/).filter((t) => t !== '');
const cl = (card: string, together = 1, occurrence: number | 'last' = 1): Call => ({ kind: k(card), together, occurrence });

// For each token, an id of that kind still in the hand (whatever deck it came from).
function pick(hand: readonly CardId[], text: string): CardId[] {
  const left = [...hand];
  const out: CardId[] = [];
  for (const token of tokens(text)) {
    const kind = k(token);
    const i = left.findIndex((id) => kindOf(id) === kind);
    if (i < 0) throw new Error(`pick: ${token} is not in the hand ${formatCards(hand)}`);
    out.push(left[i]!);
    left.splice(i, 1);
  }
  return out;
}

interface DeckOpts {
  hands?: Record<number, string>; // cards dealt first to these seats (up to H each)
  kitty?: string; // the first cards of the kitty (turned up first under 6.4)
  keepOut?: string[]; // kinds never filled into a hand: their unnamed copies go to the kitty
}

// A deck that deals the named cards to the named seats and starts the kitty with
// the named kitty cards. All named text is parsed together, so repeats of a kind
// get different decks. Every other card fills in, in id order, except copies of
// the keepOut kinds, which go into the kitty.
function deckFor(math: TableMath, o: DeckOpts): CardId[] {
  const hands = o.hands ?? {};
  const seats = Object.keys(hands).map(Number);
  const texts = seats.map((s) => hands[s]!);
  const all = c([...texts, o.kitty ?? ''].join(' '));
  for (const id of all) if (id >= math.totalCards) throw new Error('deckFor: more copies named than there are decks');
  const per: CardId[][] = Array.from({ length: math.players }, () => []);
  let at = 0;
  seats.forEach((seat, i) => {
    const len = tokens(texts[i]!).length;
    if (len > math.hand) throw new Error(`deckFor: seat ${seat} named ${len} cards, the hand is ${math.hand}`);
    per[seat] = all.slice(at, at + len);
    at += len;
  });
  const kittyIds = all.slice(at);
  const used = new Set(all);
  const keep = new Set((o.keepOut ?? []).map(k));
  const rest = buildDeck(math.decks).filter((id) => !used.has(id));
  const kept = rest.filter((id) => keep.has(kindOf(id)));
  const pool = rest.filter((id) => !keep.has(kindOf(id)));
  const stock: CardId[] = [];
  for (let t = 0; t < math.hand; t++) {
    for (let seat = 0; seat < math.players; seat++) {
      const id = per[seat]![t] ?? pool.shift();
      if (id === undefined) throw new Error('deckFor: ran out of cards');
      stock.push(id);
    }
  }
  const kitty = [...kittyIds, ...kept, ...pool];
  if (kitty.length !== math.kitty) throw new Error(`deckFor: the kitty would hold ${kitty.length}, K is ${math.kitty}`);
  return [...stock, ...kitty];
}

interface RoundOpts extends DeckOpts {
  n: number;
  d: number;
  levels?: number | number[];
  dealer: number | null; // null: the first round of a game
  declare?: [number, string][];
  // exact cards to bury, or cards that must be buried plus kinds the dealer keeps;
  // default: exactly the K cards the dealer took from the kitty
  bury?: string | { include?: string; keep?: string };
}

// Dealt, declared (if asked), window closed, buried: the dealer is about to call.
function calling(o: RoundOpts): RoundState {
  const math = tableMath(o.n, o.d);
  const levels = Array.isArray(o.levels) ? o.levels : new Array<number>(o.n).fill(o.levels ?? 2);
  let s = dealAll(startRound({ math, levels, dealer: o.dealer, deck: deckFor(math, o) }));
  for (const [seat, text] of o.declare ?? []) s = must(declare(s, seat, pick(s.hands[seat]!, text)));
  s = must(closeDeclarations(s));
  const dealer = s.dealer!;
  const hand = s.hands[dealer]!;
  let buried: CardId[];
  if (o.bury === undefined) buried = s.kittyTaken.slice();
  else if (typeof o.bury === 'string') buried = pick(hand, o.bury);
  else {
    buried = pick(hand, o.bury.include ?? '');
    const keepKinds = new Set(tokens(o.bury.keep ?? '').map(k));
    for (const id of hand) {
      if (buried.length >= math.kitty) break;
      if (!buried.includes(id) && !keepKinds.has(kindOf(id))) buried.push(id);
    }
  }
  return must(bury(s, dealer, buried));
}

function ready(o: RoundOpts & { calls: Call[] }): RoundState {
  const s = calling(o);
  return must(call(s, s.dealer!, o.calls));
}

// Calls nobody can answer, on kinds kept out of every hand (they go to the kitty
// and are buried with it): pad a table's F calls.
const FILLER_KINDS = ['QC', 'JC', '9C', '8C', '7C', '6C'];
function fillers(count: number, d: number): { calls: Call[]; kinds: string[] } {
  const calls: Call[] = [];
  const kinds: string[] = [];
  for (const card of FILLER_KINDS) {
    if (calls.length >= count) break;
    kinds.push(card);
    const options: Call[] = [];
    for (let m = 1; m <= d; m++) for (let o = 1; o <= Math.floor(d / m); o++) options.push(cl(card, m, o));
    options.push(cl(card, 1, 'last'));
    for (const x of options) if (calls.length < count) calls.push(x);
  }
  return { calls, kinds };
}

// A legal follow for whoever's turn it is that holds no called card when one exists.
function autoFollow(s: RoundState): CardId[] {
  const seat = s.turn!;
  const hand = s.hands[seat]!;
  const x = ctxOf(s);
  const units = s.trick!.units;
  const avoid = new Set(s.calls.map((q) => q.kind));
  const safe = hand.filter((id) => !avoid.has(kindOf(id)));
  const need = units.reduce((a, u) => a + u.cards.length, 0);
  if (safe.length >= need) {
    const cand = someLegalFollow(units, safe, x);
    if (checkFollow(units, hand, cand, x).ok) return cand;
  }
  const any = someLegalFollow(units, hand, x);
  if (any.some((id) => avoid.has(kindOf(id)))) {
    throw new Error(`autoFollow: seat ${seat} can only follow with a called card: ${formatCards(any)}`);
  }
  return any;
}

// One whole trick: the seats in `plays` play those cards, everyone else a legal
// follow without called cards. The leader must be in `plays`.
function trick(state: RoundState, plays: Record<number, string>): { s: RoundState; events: RoundEvent[] } {
  let s = state;
  const events: RoundEvent[] = [];
  if (s.trick !== null) throw new Error('trick: a trick is already in progress');
  for (let i = 0; i < s.math.players; i++) {
    const seat = s.turn!;
    let cards: CardId[];
    if (plays[seat] !== undefined) cards = pick(s.hands[seat]!, plays[seat]!);
    else if (s.trick === null) throw new Error(`trick: seat ${seat} leads but no play was given`);
    else cards = autoFollow(s);
    const step = play(s, seat, cards);
    if (!step.ok) throw new Error(`trick: seat ${seat} playing ${formatCards(cards)} was refused: ${step.error}`);
    events.push(...step.events);
    s = step.state;
  }
  return { s, events };
}

const friendEvents = (events: RoundEvent[]) => events.filter((e) => e.type === 'friend');

// The rest of the round with simple legal plays.
function finish(state: RoundState): { s: RoundState; events: RoundEvent[] } {
  let s = state;
  const events: RoundEvent[] = [];
  for (let guard = 0; s.phase === 'playing'; guard++) {
    if (guard > 20000) throw new Error('finish: the round never ended');
    const seat = s.turn!;
    const hand = s.hands[seat]!;
    const cards = s.trick === null ? [hand[0]!] : someLegalFollow(s.trick.units, hand, ctxOf(s));
    const step = play(s, seat, cards);
    if (!step.ok) throw new Error(`finish: seat ${seat}: ${step.error}`);
    events.push(...step.events);
    s = step.state;
  }
  return { s, events };
}

// 11.3 as written, with T = 40D and S = 20D.
function byRule(p: number, d: number): { dealerSideWins: boolean; gain: number } {
  const t = 40 * d;
  const st = 20 * d;
  if (p < t) return { dealerSideWins: true, gain: p === 0 ? 3 : p < st ? 2 : 1 };
  return { dealerSideWins: false, gain: Math.floor((p - t) / st) };
}

// A room whose round is this engine round (the room's own shuffled round replaced).
function roomWith(round: RoundState) {
  const n = round.math.players;
  const lobby = lobbyOf(Array.from({ length: n }, (_, i) => `P${i + 1}`));
  const started = mustRoom(act(lobby.state, lobby.conns[0]!, { t: 'start' }));
  const state: RoomState = {
    ...started.state,
    round,
    decks: round.math.decks,
    dealTickAt: null,
    declareEndsAt: null,
    players: started.state.players.map((p, i) => ({ ...p, level: round.levels[i]! })),
  };
  return { state, conns: lobby.conns };
}

function roomPlay(state: RoomState, conns: Parameters<typeof connAt>[1], seat: number, text: string, now: number) {
  const cards = pick(state.round!.hands[seat]!, text);
  const o = applyIntent(state, connAt(state, conns, seat), { t: 'play', cards }, env(now));
  if (o.error !== null) throw new Error(`room play by seat ${seat} refused: ${o.error}`);
  return o;
}

const allViews = (state: RoomState) => [
  ...state.players.map((p) => buildView(state, p.id, new Set(), 'test')),
  buildView(state, null, new Set(), 'test'),
];

// ---------------------------------------------------------------------------
// 10.1 Calling

describe('§10.1 calling', () => {
  it('§10.1 the dealer makes exactly F = floor(N/2) - 1 calls, at every table size 4-16 and every deck count offered', () => {
    let tables = 0;
    for (let n = 4; n <= 16; n++) {
      for (const d of allowedDecks(n)) {
        const s = calling({ n, d, dealer: n - 1 });
        const f = Math.floor(n / 2) - 1;
        const list = (len: number): Call[] => Array.from({ length: len }, (_, i) => ({ kind: i, together: 1, occurrence: 1 }));
        expect(call(s, n - 1, list(f - 1)), `N=${n} D=${d} F-1`).toEqual({ ok: false, error: 'wrong-number' });
        expect(call(s, n - 1, list(f + 1)), `N=${n} D=${d} F+1`).toEqual({ ok: false, error: 'wrong-number' });
        const done = must(call(s, n - 1, list(f)));
        expect(done.calls).toHaveLength(f);
        expect(done).toMatchObject({ phase: 'playing', turn: n - 1 });
        // only the dealer calls
        expect(call(s, 0, list(f))).toEqual({ ok: false, error: 'not-dealer' });
        tables++;
      }
    }
    expect(tables).toBeGreaterThan(40);
  });

  it('§10.1 any card may be called — all 54 kinds as a single, a pair and "last" — at level 2 with trump, at level A, and in no-trump at level 7', () => {
    const level2 = calling({ n: 4, d: 2, dealer: 0, kitty: '2S' });
    const levelA = calling({ n: 4, d: 2, levels: 14, dealer: 0, kitty: 'AH' });
    const noTrump = calling({ n: 4, d: 2, levels: 7, dealer: 0, hands: { 1: 'SJ SJ' }, declare: [[1, 'SJ SJ']] });
    expect(ctxOf(level2)).toEqual({ level: 2, trump: 'S' });
    expect(ctxOf(levelA)).toEqual({ level: 14, trump: 'H' });
    expect(ctxOf(noTrump)).toEqual({ level: 7, trump: 'NT' });
    for (const s of [level2, levelA, noTrump]) {
      for (let kind = 0; kind < 54; kind++) {
        for (const q of [{ together: 1, occurrence: 1 }, { together: 2, occurrence: 1 }, { together: 1, occurrence: 'last' as const }]) {
          const step = call(s, 0, [{ kind, ...q }]);
          expect(step.ok, `kind ${kind} ${JSON.stringify(q)}`).toBe(true);
        }
      }
    }
  });

  it('§10.1 m runs 1..D and the occurrence 1..floor(D/m); "last" is offered only with m = 1 — for D = 1 to 8 on real tables', () => {
    const tables: [number, number][] = [[4, 1], [4, 2], [6, 3], [8, 4], [10, 5], [12, 6], [14, 7], [16, 8]];
    for (const [n, d] of tables) {
      expect(allowedDecks(n)).toContain(d);
      const s = calling({ n, d, dealer: 0 });
      const f = Math.floor(n / 2) - 1;
      const others: Call[] = Array.from({ length: f - 1 }, (_, i) => ({ kind: i, together: 1, occurrence: 1 })); // 2S, 3S, ...
      for (let m = 0; m <= d + 1; m++) {
        const top = Math.floor(d / Math.max(m, 1));
        const occurrences: (number | 'last')[] = [0, ...Array.from({ length: top + 1 }, (_, i) => i + 1), 'last'];
        for (const occurrence of occurrences) {
          const legal = m >= 1 && m <= d && (occurrence === 'last' ? m === 1 : occurrence >= 1 && occurrence <= Math.floor(d / m));
          const step = call(s, 0, [cl('AH', m, occurrence), ...others]);
          expect(step.ok, `N=${n} D=${d} m=${m} occurrence=${occurrence}`).toBe(legal);
          if (!step.ok) expect(['bad-together', 'bad-occurrence']).toContain(step.error);
        }
      }
    }
  });

  it('§10.1 two calls may not be exactly the same: 16 players, 4 decks, seven calls on one card that differ only in m or occurrence are accepted; repeating any one is refused', () => {
    const s = calling({ n: 16, d: 4, dealer: 15 });
    const seven = [cl('AH', 1, 1), cl('AH', 1, 2), cl('AH', 1, 3), cl('AH', 1, 4), cl('AH', 1, 'last'), cl('AH', 2, 1), cl('AH', 2, 2)];
    expect(call(s, 15, seven).ok).toBe(true);
    expect(call(s, 15, [...seven.slice(0, 6), cl('AH', 4, 1)]).ok).toBe(true);
    expect(call(s, 15, [...seven.slice(0, 6), cl('AH', 3, 1)]).ok).toBe(true);
    for (let i = 0; i < 6; i++) {
      const again = { ...seven[i]! };
      expect(call(s, 15, [...seven.slice(0, 6), again]), `repeat of ${i}`).toEqual({ ok: false, error: 'duplicate' });
    }
    // one deck, 16 players: the 1st and the "last" of the only copy are different calls
    const one = calling({ n: 16, d: 1, dealer: 0 });
    const calls = [cl('AH', 1, 1), cl('AH', 1, 'last'), cl('BJ'), cl('BJ', 1, 'last'), cl('SJ'), cl('2C'), cl('2C', 1, 'last')];
    expect(call(one, 0, calls).ok).toBe(true);
    expect(call(one, 0, [...calls.slice(0, 6), cl('BJ', 1, 'last')])).toEqual({ ok: false, error: 'duplicate' });
  });

  it('§10.1 "holds at least one / none" is read from the dealer\'s hand after burying (three decks; kitty cards kept or buried)', () => {
    const base = { n: 5, d: 3, dealer: 0, hands: { 0: 'AH AH AH KS BJ' }, kitty: '2S SJ', keepOut: ['SJ', 'QD'] };
    const holds = (s: RoundState, card: string, together = 1) => must(call(s, 0, [cl(card, together, 1)])).calls[0]!.dealerHolds;
    // A: every AH and QD buried, one SJ (all three SJ came from the kitty) buried
    const a = calling({ ...base, bury: 'AH AH AH QD QD QD SJ' });
    expect(a.trump).toBe('S');
    expect(holds(a, 'AH')).toBe(false);
    expect(holds(a, 'QD')).toBe(false);
    expect(holds(a, 'SJ')).toBe(true); // came from the kitty and was kept
    expect(holds(a, 'SJ', 3)).toBe(true); // "at least one", whatever m is
    expect(holds(a, '2S')).toBe(true); // the turned-up kitty card, kept
    expect(holds(a, 'KS')).toBe(true);
    // B: one AH kept
    const b = calling({ ...base, bury: 'AH AH QD QD QD SJ SJ' });
    expect(holds(b, 'AH')).toBe(true);
    expect(holds(b, 'AH', 3)).toBe(true);
    // C: every SJ from the kitty buried
    const cc = calling({ ...base, bury: 'SJ SJ SJ QD QD QD AH' });
    expect(holds(cc, 'SJ')).toBe(false);
    expect(holds(cc, 'AH')).toBe(true);
    // what is shown is the holding after burying: it does not change when the dealer plays the card
    let s = must(call(b, 0, [cl('AH')]));
    s = must(play(s, 0, pick(s.hands[0]!, 'AH')));
    expect(s.hands[0]!.some((id) => kindOf(id) === k('AH'))).toBe(false);
    expect(s.calls[0]!.dealerHolds).toBe(true);
  });

  it('§10.1 / §13 every seat and a spectator see the same calls with "holds at least one / none", and no count of copies (8 players, 4 decks)', () => {
    const s = ready({
      n: 8, d: 4, dealer: 0, hands: { 0: 'BJ BJ BJ BJ SJ SJ SJ SJ', 1: 'AH AH AH AH' }, kitty: '2H',
      calls: [cl('BJ', 2, 1), cl('AH', 1, 'last'), cl('2H', 1, 3)],
    });
    const { state } = roomWith(s);
    const views = allViews(state);
    const dealerHand = s.hands[0]!;
    const expected = s.calls.map((q) => ({
      kind: q.kind, together: q.together, occurrence: q.occurrence,
      dealerHolds: dealerHand.some((id) => kindOf(id) === q.kind), friend: null,
    }));
    expect(expected.map((q) => q.dealerHolds).slice(0, 2)).toEqual([true, false]);
    for (const v of views) {
      expect(v.round!.calls).toEqual(expected);
      for (const q of v.round!.calls) expect(Object.keys(q).sort()).toEqual(['dealerHolds', 'friend', 'kind', 'occurrence', 'together']);
    }
  });
});

// ---------------------------------------------------------------------------
// 10.2 Answering a call

describe('§10.2 answering a call', () => {
  it('§10.2 the 1st, 2nd and 3rd A♥ go to the first three eligible players: 16 players, 3 decks, level A (A♥ is an off-suit level card), dealer in the last seat; A♦ is not a copy', () => {
    const fill = fillers(4, 3);
    let s = ready({
      n: 16, d: 3, levels: 14, dealer: 15,
      hands: { 15: 'BJ BJ BJ SJ SJ SJ', 0: 'AD AH 3S', 1: 'AH 4S', 2: 'AH 5S' },
      kitty: 'AS', keepOut: fill.kinds,
      calls: [cl('AH', 1, 1), cl('AH', 1, 2), cl('AH', 1, 3), ...fill.calls],
    });
    expect(ctxOf(s)).toEqual({ level: 14, trump: 'S' });
    let r = trick(s, { 15: 'BJ', 0: 'AD', 1: 'AH', 2: 'AH' });
    expect(friendEvents(r.events)).toEqual([{ type: 'friend', seat: 1, call: 0 }, { type: 'friend', seat: 2, call: 1 }]);
    s = r.s;
    expect(s.turn).toBe(15);
    r = trick(s, { 15: 'BJ', 0: 'AH' });
    expect(friendEvents(r.events)).toEqual([{ type: 'friend', seat: 0, call: 2 }]);
    s = r.s;
    expect(s.friends).toEqual([1, 2, 0]);
    expect(s.calls.map((q) => q.friend)).toEqual([1, 2, 0, null, null, null, null]);
  });

  it('§10.2 calls [2nd, 1st, 3rd] A♥ with four decks: a pair at once answers the 2nd (earlier in the list); the 1st passes to the next A♥ by someone else, the 3rd to the one after', () => {
    let s = ready({
      n: 8, d: 4, dealer: 0,
      hands: { 0: 'BJ BJ BJ BJ SJ SJ SJ SJ', 1: 'AH AH', 2: 'AH', 3: 'AH' }, kitty: '2H',
      calls: [cl('AH', 1, 2), cl('AH', 1, 1), cl('AH', 1, 3)],
    });
    expect(s.trump).toBe('H');
    let r = trick(s, { 0: 'BJ BJ', 1: 'AH AH' });
    expect(friendEvents(r.events)).toEqual([{ type: 'friend', seat: 1, call: 0 }]);
    r = trick(r.s, { 0: 'SJ', 2: 'AH' });
    expect(friendEvents(r.events)).toEqual([{ type: 'friend', seat: 2, call: 1 }]);
    r = trick(r.s, { 0: 'SJ', 3: 'AH' });
    expect(friendEvents(r.events)).toEqual([{ type: 'friend', seat: 3, call: 2 }]);
    s = r.s;
    expect(s.friends).toEqual([1, 2, 3]);
  });

  it('§10.2 the dealer\'s own copies never count: first round, the declarer becomes the dealer, leads the called A♥, and the next A♥ is the 1st', () => {
    let s = ready({
      n: 4, d: 2, dealer: null, hands: { 2: '2H 2H AH', 3: 'AH' }, declare: [[2, '2H 2H']],
      calls: [cl('AH')],
    });
    expect(s).toMatchObject({ firstRound: true, dealer: 2, trump: 'H', turn: 2 });
    expect(s.calls[0]!.dealerHolds).toBe(true);
    const lead = play(s, 2, pick(s.hands[2]!, 'AH'));
    expect(lead.ok && friendEvents(lead.events)).toEqual([]);
    s = must(lead);
    expect(s.calls[0]).toMatchObject({ count: 0, friend: null });
    s = must(play(s, 3, pick(s.hands[3]!, 'AH')));
    expect(s.friends).toEqual([3]);
    expect(s.calls[0]!.friend).toBe(3);
  });

  it('§10.2 copies played by a friend do not count, and a friend cannot answer a second call: the next A♥ by someone else is still the 1st (6 players, 2 decks)', () => {
    let s = ready({
      n: 6, d: 2, dealer: 0, hands: { 0: 'BJ BJ SJ SJ', 2: 'KH AH', 4: 'AH' }, kitty: '2H', keepOut: ['KH'],
      calls: [cl('KH'), cl('AH')],
    });
    let r = trick(s, { 0: 'BJ', 2: 'KH' });
    expect(friendEvents(r.events)).toEqual([{ type: 'friend', seat: 2, call: 0 }]);
    r = trick(r.s, { 0: 'BJ', 2: 'AH', 4: 'AH' });
    expect(friendEvents(r.events)).toEqual([{ type: 'friend', seat: 4, call: 1 }]);
    s = r.s;
    expect(s.friends).toEqual([2, 4]);
    expect(s.calls.map((q) => q.friend)).toEqual([2, 4]);
  });

  it('§10.2 one play holding several called cards answers only the earliest call it reaches, the other cards gain nothing: 16 players, 1 deck, the only trick', () => {
    const hands = {
      15: 'BJ SJ', 0: 'AH KH', 1: 'QH 3C', 2: '2S 4C', 3: '2C 5C', 4: 'JH 10H', 5: '9H 6C', 6: '3S 4S', 7: '5S 6S',
      8: '7S 8S', 9: '9S 10S', 10: 'JS QS', 11: 'KS AS', 12: '7C 8C', 13: '9C 10C', 14: 'JC QC',
    };
    let s = ready({
      n: 16, d: 1, dealer: 15, hands, kitty: '2H',
      calls: [cl('AH'), cl('KH'), cl('QH'), cl('JH'), cl('10H'), cl('9H'), cl('2S')],
    });
    expect(ctxOf(s)).toEqual({ level: 2, trump: 'H' });
    const r = trick(s, hands);
    s = r.s;
    expect(friendEvents(r.events)).toEqual([
      { type: 'friend', seat: 0, call: 0 },
      { type: 'friend', seat: 1, call: 2 },
      { type: 'friend', seat: 2, call: 6 }, // 2S; seat 3's 2C shares its position but is not a copy
      { type: 'friend', seat: 4, call: 3 },
      { type: 'friend', seat: 5, call: 5 },
    ]);
    expect(s.calls.map((q) => q.friend)).toEqual([0, null, 1, 4, null, 5, 2]);
    expect(s.phase).toBe('done');
    expect(s.lastTrick).toMatchObject({ winner: 15, points: 60 }); // KH 10H 5C 5S 10S KS 10C
    expect(s.piles.every((p) => p === 0)).toBe(true); // the dealer's trick scores nothing
    expect(s.result).toMatchObject({
      attackerPoints: 0, dealerSideWins: true, gain: 3, winningSeats: [0, 1, 2, 4, 5, 15], nextDealer: 0,
    });
  });

  it('§10.2 a pair call needs both copies in one play: single copies from two players, or from one player in two plays, do not answer (10 players, 5 decks)', () => {
    const fill = fillers(3, 5);
    let s = ready({
      n: 10, d: 5, dealer: 0,
      hands: { 0: 'BJ BJ BJ BJ BJ SJ SJ SJ SJ SJ', 1: 'AH', 2: 'AH AH', 3: 'AH AH' }, kitty: '2H', keepOut: fill.kinds,
      calls: [cl('AH', 2, 1), ...fill.calls],
    });
    let r = trick(s, { 0: 'BJ', 1: 'AH', 2: 'AH' });
    expect(friendEvents(r.events)).toEqual([]);
    r = trick(r.s, { 0: 'BJ', 2: 'AH' });
    expect(friendEvents(r.events)).toEqual([]);
    expect(r.s.calls[0]).toMatchObject({ count: 0, friend: null });
    r = trick(r.s, { 0: 'SJ SJ', 3: 'AH AH' });
    expect(friendEvents(r.events)).toEqual([{ type: 'friend', seat: 3, call: 0 }]);
    s = r.s;
    expect(s.friends).toEqual([3]);
  });

  it('§10.2 cards thrown off count: a player void in trump discards a pair of the called card on a trump pair lead (16 players, 2 decks)', () => {
    const fill = fillers(6, 2);
    const s = ready({
      n: 16, d: 2, dealer: 0, hands: { 0: 'BJ BJ SJ SJ 3S', 3: 'AH AH 3C 4C 5D' }, kitty: '2S', keepOut: fill.kinds,
      calls: [cl('AH', 2, 1), ...fill.calls],
    });
    expect(s.trump).toBe('S');
    const r = trick(s, { 0: 'BJ BJ', 3: 'AH AH' });
    expect(friendEvents(r.events)).toEqual([{ type: 'friend', seat: 3, call: 0 }]);
  });

  it('§10.2 a pair inside a standing throw answers a pair call (5 players, 2 decks)', () => {
    let s = ready({ n: 5, d: 2, dealer: 0, hands: { 0: '3S', 1: 'BJ BJ AH AH KH' }, kitty: '2S', calls: [cl('AH', 2, 1)] });
    s = trick(s, { 0: '3S', 1: 'BJ' }).s;
    expect(s.turn).toBe(1);
    const lead = play(s, 1, pick(s.hands[1]!, 'AH AH KH'));
    expect(lead.ok).toBe(true);
    s = must(lead);
    expect(s.trick!.failedThrow).toBeNull();
    expect(s.trick!.units.map((u) => formatCards(u.cards))).toEqual(['AH AH', 'KH']);
    expect(lead.ok && friendEvents(lead.events)).toEqual([{ type: 'friend', seat: 1, call: 0 }]);
    expect(s.friends).toEqual([1]);
  });

  it('§10.2 / §9.2 a called pair shown in a failed throw and taken back does not count (5 players, 2 decks)', () => {
    let s = ready({
      n: 5, d: 2, dealer: 0, hands: { 0: '3S', 1: 'BJ BJ AH AH QH', 3: 'KH' }, kitty: '2S', keepOut: ['KH'],
      calls: [cl('AH', 2, 1)],
    });
    s = trick(s, { 0: '3S', 1: 'BJ' }).s;
    const lead = play(s, 1, pick(s.hands[1]!, 'AH AH QH'));
    expect(lead.ok).toBe(true);
    s = must(lead);
    expect(s.trick!.failedThrow).not.toBeNull();
    expect(formatCards(s.trick!.plays[0]!.cards)).toBe('QH');
    expect(lead.ok && friendEvents(lead.events)).toEqual([]);
    expect(s.friends).toEqual([]);
    expect(s.calls[0]).toMatchObject({ count: 0, friend: null });
    expect(s.hands[1]!.filter((id) => kindOf(id) === k('AH'))).toHaveLength(2);
  });

  it('§10.2 "last" with three decks and the dealer holding one copy: answered by the play after which only the dealer holds one; the dealer\'s copy changes nothing', () => {
    const base = {
      n: 5, d: 3, dealer: 0, hands: { 0: 'AH BJ BJ BJ SJ SJ SJ', 2: 'AH', 4: 'AH' }, kitty: '2H',
      calls: [cl('AH', 1, 'last')],
    };
    let s = ready(base);
    expect(s.calls[0]!.dealerHolds).toBe(true);
    let r = trick(s, { 0: 'BJ', 2: 'AH' });
    expect(friendEvents(r.events)).toEqual([]); // seat 4 still holds one
    r = trick(r.s, { 0: 'BJ', 4: 'AH' });
    expect(friendEvents(r.events)).toEqual([{ type: 'friend', seat: 4, call: 0 }]);
    r = trick(r.s, { 0: 'AH' });
    expect(friendEvents(r.events)).toEqual([]);
    expect(r.s.calls[0]!.friend).toBe(4);
    // the other order: seat 4 first, then seat 2 answers
    s = ready(base);
    r = trick(s, { 0: 'BJ', 4: 'AH' });
    expect(friendEvents(r.events)).toEqual([]);
    r = trick(r.s, { 0: 'BJ', 2: 'AH' });
    expect(friendEvents(r.events)).toEqual([{ type: 'friend', seat: 2, call: 0 }]);
  });

  it('§10.2 "last": the last outside copy played by a friend leaves the call unanswered for the rest of the round', () => {
    let s = ready({
      n: 6, d: 2, dealer: 0, hands: { 0: 'BJ BJ SJ SJ', 2: 'AH', 4: 'KH AH' }, kitty: '2H', keepOut: ['KH'],
      calls: [cl('KH'), cl('AH', 1, 'last')],
    });
    let r = trick(s, { 0: 'BJ', 4: 'KH' });
    expect(friendEvents(r.events)).toEqual([{ type: 'friend', seat: 4, call: 0 }]);
    r = trick(r.s, { 0: 'BJ', 2: 'AH', 4: 'AH' });
    expect(friendEvents(r.events)).toEqual([]);
    const end = finish(r.s);
    s = end.s;
    expect(friendEvents(end.events)).toEqual([]);
    expect(s.phase).toBe('done');
    expect(s.friends).toEqual([4]);
    expect(s.calls[1]!.friend).toBeNull();
  });

  it('§10.2 calls nobody can answer leave the dealer alone; there is no bonus for winning alone and a lone winning dealer deals again', () => {
    const cases: { name: string; o: RoundOpts & { calls: Call[] } }[] = [
      { name: '"last" with every copy in the dealer\'s hand', o: { n: 4, d: 2, dealer: 0, hands: { 0: 'AH AH' }, calls: [cl('AH', 1, 'last')] } },
      { name: '1st with every copy in the dealer\'s hand', o: { n: 4, d: 2, dealer: 0, hands: { 0: 'AH AH' }, calls: [cl('AH')] } },
      { name: '2nd with one copy outside', o: { n: 4, d: 2, dealer: 0, hands: { 0: 'AH', 2: 'AH' }, calls: [cl('AH', 1, 2)] } },
      { name: 'every copy buried', o: { n: 4, d: 2, dealer: 0, hands: { 0: 'AH AH' }, bury: { include: 'AH AH' }, calls: [cl('AH')] } },
      { name: 'pair call, copies split', o: { n: 5, d: 3, dealer: 4, hands: { 4: 'AH', 1: 'AH', 2: 'AH' }, calls: [cl('AH', 2, 1)] } },
    ];
    for (const { name, o } of cases) {
      const s0 = ready(o);
      const { s, events } = finish(s0);
      expect(friendEvents(events), name).toEqual([]);
      expect(s.friends, name).toEqual([]);
      expect(s.calls[0]!.friend, name).toBeNull();
      const res = s.result!;
      const want = byRule(res.attackerPoints, o.d);
      expect({ dealerSideWins: res.dealerSideWins, gain: res.gain }, name).toEqual(want);
      const dealer = s.dealer!;
      const others = Array.from({ length: o.n }, (_, i) => i).filter((i) => i !== dealer);
      if (res.dealerSideWins) {
        expect(res.winningSeats, name).toEqual([dealer]);
        expect(res.nextDealer, name).toBe(dealer);
      } else {
        expect(res.winningSeats, name).toEqual(others);
      }
    }
  });

  it('§10.2 a triple call needs three copies in one play, and a triple counts once toward a pair call (6 players, 3 decks)', () => {
    let s = ready({
      n: 6, d: 3, dealer: 0, hands: { 0: 'BJ BJ BJ SJ SJ SJ', 2: 'KH KH KH', 3: 'AH AH AH' }, kitty: '2H',
      calls: [cl('AH', 3, 1), cl('KH', 2, 1)],
    });
    const r = trick(s, { 0: 'BJ BJ BJ', 2: 'KH KH KH', 3: 'AH AH AH' });
    expect(friendEvents(r.events)).toEqual([{ type: 'friend', seat: 2, call: 1 }, { type: 'friend', seat: 3, call: 0 }]);
    s = r.s;
    expect(s.friends).toEqual([2, 3]);
  });

  it('§10.2 no-trump at level 7: only identical cards count for a 7♥ call (7♦, 7♣ share its position but are not copies); occurrences add up across players', () => {
    let s = ready({
      n: 4, d: 2, levels: 7, dealer: 0, hands: { 0: 'BJ BJ', 1: '7D 7H', 2: '7H', 3: 'SJ SJ 7C' },
      declare: [[3, 'SJ SJ']], calls: [cl('7H', 1, 2)],
    });
    expect(ctxOf(s)).toEqual({ level: 7, trump: 'NT' });
    let r = trick(s, { 0: 'BJ', 1: '7D', 2: '7H', 3: '7C' });
    expect(friendEvents(r.events)).toEqual([]);
    r = trick(r.s, { 0: 'BJ', 1: '7H' });
    expect(friendEvents(r.events)).toEqual([{ type: 'friend', seat: 1, call: 0 }]);
    s = r.s;
    expect(s.friends).toEqual([1]);
  });

  it('§10.2 the 2nd big joker: wrap-around from the dealer in seat 4 to seat 0, single copies from two players (5 players, 2 decks)', () => {
    let s = ready({ n: 5, d: 2, dealer: 4, hands: { 4: '2H', 0: 'BJ', 1: 'BJ' }, kitty: '2H', calls: [cl('BJ', 1, 2)] });
    expect(s.calls[0]!.dealerHolds).toBe(false);
    const r = trick(s, { 4: '2H', 0: 'BJ', 1: 'BJ' });
    expect(friendEvents(r.events)).toEqual([{ type: 'friend', seat: 1, call: 0 }]);
    s = r.s;
    expect(s.friends).toEqual([1]);
    expect(s.lastTrick!.winner).toBe(0); // the first big joker wins; seat 0 stays an attacker
  });

  it('§10.2 an answering play gives nothing to a numbered call on another card it also holds (6 players, 3 decks)', () => {
    let s = ready({
      n: 6, d: 3, dealer: 0, hands: { 0: 'BJ BJ BJ SJ SJ SJ', 2: 'KH AH', 3: 'AH 3H', 4: 'AH 4H 5H 6H' }, kitty: '2H', keepOut: ['KH'],
      calls: [cl('KH'), cl('AH', 1, 2)],
    });
    let r = trick(s, { 0: 'BJ SJ', 2: 'KH AH', 3: 'AH 3H', 4: '5H 6H' });
    expect(r.s.lastTrick!.units).toHaveLength(2); // the throw stood
    expect(friendEvents(r.events)).toEqual([{ type: 'friend', seat: 2, call: 0 }]);
    r = trick(r.s, { 0: 'BJ SJ', 4: 'AH 4H' });
    expect(friendEvents(r.events)).toEqual([{ type: 'friend', seat: 4, call: 1 }]);
    s = r.s;
    expect(s.friends).toEqual([2, 4]);
  });

  it('§10.2 a call on the same card with a different m gains nothing from an answering play: 1st A♥ and 2nd pair of A♥ with six decks', () => {
    const fill = fillers(3, 6);
    let s = ready({
      n: 12, d: 6, dealer: 0,
      hands: { 0: 'BJ BJ BJ BJ BJ BJ SJ SJ SJ SJ SJ SJ', 1: 'AH AH', 2: 'AH AH', 3: 'AH AH' }, kitty: '2H', keepOut: fill.kinds,
      calls: [cl('AH', 1, 1), cl('AH', 2, 2), ...fill.calls],
    });
    let r = trick(s, { 0: 'BJ BJ', 1: 'AH AH' });
    expect(friendEvents(r.events)).toEqual([{ type: 'friend', seat: 1, call: 0 }]);
    // seat 2's pair is the 1st pair of A♥ for the pair call, seat 3's (its only trump pair, so forced) the 2nd
    r = trick(r.s, { 0: 'BJ BJ', 2: 'AH AH', 3: 'AH AH' });
    expect(friendEvents(r.events)).toEqual([{ type: 'friend', seat: 3, call: 1 }]);
    s = r.s;
    expect(s.friends).toEqual([1, 3]);
  });

  it('§10.2 at every table size 4-16 (default decks, dealer in the last seat), F players each answer their own call in the first trick', () => {
    const cards = ['AH', 'KH', 'QH', 'JH', '10H', '9H', '8H'];
    for (let n = 4; n <= 16; n++) {
      const d = defaultDecks(n);
      const f = Math.floor(n / 2) - 1;
      const dealer = n - 1;
      const targets = Array.from({ length: f }, (_, i) => (2 * i) % (n - 1)); // 0, 2, 4, ... never the dealer
      const hands: Record<number, string> = { [dealer]: Array(d).fill('BJ').join(' ') };
      targets.forEach((t, i) => (hands[t] = Array(d).fill(cards[i]).join(' ')));
      let s = ready({ n, d, dealer, hands, kitty: '2H', calls: cards.slice(0, f).map((x) => cl(x)) });
      const plays: Record<number, string> = { [dealer]: 'BJ' };
      targets.forEach((t, i) => (plays[t] = cards[i]!));
      const r = trick(s, plays);
      s = r.s;
      expect(friendEvents(r.events), `N=${n}`).toEqual(targets.map((t, i) => ({ type: 'friend', seat: t, call: i })));
      expect(s.friends, `N=${n}`).toEqual(targets);
      expect(s.friends.length + 1, `N=${n}`).toBeLessThanOrEqual(Math.floor(n / 2));
      expect(s.piles.every((p) => p === 0), `N=${n}`).toBe(true);
    }
  });
});

// ---------------------------------------------------------------------------
// 10.3 Points and friends

describe('§10.3 points and friends', () => {
  // Six players, one deck, level 2, trump spades (2S turned up), dealer 0, calls for A♥ and A♦.
  const HANDS = [
    'KC 4H 4D 7H BJ SJ QC KD', // seat 0, dealer
    '5C 6H 5D 8H 9S 10S 6C 6D', // seat 1
    'AC AH 9D QH 5S JS 7C 7D', // seat 2: wins 25 as an attacker, then answers the A♥ call
    '10C KH 10D JH 6S QS 8C 8D', // seat 3
    '4C 5H AD 9H 7S KS JD QD', // seat 4: answers the A♦ call in a trick an attacker wins
    '3C 3H 3S 10H 8S AS JC 9C', // seat 5: void in diamonds
  ];
  const KITTY = '2S 2H 2C 2D 4S 3D';
  const start = () => {
    const math = tableMath(6, 1);
    let s = dealAll(startRound({ math, levels: [2, 2, 2, 2, 2, 2], dealer: 0, deck: stackedDeck(HANDS, KITTY) }));
    s = must(closeDeclarations(s));
    s = must(bury(s, 0, s.kittyTaken));
    return must(call(s, 0, [cl('AH'), cl('AD')]));
  };
  const seq = (s0: RoundState, ...plays: string[]) => {
    let s = s0;
    const events: RoundEvent[] = [];
    for (const text of plays) {
      const step = play(s, s.turn!, pick(s.hands[s.turn!]!, text));
      if (!step.ok) throw new Error(`seat ${s.turn} ${text}: ${step.error}`);
      events.push(...step.events);
      s = step.state;
    }
    return { s, events };
  };

  it('§10.3 a friend\'s earlier points are thrown out; a friend revealed in a trick they win scores nothing; one revealed in a trick an attacker wins gives that attacker the points; tricks of friends and the dealer score nothing; only attackers\' piles count at the end', () => {
    let s = start();
    expect(s.trump).toBe('S');
    // T1: seat 2 wins KC 5C 10C as an attacker
    let r = seq(s, 'KC', '5C', 'AC', '10C', '4C', '3C');
    s = r.s;
    expect(s.lastTrick).toMatchObject({ winner: 2, points: 25 });
    expect(s.piles).toEqual([0, 0, 25, 0, 0, 0]);
    expect(caught(s)).toBe(25);
    // T2: seat 2 leads the called A♥: friend, pile thrown out; seat 2 wins the trick, which scores nothing
    r = seq(s, 'AH');
    expect(friendEvents(r.events)).toEqual([{ type: 'friend', seat: 2, call: 0 }]);
    expect(r.s.piles).toEqual([0, 0, 0, 0, 0, 0]);
    expect(caught(r.s)).toBe(0);
    expect(isDealerSide(r.s, 2)).toBe(true);
    r = seq(r.s, 'KH', '5H', '3H', '4H', '6H');
    s = r.s;
    expect(s.lastTrick).toMatchObject({ winner: 2, points: 15 });
    expect(s.piles).toEqual([0, 0, 0, 0, 0, 0]);
    // T3: seat 4 answers A♦; seat 5 trumps and takes the trick as an attacker
    r = seq(s, '9D', '10D', 'AD', '3S', '4D', '5D');
    s = r.s;
    expect(friendEvents(r.events)).toEqual([{ type: 'friend', seat: 4, call: 1 }]);
    expect(s.lastTrick).toMatchObject({ winner: 5, points: 15 });
    expect(s.piles).toEqual([0, 0, 0, 0, 0, 15]);
    // T4: the friend in seat 2 wins 10 points: nothing
    s = seq(s, '10H', '7H', '8H', 'QH', 'JH', '9H').s;
    expect(s.lastTrick).toMatchObject({ winner: 2, points: 10 });
    expect(s.piles).toEqual([0, 0, 0, 0, 0, 15]);
    // T5, T6: the dealer wins 5 and 20 points: nothing
    s = seq(s, '5S', '6S', '7S', '8S', 'BJ', '9S').s;
    expect(s.lastTrick).toMatchObject({ winner: 0, points: 5 });
    s = seq(s, 'SJ', '10S', 'JS', 'QS', 'KS', 'AS').s;
    expect(s.lastTrick).toMatchObject({ winner: 0, points: 20 });
    // T7, T8
    s = seq(s, 'QC', '6C', '7C', '8C', 'JD', 'JC').s;
    s = seq(s, 'KD', '6D', '7D', '8D', 'QD', '9C').s;
    expect(s.phase).toBe('done');
    expect(s.piles).toEqual([0, 0, 0, 0, 0, 15]);
    expect(s.result).toMatchObject({
      trickPoints: 15, kittyBonus: 0, attackerPoints: 15, dealerSideWins: true, gain: 2,
      winningSeats: [0, 2, 4], levelsAfter: [4, 2, 4, 2, 4, 2], nextDealer: 2,
    });
  });

  it('§10.2 / §10.3 / §13 through the room: the friend is announced to every seat the moment the call is answered, mid-trick, and their pile shows as thrown out', () => {
    const round = start();
    let { state, conns } = roomWith(round);
    let now = T0 + 100;
    for (const [seat, text] of [[0, 'KC'], [1, '5C'], [2, 'AC'], [3, '10C'], [4, '4C'], [5, '3C']] as [number, string][]) {
      state = roomPlay(state, conns, seat, text, (now += 10)).state;
    }
    for (const v of allViews(state)) {
      expect(v.round!.piles).toEqual([0, 0, 25, 0, 0, 0]);
      expect(v.round!.caught).toBe(25);
    }
    const o = roomPlay(state, conns, 2, 'AH', (now += 10));
    expect(o.events).toContainEqual({ type: 'friend', seat: 2, call: 0 });
    state = o.state;
    for (const v of allViews(state)) {
      expect(v.round!.trick!.plays).toHaveLength(1);
      expect(v.round!.friends).toEqual([2]);
      expect(v.round!.calls.map((q) => q.friend)).toEqual([2, null]);
      expect(v.round!.piles).toEqual([0, 0, 0, 0, 0, 0]);
      expect(v.round!.caught).toBe(0);
    }
  });

  it('§10.3 a friend revealed by leading the called card in the last trick: their 40 are thrown out, and the attacker who wins that trick takes its points and the kitty bonus (16 players, 1 deck)', () => {
    const fill = fillers(6, 1);
    const hands: Record<number, string> = {
      0: '3H 6D', 1: '4H 7D', 2: '6H 8D', 3: '7H 9D', 4: '8H 10D', 5: 'AH 4D', 6: 'KH JD', 7: '10H QD',
      8: '5H KD', 9: '9H AD', 10: 'JH 3D', 11: 'QH 5D', 12: '3C 4C', 13: '5C 6C', 14: '7C 8C', 15: '10C KC',
    };
    let s = ready({ n: 16, d: 1, dealer: 0, hands, kitty: '2S', calls: [cl('4D'), ...fill.calls] });
    expect(s.trump).toBe('S');
    expect(s.calls[0]!.dealerHolds).toBe(false);
    // T1: seat 5 wins KH 10H 5H 5C 10C as an attacker
    let r = trick(s, { 0: '3H', 1: '4H', 2: '6H', 3: '7H', 4: '8H', 5: 'AH', 6: 'KH', 7: '10H', 8: '5H', 9: '9H', 10: 'JH', 11: 'QH', 12: '3C', 13: '5C', 14: '7C', 15: '10C' });
    s = r.s;
    expect(s.lastTrick).toMatchObject({ winner: 5, points: 40 });
    expect(s.piles[5]).toBe(40);
    expect(s.turn).toBe(5);
    // T2, the last: seat 5 leads the called 4D and becomes a friend; seat 9 wins with AD
    const lead = play(s, 5, pick(s.hands[5]!, '4D'));
    expect(lead.ok && friendEvents(lead.events)).toEqual([{ type: 'friend', seat: 5, call: 0 }]);
    expect(must(lead).piles[5]).toBe(0);
    r = trick(s, { 5: '4D', 6: 'JD', 7: 'QD', 8: 'KD', 9: 'AD', 10: '3D', 11: '5D', 12: '4C', 13: '6C', 14: '8C', 15: 'KC', 0: '6D', 1: '7D', 2: '8D', 3: '9D', 4: '10D' });
    s = r.s;
    expect(s.phase).toBe('done');
    expect(s.lastTrick).toMatchObject({ winner: 9, points: 35 });
    expect(s.friends).toEqual([5]);
    expect(s.piles[5]).toBe(0);
    expect(s.piles[9]).toBe(35);
    expect(s.result).toMatchObject({
      trickPoints: 35, kittyPoints: 25, multiplier: 1, kittyBonus: 25, attackerPoints: 60,
      dealerSideWins: false, gain: 1, nextDealer: 1,
    });
    expect(s.result!.winningSeats).toEqual([1, 2, 3, 4, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15]);
  });
});

// ---------------------------------------------------------------------------
// More §10.2 probes: "last" with buried and taken-back copies, and whole random
// rounds at every table size against a model written from the rules text.

describe('§10.2 more probes', () => {
  it('§10.2 "last": a copy buried by the dealer is held by no player, so the play of the only other copy answers (4 players, 2 decks)', () => {
    let s = ready({ n: 4, d: 2, dealer: 0, hands: { 0: 'AH BJ BJ', 2: 'AH' }, kitty: '2H', bury: { include: 'AH', keep: 'BJ' }, calls: [cl('AH', 1, 'last')] });
    expect(s.calls[0]!.dealerHolds).toBe(false);
    const r = trick(s, { 0: 'BJ', 2: 'AH' });
    expect(friendEvents(r.events)).toEqual([{ type: 'friend', seat: 2, call: 0 }]);
    s = r.s;
    expect(s.friends).toEqual([2]);
  });

  it('§10.2 / §9.2 "last": the last outside copy shown in a failed throw and taken back does not answer (5 players, 2 decks, the other copy buried)', () => {
    let s = ready({
      n: 5, d: 2, dealer: 0, hands: { 0: '3S', 1: 'BJ BJ AH QH', 3: 'KH' }, kitty: '2S AH', keepOut: ['KH'],
      calls: [cl('AH', 1, 'last')],
    });
    s = trick(s, { 0: '3S', 1: 'BJ' }).s;
    expect(s.turn).toBe(1);
    const lead = play(s, 1, pick(s.hands[1]!, 'AH QH'));
    expect(lead.ok).toBe(true);
    s = must(lead);
    expect(s.trick!.failedThrow).not.toBeNull();
    expect(formatCards(s.trick!.plays[0]!.cards)).toBe('QH');
    expect(lead.ok && friendEvents(lead.events)).toEqual([]);
    expect(s.calls[0]!.friend).toBeNull();
  });

  it('§10.2 / §10.3 whole random rounds at every table size 4-16 (fewest, default and most decks): friends and piles match a model written from the rules text', () => {
    // The model, from 10.2 and 10.3 as written.
    interface Ref { kind: number; m: number; occ: number | 'last'; count: number; friend: number | null }
    const copies = (kind: number, cards: readonly CardId[]) => cards.filter((id) => kindOf(id) === kind).length;
    const refApply = (ref: Ref[], seat: number, played: readonly CardId[], dealer: number, handsAfter: CardId[][]) => {
      const friends = ref.flatMap((r) => (r.friend === null ? [] : [r.friend]));
      const next = ref.map((r) => ({ ...r }));
      if (seat === dealer || friends.includes(seat)) return { ref: next, answered: null as number | null };
      const would = ref.map((r) => {
        if (r.friend !== null) return false;
        const kk = copies(r.kind, played);
        if (r.occ === 'last') return kk > 0 && handsAfter.every((h, s) => s === dealer || copies(r.kind, h) === 0);
        const o = Math.floor(kk / r.m);
        return o > 0 && r.count + o >= r.occ;
      });
      const a = would.indexOf(true);
      if (a < 0) {
        for (const r of next) if (r.friend === null && r.occ !== 'last') r.count += Math.floor(copies(r.kind, played) / r.m);
        return { ref: next, answered: null };
      }
      const A = ref[a]!;
      next[a]!.friend = seat;
      const inPlay = Math.floor(copies(A.kind, played) / A.m);
      const upTo = A.occ === 'last' ? inPlay : Math.max(1, A.occ - A.count); // the occurrence in this play that answered
      next.forEach((r, j) => {
        if (j === a || r.friend !== null || r.occ === 'last' || r.kind !== A.kind || r.m !== A.m) return;
        r.count += Math.min(Math.floor(copies(r.kind, played) / r.m), upTo);
      });
      return { ref: next, answered: a };
    };

    let seed = 424242;
    const rnd = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
    let friendsSeen = 0;
    let sameCardAnswers = 0;
    let lastAnswers = 0;
    for (let n = 4; n <= 16; n++) {
      const decksList = [...new Set([allowedDecks(n)[0]!, defaultDecks(n), allowedDecks(n).at(-1)!])];
      for (const d of decksList) {
        for (let round = 0; round < 3; round++) {
          const math = tableMath(n, d);
          const first = round === 0;
          const levels = Array.from({ length: n }, () => (first ? 2 : 2 + Math.floor(rnd() * 13)));
          const deck = buildDeck(d);
          for (let i = deck.length - 1; i > 0; i--) {
            const j = Math.floor(rnd() * (i + 1));
            [deck[i], deck[j]] = [deck[j]!, deck[i]!];
          }
          let s = dealAll(startRound({ math, levels, dealer: first ? null : Math.floor(rnd() * n), deck }));
          s = must(closeDeclarations(s));
          const dealer = s.dealer!;
          s = must(bury(s, dealer, s.hands[dealer]!.slice(0, math.kitty)));
          // calls on cards the other players hold, often several on one card
          const calls: Call[] = [];
          for (let guard = 0; calls.length < math.friends && guard < 1000; guard++) {
            let kind: number;
            if (calls.length > 0 && rnd() < 0.4) kind = calls[Math.floor(rnd() * calls.length)]!.kind;
            else {
              const seat = (dealer + 1 + Math.floor(rnd() * (n - 1))) % n;
              kind = kindOf(s.hands[seat]![Math.floor(rnd() * s.hands[seat]!.length)]!);
            }
            const m = 1 + Math.floor(rnd() * Math.min(d, 3));
            const occ: number | 'last' = m === 1 && rnd() < 0.25 ? 'last' : 1 + Math.floor(rnd() * Math.floor(d / m));
            if (!calls.some((q) => q.kind === kind && q.together === m && q.occurrence === occ)) calls.push({ kind, together: m, occurrence: occ });
          }
          for (let kind = 0; calls.length < math.friends; kind++) {
            if (!calls.some((q) => q.kind === kind && q.together === 1 && q.occurrence === 1)) calls.push({ kind, together: 1, occurrence: 1 });
          }
          s = must(call(s, dealer, calls));
          let ref: Ref[] = calls.map((q) => ({ kind: q.kind, m: q.together, occ: q.occurrence, count: 0, friend: null }));
          const piles = new Array<number>(n).fill(0);
          const hands = s.hands.map((h) => h.slice());
          const x = ctxOf(s);
          while (s.phase === 'playing') {
            const seat = s.turn!;
            const hand = s.hands[seat]!;
            let cards: CardId[];
            if (s.trick === null) {
              const units = candidateUnitsOf(hand, x);
              cards = units[Math.floor(rnd() * units.length)]!.cards.slice();
            } else {
              const units = s.trick.units;
              const legal = someLegalFollow(units, hand, x);
              // sometimes prefer a follow holding a called card, when it is legal
              const called = hand.filter((id) => calls.some((q) => q.kind === kindOf(id)));
              const tryCalled = called.length > 0 && rnd() < 0.6 ? [...called, ...legal.filter((id) => !called.includes(id))].slice(0, legal.length) : null;
              cards = tryCalled !== null && checkFollow(units, hand, tryCalled, x).ok ? tryCalled : legal;
            }
            const step = play(s, seat, cards);
            if (!step.ok) throw new Error(`seat ${seat}: ${step.error}`);
            const next = step.state;
            const playedNow = next.trick === null ? next.lastTrick!.plays.at(-1)!.cards : next.trick.plays.at(-1)!.cards;
            const removed = new Set(playedNow);
            hands[seat] = hands[seat]!.filter((id) => !removed.has(id));
            const out = refApply(ref, seat, playedNow, dealer, hands);
            ref = out.ref;
            const ev = step.events.filter((e) => e.type === 'friend');
            expect(ev, `N=${n} D=${d}`).toEqual(out.answered === null ? [] : [{ type: 'friend', seat, call: out.answered }]);
            if (out.answered !== null) {
              friendsSeen++;
              piles[seat] = 0;
              if (calls[out.answered]!.occurrence === 'last') lastAnswers++;
              if (calls.some((q, j) => j !== out.answered && q.kind === calls[out.answered!]!.kind)) sameCardAnswers++;
            }
            const won = step.events.find((e) => e.type === 'trickWon');
            if (won && won.type === 'trickWon') {
              const side = won.seat === dealer || ref.some((r) => r.friend === won.seat);
              if (!side) piles[won.seat] += won.points;
            }
            expect(next.calls.map((q) => q.friend)).toEqual(ref.map((r) => r.friend));
            expect(next.piles, `N=${n} D=${d}`).toEqual(piles);
            s = next;
          }
          const attackers = piles.reduce((a, p, i) => (i === dealer || ref.some((r) => r.friend === i) ? a : a + p), 0);
          expect(s.result!.trickPoints).toBe(attackers);
        }
      }
    }
    expect(friendsSeen).toBeGreaterThan(50);
    expect(sameCardAnswers).toBeGreaterThan(5);
    expect(lastAnswers).toBeGreaterThan(0);
  }, 120000);
});

describe('§10.1 calls through the room', () => {
  it('§10.1 through the room: only the dealer calls, exactly F calls, no duplicates; the accepted calls reach every view with "holds" (7 players, 3 decks, dealer in seat 6)', () => {
    const s = calling({ n: 7, d: 3, dealer: 6, hands: { 6: 'AH KS KS' }, kitty: '2D' });
    expect(s.phase).toBe('calling');
    let { state, conns } = roomWith(s);
    const send = (seat: number, calls: Call[]) => applyIntent(state, connAt(state, conns, seat), { t: 'call', calls }, env(T0 + 50));
    const good = [cl('AH', 1, 'last'), cl('KS', 2, 1)];
    expect(send(0, good).error).toBe('not-dealer');
    expect(send(6, [cl('AH')]).error).toBe('wrong-number');
    expect(send(6, [cl('AH'), cl('AH')]).error).toBe('duplicate');
    expect(send(6, [cl('AH', 1, 4), cl('KS')]).error).toBe('bad-occurrence');
    expect(send(6, [cl('AH', 2, 'last'), cl('KS')]).error).toBe('bad-occurrence');
    expect(send(6, [cl('AH', 4, 1), cl('KS')]).error).toBe('bad-together');
    const o = send(6, good);
    expect(o.error).toBeNull();
    state = o.state;
    for (const v of allViews(state)) {
      expect(v.round!.calls).toEqual([
        { kind: k('AH'), together: 1, occurrence: 'last', dealerHolds: true, friend: null },
        { kind: k('KS'), together: 2, occurrence: 1, dealerHolds: true, friend: null },
      ]);
      expect(v.round!.turn).toBe(6);
    }
  });
});

describe('§10.2 the worked example', () => {
  it('§10.2 calls for the 1st and the 2nd A♥: one player playing both at once as a pair answers the 1st, and the 2nd passes to the next A♥ played by someone else (6 players, 3 decks); a friend\'s later A♥ does not count', () => {
    let s = ready({
      n: 6, d: 3, dealer: 0, hands: { 0: 'BJ BJ BJ SJ SJ SJ', 1: 'AH AH', 3: 'AH' }, kitty: '2H',
      calls: [cl('AH', 1, 1), cl('AH', 1, 2)],
    });
    let r = trick(s, { 0: 'BJ BJ', 1: 'AH AH' });
    expect(friendEvents(r.events)).toEqual([{ type: 'friend', seat: 1, call: 0 }]);
    expect(r.s.calls[1]!.friend).toBeNull();
    r = trick(r.s, { 0: 'SJ', 3: 'AH' });
    expect(friendEvents(r.events)).toEqual([{ type: 'friend', seat: 3, call: 1 }]);
    s = r.s;
    expect(s.friends).toEqual([1, 3]);
    // the same with one A♥ each: the first A♥ is still "the first A♥", the next player's answers the 2nd
    s = ready({
      n: 6, d: 3, dealer: 0, hands: { 0: 'BJ BJ BJ SJ SJ SJ', 1: 'AH', 2: 'AH', 4: 'AH' }, kitty: '2H',
      calls: [cl('AH', 1, 2), cl('AH', 1, 1)],
    });
    r = trick(s, { 0: 'BJ', 1: 'AH' });
    expect(friendEvents(r.events)).toEqual([{ type: 'friend', seat: 1, call: 1 }]);
    r = trick(r.s, { 0: 'BJ', 2: 'AH', 4: 'AH' });
    expect(friendEvents(r.events)).toEqual([{ type: 'friend', seat: 2, call: 0 }]);
    expect(r.s.friends).toEqual([1, 2]);
  });
});

describe('§10.2 consequences of the same-card default (14.12)', () => {
  it('§10.2 calls for the 1st and 3rd A♥ with three decks: a pair answers the 1st and only its first copy counts on, so the third A♥ played (by someone else) is only the 2nd occurrence and the 3rd-A♥ call is never answered', () => {
    let s = ready({
      n: 6, d: 3, dealer: 0, hands: { 0: 'BJ BJ BJ SJ SJ SJ', 1: 'AH AH', 3: 'AH' }, kitty: '2H',
      calls: [cl('AH', 1, 1), cl('AH', 1, 3)],
    });
    let r = trick(s, { 0: 'BJ BJ', 1: 'AH AH' });
    expect(friendEvents(r.events)).toEqual([{ type: 'friend', seat: 1, call: 0 }]);
    r = trick(r.s, { 0: 'SJ', 3: 'AH' });
    expect(friendEvents(r.events)).toEqual([]);
    const end = finish(r.s);
    expect(friendEvents(end.events)).toEqual([]);
    expect(end.s.calls.map((q) => q.friend)).toEqual([1, null]);
  });
});
