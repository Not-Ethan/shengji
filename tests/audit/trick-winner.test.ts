// Rules audit probes for docs/rules.md section 9.5 (who wins a trick), trick
// points and who leads next. Direct probes call trickWinner / bestMatch as
// exported from src/engine/index.ts with the lead's units built the way the
// round builds them (asSingleUnit for one unit, the standing split for a
// throw); round probes drive the real state machine (startRound .. play).
//
// Card text for one trick is parsed together, so repeats of a card get
// different ids, and each probe states the deck count; parseTogether refuses
// more copies of a card than that many decks hold.

import { describe, expect, it } from 'vitest';
import {
  allowedDecks, asSingleUnit, bestMatch, buildDeck, bury, call, canonicalSplit, closeDeclarations, ctxOf,
  declare, defaultDecks, groupOf, kindOf, makeKind, play, pointsOf, rankOfKind, someLegalFollow, startRound, suitOfKind,
  tableMath, trickWinner, BIG_JOKER, SMALL_JOKER,
} from '../../src/engine/index';
import type { Call, CardId, Ctx, Play, RoundState, Step, Suit, Unit } from '../../src/engine/index';
import { formatCards } from '../../src/engine/notation';
import { c, ctx, dealAll, k } from '../helpers';

// ---------------------------------------------------------------------------
// Helpers for direct probes

function count(text: string): number {
  const t = text.trim();
  return t === '' ? 0 : t.split(/\s+/).length;
}

// Parse several card texts together (distinct ids for repeats) and split back.
function parseTogether(texts: readonly string[], decks: number): CardId[][] {
  const all = c(texts.join(' '));
  for (const id of all) {
    if (id >= decks * 54) throw new Error(`more than ${decks} copies of ${formatCards([id])}`);
  }
  let at = 0;
  return texts.map((t) => {
    const ids = all.slice(at, at + count(t));
    at += count(t);
    return ids;
  });
}

const shapes = (units: readonly Unit[]) => units.map((u) => [u.width, u.length]);

// The lead's units as the round stores them when the lead is one unit, or a
// throw that stands in its canonical split.
function leadUnitsOf(cards: CardId[], x: Ctx): Unit[] {
  const one = asSingleUnit(cards, x);
  return one !== null ? [one] : canonicalSplit(cards, x);
}

// Winner of a trick led by seat `first` at an n-seat table, plays in seat order.
function winFrom(x: Ctx, decks: number, first: number, n: number, lead: string, ...rest: string[]): number {
  const parts = parseTogether([lead, ...rest], decks);
  const plays: Play[] = parts.map((cards, i) => ({ seat: (first + i) % n, cards }));
  return trickWinner(leadUnitsOf(parts[0], x), plays, x);
}

const win = (x: Ctx, decks: number, lead: string, ...rest: string[]) => winFrom(x, decks, 0, 1 + rest.length, lead, ...rest);

// A lead whose units are given one by one (a throw that stood in a split other
// than the canonical one), then the plays.
function winWithUnits(x: Ctx, decks: number, unitTexts: string[], ...rest: string[]): number {
  const parts = parseTogether([...unitTexts, ...rest], decks);
  const units = parts.slice(0, unitTexts.length).map((ids, i) => {
    const u = asSingleUnit(ids, x);
    if (u === null) throw new Error('not a unit: ' + unitTexts[i]);
    return u;
  });
  const leadCards = parts.slice(0, unitTexts.length).flat();
  const plays: Play[] = [{ seat: 0, cards: leadCards }, ...parts.slice(unitTexts.length).map((cards, i) => ({ seat: i + 1, cards }))];
  return trickWinner(units, plays, x);
}

// ---------------------------------------------------------------------------
// Helpers for round probes

type G = Suit | 'T';

interface Setup {
  n: number;
  d: number;
  level: number;
  trump: Suit | 'NT';
  dealer: number | null; // null: a first round, the declarer deals
  declarer?: number; // default: the dealer
  prefixes: string[]; // per seat: cards that must be in that hand
  fill?: (G[] | undefined)[]; // per seat: the groups the rest of the hand comes from, in order of preference
  kitty?: string; // cards that must be in the kitty
}

const mustStep = (s: Step): RoundState => {
  if (!s.ok) throw new Error(s.error);
  return s.state;
};

// Builds a deck that deals these hands, declares the trump (one level card of
// the trump suit, or two small jokers for no-trump), buries exactly the kitty
// the dealer took (so every hand is as dealt) and calls cards that can never
// be answered (a kitty card, occurrence D: one copy is buried). Returns the
// round in the playing phase with the dealer to lead.
function setUp(s: Setup): RoundState {
  const math = tableMath(s.n, s.d);
  const x: Ctx = { level: s.level, trump: s.trump };
  const prefixes = Array.from({ length: s.n }, (_, i) => s.prefixes[i] ?? '');
  const parts = parseTogether([...prefixes, s.kitty ?? ''], s.d);
  const hands = parts.slice(0, s.n).map((p) => p.slice());
  const kitty = parts[s.n].slice();
  for (const h of hands) if (h.length > math.hand) throw new Error('prefix longer than a hand');
  const used = new Set(parts.flat());
  let pool = buildDeck(s.d).filter((id) => !used.has(id));
  const all: G[] = ['T', 'S', 'H', 'C', 'D'];
  const order = Array.from({ length: s.n }, (_, i) => i).sort(
    (a, b) => (s.fill?.[a]?.length ?? 9) - (s.fill?.[b]?.length ?? 9) || a - b,
  );
  for (const seat of order) {
    for (const g of s.fill?.[seat] ?? all) {
      const need = math.hand - hands[seat].length;
      if (need <= 0) break;
      const take = pool.filter((id) => groupOf(kindOf(id), x) === g).slice(0, need);
      const taken = new Set(take);
      hands[seat].push(...take);
      pool = pool.filter((id) => !taken.has(id));
    }
    if (hands[seat].length !== math.hand) throw new Error(`seat ${seat} cannot be filled`);
  }
  kitty.push(...pool);
  if (kitty.length !== math.kitty) throw new Error(`kitty has ${kitty.length}, needs ${math.kitty}`);
  const stock: CardId[] = [];
  for (let t = 0; t < math.hand; t++) for (let seat = 0; seat < s.n; seat++) stock.push(hands[seat][t]);
  const deck = [...stock, ...kitty];

  let st = dealAll(startRound({ math, levels: new Array<number>(s.n).fill(s.level), dealer: s.dealer, deck }));
  const declarer = s.declarer ?? s.dealer!;
  const held = st.hands[declarer];
  const shown =
    s.trump === 'NT'
      ? held.filter((id) => kindOf(id) === SMALL_JOKER).slice(0, 2)
      : held.filter((id) => kindOf(id) === makeKind(s.trump as Suit, s.level)).slice(0, 1);
  st = mustStep(declare(st, declarer, shown));
  st = mustStep(closeDeclarations(st));
  const dealer = st.dealer!;
  st = mustStep(bury(st, dealer, st.kittyTaken));
  const kinds = [...new Set(st.kitty.map(kindOf))];
  if (kinds.length < math.friends) throw new Error('not enough kitty kinds for the calls');
  const calls: Call[] = kinds.slice(0, math.friends).map((kind) => ({ kind, together: 1, occurrence: s.d }));
  st = mustStep(call(st, dealer, calls));
  expect(ctxOf(st)).toEqual(x);
  return st;
}

// The ids of these cards from the seat's hand.
function pick(st: RoundState, seat: number, text: string): CardId[] {
  const hand = st.hands[seat].slice();
  return text
    .trim()
    .split(/\s+/)
    .map((tok) => {
      const kind = k(tok);
      const i = hand.findIndex((id) => kindOf(id) === kind);
      if (i < 0) throw new Error(`seat ${seat} holds no ${tok}`);
      return hand.splice(i, 1)[0];
    });
}

const playText = (st: RoundState, text: string): Step => play(st, st.turn!, pick(st, st.turn!, text));
const playIds = (st: RoundState, ids: CardId[]): Step => play(st, st.turn!, ids);

// Points by rules section 3, independent of the engine: 5 -> 5, 10 -> 10, K -> 10.
function pointsByRule(ids: readonly CardId[]): number {
  let total = 0;
  for (const id of ids) {
    const kind = kindOf(id);
    if (kind === SMALL_JOKER || kind === BIG_JOKER) continue;
    const rank = (kind % 13) + 2;
    if (rank === 5) total += 5;
    if (rank === 10 || rank === 13) total += 10;
  }
  return total;
}

