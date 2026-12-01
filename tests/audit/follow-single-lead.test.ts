// Rules audit probes: docs/rules.md sections 9.3 and 9.4 for a lead that is ONE
// unit (a single, a pair, a triple or wider set, a tractor, a longer tractor, a
// wide tractor). Every probe goes through the functions the app really uses:
// resolveLead (how round.play turns a lead into units), followRequirement and
// checkFollow (what round.play calls for a follow), and the round state machine
// itself (startRound … play) for table sizes 4 to 16.

import { describe, expect, it } from 'vitest';
import {
  buildDeck, bury, call, checkFollow, closeDeclarations, ctxOf, declare, defaultDecks, followRequirement, groupOf,
  kindOf, play, positionOf, resolveLead, someLegalFollow, startRound, tableMath, asSingleUnit, cardId,
} from '../../src/engine/index';
import type { Call, CardId, Ctx, Group, Kind, RoundState, Step, TableMath, Trump, Unit } from '../../src/engine/index';
import { c, ctx, dealAll, k } from '../helpers';

// ---------------------------------------------------------------------------
// Helpers

const OK = { ok: true };
const bad = (error: string) => ({ ok: false, error });
const tokens = (t: string) => t.trim().split(/\s+/).filter((s) => s !== '');

// The ids of `text` taken from `hand`, the next unused copy of each kind.
function pick(hand: readonly CardId[], text: string): CardId[] {
  const used = new Set<CardId>();
  return tokens(text).map((tok) => {
    const kind = k(tok);
    const id = hand.find((i) => kindOf(i) === kind && !used.has(i));
    if (id === undefined) throw new Error(`pick: ${tok} is not in the hand`);
    used.add(id);
    return id;
  });
}

// One lead and one follower's hand, parsed together so the ids are distinct,
// and checked to be possible with `decks` decks. The lead is resolved the way
// round.play resolves it and must be exactly one unit.
function scene(decks: number, x: Ctx, led: string, hand: string) {
  const nLed = tokens(led).length;
  const all = c(`${led} ${hand}`);
  for (const id of all) {
    if (id >= 54 * decks) throw new Error(`scene needs more than ${decks} decks: ${led} | ${hand}`);
  }
  const ledIds = all.slice(0, nLed);
  const handIds = all.slice(nLed);
  const r = resolveLead(ledIds, 0, [ledIds, handIds], x);
  if (!r.ok) throw new Error('lead refused: ' + r.error);
  if (r.failedThrow !== null || r.units.length !== 1) throw new Error('the lead is not one unit: ' + led);
  const units = r.units;
  return {
    units,
    hand: handIds,
    follow: (t: string) => checkFollow(units, handIds, pick(handIds, t), x),
    req: () => followRequirement(units, handIds, x),
    owed: () =>
      followRequirement(units, handIds, x).options.map((o) => [o.tractors.map((t) => [t.width, t.length]), o.sets]),
  };
}

const must = (s: Step): RoundState => {
  if (!s.ok) throw new Error(s.error);
  return s.state;
};

// F simple, valid, distinct calls (single 2S, 3S, …, first occurrence).
const simpleCalls = (math: TableMath): Call[] =>
  Array.from({ length: math.friends }, (_, i) => ({ kind: i, together: 1, occurrence: 1 }));

// A round in the playing phase, dealer to lead. Seats in `hands` hold exactly
// those cards of `keepOut` (their other cards are drawn from other groups);
// the other seats take the rest of `keepOut` first. The declarer shows
// `declareText` (cards from its own hand) and the window is closed. The dealer
// buries exactly the kitty it took, so its hand stays as dealt.
function readyRound(spec: {
  players: number;
  decks: number;
  levels: number[];
  dealer: number | null;
  declarer: number;
  declareText: string;
  trump: Trump;
  hands: Record<number, string>;
  keepOut: Group;
}): RoundState {
  const math = tableMath(spec.players, spec.decks);
  const level = spec.dealer === null ? spec.levels[0]! : spec.levels[spec.dealer]!;
  const x = ctx(level, spec.trump);
  const seats = Object.keys(spec.hands).map(Number);
  const all = c(seats.map((s) => spec.hands[s]).join(' '));
  for (const id of all) if (id >= math.totalCards) throw new Error('readyRound: not possible with these decks');
  const per = new Map<number, CardId[]>();
  let at = 0;
  for (const s of seats) {
    const n = tokens(spec.hands[s]!).length;
    per.set(s, all.slice(at, at + n));
    at += n;
  }
  const used = new Set(all);
  const rest = buildDeck(spec.decks).filter((id) => !used.has(id));
  const safe = rest.filter((id) => groupOf(kindOf(id), x) !== spec.keepOut);
  const unsafe = rest.filter((id) => groupOf(kindOf(id), x) === spec.keepOut);
  const hands: CardId[][] = Array.from({ length: spec.players }, () => []);
  for (const s of seats) {
    const h = per.get(s)!;
    if (h.length > math.hand) throw new Error('readyRound: hand too long');
    while (h.length < math.hand) {
      const id = safe.shift();
      if (id === undefined) throw new Error('readyRound: ran out of filler');
      h.push(id);
    }
    hands[s] = h;
  }
  for (let s = 0; s < spec.players; s++) {
    if (per.has(s)) continue;
    const h: CardId[] = [];
    while (h.length < math.hand) {
      const id = unsafe.length > 0 ? unsafe.shift()! : safe.shift();
      if (id === undefined) throw new Error('readyRound: ran out of cards');
      h.push(id);
    }
    hands[s] = h;
  }
  const kitty = [...unsafe, ...safe];
  if (kitty.length !== math.kitty) throw new Error(`readyRound: kitty ${kitty.length} != ${math.kitty}`);
  const stock: CardId[] = [];
  for (let t = 0; t < math.hand; t++) for (let s = 0; s < spec.players; s++) stock.push(hands[s]![t]!);
  let st = startRound({ math, levels: spec.levels, dealer: spec.dealer, deck: [...stock, ...kitty] });
  st = dealAll(st);
  st = must(declare(st, spec.declarer, pick(st.hands[spec.declarer]!, spec.declareText)));
  st = must(closeDeclarations(st));
  expect(st.trump).toBe(spec.trump);
  expect(st.level).toBe(level);
  st = must(bury(st, st.dealer!, st.kittyTaken));
  st = must(call(st, st.dealer!, simpleCalls(math)));
  return st;
}

// Every seat before `target` follows with the engine's own legal follow.
function followUntil(s: RoundState, target: number): RoundState {
  let st = s;
  while (st.turn !== target) {
    const seat = st.turn!;
    st = must(play(st, seat, someLegalFollow(st.trick!.units, st.hands[seat]!, ctxOf(st))));
  }
  return st;
}

const tryPlay = (s: RoundState, seat: number, text: string) => {
  const r = play(s, seat, pick(s.hands[seat]!, text));
  return r.ok ? OK : bad(r.error);
};

const x2 = ctx(2, 'S'); // level 2, trump spades: hearts, clubs and diamonds are plain (3..A)

// ---------------------------------------------------------------------------
// 9.3: how many cards and from where

