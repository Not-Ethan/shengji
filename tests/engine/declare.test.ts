import { describe, expect, it } from 'vitest';
import { BIG_JOKER, SMALL_JOKER, SUITS, buildDeck, isJokerKind, kindOf, makeKind, rankOfKind, shuffle } from '../../src/engine/cards';
import type { CardId, Kind } from '../../src/engine/cards';
import { checkDeclare, declarationTrump, declareOptions, flipKitty, isStronger } from '../../src/engine/declare';
import type { Declaration } from '../../src/engine/declare';
import { formatCards } from '../../src/engine/notation';
import { c, k } from '../helpers';

const L = 7;
const d = (seat: number, text: string): Declaration => ({ seat, kind: kindOf(c(text)[0]!), count: c(text).length });
const chk = (standing: Declaration | null, seat: number, cards: string, hand = cards) =>
  checkDeclare(standing, seat, c(cards), c(hand), L);
const shown = (text: string) => ({ kind: k(text.split(' ')[0]!), count: text.split(' ').length });

function seededRng(seed: number): () => number {
  let s = seed;
  return () => (s = (s * 16807) % 2147483647) / 2147483647;
}

describe('the plan examples', () => {
  it('accepts first declarations', () => {
    expect(chk(null, 1, '7H')).toEqual({ ok: true, declaration: d(1, '7H') });
    expect(chk(null, 1, 'SJ SJ')).toMatchObject({ ok: true });
    expect(declarationTrump(d(1, '7H'))).toBe('H');
    expect(declarationTrump(d(1, 'SJ SJ'))).toBe('NT');
  });

  it('rejects malformed declarations', () => {
    expect(chk(null, 1, 'SJ')).toEqual({ ok: false, error: 'too-few-jokers' });
    expect(chk(null, 1, '7H 7D')).toEqual({ ok: false, error: 'not-identical' });
    expect(chk(null, 1, '8H 8H')).toEqual({ ok: false, error: 'not-level-or-joker' });
    expect(chk(null, 1, '7H 7H', '7H 3D')).toEqual({ ok: false, error: 'not-in-hand' });
    expect(chk(null, 1, 'SJ BJ')).toEqual({ ok: false, error: 'not-identical' });
  });

  it('overrides only with something stronger', () => {
    expect(chk(d(1, '7H'), 2, '7S')).toEqual({ ok: false, error: 'not-stronger' });
    expect(chk(d(1, '7H'), 2, '7S 7S')).toMatchObject({ ok: true });
    expect(chk(d(1, '7H'), 2, 'SJ SJ')).toMatchObject({ ok: true });
    expect(chk(d(1, '7H 7H'), 2, '7S 7S')).toEqual({ ok: false, error: 'not-stronger' });
    expect(chk(d(1, '7H 7H'), 2, 'SJ SJ')).toMatchObject({ ok: true });
    expect(chk(d(1, 'SJ SJ'), 2, 'BJ BJ')).toMatchObject({ ok: true });
    expect(chk(d(1, 'BJ BJ'), 2, 'SJ SJ')).toEqual({ ok: false, error: 'not-stronger' });
    expect(chk(d(1, 'SJ SJ'), 2, '7S 7S 7S')).toMatchObject({ ok: true });
  });

  it('lets the declarer reinforce but not switch', () => {
    expect(chk(d(1, '7H'), 1, '7H 7H')).toMatchObject({ ok: true });
    expect(chk(d(1, '7H'), 1, '7H')).toEqual({ ok: false, error: 'not-stronger' });
    expect(chk(d(1, '7H'), 1, '7S 7S')).toEqual({ ok: false, error: 'cannot-switch' });
    expect(chk(d(1, '7H'), 1, 'SJ SJ')).toEqual({ ok: false, error: 'cannot-switch' });
  });

  it('lists what a hand can declare right now', () => {
    const hand = c('7S 7S 7D SJ SJ BJ 3H');
    expect(declareOptions(null, 0, hand, L)).toEqual([
      { kind: k('7S'), count: 2 },
      { kind: k('7S'), count: 1 },
      { kind: k('7D'), count: 1 },
      { kind: k('SJ'), count: 2 },
    ]);
    expect(declareOptions(d(1, '7H'), 0, hand, L)).toEqual([
      { kind: k('7S'), count: 2 },
      { kind: k('SJ'), count: 2 },
    ]);
    expect(declareOptions(d(0, '7S'), 0, hand, L)).toEqual([{ kind: k('7S'), count: 2 }]);
  });

  it('flips the kitty when nobody declared', () => {
    expect(flipKitty(c('3D SJ 7C 9H'), L)).toEqual({ trump: 'C', revealed: c('3D SJ 7C') });
    expect(flipKitty(c('3D KH KS 9H'), L)).toEqual({ trump: 'H', revealed: c('3D KH KS 9H') });
    expect(flipKitty(c('SJ BJ SJ BJ'), L).trump).toBe('NT');
  });
});

