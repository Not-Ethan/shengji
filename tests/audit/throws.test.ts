// Rules audit probes for docs/rules.md sections 9.1 (leading) and 9.2 (throws).
//
// Everything goes through what the app really calls: resolveLead (exported from
// src/engine/index, and the function round.play calls for every lead) and the
// round state machine itself (play), so that only behaviour a real lead can
// reach is judged.

import { describe, expect, it } from 'vitest';
import {
  buildDeck,
  bury,
  call,
  closeDeclarations,
  defaultDecks,
  formatCards,
  kindOf,
  play,
  resolveLead,
  startRound,
  tableMath,
} from '../../src/engine/index';
import type { Call, CardId, Ctx, RoundState, Step, Trump } from '../../src/engine/index';
import { c, ctx, dealAll, k } from '../helpers';

// ---------------------------------------------------------------------------
// Helpers

const tokens = (text: string): string[] => text.trim().split(/\s+/).filter((t) => t !== '');
const times = (token: string, n: number): string => Array.from({ length: n }, () => token).join(' ');

// Every hand parsed together, so repeats of a kind across hands are different
// physical copies. Refuses more copies of a kind than there are decks.
function table(hands: readonly string[], decks: number): CardId[][] {
  const all = c(hands.join(' '));
  for (const id of all) if (id >= 54 * decks) throw new Error(`more copies of ${formatCards([id])} than ${decks} decks hold`);
  let at = 0;
  return hands.map((h) => {
    const n = tokens(h).length;
    const ids = all.slice(at, at + n);
    at += n;
    return ids;
  });
}

// The ids for this text out of a hand, matching kinds.
function pick(hand: readonly CardId[], text: string): CardId[] {
  const left = [...hand];
  return tokens(text).map((t) => {
    const kind = k(t);
    const i = left.findIndex((id) => kindOf(id) === kind);
    if (i < 0) throw new Error(`${t} is not in the hand`);
    return left.splice(i, 1)[0];
  });
}

// `n` seats, the given ones holding the given cards, the rest holding nothing
// of interest.
function seats(n: number, given: Record<number, string>): string[] {
  return Array.from({ length: n }, (_, s) => given[s] ?? '');
}

interface LeadOut {
  units: string[];
  played: string;
  failed: null | { seat: number; attempted: string; forced: string; beatenBy: number };
}

// resolveLead as round.play calls it: the leader's cards, every seat's hand.
function lead(x: Ctx, decks: number, hands: readonly string[], leader: number, throwText: string): LeadOut | string {
  const hs = table(hands, decks);
  const r = resolveLead(pick(hs[leader], throwText), leader, hs, x);
  if (!r.ok) return r.error;
  return {
    units: r.units.map((u) => formatCards(u.cards)),
    played: formatCards([...r.played].sort((a, b) => a - b)),
    failed:
      r.failedThrow === null
        ? null
        : {
            seat: r.failedThrow.seat,
            attempted: formatCards([...r.failedThrow.attempted].sort((a, b) => a - b)),
            forced: formatCards(r.failedThrow.forced),
            beatenBy: r.failedThrow.beatenBy,
          },
  };
}

const sortedText = (text: string): string => formatCards([...c(text)].sort((a, b) => a - b));

const must = (s: Step): RoundState => {
  if (!s.ok) throw new Error(s.error);
  return s.state;
};
const eventsOf = (s: Step) => {
  if (!s.ok) throw new Error(s.error);
  return s.events;
};

// A round in the playing phase, reached through the real flow (startRound, the
// deal, the declaration window, burying, calling), then fast-forwarded to a
// mid-round position: every hand holds exactly these cards (all the same size,
// as at the start of any trick), the trump is fixed as given, the buried kitty
// is `kitty` (or cards nobody holds), and `turn` (default: the dealer) leads.
function midRound(o: {
  players: number;
  decks: number;
  levels?: number[];
  dealer: number | null;
  trump: Trump;
  hands: string[];
  kitty?: string;
  calls?: Call[];
  turn?: number;
}): RoundState {
  const math = tableMath(o.players, o.decks);
  const levels = o.levels ?? new Array<number>(o.players).fill(2);
  let s = dealAll(startRound({ math, levels, dealer: o.dealer, deck: buildDeck(o.decks) }));
  s = must(closeDeclarations(s));
  const dealer = s.dealer!;
  s = must(bury(s, dealer, s.hands[dealer].slice(0, math.kitty)));
  const parsed = table(o.kitty === undefined ? o.hands : [...o.hands, o.kitty], o.decks);
  const hs = parsed.slice(0, o.hands.length);
  if (hs.length !== o.players) throw new Error('one hand per seat');
  if (hs.some((h) => h.length !== hs[0].length)) throw new Error(`hands of different sizes: ${hs.map((h) => h.length).join(',')}`);
  const used = new Set(parsed.flat());
  const kitty = o.kitty === undefined ? buildDeck(o.decks).filter((id) => !used.has(id)).slice(0, math.kitty) : parsed[o.hands.length];
  s = { ...s, hands: hs, trump: o.trump, kitty };
  const present = new Set(parsed.flat().map(kindOf));
  const calls: Call[] =
    o.calls ??
    Array.from({ length: 54 }, (_, kind) => kind)
      .filter((kind) => !present.has(kind))
      .slice(0, math.friends)
      .map((kind) => ({ kind, together: 1, occurrence: 1 }));
  s = must(call(s, dealer, calls));
  return o.turn === undefined ? s : { ...s, turn: o.turn };
}

// Plays the cards (text, matched to the seat's hand) for the seat whose turn it is.
function playText(s: RoundState, text: string): Step {
  return play(s, s.turn!, pick(s.hands[s.turn!], text));
}

// ---------------------------------------------------------------------------
// 9.1 Leading

describe('§9.1 leading: any cards of one group, as one unit or a throw', () => {
  it('§9.1 trump-suit cards, off-suit level cards of several suits and both jokers are one group and may be led together', () => {
    const r = lead(ctx(7, 'S'), 2, ['3S 7H 7D 7S SJ BJ', '4H', '5C', '6D'], 0, '3S 7H 7D 7S SJ BJ');
    expect(r).toEqual({ units: ['BJ', 'SJ', '7S', '7H', '7D', '3S'], played: sortedText('3S 7H 7D 7S SJ BJ'), failed: null });
  });

  it('§9.1 level 2, no-trump: a 2 and a card of its printed suit are two groups, so the lead is refused', () => {
    expect(lead(ctx(2, 'NT'), 2, ['2H AH', '', '', ''], 0, '2H AH')).toBe('mixed-groups');
  });

  it('§9.1 level A, no-trump: A♥ K♥ is two groups, while A♥ A♠ and a joker are one', () => {
    expect(lead(ctx(14, 'NT'), 2, ['AH KH', '', '', ''], 0, 'AH KH')).toBe('mixed-groups');
    expect(lead(ctx(14, 'NT'), 2, ['AH AS BJ', '3H', '4C', '5D'], 0, 'AH AS BJ')).toEqual({
      units: ['BJ', 'AS', 'AH'],
      played: sortedText('AH AS BJ'),
      failed: null,
    });
  });

  it('§9.1 through play(): two plain suits, a plain card with a trump, and an empty lead are refused; one group is accepted', () => {
    const s = midRound({
      players: 4,
      decks: 2,
      dealer: 1,
      levels: [2, 9, 2, 2],
      trump: 'D',
      hands: ['3D 4D', 'AH KC', '5H 6H', '7C 8C'],
    });
    expect(s.turn).toBe(1);
    expect(play(s, 1, pick(s.hands[1], 'AH KC'))).toEqual({ ok: false, error: 'mixed-groups' });
    expect(play(s, 1, [])).toEqual({ ok: false, error: 'empty' });
    const t = midRound({ players: 4, decks: 2, dealer: 1, levels: [2, 9, 2, 2], trump: 'D', hands: ['3D 4D', 'AH 9C', '5H 6H', '7C 8C'] });
    // the 9♣ is a level card at level 9: trump, so it cannot go with a heart
    expect(play(t, 1, pick(t.hands[1], 'AH 9C'))).toEqual({ ok: false, error: 'mixed-groups' });
    const u = midRound({ players: 4, decks: 2, dealer: 1, levels: [2, 9, 2, 2], trump: 'D', hands: ['3H 4H', 'AH KH', '5C 6C', '7C 8C'] });
    const ok = playText(u, 'AH KH');
    expect(ok.ok).toBe(true);
    expect(must(ok).trick!.failedThrow).toBeNull();
  });

  it('§9.1 a single unit is played as it is even when another player can beat it (triple tractor, 16 players, 8 decks, no-trump)', () => {
    const hands = seats(16, { 15: '5D 5D 5D 4D 4D 4D', 3: 'AD AD AD KD KD KD' });
    expect(lead(ctx(9, 'NT'), 8, hands, 15, '5D 5D 5D 4D 4D 4D')).toEqual({
      units: ['5D 5D 5D 4D 4D 4D'],
      played: sortedText('5D 5D 5D 4D 4D 4D'),
      failed: null,
    });
  });
});