// The seat's lowest heart that is not a level card (rank order, level rank skipped).
function lowestOfSuit(st: RoundState, seat: number, suit: Suit): CardId {
  const x = ctxOf(st);
  const ofSuit = st.hands[seat].filter((id) => groupOf(kindOf(id), x) === suit);
  ofSuit.sort((a, b) => rankOfKind(kindOf(a))! - rankOfKind(kindOf(b))!);
  if (ofSuit.length === 0) throw new Error(`seat ${seat} holds no ${suit}`);
  return ofSuit[0];
}

// ===========================================================================

describe('§9.5 matching: same group, split into exactly the lead\'s shapes', () => {
  const x = ctx(2, 'S');

  it('§9.5 a trumping triple matches a led pair-and-single throw (the triple splits into a pair and a single)', () => {
    expect(shapes(canonicalSplit(c('AH AH 9H'), x))).toEqual([[2, 1], [1, 1]]);
    expect(win(x, 3, 'AH AH 9H', '3S 3S 3S')).toBe(1);
    // the second trumper's pair (4S, position 1) is higher than the first's (3S, position 0)
    expect(win(x, 3, 'AH AH 9H', '3S 3S 3S', '4S 4S 5S')).toBe(2);
  });

  it('§9.5 a trumping quad matches a led two-pairs throw, keyed by its position', () => {
    expect(shapes(canonicalSplit(c('AH AH QH QH'), x))).toEqual([[2, 1], [2, 1]]);
    expect(win(x, 4, 'AH AH QH QH', '9S 9S 9S 9S', '5S 5S 8S 8S')).toBe(1); // 9 (6) beats 8 (5)
    expect(win(x, 4, 'AH AH QH QH', '9S 9S 9S 9S', '5S 5S 8S 8S', '10S 10S 3S 3S')).toBe(3); // 10 (7)
  });

  it('§9.5 trumps that do not match a led pair leave the pair to be beaten in its own group', () => {
    expect(win(x, 2, '9H 9H', '3S 4S', 'JH JH')).toBe(2);
    expect(win(x, 2, '9H 9H', 'BJ SJ', 'JH JH', '3H 4H')).toBe(2);
  });

  it('§9.5 a play mixing trump with the led suit cannot win, whatever its shape', () => {
    expect(win(x, 2, '9H 9H', 'BJ 8H')).toBe(0);
    expect(win(x, 2, '4H 4H 5H 5H', 'SJ SJ 6H 6H')).toBe(0);
    expect(win(x, 2, '4H 4H 5H 5H', 'SJ SJ 6H 6H', 'BJ BJ AH AH')).toBe(0);
  });

  it('§9.5 a matching play of another plain suit cannot win, and a later matching play in the led suit can', () => {
    expect(win(x, 2, '4H 4H 5H 5H', 'AD AD KD KD')).toBe(0);
    expect(win(x, 2, '4H 4H 5H 5H', 'AD AD KD KD', '6H 6H 7H 7H')).toBe(2);
    expect(win(x, 2, '4H 4H 5H 5H', 'AC AC KC KC', 'AD AD KD KD')).toBe(0);
  });

  it('§9.5 a trumping play from a third plain suit, or split between two plain suits, cannot win', () => {
    expect(win(x, 2, '9H 9H', '3S 3C')).toBe(0);
    expect(win(x, 2, '9H 9H', '3S 3C', '3D 3D')).toBe(0);
  });

  it('§9.5 a play with the right number of trumps but the wrong structure does not match a triple', () => {
    expect(win(x, 3, '9H 9H 9H', '3S 3S 4S', 'BJ BJ SJ', '2H 2D 2C')).toBe(0);
    expect(win(x, 3, '9H 9H 9H', '3S 3S 4S', '5S 5S 5S')).toBe(2);
  });
});

describe('§9.5 in the led group: a one-unit lead is beaten only by a higher top', () => {
  it('§9.5 consequences: the rules examples in spades as a plain suit (trump hearts, level 2)', () => {
    const h = ctx(2, 'H');
    expect(win(h, 2, '3S 3S 4S 4S 5S 5S', 'AS AS KS KS 9S 9S')).toBe(0);
    expect(win(h, 2, 'AS AS KS KS', '4S 4S 5S 5S')).toBe(0);
    expect(win(h, 2, '4S 4S 5S 5S', 'AS AS KS KS')).toBe(1);
  });

  it('§9.5 consequences: the rules examples with spades as the trump suit (a trump lead)', () => {
    const s = ctx(2, 'S');
    expect(win(s, 2, '3S 3S 4S 4S 5S 5S', 'AS AS KS KS 9S 9S')).toBe(0);
    expect(win(s, 2, 'AS AS KS KS', '4S 4S 5S 5S')).toBe(0);
    expect(win(s, 2, '4S 4S 5S 5S', 'AS AS KS KS')).toBe(1);
  });

  it('§9.5 consequences: the rules examples in no-trump at level A (spades plain, 2 to K)', () => {
    const n = ctx(14, 'NT');
    expect(win(n, 2, '3S 3S 4S 4S 5S 5S', 'KS KS QS QS 9S 9S')).toBe(0);
    expect(win(n, 2, 'KS KS QS QS', '4S 4S 5S 5S')).toBe(0);
    expect(win(n, 2, '4S 4S 5S 5S', 'KS KS QS QS')).toBe(1);
    expect(win(n, 2, '4S 4S 5S 5S', 'AS AS AH AH')).toBe(0); // aces are level cards: two suits at one position
    expect(win(n, 2, '4S 4S 5S 5S', 'AH AH SJ SJ')).toBe(1); // a level pair and the small jokers neighbour
  });

  it('§9.5 a plain tractor across the skipped level rank is beaten only by a higher top (level 7)', () => {
    const t = ctx(7, 'C');
    expect(win(t, 2, '5H 5H 6H 6H', '8H 8H 9H 9H')).toBe(1);
    expect(win(t, 2, '6H 6H 8H 8H', '4H 4H 5H 5H')).toBe(0);
    expect(win(t, 2, '6H 6H 8H 8H', '9H 9H 10H 10H')).toBe(1);
    expect(win(t, 4, '5H 5H 6H 6H', '6H 6H 8H 8H')).toBe(1); // top 8 (position 5) over top 6 (4)
    expect(win(t, 2, '6H 6H 8H 8H', '9H 9H JH JH')).toBe(0); // 10 lies between: two pairs, no match
  });

  it('§9.5 level 2: the ace tops a plain suit and only a higher top beats a tractor', () => {
    const t = ctx(2, 'D');
    expect(win(t, 2, 'KH KH AH AH', 'JH JH QH QH')).toBe(0);
    expect(win(t, 4, 'QH QH KH KH', 'KH KH AH AH')).toBe(1);
  });

  it('§9.5 level A: the king tops a plain suit, and an ace played by a void player is trump', () => {
    const t = ctx(14, 'S');
    expect(win(t, 1, 'QH', 'KH')).toBe(1);
    expect(win(t, 2, 'KH KH QH QH', 'JH JH 10H 10H')).toBe(0);
    expect(win(t, 1, 'KH', '2H', 'AH')).toBe(2); // AH is an off-suit level card: trump
    expect(win(t, 2, 'KH KH', 'AH AH', 'AD AD')).toBe(1); // two off-suit level pairs tie: the earlier keeps it
    expect(win(t, 2, 'KH KH', 'AH AH', 'AD AD', 'AS AS')).toBe(3); // the trump-suit level pair is higher
  });

  it('§9.5 three decks: a triple is beaten only by a higher triple of the led suit', () => {
    const x = ctx(2, 'S');
    expect(win(x, 3, '9H 9H 9H', '10H 10H 10H')).toBe(1);
    expect(win(x, 3, '9H 9H 9H', '8H 8H 8H')).toBe(0);
    expect(win(x, 3, '9H 9H 9H', 'AH AH KH')).toBe(0);
    expect(win(x, 3, '9H 9H 9H', '8H 8H 8H', 'JH JH JH', '10H 10H 10H')).toBe(2);
  });

  it('§9.5 three decks: a width-3 tractor across the skipped level rank (level 4)', () => {
    const t = ctx(4, 'S');
    expect(shapes(canonicalSplit(c('3C 3C 3C 5C 5C 5C'), t))).toEqual([[3, 2]]);
    expect(win(t, 3, '3C 3C 3C 5C 5C 5C', '6C 6C 6C 7C 7C 7C')).toBe(1);
    expect(win(t, 3, '3C 3C 3C 5C 5C 5C', '6C 6C 6C 8C 8C 8C')).toBe(0); // 7 lies between
    expect(win(t, 3, '3C 3C 3C 5C 5C 5C', 'AC AC KC KC QC QC')).toBe(0); // a pair tractor is not a triple tractor
    expect(win(t, 3, '6C 6C 6C 7C 7C 7C', '2C 2C 2C 3C 3C 3C')).toBe(0);
  });

  it('§9.5 four decks: quads and width-4 tractors', () => {
    const x = ctx(2, 'S');
    expect(win(x, 4, 'JD JD JD JD', 'QD QD QD QD')).toBe(1);
    expect(win(x, 4, 'JD JD JD JD', 'AD AD AD KD')).toBe(0);
    expect(shapes(canonicalSplit(c('3D 3D 3D 3D 4D 4D 4D 4D'), x))).toEqual([[4, 2]]);
    expect(win(x, 4, '3D 3D 3D 3D 4D 4D 4D 4D', '9D 9D 9D 9D 10D 10D 10D 10D')).toBe(1);
    expect(win(x, 4, '3D 3D 3D 3D 4D 4D 4D 4D', '9D 9D 9D 10D 10D 10D JD JD')).toBe(0);
  });

  it('§9.5 a trump-led tractor through the shared level position (level 7, trump spades)', () => {
    const t = ctx(7, 'S');
    expect(win(t, 4, 'AS AS 7H 7H', '7C 7C AS AS')).toBe(0); // same top (12): the earlier play
    expect(win(t, 2, 'AS AS 7H 7H', '7S 7S SJ SJ')).toBe(1);
    expect(win(t, 4, 'AS AS 7H 7H', 'KS KS AS AS')).toBe(0);
    expect(win(t, 2, 'AS AS 7H 7H', '7C 7C 7D 7D')).toBe(0); // one position: not a tractor
    expect(win(t, 2, 'AS AS 7H 7H', '7C 7C 7S 7S')).toBe(1); // 12, 13
  });

  it('§9.5 a trump-led off-suit level single ties other suits\' level cards and loses to the trump-suit one', () => {
    const t = ctx(7, 'S');
    expect(win(t, 1, '7H', '7D', '7C')).toBe(0);
    expect(win(t, 1, '7H', '7D', '7C', '7S')).toBe(3);
    expect(win(t, 1, '7H', 'AS', '7D')).toBe(0);
  });

  it('§9.5 three decks: a trump-led width-3 tractor through the shared level position', () => {
    const t = ctx(7, 'S');
    expect(shapes(canonicalSplit(c('AS AS AS 7H 7H 7H'), t))).toEqual([[3, 2]]);
    expect(win(t, 3, 'AS AS AS 7H 7H 7H', '7D 7D 7D 7S 7S 7S')).toBe(1);
    expect(win(t, 3, 'AS AS AS 7H 7H 7H', '7C 7C 7C 7D 7D 7D')).toBe(0);
    expect(win(t, 3, 'AS AS AS 7H 7H 7H', '7S 7S 7S SJ SJ SJ', 'BJ BJ BJ 7C 7C 7C')).toBe(1);
  });

  it('§9.5 no-trump: a trump-led tractor of level pair and small jokers', () => {
    const n = ctx(7, 'NT');
    expect(win(n, 4, '7H 7H SJ SJ', '7S 7S SJ SJ')).toBe(0);
    expect(win(n, 6, '7H 7H SJ SJ', '7S 7S SJ SJ', 'SJ SJ BJ BJ')).toBe(2); // 12 players, 6 decks
    expect(win(n, 2, '7H 7H SJ SJ BJ BJ', '7S 7S 7D 7D 7C 7C')).toBe(0);
  });

  it('§9.5 a throw that stood cannot be beaten in its own group (trump throws, plain throws, three decks)', () => {
    const n = ctx(7, 'NT');
    expect(shapes(canonicalSplit(c('SJ SJ 7H'), n))).toEqual([[2, 1], [1, 1]]);
    expect(win(n, 2, 'SJ SJ 7H', 'BJ BJ 7S')).toBe(0);
    const x = ctx(2, 'S');
    expect(win(x, 3, 'QH QH QH 9H 9H', 'AH AH AH KH KH')).toBe(0);
    expect(win(x, 2, 'AS AS 3S', 'BJ BJ SJ', '2H 2H 4S')).toBe(0);
  });
});