describe('declarationTrump (rules 6.1)', () => {
  it('is the suit of a level card in every suit', () => {
    for (const suit of SUITS) expect(declarationTrump({ kind: makeKind(suit, L) })).toBe(suit);
    expect(declarationTrump({ kind: makeKind('D', 14) })).toBe('D');
    expect(declarationTrump({ kind: makeKind('C', 2) })).toBe('C');
  });

  it('is no-trump for either joker', () => {
    expect(declarationTrump({ kind: SMALL_JOKER })).toBe('NT');
    expect(declarationTrump({ kind: BIG_JOKER })).toBe('NT');
  });
});

describe('isStronger (rules 6.2)', () => {
  it('prefers more cards whatever they are', () => {
    expect(isStronger(shown('7H 7H'), shown('BJ'))).toBe(true);
    expect(isStronger(shown('7S 7S 7S'), shown('BJ BJ'))).toBe(true);
    expect(isStronger(shown('BJ BJ'), shown('7S 7S 7S'))).toBe(false);
    expect(isStronger(shown('7H 7H'), shown('7H'))).toBe(true);
  });

  it('with the same count: big joker over small joker over level cards', () => {
    expect(isStronger(shown('SJ SJ'), shown('7H 7H'))).toBe(true);
    expect(isStronger(shown('BJ BJ'), shown('7H 7H'))).toBe(true);
    expect(isStronger(shown('BJ BJ'), shown('SJ SJ'))).toBe(true);
    expect(isStronger(shown('7H 7H'), shown('SJ SJ'))).toBe(false);
    expect(isStronger(shown('SJ SJ'), shown('BJ BJ'))).toBe(false);
  });

  it('never prefers the same count of level cards in another suit, or the same declaration', () => {
    expect(isStronger(shown('7S'), shown('7H'))).toBe(false);
    expect(isStronger(shown('7H'), shown('7S'))).toBe(false);
    expect(isStronger(shown('7D 7D'), shown('7C 7C'))).toBe(false);
    for (const t of ['7H', '7H 7H', 'SJ SJ', 'BJ BJ BJ']) expect(isStronger(shown(t), shown(t))).toBe(false);
  });
});