// ---------------------------------------------------------------------------
// 9.2 What beats a unit: singles

describe('§9.2 beaten singles', () => {
  it('§9.2 level 2, trump hearts: a spade single is beaten by a higher spade held by anyone; a 2♠ is trump and does not count', () => {
    const r = lead(ctx(2, 'H'), 2, ['AS QS 3D', '2S 2S', 'KS', 'AS'], 0, 'AS QS');
    expect(r).toMatchObject({ units: ['QS'], played: 'QS', failed: { seat: 0, forced: 'QS', beatenBy: 2 } });
  });

  it('§9.2 level A, trump spades: plain hearts top out at K, so off-suit aces do not beat a hearts single', () => {
    expect(lead(ctx(14, 'S'), 2, ['KH 10H', 'AH AH 9H', 'AD', '5C'], 0, 'KH 10H')).toEqual({
      units: ['KH', '10H'],
      played: sortedText('KH 10H'),
      failed: null,
    });
    expect(lead(ctx(14, 'S'), 2, ['KH 10H', 'AH AH 9H', 'AD', 'JH'], 0, 'KH 10H')).toMatchObject({
      failed: { forced: '10H', beatenBy: 3 },
    });
  });

  it('§9.2 level 2, no-trump: a small joker beats a 2 in a trump throw; 2s of other suits only tie it', () => {
    expect(lead(ctx(2, 'NT'), 2, ['BJ 2S', 'SJ', 'AS AS', ''], 0, 'BJ 2S')).toMatchObject({
      failed: { forced: '2S', beatenBy: 1 },
    });
    expect(lead(ctx(2, 'NT'), 2, ['BJ 2S', '2H 2D', 'AS AS', ''], 0, 'BJ 2S')).toEqual({
      units: ['BJ', '2S'],
      played: sortedText('BJ 2S'),
      failed: null,
    });
  });

  it('§9.2 two jokers thrown as singles: the small one is beaten by the other big joker, the big one only tied', () => {
    expect(lead(ctx(5, 'D'), 2, ['BJ SJ', '3C', '4C', 'BJ'], 0, 'BJ SJ')).toMatchObject({ failed: { forced: 'SJ', beatenBy: 3 } });
    expect(lead(ctx(5, 'D'), 2, ['BJ SJ', '3C', '4C', 'SJ'], 0, 'BJ SJ')).toMatchObject({ units: ['BJ', 'SJ'], failed: null });
  });
});

// ---------------------------------------------------------------------------
// 9.2 Pairs and wider sets

describe('§9.2 beaten pairs and wider sets', () => {
  it('§9.2 three decks: a claimed pair of queens is beaten by a triple of kings, not by a single king', () => {
    const fails = lead(ctx(2, 'S'), 3, ['AH QH QH', '3D', '4D', 'KH KH KH', '5D'], 0, 'AH QH QH');
    expect(fails).toMatchObject({ units: ['QH QH'], failed: { forced: 'QH QH', beatenBy: 3 } });
    const stands = lead(ctx(2, 'S'), 3, ['AH QH QH', '3D', '4D', 'KH AH', '5D'], 0, 'AH QH QH');
    expect(stands).toMatchObject({ units: ['QH QH', 'AH'], failed: null });
  });

  it('§9.2 level 7, trump spades: a trump pair is not beaten by two off-suit level cards of different suits, but is by an off-suit level pair', () => {
    expect(lead(ctx(7, 'S'), 2, ['SJ AS AS', '7H 7D', '7C', '3D'], 0, 'SJ AS AS')).toMatchObject({ units: ['AS AS', 'SJ'], failed: null });
    expect(lead(ctx(7, 'S'), 2, ['SJ AS AS', '7H 7D', '7C 7C', '3D'], 0, 'SJ AS AS')).toMatchObject({
      failed: { forced: 'AS AS', beatenBy: 2 },
    });
  });

  it('§9.2 four decks: a claimed triple is beaten by a higher quad, not by higher pairs', () => {
    const base = { 1: 'KH KH QH QH', 2: 'JH JH 10H', 0: 'AH 9H 9H 9H' };
    expect(lead(ctx(2, 'S'), 4, seats(7, base), 0, 'AH 9H 9H 9H')).toMatchObject({ units: ['9H 9H 9H', 'AH'], failed: null });
    expect(lead(ctx(2, 'S'), 4, seats(7, { 0: 'AH 9H 9H 9H', 1: 'KH KH QH QH', 5: 'JH JH JH JH' }), 0, 'AH 9H 9H 9H')).toMatchObject({
      failed: { forced: '9H 9H 9H', beatenBy: 5 },
    });
  });

  it('§9.2 five decks: five of a kind beats a claimed four of a kind; two higher triples do not', () => {
    const fails = lead(ctx(2, 'S'), 5, seats(8, { 0: 'AH 8H 8H 8H 8H', 6: times('9H', 5) }), 0, 'AH 8H 8H 8H 8H');
    expect(fails).toMatchObject({ failed: { forced: '8H 8H 8H 8H', beatenBy: 6 } });
    const stands = lead(ctx(2, 'S'), 5, seats(8, { 0: 'AH 8H 8H 8H 8H', 6: `${times('9H', 3)} ${times('10H', 3)}` }), 0, 'AH 8H 8H 8H 8H');
    expect(stands).toMatchObject({ units: ['8H 8H 8H 8H', 'AH'], failed: null });
  });

  it('§9.2 eight decks, 16 players: a set of eight is beaten only by a higher set of eight; the named seat wraps past seat 15', () => {
    const throwText = `AH ${times('QH', 8)}`;
    const stands = lead(ctx(2, 'S'), 8, seats(16, { 9: throwText, 2: times('KH', 7) }), 9, throwText);
    expect(stands).toMatchObject({ units: [times('QH', 8), 'AH'], failed: null });
    const fails = lead(ctx(2, 'S'), 8, seats(16, { 9: throwText, 2: times('KH', 8) }), 9, throwText);
    expect(fails).toMatchObject({ failed: { forced: times('QH', 8), beatenBy: 2 } });
  });
});

// ---------------------------------------------------------------------------
// 9.2 Tractors