describe('§9.5 trumping and over-trumping', () => {
  it('§9.5 no-trump: level cards of any suit tie, jokers over-trump, the earliest of equals wins (seven players)', () => {
    const n = ctx(7, 'NT');
    expect(win(n, 3, 'AS', '7H', '7D', 'SJ', '7S', 'BJ', 'BJ')).toBe(5);
    expect(win(n, 3, 'AS', '7H', '7D', '7C', '7S')).toBe(1);
    expect(win(n, 3, 'AS', 'KS', '7D', 'AS')).toBe(2);
  });

  it('§9.5 over-trumping a led pair with off-suit level pairs (level 7, trump spades)', () => {
    const t = ctx(7, 'S');
    expect(win(t, 2, '9H 9H', 'AS AS', '7D 7D', '7C 7C', '7S 7S', '7H 7H')).toBe(4);
    expect(win(t, 2, '9H 9H', 'AS AS', '7D 7D', '7C 7C')).toBe(2);
  });

  it('§9.5 trumping a three-pair tractor with the level rank inside the trump tractor', () => {
    const t = ctx(7, 'S');
    expect(shapes(canonicalSplit(c('3H 3H 4H 4H 5H 5H'), t))).toEqual([[2, 3]]);
    expect(win(t, 4, '3H 3H 4H 4H 5H 5H', 'JS JS QS QS KS KS', 'AS AS 7C 7C 7S 7S')).toBe(2);
    expect(win(t, 4, '3H 3H 4H 4H 5H 5H', 'JS JS QS QS KS KS', 'AS AS 7C 7C 7S 7S', 'QS QS KS KS AS AS')).toBe(2);
    expect(win(t, 4, '3H 3H 4H 4H 5H 5H', 'JS JS QS QS KS KS', 'AS AS 7C 7C 7S 7S', '7S 7S SJ SJ BJ BJ')).toBe(3);
    expect(win(t, 4, '3H 3H 4H 4H 5H 5H', 'AS AS 7C 7C 7D 7D')).toBe(0); // two pairs at one position
  });

  it('§9.5 level A, trump clubs: KC-AH is a trump tractor, AS-AC over-trumps it, AD-AS does not match', () => {
    const t = ctx(14, 'C');
    expect(win(t, 2, '3D 3D 4D 4D', 'KC KC AH AH')).toBe(1);
    expect(win(t, 2, '3D 3D 4D 4D', 'KC KC AH AH', 'AD AD AS AS')).toBe(1);
    expect(win(t, 4, '3D 3D 4D 4D', 'KC KC AH AH', 'AD AD AH AH')).toBe(1); // both pairs at position 12
    expect(win(t, 4, '3D 3D 4D 4D', 'KC KC AH AH', 'AS AS AC AC')).toBe(2);
    expect(win(t, 4, '3D 3D 4D 4D', 'KC KC AH AH', 'AS AS AC AC', 'SJ SJ BJ BJ')).toBe(3);
  });

  it('§9.5 level 2 no-trump: 2H-2H and the small jokers form a trump tractor, two suits of 2s do not', () => {
    const n = ctx(2, 'NT');
    expect(win(n, 4, '3S 3S 4S 4S', '2H 2H SJ SJ')).toBe(1);
    expect(win(n, 4, '3S 3S 4S 4S', '2H 2H SJ SJ', '2D 2D 2C 2C')).toBe(1);
    expect(win(n, 4, '3S 3S 4S 4S', '2H 2H SJ SJ', '2D 2D 2C 2C', 'SJ SJ BJ BJ')).toBe(3);
    expect(win(n, 4, '3S 3S 4S 4S', '2D 2D 2C 2C', '2S 2S SJ SJ')).toBe(2);
  });

  it('§9.5 trumping a throw: a width-3 tractor outranks a longer pair tractor of the same size, so it decides', () => {
    const x = ctx(2, 'S');
    const lead = 'AH AH AH KH KH KH 9H 9H 8H 8H 7H 7H';
    expect(shapes(canonicalSplit(c(lead), x))).toEqual([[3, 2], [2, 3]]);
    // seat 1: 3x2 tops at 4S (1), 2x3 at KS (10); seat 2: 3x2 at 6S (3), 2x3 at 9S (6)
    expect(win(x, 3, lead, '3S 3S 3S 4S 4S 4S JS JS QS QS KS KS', '5S 5S 5S 6S 6S 6S 7S 7S 8S 8S 9S 9S')).toBe(2);
    expect(win(x, 3, lead, '5S 5S 5S 6S 6S 6S 7S 7S 8S 8S 9S 9S', '3S 3S 3S 4S 4S 4S JS JS QS QS KS KS')).toBe(1);
  });

  it('§9.5 trumping a quad-and-triple throw (four decks): the quad decides', () => {
    const x = ctx(2, 'S');
    const lead = 'AH AH AH AH QH QH QH';
    expect(shapes(canonicalSplit(c(lead), x))).toEqual([[4, 1], [3, 1]]);
    expect(win(x, 4, lead, '3S 3S 3S 3S KS KS KS', '4S 4S 4S 4S 5S 5S 5S')).toBe(2);
    expect(win(x, 4, lead, '4S 4S 4S 4S 5S 5S 5S', '3S 3S 3S 3S KS KS KS')).toBe(1);
  });

  it('§9.5 trumping a throw of two pair tractors: the higher tractor of each trumper decides', () => {
    const x = ctx(2, 'S');
    const lead = 'AH AH KH KH 8H 8H 7H 7H';
    expect(shapes(canonicalSplit(c(lead), x))).toEqual([[2, 2], [2, 2]]);
    expect(win(x, 2, lead, '5S 5S 6S 6S 7S 7S 8S 8S', '3S 3S 4S 4S QS QS KS KS')).toBe(2);
    expect(win(x, 2, lead, '3S 3S 4S 4S QS QS KS KS', '5S 5S 6S 6S 7S 7S 8S 8S')).toBe(1);
    expect(win(x, 2, lead, '3S 3S 4S 4S 6S 6S 8S 8S')).toBe(0); // one tractor and two pairs: no match
  });

  it('§9.5 trumping a pair-pair-single throw: the higher pair decides, not the single', () => {
    const x = ctx(2, 'S');
    const lead = 'AH AH QH QH 9H';
    expect(shapes(canonicalSplit(c(lead), x))).toEqual([[2, 1], [2, 1], [1, 1]]);
    expect(win(x, 3, lead, '4S 4S 5S 5S BJ', '3S 3S 6S 6S 4S')).toBe(2);
    expect(win(x, 3, lead, '3S 3S 6S 6S 4S', '4S 4S 5S 5S BJ')).toBe(1);
  });

  it('§9.5 trumping a triple-and-singles throw (three decks): the triple decides', () => {
    const x = ctx(2, 'S');
    const lead = 'AH AH AH QH 10H';
    expect(shapes(canonicalSplit(c(lead), x))).toEqual([[3, 1], [1, 1], [1, 1]]);
    expect(win(x, 3, lead, '3S 3S 3S BJ SJ', '4S 4S 4S 5S 6S')).toBe(2);
    expect(win(x, 3, lead, '3S 3S 3S BJ SJ', '4S 4S 5S 5S 6S')).toBe(1); // no triple: no match
  });

  it('§9.5 trumping a throw of singles: the highest card decides, a pair counts as two singles', () => {
    const x = ctx(2, 'S');
    const lead = 'AH KH 9H';
    expect(shapes(canonicalSplit(c(lead), x))).toEqual([[1, 1], [1, 1], [1, 1]]);
    expect(win(x, 2, lead, 'SJ SJ 3S', 'BJ 3S 4S', '2S 2H 2D')).toBe(2);
    expect(win(x, 2, lead, '2H 3S 4S', '2D 5S 6S')).toBe(1); // 2H and 2D tie at 12
  });

  it('§9.5 trumpers tied at the shared level position: the earlier keeps the trick', () => {
    const x = ctx(2, 'S');
    expect(win(x, 3, 'AH AH 9H', '2H 2H 3S', '2D 2D BJ', '2C 2C 4S')).toBe(1);
    expect(win(x, 3, 'AH AH 9H', '2H 2H 3S', '2D 2D BJ', '2C 2C 4S', '2S 2S 3S')).toBe(4);
  });

  it('§9.5 (default) a trumping play is read in its best split, with the level rank inside the tractor (four decks)', () => {
    const t = ctx(7, 'S');
    const lead = 'AH AH KH KH 9H 9H';
    expect(shapes(canonicalSplit(c(lead), t))).toEqual([[2, 2], [2, 1]]);
    // seat 2 reads as 7S7S SJSJ (top 14) + 7H7H, not 7H7H 7S7S (13) + SJSJ
    expect(win(t, 4, lead, '7D 7D 7S 7S 3S 3S', '7H 7H 7S 7S SJ SJ')).toBe(2);
    expect(win(t, 4, lead, '7H 7H 7S 7S SJ SJ', '7D 7D 7S 7S 3S 3S')).toBe(1);
  });

  it('§9.5 a trumping play beats an earlier matching play in the led group and every later one', () => {
    const x = ctx(2, 'S');
    expect(win(x, 4, '4H 4H 5H 5H', 'QH QH KH KH', '3S 3S 4S 4S', 'AH AH KH KH', '5S 5S 6S 6S')).toBe(4);
    expect(win(x, 4, '4H 4H 5H 5H', 'QH QH KH KH', '3S 3S 4S 4S', 'AH AH KH KH')).toBe(2);
  });

  it('§9.5 trumping a throw that stood in a split other than the canonical one: the trumper must match that split', () => {
    // 8.1's example: 3D3D3D 2D2D stands as triple + pair when only the single 3D is beaten
    const t = ctx(10, 'S');
    expect(shapes(canonicalSplit(c('3D 3D 3D 2D 2D'), t))).toEqual([[2, 2], [1, 1]]);
    const units = ['3D 3D 3D', '2D 2D'];
    // seat 1: a tractor and a single (matches only the canonical split); seat 2: triple + pair
    expect(winWithUnits(t, 3, units, 'QS QS KS KS 2S', '5S 5S 5S 6S 6S')).toBe(2);
    expect(winWithUnits(t, 3, units, 'QS QS KS KS 2S')).toBe(0);
    // seat 3 matches with a lower triple (3S, position 1) and a higher pair: the triple decides
    expect(winWithUnits(t, 3, units, 'QS QS KS KS 2S', '5S 5S 5S 6S 6S', '3S 3S 3S AS AS')).toBe(2);
  });
});

