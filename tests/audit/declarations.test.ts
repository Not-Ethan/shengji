// Rules audit probes for docs/rules.md section 6 (setting the trump) and the
// first-round dealer of 5.1, through the public engine (round.ts) and room
// functions. Every test names the sentence it checks.

import { describe, expect, it } from 'vitest';
import {
  BIG_JOKER,
  SMALL_JOKER,
  allowedDecks,
  buildDeck,
  closeDeclarations,
  ctxOf,
  dealOne,
  declare,
  declareOptions,
  formatCards,
  kindOf,
  pass,
  shuffle,
  startRound,
  tableMath,
} from '../../src/engine/index';
import type { CardId, RoundState, Step, TableMath } from '../../src/engine/index';
import { c, dealAll, k, stackedDeck } from '../helpers';
import { applyIntent, nextWake, tick } from '../../src/room/room';
import { buildView, viewCardIds } from '../../src/room/view';
import { SPEEDS } from '../../src/room/presets';
import type { Speed } from '../../src/room/types';
import { T0, act, connAt, env, lobbyOf, must as roomMust } from '../room/helpers';

// ---------------------------------------------------------------------------
// Helpers

const ok = (s: Step): RoundState => {
  if (!s.ok) throw new Error(`refused: ${s.error}`);
  return s.state;
};
const err = (s: Step): string => (s.ok ? 'ok' : s.error);