describe('§9.3 how many cards and from where (one-unit leads)', () => {
  it('§9.3 each follower plays exactly C cards: single, pair, triple, tractor and wide-tractor leads', () => {
    const single = scene(2, x2, 'AH', '9H 8H 3D');
    expect(single.follow('9H')).toEqual(OK);
    expect(single.follow('9H 8H')).toEqual(bad('wrong-count'));
    expect(single.follow('')).toEqual(bad('wrong-count'));
    const pair = scene(2, x2, 'AH AH', '9H 8H 7H 3D');
    expect(pair.follow('9H 8H')).toEqual(OK);
    expect(pair.follow('9H')).toEqual(bad('wrong-count'));
    expect(pair.follow('9H 8H 7H')).toEqual(bad('wrong-count'));
    const triple = scene(3, x2, 'AH AH AH', '9H 8H 7H 6H 3D');
    expect(triple.follow('9H 8H 7H')).toEqual(OK);
    expect(triple.follow('9H 8H')).toEqual(bad('wrong-count'));
    expect(triple.follow('9H 8H 7H 6H')).toEqual(bad('wrong-count'));
    const tractor = scene(2, x2, 'AH AH KH KH QH QH', '9H 8H 7H 6H 5H 4H 3H 3D');
    expect(tractor.follow('9H 8H 7H 6H 5H 4H')).toEqual(OK);
    expect(tractor.follow('9H 8H 7H 6H 5H')).toEqual(bad('wrong-count'));
    expect(tractor.follow('9H 8H 7H 6H 5H 4H 3H')).toEqual(bad('wrong-count'));
    const wide = scene(3, x2, '3H 3H 3H 4H 4H 4H', '9H 8H 7H 6H 5H 10H JH 3D');
    expect(wide.follow('9H 8H 7H 6H 5H 10H')).toEqual(OK);
    expect(wide.follow('9H 8H 7H 6H 5H')).toEqual(bad('wrong-count'));
    expect(wide.follow('9H 8H 7H 6H 5H 10H JH')).toEqual(bad('wrong-count'));
  });

  it('§9.3 holding exactly C cards of the group: all of them must be played, structure does not matter', () => {
    const pair = scene(2, x2, 'AH AH', 'KH 3H 5C 6D');
    expect(pair.req()).toMatchObject({ playAll: true, count: 2 });
    expect(pair.follow('KH 3H')).toEqual(OK);
    expect(pair.follow('KH 5C')).toEqual(bad('must-play-all'));
    const tractor = scene(2, x2, 'AH AH KH KH', '3H 5H 7H 9H 4C BJ');
    expect(tractor.follow('3H 5H 7H 9H')).toEqual(OK);
    expect(tractor.follow('3H 5H 7H BJ')).toEqual(bad('must-play-all'));
    // Three decks: a led triple, holding a pair and one more card of the suit (exactly three).
    const triple = scene(3, x2, 'AH AH AH', '9H 9H 4H 3C 4C');
    expect(triple.follow('9H 9H 4H')).toEqual(OK);
    expect(triple.follow('9H 9H 3C')).toEqual(bad('must-play-all'));
  });

  it('§9.3 short in the group: every card of it, then any other cards, from any groups', () => {
    const t = scene(2, x2, 'AH AH KH KH QH QH', '9H 9H 8H 8H 3H 4C 5D BJ 2C');
    expect(t.req()).toMatchObject({ playAll: true, count: 6 });
    expect(t.follow('9H 9H 8H 8H 3H BJ')).toEqual(OK);
    expect(t.follow('9H 9H 8H 8H 3H 4C')).toEqual(OK);
    expect(t.follow('3H 8H 9H 8H 9H 2C')).toEqual(OK);
    expect(t.follow('9H 9H 8H 8H 4C 5D')).toEqual(bad('must-play-all'));
    // A wide tractor led; a short follower may break up its own triple freely.
    const w = scene(3, x2, '3H 3H 3H 4H 4H 4H', '9H 9H 9H 8H 2D 5C 6C');
    expect(w.follow('9H 9H 9H 8H 5C 6C')).toEqual(OK);
    expect(w.follow('9H 9H 9H 2D 5C 6C')).toEqual(bad('must-play-all'));
  });

  it('§9.3 void in the group: any C cards at all', () => {
    const v = scene(2, x2, 'AH AH KH KH', '3S 3S 4C 5D BJ 2C');
    expect(v.req()).toMatchObject({ playAll: true, inGroup: [] });
    expect(v.follow('3S 4C 5D BJ')).toEqual(OK);
    expect(v.follow('2C BJ 3S 3S')).toEqual(OK);
    expect(v.follow('4C 5D 3S')).toEqual(bad('wrong-count'));
    // Void in trump against a trump triple.
    const vt = scene(3, x2, 'BJ BJ BJ', '3H 3H 3H 4C');
    expect(vt.follow('3H 3H 4C')).toEqual(OK);
  });

  it('§9.3 more than C cards of the group: every card played must be of the group, even when the owed units are there', () => {
    const p = scene(2, x2, 'AH AH', '9H 9H 8H 3D');
    expect(p.follow('9H 9H')).toEqual(OK);
    expect(p.follow('9H 3D')).toEqual(bad('must-follow'));
    const t = scene(2, x2, 'AH AH KH KH', '3H 3H 4H 4H 9H BJ');
    expect(t.follow('3H 3H 4H 4H')).toEqual(OK);
    expect(t.follow('3H 3H 4H BJ')).toEqual(bad('must-follow'));
    // A trump lead: a plain card cannot stand in for a trump card.
    const tr = scene(2, x2, 'BJ BJ', '2H 2D 3S 9H');
    expect(tr.follow('2H 2D')).toEqual(OK);
    expect(tr.follow('2H 9H')).toEqual(bad('must-follow'));
  });

  it('§9.3 / §7.1 g is counted by group: a level card of the led plain suit is not one of its cards', () => {
    const x = ctx(9, 'S');
    const s = scene(2, x, 'AH AH', 'KH 9H 9H BJ 3C');
    expect(s.req()).toMatchObject({ playAll: true, inGroup: pick(s.hand, 'KH') });
    expect(s.follow('KH BJ')).toEqual(OK);
    expect(s.follow('KH 9H')).toEqual(OK);
    expect(s.follow('9H 9H')).toEqual(bad('must-play-all'));
  });

  it('§9.3 / §7.1 a trump lead: an off-suit level card is the follower\'s only trump and must be played', () => {
    const x = ctx(7, 'S');
    const s = scene(2, x, 'AS AS', '7H 3H 4H 5D');
    expect(s.req()).toMatchObject({ playAll: true, inGroup: pick(s.hand, '7H') });
    expect(s.follow('7H 3H')).toEqual(OK);
    expect(s.follow('3H 4H')).toEqual(bad('must-play-all'));
    // No-trump, level 5: the 5 of the led suit is trump, so the follower holds exactly C hearts.
    const nt = ctx(5, 'NT');
    const n = scene(2, nt, 'AH AH', '5H 5H KH QH 3C');
    expect(n.req()).toMatchObject({ playAll: true });
    expect(n.follow('KH QH')).toEqual(OK);
    expect(n.follow('5H 5H')).toEqual(bad('must-play-all'));
    // No-trump, level 2: a trump pair led, the follower's only trump is the big joker.
    const nt2 = ctx(2, 'NT');
    const j = scene(2, nt2, '2S 2S', 'BJ 3S 4H');
    expect(j.follow('BJ 3S')).toEqual(OK);
    expect(j.follow('3S 4H')).toEqual(bad('must-play-all'));
  });

  it('§9.3 nothing outside the hand, and no card twice', () => {
    const s = scene(2, x2, 'AH AH', '9H 8H 7H');
    expect(checkFollow(s.units, s.hand, [s.hand[0]!, s.hand[0]!], x2)).toEqual(bad('not-in-hand'));
    expect(checkFollow(s.units, s.hand, [s.hand[0]!, cardId(k('6H'), 0)], x2)).toEqual(bad('not-in-hand'));
  });
});

// ---------------------------------------------------------------------------
// 9.4 protection

describe('§9.4 protection', () => {
  it('§9.4 a pair lead cannot force a triple to be split', () => {
    const s = scene(3, x2, 'AH AH', '5H 5H 5H 9H 8H');
    expect(s.owed()).toEqual([[[], []]]);
    expect(s.follow('9H 8H')).toEqual(OK);
    expect(s.follow('5H 9H')).toEqual(OK);
    expect(s.follow('5H 5H')).toEqual(OK); // by choice
  });

  it('§9.4 a pair lead cannot force four of a kind to be split (four decks)', () => {
    const s = scene(4, x2, 'AH AH', '5H 5H 5H 5H 9H 8H');
    expect(s.owed()).toEqual([[[], []]]);
    expect(s.follow('9H 8H')).toEqual(OK);
    expect(s.follow('5H 8H')).toEqual(OK);
  });

  it('§9.4 a triple lead cannot force four of a kind to be split (four decks)', () => {
    const s = scene(4, x2, 'AH AH AH', '5H 5H 5H 5H 9H 8H');
    expect(s.owed()).toEqual([[[], []]]);
    expect(s.follow('9H 8H 5H')).toEqual(OK);
    expect(s.follow('5H 5H 9H')).toEqual(OK);
  });

  it('§9.4 AAKK never forces 333444 to be split when there are enough other cards (plain, level 2)', () => {
    const s = scene(3, x2, 'AH AH KH KH', '3H 3H 3H 4H 4H 4H 9H 8H 7H 6H');
    expect(s.owed()).toEqual([[[], []]]);
    expect(s.follow('9H 8H 7H 6H')).toEqual(OK);
    expect(s.follow('3H 9H 8H 7H')).toEqual(OK);
    expect(s.follow('3H 4H 9H 8H')).toEqual(OK);
    expect(s.follow('3H 3H 4H 4H')).toEqual(OK); // by choice
  });

  it('§9.4 AAKK never forces 333444 to be split: in trump, level 7, with off-suit level cards as the other cards', () => {
    const x = ctx(7, 'S');
    const s = scene(3, x, 'AS AS KS KS', '3S 3S 3S 4S 4S 4S 9S 8S 7H 7D');
    expect(s.owed()).toEqual([[[], []]]);
    expect(s.follow('9S 8S 7H 7D')).toEqual(OK);
    expect(s.follow('3S 4S 7H 7D')).toEqual(OK);
  });

  it('§9.4 a pair tractor cannot force a triple tractor that runs over the skipped level rank (level 4)', () => {
    const x = ctx(4, 'S');
    const s = scene(3, x, 'AH AH KH KH', '3H 3H 3H 5H 5H 5H 9H 8H 7H 4H');
    expect(s.req().inGroup).toHaveLength(9); // 4H is trump
    expect(s.owed()).toEqual([[[], []]]);
    expect(s.follow('9H 8H 7H 3H')).toEqual(OK);
  });

  it('§9.4 level A: a pair tractor cannot force a triple tractor of kings and the off-suit aces', () => {
    const x = ctx(14, 'H');
    const s = scene(3, x, 'QH QH JH JH', 'KH KH KH AS AS AS 9H 8H 3H');
    expect(s.owed()).toEqual([[[], []]]);
    expect(s.follow('9H 8H 3H KH')).toEqual(OK);
  });

  it('§9.4 a triple-wide tractor cannot force a four-wide tractor to be split (four decks)', () => {
    const s = scene(4, x2, '3H 3H 3H 4H 4H 4H', '9H 9H 9H 9H 10H 10H 10H 10H 5H 6H');
    expect(s.owed()).toEqual([[[], []]]);
    expect(s.follow('5H 6H 9H 9H 10H 10H')).toEqual(OK);
    expect(s.follow('5H 6H 9H 10H 9H 9H')).toEqual(OK);
  });

  it('§9.4 protected cards may be played by choice to meet what is owed', () => {
    const p = scene(3, x2, 'AH AH', '5H 5H 5H 9H 9H 3H');
    expect(p.owed()).toEqual([[[], [2]]]);
    expect(p.follow('5H 5H')).toEqual(OK);
    expect(p.follow('9H 9H')).toEqual(OK);
    expect(p.follow('5H 9H')).toEqual(bad('owes-structure'));
    // Four decks: owed the triple tractor 999 101010; 555 666 (protected quads) has the right shape.
    const w = scene(4, x2, 'KH KH KH QH QH QH', '5H 5H 5H 5H 6H 6H 6H 6H 9H 9H 9H 10H 10H 10H');
    expect(w.owed()).toEqual([[[[3, 2]], []]]);
    expect(w.follow('5H 5H 5H 6H 6H 6H')).toEqual(OK);
    expect(w.follow('9H 9H 9H 10H 10H 10H')).toEqual(OK);
    expect(w.follow('9H 9H 9H 10H 10H 5H')).toEqual(bad('owes-structure'));
    expect(w.follow('5H 5H 5H 9H 9H 9H')).toEqual(bad('owes-structure')); // two triples, not a tractor
  });

  it('§9.4 a protected triple between two forceable pairs breaks the run (trump, level 7, shared position)', () => {
    const x = ctx(7, 'S');
    // AS AS (11) and 7S 7S (13) are forceable pairs; 7H 7H 7H at 12 is protected.
    const s = scene(3, x, 'KS KS QS QS', 'AS AS 7H 7H 7H 7S 7S 3S');
    expect(s.owed()).toEqual([[[], [2, 2]]]);
    expect(s.follow('AS AS 7S 7S')).toEqual(OK);
    expect(s.follow('AS AS 7H 7H')).toEqual(OK);
    expect(s.follow('7H 7H 7H 3S')).toEqual(bad('owes-structure'));
    expect(s.follow('AS 7H 7S 3S')).toEqual(bad('owes-structure'));
  });
});