describe('§9.5 ties go to the play made earlier', () => {
  it('§9.5 identical cards in the led group (three and four decks)', () => {
    const x = ctx(2, 'S');
    expect(win(x, 3, 'QH', 'QH', 'QH')).toBe(0);
    expect(win(x, 4, 'QH QH', 'QH QH')).toBe(0);
    expect(win(x, 3, 'QH', 'QH', 'KH', 'KH')).toBe(2);
  });

  it('§9.5 identical trumping cards: the first trumper keeps it', () => {
    const x = ctx(2, 'S');
    expect(win(x, 2, 'AH', '3S', '3S')).toBe(1);
    expect(win(x, 4, 'AH AH', 'BJ BJ', 'BJ BJ')).toBe(1);
  });

  it('§9.5 sixteen seats, led from seat 9: level cards tie, jokers over-trump, and seats wrap past 15', () => {
    const t = ctx(7, 'S');
    const plays = ['AH', '3H', '7D', '7C', '7S', '7H', '7S', 'SJ', '4H', 'BJ', 'SJ', 'BJ', 'KH', 'AS', '5H', '2C'];
    // seats 9, 10, ..., 15, 0, 1, ..., 8: the first big joker is the tenth play, seat 2
    expect(winFrom(t, 8, 9, 16, plays[0], ...plays.slice(1))).toBe(2);
    expect(winFrom(t, 8, 9, 16, plays[0], ...plays.slice(1, 7))).toBe(13); // the first 7S, seat 13
    expect(winFrom(t, 8, 9, 16, plays[0], ...plays.slice(1, 4))).toBe(11); // 7D (seat 11) ties 7C
  });

  it('§9.5 a trick with only the lead is the leader\'s; an empty play never wins', () => {
    const x = ctx(2, 'S');
    expect(winFrom(x, 1, 15, 16, '3H')).toBe(15);
    const plays: Play[] = [{ seat: 3, cards: c('3H') }, { seat: 0, cards: [] }];
    expect(trickWinner(leadUnitsOf(c('3H'), x), plays, x)).toBe(3);
  });
});