describe('§9.2 beaten tractors', () => {
  it('§9.2 four decks: a three-pair tractor contains a higher two-pair tractor and beats Q♥Q♥J♥J♥; one with the same top does not', () => {
    const fails = lead(ctx(2, 'S'), 4, seats(7, { 0: 'AH QH QH JH JH', 4: 'KH KH QH QH JH JH' }), 0, 'AH QH QH JH JH');
    expect(fails).toMatchObject({ failed: { forced: 'QH QH JH JH', beatenBy: 4 } });
    const stands = lead(ctx(2, 'S'), 4, seats(7, { 0: 'AH QH QH JH JH', 4: 'QH QH JH JH 10H 10H' }), 0, 'AH QH QH JH JH');
    expect(stands).toMatchObject({ units: ['QH QH JH JH', 'AH'], failed: null });
  });

  it('§9.2 a claimed three-pair tractor is not beaten by a shorter higher tractor or a lower one', () => {
    const r = lead(ctx(2, 'S'), 2, ['AH QH QH JH JH 10H 10H', 'KH KH', 'AH 9H 9H 8H 8H', '3D'], 0, 'AH QH QH JH JH 10H 10H');
    expect(r).toMatchObject({ units: ['QH QH JH JH 10H 10H', 'AH'], failed: null });
  });

  it('§9.2 four decks: mixed widths count, K♥K♥K♥ Q♥Q♥ holds the pair tractor K♥K♥Q♥Q♥', () => {
    const r = lead(ctx(2, 'S'), 4, seats(7, { 0: 'AH QH QH JH JH', 6: 'KH KH KH QH QH' }), 0, 'AH QH QH JH JH');
    expect(r).toMatchObject({ failed: { forced: 'QH QH JH JH', beatenBy: 6 } });
  });

  it('§9.2 four decks: a tractor of triples is beaten by a higher tractor of quads or triples, not by a longer pair tractor', () => {
    const t = 'AH 9H 9H 9H 8H 8H 8H';
    expect(lead(ctx(2, 'S'), 4, seats(7, { 0: t, 1: 'KH KH QH QH JH JH 10H 10H' }), 0, t)).toMatchObject({
      units: ['9H 9H 9H 8H 8H 8H', 'AH'],
      failed: null,
    });
    expect(lead(ctx(2, 'S'), 4, seats(7, { 0: t, 1: 'KH KH KH KH QH QH QH QH' }), 0, t)).toMatchObject({
      failed: { forced: '9H 9H 9H 8H 8H 8H', beatenBy: 1 },
    });
    expect(lead(ctx(2, 'S'), 4, seats(7, { 0: t, 3: 'KH KH KH QH QH QH' }), 0, t)).toMatchObject({
      failed: { forced: '9H 9H 9H 8H 8H 8H', beatenBy: 3 },
    });
  });

  it('§9.2 a gap that is not the level rank breaks a beating tractor: K♥K♥ J♥J♥ beats 10♥10♥ 9♥9♥ only at level Q', () => {
    const hands = ['AH 10H 10H 9H 9H', 'KH KH JH JH', '3D', '4D'];
    expect(lead(ctx(2, 'S'), 2, hands, 0, 'AH 10H 10H 9H 9H')).toMatchObject({ units: ['10H 10H 9H 9H', 'AH'], failed: null });
    expect(lead(ctx(12, 'S'), 2, hands, 0, 'AH 10H 10H 9H 9H')).toMatchObject({ failed: { forced: '10H 10H 9H 9H', beatenBy: 1 } });
  });

  it('§9.2 level 10: J♥J♥ 9♥9♥ is a tractor; Q♥Q♥ 10♥10♥ is no hearts tractor (the 10s are trump), K♥K♥ Q♥Q♥ beats it', () => {
    expect(lead(ctx(10, 'S'), 2, ['AH JH JH 9H 9H', 'QH QH 10H 10H', '3D', '4D'], 0, 'AH JH JH 9H 9H')).toMatchObject({
      units: ['JH JH 9H 9H', 'AH'],
      failed: null,
    });
    expect(lead(ctx(10, 'S'), 2, ['AH JH JH 9H 9H', 'KH KH QH QH', '3D', '4D'], 0, 'AH JH JH 9H 9H')).toMatchObject({
      failed: { forced: 'JH JH 9H 9H', beatenBy: 1 },
    });
  });

  it('§9.2 the level rank splits a tractor: J♥J♥ 9♥9♥ is one unit at level 10 but a throw of two pairs at level 2', () => {
    const hands = ['JH JH 9H 9H', '10H 10H', '3D', '4D'];
    expect(lead(ctx(2, 'S'), 2, hands, 0, 'JH JH 9H 9H')).toMatchObject({ units: ['9H 9H'], failed: { forced: '9H 9H', beatenBy: 1 } });
    expect(lead(ctx(10, 'S'), 2, hands, 0, 'JH JH 9H 9H')).toMatchObject({ units: ['JH JH 9H 9H'], failed: null });
  });

  it('§9.2 level 4 against level 9: 5♣5♣ 3♣3♣ is one tractor at level 4, two pairs at level 9', () => {
    const hands = ['5C 5C 3C 3C', '3D', '4C 4C', 'AC AC KC KC'];
    expect(lead(ctx(9, 'S'), 2, hands, 0, '5C 5C 3C 3C')).toMatchObject({ failed: { forced: '3C 3C', beatenBy: 2 } });
    expect(lead(ctx(4, 'S'), 2, hands, 0, '5C 5C 3C 3C')).toMatchObject({ units: ['5C 5C 3C 3C'], failed: null });
  });

  it('§9.2 four decks: a beating tractor may span the level gap (5♣5♣ 3♣3♣ at level 4), but not at level 9', () => {
    const hands = seats(7, { 0: 'AC 3C 3C 2C 2C', 3: '5C 5C 3C 3C' });
    expect(lead(ctx(4, 'S'), 4, hands, 0, 'AC 3C 3C 2C 2C')).toMatchObject({ failed: { forced: '3C 3C 2C 2C', beatenBy: 3 } });
    expect(lead(ctx(9, 'S'), 4, hands, 0, 'AC 3C 3C 2C 2C')).toMatchObject({ units: ['3C 3C 2C 2C', 'AC'], failed: null });
  });

  it('§9.2 level 7, trump spades: 8♠8♠ 6♠6♠ is a trump tractor; 10♠10♠ 9♠9♠ beats it, 9♠9♠ 7♠7♠ is no tractor', () => {
    expect(lead(ctx(7, 'S'), 2, ['BJ 8S 8S 6S 6S', '3D', '10S 10S 9S 9S', '4D'], 0, 'BJ 8S 8S 6S 6S')).toMatchObject({
      failed: { forced: '8S 8S 6S 6S', beatenBy: 2 },
    });
    expect(lead(ctx(7, 'S'), 2, ['BJ 8S 8S 6S 6S', '3D', '9S 9S 7S 7S', '4D'], 0, 'BJ 8S 8S 6S 6S')).toMatchObject({
      units: ['8S 8S 6S 6S', 'BJ'],
      failed: null,
    });
  });

  it('§9.2 level 4, trump clubs: the trump-suit level pair sits apart from 5♣5♣ 3♣3♣; a small-joker pair beats it, off-suit level pairs do not', () => {
    const t = '5C 5C 4C 4C 3C 3C';
    expect(lead(ctx(4, 'C'), 2, [t, 'SJ SJ', '3D', '4S'], 0, t)).toMatchObject({ failed: { forced: '4C 4C', beatenBy: 1 } });
    expect(lead(ctx(4, 'C'), 2, [t, '4D 4D 4H 4H', '3D', '5S'], 0, t)).toMatchObject({ units: ['5C 5C 3C 3C', '4C 4C'], failed: null });
  });

  it('§9.2 level 7, trump spades: a length-3 trump tractor is beaten by 7♣7♣ 7♠7♠ SJ SJ, not by two off-suit level pairs below a small-joker pair', () => {
    const t = 'BJ AS AS KS KS QS QS';
    expect(lead(ctx(7, 'S'), 2, [t, '3D', '4D', '7C 7C 7S 7S SJ SJ'], 0, t)).toMatchObject({
      failed: { forced: 'AS AS KS KS QS QS', beatenBy: 3 },
    });
    expect(lead(ctx(7, 'S'), 2, [t, '3D', '4D', '7C 7C 7D 7D SJ SJ'], 0, t)).toMatchObject({
      units: ['AS AS KS KS QS QS', 'BJ'],
      failed: null,
    });
  });

  it('§9.2 no-trump, four decks: 7♥7♥ SJ SJ is beaten by SJ SJ BJ BJ, not by 7♠7♠ SJ SJ (the same top)', () => {
    const t = 'BJ 7H 7H SJ SJ';
    expect(lead(ctx(7, 'NT'), 4, seats(7, { 0: t, 5: 'SJ SJ BJ BJ' }), 0, t)).toMatchObject({
      failed: { forced: 'SJ SJ 7H 7H', beatenBy: 5 },
    });
    expect(lead(ctx(7, 'NT'), 4, seats(7, { 0: t, 5: '7S 7S SJ SJ' }), 0, t)).toMatchObject({
      units: ['SJ SJ 7H 7H', 'BJ'],
      failed: null,
    });
  });

  it('§9.2 level 2, trump diamonds: A♦A♦ with 2♥2♥ and 2♣2♣ is canonically the hearts tractor plus the clubs pair; 2♦2♦ beats the pair', () => {
    const t = 'AD AD 2C 2C 2H 2H';
    expect(lead(ctx(2, 'D'), 2, [t, '3S', '2D 2D', '4S'], 0, t)).toMatchObject({ failed: { forced: '2C 2C', beatenBy: 2 } });
    expect(lead(ctx(2, 'D'), 2, [t, '3S', '2S 2S', '4S'], 0, t)).toMatchObject({ units: ['2H 2H AD AD', '2C 2C'], failed: null });
  });

  it('§9.2 level A: K and 2 are not neighbours, so 2♠2♠ K♠K♠ is two pairs and a 3♠ pair beats the lower one', () => {
    expect(lead(ctx(14, 'H'), 2, ['KS KS 2S 2S', '3S 3S', '4D', '5D'], 0, 'KS KS 2S 2S')).toMatchObject({
      failed: { forced: '2S 2S', beatenBy: 1 },
    });
    expect(lead(ctx(14, 'H'), 2, ['KS KS QS QS', '3S 3S', '4D', '5D'], 0, 'KS KS QS QS')).toMatchObject({ units: ['KS KS QS QS'], failed: null });
  });

  it('§9.2 level 2, trump hearts: A♥A♥ 2♠2♠ is one tractor; with a single 3♥ thrown beside it, the 3♥ is what a 4♥ beats', () => {
    const t = 'AH AH 2S 2S 3H';
    expect(lead(ctx(2, 'H'), 2, [t, '4H', '2C 2C 2D 2D', '5S'], 0, t)).toMatchObject({
      failed: { forced: '3H', beatenBy: 1 },
    });
  });
});