// ---------------------------------------------------------------------------
// 9.4 step 1: tractors

describe('§9.4 step 1: tractors', () => {
  it('§9.4 rules example: led 3♠3♠4♠4♠5♠5♠ holding A♠A♠K♠K♠ 9♠9♠ owes AAKK then the pair (spades plain)', () => {
    const x = ctx(2, 'H');
    const s = scene(2, x, '3S 3S 4S 4S 5S 5S', 'AS AS KS KS 9S 9S 6S');
    expect(s.owed()).toEqual([[[[2, 2]], [2]]]);
    expect(s.follow('AS AS KS KS 9S 9S')).toEqual(OK);
    expect(s.follow('AS AS KS KS 9S 6S')).toEqual(bad('owes-structure'));
    expect(s.follow('AS AS 9S 9S KS 6S')).toEqual(bad('owes-structure'));
  });

  it('§9.4 the same in trump spades (level 2): a single off-suit level card adds nothing', () => {
    const s = scene(2, x2, '3S 3S 4S 4S 5S 5S', 'AS AS KS KS 9S 9S 2H');
    expect(s.owed()).toEqual([[[[2, 2]], [2]]]);
    expect(s.follow('AS AS KS KS 9S 9S')).toEqual(OK);
    expect(s.follow('AS AS KS KS 9S 2H')).toEqual(bad('owes-structure'));
  });

  it('§9.4 level 2, trump spades: a pair of off-suit 2s extends K♠K♠A♠A♠ to a three-pair tractor', () => {
    const s = scene(2, x2, '3S 3S 4S 4S 5S 5S', 'AS AS KS KS 9S 9S 2H 2H');
    expect(s.owed()).toEqual([[[[2, 3]], []]]);
    expect(s.follow('KS KS AS AS 2H 2H')).toEqual(OK);
    expect(s.follow('AS AS KS KS 9S 9S')).toEqual(bad('owes-structure'));
    // The trump 2♠ sits above the off-suit 2s: A♠A♠ 2♠2♠ are not neighbours.
    const t = scene(2, x2, '3S 3S 4S 4S', 'AS AS 2S 2S 9S 8S');
    expect(t.owed()).toEqual([[[], [2, 2]]]);
    expect(t.follow('AS AS 2S 2S')).toEqual(OK);
    expect(t.follow('AS AS 9S 8S')).toEqual(bad('owes-structure'));
  });

  it('§9.4 rules example: led A♠A♠K♠K♠ holding 3♠3♠4♠4♠5♠5♠ owes a two-pair tractor, 3344 or 4455 (trump spades)', () => {
    const s = scene(2, x2, 'AS AS KS KS', '3S 3S 4S 4S 5S 5S');
    expect(s.owed()).toEqual([[[[2, 2]], []]]);
    expect(s.follow('3S 3S 4S 4S')).toEqual(OK);
    expect(s.follow('4S 4S 5S 5S')).toEqual(OK);
    expect(s.follow('3S 3S 5S 5S')).toEqual(bad('owes-structure'));
  });

  it('§8 / §9.4 level 4: 3♠3♠ 5♠5♠ are neighbours, so 3355 meets the owed tractor and 3366 does not', () => {
    const x = ctx(4, 'H');
    const s = scene(2, x, 'AS AS KS KS', '3S 3S 5S 5S 6S 6S 4S 4S');
    expect(s.req().inGroup).toHaveLength(6); // the 4♠s are trump
    expect(s.owed()).toEqual([[[[2, 2]], []]]);
    expect(s.follow('3S 3S 5S 5S')).toEqual(OK);
    expect(s.follow('5S 5S 6S 6S')).toEqual(OK);
    expect(s.follow('3S 3S 6S 6S')).toEqual(bad('owes-structure'));
  });

  it('§9.4 level 4: the level pair of the led suit is trump and cannot join or break a heart tractor', () => {
    const x = ctx(4, 'S');
    const s = scene(2, x, 'AH AH KH KH', '3H 3H 4H 4H 5H 5H 9H');
    expect(s.owed()).toEqual([[[[2, 2]], []]]);
    expect(s.follow('3H 3H 5H 5H')).toEqual(OK);
    expect(s.follow('3H 3H 5H 9H')).toEqual(bad('owes-structure'));
    expect(s.follow('3H 3H 4H 4H')).toEqual(bad('must-follow'));
  });

  it('§9.4 as long as possible, up to the number of sets owed: a four-pair run against a three-pair tractor', () => {
    const s = scene(2, x2, 'QH QH KH KH AH AH', '3H 3H 4H 4H 5H 5H 6H 6H 9H');
    expect(s.owed()).toEqual([[[[2, 3]], []]]);
    expect(s.follow('3H 3H 4H 4H 5H 5H')).toEqual(OK);
    expect(s.follow('4H 4H 5H 5H 6H 6H')).toEqual(OK);
    expect(s.follow('3H 3H 4H 4H 6H 6H')).toEqual(bad('owes-structure'));
    expect(s.follow('3H 3H 5H 5H 6H 6H')).toEqual(bad('owes-structure'));
  });

  it('§9.4 a run longer than the lead against a two-pair tractor: any two neighbouring pairs', () => {
    const s = scene(2, x2, 'AH AH KH KH', '3H 3H 4H 4H 5H 5H 6H 6H');
    expect(s.owed()).toEqual([[[[2, 2]], []]]);
    expect(s.follow('5H 5H 6H 6H')).toEqual(OK);
    expect(s.follow('4H 4H 5H 5H')).toEqual(OK);
    expect(s.follow('3H 3H 6H 6H')).toEqual(bad('owes-structure'));
  });

  it('§9.4 step 1 repeats while two or more sets are owed: two runs of two against a four-pair tractor', () => {
    const s = scene(2, x2, '10H 10H JH JH QH QH KH KH', '3H 3H 4H 4H 7H 7H 8H 8H AH AH');
    expect(s.owed()).toEqual([[[[2, 2], [2, 2]], []]]);
    expect(s.follow('3H 3H 4H 4H 7H 7H 8H 8H')).toEqual(OK);
    expect(s.follow('3H 3H 4H 4H 7H 7H AH AH')).toEqual(bad('owes-structure'));
  });

  it('§9.4 step 1 then step 2: a run of two and a lone pair against a three-pair tractor', () => {
    const s = scene(2, x2, 'QH QH KH KH AH AH', '3H 3H 4H 4H 9H 9H JH');
    expect(s.owed()).toEqual([[[[2, 2]], [2]]]);
    expect(s.follow('3H 3H 4H 4H 9H 9H')).toEqual(OK);
    expect(s.follow('3H 3H 4H 4H 9H JH')).toEqual(bad('owes-structure'));
    expect(s.follow('3H 3H 9H 9H 4H JH')).toEqual(bad('owes-structure'));
  });

  it('§9.4 step 1 then step 2: two runs of two against a three-pair tractor, the pair from either run', () => {
    const s = scene(2, x2, 'QH QH KH KH AH AH', '3H 3H 4H 4H 8H 8H 9H 9H');
    expect(s.owed()).toEqual([[[[2, 2]], [2]]]);
    expect(s.follow('3H 3H 4H 4H 9H 9H')).toEqual(OK);
    expect(s.follow('8H 8H 9H 9H 3H 3H')).toEqual(OK);
    expect(s.follow('3H 3H 8H 8H 4H 9H')).toEqual(bad('owes-structure'));
  });

  it('§9.4 runs of three and three against a five-pair tractor owe a three-pair and a two-pair tractor', () => {
    const s = scene(2, x2, '10H 10H JH JH QH QH KH KH AH AH', '3H 3H 4H 4H 5H 5H 7H 7H 8H 8H 9H 9H');
    expect(s.owed()).toEqual([[[[2, 3], [2, 2]], []]]);
    expect(s.follow('3H 3H 4H 4H 5H 5H 7H 7H 8H 8H')).toEqual(OK);
    expect(s.follow('3H 3H 4H 4H 5H 5H 8H 8H 9H 9H')).toEqual(OK);
    expect(s.follow('4H 4H 5H 5H 7H 7H 8H 8H 9H 9H')).toEqual(OK);
    expect(s.follow('3H 3H 4H 4H 5H 5H 7H 7H 9H 9H')).toEqual(bad('owes-structure'));
  });

  it('§9.4 trump, level 7: jokers continue a run above the trump level card', () => {
    const x = ctx(7, 'S');
    const s = scene(2, x, 'AS AS KS KS', '7S 7S SJ SJ BJ BJ 3S');
    expect(s.owed()).toEqual([[[[2, 2]], []]]);
    expect(s.follow('7S 7S SJ SJ')).toEqual(OK);
    expect(s.follow('SJ SJ BJ BJ')).toEqual(OK);
    expect(s.follow('7S 7S BJ BJ')).toEqual(bad('owes-structure'));
  });

  it('§9.4 level A, trump hearts: K♥ (11), an off-suit A (12), A♥ (13) and the small joker (14) make a run of four', () => {
    const x = ctx(14, 'H');
    const s = scene(2, x, 'QH QH JH JH 10H 10H', 'KH KH AC AC AH AH SJ SJ 3H');
    expect(s.owed()).toEqual([[[[2, 3]], []]]);
    expect(s.follow('KH KH AC AC AH AH')).toEqual(OK);
    expect(s.follow('AC AC AH AH SJ SJ')).toEqual(OK);
    expect(s.follow('KH KH AC AC SJ SJ')).toEqual(bad('owes-structure'));
    expect(s.follow('KH KH AH AH SJ SJ')).toEqual(bad('owes-structure'));
  });

  it('§8 / §9.4 two off-suit level pairs share a position: never a tractor, so two pairs are owed', () => {
    const x = ctx(7, 'S');
    const s = scene(2, x, 'AS AS KS KS', '7H 7H 7D 7D 3S 4S');
    expect(s.owed()).toEqual([[[], [2, 2]]]);
    // Against a three-pair tractor a level pair at either suit can sit in the middle of the run.
    const t = scene(3, x, 'KS KS QS QS JS JS', 'AS AS 7H 7H 7D 7D 7S 7S 3S');
    expect(t.owed()).toEqual([[[[2, 3]], []]]);
    expect(t.follow('AS AS 7H 7H 7S 7S')).toEqual(OK);
    expect(t.follow('AS AS 7D 7D 7S 7S')).toEqual(OK);
    expect(t.follow('AS AS 7H 7H 7D 7D')).toEqual(bad('owes-structure'));
  });

  it('§9.4 no-trump, level 5: level pairs of two suits share position 0, so a pair tractor led owes two pairs', () => {
    const nt = ctx(5, 'NT');
    const s = scene(2, nt, 'SJ SJ BJ BJ', '5S 5S 5H 5H 5C 5D');
    expect(s.owed()).toEqual([[[], [2, 2]]]);
    expect(s.follow('5S 5S 5H 5H')).toEqual(OK);
    expect(s.follow('5S 5S 5C 5D')).toEqual(bad('owes-structure'));
  });

  it('§9.4 no-trump, level 2: a level pair and the small jokers are a tractor; the big jokers are not next to the level cards', () => {
    const nt = ctx(2, 'NT');
    const s = scene(4, nt, '2S 2S SJ SJ', '2H 2H 2D 2D BJ BJ 2C');
    expect(s.owed()).toEqual([[[], [2, 2]]]);
    expect(s.follow('2H 2H BJ BJ')).toEqual(OK);
    expect(s.follow('2H 2D BJ BJ')).toEqual(bad('owes-structure'));
    const t = scene(4, nt, '2S 2S SJ SJ', '2H 2H SJ SJ BJ BJ 2C');
    expect(t.owed()).toEqual([[[[2, 2]], []]]);
    expect(t.follow('2H 2H SJ SJ')).toEqual(OK);
    expect(t.follow('SJ SJ BJ BJ')).toEqual(OK);
    expect(t.follow('2H 2H BJ BJ')).toEqual(bad('owes-structure'));
  });

  it('§9.4 no-trump, level A: a three-pair tractor led (A A, SJ SJ, BJ BJ) owes the whole trump run', () => {
    const nt = ctx(14, 'NT');
    const s = scene(4, nt, 'AS AS SJ SJ BJ BJ', 'AH AH SJ SJ BJ BJ AC AD');
    expect(s.owed()).toEqual([[[[2, 3]], []]]);
    expect(s.follow('AH AH SJ SJ BJ BJ')).toEqual(OK);
    expect(s.follow('AH AC SJ SJ BJ BJ')).toEqual(bad('owes-structure'));
  });

  it('§9.4 positions do not wrap: level A, plain hearts 2..K, K♥K♥ and 2♥2♥ are not neighbours', () => {
    const x = ctx(14, 'S');
    const s = scene(2, x, 'QH QH JH JH', 'KH KH 2H 2H 3H 3H 9H');
    // 2H 2H 3H 3H is the only run.
    expect(s.owed()).toEqual([[[[2, 2]], []]]);
    expect(s.follow('2H 2H 3H 3H')).toEqual(OK);
    expect(s.follow('KH KH 2H 2H')).toEqual(bad('owes-structure'));
  });
});