describe('§9.5 big tables stay usable', () => {
  it('§9.5 sixteen players, ten decks: fifteen 30-card trumping plays against a mixed throw resolve quickly', () => {
    const x = ctx(2, 'S');
    expect(allowedDecks(16)).toContain(10);
    expect(tableMath(16, 10).hand).toBe(32);
    // a 30-card hearts throw: triple tractor, pairs, singles
    const lead = 'AH AH AH KH KH KH QH QH QH 10H 10H 8H 8H 6H 6H 4H 4H JH 9H 7H 5H 3H JH 9H 7H 5H 3H 9H 7H 5H';
    const units = canonicalSplit(c(lead), x);
    const size = units.reduce((n, u) => n + u.width * u.length, 0);
    expect(size).toBe(30);
    // trumpers drawn from the trump group, each built to match, all from ten decks
    const trumpKinds = ['3S', '4S', '5S', '6S', '7S', '8S', '9S', '10S', 'JS', 'QS', 'KS', 'AS', '2H', '2C', '2D', '2S', 'SJ', 'BJ'];
    const rng = (() => {
      let s = 7;
      return () => (s = (s * 48271) % 2147483647) / 2147483647;
    })();
    const leadIds = c(lead);
    const used = new Set<CardId>(leadIds);
    const pool: CardId[] = buildDeck(10).filter((id) => !used.has(id) && trumpKinds.includes(formatCards([id])));
    const plays: Play[] = [{ seat: 0, cards: leadIds }];
    let left = pool.slice();
    for (let seat = 1; seat < 16; seat++) {
      // dense: three to five neighbouring kinds in many copies, then fill to 30
      const start = Math.floor(rng() * 10);
      const kinds = new Set(trumpKinds.slice(start, start + 4).map((t) => k(t)));
      const dense = left.filter((id) => kinds.has(kindOf(id))).slice(0, 22);
      let rest = left.filter((id) => !dense.includes(id));
      const extra: CardId[] = [];
      while (dense.length + extra.length < 30 && rest.length > 0) {
        const i = Math.floor(rng() * rest.length);
        extra.push(rest[i]);
        rest = rest.filter((_, j) => j !== i);
      }
      const cards = [...dense, ...extra];
      plays.push({ seat, cards });
      const taken = new Set(cards);
      left = left.filter((id) => !taken.has(id));
      if (left.length < 30) left = pool.filter((id) => !plays.some((p) => p.cards.includes(id)));
    }
    const t0 = performance.now();
    const winner = trickWinner(units, plays, x);
    const took = performance.now() - t0;
    expect(winner).toBeGreaterThanOrEqual(0);
    expect(took).toBeLessThan(3000);
  }, 20000);
});

// ===========================================================================
// Round probes: the state machine resolves the trick, pays the points and hands the lead on.

describe('§9.5 and section 3 through the round: the winner takes the points and leads next', () => {
  // Level 2, trump spades, a later round with the dealer in the last seat.
  // The dealer leads KH. Seat 0 (after the wrap) and seat n-2 hold no hearts and
  // one trump each; everyone else holds a low heart and must follow hearts.
  const tableSizes = Array.from({ length: 13 }, (_, i) => i + 4);
  const lowHearts = ['3H', '4H', '6H', '7H', '8H', '9H'];

  function scenario(n: number, aTrump: string, bTrump: string) {
    const d = n === 4 ? 1 : defaultDecks(n);
    const dealer = n - 1;
    const A = 0;
    const B = n - 2;
    const prefixes = new Array<string>(n).fill('');
    const fill: (G[] | undefined)[] = new Array(n).fill(undefined);
    prefixes[dealer] = '2S KH';
    prefixes[A] = aTrump;
    prefixes[B] = bTrump;
    fill[A] = ['C', 'D'];
    fill[B] = ['C', 'D'];
    let h = 0;
    for (let seat = 1; seat < B; seat++) prefixes[seat] = lowHearts[Math.floor(h++ / d)];
    const F = Math.floor(n / 2) - 1;
    const kitty = ['QD', 'JD', '9D', '8D', '7D', '6D', '4D'].slice(0, F).join(' ');
    let st = setUp({ n, d, level: 2, trump: 'S', dealer, prefixes, fill, kitty });
    expect(st.turn).toBe(dealer);
    const played: CardId[] = [];
    const lead = pick(st, dealer, 'KH');
    played.push(...lead);
    st = mustStep(playIds(st, lead));
    for (let seat = 0; seat < n - 1; seat++) {
      expect(st.turn).toBe(seat);
      const ids = seat === A ? pick(st, seat, aTrump) : seat === B ? pick(st, seat, bTrump) : [lowestOfSuit(st, seat, 'H')];
      played.push(...ids);
      st = mustStep(playIds(st, ids));
    }
    return { st, A, B, dealer, d, played };
  }

  it.each(tableSizes)('§9.5 %i players: the later, higher trump wins; it takes every point played and leads next', (n) => {
    const { st, B, dealer, played } = scenario(n, '5S', '10S');
    const pts = pointsByRule(played);
    expect(pts).toBeGreaterThanOrEqual(25);
    expect(st.lastTrick).toMatchObject({ winner: B, points: pts });
    expect(st.tricksPlayed).toBe(1);
    expect(st.turn).toBe(B);
    expect(st.piles).toEqual(Array.from({ length: n }, (_, s) => (s === B ? pts : 0)));
    // the winner leads the next trick, and play goes on to the seat after it (the dealer)
    const lead2 = st.hands[B].filter((id) => suitOfKind(kindOf(id)) === 'C').slice(0, 1);
    const next = mustStep(playIds(st, lead2));
    expect(next.turn).toBe(dealer);
  });

  it.each(tableSizes)('§9.5 %i players: a lower over-trump fails, so the seat after the wrap keeps the trick', (n) => {
    const { st, A, played } = scenario(n, '5S', '4S');
    const pts = pointsByRule(played);
    expect(st.lastTrick).toMatchObject({ winner: A, points: pts });
    expect(st.turn).toBe(A);
    expect(st.piles[A]).toBe(pts);
  });

  it.each(tableSizes.filter((n) => n > 4))('§9.5 %i players: an equal trump does not over-trump; the earlier one wins', (n) => {
    const { st, A, played } = scenario(n, '5S', '5S');
    const pts = pointsByRule(played);
    expect(st.lastTrick).toMatchObject({ winner: A, points: pts });
    expect(st.turn).toBe(A);
  });

  it('§9.5 section 3: level-card fives still score; off-suit level fives tie and the first trumper takes the trick (level 5)', () => {
    // 4 players, 1 deck, level 5, trump diamonds. The dealer leads KS. Seats 1 and 2
    // hold no spades and one level card each (5H, 5S); seat 3 must follow with 10S.
    let st = setUp({
      n: 4, d: 1, level: 5, trump: 'D', dealer: 0,
      prefixes: ['KS 5D', '5H', '5S', '10S'],
      fill: [undefined, ['H', 'C'], ['H', 'C'], undefined],
      kitty: 'QC',
    });
    st = mustStep(playText(st, 'KS'));
    st = mustStep(playText(st, '5H'));
    st = mustStep(playText(st, '5S'));
    st = mustStep(playText(st, '10S'));
    expect(st.lastTrick).toMatchObject({ winner: 1, points: 30 });
    expect(st).toMatchObject({ turn: 1, piles: [0, 30, 0, 0] });
  });

  it('§9.5 a trick the dealer wins scores nothing, and the dealer leads again (wrap from seat 3)', () => {
    let st = setUp({
      n: 4, d: 2, level: 9, trump: 'H', dealer: 3,
      prefixes: ['10C 5C', 'KC', 'QC 3C', '9H AC'],
      kitty: 'JS',
    });
    // seats 0..2 hold clubs; the dealer's AC is the highest club; every club follower plays one
    const played: CardId[] = [];
    const go = (text: string) => {
      const ids = pick(st, st.turn!, text);
      played.push(...ids);
      st = mustStep(playIds(st, ids));
    };
    go('AC');
    go('10C');
    go('KC');
    expect(play(st, 2, pick(st, 2, 'QC'))).toMatchObject({ ok: true });
    go('3C');
    expect(st.lastTrick).toMatchObject({ winner: 3, points: pointsByRule(played) });
    expect(st.lastTrick!.points).toBe(20);
    expect(st).toMatchObject({ turn: 3, piles: [0, 0, 0, 0] });
  });

  it('§9.5 first round: the declarer deals and leads; a trump that over-trumps an off-suit level card wins', () => {
    // 5 players, 2 decks, everyone level 2. Seat 2 declares 2H and so deals.
    let st = setUp({
      n: 5, d: 2, level: 2, trump: 'H', dealer: null, declarer: 2,
      prefixes: ['', '', '2H AS', '2D', '2H'],
      fill: [undefined, undefined, undefined, ['C', 'D'], ['C', 'D']],
      kitty: 'QD',
    });
    expect(st).toMatchObject({ dealer: 2, turn: 2, firstRound: true, trump: 'H' });
    const played: CardId[] = [];
    const go = (ids: CardId[]) => {
      played.push(...ids);
      st = mustStep(playIds(st, ids));
    };
    go(pick(st, 2, 'AS'));
    go(pick(st, 3, '2D')); // seat 3: no spades, an off-suit level card trumps
    go(pick(st, 4, '2H')); // seat 4: the trump-suit level card over-trumps
    for (const seat of [0, 1]) {
      expect(st.turn).toBe(seat);
      const spades = st.hands[seat].filter((id) => groupOf(kindOf(id), ctxOf(st)) === 'S');
      go(spades.length > 0 ? [lowestOfSuit(st, seat, 'S')] : [st.hands[seat].find((id) => groupOf(kindOf(id), ctxOf(st)) !== 'T') ?? st.hands[seat][0]]);
    }
    const pts = pointsByRule(played);
    expect(st.lastTrick).toMatchObject({ winner: 4, points: pts });
    expect(st.turn).toBe(4);
    expect(st.piles[4]).toBe(pts);
  });

  it('§9.5 via the round: a throw that stood as triple + pair (8.1 example) is beaten only by a trump triple + pair', () => {
    // 5 players, 3 decks, level 10, trump spades. The dealer throws 3D3D3D 2D2D. Seat 1
    // holds a single AD and no other diamond, so the canonical split (tractor + single)
    // is beaten and the throw stands as triple + pair. Seats 2-4 hold no diamonds.
    let st = setUp({
      n: 5, d: 3, level: 10, trump: 'S', dealer: 0,
      prefixes: ['3D 3D 3D 2D 2D 10S', 'AD', 'QS QS KS KS 2S', '5S 5S 5S 6S 6S', '3S 3S 3S AS AS'],
      fill: [['D', 'C', 'H', 'T'], ['H', 'C', 'T'], ['H', 'C', 'T'], ['H', 'C', 'T'], ['H', 'C', 'T']],
    });
    const lead = play(st, 0, pick(st, 0, '3D 3D 3D 2D 2D'));
    expect(lead.ok).toBe(true);
    st = mustStep(lead);
    expect(st.trick!.failedThrow).toBeNull();
    expect(shapes(st.trick!.units)).toEqual([[3, 1], [2, 1]]);
    const played: CardId[] = [...st.trick!.plays[0].cards];
    // seat 1 plays its only diamond and four other cards
    const ad = pick(st, 1, 'AD');
    const others1 = st.hands[1].filter((id) => !ad.includes(id)).slice(0, 4);
    played.push(...ad, ...others1);
    st = mustStep(playIds(st, [...ad, ...others1]));
    for (const text of ['QS QS KS KS 2S', '5S 5S 5S 6S 6S', '3S 3S 3S AS AS']) {
      const ids = pick(st, st.turn!, text);
      played.push(...ids);
      st = mustStep(playIds(st, ids));
    }
    // seat 2 matches only the canonical shapes; seat 3's triple 5S tops seat 4's triple 3S
    const pts = pointsByRule(played);
    expect(st.lastTrick).toMatchObject({ winner: 3, points: pts });
    expect(st.turn).toBe(3);
    expect(st.piles[3]).toBe(pts);
  });

  it('§9.5 via the round: a failed throw\'s forced pair is a one-unit lead, beaten by a higher pair in its suit', () => {
    // 4 players, 2 decks, level 2, trump spades. The dealer throws AH AH QH QH; seat 2 holds
    // KH KH, so the throw is forced to QH QH, and seat 2's KH KH wins it.
    let st = setUp({
      n: 4, d: 2, level: 2, trump: 'S', dealer: 0,
      prefixes: ['AH AH QH QH 2S', '3H 4H', 'KH KH', '6H 7H'],
      fill: [['H', 'T', 'C', 'D'], ['C', 'D', 'T'], ['C', 'D', 'T'], ['C', 'D', 'T']],
    });
    const lead = play(st, 0, pick(st, 0, 'AH AH QH QH'));
    expect(lead.ok && lead.events[0]).toEqual({ type: 'throwFailed', seat: 0, beatenBy: 2 });
    st = mustStep(lead);
    expect(formatCards(st.trick!.plays[0].cards)).toBe('QH QH');
    st = mustStep(playText(st, '3H 4H'));
    st = mustStep(playText(st, 'KH KH'));
    st = mustStep(playText(st, '6H 7H'));
    expect(st.lastTrick).toMatchObject({ winner: 2, points: 20 });
    expect(st).toMatchObject({ turn: 2, piles: [0, 0, 20, 0] });
    // the aces taken back stay in the dealer's hand
    expect(st.hands[0].filter((id) => formatCards([id]) === 'AH')).toHaveLength(2);
  });

  it('§9.5 via the round: no-trump, an attacker trumps a plain pair with a level pair and is over-trumped by small jokers', () => {
    // 6 players, 3 decks, level 7, no-trump (seat 0 declares two small jokers and deals).
    let st = setUp({
      n: 6, d: 3, level: 7, trump: 'NT', dealer: 0,
      prefixes: ['9C 9C SJ SJ', '3C', '7H 7H', '7D 7S', 'BJ BJ', '5C'],
      fill: [undefined, undefined, ['S', 'H', 'D'], ['S', 'H', 'D'], ['S', 'H', 'D'], undefined],
    });
    expect(ctxOf(st)).toEqual(ctx(7, 'NT'));
    st = mustStep(playText(st, '9C 9C'));
    // seat 1 holds clubs: it must follow with clubs
    const s1play = someLegalFollow(st.trick!.units, st.hands[1], ctxOf(st));
    const played: CardId[] = [...st.trick!.plays[0].cards, ...s1play];
    st = mustStep(playIds(st, s1play));
    for (const text of ['7H 7H', '7D 7S', 'BJ BJ']) {
      const ids = pick(st, st.turn!, text);
      played.push(...ids);
      st = mustStep(playIds(st, ids));
    }
    const s5play = someLegalFollow(st.trick!.units, st.hands[5], ctxOf(st));
    played.push(...s5play);
    st = mustStep(playIds(st, s5play));
    // seat 2's level pair trumps; 7D 7S is no pair; seat 4's big jokers over-trump, unless seat 1 or 5 matched higher in clubs (they cannot beat a trump)
    const pts = pointsByRule(played);
    expect(st.lastTrick).toMatchObject({ winner: 4, points: pts });
    expect(st.turn).toBe(4);
    expect(st.piles[4]).toBe(pts);
  });
});