// ---------------------------------------------------------------------------
// 9.2 Only the same group matters

describe('§9.2 only the same group matters', () => {
  it('§9.2 no-trump at level 5: a clubs throw is not beaten by a club-less player holding joker pairs and the 5♣ pair', () => {
    expect(lead(ctx(5, 'NT'), 2, ['AC KC', 'BJ BJ SJ SJ 5C 5C', '5H 5S', 'AH AH'], 0, 'AC KC')).toEqual({
      units: ['AC', 'KC'],
      played: sortedText('AC KC'),
      failed: null,
    });
  });

  it('§9.2 a trump throw is checked against trump only: higher plain pairs do not beat a trump pair, a higher trump pair does', () => {
    expect(lead(ctx(2, 'S'), 2, ['SJ 3S 3S', 'AH AH', 'AD AD KD KD', 'AC AC'], 0, 'SJ 3S 3S')).toMatchObject({
      units: ['3S 3S', 'SJ'],
      failed: null,
    });
    expect(lead(ctx(2, 'S'), 2, ['SJ 3S 3S', 'AH AH', '4S 4S', 'AC AC'], 0, 'SJ 3S 3S')).toMatchObject({
      failed: { forced: '3S 3S', beatenBy: 2 },
    });
  });

  it('§9.2 level 2, trump spades: one off-suit 2 beats both trump-suit singles; the lower one is forced', () => {
    expect(lead(ctx(2, 'S'), 2, ['AS KS', 'AH AH', '3C', '2D'], 0, 'AS KS')).toMatchObject({ failed: { forced: 'KS', beatenBy: 3 } });
  });

  it('§9.2 level 7: a level card of the throw\'s printed suit is trump and beats nothing in it (6♥ and 8♥ are neighbours)', () => {
    expect(lead(ctx(7, 'S'), 2, ['AH 6H', '7H 7H', '3D', '4C'], 0, 'AH 6H')).toMatchObject({ units: ['AH', '6H'], failed: null });
    expect(lead(ctx(7, 'S'), 2, ['AH 6H', '7H 7H', '8H', '4C'], 0, 'AH 6H')).toMatchObject({ failed: { forced: '6H', beatenBy: 2 } });
  });

  it('§9.2 through play(): cards the dealer buried are not held by anyone and beat nothing', () => {
    const s = midRound({
      players: 4,
      decks: 1,
      dealer: 0,
      trump: 'S',
      hands: ['3S 4S', 'AH QH', '3C 4C', '3D 4D'],
      kitty: 'KH 5C 6C 7C 8C 9C',
      turn: 1,
    });
    const step = playText(s, 'AH QH');
    expect(eventsOf(step)).toEqual([{ type: 'played', seat: 1 }]);
    expect(must(step).trick!.units.map((u) => formatCards(u.cards))).toEqual(['AH', 'QH']);
  });
});

// ---------------------------------------------------------------------------
// 9.2 The split a standing throw is played as

describe('§9.2 the split chosen for a standing throw', () => {
  it('§9.2 four decks: Q×4 J×3 is canonically QQQ JJJ + Q; a single K beats the Q, so the next split, QQQQ + JJJ, stands', () => {
    const t = 'QH QH QH QH JH JH JH';
    expect(lead(ctx(2, 'S'), 4, seats(7, { 0: t, 2: 'KH' }), 0, t)).toMatchObject({
      units: ['QH QH QH QH', 'JH JH JH'],
      failed: null,
    });
  });

  it('§9.2 four decks: when a triple of kings also beats JJJ no split stands, and the canonical split forces the single Q', () => {
    const t = 'QH QH QH QH JH JH JH';
    expect(lead(ctx(2, 'S'), 4, seats(7, { 0: t, 2: 'KH KH KH' }), 0, t)).toMatchObject({
      units: ['QH'],
      failed: { forced: 'QH', beatenBy: 2, attempted: sortedText(t) },
    });
  });

  it('§9.2 three decks, level 7, trump spades: 7♥7♥7♥ A♠A♠ K♠K♠ with a 7♠ elsewhere stands as A♠A♠K♠K♠ + 7♥7♥7♥', () => {
    const t = '7H 7H 7H AS AS KS KS';
    expect(lead(ctx(7, 'S'), 3, seats(5, { 0: t, 3: '7S' }), 0, t)).toMatchObject({
      units: ['AS AS KS KS', '7H 7H 7H'],
      failed: null,
    });
  });

  it('§9.2 four decks: K×4 Q×4 J×2 with A♥A♥ elsewhere stands as the three-pair tractor and the two-pair tractor', () => {
    const t = 'KH KH KH KH QH QH QH QH JH JH';
    expect(lead(ctx(2, 'S'), 4, seats(7, { 0: t, 4: 'AH AH' }), 0, t)).toMatchObject({
      units: ['KH KH QH QH JH JH', 'KH KH QH QH'],
      failed: null,
    });
  });

  it('§9.2 the standing throw\'s cards are all played and recorded as the chosen split through play() (followers owe against it)', () => {
    // 7 players, 4 decks, level 2, trump spades. The canonical split QQQ JJJ + Q is beaten
    // (seat 1 holds K♥), the chosen split is QQQQ + JJJ. Seat 2 holds 9999 and must play the
    // quad against the led quad; against the canonical triple tractor the quad is protected.
    const s = midRound({
      players: 7,
      decks: 4,
      dealer: 0,
      trump: 'S',
      hands: [
        'QH QH QH QH JH JH JH 3C',
        'KH 3D 4D 5D 6D 7D 8D 9D',
        '9H 9H 9H 9H AH 5H 4H 3H',
        'SJ SJ SJ SJ 5S 5S 5S 6D',
        '4S 4S 4S 3S 3S 3S BJ 6D',
        '3C 4C 5C 6C 7C 8C 9C 10C',
        '3C 4C 5C 6C 7C 8C 9C 10C',
      ],
    });
    let st = must(playText(s, 'QH QH QH QH JH JH JH'));
    expect(st.trick!.failedThrow).toBeNull();
    expect(st.trick!.units.map((u) => formatCards(u.cards))).toEqual(['QH QH QH QH', 'JH JH JH']);
    expect(st.hands[0].map((id) => formatCards([id]))).toEqual(['3C']);
    st = must(playText(st, 'KH 3D 4D 5D 6D 7D 8D'));
    expect(playText(st, 'AH 5H 4H 3H 9H 9H 9H').ok).toBe(false); // the quad is owed against the led quad
    st = must(playText(st, '9H 9H 9H 9H AH 5H 4H'));
    // a trumping play must match the chosen split (9.5): SJ×4 + 5♠×3 matches QQQQ + JJJ,
    // 4♠4♠4♠3♠3♠3♠ + BJ would match only the canonical triple tractor + single
    st = must(playText(st, 'SJ SJ SJ SJ 5S 5S 5S'));
    st = must(playText(st, '4S 4S 4S 3S 3S 3S BJ'));
    st = must(playText(st, '3C 4C 5C 6C 7C 8C 9C'));
    const last = playText(st, '3C 4C 5C 6C 7C 8C 9C');
    expect(must(last).lastTrick!.winner).toBe(3);
  });
});