// ---------------------------------------------------------------------------
// 9.4 step 1 with wide tractors (three or more decks)

describe('§9.4 wide tractors (333444 and wider)', () => {
  it('§9.4 a triple tractor led owes a forceable triple tractor', () => {
    const s = scene(3, x2, '3H 3H 3H 4H 4H 4H', '9H 9H 9H 10H 10H 10H JH JH QH QH');
    expect(s.owed()).toEqual([[[[3, 2]], []]]);
    expect(s.follow('9H 9H 9H 10H 10H 10H')).toEqual(OK);
    expect(s.follow('9H 9H JH JH QH QH')).toEqual(bad('owes-structure'));
  });

  it('§9.4 a triple tractor led over the skipped level rank (level 4): 333 555 is a tractor', () => {
    const x = ctx(4, 'S');
    const s = scene(3, x, 'AH AH AH KH KH KH', '3H 3H 3H 5H 5H 5H 9H');
    expect(s.owed()).toEqual([[[[3, 2]], []]]);
    expect(s.follow('3H 3H 3H 5H 5H 5H')).toEqual(OK);
    expect(s.follow('3H 3H 3H 5H 5H 9H')).toEqual(bad('owes-structure'));
  });

  it('§9.4 two triples that are not neighbours: two triples owed (step 2), not a tractor', () => {
    const s = scene(3, x2, 'AH AH AH KH KH KH', '9H 9H 9H JH JH JH QH QH QH');
    // JJJ QQQ is the run; 999 cannot stand in for it.
    expect(s.owed()).toEqual([[[[3, 2]], []]]);
    expect(s.follow('JH JH JH QH QH QH')).toEqual(OK);
    expect(s.follow('9H 9H 9H JH JH JH')).toEqual(bad('owes-structure'));
    const t = scene(3, x2, 'AH AH AH KH KH KH', '3H 3H 3H 7H 7H 7H 9H');
    expect(t.owed()).toEqual([[[], [3, 3]]]);
    expect(t.follow('3H 3H 3H 7H 7H 7H')).toEqual(OK);
    expect(t.follow('3H 3H 3H 7H 7H 9H')).toEqual(bad('owes-structure'));
  });

  it('§9.4 triples on both sides of a pair: two triples owed, the pair is not needed', () => {
    const s = scene(3, x2, 'AH AH AH KH KH KH', '5H 5H 5H 6H 6H 7H 7H 7H');
    expect(s.owed()).toEqual([[[], [3, 3]]]);
    expect(s.follow('5H 5H 5H 7H 7H 7H')).toEqual(OK);
    expect(s.follow('5H 5H 5H 6H 6H 7H')).toEqual(bad('owes-structure'));
  });

  it('§9.4 a three-triple tractor led, runs of two and two: a two-triple tractor and a triple', () => {
    const s = scene(3, x2, '3H 3H 3H 4H 4H 4H 5H 5H 5H', '8H 8H 8H 9H 9H 9H JH JH JH QH QH QH');
    expect(s.owed()).toEqual([[[[3, 2]], [3]]]);
    expect(s.follow('8H 8H 8H 9H 9H 9H JH JH JH')).toEqual(OK);
    expect(s.follow('8H 8H 8H JH JH JH QH QH QH')).toEqual(OK);
    expect(s.follow('8H 8H 8H 9H 9H 9H JH JH QH')).toEqual(bad('owes-structure'));
  });

  it('§9.4 trump, level 7: a triple tractor of A♠, an off-suit 7 and 7♠ through the shared position', () => {
    const x = ctx(7, 'S');
    const s = scene(3, x, '3S 3S 3S 4S 4S 4S', 'AS AS AS 7H 7H 7H 7S 7S 7S 9S');
    expect(s.owed()).toEqual([[[[3, 2]], []]]);
    expect(s.follow('AS AS AS 7H 7H 7H')).toEqual(OK);
    expect(s.follow('7H 7H 7H 7S 7S 7S')).toEqual(OK);
    expect(s.follow('AS AS AS 7S 7S 7S')).toEqual(bad('owes-structure'));
  });

  it('§9.4 trump, level 7: two off-suit level triples share a position, so they are two triples', () => {
    const x = ctx(7, 'S');
    const s = scene(3, x, '3S 3S 3S 4S 4S 4S', '7H 7H 7H 7D 7D 7D 9S');
    expect(s.owed()).toEqual([[[], [3, 3]]]);
    expect(s.follow('7H 7H 7H 7D 7D 7D')).toEqual(OK);
    expect(s.follow('7H 7H 7H 7D 7D 9S')).toEqual(bad('owes-structure'));
  });

  it('§9.4 four decks: a quad tractor led owes a forceable quad tractor, and quads that are not neighbours as quads', () => {
    const s = scene(4, x2, 'AH AH AH AH KH KH KH KH', '3H 3H 3H 3H 4H 4H 4H 4H 9H');
    expect(s.owed()).toEqual([[[[4, 2]], []]]);
    const t = scene(4, x2, 'AH AH AH AH KH KH KH KH', '3H 3H 3H 3H 6H 6H 6H 6H 9H');
    expect(t.owed()).toEqual([[[], [4, 4]]]);
    expect(t.follow('3H 3H 3H 3H 6H 6H 6H 6H')).toEqual(OK);
    expect(t.follow('3H 3H 3H 3H 6H 6H 6H 9H')).toEqual(bad('owes-structure'));
  });
});