describe('section 3 points as the engine counts them in a trick', () => {
  it('§3 every 5, 10 and K scores at any level, level cards and trump included; jokers score nothing', () => {
    for (const level of [2, 5, 10, 13, 14]) {
      const cards = c('5S 5H 10C 10D KS KH 2C AD SJ BJ 3S');
      expect(pointsOf(cards)).toBe(pointsByRule(cards));
      expect(pointsOf(cards)).toBe(50);
      void level;
    }
  });
});

// Keep a reference so an unused import does not hide a missing export.
void bestMatch;

// ===========================================================================
// Differential probe: trickWinner against a reference written from the rules
// text alone (7.1 groups, 7.2 positions, 8 units, 9.5 winner). The reference
// has its own positions and its own exhaustive unit search; it uses none of
// the engine's unit helpers. Only the lead's units come from the engine
// (canonicalSplit, section 8.1, outside this slice).

type RefTrump = Suit | 'NT';
const SUIT_LETTERS: Suit[] = ['S', 'H', 'C', 'D'];

function refSuit(kind: number): Suit | null {
  return kind >= 52 ? null : SUIT_LETTERS[Math.floor(kind / 13)];
}
function refRank(kind: number): number | null {
  return kind >= 52 ? null : (kind % 13) + 2;
}
function refGroup(kind: number, L: number, X: RefTrump): string {
  const s = refSuit(kind);
  if (s === null) return 'T';
  if (refRank(kind) === L) return 'T';
  if (s === X) return 'T';
  return s;
}
// 7.2: plain ranks 2..A with L removed; trump: suit X ranks, then off-suit level
// cards (one position), then X's level card, small joker, big joker.
function refPos(kind: number, L: number, X: RefTrump): number {
  const ladder = [2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14].filter((r) => r !== L);
  const top = X === 'NT' ? -1 : ladder.length - 1; // last position of the trump-suit ranks
  if (kind === 52) return X === 'NT' ? 1 : top + 3;
  if (kind === 53) return X === 'NT' ? 2 : top + 4;
  const r = refRank(kind)!;
  const s = refSuit(kind)!;
  if (r === L) {
    if (X === 'NT') return 0;
    return s === X ? top + 2 : top + 1;
  }
  return ladder.indexOf(r);
}