// ---------------------------------------------------------------------------
// 9.2 The forced unit: fewest cards, then lowest top, then suit order

describe('§9.2 the forced unit of a failed throw', () => {
  it('§9.2 the beaten unit with the fewest cards is forced, even when a bigger beaten unit has a lower top', () => {
    const t = 'AH QH QH 4H 4H 3H 3H';
    expect(lead(ctx(2, 'S'), 2, [t, 'KH KH 6H 6H 5H 5H', '3D', '4D'], 0, t)).toMatchObject({
      units: ['QH QH'],
      played: 'QH QH',
      failed: { forced: 'QH QH', beatenBy: 1 },
    });
  });

  it('§9.2 level 2, no-trump: two beaten level pairs at the same position, the spade pair is forced (suit order)', () => {
    expect(lead(ctx(2, 'NT'), 2, ['2S 2S 2H 2H BJ', '3D', 'SJ SJ', '4D'], 0, '2S 2S 2H 2H BJ')).toMatchObject({
      failed: { forced: '2S 2S', beatenBy: 2 },
    });
  });

  it('§9.2 level 7, trump hearts: 7♣7♣ and 7♦7♦ both beaten by 7♥7♥: clubs before diamonds; 7♠ before 7♦', () => {
    expect(lead(ctx(7, 'H'), 2, ['7C 7C 7D 7D', '7H 7H', '3D', '4S'], 0, '7C 7C 7D 7D')).toMatchObject({
      failed: { forced: '7C 7C', beatenBy: 1 },
    });
    expect(lead(ctx(7, 'H'), 2, ['7S 7D', '7H', '3D', '4S'], 0, '7S 7D')).toMatchObject({ failed: { forced: '7S', beatenBy: 1 } });
  });

  it('§9.2 level 7, trump clubs: suit order is ♠ ♥ ♣ ♦ whatever the trump suit', () => {
    expect(lead(ctx(7, 'C'), 2, ['7D 7H 7S', '3D', '4D', '7C'], 0, '7D 7H 7S')).toMatchObject({ failed: { forced: '7S', beatenBy: 3 } });
    expect(lead(ctx(7, 'C'), 2, ['7D 7H', '3D', '4D', '7C'], 0, '7D 7H')).toMatchObject({ failed: { forced: '7H', beatenBy: 3 } });
  });

  it('§9.2 level A, no-trump, 16 players, 8 decks: ace pairs beaten by a small-joker pair; the lowest top ties, so the spade pair', () => {
    const t = 'BJ BJ AS AS AH AH';
    expect(lead(ctx(14, 'NT'), 8, seats(16, { 3: t, 7: 'AD AD AD SJ SJ' }), 3, t)).toMatchObject({
      failed: { forced: 'AS AS', beatenBy: 7 },
    });
  });

  it('§9.2 level 7, trump spades: the trump-suit level pair beats an off-suit level pair in a trump throw', () => {
    expect(lead(ctx(7, 'S'), 2, ['BJ 7H 7H', '7S 7S', '3D', '4D'], 0, 'BJ 7H 7H')).toMatchObject({ failed: { forced: '7H 7H', beatenBy: 1 } });
  });

  it('§9.2 three decks: K×3 Q×3 J×2 with A♥A♥ elsewhere fails (every split has a beaten unit) and forces the canonical J♥J♥', () => {
    const t = 'KH KH KH QH QH QH JH JH';
    expect(lead(ctx(2, 'S'), 3, seats(5, { 0: t, 2: 'AH AH' }), 0, t)).toMatchObject({ failed: { forced: 'JH JH', beatenBy: 2 } });
  });
});

// ---------------------------------------------------------------------------
// 9.2 The one player named

describe('§9.2 the one player named as able to beat the forced unit', () => {
  it('§9.2 the named player must beat the forced unit: a higher single does not beat a forced pair, a higher triple does', () => {
    expect(lead(ctx(2, 'S'), 3, ['AH 9H 9H', 'KH QH', 'JH JH JH', '3D', '4D'], 0, 'AH 9H 9H')).toMatchObject({
      failed: { forced: '9H 9H', beatenBy: 2 },
    });
  });

  for (let n = 4; n <= 16; n++) {
    it(`§9.2 ${n} players, ${defaultDecks(n)} decks: the first beater after the leader in play order is named, wrapping round`, () => {
      const d = defaultDecks(n);
      expect(lead(ctx(2, 'S'), d, seats(n, { [n - 1]: 'AH QH', 0: 'KH' }), n - 1, 'AH QH')).toMatchObject({
        failed: { seat: n - 1, forced: 'QH', beatenBy: 0 },
      });
      // leader at seat 2, beaters at seats 1 and n-1: play order is 3, 4, ..., n-1, 0, 1
      expect(lead(ctx(2, 'S'), d, seats(n, { 2: 'AH QH', 1: 'KH', [n - 1]: 'KH' }), 2, 'AH QH')).toMatchObject({
        failed: { seat: 2, forced: 'QH', beatenBy: n - 1 },
      });
    });
  }

  it('§9.2 the named player is never the leader, even when only the leader\'s other cards could beat the unit', () => {
    expect(lead(ctx(2, 'S'), 2, ['KH AH QH', '3D', '4D', 'AH'], 0, 'KH QH')).toMatchObject({ failed: { forced: 'QH', beatenBy: 3 } });
    expect(lead(ctx(2, 'S'), 2, ['KH AH QH', '3D', '4D', '5D'], 0, 'KH QH')).toMatchObject({ units: ['KH', 'QH'], failed: null });
  });
});

// ---------------------------------------------------------------------------
// 9.2 What play() does with a failed throw