describe('checkDeclare', () => {
  it('checks in the order the plan gives', () => {
    // not-identical before not-in-hand
    expect(chk(null, 1, '7H 7D', '3C')).toEqual({ ok: false, error: 'not-identical' });
    // not-in-hand before not-level-or-joker
    expect(chk(null, 1, '8H', '3C')).toEqual({ ok: false, error: 'not-in-hand' });
    // not-level-or-joker before anything about the standing declaration
    expect(chk(d(1, '7H'), 1, '8H 8H')).toEqual({ ok: false, error: 'not-level-or-joker' });
    // too-few-jokers before cannot-switch and not-stronger
    expect(chk(d(1, '7H'), 1, 'SJ')).toEqual({ ok: false, error: 'too-few-jokers' });
    expect(chk(d(1, 'SJ SJ'), 2, 'BJ')).toEqual({ ok: false, error: 'too-few-jokers' });
  });

  it('rejects an empty declaration', () => {
    expect(chk(null, 1, '', '7H')).toEqual({ ok: false, error: 'not-identical' });
  });

  it('counts a card shown twice only once', () => {
    const [sevenH] = c('7H');
    expect(checkDeclare(null, 1, [sevenH!, sevenH!], c('7H 7H'), L)).toEqual({ ok: false, error: 'not-in-hand' });
  });

  it('rejects ids that are not cards in the hand', () => {
    expect(checkDeclare(null, 1, [-1], c('7H'), L)).toEqual({ ok: false, error: 'not-in-hand' });
    expect(checkDeclare(null, 1, [1.5], c('7H'), L)).toEqual({ ok: false, error: 'not-in-hand' });
    expect(checkDeclare(null, 1, [Number.NaN], c('7H'), L)).toEqual({ ok: false, error: 'not-in-hand' });
  });

  it('uses the level it is given', () => {
    expect(checkDeclare(null, 0, c('AS'), c('AS 3D'), 14)).toEqual({ ok: true, declaration: d(0, 'AS') });
    expect(checkDeclare(null, 0, c('2C 2C'), c('2C 2C'), 2)).toEqual({ ok: true, declaration: d(0, '2C 2C') });
    expect(checkDeclare(null, 0, c('7H'), c('7H'), 8)).toEqual({ ok: false, error: 'not-level-or-joker' });
  });

  it('records the seat, the kind and the number of cards shown', () => {
    expect(chk(d(1, '7H'), 3, 'BJ BJ BJ')).toEqual({ ok: true, declaration: d(3, 'BJ BJ BJ') });
    expect(chk(d(1, '7H'), 1, '7H 7H 7H')).toEqual({ ok: true, declaration: d(1, '7H 7H 7H') });
  });

  it('lets another player override with the same card shown in greater number', () => {
    expect(chk(d(1, '7H'), 2, '7H 7H')).toEqual({ ok: true, declaration: d(2, '7H 7H') });
    expect(chk(d(1, '7H'), 2, '7H')).toEqual({ ok: false, error: 'not-stronger' });
    expect(chk(d(1, 'BJ BJ'), 2, 'BJ BJ')).toEqual({ ok: false, error: 'not-stronger' });
  });

  it('never lets level cards beat the same number of jokers', () => {
    expect(chk(d(1, 'SJ SJ'), 2, '7S 7S')).toEqual({ ok: false, error: 'not-stronger' });
    expect(chk(d(1, 'BJ BJ'), 2, '7S 7S')).toEqual({ ok: false, error: 'not-stronger' });
  });

  it('lets an overridden player override back with something stronger', () => {
    // seat 1 declared 7H, seat 2 overrode with 7S 7S; now seat 1 is just another player
    expect(chk(d(2, '7S 7S'), 1, 'SJ SJ')).toMatchObject({ ok: true });
    expect(chk(d(2, '7S 7S'), 1, '7H 7H 7H')).toMatchObject({ ok: true });
    expect(chk(d(2, '7S 7S'), 1, '7H 7H')).toEqual({ ok: false, error: 'not-stronger' });
  });

  it('lets the declarer reinforce jokers but not switch between jokers', () => {
    expect(chk(d(1, 'SJ SJ'), 1, 'SJ SJ SJ')).toEqual({ ok: true, declaration: d(1, 'SJ SJ SJ') });
    expect(chk(d(1, 'SJ SJ'), 1, 'BJ BJ')).toEqual({ ok: false, error: 'cannot-switch' });
    expect(chk(d(1, 'SJ SJ'), 1, 'BJ BJ BJ')).toEqual({ ok: false, error: 'cannot-switch' });
    expect(chk(d(1, '7H'), 1, '7S 7S 7S')).toEqual({ ok: false, error: 'cannot-switch' });
  });
});