// ---------------------------------------------------------------------------
// 9.4 steps 2-4

describe('§9.4 steps 2 to 4: sets, narrower sets, anything', () => {
  it('§9.4 step 2: a led triple owes an exact triple; a pair beside it is not owed', () => {
    const s = scene(3, x2, 'AH AH AH', '9H 9H 9H 8H 8H 7H');
    expect(s.owed()).toEqual([[[], [3]]]);
    expect(s.follow('9H 9H 9H')).toEqual(OK);
    expect(s.follow('8H 8H 7H')).toEqual(bad('owes-structure'));
    // Two exact triples: one of them.
    const t = scene(3, x2, 'AH AH AH', '9H 9H 9H 8H 8H 8H 7H');
    expect(t.owed()).toEqual([[[], [3]]]);
    expect(t.follow('8H 8H 8H')).toEqual(OK);
    expect(t.follow('9H 9H 8H')).toEqual(bad('owes-structure'));
  });

  it('§9.4 rules example: led a triple, holding 9 9, 8, 6: owes a pair plus one card (trump and no-trump too)', () => {
    const s = scene(3, x2, 'AH AH AH', '9H 9H 8H 6H');
    expect(s.owed()).toEqual([[[], [2]]]);
    expect(s.follow('9H 9H 8H')).toEqual(OK);
    expect(s.follow('9H 8H 6H')).toEqual(bad('owes-structure'));
    const nt = ctx(2, 'NT');
    const n = scene(3, nt, 'BJ BJ BJ', '2H 2H 2S SJ');
    expect(n.owed()).toEqual([[[], [2]]]);
    expect(n.follow('2H 2H 2S')).toEqual(OK);
    expect(n.follow('2H 2H SJ')).toEqual(OK);
    expect(n.follow('2H 2S SJ')).toEqual(bad('owes-structure'));
    const x7 = ctx(7, 'S');
    const t = scene(3, x7, 'BJ BJ BJ', '7H 7H 7D 7C 3S');
    expect(t.owed()).toEqual([[[], [2]]]);
    expect(t.follow('7H 7H 3S')).toEqual(OK);
    expect(t.follow('7H 7D 7C')).toEqual(bad('owes-structure'));
  });

  it('§9.4 step 3: a led triple with two exact pairs owes one pair (either) and one card', () => {
    const s = scene(3, x2, 'AH AH AH', '9H 9H 8H 8H 6H');
    expect(s.owed()).toEqual([[[], [2]]]);
    expect(s.follow('9H 9H 8H')).toEqual(OK);
    expect(s.follow('8H 8H 6H')).toEqual(OK);
    expect(s.follow('9H 8H 6H')).toEqual(bad('owes-structure'));
  });

  it('§9.4 step 3: a led triple does not force a pair out of four of a kind (four decks)', () => {
    const s = scene(4, x2, 'AH AH AH', '9H 9H 9H 9H 8H 8H 3H');
    expect(s.owed()).toEqual([[[], [2]]]); // only 8 8
    expect(s.follow('8H 8H 3H')).toEqual(OK);
    expect(s.follow('9H 9H 3H')).toEqual(OK); // a protected pair, by choice
    expect(s.follow('9H 8H 3H')).toEqual(bad('owes-structure'));
  });

  it('§9.4 step 3: a triple tractor led with no triples owes three pairs, never a pair tractor (§14 item 8)', () => {
    const s = scene(3, x2, 'AH AH AH KH KH KH', '3H 3H 4H 4H 5H 5H 9H 9H 7H');
    expect(s.owed()).toEqual([[[], [2, 2, 2]]]);
    expect(s.follow('3H 3H 9H 9H 5H 5H')).toEqual(OK);
    expect(s.follow('3H 3H 4H 4H 5H 7H')).toEqual(bad('owes-structure'));
  });

  it('§9.4 steps 2 and 3: a triple tractor led, one triple and two pairs held: the triple and one pair', () => {
    const s = scene(3, x2, '3H 3H 3H 4H 4H 4H', '9H 9H 9H 10H 10H JH JH 5H');
    expect(s.owed()).toEqual([[[], [3, 2]]]);
    expect(s.follow('9H 9H 9H 10H 10H 5H')).toEqual(OK);
    expect(s.follow('9H 9H 9H JH JH 5H')).toEqual(OK);
    expect(s.follow('9H 9H 9H 10H JH 5H')).toEqual(bad('owes-structure'));
  });

  it('§9.4 step 3 with four decks: a led quad, three pairs held: two pairs', () => {
    const s = scene(4, x2, 'AH AH AH AH', '6H 6H 5H 5H 4H 4H 3H');
    expect(s.owed()).toEqual([[[], [2, 2]]]);
    expect(s.follow('6H 6H 5H 5H')).toEqual(OK);
    expect(s.follow('6H 6H 4H 4H')).toEqual(OK);
    expect(s.follow('6H 6H 5H 4H')).toEqual(bad('owes-structure'));
  });

  it('§9.4 step 3: a led quad, two triples held: one triple, and the other is not split for the last card', () => {
    const s = scene(4, x2, 'AH AH AH AH', '7H 7H 7H 6H 6H 6H 3H');
    expect(s.owed()).toEqual([[[], [3]]]);
    expect(s.follow('7H 7H 7H 6H')).toEqual(OK);
    expect(s.follow('6H 6H 6H 3H')).toEqual(OK);
    expect(s.follow('7H 7H 6H 6H')).toEqual(bad('owes-structure'));
  });

  it('§9.4 step 3: a quad tractor led (four decks), two triples and a pair held: triple, triple, pair', () => {
    const s = scene(4, x2, 'AH AH AH AH KH KH KH KH', '7H 7H 7H 8H 8H 8H 5H 5H 3H');
    expect(s.owed()).toEqual([[[], [3, 3, 2]]]);
    expect(s.follow('7H 7H 7H 8H 8H 8H 5H 5H')).toEqual(OK);
    expect(s.follow('7H 7H 7H 8H 8H 5H 5H 3H')).toEqual(bad('owes-structure'));
  });

  it('§9.4 rules example (five decks): led five of a kind, holding 7 7 7, 8 8 8, J, 4: one triple and two free cards', () => {
    const s = scene(5, x2, 'AH AH AH AH AH', '7H 7H 7H 8H 8H 8H JH 4H');
    expect(s.owed()).toEqual([[[], [3]]]);
    expect(s.follow('7H 7H 7H JH 4H')).toEqual(OK);
    expect(s.follow('8H 8H 8H JH 7H')).toEqual(OK);
    expect(s.follow('7H 7H 8H 8H JH')).toEqual(bad('owes-structure'));
  });

  it('§9.4 step 3 (five decks): a triple then a pair that fits', () => {
    const s = scene(5, x2, 'AH AH AH AH AH', '7H 7H 7H 8H 8H 4H 3H');
    expect(s.owed()).toEqual([[[], [3, 2]]]);
    expect(s.follow('7H 7H 7H 8H 8H')).toEqual(OK);
    expect(s.follow('7H 7H 7H 8H 4H')).toEqual(bad('owes-structure'));
  });

  it('§9.4 step 3 (five decks): exactly four copies is a forceable set of size four', () => {
    const s = scene(5, x2, 'AH AH AH AH AH', '8H 8H 8H 8H 9H 9H 9H 3H');
    expect(s.owed()).toEqual([[[], [4]]]);
    expect(s.follow('8H 8H 8H 8H 9H')).toEqual(OK);
    expect(s.follow('8H 8H 8H 8H 3H')).toEqual(OK);
    expect(s.follow('9H 9H 9H 8H 8H')).toEqual(bad('owes-structure'));
  });

  it('§9.4 step 3 (six decks): a six-wide set led; a quad is owed, the triple does not fit and is not split', () => {
    const s = scene(6, x2, 'AH AH AH AH AH AH', '4H 4H 4H 4H 3H 3H 3H 9H');
    expect(s.owed()).toEqual([[[], [4]]]);
    expect(s.follow('4H 4H 4H 4H 3H 9H')).toEqual(OK);
    expect(s.follow('4H 4H 4H 4H 3H 3H')).toEqual(OK);
    expect(s.follow('4H 4H 4H 3H 3H 3H')).toEqual(bad('owes-structure'));
  });

  it('§9.4 step 4: once the owed units are in, the rest may be any cards of the group (protected ones included)', () => {
    const s = scene(3, x2, 'AH AH KH KH QH QH', '3H 3H 4H 4H 9H 9H 9H 6H');
    expect(s.owed()).toEqual([[[[2, 2]], []]]);
    expect(s.follow('3H 3H 4H 4H 9H 6H')).toEqual(OK);
    expect(s.follow('3H 3H 4H 4H 9H 9H')).toEqual(OK);
    expect(s.follow('3H 3H 9H 9H 9H 6H')).toEqual(bad('owes-structure'));
  });

  it('§9.4 a led single owes nothing beyond one card of the group, in every group kind', () => {
    for (const [x, led, hand, good, wrong] of [
      [x2, 'AH', '3H 3H 4H 9C', '3H', '9C'],
      [ctx(7, 'S'), 'BJ', '7H 7H 3S 9C', '7H', '9C'],
      [ctx(2, 'NT'), '2S', '2H SJ 3S', '2H', '3S'],
    ] as const) {
      const s = scene(2, x, led, hand);
      expect(s.owed()).toEqual([[[], []]]);
      expect(s.follow(good)).toEqual(OK);
      expect(s.follow(wrong)).toEqual(bad('must-follow'));
    }
  });
});