describe('§9.2 a failed throw in the round', () => {
  // 5 players, 2 decks, a later round: dealer seat 3 at level A, trump diamonds.
  const base = {
    players: 5,
    decks: 2,
    levels: [5, 9, 2, 14, 7],
    dealer: 3,
    trump: 'D' as Trump,
  };

  it('§9.2 level A, later round: the leader takes the cards back, plays only the forced unit, and the attempt and named player are recorded', () => {
    const s = midRound({
      ...base,
      hands: ['AH AH 9C 10C JC', 'QH 3H 2S 3S 4S', '5S 6S 7S 8S 9S', 'KH KH JH 3C 4C', '4H 5C 6C 7C 8C'],
    });
    expect(s).toMatchObject({ level: 14, dealer: 3, turn: 3 });
    const step = playText(s, 'KH KH JH');
    expect(eventsOf(step)).toEqual([{ type: 'throwFailed', seat: 3, beatenBy: 1 }, { type: 'played', seat: 3 }]);
    let st = must(step);
    expect(formatCards(st.trick!.plays[0].cards)).toBe('JH');
    expect(st.trick!.units.map((u) => formatCards(u.cards))).toEqual(['JH']);
    expect(st.trick!.failedThrow).toMatchObject({ seat: 3, forced: pick(s.hands[3], 'JH'), beatenBy: 1 });
    expect(formatCards([...st.trick!.failedThrow!.attempted].sort((a, b) => a - b))).toBe(sortedText('KH KH JH'));
    expect(formatCards(st.hands[3])).toBe('KH KH 3C 4C');
    expect(st.turn).toBe(4);
    expect(st.piles).toEqual(s.piles); // no point penalty
    // followers owe one card against the forced single, not three
    expect(playText(st, '4H 5C 6C').ok).toBe(false);
    expect(playText(st, '5C')).toEqual({ ok: false, error: 'must-play-all' });
    st = must(playText(st, '4H'));
    st = must(playText(st, 'AH')); // seat 0 has no plain hearts (A♥ is a level card): trumps
    expect(playText(st, '2S')).toEqual({ ok: false, error: 'must-follow' });
    st = must(playText(st, 'QH'));
    const end = playText(st, '5S');
    expect(must(end).lastTrick).toMatchObject({ winner: 0, points: 5, failedThrow: { seat: 3, beatenBy: 1 } });
    expect(must(end).turn).toBe(0);
  });

  it('§9.2 the forced single is a one-unit lead: a higher heart from the named player wins it when nobody trumps', () => {
    const s = midRound({
      ...base,
      hands: ['9C 10C JC QC KC', 'QH 3H 2S 3S 4S', '5S 6S 7S 8S 9S', 'KH KH JH 3C 4C', '4H 5C 6C 7C 8C'],
    });
    let st = must(playText(s, 'KH KH JH'));
    st = must(playText(st, '4H'));
    st = must(playText(st, '9C'));
    st = must(playText(st, 'QH'));
    st = must(playText(st, '5S'));
    expect(st.lastTrick).toMatchObject({ winner: 1, points: 5 });
  });

  it('§9.2 a called card in the forced unit is really played and answers the call', () => {
    const s = midRound({
      players: 4,
      decks: 2,
      dealer: 0,
      trump: 'S',
      hands: ['3S 4S 5S', '3C 4C 5C', 'AH QH 6C', 'KH 3D 4D'],
      calls: [{ kind: k('QH'), together: 1, occurrence: 1 }],
      turn: 2,
    });
    const step = playText(s, 'AH QH');
    expect(eventsOf(step)).toEqual([
      { type: 'throwFailed', seat: 2, beatenBy: 3 },
      { type: 'played', seat: 2 },
      { type: 'friend', seat: 2, call: 0 },
    ]);
    expect(must(step).friends).toEqual([2]);
  });

  it('§9.2 a called card shown in a failed throw but taken back does not answer the call and stays in the hand', () => {
    const s = midRound({
      players: 4,
      decks: 2,
      dealer: 0,
      trump: 'S',
      hands: ['3S 4S 5S 6S 7S 8S 9S', 'AH AH KH KH QH 4H 4H', '5H 5H 3D 4D 5D 6D 7D', '3C 4C 5C 6C 7C 8C 9C'],
      calls: [{ kind: k('QH'), together: 1, occurrence: 1 }],
      turn: 1,
    });
    const step = playText(s, 'QH 4H 4H');
    expect(eventsOf(step)).toEqual([{ type: 'throwFailed', seat: 1, beatenBy: 2 }, { type: 'played', seat: 1 }]);
    const st = must(step);
    expect(formatCards(st.trick!.plays[0].cards)).toBe('4H 4H');
    expect(st.friends).toEqual([]);
    expect(st.calls[0]).toMatchObject({ count: 0, friend: null });
    expect(st.hands[1].some((id) => kindOf(id) === k('QH'))).toBe(true);
  });

  it('§9.2 first round (dealer from the default, level 2): a failed throw by the dealer names the first beater in play order', () => {
    const s = midRound({
      players: 4,
      decks: 2,
      dealer: null,
      trump: 'S',
      hands: ['AC QC 3S', '3H 4H 5H', '3D 4D 5D', 'KC 6H 7H'],
    });
    expect(s).toMatchObject({ firstRound: true, dealer: 0, turn: 0, level: 2 });
    const step = playText(s, 'AC QC');
    expect(eventsOf(step)[0]).toEqual({ type: 'throwFailed', seat: 0, beatenBy: 3 });
  });

  it('§9.2 16 players, 8 decks, through play(): the leader in seat 14 is named against by seat 1 after wrapping', () => {
    const filler = ['3D 4D', '5D 6D', '7D 8D', '9D 10D', 'JD QD', 'KD AD', '3S 4S', '5S 6S', '7S 8S', '9S 10S', 'JS QS', 'KS AS', '6C 7C'];
    const hands = Array.from({ length: 16 }, (_, s) => (s === 14 ? 'AH QH' : s === 1 ? 'KH 3C' : s === 0 ? '4C 5C' : filler.shift()!));
    const s = midRound({ players: 16, decks: 8, dealer: 14, levels: new Array<number>(16).fill(2), trump: 'S', hands });
    const step = playText(s, 'AH QH');
    expect(eventsOf(step)[0]).toEqual({ type: 'throwFailed', seat: 14, beatenBy: 1 });
    expect(must(step).turn).toBe(15);
  });

  it('§9.2 a failed throw on what would have been the last trick: the taken-back card is led later, and the kitty multiplier is the last real lead (1)', () => {
    // 4 players, 1 deck, two cards each. Seat 1 throws A♥ Q♥; seat 2's K♥ beats the queen.
    const s = midRound({
      players: 4,
      decks: 1,
      dealer: 0,
      trump: 'S',
      hands: ['3C 4C', 'AH QH', 'KH 5C', '3D 4D'],
      kitty: 'KC 10C 5D 6C 7C 8C',
      turn: 1,
    });
    let st = must(playText(s, 'AH QH'));
    expect(st.trick!.failedThrow).toMatchObject({ seat: 1, beatenBy: 2 });
    expect(st.piles).toEqual([0, 0, 0, 0]);
    st = must(playText(st, 'KH'));
    st = must(playText(st, '3D'));
    st = must(playText(st, '3C'));
    expect(st).toMatchObject({ phase: 'playing', turn: 2, piles: [0, 0, 10, 0] });
    expect(formatCards(st.hands[1])).toBe('AH');
    st = must(playText(st, '5C'));
    st = must(playText(st, '4D'));
    st = must(playText(st, '4C'));
    const end = must(playText(st, 'AH'));
    expect(end.phase).toBe('done');
    expect(end.result).toMatchObject({ trickPoints: 15, kittyPoints: 25, multiplier: 1, kittyBonus: 25, attackerPoints: 40 });
  });
});

// ---------------------------------------------------------------------------
// 9.2 "Everyone sees the cards of the attempted throw, the forced play, and the
// name of one player ... This record is shown with its trick: while that trick
// is being played and while it is the previous trick" and section 13 ("except
// earlier tricks and what happened in them (a failed throw is part of its
// trick)"; section 14 item 14).