describe('declareOptions', () => {
  it('is empty when the hand has nothing to declare with', () => {
    expect(declareOptions(null, 0, [], L)).toEqual([]);
    expect(declareOptions(null, 0, c('8H 8H 3D SJ BJ'), L)).toEqual([]);
  });

  it('lists jokers only in twos or more, small before big', () => {
    expect(declareOptions(null, 0, c('SJ SJ SJ BJ BJ'), L)).toEqual([
      { kind: SMALL_JOKER, count: 3 },
      { kind: SMALL_JOKER, count: 2 },
      { kind: BIG_JOKER, count: 2 },
    ]);
  });

  it('lists only what beats another seat\'s declaration', () => {
    expect(declareOptions(d(1, 'SJ SJ'), 0, c('SJ SJ SJ BJ BJ 7H 7H'), L)).toEqual([
      { kind: SMALL_JOKER, count: 3 },
      { kind: BIG_JOKER, count: 2 },
    ]);
    expect(declareOptions(d(1, 'BJ BJ BJ'), 0, c('SJ SJ SJ BJ BJ 7H 7H 7H'), L)).toEqual([]);
  });

  it('agrees with checkDeclare on random hands and standing declarations', () => {
    const rng = seededRng(11);
    const pick = (n: number) => Math.floor(rng() * n);
    let withOptions = 0;
    for (let round = 0; round < 400; round++) {
      const decks = 1 + pick(6);
      const level = 2 + pick(13);
      const deck = shuffle(buildDeck(decks), rng);
      const hand = deck.slice(0, 5 + pick(30));
      let standing: Declaration | null = null;
      if (rng() < 0.75) {
        const kinds: Kind[] = [...SUITS.map((s) => makeKind(s, level)), SMALL_JOKER, BIG_JOKER];
        const kind = kinds[pick(kinds.length)]!;
        const min = isJokerKind(kind) ? 2 : 1;
        standing = { seat: pick(5), kind, count: min + pick(Math.max(1, decks - min + 1)) };
      }
      const seat = pick(5);
      const options = declareOptions(standing, seat, hand, level);

      const held: Record<number, CardId[]> = {};
      for (const id of hand) (held[kindOf(id)] ??= []).push(id);
      const accepted: { kind: Kind; count: number }[] = [];
      for (const [kindKey, ids] of Object.entries(held)) {
        const kind = Number(kindKey);
        for (let count = 1; count <= ids.length; count++) {
          // the highest copies, so the result cannot depend on which copies are shown
          const r = checkDeclare(standing, seat, ids.slice(ids.length - count), hand, level);
          if (r.ok) {
            expect(r.declaration).toEqual({ seat, kind, count });
            accepted.push({ kind, count });
          }
        }
      }
      expect(options).toEqual(accepted.sort((a, b) => a.kind - b.kind || b.count - a.count));
      if (options.length > 0) withOptions++;
      for (const o of options) {
        expect(isJokerKind(o.kind) || rankOfKind(o.kind) === level).toBe(true);
        if (standing && standing.seat !== seat) expect(isStronger(o, standing)).toBe(true);
        if (standing && standing.seat === seat) expect(o.kind === standing.kind && o.count > standing.count).toBe(true);
      }
    }
    expect(withOptions).toBeGreaterThan(50); // the comparison is not vacuous
  });
});

describe('flipKitty (rules 6.4)', () => {
  it('stops at the first level card turned up', () => {
    expect(flipKitty(c('7S 3D 7H'), L)).toEqual({ trump: 'S', revealed: c('7S') });
    expect(flipKitty(c('BJ SJ 9C 7D 7S'), L)).toEqual({ trump: 'D', revealed: c('BJ SJ 9C 7D') });
    expect(flipKitty(c('3D KC AD'), 14)).toEqual({ trump: 'D', revealed: c('3D KC AD') });
  });

  it('without a level card, takes the suit of the highest rank, earliest on ties', () => {
    expect(flipKitty(c('QD QS 3H 4C'), L)).toEqual({ trump: 'D', revealed: c('QD QS 3H 4C') });
    expect(flipKitty(c('9C AH KS 2D'), L).trump).toBe('H');
    expect(flipKitty(c('3D KC KH 2S'), 14).trump).toBe('C'); // aces are level cards, so K is the highest
    expect(flipKitty(c('5C 6D 4H 3S'), 2).trump).toBe('D');
  });

  it('ignores jokers when finding the highest rank', () => {
    expect(flipKitty(c('BJ 3D SJ 4C BJ'), L)).toEqual({ trump: 'C', revealed: c('BJ 3D SJ 4C BJ') });
  });

  it('turns up everything for an all-joker kitty and plays no-trump', () => {
    expect(flipKitty(c('SJ BJ SJ BJ'), L)).toEqual({ trump: 'NT', revealed: c('SJ BJ SJ BJ') });
  });

  it('reveals the very ids of the kitty, in order, without touching it', () => {
    const kitty = c('3D 3D 9H 9H 7C 7C');
    const before = kitty.slice();
    const r = flipKitty(kitty, L);
    expect(formatCards(r.revealed)).toBe('3D 3D 9H 9H 7C');
    expect(r.revealed).toEqual(kitty.slice(0, 5));
    expect(r.revealed).not.toBe(kitty);
    expect(kitty).toEqual(before);
    const noLevel = c('3D 3D 9H 9H');
    const all = flipKitty(noLevel, L);
    expect(all).toEqual({ trump: 'H', revealed: noLevel });
    expect(all.revealed).not.toBe(noLevel);
    expect(JSON.parse(JSON.stringify(all))).toEqual(all);
  });
});