// ---------------------------------------------------------------------------
// 9.4 "Choices": against one led unit the choice makes no difference, so there
// is one way of owing; checked against an independent brute force of every play.

type Pile = { kind: Kind; pos: number; count: number };

// Every bag of owed shapes the steps of 9.4 can produce for one led unit, all choices explored.
function ownBags(n: number, len: number, piles: readonly Pile[]): string[] {
  const out = new Set<string>();
  const free = (used: ReadonlySet<Kind>, s: number) => piles.filter((p) => !used.has(p.kind) && p.count === s);
  const step3 = (used: ReadonlySet<Kind>, cards: number, tr: number[], sets: number[]): void => {
    for (let s = Math.min(n - 1, cards); s >= 2; s--) {
      const f = free(used, s);
      if (f.length > 0) {
        for (const p of f) step3(new Set([...used, p.kind]), cards - s, tr, [...sets, s]);
        return;
      }
    }
    out.add(JSON.stringify([[...tr].sort((a, b) => b - a), [...sets].sort((a, b) => b - a)]));
  };
  const step2 = (used: ReadonlySet<Kind>, owed: number, tr: number[], sets: number[]): void => {
    if (n >= 2 && owed > 0) {
      const f = free(used, n);
      if (f.length > 0) {
        for (const p of f) step2(new Set([...used, p.kind]), owed - 1, tr, [...sets, n]);
        return;
      }
    }
    step3(used, owed * n, tr, sets);
  };
  const step1 = (used: ReadonlySet<Kind>, owed: number, tr: number[]): void => {
    if (n >= 2 && owed >= 2) {
      const f = free(used, n);
      const chains: Pile[][] = [];
      const extend = (ch: Pile[]) => {
        for (const p of f) {
          if (p.pos === ch[ch.length - 1]!.pos - 1) {
            const longer = [...ch, p];
            chains.push(longer);
            extend(longer);
          }
        }
      };
      for (const p of f) extend([p]);
      if (chains.length > 0) {
        const l = Math.min(owed, Math.max(...chains.map((ch) => ch.length)));
        for (const ch of chains.filter((h) => h.length === l)) step1(new Set([...used, ...ch.map((p) => p.kind)]), owed - l, [...tr, l]);
        return;
      }
    }
    step2(used, owed, tr, []);
  };
  step1(new Set(), len, []);
  return [...out];
}

// Whether a multiset of cards (kind -> count, all in one group) contains disjoint units of these shapes.
function ownContains(counts: Map<Kind, number>, x: Ctx, n: number, tractors: number[], sets: number[]): boolean {
  const reqs: [number, number][] = [...tractors.map((l) => [n, l] as [number, number]), ...sets.map((w) => [w, 1] as [number, number])];
  const go = (r: number): boolean => {
    if (r === reqs.length) return true;
    const [w, l] = reqs[r]!;
    const kinds = [...counts.keys()];
    const chains: Kind[][] = [];
    const extend = (ch: Kind[]) => {
      if (ch.length === l) {
        chains.push(ch);
        return;
      }
      const last = ch[ch.length - 1]!;
      for (const kk of kinds) if (counts.get(kk)! >= w && positionOf(kk, x) === positionOf(last, x) - 1) extend([...ch, kk]);
    };
    for (const kk of kinds) if (counts.get(kk)! >= w) extend([kk]);
    for (const ch of chains) {
      for (const kk of ch) counts.set(kk, counts.get(kk)! - w);
      const found = go(r + 1);
      for (const kk of ch) counts.set(kk, counts.get(kk)! + w);
      if (found) return true;
    }
    return false;
  };
  return go(0);
}

function seeded(seed: number): () => number {
  let s = seed;
  return () => (s = (s * 16807) % 2147483647) / 2147483647;
}

const RANDOM_SETUPS: readonly { x: Ctx; group: Group }[] = [
  { x: ctx(2, 'S'), group: 'H' },
  { x: ctx(2, 'S'), group: 'T' },
  { x: ctx(14, 'D'), group: 'H' },
  { x: ctx(14, 'H'), group: 'T' },
  { x: ctx(2, 'NT'), group: 'T' },
  { x: ctx(14, 'NT'), group: 'T' },
  { x: ctx(5, 'NT'), group: 'S' },
  { x: ctx(7, 'C'), group: 'T' },
  { x: ctx(4, 'D'), group: 'S' },
];

describe('§9.4 choices against one led unit, against an independent brute force', () => {
  it('§9.4 one led unit: exactly one way of owing, and checkFollow accepts exactly the plays that contain it', () => {
    const rng = seeded(20261128);
    let scenarios = 0;
    let plays = 0;
    let legalPlays = 0;
    let withTractor = 0;
    for (let i = 0; scenarios < 400 && i < 200000; i++) {
      const { x, group } = RANDOM_SETUPS[i % RANDOM_SETUPS.length]!;
      const decks = 2 + Math.floor(rng() * 5); // 2..6
      const kinds: Kind[] = [];
      for (let kk = 0; kk < 54; kk++) if (groupOf(kk, x) === group) kinds.push(kk);
      kinds.sort((a, b) => positionOf(a, x) - positionOf(b, x) || a - b);
      // A led unit: width 1..decks, length 1..3 (one kind per position).
      const width = 1 + Math.floor(rng() * Math.min(decks, 5));
      const length = width === 1 ? 1 : 1 + Math.floor(rng() * 3);
      const start = Math.floor(rng() * kinds.length);
      const ledKinds = kinds.slice(start, start + length);
      const ledCards = ledKinds.flatMap((kk) => Array.from({ length: width }, (_, d) => cardId(kk, d)));
      const u = asSingleUnit(ledCards, x);
      if (!u || u.length !== length || u.width !== width) continue;
      const cCount = width * length;
      if (cCount > 9) continue;
      // The follower: a stretch of kinds of the group, each held 0..(decks - copies led).
      const hs = Math.floor(rng() * Math.max(1, kinds.length - 7));
      const handCounts = new Map<Kind, number>();
      const hand: CardId[] = [];
      for (const kk of kinds.slice(hs, hs + 7)) {
        const ledCopies = ledKinds.includes(kk) ? width : 0;
        const max = decks - ledCopies;
        const n = Math.floor(rng() * (max + 1));
        if (n > 0) handCounts.set(kk, n);
        for (let d = 0; d < n; d++) hand.push(cardId(kk, ledCopies + d));
      }
      if (hand.length <= cCount || hand.length > 14) continue;
      // Through resolveLead, as round.play does.
      const lead = resolveLead(ledCards, 0, [ledCards, hand], x);
      if (!lead.ok || lead.units.length !== 1) throw new Error('not one unit');
      const units: Unit[] = lead.units;
      const req = followRequirement(units, hand, x);
      const piles: Pile[] = [...handCounts].map(([kind, count]) => ({ kind, pos: positionOf(kind, x), count }));
      const mine = ownBags(width, length, piles);
      expect(mine).toHaveLength(1); // the document's claim: one way for one led unit
      const got = req.options.map((o) => JSON.stringify([o.tractors.map((t) => t.length).sort((a, b) => b - a), [...o.sets].sort((a, b) => b - a)]));
      expect(req.options.every((o) => o.tractors.every((t) => t.width === width))).toBe(true);
      expect(got).toEqual(mine);
      const [tr, sets] = JSON.parse(mine[0]!) as [number[], number[]];
      if (tr.length > 0) withTractor++;
      // Every play of C cards from the group.
      const entries = [...handCounts];
      const rec = (idx: number, left: number, chosen: number[]): void => {
        if (idx === entries.length) {
          if (left !== 0) return;
          const counts = new Map<Kind, number>();
          const ids: CardId[] = [];
          entries.forEach(([kind], j) => {
            if (chosen[j]! > 0) counts.set(kind, chosen[j]!);
            const ofKind = hand.filter((id) => kindOf(id) === kind);
            ids.push(...ofKind.slice(0, chosen[j]!));
          });
          const legal = ownContains(counts, x, width, tr, sets);
          const r = checkFollow(units, hand, ids, x);
          expect(r, `ctx ${JSON.stringify(x)} led ${width}x${length} hand ${JSON.stringify(entries)} play ${JSON.stringify([...counts])}`).toEqual(
            legal ? OK : bad('owes-structure'),
          );
          plays++;
          if (legal) legalPlays++;
          return;
        }
        const [, have] = entries[idx]!;
        for (let n = 0; n <= Math.min(have, left); n++) rec(idx + 1, left - n, [...chosen, n]);
      };
      rec(0, cCount, []);
      scenarios++;
    }
    expect(scenarios).toBe(400);
    expect(withTractor).toBeGreaterThan(20);
    expect(legalPlays).toBeGreaterThan(100);
    expect(plays - legalPlays).toBeGreaterThan(100);
  }, 60000);
});