describe('§9.2 / §13 how long a failed throw stays public', () => {
  it('§9.2 / §13 a failed throw (attempted cards, forced play, named player) is shown with its trick and as the previous trick, then goes', () => {
    const s = midRound({
      players: 4,
      decks: 1,
      dealer: 0,
      trump: 'S',
      hands: ['3C 4C 5C', 'AH QH 6D', 'KH 6C 7C', '3D 4D 5D'],
      turn: 1,
    });
    const record = { seat: 1, forced: pick(s.hands[1], 'QH'), beatenBy: 2 };
    let st = must(playText(s, 'AH QH'));
    // While its trick is played.
    expect(st.trick!.failedThrow).toMatchObject(record);
    expect(formatCards([...st.trick!.failedThrow!.attempted].sort((a, b) => a - b))).toBe(sortedText('AH QH'));
    st = must(playText(st, 'KH'));
    st = must(playText(st, '3D'));
    st = must(playText(st, '3C'));
    // While it is the previous trick: between tricks and during the next one.
    expect(st.trick).toBeNull();
    expect(st.lastTrick!.failedThrow).toMatchObject(record);
    st = must(playText(st, '6C'));
    expect(st.trick!.failedThrow).toBeNull();
    expect(st.lastTrick!.failedThrow).toMatchObject(record);
    st = must(playText(st, '4D'));
    st = must(playText(st, '4C'));
    st = must(playText(st, '6D'));
    expect(st).toMatchObject({ phase: 'playing', tricksPlayed: 2 });
    // The leader still holds the A♥ that everyone saw in the attempt...
    expect(formatCards(st.hands[1])).toBe('AH');
    // ...but once its trick is no longer the previous one, the record is gone.
    expect(st.trick).toBeNull();
    expect(st.lastTrick!.failedThrow).toBeNull();
    expect(JSON.stringify(st)).not.toContain('"attempted"');
  });
});

// ---------------------------------------------------------------------------
// An independent reading of 9.2, written straight from the rules text without
// the engine's unit enumeration, unit order or position table, checked against
// resolveLead on random hands (level 2 and A, no-trump, 2 to 5 decks, every
// group, the shared level position, jokers).

type RefUnit = { width: number; length: number; top: number; kinds: number[] }; // kinds: one per position, top first

const SUIT_INDEX = (kind: number): number => (kind >= 52 ? 4 : Math.floor(kind / 13));
const RANK = (kind: number): number | null => (kind >= 52 ? null : (kind % 13) + 2);

function refGroup(kind: number, x: Ctx): string {
  if (kind >= 52) return 'T';
  const suit = 'SHCD'[SUIT_INDEX(kind)];
  if (RANK(kind) === x.level || suit === x.trump) return 'T';
  return suit;
}

// Rules 7.2.
function refPos(kind: number, x: Ctx): number {
  const rankIdx = (r: number) => [2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14].filter((q) => q !== x.level).indexOf(r);
  if (x.trump === 'NT') {
    if (kind === 52) return 1;
    if (kind === 53) return 2;
    if (RANK(kind) === x.level) return 0;
    return rankIdx(RANK(kind)!);
  }
  if (kind === 52) return 14;
  if (kind === 53) return 15;
  const suit = 'SHCD'[SUIT_INDEX(kind)];
  if (RANK(kind) === x.level) return suit === x.trump ? 13 : 12;
  return rankIdx(RANK(kind)!);
}

// Every unit (rules 8) the multiset can form: sets of every width, tractors of
// every width >= 2 and length >= 2, one kind per position.
function refUnits(counts: Map<number, number>, x: Ctx): RefUnit[] {
  const out: RefUnit[] = [];
  const byPos = new Map<number, number[]>();
  for (const [kind, n] of counts) {
    if (n <= 0) continue;
    for (let w = 1; w <= n; w++) out.push({ width: w, length: 1, top: refPos(kind, x), kinds: [kind] });
    const p = refPos(kind, x);
    byPos.set(p, [...(byPos.get(p) ?? []), kind]);
  }
  const maxW = Math.max(0, ...[...counts.values()]);
  for (let w = 2; w <= maxW; w++) {
    for (const top of byPos.keys()) {
      // extend downward
      const grow = (pos: number, acc: number[]) => {
        const here = (byPos.get(pos) ?? []).filter((kd) => (counts.get(kd) ?? 0) >= w);
        for (const kd of here) {
          const next = [...acc, kd];
          if (next.length >= 2) out.push({ width: w, length: next.length, top, kinds: next });
          grow(pos - 1, next);
        }
      };
      grow(top, []);
    }
  }
  return out;
}

// Rules 8.1 unit order: negative when a is the larger.
function refCompare(a: RefUnit, b: RefUnit): number {
  const sa = a.width * a.length;
  const sb = b.width * b.length;
  if (sa !== sb) return sb - sa;
  if (a.width !== b.width) return b.width - a.width;
  if (a.top !== b.top) return b.top - a.top;
  for (let i = 0; i < Math.min(a.kinds.length, b.kinds.length); i++) {
    if (a.kinds[i] !== b.kinds[i]) return SUIT_INDEX(a.kinds[i]) - SUIT_INDEX(b.kinds[i]) || a.kinds[i] - b.kinds[i];
  }
  return 0;
}

function countsOf(ids: readonly CardId[], x: Ctx, group: string): Map<number, number> {
  const m = new Map<number, number>();
  for (const id of ids) {
    const kd = kindOf(id);
    if (refGroup(kd, x) === group) m.set(kd, (m.get(kd) ?? 0) + 1);
  }
  return m;
}

function minus(counts: Map<number, number>, u: RefUnit): Map<number, number> {
  const m = new Map(counts);
  for (const kd of u.kinds) m.set(kd, m.get(kd)! - u.width);
  return m;
}

const empty = (m: Map<number, number>) => [...m.values()].every((n) => n === 0);

// Every split, units largest first.
function refSplits(counts: Map<number, number>, x: Ctx, bound: RefUnit | null): RefUnit[][] {
  if (empty(counts)) return [[]];
  const out: RefUnit[][] = [];
  const us = refUnits(counts, x).sort(refCompare);
  const seen = new Set<string>();
  for (const u of us) {
    if (bound !== null && refCompare(u, bound) < 0) continue;
    const key = `${u.width}|${u.kinds.join(',')}`;
    if (seen.has(key)) continue;
    seen.add(key);
    for (const rest of refSplits(minus(counts, u), x, u)) out.push([u, ...rest]);
  }
  return out;
}

function refSplitOrder(a: RefUnit[], b: RefUnit[]): number {
  for (let i = 0; i < Math.min(a.length, b.length); i++) {
    const d = refCompare(a[i], b[i]);
    if (d !== 0) return d;
  }
  return a.length - b.length;
}

function refBeats(hand: readonly CardId[], u: RefUnit, group: string, x: Ctx): boolean {
  return refUnits(countsOf(hand, x, group), x).some((v) => v.width === u.width && v.length === u.length && v.top > u.top);
}

function refCanonical(counts: Map<number, number>, x: Ctx): RefUnit[] {
  const out: RefUnit[] = [];
  let left = counts;
  while (!empty(left)) {
    const u = refUnits(left, x).sort(refCompare)[0];
    out.push(u);
    left = minus(left, u);
  }
  return out;
}

// Rules 9.2 forced-unit tie-break after size and top: suit order ♠ ♥ ♣ ♦, read
// from the top card down (width is not a tie-break).
function refSuitOrder(a: RefUnit, b: RefUnit): number {
  for (let i = 0; i < Math.min(a.kinds.length, b.kinds.length); i++) {
    if (a.kinds[i] !== b.kinds[i]) return SUIT_INDEX(a.kinds[i]) - SUIT_INDEX(b.kinds[i]);
  }
  return 0;
}

const describeUnit = (u: RefUnit) => `${u.width}x${u.length}:${u.kinds.join(',')}`;