// The best key (highest top among units of keyShape) over every way of splitting
// `cards` into units of exactly `shapeList`, or null when there is none.
function refKey(cards: readonly CardId[], shapeList: { width: number; length: number }[], L: number, X: RefTrump): number | null {
  if (cards.length === 0) return null;
  const groups = new Set(cards.map((id) => refGroup(kindOf(id), L, X)));
  if (groups.size !== 1) return null;
  if (shapeList.reduce((n, s) => n + s.width * s.length, 0) !== cards.length) return null;
  const keyShape = shapeList.slice().sort((a, b) => b.width * b.length - a.width * a.length || b.width - a.width)[0];
  const order = shapeList.slice().sort((a, b) => a.width * a.length - b.width * b.length || a.width - b.width); // smallest first
  const counts = new Map<number, number>();
  for (const id of cards) counts.set(kindOf(id), (counts.get(kindOf(id)) ?? 0) + 1);
  const kindsAt = new Map<number, number[]>();
  for (const kind of counts.keys()) {
    const p = refPos(kind, L, X);
    kindsAt.set(p, [...(kindsAt.get(p) ?? []), kind]);
  }
  const memo = new Map<string, number | null>();
  const go = (i: number): number | null => {
    if (i === order.length) return [...counts.values()].every((n) => n === 0) ? -Infinity : null;
    const id = i + '|' + [...counts.entries()].sort((a, b) => a[0] - b[0]).map(([kk, n]) => `${kk}:${n}`).join(',');
    if (memo.has(id)) return memo.get(id)!;
    const { width: w, length: len } = order[i];
    const isKey = w === keyShape.width && len === keyShape.length;
    let best: number | null = null;
    for (const topPos of kindsAt.keys()) {
      // choose one kind at each of topPos, topPos-1, ..., topPos-len+1 with >= w copies
      const choose = (depth: number, taken: number[]): void => {
        if (depth === len) {
          for (const kk of taken) counts.set(kk, counts.get(kk)! - w);
          const rest = go(i + 1);
          for (const kk of taken) counts.set(kk, counts.get(kk)! + w);
          if (rest !== null) {
            const here = isKey ? Math.max(rest, topPos) : rest;
            if (best === null || here > best) best = here;
          }
          return;
        }
        for (const kk of kindsAt.get(topPos - depth) ?? []) {
          if (counts.get(kk)! - (taken.filter((t) => t === kk).length * w) >= w) choose(depth + 1, [...taken, kk]);
        }
      };
      choose(0, []);
    }
    memo.set(id, best);
    return best;
  };
  return go(0);
}

function refWinner(leadUnits: readonly Unit[], plays: readonly Play[], L: number, X: RefTrump): number {
  const lead = plays[0].cards;
  const ledGroup = refGroup(kindOf(lead[0]), L, X);
  const shapeList = leadUnits.map((u) => ({ width: u.width, length: u.length }));
  const leadKey = refKey(lead, shapeList, L, X)!; // the lead read in its own units
  let best = { seat: plays[0].seat, key: leadKey, trumping: false };
  for (const p of plays.slice(1)) {
    const key = refKey(p.cards, shapeList, L, X);
    if (key === null) continue;
    const g = refGroup(kindOf(p.cards[0]), L, X);
    if (g === ledGroup) {
      if (leadUnits.length === 1 && !best.trumping && key > best.key) best = { seat: p.seat, key, trumping: false };
    } else if (g === 'T' && ledGroup !== 'T') {
      if (!best.trumping || key > best.key) best = { seat: p.seat, key, trumping: true };
    }
  }
  return best.seat;
}