// ---------------------------------------------------------------------------
// Through the round state machine: every table size, first and later rounds,
// seat wrap-around, levels 2 and A, no-trump, a failed throw's forced unit.

const LEVEL_FOR = [2, 14, 6, 11]; // none of 3 4 5 7 8 9 10 Q K, which the hands use
const SPADE_OF: Record<number, string> = { 2: '2S', 14: 'AS', 6: '6S', 11: 'JS' };

describe('§9.3 / §9.4 through round.play, every table size', () => {
  for (let players = 4; players <= 16; players++) {
    const decks = defaultDecks(players);
    it(`§9.3 §9.4 ${players} players, ${decks} decks, a later round: the dealer in the last seat leads Q♥Q♥K♥K♥; seat 0 (wrap-around) and the last follower`, () => {
      const level = LEVEL_FOR[players % 4]!;
      const dealer = players - 1;
      const last = players - 2;
      const levels = Array.from({ length: players }, (_, s) => (s === dealer ? level : 2 + (s % 5)));
      const lastHearts = decks >= 3 ? '7H 7H 7H 8H 8H 8H 9H 10H' : '7H 7H 8H 8H 10H';
      const s0 = readyRound({
        players, decks, levels, dealer, declarer: dealer, declareText: SPADE_OF[level]!, trump: 'S',
        hands: { [dealer]: `QH QH KH KH ${SPADE_OF[level]}`, 0: '3H 3H 4H 4H 5H 5H 9H', [last]: lastHearts },
        keepOut: 'H',
      });
      expect(s0.turn).toBe(dealer);
      const led = must(play(s0, dealer, pick(s0.hands[dealer]!, 'QH QH KH KH')));
      expect(led.trick!.units.map((u) => [u.width, u.length])).toEqual([[2, 2]]);
      expect(led.turn).toBe(0);
      // Only seat 0 may play now.
      expect(play(led, 1, [led.hands[1]![0]!])).toEqual({ ok: false, error: 'not-your-turn' });
      const x = ctxOf(led);
      const other0 = led.hands[0]!.filter((id) => groupOf(kindOf(id), x) !== 'H')[0]!;
      expect(tryPlay(led, 0, '3H 3H 5H 5H')).toEqual(bad('owes-structure'));
      expect(tryPlay(led, 0, '3H 3H 4H 9H')).toEqual(bad('owes-structure'));
      expect(tryPlay(led, 0, '4H 4H 5H')).toEqual(bad('wrong-count'));
      expect(play(led, 0, [...pick(led.hands[0]!, '3H 3H 4H'), other0])).toEqual({ ok: false, error: 'must-follow' });
      expect(tryPlay(led, 0, '3H 3H 4H 4H')).toEqual(OK);
      const after0 = must(play(led, 0, pick(led.hands[0]!, '4H 4H 5H 5H')));
      const atLast = followUntil(after0, last);
      if (decks >= 3) {
        // 777 888 is protected against a pair tractor: nothing is owed.
        expect(tryPlay(atLast, last, '9H 10H 7H 8H')).toEqual(OK);
        expect(tryPlay(atLast, last, '7H 7H 8H 8H')).toEqual(OK);
      } else {
        expect(tryPlay(atLast, last, '7H 7H 8H 10H')).toEqual(bad('owes-structure'));
        expect(tryPlay(atLast, last, '7H 7H 8H 8H')).toEqual(OK);
      }
      const done = must(play(atLast, last, pick(atLast.hands[last]!, decks >= 3 ? '9H 10H 7H 8H' : '7H 7H 8H 8H')));
      expect(done.trick).toBeNull();
      expect(done.lastTrick!.plays.map((p) => p.seat)).toEqual(Array.from({ length: players }, (_, i) => (dealer + i) % players));
    });

    it(`§9.3 §9.4 ${players} players, ${decks} decks, the first round: the declarer leads A♣A♣ (trump diamonds, level 2)`, () => {
      const declarer = players % 3;
      const f1 = (declarer + 1) % players;
      const f2 = (declarer + 2) % players;
      const f2Clubs = decks >= 3 ? '6C 6C 6C 9C 8C' : '6C 6C 7C 7C 3C';
      const s0 = readyRound({
        players, decks, levels: Array.from({ length: players }, () => 2), dealer: null, declarer, declareText: '2D', trump: 'D',
        hands: { [declarer]: 'AC AC 2D', [f1]: '5C 5C 9C 8C', [f2]: f2Clubs },
        keepOut: 'C',
      });
      expect(s0.dealer).toBe(declarer);
      expect(s0.turn).toBe(declarer);
      const led = must(play(s0, declarer, pick(s0.hands[declarer]!, 'AC AC')));
      expect(tryPlay(led, f1, '9C 8C')).toEqual(bad('owes-structure'));
      expect(tryPlay(led, f1, '5C 9C')).toEqual(bad('owes-structure'));
      expect(tryPlay(led, f1, '5C 5C')).toEqual(OK);
      const s1 = must(play(led, f1, pick(led.hands[f1]!, '5C 5C')));
      if (decks >= 3) {
        expect(tryPlay(s1, f2, '9C 8C')).toEqual(OK); // a pair never splits the triple
        expect(tryPlay(s1, f2, '6C 9C')).toEqual(OK);
      } else {
        expect(tryPlay(s1, f2, '6C 7C')).toEqual(bad('owes-structure'));
        expect(tryPlay(s1, f2, '7C 7C')).toEqual(OK);
      }
    });
  }

  it('§9.3 / §9.4 no-trump first round (six players, three decks): a joker pair led, level pairs and singles in trump', () => {
    const s0 = readyRound({
      players: 6, decks: 3, levels: [2, 2, 2, 2, 2, 2], dealer: null, declarer: 4, declareText: 'BJ BJ', trump: 'NT',
      hands: { 4: 'BJ BJ 3S', 5: '2H 2H 2S SJ 2C', 0: '2D SJ' },
      keepOut: 'T',
    });
    expect(s0.dealer).toBe(4);
    const led = must(play(s0, 4, pick(s0.hands[4]!, 'BJ BJ')));
    expect(tryPlay(led, 5, '2S 2C')).toEqual(bad('owes-structure'));
    expect(tryPlay(led, 5, '2S SJ')).toEqual(bad('owes-structure'));
    expect(tryPlay(led, 5, '2H 2H')).toEqual(OK);
    const s1 = must(play(led, 5, pick(led.hands[5]!, '2H 2H')));
    // Seat 0 (wrap-around) holds exactly two trump cards: both must be played.
    const x = ctxOf(s1);
    const plain0 = s1.hands[0]!.filter((id) => groupOf(kindOf(id), x) !== 'T')[0]!;
    expect(play(s1, 0, [pick(s1.hands[0]!, '2D')[0]!, plain0])).toEqual({ ok: false, error: 'must-play-all' });
    expect(tryPlay(s1, 0, '2D SJ')).toEqual(OK);
  });

  it('§9.3 later round at level A (five players): a trump triple tractor led through the off-suit aces', () => {
    // Dealer seat 2 at level A declares A♥; seat 3 follows.
    const s0 = readyRound({
      players: 5, decks: 3, levels: [5, 9, 14, 3, 2], dealer: 2, declarer: 2, declareText: 'AH', trump: 'H',
      hands: { 2: 'QH QH QH JH JH JH AH', 3: 'KH KH KH AS AS AS AH AH 3H' },
      keepOut: 'T',
    });
    expect(s0.level).toBe(14);
    const led = must(play(s0, 2, pick(s0.hands[2]!, 'QH QH QH JH JH JH')));
    expect(led.trick!.units.map((u) => [u.width, u.length])).toEqual([[3, 2]]);
    // KH KH KH (11) and AS AS AS (12) are forceable triples at neighbouring positions.
    expect(tryPlay(led, 3, 'KH KH KH AH AH 3H')).toEqual(bad('owes-structure'));
    expect(tryPlay(led, 3, 'KH KH KH AS AS AS')).toEqual(OK);
  });

  it('§9.3 a failed throw: followers play the forced unit\'s count and owe against it', () => {
    // First round, five players, two decks. Seat 2 declares 2♠ and throws A♥A♥ Q♥Q♥; seat 3 holds K♥K♥.
    const s0 = readyRound({
      players: 5, decks: 2, levels: [2, 2, 2, 2, 2], dealer: null, declarer: 2, declareText: '2S', trump: 'S',
      hands: { 2: 'AH AH QH QH 2S', 3: 'KH KH 5H' },
      keepOut: 'H',
    });
    const led = must(play(s0, 2, pick(s0.hands[2]!, 'AH AH QH QH')));
    expect(led.trick!.failedThrow).not.toBeNull();
    expect(led.trick!.units.map((u) => [u.width, u.length])).toEqual([[2, 1]]);
    expect(led.trick!.plays[0]!.cards).toHaveLength(2);
    const x = ctxOf(led);
    const other = led.hands[3]!.filter((id) => groupOf(kindOf(id), x) !== 'H')[0]!;
    expect(play(led, 3, [...pick(led.hands[3]!, 'KH KH 5H'), other])).toEqual({ ok: false, error: 'wrong-count' });
    expect(tryPlay(led, 3, 'KH 5H')).toEqual(bad('owes-structure'));
    expect(tryPlay(led, 3, 'KH KH')).toEqual(OK);
  });
});