describe('review probes', () => {
  it('level rank 2: the 2 of every suit declares, other ranks do not', () => {
    const hand = c('2S 2H 2H 2C 2D 2D 2D SJ SJ BJ 3S AH');
    expect(declareOptions(null, 0, hand, 2)).toEqual([
      { kind: k('2S'), count: 1 },
      { kind: k('2H'), count: 2 },
      { kind: k('2H'), count: 1 },
      { kind: k('2C'), count: 1 },
      { kind: k('2D'), count: 3 },
      { kind: k('2D'), count: 2 },
      { kind: k('2D'), count: 1 },
      { kind: SMALL_JOKER, count: 2 },
    ]);
    expect(checkDeclare(null, 0, c('3S'), hand, 2)).toEqual({ ok: false, error: 'not-level-or-joker' });
    expect(checkDeclare(null, 0, c('AH'), hand, 2)).toEqual({ ok: false, error: 'not-level-or-joker' });
    expect(declarationTrump({ kind: k('2D') })).toBe('D');
  });

  it('level rank A: aces declare, kings and twos do not', () => {
    const hand = c('AS AS KS AD 2D');
    expect(declareOptions(null, 0, hand, 14)).toEqual([
      { kind: k('AS'), count: 2 },
      { kind: k('AS'), count: 1 },
      { kind: k('AD'), count: 1 },
    ]);
    expect(checkDeclare(null, 0, c('KS'), hand, 14)).toEqual({ ok: false, error: 'not-level-or-joker' });
    expect(checkDeclare(null, 0, c('2D'), hand, 14)).toEqual({ ok: false, error: 'not-level-or-joker' });
    expect(checkDeclare(d(1, 'AD'), 0, c('AS AS'), hand, 14)).toEqual({ ok: true, declaration: d(0, 'AS AS') });
  });

  it('off-suit level cards are not identical and one of another suit never overrides', () => {
    expect(chk(null, 1, '7S 7H')).toEqual({ ok: false, error: 'not-identical' });
    expect(chk(null, 1, '7S 7H 7C 7D')).toEqual({ ok: false, error: 'not-identical' });
    expect(declareOptions(d(1, '7H'), 2, c('7S 7C 7D'), L)).toEqual([]);
    expect(declareOptions(d(1, '7H'), 2, c('7S 7C 7D 7D'), L)).toEqual([{ kind: k('7D'), count: 2 }]);
    expect(declareOptions(null, 2, c('7S 7H 7C 7D'), L)).toEqual([
      { kind: k('7S'), count: 1 },
      { kind: k('7H'), count: 1 },
      { kind: k('7C'), count: 1 },
      { kind: k('7D'), count: 1 },
    ]);
  });

  it('three or more decks: triples, quads and wider joker sets', () => {
    expect(chk(d(1, '7H 7H 7H'), 2, 'BJ BJ BJ')).toEqual({ ok: true, declaration: d(2, 'BJ BJ BJ') });
    expect(chk(d(1, '7H 7H 7H'), 2, 'SJ SJ SJ')).toEqual({ ok: true, declaration: d(2, 'SJ SJ SJ') });
    expect(chk(d(1, '7H 7H 7H'), 2, 'BJ BJ')).toEqual({ ok: false, error: 'not-stronger' });
    expect(chk(d(1, '7H 7H 7H'), 2, '7S 7S 7S')).toEqual({ ok: false, error: 'not-stronger' });
    expect(chk(d(1, '7H 7H 7H'), 2, '7S 7S 7S 7S')).toEqual({ ok: true, declaration: d(2, '7S 7S 7S 7S') });
    expect(chk(d(1, 'BJ BJ BJ'), 2, '7C 7C 7C 7C')).toEqual({ ok: true, declaration: d(2, '7C 7C 7C 7C') });
    expect(chk(d(1, 'SJ SJ SJ SJ'), 2, 'BJ BJ BJ BJ')).toEqual({ ok: true, declaration: d(2, 'BJ BJ BJ BJ') });
    expect(chk(d(1, 'BJ BJ BJ BJ'), 2, 'SJ SJ SJ SJ')).toEqual({ ok: false, error: 'not-stronger' });
    expect(chk(d(1, 'BJ BJ BJ BJ BJ BJ BJ'), 2, '7D 7D 7D 7D 7D 7D 7D 7D')).toMatchObject({ ok: true });
    expect(chk(d(1, 'SJ SJ SJ'), 1, 'SJ SJ SJ SJ')).toEqual({ ok: true, declaration: d(1, 'SJ SJ SJ SJ') });
    expect(chk(d(1, 'SJ SJ SJ'), 1, 'BJ BJ BJ BJ')).toEqual({ ok: false, error: 'cannot-switch' });
    expect(chk(d(1, '7H 7H 7H'), 1, '7H 7H')).toEqual({ ok: false, error: 'not-stronger' });
  });

  it('only seat identity matters: first and last seat of a 16-seat table', () => {
    expect(chk(d(0, '7H'), 15, '7H 7H')).toEqual({ ok: true, declaration: d(15, '7H 7H') });
    expect(chk(d(15, '7H'), 0, '7S 7S')).toEqual({ ok: true, declaration: d(0, '7S 7S') });
    expect(chk(d(15, '7H'), 15, '7S 7S')).toEqual({ ok: false, error: 'cannot-switch' });
    expect(chk(d(0, '7H'), 0, 'BJ BJ')).toEqual({ ok: false, error: 'cannot-switch' });
  });

  it('isStronger is a strict order over every kind class and count', () => {
    const all: { kind: Kind; count: number }[] = [];
    for (const kind of [k('7S'), k('7H'), k('7D'), SMALL_JOKER, BIG_JOKER]) {
      for (let count = 1; count <= 8; count++) all.push({ kind, count });
    }
    const cls = (x: Kind) => (x === BIG_JOKER ? 2 : x === SMALL_JOKER ? 1 : 0);
    for (const a of all) {
      for (const b of all) {
        const ab = isStronger(a, b);
        const ba = isStronger(b, a);
        expect(ab && ba).toBe(false);
        expect(ab).toBe(a.count > b.count || (a.count === b.count && cls(a.kind) > cls(b.kind)));
        if (!ab && !ba) expect(a.count === b.count && cls(a.kind) === cls(b.kind)).toBe(true);
        for (const x of all) if (ab && isStronger(b, x)) expect(isStronger(a, x)).toBe(true);
      }
    }
  });

  it('agrees with a rules oracle on random shown cards, including mixed and missing ones', () => {
    const rng = seededRng(97);
    const pick = (n: number) => Math.floor(rng() * n);
    const cls = (x: Kind) => (x === BIG_JOKER ? 2 : x === SMALL_JOKER ? 1 : 0);
    type R = ReturnType<typeof checkDeclare>;
    const oracle = (standing: Declaration | null, seat: number, cards: CardId[], hand: CardId[], level: number): R => {
      if (cards.length === 0 || cards.some((id) => kindOf(id) !== kindOf(cards[0]!))) return { ok: false, error: 'not-identical' };
      const pool = hand.slice();
      for (const id of cards) {
        const i = pool.indexOf(id);
        if (i < 0) return { ok: false, error: 'not-in-hand' };
        pool.splice(i, 1);
      }
      const kind = kindOf(cards[0]!);
      const joker = kind === SMALL_JOKER || kind === BIG_JOKER;
      if (!joker && (kind % 13) + 2 !== level) return { ok: false, error: 'not-level-or-joker' };
      if (joker && cards.length < 2) return { ok: false, error: 'too-few-jokers' };
      const mine = { seat, kind, count: cards.length };
      if (standing === null) return { ok: true, declaration: mine };
      if (standing.seat === seat) {
        if (standing.kind !== kind) return { ok: false, error: 'cannot-switch' };
        return mine.count > standing.count ? { ok: true, declaration: mine } : { ok: false, error: 'not-stronger' };
      }
      const stronger = mine.count > standing.count || (mine.count === standing.count && cls(kind) > cls(standing.kind));
      return stronger ? { ok: true, declaration: mine } : { ok: false, error: 'not-stronger' };
    };
    const seen = new Set<string>();
    for (let round = 0; round < 3000; round++) {
      const decks = 1 + pick(8);
      const level = 2 + pick(13);
      const deck = shuffle(buildDeck(decks), rng);
      const hand = deck.slice(0, pick(34));
      const declarable = [...SUITS.map((s) => makeKind(s, level)), SMALL_JOKER, BIG_JOKER];
      let cards: CardId[];
      const mode = pick(4);
      if (mode === 0) {
        // copies of one declarable kind, some maybe not in the hand
        const kind = declarable[pick(declarable.length)]!;
        cards = shuffle(buildDeck(decks).filter((id) => kindOf(id) === kind), rng).slice(0, 1 + pick(decks));
      } else if (mode === 1) {
        // copies of one kind the hand holds
        const kind = hand.length ? kindOf(hand[pick(hand.length)]!) : declarable[0]!;
        const ids = hand.filter((id) => kindOf(id) === kind);
        cards = ids.slice(0, 1 + pick(Math.max(1, ids.length)));
      } else if (mode === 2) {
        cards = shuffle(hand, rng).slice(0, pick(4));
      } else {
        cards = deck.slice(0, 1 + pick(3));
      }
      let standing: Declaration | null = null;
      if (rng() < 0.7) {
        const kind = declarable[pick(declarable.length)]!;
        const min = kind === SMALL_JOKER || kind === BIG_JOKER ? 2 : 1;
        standing = { seat: pick(4), kind, count: min + pick(Math.max(1, decks - min + 1)) };
      }
      const seat = pick(4);
      const got = checkDeclare(standing, seat, cards, hand, level);
      expect(got).toEqual(oracle(standing, seat, cards, hand, level));
      seen.add(got.ok ? 'ok' : got.error);
    }
    expect([...seen].sort()).toEqual(
      ['cannot-switch', 'not-identical', 'not-in-hand', 'not-level-or-joker', 'not-stronger', 'ok', 'too-few-jokers'],
    );
  });

  it('does not mutate or keep its inputs, and its results are plain JSON', () => {
    const standing: Declaration = Object.freeze({ seat: 2, kind: k('7H'), count: 1 });
    const hand = Object.freeze(c('7S 7S 7H SJ SJ 3D'));
    const shownCards = Object.freeze(c('7S 7S'));
    const r = checkDeclare(standing, 1, shownCards, hand, L);
    expect(r).toEqual({ ok: true, declaration: d(1, '7S 7S') });
    expect(r.ok && r.declaration).not.toBe(standing);
    expect(JSON.parse(JSON.stringify(r))).toEqual(r);
    const opts = declareOptions(standing, 1, hand, L);
    expect(JSON.parse(JSON.stringify(opts))).toEqual(opts);
    const kitty = Object.freeze(c('3D 9H 7C 2S'));
    expect(flipKitty(kitty, L)).toEqual({ trump: 'C', revealed: c('3D 9H 7C') });
    expect(formatCards(kitty)).toBe('3D 9H 7C 2S');
  });

  it('flipKitty edge cases: level card last, level 2, level A, jokers first', () => {
    expect(flipKitty(c('3D 9H KS 7C'), L)).toEqual({ trump: 'C', revealed: c('3D 9H KS 7C') });
    expect(flipKitty(c('AS KD 2C 3H'), 2)).toEqual({ trump: 'C', revealed: c('AS KD 2C') });
    expect(flipKitty(c('KS QH AD 3C'), 14)).toEqual({ trump: 'D', revealed: c('KS QH AD') });
    expect(flipKitty(c('AS 3C'), 14)).toEqual({ trump: 'S', revealed: c('AS') });
    expect(flipKitty(c('SJ BJ SJ 7H 7S'), L)).toEqual({ trump: 'H', revealed: c('SJ BJ SJ 7H') });
    expect(flipKitty(c('2S AH 3C KD'), L)).toEqual({ trump: 'H', revealed: c('2S AH 3C KD') });
    expect(flipKitty(c('BJ QC SJ QH 4D'), L)).toEqual({ trump: 'C', revealed: c('BJ QC SJ QH 4D') });
    expect(flipKitty(c('6S 8H 5D 6C'), L)).toEqual({ trump: 'H', revealed: c('6S 8H 5D 6C') });
  });
});