describe('§9.5 differential: trickWinner agrees with a reference written from the rules text', () => {
  it('§9.5 random tricks at levels 2..A, every trump and no-trump, 1 to 5 decks, 4 to 16 seats', () => {
    let s = 20261128;
    const rnd = () => (s = (s * 48271) % 2147483647) / 2147483647;
    const pickOne = <T,>(xs: readonly T[]): T => xs[Math.floor(rnd() * xs.length)];
    const trumps: RefTrump[] = ['S', 'H', 'C', 'D', 'NT'];
    let total = 0;
    let trumped = 0;
    let inGroupWins = 0;
    let throws = 0;
    const mismatches: string[] = [];

    // A random unit of this shape from `avail` (ids) in group g, by the reference's positions.
    const buildUnit = (avail: CardId[], g: string, w: number, len: number, L: number, X: RefTrump): CardId[] | null => {
      const byPos = new Map<number, Map<number, CardId[]>>();
      for (const id of avail) {
        const kind = kindOf(id);
        if (refGroup(kind, L, X) !== g) continue;
        const p = refPos(kind, L, X);
        const m = byPos.get(p) ?? new Map<number, CardId[]>();
        m.set(kind, [...(m.get(kind) ?? []), id]);
        byPos.set(p, m);
      }
      const tops = [...byPos.keys()].filter((top) => {
        for (let d = 0; d < len; d++) {
          const m = byPos.get(top - d);
          if (!m || ![...m.values()].some((ids) => ids.length >= w)) return false;
        }
        return true;
      });
      if (tops.length === 0) return null;
      const top = pickOne(tops);
      const out: CardId[] = [];
      for (let d = 0; d < len; d++) {
        const options = [...byPos.get(top - d)!.values()].filter((ids) => ids.length >= w);
        out.push(...pickOne(options).slice(0, w));
      }
      return out;
    };

    for (let round = 0; round < 1500; round++) {
      const L = 2 + Math.floor(rnd() * 13);
      const X = pickOne(trumps);
      const decks = 1 + Math.floor(rnd() * 5);
      const n = 4 + Math.floor(rnd() * 13);
      const x: Ctx = { level: L, trump: X };
      let avail = buildDeck(decks);
      const take = (ids: CardId[]) => {
        const t = new Set(ids);
        avail = avail.filter((id) => !t.has(id));
      };
      const groupsPresent = ['T', 'S', 'H', 'C', 'D'].filter((g) => avail.some((id) => refGroup(kindOf(id), L, X) === g));
      const ledGroup = rnd() < 0.3 ? 'T' : pickOne(groupsPresent.filter((g) => g !== 'T'));
      // the lead: one to three random units of the led group
      const shapePool: [number, number][] = [[1, 1], [2, 1], [2, 2], [2, 3]];
      if (decks >= 3) shapePool.push([3, 1], [3, 2]);
      if (decks >= 4) shapePool.push([4, 1], [4, 2]);
      const lead: CardId[] = [];
      const unitCount = rnd() < 0.5 ? 1 : 2 + Math.floor(rnd() * 2);
      for (let u = 0; u < unitCount; u++) {
        const [w, len] = pickOne(shapePool);
        const cards = buildUnit(avail, ledGroup, w, len, L, X);
        if (cards) {
          lead.push(...cards);
          take(cards);
        }
      }
      if (lead.length === 0) continue;
      const leadUnits = canonicalSplit(lead, x);
      if (leadUnits.length > 1) throws++;
      const size = lead.length;
      const first = Math.floor(rnd() * n);
      const plays: Play[] = [{ seat: first, cards: lead }];
      const followers = Math.min(n - 1, 2 + Math.floor(rnd() * 5));
      for (let f = 1; f <= followers; f++) {
        const mode = rnd();
        const target = ledGroup === 'T' ? 'T' : rnd() < 0.6 ? 'T' : ledGroup;
        let cards: CardId[] | null = null;
        if (mode < 0.55) {
          // built to match the lead's shapes
          const built: CardId[] = [];
          let scratch = avail.slice();
          for (const u of leadUnits) {
            const got = buildUnit(scratch, target, u.width, u.length, L, X);
            if (!got) break;
            built.push(...got);
            const t = new Set(got);
            scratch = scratch.filter((id) => !t.has(id));
          }
          if (built.length === size) {
            cards = built;
            if (mode < 0.12) {
              // swap one card for another card of the same group
              const others = scratch.filter((id) => refGroup(kindOf(id), L, X) === target);
              if (others.length > 0) cards = [...built.slice(1), pickOne(others)];
            }
          }
        }
        if (cards === null) {
          const fromGroup = rnd() < 0.7 ? avail.filter((id) => refGroup(kindOf(id), L, X) === target) : avail.slice();
          if (fromGroup.length < size) continue;
          const shuffled = fromGroup.slice();
          for (let i = shuffled.length - 1; i > 0; i--) {
            const j = Math.floor(rnd() * (i + 1));
            [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
          }
          cards = shuffled.slice(0, size);
        }
        take(cards);
        plays.push({ seat: (first + f) % n, cards });
      }
      const got = trickWinner(leadUnits, plays, x);
      const want = refWinner(leadUnits, plays, L, X);
      total++;
      const winnerPlay = plays.find((p) => p.seat === want)!;
      if (want !== first) {
        if (refGroup(kindOf(winnerPlay.cards[0]), L, X) === ledGroup) inGroupWins++;
        else trumped++;
      }
      if (got !== want && mismatches.length < 10) {
        mismatches.push(
          `L=${L} X=${X} decks=${decks} lead=${formatCards(lead)} units=${JSON.stringify(shapes(leadUnits))} ` +
            plays.map((p) => `[${p.seat}] ${formatCards(p.cards)}`).join(' | ') + ` engine=${got} reference=${want}`,
        );
      }
    }
    expect(mismatches).toEqual([]);
    expect(total).toBeGreaterThan(1200);
    expect(trumped).toBeGreaterThan(100);
    expect(inGroupWins).toBeGreaterThan(50);
    expect(throws).toBeGreaterThan(300);
  }, 120000);
});

// ===========================================================================
// Room probe: real rooms played by the engine's bots, through applyIntent and
// tick. After every step: each finished trick's winner, points, pile and next
// leader, and the seat every viewer is shown as winning a trick in progress,
// are checked against the reference above.

import { applyIntent } from '../../src/room/room';
import type { RoomState } from '../../src/room/types';
import { buildView } from '../../src/room/view';
import { act, env, lobbyOf, must as mustRoom, playRound, seeded } from '../room/helpers';

describe('§9.5 through the room: every trick of bot-played games, 4 to 16 seats, first and later rounds', () => {
  const tables: [number, number | 'auto'][] = [[4, 2], [4, 1], [5, 3], [6, 'auto'], [7, 3], [9, 'auto'], [12, 6], [16, 10]];
  it.each(tables)('§9.5 %i players, decks %s: winner, points, pile and next leader of every trick match the rules', (n, decks) => {
    const names = Array.from({ length: n }, (_, i) => `P${i + 1}`);
    let { state: s, conns } = lobbyOf(names);
    if (decks !== 'auto') s = mustRoom(act(s, conns[0], { t: 'settings', decks })).state;
    s = mustRoom(act(s, conns[0], { t: 'start' })).state;
    let tricks = 0;
    let viewsChecked = 0;
    let trumpedTricks = 0;
    let prev: RoomState | null = null;
    const check = (st: RoomState) => {
      const r = st.round;
      const pr = prev?.round ?? null;
      if (r !== null && pr !== null && r.tricksPlayed === pr.tricksPlayed + 1 && r.lastTrick !== null) {
        const t = r.lastTrick;
        const x = ctxOf(r);
        expect(t.winner).toBe(refWinner(t.units, t.plays, x.level, x.trump));
        expect(t.points).toBe(pointsByRule(t.plays.flatMap((p) => p.cards)));
        if (r.phase === 'playing') expect(r.turn).toBe(t.winner);
        else expect(r.turn).toBeNull();
        const onDealerSide = t.winner === r.dealer || r.friends.includes(t.winner);
        if (onDealerSide) expect(r.piles[t.winner]).toBe(0);
        else expect(r.piles[t.winner]).toBe(pr.piles[t.winner] + t.points);
        for (let seat = 0; seat < r.piles.length; seat++) {
          if (seat === t.winner) continue;
          const nowFriend = r.friends.includes(seat) && !pr.friends.includes(seat);
          expect(r.piles[seat]).toBe(nowFriend ? 0 : pr.piles[seat]);
        }
        const ledGroup = groupOf(kindOf(t.plays[0].cards[0]), x);
        const wp = t.plays.find((p) => p.seat === t.winner)!;
        if (ledGroup !== 'T' && groupOf(kindOf(wp.cards[0]), x) === 'T') trumpedTricks++;
        tricks++;
      }
      if (r !== null && r.trick !== null && r.phase === 'playing') {
        const x = ctxOf(r);
        const want = refWinner(r.trick.units, r.trick.plays, x.level, x.trump);
        for (const viewer of [st.players[0].id, st.players[n - 1].id]) {
          const v = buildView(st, viewer, new Set<string>(), 'test');
          expect(v.round!.trick!.winning).toBe(want);
          expect(v.round!.trick!.points).toBe(pointsByRule(r.trick.plays.flatMap((p) => p.cards)));
        }
        viewsChecked++;
      }
      prev = st;
    };
    const rng = seeded(1000 + n * 17 + (decks === 'auto' ? 0 : decks));
    let driven = playRound(s, conns, rng, { after: check });
    s = driven.state;
    // two later rounds: a known dealer and that dealer's level
    for (let round = 2; round <= 3 && s.phase === 'roundEnd'; round++) {
      prev = null;
      s = mustRoom(applyIntent(s, conns[0], { t: 'nextRound' }, env(driven.now + 1000, [], round))).state;
      expect(s.round!.firstRound).toBe(false);
      driven = playRound(s, conns, rng, { now: driven.now + 1000, after: check });
      s = driven.state;
    }
    expect(tricks).toBeGreaterThan(0);
    expect(viewsChecked).toBeGreaterThan(0);
    console.log(`room probe n=${n} decks=${decks}: tricks=${tricks} views=${viewsChecked} trumped=${trumpedTricks} hand=${s.round!.math.hand}`);
    expect(tricks).toBeGreaterThanOrEqual(s.round!.math.hand);
  }, 120000);
});

describe('§9.5 more level ranks and the level rank inside tractors', () => {
  it('§9.5 level K: QH-AH is a plain tractor (K skipped); off-suit KH with KS forms a trump tractor that trumps it', () => {
    const t = ctx(13, 'S');
    expect(shapes(canonicalSplit(c('QH QH AH AH'), t))).toEqual([[2, 2]]);
    expect(win(t, 2, 'QH QH AH AH', 'JH JH 10H 10H')).toBe(0);
    expect(win(t, 4, 'JH JH QH QH', 'QH QH AH AH')).toBe(1);
    expect(win(t, 2, 'JH JH QH QH', 'KH KH KS KS')).toBe(1); // 12, 13
    expect(win(t, 2, 'JH JH QH QH', 'AS AS KH KH', 'KD KD KS KS')).toBe(2); // 11-12, then 12-13
    expect(win(t, 2, 'JH JH QH QH', 'KD KD KS KS', 'AS AS KH KH')).toBe(1);
  });

  it('§9.5 level 3: trump-suit tractors skip the level rank (2S-4S), and plain 2-4 tractors are trumped by them', () => {
    const t = ctx(3, 'S');
    expect(win(t, 2, '2H 2H 4H 4H', '2S 2S 4S 4S')).toBe(1);
    expect(win(t, 2, '2H 2H 4H 4H', '2S 2S 4S 4S', '5S 5S 6S 6S')).toBe(2); // top 3 over top 1
    expect(win(t, 2, '2H 2H 4H 4H', '2S 2S 5S 5S')).toBe(0); // 4 lies between: two pairs
    expect(win(t, 2, '2H 2H 4H 4H', '3H 3H 3D 3D')).toBe(0); // off-suit level pairs at one position
  });

  it('§8 / §9.5 the rules\' own tractors trump a plain three-pair tractor: AS-AS 7H-7H 7S-7S, and 7S-7S SJ-SJ BJ-BJ', () => {
    const t = ctx(7, 'S');
    expect(win(t, 2, '3H 3H 4H 4H 5H 5H', 'AS AS 7H 7H 7S 7S')).toBe(1);
    expect(win(t, 4, '3H 3H 4H 4H 5H 5H', 'AS AS 7H 7H 7S 7S', '7S 7S SJ SJ BJ BJ')).toBe(2);
    expect(win(t, 2, '3H 3H 4H 4H 5H 5H', '7H 7H 7D 7D 7S 7S')).toBe(0); // 7H 7H and 7D 7D share a position
  });
});

describe('the reference itself reproduces the rules examples (so the differential is meaningful)', () => {
  const refWin = (x: Ctx, decks: number, lead: string, ...rest: string[]) => {
    const parts = parseTogether([lead, ...rest], decks);
    const plays: Play[] = parts.map((cards, i) => ({ seat: i, cards }));
    return refWinner(leadUnitsOf(parts[0], x), plays, x.level, x.trump);
  };
  it('§9.5 reference: consequences, trumping, over-trumping, keys, ties', () => {
    const s = ctx(2, 'H');
    expect(refWin(s, 2, '3S 3S 4S 4S 5S 5S', 'AS AS KS KS 9S 9S')).toBe(0);
    expect(refWin(s, 2, 'AS AS KS KS', '4S 4S 5S 5S')).toBe(0);
    expect(refWin(s, 2, '4S 4S 5S 5S', 'AS AS KS KS')).toBe(1);
    const t = ctx(7, 'S');
    expect(refWin(t, 2, '9H 9H', 'AS AS', '7D 7D', '7C 7C', '7S 7S', '7H 7H')).toBe(4);
    expect(refWin(t, 2, '3H 3H 4H 4H 5H 5H', 'AS AS 7H 7H 7S 7S')).toBe(1);
    expect(refWin(t, 2, '3H 3H 4H 4H 5H 5H', '7H 7H 7D 7D 7S 7S')).toBe(0);
    const x = ctx(2, 'S');
    expect(refWin(x, 3, 'AH AH AH KH KH KH 9H 9H 8H 8H 7H 7H', '3S 3S 3S 4S 4S 4S JS JS QS QS KS KS', '5S 5S 5S 6S 6S 6S 7S 7S 8S 8S 9S 9S')).toBe(2);
    expect(refWin(x, 2, 'KH KH 9H', 'AH AH 10H')).toBe(0);
    expect(refWin(x, 2, 'AH', '3S', '3S')).toBe(1);
    expect(refWin(ctx(7, 'NT'), 3, 'AS', '7H', '7D', 'SJ', '7S', 'BJ', 'BJ')).toBe(5);
  });
});