// A whole deck for any table: seat s is dealt prefixes[s] first, the kitty
// starts with kittyText, every other card fills in, in id order. All text is
// parsed together so repeats of a kind get different decks (too many repeats
// make startRound throw).
function arranged(math: TableMath, prefixes: string[], kittyText = ''): CardId[] {
  const all = c([...prefixes, kittyText].join(' '));
  let at = 0;
  const per = prefixes.map((p) => {
    const len = p.trim() === '' ? 0 : p.trim().split(/\s+/).length;
    const got = all.slice(at, at + len);
    at += len;
    return got;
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

// n copies of this card from the seat's hand.
function ids(s: RoundState, seat: number, token: string, n: number): CardId[] {
  const got = s.hands[seat].filter((id) => kindOf(id) === k(token));
  if (got.length < n) throw new Error(`seat ${seat} holds ${got.length} × ${token}, wanted ${n}`);
  return got.slice(0, n);
}
const decl = (s: RoundState, seat: number, token: string, n = 1): Step => declare(s, seat, ids(s, seat, token, n));

const twos = (n: number) => new Array<number>(n).fill(2);

function firstRound(math: TableMath, prefixes: string[], kitty = ''): RoundState {
  return dealAll(startRound({ math, levels: twos(math.players), dealer: null, deck: arranged(math, prefixes, kitty) }));
}

function laterRound(math: TableMath, levels: number[], dealer: number, prefixes: string[], kitty = ''): RoundState {
  return dealAll(startRound({ math, levels, dealer, deck: arranged(math, prefixes, kitty) }));
}

// Every seat passes in seat order; the last pass closes the window.
function allPass(s: RoundState): RoundState {
  let x = s;
  for (let seat = 0; seat < s.math.players; seat++) x = ok(pass(x, seat));
  return x;
}

const blank = (n: number) => new Array<string>(n).fill('');

// A first round in a room of n players at this speed, whose shuffle happened
// to give this deck (the room's own start, with the round's deck replaced).
function roomFirstRound(n: number, speed: Speed, makeDeck: (m: TableMath) => CardId[]) {
  const names = Array.from({ length: n }, (_, i) => `P${i}`);
  let { state, conns } = lobbyOf(names);
  if (speed !== 'normal') state = roomMust(act(state, conns[0], { t: 'settings', speed })).state;
  state = roomMust(act(state, conns[0], { t: 'start' }, T0)).state;
  const math = state.round!.math;
  const round = startRound({ math, levels: state.players.map((p) => p.level), dealer: null, deck: makeDeck(math) });
  state = { ...state, round };
  const dealDone = T0 + SPEEDS[speed].tickMs * math.hand;
  return { state, conns, math, dealDone };
}
const rng = () => 0.5;
const at = (now: number) => ({ now, rng });

// ---------------------------------------------------------------------------

describe('§6.1 what a declaration is', () => {
  it('§6.1 one level card of any suit makes that suit trump (level 2, first round), and its declarer deals', () => {
    const m = tableMath(4, 1);
    for (const [seat, suit] of [[0, 'S'], [1, 'H'], [2, 'C'], [3, 'D']] as const) {
      const prefixes = blank(4);
      prefixes[seat] = `2${suit}`;
      let s = firstRound(m, prefixes, '3S 3H 3C 3D 4S 4H');
      s = ok(decl(s, seat, `2${suit}`));
      expect(ctxOf(s).trump).toBe(suit);
      const closed = ok(closeDeclarations(s));
      expect(closed).toMatchObject({ trump: suit, dealer: seat, kittyRevealed: [], phase: 'burying' });
    }
  });

  it('§6.1 level rank A (later round): one ace declares; a king, or a card of a player\'s own level, does not', () => {
    const m = tableMath(4, 2);
    let s = laterRound(m, [3, 14, 3, 3], 1, ['AS KS 3S', 'AH AH', 'KD KD', 'AC'], '4S 4H 4C 4D');
    expect(s.level).toBe(14);
    expect(err(decl(s, 0, 'KS'))).toBe('not-level-or-joker');
    expect(err(decl(s, 0, '3S'))).toBe('not-level-or-joker');
    expect(err(decl(s, 2, 'KD', 2))).toBe('not-level-or-joker');
    s = ok(decl(s, 0, 'AS'));
    expect(ctxOf(s).trump).toBe('S');
    expect(err(decl(s, 3, 'AC'))).toBe('not-stronger');
    s = ok(decl(s, 1, 'AH', 2)); // the dealer overrides with a pair
    const closed = ok(closeDeclarations(s));
    expect(closed).toMatchObject({ trump: 'H', dealer: 1, level: 14 });
  });

  it('§6.1 a 10 is a level card at level 10, and the jack beside it is not', () => {
    const m = tableMath(5, 2);
    let s = laterRound(m, [10, 2, 2, 2, 2], 0, ['', 'JC JC', '10C', '', '10D 10D']);
    expect(err(decl(s, 1, 'JC', 2))).toBe('not-level-or-joker');
    s = ok(decl(s, 2, '10C'));
    s = ok(decl(s, 4, '10D', 2));
    expect(ok(closeDeclarations(s))).toMatchObject({ trump: 'D', dealer: 0 });
  });

  it('§6.1 jokers: one joker cannot declare, a small and a big joker are not identical, two identical jokers make no-trump', () => {
    const m = tableMath(4, 3);
    let s = firstRound(m, ['SJ SJ', 'BJ', '', 'SJ BJ'], '3S 3H 3C 3D BJ 4S');
    expect(err(decl(s, 1, 'BJ'))).toBe('too-few-jokers');
    expect(err(decl(s, 3, 'SJ'))).toBe('too-few-jokers');
    expect(err(declare(s, 3, [...ids(s, 3, 'SJ', 1), ...ids(s, 3, 'BJ', 1)]))).toBe('not-identical');
    s = ok(decl(s, 0, 'SJ', 2));
    expect(ctxOf(s).trump).toBe('NT');
    expect(ok(closeDeclarations(s))).toMatchObject({ trump: 'NT', dealer: 0, kittyRevealed: [] });
  });

  it('§6.1 three identical jokers declare no-trump with three decks', () => {
    const m = tableMath(4, 3);
    let s = firstRound(m, ['', '', 'BJ BJ BJ', ''], '3S 3H 3C 3D 4S 4H');
    s = ok(decl(s, 2, 'BJ', 3));
    expect(s.declarations).toEqual([{ seat: 2, kind: BIG_JOKER, count: 3 }]);
    expect(ok(closeDeclarations(s))).toMatchObject({ trump: 'NT', dealer: 2 });
  });

  it('§6.1 two level cards of different suits (one position) are not identical cards', () => {
    const m = tableMath(4, 2);
    const s = laterRound(m, [7, 7, 7, 7], 0, ['', '', '7H 7D', ''], '3S 3H 3C 3D');
    expect(err(declare(s, 2, [...ids(s, 2, '7H', 1), ...ids(s, 2, '7D', 1)]))).toBe('not-identical');
  });

  it('§6.1 a card can be shown only once it has been dealt to that player ("the cards they hold at that moment")', () => {
    const m = tableMath(4, 1);
    // Seat 0 is dealt the 2S as its sixth card.
    let s = startRound({ math: m, levels: twos(4), dealer: null, deck: stackedDeck(
      ['AS KS QS JS 10S 2S 8S 7S 6S 5S 4S 3S',
       'AH KH QH JH 10H 9H 8H 7H 6H 5H 4H 3H',
       'AC KC QC JC 10C 9C 8C 7C 6C 5C 4C 3C',
       'AD KD QD JD 10D 9D 8D 7D 6D 5D 4D 3D'], '9S 2H 2C 2D SJ BJ') });
    for (let t = 0; t < 5; t++) s = dealOne(s);
    expect(err(declare(s, 0, c('2S')))).toBe('not-in-hand');
    s = dealOne(s);
    const step = declare(s, 0, c('2S'));
    expect(step.ok && step.events).toEqual([{ type: 'declared', seat: 0, kind: k('2S'), count: 1 }]);
    expect(ok(step)).toMatchObject({ phase: 'dealing', dealt: 6 });
  });

  it('§6.1 shown cards stay in the player\'s hand, during the deal and in the window', () => {
    const m = tableMath(4, 2);
    let s = startRound({ math: m, levels: twos(4), dealer: null, deck: arranged(m, ['', '2H 2H', '', ''], '3S 3H 3C 3D') });
    s = dealOne(s);
    const before = s.hands.map((h) => h.slice());
    s = ok(decl(s, 1, '2H'));
    expect(s.hands).toEqual(before);
    s = dealAll(s);
    const full = s.hands.map((h) => h.slice());
    s = ok(decl(s, 1, '2H', 2));
    expect(s.hands).toEqual(full);
    expect(s.hands.map((h) => h.length)).toEqual([26, 26, 26, 26]);
  });

  it('§6.1 a later-round dealer cannot declare with a level card lying in the kitty (not yet held)', () => {
    const m = tableMath(4, 1);
    const s = laterRound(m, [5, 2, 2, 2], 0, blank(4), '5S 5H 5C 5D 3S 3H');
    for (let seat = 0; seat < 4; seat++) expect(declareOptions(null, seat, s.hands[seat], 5)).toEqual([]);
    expect(err(declare(s, 0, c('5S')))).toBe('not-in-hand');
    const closed = ok(closeDeclarations(s));
    expect(closed).toMatchObject({ trump: 'S', dealer: 0 });
    expect(formatCards(closed.kittyRevealed)).toBe('5S');
  });

  it('§6.1 / §13 every player, and a viewer without a seat, sees who declared and with which cards', () => {
    const r = roomFirstRound(4, 'fast', (m) => arranged(m, ['', '2H 2H', '', ''], '3S 3H 3C 3D'));
    let s = tick(r.state, at(r.dealDone)).state;
    expect(s.round!.phase).toBe('declaring');
    const cards = ids(s.round!, 1, '2H', 2);
    const o = roomMust(act(s, connAt(s, r.conns, 1), { t: 'declare', cards }, r.dealDone + 100));
    expect(o.events).toEqual([{ type: 'declared', seat: 1, kind: k('2H'), count: 2 }]);
    s = o.state;
    for (const viewer of [...s.players.map((p) => p.id), null]) {
      const v = buildView(s, viewer, new Set(), 'test');
      expect(v.round!.declarations).toEqual([{ seat: 1, kind: k('2H'), count: 2 }]);
    }
  });
});

describe('§6.2 overriding', () => {
  // Four players, three decks (39 cards each, a kitty of 6).
  const m3 = tableMath(4, 3);
  const P3 = ['2S 2S 2S', '2H 2H BJ BJ BJ', 'SJ SJ SJ 2C', '2D 2D 2D 2C 2C'];
  const K3 = '3S 3H 3C 3D 4S 4H';
  const fresh3 = () => firstRound(m3, P3, K3);

  it('§6.2.1 more cards beats fewer: a pair of level cards overrides a single of another suit', () => {
    let s = fresh3();
    s = ok(decl(s, 0, '2S'));
    s = ok(decl(s, 1, '2H', 2));
    expect(ctxOf(s).trump).toBe('H');
    expect(ok(closeDeclarations(s))).toMatchObject({ trump: 'H', dealer: 1 });
  });

  it('§6.2.1 more cards beats fewer: a triple of level cards overrides a pair of big jokers', () => {
    let s = fresh3();
    s = ok(decl(s, 1, 'BJ', 2));
    s = ok(decl(s, 3, '2D', 3));
    expect(ok(closeDeclarations(s))).toMatchObject({ trump: 'D', dealer: 3 });
  });

  it('§6.2.1 fewer cards never override: a pair of big jokers cannot beat a triple of level cards', () => {
    let s = fresh3();
    s = ok(decl(s, 0, '2S', 3));
    expect(err(decl(s, 1, 'BJ', 2))).toBe('not-stronger');
    expect(err(decl(s, 2, 'SJ', 2))).toBe('not-stronger');
    expect(err(decl(s, 3, '2C', 2))).toBe('not-stronger');
    s = ok(decl(s, 1, 'BJ', 3)); // the same count of jokers does beat it
    expect(ok(closeDeclarations(s))).toMatchObject({ trump: 'NT', dealer: 1 });
  });

  it('§6.2.2 same count: small jokers beat level cards, big beat small, small never beat big, level cards never beat jokers', () => {
    let s = fresh3();
    s = ok(decl(s, 3, '2D', 2));
    s = ok(decl(s, 2, 'SJ', 2));
    expect(err(decl(s, 0, '2S', 2))).toBe('not-stronger');
    s = ok(decl(s, 1, 'BJ', 2));
    expect(err(decl(s, 2, 'SJ', 2))).toBe('not-stronger');
    s = ok(decl(s, 2, 'SJ', 3));
    expect(err(decl(s, 3, '2D', 3))).toBe('not-stronger');
    expect(err(decl(s, 0, '2S', 3))).toBe('not-stronger');
    s = ok(decl(s, 1, 'BJ', 3));
    expect(s.declarations.map((d) => [d.seat, d.kind, d.count])).toEqual([
      [3, k('2D'), 2], [2, SMALL_JOKER, 2], [1, BIG_JOKER, 2], [2, SMALL_JOKER, 3], [1, BIG_JOKER, 3],
    ]);
    expect(ok(closeDeclarations(s))).toMatchObject({ trump: 'NT', dealer: 1 });
  });

  it('§6.2.3 the same count of level cards in another suit never overrides; the earlier declaration stands', () => {
    let s = fresh3();
    s = ok(decl(s, 0, '2S', 2));
    expect(err(decl(s, 1, '2H', 2))).toBe('not-stronger');
    expect(err(decl(s, 3, '2D', 2))).toBe('not-stronger');
    expect(err(decl(s, 3, '2C', 2))).toBe('not-stronger');
    expect(ok(closeDeclarations(s))).toMatchObject({ trump: 'S', dealer: 0 });

    let t = fresh3();
    t = ok(decl(t, 3, '2D', 3));
    expect(err(decl(t, 0, '2S', 3))).toBe('not-stronger');
    expect(ok(closeDeclarations(t))).toMatchObject({ trump: 'D', dealer: 3 });
  });

  it('§6.2 the same count of the very same card shown by another player does not override; more copies of it do', () => {
    let s = fresh3();
    s = ok(decl(s, 2, '2C'));
    expect(err(decl(s, 3, '2C'))).toBe('not-stronger');
    s = ok(decl(s, 3, '2C', 2));
    expect(ok(closeDeclarations(s))).toMatchObject({ trump: 'C', dealer: 3 });
  });

  it('§6.2 the current declarer may reinforce with more copies of the same card, and stays the declarer', () => {
    let s = fresh3();
    s = ok(decl(s, 0, '2S'));
    s = ok(decl(s, 0, '2S', 2));
    s = ok(decl(s, 0, '2S', 3));
    expect(s.declarations.map((d) => [d.seat, d.count])).toEqual([[0, 1], [0, 2], [0, 3]]);
    expect(err(decl(s, 3, '2D', 3))).toBe('not-stronger');
    expect(ok(closeDeclarations(s))).toMatchObject({ trump: 'S', dealer: 0 });
  });

  it('§6.2 reinforcing must show more copies than before', () => {
    let s = fresh3();
    s = ok(decl(s, 0, '2S', 2));
    expect(err(decl(s, 0, '2S', 2))).toBe('not-stronger');
    expect(err(decl(s, 0, '2S', 1))).toBe('not-stronger');
  });

  it('§6.2 the current declarer may not switch to another suit, even with more cards, nor to jokers', () => {
    let s = fresh3();
    s = ok(decl(s, 3, '2D'));
    expect(err(decl(s, 3, '2C', 2))).toBe('cannot-switch');
    s = ok(decl(s, 3, '2D', 2));
    s = ok(decl(s, 1, 'BJ', 2));
    expect(err(decl(s, 1, '2H', 2))).toBe('cannot-switch');
    s = ok(decl(s, 1, 'BJ', 3));
    expect(ok(closeDeclarations(s))).toMatchObject({ trump: 'NT', dealer: 1 });
  });

  it('§6.2 a declarer of small jokers may not switch to big jokers', () => {
    const m = tableMath(4, 2);
    let s = firstRound(m, ['SJ SJ BJ BJ', '', '', ''], '3S 3H 3C 3D');
    s = ok(decl(s, 0, 'SJ', 2));
    expect(err(decl(s, 0, 'BJ', 2))).toBe('cannot-switch');
  });

  it('§6.2 a player who has been overridden may override back later with a stronger declaration', () => {
    let s = fresh3();
    s = ok(decl(s, 0, '2S'));
    s = ok(decl(s, 1, '2H', 2));
    expect(err(decl(s, 0, '2S', 2))).toBe('not-stronger');
    s = ok(decl(s, 0, '2S', 3));
    expect(ok(closeDeclarations(s))).toMatchObject({ trump: 'S', dealer: 0 });
  });

  it('§6.2 after a reinforcement, others must beat the reinforced count', () => {
    let s = fresh3();
    s = ok(decl(s, 3, '2D'));
    s = ok(decl(s, 3, '2D', 2));
    expect(err(decl(s, 0, '2S', 2))).toBe('not-stronger');
    s = ok(decl(s, 2, 'SJ', 2));
    expect(ok(closeDeclarations(s))).toMatchObject({ trump: 'NT', dealer: 2 });
  });

  it('§6.2 any player may make the first declaration: the dealer of a later round may declare first', () => {
    const m = tableMath(6, 3);
    let s = laterRound(m, [2, 2, 2, 2, 9, 2], 4, ['', '', '', '', '9C', '9D 9D'], '');
    s = ok(decl(s, 4, '9C'));
    s = ok(decl(s, 5, '9D', 2));
    expect(ok(closeDeclarations(s))).toMatchObject({ trump: 'D', dealer: 4, level: 9 });
  });

  it('§6.2 seat wrap-around (5 players): the last seat declares, seat 1 overrides, the last seat overrides back and deals', () => {
    const m = tableMath(5, 2);
    let s = firstRound(m, ['2S 2S', '', '', '', '2H SJ SJ'], '3S 3H 3C 3D 4S 4H 4C 4D');
    s = ok(decl(s, 4, '2H'));
    s = ok(decl(s, 0, '2S', 2));
    s = ok(decl(s, 4, 'SJ', 2));
    expect(err(decl(s, 0, '2S', 2))).toBe('not-stronger');
    const closed = ok(closeDeclarations(s));
    expect(closed).toMatchObject({ trump: 'NT', dealer: 4 });
    expect(closed.hands[4]).toHaveLength(m.hand + m.kitty);
  });

  it('§6.2 four decks (8 players): quads beat triples, jokers beat level quads, a level quad never beats another suit\'s quad', () => {
    const m = tableMath(8, 4);
    let s = firstRound(m, ['BJ BJ BJ', '', '', '2S 2S 2S 2S', '', 'SJ SJ SJ SJ', '', '2D 2D 2D 2D']);
    s = ok(decl(s, 0, 'BJ', 3));
    s = ok(decl(s, 3, '2S', 4));
    expect(err(decl(s, 7, '2D', 4))).toBe('not-stronger');
    expect(err(decl(s, 7, '2D', 3))).toBe('not-stronger');
    s = ok(decl(s, 5, 'SJ', 4));
    expect(err(decl(s, 0, 'BJ', 3))).toBe('not-stronger');
    expect(err(decl(s, 3, '2S', 4))).toBe('not-stronger');
    expect(ok(closeDeclarations(s))).toMatchObject({ trump: 'NT', dealer: 5 });
  });

  it('§6.2 ten decks (16 players): ten level cards beat nine big jokers; ten small jokers beat ten level cards', () => {
    const m = tableMath(16, 10);
    expect(allowedDecks(16)).toContain(10);
    const prefixes = blank(16);
    prefixes[0] = Array(9).fill('BJ').join(' ');
    prefixes[15] = Array(10).fill('2H').join(' ');
    prefixes[8] = Array(10).fill('SJ').join(' ');
    let s = firstRound(m, prefixes);
    s = ok(decl(s, 0, 'BJ', 9));
    s = ok(decl(s, 15, '2H', 10));
    expect(err(decl(s, 0, 'BJ', 9))).toBe('not-stronger');
    s = ok(decl(s, 8, 'SJ', 10));
    const closed = ok(closeDeclarations(s));
    expect(closed).toMatchObject({ trump: 'NT', dealer: 8 });
    expect(closed.hands[8]).toHaveLength(m.hand + m.kitty);
  });
});

describe('§6.3 when declarations close', () => {
  it('§6.3 declarations are open from the first card dealt (and nothing can be shown before it)', () => {
    const m = tableMath(4, 1);
    let s = startRound({ math: m, levels: twos(4), dealer: null, deck: arranged(m, ['', '', '', '2D'], '3S 3H 3C 3D 4S 4H') });
    expect(err(declare(s, 3, c('2D')))).toBe('not-in-hand');
    expect(err(declare(s, 3, []))).not.toBe('ok');
    s = dealOne(s);
    expect(s.dealt).toBe(1);
    s = ok(declare(s, 3, c('2D')));
    s = dealAll(s);
    expect((allPass(s))).toMatchObject({ trump: 'D', dealer: 3 });
  });

  it('§6.3 a declarer may reinforce during the deal as soon as the next copy arrives', () => {
    const m = tableMath(4, 2);
    let s = startRound({ math: m, levels: twos(4), dealer: null, deck: arranged(m, ['', '2H 3S 2H', '', ''], '3H 3C 3D 4S') });
    s = dealOne(s);
    s = ok(decl(s, 1, '2H'));
    s = dealOne(s);
    expect(() => decl(s, 1, '2H', 2)).toThrow(); // only one copy held so far
    s = dealOne(s);
    s = ok(decl(s, 1, '2H', 2));
    expect(s.phase).toBe('dealing');
    expect(s.declarations.map((d) => d.count)).toEqual([1, 2]);
  });

  it('§6.3 the window opens after the last card is dealt, and closes when every player has passed (16 players)', () => {
    const m = tableMath(16, 8);
    let s = startRound({ math: m, levels: twos(16), dealer: null, deck: arranged(m, blank(16), '3S') });
    for (let t = 0; t < m.hand - 1; t++) s = dealOne(s);
    expect(s.phase).toBe('dealing');
    expect(err(pass(s, 0))).toBe('wrong-phase');
    s = dealOne(s);
    expect(s.phase).toBe('declaring');
    for (let seat = 0; seat < 15; seat++) {
      s = ok(pass(s, seat));
      expect(s.phase).toBe('declaring');
    }
    s = ok(pass(s, 15));
    expect(s).toMatchObject({ phase: 'burying', dealer: 0 });
  });

  it('§6.3 a new declaration clears everyone\'s pass, the declarer\'s own included, and the window needs every pass again', () => {
    const m = tableMath(4, 1);
    let s = firstRound(m, ['', '', '2C', ''], '3S 3H 3C 3D 4S 4H');
    s = ok(pass(s, 0));
    s = ok(pass(s, 1));
    s = ok(pass(s, 2));
    expect(s.passed).toEqual([true, true, true, false]);
    s = ok(decl(s, 2, '2C')); // a player who passed may still declare
    expect(s.passed).toEqual([false, false, false, false]);
    for (const seat of [0, 1, 3]) s = ok(pass(s, seat));
    expect(s.phase).toBe('declaring');
    s = ok(pass(s, 2));
    expect(s).toMatchObject({ phase: 'burying', dealer: 2, trump: 'C' });
  });

  it('§6.3 a refused declaration clears no pass', () => {
    const m = tableMath(4, 1);
    let s = firstRound(m, ['', '', '3C 2C', '3D 2D'], '3S 3H 4S 4H 4C 4D');
    s = ok(pass(s, 0));
    s = ok(pass(s, 1));
    expect(err(decl(s, 2, '3C'))).toBe('not-level-or-joker');
    expect(s.passed).toEqual([true, true, false, false]);
    s = ok(decl(s, 2, '2C'));
    s = ok(pass(s, 0));
    s = ok(pass(s, 1));
    expect(err(decl(s, 3, '2D'))).toBe('not-stronger');
    expect(err(decl(s, 3, '3D'))).toBe('not-level-or-joker');
    expect(s.passed).toEqual([true, true, false, false]);
    s = ok(pass(s, 3));
    s = ok(pass(s, 2));
    expect(s).toMatchObject({ phase: 'burying', dealer: 2, trump: 'C' });
  });

  it('§6.3 when the window closes, the standing declaration fixes the trump; in the first round its declarer becomes the dealer (a declaration made during the deal)', () => {
    const m = tableMath(7, 3);
    let s = startRound({ math: m, levels: twos(7), dealer: null, deck: arranged(m, ['', '', '', '', '', '', '2S'], '3S') });
    s = dealOne(s);
    s = ok(decl(s, 6, '2S'));
    s = dealAll(s);
    const closed = (allPass(s));
    expect(closed).toMatchObject({ trump: 'S', dealer: 6, phase: 'burying', kittyRevealed: [] });
    expect(closed.hands[6]).toHaveLength(m.hand + m.kitty);
    expect(closed.kittyTaken).toHaveLength(m.kitty);
  });

  it('§5.1 / §6.3 later rounds: the declarer does not become the dealer; the dealer takes the kitty', () => {
    const m = tableMath(5, 2);
    let s = laterRound(m, [4, 6, 3, 2, 8], 2, ['', '', '', '3H 3H', ''], '');
    expect(s.level).toBe(3);
    s = ok(decl(s, 3, '3H', 2));
    const closed = (allPass(s));
    expect(closed).toMatchObject({ trump: 'H', dealer: 2, level: 3 });
    expect(closed.hands[2]).toHaveLength(m.hand + m.kitty);
    expect(closed.hands[3]).toHaveLength(m.hand);
  });

  it('§6.3 nothing can be declared or passed once the window has closed', () => {
    const m = tableMath(4, 2);
    let s = firstRound(m, ['', '2H', '', '2S 2S'], '3S 3H 3C 3D');
    s = ok(decl(s, 1, '2H'));
    const closed = ok(closeDeclarations(s));
    expect(err(decl(closed, 3, '2S', 2))).toBe('wrong-phase');
    expect(err(pass(closed, 3))).toBe('wrong-phase');
    expect(err(closeDeclarations(closed))).toBe('wrong-phase');
  });

  for (const speed of ['fast', 'normal', 'slow', 'verySlow'] as const) {
    it(`§6.3 room (${speed}): the timer follows the speed, restarts on each declaration, and on running out the standing declarer deals`, () => {
      const { windowMs } = SPEEDS[speed];
      const r = roomFirstRound(4, speed, (m) => arranged(m, ['', '2H', '', '2S 2S'], '3S 3H 3C 3D'));
      let s = tick(r.state, at(r.dealDone)).state;
      expect(s.round!.phase).toBe('declaring');
      expect(s.declareEndsAt).toBe(r.dealDone + windowMs);
      s = roomMust(act(s, connAt(s, r.conns, 1), { t: 'declare', cards: ids(s.round!, 1, '2H', 1) }, r.dealDone + 1000)).state;
      expect(s.declareEndsAt).toBe(r.dealDone + 1000 + windowMs);
      s = roomMust(act(s, connAt(s, r.conns, 0), { t: 'pass' }, r.dealDone + 1500)).state;
      expect(s.declareEndsAt).toBe(r.dealDone + 1000 + windowMs); // a pass does not restart it
      s = roomMust(act(s, connAt(s, r.conns, 3), { t: 'declare', cards: ids(s.round!, 3, '2S', 2) }, r.dealDone + 2000)).state;
      expect(s.round!.passed).toEqual([false, false, false, false]);
      expect(s.declareEndsAt).toBe(r.dealDone + 2000 + windowMs);
      expect(nextWake(s)).toBe(r.dealDone + 2000 + windowMs);
      expect(tick(s, at(r.dealDone + 2000 + windowMs - 1)).changed).toBe(false);
      const closed = tick(s, at(r.dealDone + 2000 + windowMs));
      expect(closed.events).toEqual([{ type: 'trumpFixed', trump: 'S', dealer: 3, flipped: false }]);
      expect(closed.state.round!).toMatchObject({ phase: 'burying', dealer: 3, trump: 'S' });
      expect(closed.state.declareEndsAt).toBeNull();
    });
  }

  it('§6.3 room: a declaration during the deal starts no timer; the window still runs a full windowMs from the last card', () => {
    const r = roomFirstRound(4, 'fast', (m) => arranged(m, ['', '', '2C', ''], '3S 3H 3C 3D'));
    let s = tick(r.state, at(T0 + 250)).state; // first card
    expect(s.round!.dealt).toBe(1);
    s = roomMust(act(s, connAt(s, r.conns, 2), { t: 'declare', cards: ids(s.round!, 2, '2C', 1) }, T0 + 300)).state;
    expect(s.declareEndsAt).toBeNull();
    s = tick(s, at(r.dealDone)).state;
    expect(s.round!.phase).toBe('declaring');
    expect(s.declareEndsAt).toBe(r.dealDone + SPEEDS.fast.windowMs);
    const closed = tick(s, at(r.dealDone + SPEEDS.fast.windowMs)).state;
    expect(closed.round!).toMatchObject({ phase: 'burying', dealer: 2, trump: 'C' });
  });

  it('§6.3 room, as the server runs it (clock first, then the intent): a declaration after the deadline is refused and the earlier declaration stands', () => {
    const r = roomFirstRound(4, 'fast', (m) => arranged(m, ['', '2H', '', '2S 2S'], '3S 3H 3C 3D'));
    let s = tick(r.state, at(r.dealDone)).state;
    s = roomMust(act(s, connAt(s, r.conns, 1), { t: 'declare', cards: ids(s.round!, 1, '2H', 1) }, r.dealDone + 100)).state;
    const late = r.dealDone + 100 + SPEEDS.fast.windowMs + 5;
    const t = tick(s, at(late));
    expect(t.state.round!).toMatchObject({ phase: 'burying', dealer: 1, trump: 'H' });
    const o = applyIntent(t.state, connAt(t.state, r.conns, 3), { t: 'declare', cards: ids(s.round!, 3, '2S', 2) }, env(late));
    expect(o.error).toBe('wrong-phase');
  });

  it('§6.3 room (16 players): the window closes the moment the last of sixteen passes', () => {
    const r = roomFirstRound(16, 'fast', (m) => arranged(m, blank(16), '3S'));
    let s = tick(r.state, at(r.dealDone)).state;
    for (let seat = 0; seat < 15; seat++) s = roomMust(act(s, connAt(s, r.conns, seat), { t: 'pass' }, r.dealDone + 10 + seat)).state;
    expect(s.round!.phase).toBe('declaring');
    s = roomMust(act(s, connAt(s, r.conns, 15), { t: 'pass' }, r.dealDone + 100)).state;
    expect(s.round!).toMatchObject({ phase: 'burying', dealer: 0 });
    expect(s.declareEndsAt).toBeNull();
  });
});

describe('§6.4 nobody declared', () => {
  const m41 = tableMath(4, 1); // a kitty of 6
  const m42 = tableMath(4, 2); // a kitty of 4

  it('§6.4 the first level card turned fixes the trump and no more cards are turned (level 2)', () => {
    const s = firstRound(m41, blank(4), '3D SJ 2C 9H 2S 4C');
    const step = closeDeclarations(s);
    expect(step.ok && step.events).toEqual([{ type: 'trumpFixed', trump: 'C', dealer: 0, flipped: true }]);
    const closed = ok(step);
    expect(formatCards(closed.kittyRevealed)).toBe('3D SJ 2C');
    expect(closed.trump).toBe('C');
  });

  it('§6.4 the first level card turned fixes the trump at level A (later round, dealer seat 2)', () => {
    const s = laterRound(m41, [3, 3, 14, 3], 2, blank(4), 'KS QH 4D AD AC 3S');
    const closed = (allPass(s));
    expect(closed).toMatchObject({ trump: 'D', dealer: 2, level: 14 });
    expect(formatCards(closed.kittyRevealed)).toBe('KS QH 4D AD');
  });

  it('§6.4 the first level card turned fixes the trump at level 10 (a 10 is the level card, the J beside it is not)', () => {
    const s = laterRound(m41, [10, 2, 2, 2], 0, blank(4), 'JS 9H 10C 10S AD KD');
    const closed = (allPass(s));
    expect(closed).toMatchObject({ trump: 'C', dealer: 0 });
    expect(formatCards(closed.kittyRevealed)).toBe('JS 9H 10C');
  });

  it('§6.4 a level card turned last still fixes the trump', () => {
    const s = firstRound(m41, blank(4), 'AS KH QC JD 3S 2D');
    const closed = ok(closeDeclarations(s));
    expect(closed.trump).toBe('D');
    expect(formatCards(closed.kittyRevealed)).toBe('AS KH QC JD 3S 2D');
  });

  it('§6.4 no level card: the suit of the highest-ranked non-joker card, earliest on ties, the whole kitty turned (level A: K is highest)', () => {
    const s = laterRound(m41, [3, 14, 3, 3], 1, blank(4), 'QS KC 3D KH SJ 2D');
    const closed = (allPass(s));
    expect(closed).toMatchObject({ trump: 'C', dealer: 1 });
    expect(formatCards(closed.kittyRevealed)).toBe('QS KC 3D KH SJ 2D');
  });

  it('§6.4 no level card at level 2: an ace is the highest rank, earliest ace wins', () => {
    const s = firstRound(m41, blank(4), '3S KD AH AC BJ 4H');
    const closed = ok(closeDeclarations(s));
    expect(closed).toMatchObject({ trump: 'H', dealer: 0 });
    expect(formatCards(closed.kittyRevealed)).toBe('3S KD AH AC BJ 4H');
  });

  it('§6.4 no level card: ranks compare in the natural order (J over 10 over 9 …)', () => {
    const s = laterRound(m41, [7, 7, 7, 7], 3, blank(4), '10S JH 9D 6C 8S 5H');
    const closed = (allPass(s));
    expect(closed).toMatchObject({ trump: 'H', dealer: 3 });
  });

  it('§6.4 no level card: a tie on the highest rank goes to the earliest turned, jokers between them change nothing', () => {
    const s = laterRound(m42, [9, 9, 9, 9], 0, blank(4), 'BJ QD SJ QS');
    const closed = (allPass(s));
    expect(closed).toMatchObject({ trump: 'D', dealer: 0 });
    expect(formatCards(closed.kittyRevealed)).toBe('BJ QD SJ QS');
  });

  it('§6.4 an all-joker kitty means no-trump, and every card is turned', () => {
    const s = firstRound(m42, blank(4), 'SJ BJ SJ BJ');
    const step = closeDeclarations(s);
    expect(step.ok && step.events).toEqual([{ type: 'trumpFixed', trump: 'NT', dealer: 0, flipped: true }]);
    const closed = ok(step);
    expect(formatCards(closed.kittyRevealed)).toBe('SJ BJ SJ BJ');
    expect(closed.trump).toBe('NT');
  });

  it('§6.4 jokers turned before a level card do not stop the turning', () => {
    const s = firstRound(m42, blank(4), 'BJ SJ BJ 2H');
    const closed = ok(closeDeclarations(s));
    expect(closed.trump).toBe('H');
    expect(formatCards(closed.kittyRevealed)).toBe('BJ SJ BJ 2H');
  });

  it('§6.4 the dealer then takes the whole kitty, turned and unturned cards alike', () => {
    const s = firstRound(m41, blank(4), '3D 2C 9H 4S 5S 6S');
    const kitty = s.kitty.slice();
    const closed = ok(closeDeclarations(s));
    expect(formatCards(closed.kittyRevealed)).toBe('3D 2C');
    expect(closed.kittyTaken).toEqual(kitty);
    expect(closed.hands[0]).toHaveLength(m41.hand + m41.kitty);
    for (const id of kitty) expect(closed.hands[0]).toContain(id);
    expect(closed.kitty).toEqual([]);
  });

  it('§6.4 / §5.1 first round with nobody declaring: seat 1 (index 0) deals whatever is turned up, even no-trump', () => {
    const closed = (allPass(firstRound(m42, blank(4), 'SJ SJ BJ BJ')));
    expect(closed).toMatchObject({ dealer: 0, trump: 'NT', firstRound: true });
  });

  it('§6.4 / §13 the turned-up cards are seen by every player, the unturned kitty cards only by the dealer', () => {
    const r = roomFirstRound(4, 'fast', (m) => arranged(m, blank(4), '3D 2H 9S 2C'));
    const kitty = r.state.round!.kitty.slice();
    let s = tick(r.state, at(r.dealDone)).state;
    for (let seat = 0; seat < 4; seat++) s = roomMust(act(s, connAt(s, r.conns, seat), { t: 'pass' }, r.dealDone + 10 + seat)).state;
    expect(s.round!).toMatchObject({ phase: 'burying', dealer: 0, trump: 'H' });
    const turned = kitty.slice(0, 2);
    const hidden = kitty.slice(2);
    for (const viewer of [...s.players.map((p) => p.id), null]) {
      const v = buildView(s, viewer, new Set(), 'test');
      expect(v.round!.kittyRevealed).toEqual(turned);
      const seen = viewCardIds(v);
      const isDealer = viewer === s.players[0].id;
      for (const id of hidden) expect(seen.includes(id)).toBe(isDealer);
    }
  });
});

describe('§5.1 / §6.3 first round at every table size and deck count', () => {
  for (let n = 4; n <= 16; n++) {
    it(`§6.3 first round, ${n} players: the last seat's lone declaration stands and it deals; with no declaration seat 1 deals after a flip`, () => {
      for (const d of allowedDecks(n)) {
        const m = tableMath(n, d);
        const prefixes = blank(n);
        prefixes[n - 1] = '2H';
        let s = firstRound(m, prefixes, '3D 2C');
        s = ok(decl(s, n - 1, '2H'));
        const closed = (allPass(s));
        expect(closed, `${n} players, ${d} decks`).toMatchObject({ dealer: n - 1, trump: 'H', kittyRevealed: [] });
        expect(closed.hands[n - 1]).toHaveLength(m.hand + m.kitty);
        for (let seat = 0; seat < n - 1; seat++) expect(closed.hands[seat]).toHaveLength(m.hand);

        const none = (allPass(firstRound(m, blank(n), '3D 2C')));
        expect(none, `${n} players, ${d} decks`).toMatchObject({ dealer: 0, trump: 'C' });
        expect(formatCards(none.kittyRevealed)).toBe('3D 2C');
        expect(none.hands[0]).toHaveLength(m.hand + m.kitty);
      }
    });
  }
});

describe('§6 random declaration sequences against a rules oracle', () => {
  // An independent reading of section 6, from the card ids alone.
  const SUIT_LETTERS = ['S', 'H', 'C', 'D'] as const;
  const kindOfId = (id: number) => id % 54;
  const rankOf = (kind: number) => (kind < 52 ? (kind % 13) + 2 : null);
  const suitOf = (kind: number) => (kind < 52 ? SUIT_LETTERS[Math.floor(kind / 13)] : null);
  const strengthClass = (kind: number) => (kind === 53 ? 2 : kind === 52 ? 1 : 0);
  const seededRnd = (seed: number) => {
    let x = seed;
    return () => (x = (x * 48271) % 2147483647) / 2147483647;
  };

  function oracleFlip(kitty: number[], level: number): { trump: string; revealed: number[] } {
    let best: { suit: string; rank: number } | null = null;
    for (let i = 0; i < kitty.length; i++) {
      const kind = kindOfId(kitty[i]);
      const rank = rankOf(kind);
      if (rank === null) continue;
      if (rank === level) return { trump: suitOf(kind)!, revealed: kitty.slice(0, i + 1) };
      if (best === null || rank > best.rank) best = { suit: suitOf(kind)!, rank };
    }
    return { trump: best === null ? 'NT' : best.suit, revealed: kitty.slice() };
  }

  it('§6.1–§6.4 and §5.1: the round agrees with the oracle on random deals, declarations and passes, 4–16 players, first and later rounds', () => {
    const rnd = seededRnd(20261128);
    const pick = (n: number) => Math.floor(rnd() * n);
    let accepted = 0;
    let refused = 0;
    let flips = 0;
    let allPassCloses = 0;
    for (let game = 0; game < 300; game++) {
      const n = 4 + pick(13);
      const options = allowedDecks(n);
      const d = options[pick(options.length)];
      const m = tableMath(n, d);
      const first = rnd() < 0.5;
      const levels = first ? twos(n) : Array.from({ length: n }, () => 2 + pick(13));
      const dealer = first ? null : pick(n);
      const level = first ? 2 : levels[dealer!];
      const deck = shuffle(buildDeck(d), rnd);
      let s = startRound({ math: m, levels, dealer, deck });
      const rate = rnd() < 0.3 ? 0 : 0.3; // some games nobody tries to declare

      let standing = null as { seat: number; kind: number; count: number } | null; // set inside attempt()
      const held: number[][] = Array.from({ length: n }, () => []);
      let passed = new Array<boolean>(n).fill(false);
      const declarable = (kind: number) => kind === 52 || kind === 53 || rankOf(kind) === level;

      const attempt = () => {
        const seat = pick(n);
        const hand = held[seat];
        let cards: number[];
        const mine = [...new Set(hand.map(kindOfId))].filter(declarable);
        const r = rnd();
        if (mine.length > 0 && r < 0.6) {
          const kind = mine[pick(mine.length)];
          const same = hand.filter((id) => kindOfId(id) === kind);
          cards = shuffle(same, rnd).slice(0, 1 + pick(same.length));
        } else if (hand.length > 0 && r < 0.8) {
          const kind = kindOfId(hand[pick(hand.length)]);
          const same = hand.filter((id) => kindOfId(id) === kind);
          cards = shuffle(same, rnd).slice(0, 1 + pick(same.length));
        } else {
          const kinds = [...SUIT_LETTERS.map((_, i) => i * 13 + (level - 2)), 52, 53];
          const kind = kinds[pick(kinds.length)];
          const all = buildDeck(d).filter((id) => kindOfId(id) === kind);
          cards = shuffle(all, rnd).slice(0, 1 + pick(all.length));
        }
        const kind = kindOfId(cards[0]);
        const count = cards.length;
        const inHand = cards.every((id) => hand.includes(id));
        let expectOk = inHand && declarable(kind) && !((kind === 52 || kind === 53) && count < 2);
        if (expectOk && standing !== null) {
          if (standing.seat === seat) expectOk = kind === standing.kind && count > standing.count;
          else expectOk = count > standing.count || (count === standing.count && strengthClass(kind) > strengthClass(standing.kind));
        }
        const step = declare(s, seat, cards);
        expect(step.ok, `game ${game}: seat ${seat} shows ${formatCards(cards)} over ${JSON.stringify(standing)} at level ${level}`).toBe(expectOk);
        if (step.ok) {
          accepted++;
          s = step.state;
          standing = { seat, kind, count };
          passed = passed.map(() => false);
          expect(s.passed.every((p) => !p)).toBe(true);
          expect(s.hands[seat]).toEqual(hand); // shown cards stay in the hand
        } else {
          refused++;
        }
      };

      // The deal: a card to every seat per tick, attempts in between.
      for (let t = 0; t < m.hand; t++) {
        s = dealOne(s);
        for (let seat = 0; seat < n; seat++) held[seat].push(deck[t * n + seat]);
        expect(s.hands).toEqual(held);
        if (rnd() < rate) attempt();
      }
      expect(s.phase).toBe('declaring');

      // The window: attempts and passes until every seat has passed, or the timer.
      let closed: RoundState | null = null;
      for (let moves = 0; moves < 6 * n && closed === null; moves++) {
        if (rnd() < rate) {
          attempt();
        } else {
          const seat = pick(n);
          passed[seat] = true;
          const step = pass(s, seat);
          expect(step.ok).toBe(true);
          if (!step.ok) break;
          if (passed.every(Boolean)) {
            expect(step.state.phase).toBe('burying');
            closed = step.state;
            allPassCloses++;
          } else {
            expect(step.state.phase).toBe('declaring');
            expect(step.state.passed).toEqual(passed);
            s = step.state;
          }
        }
      }
      if (closed === null) closed = ok(closeDeclarations(s)); // the timer ran out

      const kitty = deck.slice(n * m.hand);
      const expectedDealer = dealer ?? (standing !== null ? standing.seat : 0);
      if (standing !== null) {
        expect(closed.trump).toBe(suitOf(standing.kind) ?? 'NT');
        expect(closed.kittyRevealed).toEqual([]);
      } else {
        flips++;
        const f = oracleFlip(kitty, level);
        expect(closed.trump).toBe(f.trump);
        expect(closed.kittyRevealed).toEqual(f.revealed);
      }
      expect(closed.dealer).toBe(expectedDealer);
      expect(closed.level).toBe(level);
      expect(closed.kittyTaken).toEqual(kitty);
      expect(closed.hands[expectedDealer]).toEqual([...held[expectedDealer], ...kitty]);
      for (let seat = 0; seat < n; seat++) if (seat !== expectedDealer) expect(closed.hands[seat]).toEqual(held[seat]);
    }
    expect(accepted).toBeGreaterThan(100);
    expect(refused).toBeGreaterThan(100);
    expect(flips).toBeGreaterThan(20);
    expect(allPassCloses).toBeGreaterThan(20);
  }, 60000);
});

describe('§13 what stays public for the rest of the round', () => {
  it('§6.1 / §13 every declaration stays in every view after the window closes, through burying, calling and play', () => {
    const r = roomFirstRound(4, 'fast', (m) => arranged(m, ['', '2H', '', '2S 2S'], '3S 3H 3C 3D'));
    let s = tick(r.state, at(r.dealDone)).state;
    s = roomMust(act(s, connAt(s, r.conns, 1), { t: 'declare', cards: ids(s.round!, 1, '2H', 1) }, r.dealDone + 10)).state;
    s = roomMust(act(s, connAt(s, r.conns, 3), { t: 'declare', cards: ids(s.round!, 3, '2S', 2) }, r.dealDone + 20)).state;
    for (let seat = 0; seat < 4; seat++) s = roomMust(act(s, connAt(s, r.conns, seat), { t: 'pass' }, r.dealDone + 30 + seat)).state;
    expect(s.round!).toMatchObject({ phase: 'burying', dealer: 3, trump: 'S' });
    const expected = [{ seat: 1, kind: k('2H'), count: 1 }, { seat: 3, kind: k('2S'), count: 2 }];
    const check = () => {
      for (const viewer of [...s.players.map((p) => p.id), null]) expect(buildView(s, viewer, new Set(), 'test').round!.declarations).toEqual(expected);
    };
    check();
    s = roomMust(act(s, connAt(s, r.conns, 3), { t: 'bury', cards: s.round!.hands[3].slice(0, r.math.kitty) }, r.dealDone + 100)).state;
    check();
    s = roomMust(act(s, connAt(s, r.conns, 3), { t: 'call', calls: [{ kind: k('AH'), together: 1, occurrence: 1 }] }, r.dealDone + 200)).state;
    expect(s.round!.phase).toBe('playing');
    check();
  });

  it('§6.4 / §13 the turned-up kitty cards stay in every view after burying and calling', () => {
    const r = roomFirstRound(4, 'fast', (m) => arranged(m, blank(4), '3D 9S 2H 2C'));
    const turned = r.state.round!.kitty.slice(0, 3);
    let s = tick(r.state, at(r.dealDone)).state;
    s = tick(s, at(r.dealDone + SPEEDS.fast.windowMs)).state; // the timer runs out with nobody declaring
    expect(s.round!).toMatchObject({ phase: 'burying', dealer: 0, trump: 'H' });
    s = roomMust(act(s, connAt(s, r.conns, 0), { t: 'bury', cards: turned.concat(s.round!.hands[0].filter((id) => !turned.includes(id)).slice(0, r.math.kitty - 3)) }, r.dealDone + SPEEDS.fast.windowMs + 10)).state;
    s = roomMust(act(s, connAt(s, r.conns, 0), { t: 'call', calls: [{ kind: k('AH'), together: 1, occurrence: 1 }] }, r.dealDone + SPEEDS.fast.windowMs + 20)).state;
    expect(s.round!.phase).toBe('playing');
    for (const viewer of [...s.players.map((p) => p.id), null]) expect(buildView(s, viewer, new Set(), 'test').round!.kittyRevealed).toEqual(turned);
  });
});