describe('§9.4 long and wide single units on full-group hands, against the independent brute force (sampled plays)', () => {
  it('§9.4 tractors of length up to 6 and sets up to 8 wide: one way of owing, same shapes, same verdicts', () => {
    const rng = seeded(777);
    let scenarios = 0;
    let legalSeen = 0;
    let illegalSeen = 0;
    let multiTractor = 0;
    for (let i = 0; scenarios < 300 && i < 400000; i++) {
      const { x, group } = RANDOM_SETUPS[i % RANDOM_SETUPS.length]!;
      const decks = 2 + Math.floor(rng() * 7); // 2..8
      const kinds: Kind[] = [];
      for (let kk = 0; kk < 54; kk++) if (groupOf(kk, x) === group) kinds.push(kk);
      kinds.sort((a, b) => positionOf(a, x) - positionOf(b, x) || a - b);
      const width = 2 + Math.floor(rng() * (decks - 1));
      const length = 1 + Math.floor(rng() * 6);
      const start = Math.floor(rng() * kinds.length);
      const ledKinds = kinds.slice(start, start + length);
      const ledCards = ledKinds.flatMap((kk) => Array.from({ length: width }, (_, d) => cardId(kk, d)));
      const u = asSingleUnit(ledCards, x);
      if (!u || u.length !== length) continue;
      const cCount = width * length;
      if (cCount > 16) continue;
      const handCounts = new Map<Kind, number>();
      const hand: CardId[] = [];
      for (const kk of kinds) {
        const ledCopies = ledKinds.includes(kk) ? width : 0;
        const max = decks - ledCopies;
        // Skew towards exact widths so forceable runs are common.
        const r = rng();
        let n = r < 0.35 ? Math.min(width, max) : r < 0.5 ? Math.min(width + 1, max) : Math.floor(rng() * (max + 1));
        if (rng() < 0.3) n = 0;
        if (n > 0) handCounts.set(kk, n);
        for (let d = 0; d < n; d++) hand.push(cardId(kk, ledCopies + d));
      }
      if (hand.length <= cCount || hand.length > 33) continue;
      const lead = resolveLead(ledCards, 0, [ledCards, hand], x);
      if (!lead.ok || lead.units.length !== 1) throw new Error('not one unit');
      const units = lead.units;
      const req = followRequirement(units, hand, x);
      const piles: Pile[] = [...handCounts].map(([kind, count]) => ({ kind, pos: positionOf(kind, x), count }));
      const mine = ownBags(width, length, piles);
      expect(mine).toHaveLength(1);
      const got = req.options.map((o) => JSON.stringify([o.tractors.map((t) => t.length).sort((a, b) => b - a), [...o.sets].sort((a, b) => b - a)]));
      expect(got, `ctx ${JSON.stringify(x)} led ${width}x${length} hand ${JSON.stringify([...handCounts])}`).toEqual(mine);
      const [tr, sets] = JSON.parse(mine[0]!) as [number[], number[]];
      if (tr.length > 1) multiTractor++;
      const verdict = (ids: CardId[]) => {
        const counts = new Map<Kind, number>();
        for (const id of ids) counts.set(kindOf(id), (counts.get(kindOf(id)) ?? 0) + 1);
        return ownContains(counts, x, width, tr, sets);
      };
      // The engine's own legal follow, and random plays.
      const own = someLegalFollow(units, hand, x);
      expect(verdict(own)).toBe(true);
      expect(checkFollow(units, hand, own, x)).toEqual(OK);
      for (let j = 0; j < 40; j++) {
        const shuffled = [...hand].sort(() => rng() - 0.5);
        // Half the time start from the owed example and swap one card, to land near the boundary.
        let ids = shuffled.slice(0, cCount);
        if (j % 2 === 0 && req.options[0]!.example.length > 0) {
          const ex = req.options[0]!.example;
          const fill = shuffled.filter((id) => !ex.includes(id));
          ids = [...ex, ...fill].slice(0, cCount);
          const out = Math.floor(rng() * cCount);
          const spare = fill.slice(cCount - ex.length);
          if (spare.length > 0) ids[out] = spare[Math.floor(rng() * spare.length)]!;
        }
        const legal = verdict(ids);
        expect(checkFollow(units, hand, ids, x), `ctx ${JSON.stringify(x)} led ${width}x${length} hand ${JSON.stringify([...handCounts])}`).toEqual(
          legal ? OK : bad('owes-structure'),
        );
        if (legal) legalSeen++;
        else illegalSeen++;
      }
      scenarios++;
    }
    expect(scenarios).toBe(300);
    expect(multiTractor).toBeGreaterThan(5);
    expect(legalSeen).toBeGreaterThan(200);
    expect(illegalSeen).toBeGreaterThan(200);
  }, 120000);
});

describe('§9.4 more one-unit leads: the level rank inside the led tractor, the widest sets, saved state', () => {
  it('§8 / §9.4 a led tractor across the skipped level rank (6♥6♥ 8♥8♥ at level 7) is one unit and forces a tractor', () => {
    const x = ctx(7, 'S');
    const s = scene(2, x, '6H 6H 8H 8H', '9H 9H 10H 10H 3H 7H 7H');
    expect(s.units[0]).toMatchObject({ width: 2, length: 2 });
    expect(s.owed()).toEqual([[[[2, 2]], []]]);
    expect(s.follow('9H 9H 10H 10H')).toEqual(OK);
    expect(s.follow('9H 9H 10H 3H')).toEqual(bad('owes-structure'));
  });

  it('§8 / §9.4 a led trump tractor A♠A♠ 7♥7♥ (level 7) forces 7♦7♦ 7♠7♠ out', () => {
    const x = ctx(7, 'S');
    const s = scene(2, x, 'AS AS 7H 7H', '7D 7D 7S 7S 3S');
    expect(s.units[0]).toMatchObject({ width: 2, length: 2 });
    expect(s.owed()).toEqual([[[[2, 2]], []]]);
    expect(s.follow('7D 7D 7S 7S')).toEqual(OK);
    expect(s.follow('7D 7D 7S 3S')).toEqual(bad('owes-structure'));
  });

  it('§9.4 eight decks: eight big jokers led; seven small jokers are owed whole and nothing more fits', () => {
    const x = ctx(7, 'S');
    const s = scene(
      8,
      x,
      'BJ BJ BJ BJ BJ BJ BJ BJ',
      'SJ SJ SJ SJ SJ SJ SJ 7S 7S 7S 7S 7S 7S 7H 7H 7H 7H 7H AS AS AS AS KS KS KS QS QS JS 3C 4C',
    );
    expect(s.owed()).toEqual([[[], [7]]]);
    expect(s.follow('SJ SJ SJ SJ SJ SJ SJ JS')).toEqual(OK);
    expect(s.follow('SJ SJ SJ SJ SJ SJ SJ 7S')).toEqual(OK);
    expect(s.follow('7S 7S 7S 7S 7S 7S QS QS')).toEqual(bad('owes-structure'));
    expect(s.follow('SJ SJ SJ SJ SJ SJ JS 3C')).toEqual(bad('must-follow'));
  });

  it('§9.4 eight decks: a led eight-wide set against exactly eight copies owes all eight', () => {
    const x = ctx(7, 'S');
    const s = scene(8, x, 'BJ BJ BJ BJ BJ BJ BJ BJ', '7S 7S 7S 7S 7S 7S 7S 7S SJ SJ SJ 3S');
    expect(s.owed()).toEqual([[[], [8]]]);
    expect(s.follow('7S 7S 7S 7S 7S 7S 7S 7S')).toEqual(OK);
    expect(s.follow('7S 7S 7S 7S 7S SJ SJ SJ')).toEqual(bad('owes-structure'));
  });

  it('§9.3 / §9.4 the verdict survives the room state being saved as JSON between the lead and the follow', () => {
    const s0 = readyRound({
      players: 4, decks: 2, levels: [2, 2, 2, 2], dealer: null, declarer: 1, declareText: '2S', trump: 'S',
      hands: { 1: 'AH AH KH KH 2S', 2: '3H 3H 4H 4H 9H' },
      keepOut: 'H',
    });
    const led = must(play(s0, 1, pick(s0.hands[1]!, 'AH AH KH KH')));
    const saved = JSON.parse(JSON.stringify(led)) as RoundState;
    expect(tryPlay(saved, 2, '3H 3H 4H 9H')).toEqual(bad('owes-structure'));
    expect(tryPlay(saved, 2, '3H 3H 4H 4H')).toEqual(OK);
  });
});

describe('§9.3 minimal inputs', () => {
  it('§9.3 one card left each: a single led, the follower\'s last card is played whatever its group', () => {
    expect(scene(2, x2, 'AH', '3D').follow('3D')).toEqual(OK);
    expect(scene(2, x2, 'AH', '3H').follow('3H')).toEqual(OK);
    expect(scene(2, x2, 'AH', 'BJ').follow('BJ')).toEqual(OK);
    expect(scene(2, x2, 'AH', '3D').follow('')).toEqual(bad('wrong-count'));
    // Two cards left, a pair led, holding one card of the suit and one trump.
    const s = scene(2, x2, 'AH AH', '3H BJ');
    expect(s.follow('BJ 3H')).toEqual(OK);
  });
});