describe('§9.2 against an independent reading of the rules', () => {
  function seeded(seed: number): () => number {
    let s = seed;
    return () => (s = (s * 16807) % 2147483647) / 2147483647;
  }

  it('§9.2 random throws: the same standing split, forced unit and named player as the rules text gives', () => {
    const rng = seeded(4242);
    const trumps: Trump[] = ['S', 'H', 'C', 'D', 'NT'];
    let stood = 0;
    let other = 0;
    let failed = 0;
    let single = 0;
    for (let i = 0; i < 4000; i++) {
      const decks = 2 + Math.floor(rng() * 4); // 2..5
      const players = [4, 5, 7, 8][decks - 2];
      const level = [2, 14, 7, 3, 13][Math.floor(rng() * 5)];
      const trump = trumps[Math.floor(rng() * trumps.length)];
      const x = ctx(level, trump);
      // a narrow pool so that structure is common
      const lowRank = 2 + Math.floor(rng() * 10);
      const kinds = new Set<number>([52, 53]);
      for (let si = 0; si < 4; si++) kinds.add(si * 13 + (level - 2));
      const s1 = Math.floor(rng() * 4);
      for (let r = lowRank; r < lowRank + 4; r++) kinds.add(s1 * 13 + (r - 2));
      if (trump !== 'NT') for (const r of [13, 14]) if (r !== level) kinds.add('SHCD'.indexOf(trump) * 13 + (r - 2));
      const pool: CardId[] = [];
      for (const kd of kinds) for (let d = 0; d < decks; d++) pool.push(d * 54 + kd);
      for (let j = pool.length - 1; j > 0; j--) {
        const r = Math.floor(rng() * (j + 1));
        [pool[j], pool[r]] = [pool[r], pool[j]];
      }
      let hs: CardId[][];
      let leader: number;
      let g: string;
      let cards: CardId[];
      if (i % 2 === 0) {
        // dealt hands from a narrow pool
        const per = Math.floor(pool.length / players);
        hs = Array.from({ length: players }, (_, s) => pool.slice(s * per, (s + 1) * per));
        leader = Math.floor(rng() * players);
        const groups = ['T', 'S', 'H', 'C', 'D'].filter((gg) => hs[leader].filter((id) => refGroup(kindOf(id), x) === gg).length >= 2);
        if (groups.length === 0) continue;
        g = groups[Math.floor(rng() * groups.length)];
        const inGroup = hs[leader].filter((id) => refGroup(kindOf(id), x) === g);
        const n = Math.min(inGroup.length, 2 + Math.floor(rng() * 6));
        cards = inGroup.slice(0, n);
      } else {
        // a throw of a few neighbouring kinds in several copies, against sparse holdings,
        // so that another split often has to stand in for the canonical one
        g = ['T', 'S', 'H', 'C', 'D'][Math.floor(rng() * 5)];
        const gk = Array.from({ length: 54 }, (_, kd) => kd)
          .filter((kd) => refGroup(kd, x) === g)
          .sort((a, b) => refPos(a, x) - refPos(b, x) || a - b);
        if (gk.length < 3) continue;
        const used = new Map<number, number>();
        const take = (kd: number, n: number, into: CardId[]) => {
          const have = used.get(kd) ?? 0;
          const m = Math.min(n, decks - have);
          for (let d = 0; d < m; d++) into.push((have + d) * 54 + kd);
          used.set(kd, have + m);
        };
        const len = 2 + Math.floor(rng() * 3);
        const start = Math.floor(rng() * (gk.length - len + 1));
        cards = [];
        for (const kd of gk.slice(start, start + len)) take(kd, 1 + Math.floor(rng() * Math.min(4, decks)), cards);
        if (cards.length > 9) cards = cards.slice(0, 9);
        leader = Math.floor(rng() * players);
        hs = Array.from({ length: players }, () => [] as CardId[]);
        hs[leader] = cards.slice();
        for (let s = 0; s < players; s++) {
          if (s === leader || rng() < 0.4) continue;
          for (let j = 0; j < 3; j++) take(gk[Math.floor(rng() * gk.length)], rng() < 0.75 ? 1 : 2, hs[s]);
        }
        if (cards.length < 2) continue;
      }
      const counts = countsOf(cards, x, g);
      const label = `${formatCards(cards)} | level ${level} trump ${trump} D${decks} | leader ${leader} | ${hs.map((h) => formatCards(h)).join(' / ')}`;

      const r = resolveLead(cards, leader, hs, x);
      expect(r.ok, label).toBe(true);
      if (!r.ok) continue;
      // one unit: never a throw
      const all = refUnits(counts, x).filter((u) => u.width * u.length === cards.length);
      if (all.length > 0) {
        expect(r.failedThrow, label).toBeNull();
        expect(r.units.length, label).toBe(1);
        single++;
        continue;
      }
      const beaten = (u: RefUnit) => hs.some((h, s) => s !== leader && refBeats(h, u, g, x));
      const splits = refSplits(counts, x, null).sort(refSplitOrder);
      const good = splits.find((sp) => sp.every((u) => !beaten(u)));
      const canonical = refCanonical(counts, x);
      expect(refSplitOrder(splits[0], canonical), label).toBe(0);
      if (good) {
        expect(r.failedThrow, label).toBeNull();
        expect(r.units.map((u) => `${u.width}x${u.length}:${u.kinds.join(',')}`), label).toEqual(good.map(describeUnit));
        if (refSplitOrder(good, canonical) === 0) stood++;
        else other++;
      } else {
        const forced = canonical
          .filter(beaten)
          .sort((a, b) => a.width * a.length - b.width * b.length || a.top - b.top || refSuitOrder(a, b))[0];
        expect(r.failedThrow, label).not.toBeNull();
        expect(`${r.units[0].width}x${r.units[0].length}:${r.units[0].kinds.join(',')}`, label).toBe(describeUnit(forced));
        let named = -1;
        for (let step = 1; step < players && named < 0; step++) {
          const seat = (leader + step) % players;
          if (refBeats(hs[seat], forced, g, x)) named = seat;
        }
        expect(r.failedThrow!.beatenBy, label).toBe(named);
        failed++;
      }
    }
    process.stderr.write(`reference cross-check: single ${single}, canonical ${stood}, other split ${other}, failed ${failed}\n`);
    expect(stood).toBeGreaterThan(20);
    expect(other).toBeGreaterThan(5);
    expect(failed).toBeGreaterThan(50);
  }, 60000);
});

describe('review probes', () => {
  it('§9.2 / §13 two failed throws in a row: during the second trick both records are on record (previous and current trick); after it only the second', () => {
    // Four players, one deck, trump spades, level 2. Seat 1 throws AH QH (seat
    // 2's KH beats the queen); seat 2 wins with KH and throws AC JC (seat 3's
    // QC beats the jack).
    const s = midRound({
      players: 4,
      decks: 1,
      dealer: 0,
      trump: 'S',
      hands: ['3D 4D 5D 6D', 'AH QH 7D 8D', 'KH AC JC 9D', '3H QC 10D JD'],
      turn: 1,
    });
    const firstRecord = { seat: 1, forced: pick(s.hands[1], 'QH'), beatenBy: 2 };
    let st = must(playText(s, 'AH QH'));
    st = must(playText(st, 'KH'));
    st = must(playText(st, '3H'));
    st = must(playText(st, '3D'));
    expect(st.lastTrick!.winner).toBe(2);
    expect(st.turn).toBe(2);
    const secondRecord = { seat: 2, forced: pick(st.hands[2], 'JC'), beatenBy: 3 };
    st = must(playText(st, 'AC JC'));
    expect(st.trick!.failedThrow).toMatchObject(secondRecord);
    expect(formatCards([...st.trick!.failedThrow!.attempted].sort((a, b) => a - b))).toBe(sortedText('AC JC'));
    expect(st.lastTrick!.failedThrow).toMatchObject(firstRecord);
    expect(formatCards([...st.hands[2]].sort((a, b) => a - b))).toBe(sortedText('AC 9D'));
    st = must(playText(st, 'QC'));
    st = must(playText(st, '4D'));
    st = must(playText(st, '7D'));
    expect(st).toMatchObject({ phase: 'playing', tricksPlayed: 2, turn: 3 });
    expect(st.trick).toBeNull();
    expect(st.lastTrick!.failedThrow).toMatchObject(secondRecord);
    expect(JSON.stringify(st).split('"attempted"').length - 1).toBe(1);
  });
});
