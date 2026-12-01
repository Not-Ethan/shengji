// Rules audit probes for docs/rules.md sections 7 (7.1, 7.2), 8 and 8.1:
// groups, positions, sets, tractors, the unit order, the canonical split and
// split order. Everything goes through what the app really calls: the round
// state machine (play, which calls resolveLead / checkFollow / trickWinner),
// and the engine exports from src/engine/index.

import { describe, expect, it } from 'vitest';
import {
  SUITS,
  allowedDecks,
  buildDeck,
  bury,
  call,
  canonicalSplit,
  closeDeclarations,
  ctxOf,
  declare,
  formatCards,
  groupOf,
  kindOf,
  makeKind,
  parseKind,
  play,
  positionOf,
  resolveLead as resolveLeadFn,
  trickWinner as trickWinnerFn,
  startRound,
  tableMath,
} from '../../src/engine/index';
import type { CardId, RoundState, Step, Trump, Unit } from '../../src/engine/index';
import { c, ctx, dealAll, k, stackedDeck } from '../helpers';

// ---------------------------------------------------------------------------
// Helpers

const tokens = (text: string): string[] => text.trim().split(/\s+/).filter((t) => t !== '');
const times = (token: string, n: number): string => Array.from({ length: n }, () => token).join(' ');

// The ids for this text out of a hand, matching kinds (any copy).
function pick(hand: readonly CardId[], text: string): CardId[] {
  const used = new Set<CardId>();
  return tokens(text).map((tok) => {
    const kind = parseKind(tok);
    const id = hand.find((h) => kindOf(h) === kind && !used.has(h));
    if (id === undefined) throw new Error(`hand ${formatCards(hand)} does not hold ${tok}`);
    used.add(id);
    return id;
  });
}

interface Table {
  players?: number; // defaults to hands.length
  decks: number;
  level: number;
  trump: Trump;
  hands: string[]; // one per seat; parsed together, so repeats of a kind get different decks
  leader?: number; // whose turn it is (a trick in the middle of the round); default 0
  dealer?: number; // default 0
}

// A round in the middle of play: a real started round (dealer at the given
// level) with the trump fixed, the calls made (none), and these hands.
function midRound(t: Table): RoundState {
  const players = t.players ?? t.hands.length;
  if (t.hands.length !== players) throw new Error('one hand per seat');
  const math = tableMath(players, t.decks);
  const dealer = t.dealer ?? 0;
  const levels = Array.from({ length: players }, (_, s) => (s === dealer ? t.level : 2));
  const base = startRound({ math, levels, dealer, deck: buildDeck(t.decks) });
  const all = c(t.hands.join(' '));
  if (all.some((id) => id >= math.totalCards)) throw new Error('more copies of a kind than there are decks');
  let at = 0;
  const hands = t.hands.map((h) => {
    const n = tokens(h).length;
    const ids = all.slice(at, at + n);
    at += n;
    return ids;
  });
  return {
    ...base,
    phase: 'playing',
    trump: t.trump,
    dealer,
    hands,
    kitty: [],
    kittyTaken: [],
    calls: [],
    turn: t.leader ?? 0,
  };
}

// The seat whose turn it is plays these cards (by kind).
function step(s: RoundState, text: string): Step {
  const seat = s.turn!;
  return play(s, seat, text.trim() === '' ? [] : pick(s.hands[seat], text));
}

function must(s: Step, what = ''): RoundState {
  if (!s.ok) throw new Error(`${what}: ${s.error}`);
  return s.state;
}

function playAll(s: RoundState, ...plays: string[]): RoundState {
  let state = s;
  for (const p of plays) state = must(step(state, p), `seat ${state.turn} plays ${p}`);
  return state;
}

const fmt = (units: readonly Unit[]): string[] => units.map((u) => formatCards(u.cards));
const shape = (u: Unit) => ({ width: u.width, length: u.length, top: u.top });

// A trick played out in full; returns the winner.
function winnerOf(t: Table, plays: string[]): number {
  const s = playAll(midRound(t), ...plays);
  if (s.lastTrick === null) throw new Error('the trick did not finish');
  return s.lastTrick.winner;
}

// The lead only: its units and whether it was a failed throw.
function lead(t: Table, text: string) {
  const s = must(step(midRound(t), text), `lead ${text}`);
  const trick = s.trick ?? s.lastTrick!;
  return { units: trick.units, failed: trick.failedThrow, played: trick.plays[0].cards, state: s };
}

// Cards that are in a plain group for (level 7, trump spades): no 7s, no spades.
const PLAIN_FILLER = ['3D 4D 5D 6D', '8D 9D 10D JD', 'QD 3D 4D 5D', '8C 9C 10C JC'];

// `count` hands of `per` plain cards each: no level card, nothing of the trump
// suit, nothing of the suits in `avoid`, and at most `decks` copies of a kind.
function fillerHands(count: number, per: number, decks: number, level: number, trump: Trump, avoid: readonly string[] = []): string[] {
  const pool: string[] = [];
  for (let copy = 0; copy < decks; copy++) {
    for (const suit of SUITS) {
      if (suit === trump || avoid.includes(suit)) continue;
      for (let rank = 2; rank <= 14; rank++) if (rank !== level) pool.push(formatCards([makeKind(suit, rank)]));
    }
  }
  if (pool.length < count * per) throw new Error('not enough filler cards');
  return Array.from({ length: count }, (_, i) => pool.slice(i * per, (i + 1) * per).join(' '));
}

// The suits named in some card text (jokers have none).
const suitsIn = (text: string): string[] => [...new Set(tokens(text).filter((t) => t !== 'SJ' && t !== 'BJ').map((t) => t.slice(-1)))];

// ---------------------------------------------------------------------------
// 7.1 Groups

describe('§7.1 groups', () => {
  it('§7.1 TRUMP is exactly the jokers, all level cards of every suit and the trump suit; each other suit is a plain group without its level card', () => {
    for (let level = 2; level <= 14; level++) {
      for (const trump of ['S', 'H', 'C', 'D', 'NT'] as Trump[]) {
        const x = ctx(level, trump);
        for (let kind = 0; kind < 54; kind++) {
          const suit = kind >= 52 ? null : SUITS[Math.floor(kind / 13)];
          const rank = kind >= 52 ? null : (kind % 13) + 2;
          const expected = suit === null || rank === level || suit === trump ? 'T' : suit;
          expect(groupOf(kind, x), `kind ${kind} level ${level} trump ${trump}`).toBe(expected);
        }
      }
    }
  });

  it('§7.1 following suit means following the group: a heart lead cannot be followed with 7♥ while a heart is held (L=7, trump ♠)', () => {
    const t: Table = { decks: 2, level: 7, trump: 'S', hands: ['AH 2D', '7H KH 3C', '4H 5D', '6H 9D'] };
    const s = must(step(midRound(t), 'AH'));
    expect(step(s, '7H')).toEqual({ ok: false, error: 'must-play-all' });
    expect(step(s, '3C')).toEqual({ ok: false, error: 'must-play-all' });
    expect(playAll(s, 'KH', '4H', '6H').lastTrick!.winner).toBe(0);
  });

  it('§7.1 a plain level card is a trump card: holding only 7♥ of the printed hearts, the player is void and trumps the heart lead with it', () => {
    const t: Table = { decks: 2, level: 7, trump: 'S', hands: ['AH 2D', '7H 3C', '4H 5D', 'KH 9D'] };
    expect(winnerOf(t, ['AH', '7H', '4H', 'KH'])).toBe(1);
    // and they may equally discard a club
    expect(step(must(step(midRound(t), 'AH')), '3C').ok).toBe(true);
  });

  it('§7.1 level 2: the 2 of the led plain suit is trump; the follower must play the 3 of the suit instead', () => {
    const t: Table = { decks: 2, level: 2, trump: 'H', hands: ['4C 9S', '2C 3C 9D', '5C 8D', '6C 7D'] };
    const s = must(step(midRound(t), '4C'));
    expect(step(s, '2C')).toEqual({ ok: false, error: 'must-play-all' });
    expect(playAll(s, '3C', '5C', '6C').lastTrick!.winner).toBe(3);
  });

  it('§7.1 level A: the ace of the led plain suit is trump; K is the top of that plain suit', () => {
    const t: Table = { decks: 2, level: 14, trump: 'D', hands: ['QS 9H', 'AS KS 9C', 'JS 8H', '10S 7C'] };
    const s = must(step(midRound(t), 'QS'));
    expect(step(s, 'AS')).toEqual({ ok: false, error: 'must-play-all' });
    expect(playAll(s, 'KS', 'JS', '10S').lastTrick!.winner).toBe(1);
  });

  it('§7.1 no-trump: the level cards are trump, so a player whose only printed spade is 7♠ trumps a spade lead', () => {
    const t: Table = { decks: 2, level: 7, trump: 'NT', hands: ['AS 2D', '7S 3H', 'KS 5D', '2S 9D'] };
    expect(winnerOf(t, ['AS', '7S', 'KS', '2S'])).toBe(1);
  });

  it('§7.1 a lead of a plain card with its own level card mixes two groups and is refused', () => {
    expect(step(midRound({ decks: 2, level: 7, trump: 'S', hands: ['AH 7H 3C', '2D', '3D', '4D'] }), 'AH 7H'))
      .toEqual({ ok: false, error: 'mixed-groups' });
    expect(step(midRound({ decks: 2, level: 7, trump: 'NT', hands: ['AS 7S 3C', '2D', '3D', '4D'] }), 'AS 7S'))
      .toEqual({ ok: false, error: 'mixed-groups' });
    expect(step(midRound({ decks: 2, level: 2, trump: 'H', hands: ['AC 2C 3C', '2D', '3D', '4D'] }), 'AC 2C'))
      .toEqual({ ok: false, error: 'mixed-groups' });
  });

  it('§7.1 the trump suit, an off-suit level card and a joker are one group: they may be thrown together', () => {
    const r = lead({ decks: 2, level: 7, trump: 'S', hands: ['AS 7H SJ', '3D 4D 5D', '8D 9D 10D', 'QD 3C 4C'] }, 'AS 7H SJ');
    expect(r.failed).toBeNull();
    expect(fmt(r.units)).toEqual(['SJ', '7H', 'AS']);
    expect(r.units.every((u) => u.group === 'T')).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// 7.2 Positions

describe('§7.2 positions', () => {
  const L7S = (hands: string[]): Table => ({ decks: 2, level: 7, trump: 'S', hands });

  it('§7.2 trump group with L=7 and trump ♠ reads K♠ < A♠ < (7♥ = 7♣ = 7♦) < 7♠ < small joker < big joker', () => {
    expect(winnerOf(L7S(['KS 2D', 'AS 3D', '7D 4D', '7H 5D']), ['KS', 'AS', '7D', '7H'])).toBe(2);
    expect(winnerOf(L7S(['7C 2D', '7D 3D', '7H 4D', 'AS 5D']), ['7C', '7D', '7H', 'AS'])).toBe(0);
    expect(winnerOf(L7S(['7H 2D', '7S 3D', '7C 4D', '7D 5D']), ['7H', '7S', '7C', '7D'])).toBe(1);
    expect(winnerOf(L7S(['7S 2D', 'SJ 3D', 'BJ 4D', '7C 5D']), ['7S', 'SJ', 'BJ', '7C'])).toBe(2);
    expect(winnerOf(L7S(['AS 2D', 'KS 3D', '8S 4D', '6S 5D']), ['AS', 'KS', '8S', '6S'])).toBe(0);
  });

  it('§7.2 no-trump: the four level cards share one position, under the small and big joker', () => {
    const nt = (hands: string[]): Table => ({ decks: 2, level: 7, trump: 'NT', hands });
    expect(winnerOf(nt(['7D 2C', '7S 3C', '7H 4C', '7C 5C']), ['7D', '7S', '7H', '7C'])).toBe(0);
    expect(winnerOf(nt(['7D 2C', '7S 3C', 'SJ 4C', '7C 5C']), ['7D', '7S', 'SJ', '7C'])).toBe(2);
    expect(winnerOf(nt(['SJ 2C', 'BJ 3C', '7S 4C', 'AS 5C']), ['SJ', 'BJ', '7S', 'AS'])).toBe(1); // AS is a plain spade
  });

  it('§7.2 level 2, trump ♥: A♥ < (2♠ = 2♣ = 2♦) < 2♥ < small joker', () => {
    const t = (hands: string[]): Table => ({ decks: 2, level: 2, trump: 'H', hands });
    expect(winnerOf(t(['AH 9S', '2S 9C', '2C 9D', '3H 8S']), ['AH', '2S', '2C', '3H'])).toBe(1);
    expect(winnerOf(t(['2D 9S', '2S 9C', '2H 8C', 'AH 8S']), ['2D', '2S', '2H', 'AH'])).toBe(2);
    expect(winnerOf(t(['2H 9S', 'SJ 9C', '2S 8C', '2C 8S']), ['2H', 'SJ', '2S', '2C'])).toBe(1);
  });

  it('§7.2 level A, trump ♦: K♦ < (A♠ = A♥ = A♣) < A♦', () => {
    const t = (hands: string[]): Table => ({ decks: 2, level: 14, trump: 'D', hands });
    expect(winnerOf(t(['KD 9S', 'AC 9C', 'AS 8C', 'QD 8S']), ['KD', 'AC', 'AS', 'QD'])).toBe(1);
    expect(winnerOf(t(['AH 9S', 'AD 9C', 'AS 8C', 'AC 8S']), ['AH', 'AD', 'AS', 'AC'])).toBe(1);
  });

  it('§7.2 plain group: the ranks either side of L are neighbours and L itself is not in the group (L=4)', () => {
    const x = ctx(4, 'H');
    expect(positionOf(k('5C'), x) - positionOf(k('3C'), x)).toBe(1);
    // 3♣ vs 5♣ in a trick: 5 is higher; the 4♣ is a trump
    expect(winnerOf({ decks: 2, level: 4, trump: 'H', hands: ['3C 2D', '5C 3D', '2C 5D', '4D 6D'] }, ['3C', '5C', '2C', '4D'])).toBe(3);
  });

  it('§7.2 equal position: two trumping off-suit level cards — the one played first wins, whatever the suit order', () => {
    const t = L7S(['5C 2H', '7D 3H', '7H 4H', '3C 5H']);
    expect(winnerOf(t, ['5C', '7D', '7H', '3C'])).toBe(1);
  });

  it('§7.2 equal position with seat wrap-around (5 players, seat 3 leads; 7♦ from seat 4 beats the later 7♥ from seat 0 and 7♣ from seat 1)', () => {
    const t: Table = { decks: 2, level: 7, trump: 'S', leader: 3, hands: ['7H 4H', '7C 6H', '6C 8H', '5C 2H', '7D 3H'] };
    expect(winnerOf(t, ['5C', '7D', '7H', '7C', '6C'])).toBe(4);
  });

  it('§7.2 equal position: trumping pairs 7♦7♦ then 7♥7♥ against a plain pair — the first wins', () => {
    expect(winnerOf(L7S(['5C 5C 2H', '7D 7D 3H', '7H 7H 4H', '3C 3C 5H']), ['5C 5C', '7D 7D', '7H 7H', '3C 3C'])).toBe(1);
  });

  it('§7.2 equal position: identical cards — the one played first wins', () => {
    expect(winnerOf(L7S(['AH 2D', 'AH 3D', '4H 4D', '5H 5D']), ['AH', 'AH', '4H', '5H'])).toBe(0);
  });

  it('§7.2 no-trump: two trumping level cards of different suits tie and the earlier one wins', () => {
    expect(winnerOf({ decks: 2, level: 7, trump: 'NT', hands: ['5C 2H', '7D 3H', '7S 4H', '3C 5H'] }, ['5C', '7D', '7S', '3C'])).toBe(1);
  });

  it('§7.2 a led off-suit level card is not beaten by another off-suit level card (lead 7♥, follower 7♣)', () => {
    expect(winnerOf(L7S(['7H 2D', '7C 3D', '2S 4D', '3S 5D']), ['7H', '7C', '2S', '3S'])).toBe(0);
  });
});

// ---------------------------------------------------------------------------
// 8 Sets

describe('§8 sets', () => {
  it('§8 a set of size n is n identical cards: a triple (3 decks) is one unit and is led without a throw check', () => {
    const t: Table = { decks: 3, level: 7, trump: 'S', hands: ['9H 9H 9H 2C', '10H 10H 10H 3C', '4C 5C 6C 2D', '8C 9C 10C 3D'] };
    const r = lead(t, '9H 9H 9H');
    expect(r.failed).toBeNull();
    expect(r.units.map(shape)).toEqual([{ width: 3, length: 1, top: positionOf(k('9H'), ctx(7, 'S')) }]);
    expect(playAll(r.state, '10H 10H 10H', '4C 5C 6C', '8C 9C 10C').lastTrick!.winner).toBe(1);
  });

  it('§8 sets go up to D: five of a kind with 5 decks (10 players) and eight of a kind with 8 decks (16 players)', () => {
    const five = lead({ decks: 5, level: 7, trump: 'S', hands: [times('KC', 5) + ' 2H', ...fillerHands(9, 1, 5, 7, 'S', ['C'])] }, times('KC', 5));
    expect(five.units.map((u) => [u.width, u.length])).toEqual([[5, 1]]);
    expect(five.failed).toBeNull();
    const eight = lead({ decks: 8, level: 7, trump: 'S', hands: [times('QD', 8) + ' 2H', ...fillerHands(15, 1, 8, 7, 'S', ['D'])] }, times('QD', 8));
    expect(eight.units.map((u) => [u.width, u.length])).toEqual([[8, 1]]);
  });

  it('§8 7♥ 7♦ share a position but are not a pair: leading them is a throw of two singles, and an equal 7♣ does not beat it', () => {
    const r = lead({ decks: 2, level: 7, trump: 'S', hands: ['7H 7D 2C', '7C AS 3C', '4S 5S 4C', '6S 9C 10C'] }, '7H 7D');
    expect(r.failed).toBeNull();
    expect(fmt(r.units)).toEqual(['7H', '7D']);
    expect(r.units.map((u) => [u.width, u.length])).toEqual([[1, 1], [1, 1]]);
  });

  it('§8/§8.1 the throw 7♥ 7♦ fails against a 7♠; the forced single is 7♥ (suit order), and the named player is the 7♠ holder', () => {
    const r = lead({ decks: 2, level: 7, trump: 'S', hands: ['7H 7D 2C', '7C AS 3C', '7S 5S 4C', '6S 9C 10C'] }, '7H 7D');
    expect(r.failed).not.toBeNull();
    expect(formatCards(r.failed!.forced)).toBe('7H');
    expect(r.failed!.beatenBy).toBe(2);
    expect(formatCards(r.played)).toBe('7H');
  });

  it('§8 a follower holding 7♥ and 7♦ owes no pair to a led trump pair; one holding 7♥7♥ does', () => {
    const notPair = must(step(midRound({ decks: 2, level: 7, trump: 'S', hands: ['3S 3S 2C', '7H 7D 9S 2D', '4C 5C', '6C 8C'] }), '3S 3S'));
    expect(step(notPair, '7H 9S').ok).toBe(true);
    const pair = must(step(midRound({ decks: 2, level: 7, trump: 'S', hands: ['3S 3S 2C', '7H 7H 9S 2D', '4C 5C', '6C 8C'] }), '3S 3S'));
    expect(step(pair, '7H 9S')).toEqual({ ok: false, error: 'owes-structure' });
    expect(step(pair, '7H 7H').ok).toBe(true);
  });

  it('§8 a void follower playing 7♥ 7♦ on a plain pair lead does not match it and cannot win; a low trump pair after it does', () => {
    const t = (last: string): Table => ({ decks: 2, level: 7, trump: 'S', hands: ['5C 5C 2H', '7H 7D 3H', '3C 3C 4H', last] });
    expect(winnerOf(t('2D 2D 5H'), ['5C 5C', '7H 7D', '3C 3C', '2D 2D'])).toBe(0);
    expect(winnerOf(t('3S 3S 5H'), ['5C 5C', '7H 7D', '3C 3C', '3S 3S'])).toBe(3);
  });

  it('§8 off-suit level singles of different suits do not beat a thrown trump pair; a real pair 7♥7♥ does', () => {
    const ok = lead({ decks: 2, level: 7, trump: 'S', hands: ['BJ KS KS 2C', '7H 7D 7C 3C', '4C 5C 6C 2D', '8C 9C 10C 3D'] }, 'BJ KS KS');
    expect(ok.failed).toBeNull();
    expect(fmt(ok.units)).toEqual(['KS KS', 'BJ']);
    const beaten = lead({ decks: 2, level: 7, trump: 'S', hands: ['BJ KS KS 2C', '7H 7H 7C 3C', '4C 5C 6C 2D', '8C 9C 10C 3D'] }, 'BJ KS KS');
    expect(beaten.failed).not.toBeNull();
    expect(formatCards(beaten.played)).toBe('KS KS');
    expect(beaten.failed!.beatenBy).toBe(1);
  });
});

// ---------------------------------------------------------------------------
// 8 Tractors

describe('§8 tractors', () => {
  it('§8 5♥5♥ 6♥6♥ is a tractor of width 2, length 2: led as one unit with no throw check even when others hold a higher one', () => {
    const r = lead({ decks: 2, level: 7, trump: 'S', hands: ['5H 5H 6H 6H 2C', 'AH AH KH KH 3C', '4C 5C 6C 8C', '9C 10C JC QC'] }, '5H 5H 6H 6H');
    expect(r.failed).toBeNull();
    expect(r.units.map(shape)).toEqual([{ width: 2, length: 2, top: positionOf(k('6H'), ctx(7, 'S')) }]);
  });

  it('§8 with L=4, 3♣3♣ 5♣5♣ is a tractor (the level rank is skipped); with L=7 or L=2 it is two pairs', () => {
    const hands = ['3C 3C 5C 5C 2D', '6D 8D 9D 10D', 'JD QD 6D 8D', '9H 10H JH QH'];
    const at4 = lead({ decks: 2, level: 4, trump: 'H', hands }, '3C 3C 5C 5C');
    expect(at4.units.map(shape)).toEqual([{ width: 2, length: 2, top: 2 }]);
    for (const level of [7, 2]) {
      const other = lead({ decks: 2, level, trump: 'S', hands }, '3C 3C 5C 5C');
      expect(other.failed, `level ${level}`).toBeNull();
      expect(fmt(other.units), `level ${level}`).toEqual(['5C 5C', '3C 3C']);
    }
  });

  it('§8 "this is the only kind of skip allowed": no tractor across a special position of the trump group, across a rank gap, or wrapping A to 2', () => {
    const cases: [number, Trump, string][] = [
      [7, 'S', 'KS KS 7H 7H'], // A♠ lies between
      [7, 'S', 'AS AS 7S 7S'], // the off-suit level position lies between
      [7, 'S', '7H 7H SJ SJ'], // 7♠ lies between
      [7, 'S', '7S 7S BJ BJ'], // the small joker lies between
      [7, 'NT', '7H 7H BJ BJ'], // the small joker lies between (no-trump)
      [2, 'H', 'AH AH 2H 2H'], // the off-suit 2s lie between
      [2, 'H', 'AH AH 3H 3H'], // no wrap from A to the bottom of the trump suit
      [14, 'S', 'KS KS AS AS'], // the off-suit aces lie between
      [13, 'S', 'QS QS KH KH'], // A♠ lies between (Q♠, A♠, then the off-suit kings)
      [7, 'H', '3C 3C 5C 5C'], // a plain rank gap that is not the level rank
      [2, 'NT', 'AS AS 3S 3S'], // no wrap in a plain suit
    ];
    for (const [level, trump, text] of cases) {
      const r = lead({ decks: 2, level, trump, hands: [text, ...PLAIN_FILLER.slice(0, 3)] }, text);
      expect(r.failed, `${text} at L=${level} ${trump}`).toBeNull();
      expect(r.units.map((u) => [u.width, u.length]), `${text} at L=${level} ${trump}`).toEqual([[2, 1], [2, 1]]);
    }
  });

  it('§8 tractors run through the trump group\'s special positions, at levels 2, 7, K and A, and in no-trump', () => {
    const cases: [number, Trump, number, string, number, number, number][] = [
      [7, 'S', 2, 'AS AS 7H 7H 7S 7S', 2, 3, 13],
      [7, 'S', 2, '7S 7S SJ SJ BJ BJ', 2, 3, 15],
      [7, 'S', 2, 'KS KS AS AS 7D 7D 7S 7S SJ SJ BJ BJ', 2, 6, 15],
      [2, 'H', 2, 'KH KH AH AH 2C 2C 2H 2H SJ SJ BJ BJ', 2, 6, 15],
      [14, 'D', 2, 'QD QD KD KD AS AS AD AD SJ SJ BJ BJ', 2, 6, 15],
      [13, 'S', 2, 'QS QS AS AS KH KH KS KS', 2, 4, 13],
      [7, 'S', 2, '6S 6S 8S 8S', 2, 2, 5],
      [4, 'H', 2, '3C 3C 5C 5C 6C 6C', 2, 3, 3],
      [7, 'NT', 2, '7C 7C SJ SJ BJ BJ', 2, 3, 2],
      [2, 'NT', 2, '2D 2D SJ SJ', 2, 2, 1],
      [14, 'NT', 2, 'AH AH SJ SJ BJ BJ', 2, 3, 2],
      [7, 'S', 3, 'AS AS AS 7H 7H 7H 7S 7S 7S', 3, 3, 13],
      [7, 'S', 4, `${times('AS', 4)} ${times('7D', 4)} ${times('7S', 4)} ${times('SJ', 4)} ${times('BJ', 4)}`, 4, 5, 15],
      [2, 'NT', 6, `${times('SJ', 6)} ${times('BJ', 6)}`, 6, 2, 2],
      [9, 'C', 6, `${times('AC', 6)} ${times('9H', 6)}`, 6, 2, 12],
    ];
    for (const [level, trump, decks, text, width, length, top] of cases) {
      const players = Math.max(4, 2 * decks);
      const hands = [text, ...fillerHands(players - 1, 1, decks, level, trump, suitsIn(text))];
      const r = lead({ decks, level, trump, hands }, text);
      expect(r.failed, text).toBeNull();
      expect(r.units.map(shape), `${text} at L=${level} ${trump}`).toEqual([{ width, length, top }]);
    }
  });

  it('§8 7♥7♥ 7♦7♦ is not a tractor (both pairs at the same position), nor does 7♦7♦ join a ladder that already has 7♥7♥', () => {
    const filler = PLAIN_FILLER.slice(0, 3);
    const two = lead({ decks: 2, level: 7, trump: 'S', hands: ['7H 7H 7D 7D', ...filler] }, '7H 7H 7D 7D');
    expect(two.failed).toBeNull();
    expect(fmt(two.units)).toEqual(['7H 7H', '7D 7D']);
    const ladder = lead({ decks: 2, level: 7, trump: 'S', hands: ['AS AS 7H 7H 7D 7D 7S 7S', ...filler] }, 'AS AS 7H 7H 7D 7D 7S 7S');
    expect(ladder.failed).toBeNull();
    expect(fmt(ladder.units)).toEqual(['7S 7S 7H 7H AS AS', '7D 7D']);
  });

  it('§8 3♦3♦3♦ 4♦4♦4♦ is a tractor of width 3; 3♦3♦3♦ 4♦4♦ is not one tractor (uniform width)', () => {
    const filler = ['3C 4C 5C', '6C 8C 9C', '10C JC QC'];
    const wide = lead({ decks: 3, level: 7, trump: 'S', hands: ['3D 3D 3D 4D 4D 4D', ...filler] }, '3D 3D 3D 4D 4D 4D');
    expect(wide.units.map((u) => [u.width, u.length])).toEqual([[3, 2]]);
    const mixed = lead({ decks: 3, level: 7, trump: 'S', hands: ['3D 3D 3D 4D 4D', ...filler] }, '3D 3D 3D 4D 4D');
    expect(mixed.failed).toBeNull();
    expect(fmt(mixed.units)).toEqual(['4D 4D 3D 3D', '3D']);
  });

  it('§8 uniform width through the special positions: A♠A♠A♠ 7♥7♥7♥ 7♠7♠ is a triple tractor and a pair, not one tractor', () => {
    const r = lead({ decks: 3, level: 7, trump: 'S', hands: ['AS AS AS 7H 7H 7H 7S 7S', ...PLAIN_FILLER.slice(0, 3)] }, 'AS AS AS 7H 7H 7H 7S 7S');
    expect(r.failed).toBeNull();
    expect(fmt(r.units)).toEqual(['7H 7H 7H AS AS AS', '7S 7S']);
  });

  it('§8 the top decides between tractors of one shape: A♠A♠7♦7♦ ties A♠A♠7♥7♥ (top 12), 7♣7♣7♠7♠ (top 13) beats it (4 decks, 8 players)', () => {
    const rest = ['3D 4D 5D 6D', '8D 9D 10D JD', 'QD KD AD 3D', '4D 5D 6D 8D'];
    const t = (third: string): Table => ({ decks: 4, level: 7, trump: 'S', hands: ['AS AS 7H 7H', 'AS AS 7D 7D', third, '2S 2S 3S 3S', ...rest] });
    const plays = (third: string) => ['AS AS 7H 7H', 'AS AS 7D 7D', third, '2S 2S 3S 3S', ...rest];
    expect(winnerOf(t('7C 7C 7S 7S'), plays('7C 7C 7S 7S'))).toBe(2);
    expect(winnerOf(t('4S 4S 5S 5S'), plays('4S 4S 5S 5S'))).toBe(0);
  });

  it('§8 trumping a plain tractor: K♠K♠7♣7♣ does not match, A♠A♠7♥7♥ matches through the level position, 6♠6♠8♠8♠ matches lower', () => {
    const t = (fourth: string): Table => ({
      decks: 2, level: 7, trump: 'S',
      hands: ['3C 3C 4C 4C', 'KS KS 7C 7C', 'AS AS 7H 7H', fourth, '5C 5C 6C 6C'],
    });
    expect(winnerOf(t('6S 6S 8S 8S'), ['3C 3C 4C 4C', 'KS KS 7C 7C', 'AS AS 7H 7H', '6S 6S 8S 8S', '5C 5C 6C 6C'])).toBe(2);
    expect(winnerOf(t('7D 7D 7S 7S'), ['3C 3C 4C 4C', 'KS KS 7C 7C', 'AS AS 7H 7H', '7D 7D 7S 7S', '5C 5C 6C 6C'])).toBe(3);
  });

  it('§8 no-trump: 7♠7♠ SJSJ trumps a plain tractor; 7♥7♥ 7♦7♦ does not match', () => {
    const t: Table = { decks: 2, level: 7, trump: 'NT', hands: ['3C 3C 4C 4C', '7H 7H 7D 7D', '7S 7S SJ SJ', '2H 2H 3H 3H', '5C 5C 6C 6C'] };
    expect(winnerOf(t, ['3C 3C 4C 4C', '7H 7H 7D 7D', '7S 7S SJ SJ', '2H 2H 3H 3H', '5C 5C 6C 6C'])).toBe(2);
  });

  it('§8 a follower owes a tractor that runs through the special positions or the level skip; 7♥7♥ 7♦7♦ owe two pairs, not a tractor', () => {
    const follow = (hand: string) => must(step(midRound({ decks: 2, level: 7, trump: 'S', hands: ['3S 3S 4S 4S', hand, '4C 5C 6C 8C', '9C 10C JC QC'] }), '3S 3S 4S 4S'));
    const a = follow('AS AS 7H 7H 9S');
    expect(step(a, '9S AS 7H 7H')).toEqual({ ok: false, error: 'owes-structure' });
    expect(step(a, 'AS AS 7H 7H').ok).toBe(true);
    const b = follow('6S 6S 8S 8S 2S');
    expect(step(b, '6S 6S 8S 2S')).toEqual({ ok: false, error: 'owes-structure' });
    expect(step(b, '6S 6S 8S 8S').ok).toBe(true);
    const cc = follow('7H 7H 7D 7D 9S');
    expect(step(cc, '7H 7H 7D 9S')).toEqual({ ok: false, error: 'owes-structure' });
    expect(step(cc, '7H 7H 7D 7D').ok).toBe(true);
  });

  it('§8 7♥ and 7♦ singles do not bridge A♠A♠ and 7♠7♠ into a tractor: a thrown K♠K♠Q♠Q♠ stands; A♠A♠7♥7♥ would beat it', () => {
    const t = (other: string): Table => ({ decks: 2, level: 7, trump: 'S', hands: ['QS QS KS KS BJ', other, '4C 5C 6C 8C 9C', '9D 10D JD QD 3C'] });
    const stands = lead(t('AS AS 7H 7D 7S 7S'), 'QS QS KS KS BJ');
    expect(stands.failed).toBeNull();
    expect(fmt(stands.units)).toEqual(['KS KS QS QS', 'BJ']);
    const fails = lead(t('AS AS 7H 7H 2C'), 'QS QS KS KS BJ');
    expect(fails.failed).not.toBeNull();
    expect(formatCards(fails.played)).toBe('KS KS QS QS');
    expect(fails.failed!.beatenBy).toBe(1);
  });

  it('§8 a follower with A♠A♠, 7♥, 7♦ and 7♠7♠ owes two pairs (no tractor through single level cards)', () => {
    const s = must(step(midRound({ decks: 2, level: 7, trump: 'S', hands: ['3S 3S 4S 4S', 'AS AS 7H 7D 7S 7S', '4C 5C 6C 8C', '9C 10C JC QC'] }), '3S 3S 4S 4S'));
    expect(step(s, '7H 7D AS AS')).toEqual({ ok: false, error: 'owes-structure' });
    expect(step(s, 'AS AS 7S 7S').ok).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// 8.1 Splitting a play into units

describe('§8.1 unit order and the canonical split', () => {
  it('§8.1 a one-card lead is one unit; an empty lead is refused; the canonical split of nothing is nothing', () => {
    const r = lead({ decks: 2, level: 7, trump: 'S', hands: ['BJ 2C', '3D', '4D', '5D'] }, 'BJ');
    expect(r.units.map(shape)).toEqual([{ width: 1, length: 1, top: 15 }]);
    expect(step(midRound({ decks: 2, level: 7, trump: 'S', hands: ['BJ 2C', '3D', '4D', '5D'] }), '')).toEqual({ ok: false, error: 'empty' });
    expect(canonicalSplit([], ctx(7, 'S'))).toEqual([]);
  });

  it('§8.1 unit order: more cards first — a two-pair tractor before a triple of aces', () => {
    const r = lead({ decks: 3, level: 2, trump: 'S', hands: ['AH AH AH 3H 3H 4H 4H', '3D 4D 5D', '6D 8D 9D', '10D JD QD'] }, 'AH AH AH 3H 3H 4H 4H');
    expect(r.failed).toBeNull();
    expect(fmt(r.units)).toEqual(['4H 4H 3H 3H', 'AH AH AH']);
  });

  it('§8.1 unit order: then the wider unit — a triple tractor before a pair tractor of the same size with a higher top', () => {
    const r = lead({ decks: 3, level: 2, trump: 'S', hands: ['5D 5D 5D 6D 6D 6D JD JD QD QD KD KD', '3C 4C 5C', '6C 8C 9C', '10C JC QC'] }, '5D 5D 5D 6D 6D 6D JD JD QD QD KD KD');
    expect(r.failed).toBeNull();
    expect(fmt(r.units)).toEqual(['6D 6D 6D 5D 5D 5D', 'KD KD QD QD JD JD']);
  });

  it('§8.1 unit order: a set of six (6 decks) before a 2x3 tractor with a higher top', () => {
    const text = `${times('9H', 6)} QH QH KH KH AH AH`;
    const r = lead({ decks: 6, level: 2, trump: 'S', hands: [text, ...fillerHands(11, 1, 6, 2, 'S', ['H'])] }, text);
    expect(r.failed).toBeNull();
    expect(fmt(r.units)).toEqual([times('9H', 6), 'AH AH KH KH QH QH']);
  });

  it('§8.1 unit order: then the higher top', () => {
    const r = lead({ decks: 2, level: 7, trump: 'S', hands: ['9H 9H KH KH', '3D 4D 5D 6D', '8D 9D 10D JD', 'QD 3D 4D 5D'] }, '9H 9H KH KH');
    expect(fmt(r.units)).toEqual(['KH KH', '9H 9H']);
  });

  it('§8.1 unit order: units still tied at the shared level position go by suit ♠ ♥ ♣ ♦', () => {
    const nt = lead({ decks: 2, level: 7, trump: 'NT', hands: ['7D 7C 7H 7S', '3D 4D 5D 6D', '8D 9D 10D JD', 'QD 3C 4C 5C'] }, '7D 7C 7H 7S');
    expect(nt.failed).toBeNull();
    expect(fmt(nt.units)).toEqual(['7S', '7H', '7C', '7D']);
    const spades = lead({ decks: 2, level: 7, trump: 'S', hands: ['7D 7D 7H 7H', ...PLAIN_FILLER.slice(0, 3)] }, '7D 7D 7H 7H');
    expect(fmt(spades.units)).toEqual(['7H 7H', '7D 7D']);
    const tractors = lead({ decks: 2, level: 7, trump: 'NT', hands: ['7C 7C 7H 7H SJ SJ', '3D 4D 5D 6D', '8D 9D 10D JD', 'QD 3C 4C 5C'] }, '7C 7C 7H 7H SJ SJ');
    expect(fmt(tractors.units)).toEqual(['SJ SJ 7H 7H', '7C 7C']);
  });

  it('§8.1 the canonical split example 3♦3♦3♦ 2♦2♦ = tractor 3♦3♦2♦2♦ + single 3♦, in a plain suit at L=7 and L=A and in the trump suit', () => {
    const filler = ['3C 4C 5C', '6C 8C 10C', 'JC QC KC'];
    for (const [level, trump] of [[7, 'S'], [14, 'S'], [7, 'D'], [9, 'D']] as [number, Trump][]) {
      const r = lead({ decks: 3, level, trump, hands: ['3D 3D 3D 2D 2D', ...filler] }, '3D 3D 3D 2D 2D');
      expect(r.failed, `L=${level} ${trump}`).toBeNull();
      expect(fmt(r.units), `L=${level} ${trump}`).toEqual(['3D 3D 2D 2D', '3D']);
    }
  });

  it('§8.1 canonical split with the level rank inside the tractor (L=4 skip, and the off-suit level position)', () => {
    const skip = lead({ decks: 3, level: 4, trump: 'H', hands: ['3C 3C 3C 5C 5C', '6D 8D 9D', '10D JD QD', '6S 8S 9S'] }, '3C 3C 3C 5C 5C');
    expect(fmt(skip.units)).toEqual(['5C 5C 3C 3C', '3C']);
    const level = lead({ decks: 3, level: 7, trump: 'S', hands: ['7H 7H 7H AS AS', '3D 4D 5D', '6D 8D 9D', '10D JD QD'] }, '7H 7H 7H AS AS');
    expect(fmt(level.units)).toEqual(['7H 7H AS AS', '7H']);
  });

  it('§8.1 canonical split takes the five-pair tractor (10 cards) before the triple tractor (6 cards)', () => {
    const text = '5H 5H 5H 6H 6H 6H 7H 7H 8H 8H 9H 9H';
    const r = lead({ decks: 3, level: 2, trump: 'S', hands: [text, '3D 4D 5D', '6D 8D 9D', '10D JD QD'] }, text);
    expect(fmt(r.units)).toEqual(['9H 9H 8H 8H 7H 7H 6H 6H 5H 5H', '6H', '5H']);
  });

  it('§8.1 split order: when the canonical split of 3♦3♦3♦ 2♦2♦ is beaten (a higher single), the throw is played as triple + pair', () => {
    const r = lead({ decks: 3, level: 7, trump: 'S', hands: ['3D 3D 3D 2D 2D', '4D 2C', '5C 6C', '8C 9C'] }, '3D 3D 3D 2D 2D');
    expect(r.failed).toBeNull();
    expect(fmt(r.units)).toEqual(['3D 3D 3D', '2D 2D']);
  });

  it('§8.1 split order: with a higher pair held too, every split is beaten; the canonical split\'s beaten single is forced', () => {
    const r = lead({ decks: 3, level: 7, trump: 'S', hands: ['3D 3D 3D 2D 2D', '4D 4D 2C', '5C 6C', '8C 9C'] }, '3D 3D 3D 2D 2D');
    expect(r.failed).not.toBeNull();
    expect(formatCards(r.played)).toBe('3D');
    expect(r.failed!.beatenBy).toBe(1);
  });

  it('§8.1 split order through the level position: 7♥7♥7♥ A♠A♠ against a 7♠ is played as triple + pair', () => {
    const r = lead({ decks: 3, level: 7, trump: 'S', hands: ['7H 7H 7H AS AS', '7S 2S 2C', '5C 6C', '8C 9C'] }, '7H 7H 7H AS AS');
    expect(r.failed).toBeNull();
    expect(fmt(r.units)).toEqual(['7H 7H 7H', 'AS AS']);
  });

  it('§8.1 split order: an equal-position pair 7♣7♣ beats neither the single 7♥ nor forms a tractor, so the canonical split stands', () => {
    const r = lead({ decks: 3, level: 7, trump: 'S', hands: ['7H 7H 7H AS AS', '7C 7C 2C', '5C 6C', '8C 9C'] }, '7H 7H 7H AS AS');
    expect(r.failed).toBeNull();
    expect(fmt(r.units)).toEqual(['7H 7H AS AS', '7H']);
  });

  it('§8.1 canonical split picks the ♥ tractor at the shared position first: A♠A♠ 7♥7♥7♥ 7♦7♦ = [A♠A♠7♥7♥, 7♦7♦, 7♥]', () => {
    const text = 'AS AS 7H 7H 7H 7D 7D';
    expect(fmt(canonicalSplit(c(text), ctx(7, 'S')))).toEqual(['7H 7H AS AS', '7D 7D', '7H']);
    const r = lead({ decks: 3, level: 7, trump: 'S', hands: [text, '3D 4D 5D', '6D 8D 9D', '10D JD QD'] }, text);
    expect(r.failed).toBeNull();
    expect(fmt(r.units)).toEqual(['7H 7H AS AS', '7D 7D', '7H']);
  });

  it('§8.1 split order through the suit tie-break: that canonical split\'s single 7♥ is beaten by a 7♠, so the throw is played as [A♠A♠7♦7♦, 7♥7♥7♥]', () => {
    // Splits beginning with the ♥ tractor all keep a single 7♥ (beaten); the next splits in
    // split order begin with the ♦ tractor, and the first of them is the ♦ tractor + the triple.
    const text = 'AS AS 7H 7H 7H 7D 7D';
    const r = lead({ decks: 3, level: 7, trump: 'S', hands: [text, '7S 2S 3D', '4D 5D 6D', '8D 9D 10D'] }, text);
    expect(r.failed).toBeNull();
    expect(fmt(r.units)).toEqual(['7D 7D AS AS', '7H 7H 7H']);
  });

  it('§8 uniform width with the level skip: 6♥6♥6♥ 8♥8♥ (L=7) is a pair tractor and a single, not one tractor', () => {
    const r = lead({ decks: 3, level: 7, trump: 'S', hands: ['6H 6H 6H 8H 8H', '3D 4D 5D', '6D 8D 9D', '10D JD QD'] }, '6H 6H 6H 8H 8H');
    expect(r.failed).toBeNull();
    expect(fmt(r.units)).toEqual(['8H 8H 6H 6H', '6H']);
  });

  it('§7.1 no-trump: a spade throw is not beaten by the 7♠ (trump) nor, at level A, the K♠ throw by an A♠', () => {
    const nt7 = lead({ decks: 2, level: 7, trump: 'NT', hands: ['AS KS 2C', '7S 7S 3C', '4C 5C 6C', '8C 9C 10C'] }, 'AS KS');
    expect(nt7.failed).toBeNull();
    expect(fmt(nt7.units)).toEqual(['AS', 'KS']);
    const ntA = lead({ decks: 2, level: 14, trump: 'NT', hands: ['KS QS 2C', 'AS AS 3C', '4C 5C 6C', '8C 9C 10C'] }, 'KS QS');
    expect(ntA.failed).toBeNull();
    expect(fmt(ntA.units)).toEqual(['KS', 'QS']);
    const ntAbeaten = lead({ decks: 2, level: 14, trump: 'NT', hands: ['KS QS 2C', 'KS AS 3C', '4C 5C 6C', '8C 9C 10C'] }, 'KS QS');
    expect(ntAbeaten.failed).not.toBeNull();
    expect(formatCards(ntAbeaten.played)).toBe('QS');
  });

  it('§8.1 split order is lexicographic: a canonical single beaten, the next split keeps the tractor of triples and splits the rest', () => {
    // 3 decks, L=2, plain hearts: 5♥5♥5♥ 6♥6♥6♥ 9♥9♥. Canonical: [3x2 (5,6), 9♥9♥].
    // Another player holds 10♥10♥ (beats the pair 9♥9♥) but nothing else.
    // Next in split order: [3x2, 9♥, 9♥]? Its singles are beaten by 10♥.
    // [6♥6♥5♥5♥ (2x2), 6♥ 5♥ ...]: 2x2 tractor (4 cards) < 3x2; all remaining splits keep 9♥9♥ as a
    // pair or as singles, and both are beaten. So the throw fails and the beaten pair 9♥9♥ is forced.
    const r = lead({ decks: 3, level: 2, trump: 'S', hands: ['5H 5H 5H 6H 6H 6H 9H 9H', '10H 10H 3D', '4C 5C 6C', '8C 9C 10C'] }, '5H 5H 5H 6H 6H 6H 9H 9H');
    expect(r.failed).not.toBeNull();
    expect(formatCards(r.played)).toBe('9H 9H');
  });
});

// ---------------------------------------------------------------------------
// Every table size, and a real first round

describe('§7/§8 across table sizes and rounds', () => {
  it('§7.2/§8 every table size 4..16 and every allowed deck count: leader in the last seat, a tractor through the level position, the next seat (0) beats it', () => {
    const level = 7;
    const trump: Trump = 'S';
    for (let players = 4; players <= 16; players++) {
      for (const decks of allowedDecks(players)) {
        const per = decks === 1 ? 1 : 4;
        const leadText = decks === 1 ? '7H' : 'AS AS 7H 7H';
        const beatText = decks === 1 ? '7S' : '7D 7D 7S 7S';
        const hands = [beatText, ...fillerHands(players - 2, per, decks, level, trump), leadText];
        const t: Table = { decks, level, trump, hands, leader: players - 1 };
        const r = lead(t, leadText);
        const label = `N=${players} D=${decks}`;
        expect(r.units.map(shape), label).toEqual([decks === 1 ? { width: 1, length: 1, top: 12 } : { width: 2, length: 2, top: 12 }]);
        const plays = [leadText, ...hands.slice(0, players - 1)];
        expect(winnerOf(t, plays), label).toBe(0);
      }
    }
  });

  it('§7.2/§8 first round (level 2 for everyone): A♠A♠ 2♠2♠ is two pairs, not a tractor; off-suit 2s beat A♠ and tie with each other', () => {
    const m = tableMath(4, 2);
    const two = (suit: string, without = '') =>
      ['A', 'K', 'Q', 'J', '10', '9', '8', '7', '6', '5', '4', '3', '2'].filter((r) => r !== without).flatMap((r) => [r + suit, r + suit]).join(' ');
    let s = dealAll(startRound({ math: m, levels: [2, 2, 2, 2], dealer: null,
      deck: stackedDeck([two('S'), two('H'), two('C'), two('D', '3') + ' SJ SJ'], '3D 3D BJ BJ') }));
    s = must(declare(s, 0, pick(s.hands[0], '2S 2S')), 'declare');
    s = must(closeDeclarations(s), 'close');
    expect(s).toMatchObject({ dealer: 0, trump: 'S', level: 2, firstRound: true });
    expect(ctxOf(s)).toEqual(ctx(2, 'S'));
    s = must(bury(s, 0, pick(s.hands[0], '3S 3S 4S 4S')), 'bury');
    s = must(call(s, 0, [{ kind: k('AH'), together: 1, occurrence: 1 }]), 'call');
    // The throw A♠A♠ 2♠2♠: the pair of aces is beaten by seat 1's 2♥2♥, the 2♠ pair by seat 3's jokers.
    s = must(step(s, 'AS AS 2S 2S'), 'lead');
    expect(s.trick!.failedThrow).not.toBeNull();
    expect(formatCards(s.trick!.failedThrow!.attempted)).toBe('AS AS 2S 2S');
    expect(formatCards(s.trick!.failedThrow!.forced)).toBe('AS AS');
    expect(s.trick!.failedThrow!.beatenBy).toBe(1);
    // seat 1's only trumps are 2♥2♥, seat 2's 2♣2♣; seat 3 owes a pair and plays 2♦2♦.
    expect(step(s, '3H 3H')).toEqual({ ok: false, error: 'must-play-all' });
    const done = playAll(s, '2H 2H', '2C 2C', '2D 2D');
    expect(done.lastTrick!.winner).toBe(1);
    const jokers = playAll(s, '2H 2H', '2C 2C', 'SJ SJ');
    expect(jokers.lastTrick!.winner).toBe(3);
  });
});

// ---------------------------------------------------------------------------
// An independent oracle written from the rule text (7.1, 7.2, 8, 8.1, and the
// beaten test of 9.2), compared with the engine on random multi-deck hands.

const SUIT_LETTERS = 'SHCD';

function oGroup(kind: number, level: number, trump: Trump): string {
  if (kind >= 52) return 'T';
  const suit = SUIT_LETTERS[Math.floor(kind / 13)];
  const rank = (kind % 13) + 2;
  if (rank === level || suit === trump) return 'T';
  return suit;
}

// 7.2, line by line.
function oPos(kind: number, level: number, trump: Trump): number {
  const ranks = [2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14].filter((r) => r !== level);
  if (oGroup(kind, level, trump) !== 'T') return ranks.indexOf((kind % 13) + 2);
  const ladder: string[] = [];
  if (trump !== 'NT') for (const r of ranks) ladder.push(trump + r);
  ladder.push('OFF');
  if (trump !== 'NT') ladder.push('XL');
  ladder.push('SJ', 'BJ');
  let key: string;
  if (kind === 52) key = 'SJ';
  else if (kind === 53) key = 'BJ';
  else {
    const suit = SUIT_LETTERS[Math.floor(kind / 13)];
    const rank = (kind % 13) + 2;
    key = rank === level ? (suit === trump ? 'XL' : 'OFF') : suit + rank;
  }
  const p = ladder.indexOf(key);
  if (p < 0) throw new Error('oracle: no position');
  return p;
}

interface OU { width: number; kinds: number[]; top: number; group: string } // kinds top first

const oSize = (u: OU) => u.width * u.kinds.length;
const oSuitIdx = (kind: number) => (kind >= 52 ? -1 : Math.floor(kind / 13));

// 8.1 unit order: negative when a is larger.
function oCompare(a: OU, b: OU): number {
  if (oSize(a) !== oSize(b)) return oSize(b) - oSize(a);
  if (a.width !== b.width) return b.width - a.width;
  if (a.top !== b.top) return b.top - a.top;
  for (let i = 0; i < a.kinds.length; i++) {
    if (a.kinds[i] !== b.kinds[i]) return oSuitIdx(a.kinds[i]) - oSuitIdx(b.kinds[i]);
  }
  return 0;
}

const oKey = (u: OU) => `${u.width}:${u.kinds.join('.')}`;

function oCounts(kinds: readonly number[]): Map<number, number> {
  const m = new Map<number, number>();
  for (const kd of kinds) m.set(kd, (m.get(kd) ?? 0) + 1);
  return m;
}

// Every unit the multiset can form (8): sets of each width, tractors of each width >= 2.
function oUnits(counts: Map<number, number>, level: number, trump: Trump): OU[] {
  const out: OU[] = [];
  const byGroup = new Map<string, Map<number, number[]>>();
  for (const [kd, n] of counts) {
    if (n <= 0) continue;
    const g = oGroup(kd, level, trump);
    const p = oPos(kd, level, trump);
    for (let w = 1; w <= n; w++) out.push({ width: w, kinds: [kd], top: p, group: g });
    if (!byGroup.has(g)) byGroup.set(g, new Map());
    const at = byGroup.get(g)!;
    if (!at.has(p)) at.set(p, []);
    at.get(p)!.push(kd);
  }
  for (const [g, at] of byGroup) {
    const maxW = Math.max(...[...at.values()].flat().map((kd) => counts.get(kd)!));
    for (let w = 2; w <= maxW; w++) {
      const ok = (p: number) => (at.get(p) ?? []).filter((kd) => counts.get(kd)! >= w);
      for (let lo = 0; lo <= 16; lo++) {
        for (let hi = lo + 1; hi <= 16; hi++) {
          let all = true;
          for (let p = lo; p <= hi; p++) if (ok(p).length === 0) all = false;
          if (!all) break;
          let choices: number[][] = [[]];
          for (let p = hi; p >= lo; p--) choices = choices.flatMap((pre) => ok(p).map((kd) => [...pre, kd]));
          for (const ch of choices) out.push({ width: w, kinds: ch, top: hi, group: g });
        }
      }
    }
  }
  return out.sort(oCompare);
}

function oMinus(counts: Map<number, number>, u: OU): Map<number, number> {
  const m = new Map(counts);
  for (const kd of u.kinds) m.set(kd, m.get(kd)! - u.width);
  for (const [kd, n] of [...m]) if (n === 0) m.delete(kd);
  return m;
}

function oCanonical(counts: Map<number, number>, level: number, trump: Trump): OU[] {
  const out: OU[] = [];
  let left = counts;
  while (left.size > 0) {
    const u = oUnits(left, level, trump)[0];
    out.push(u);
    left = oMinus(left, u);
  }
  return out;
}

// Every split (as unit lists sorted by unit order), in split order.
function oAllSplits(counts: Map<number, number>, level: number, trump: Trump): OU[][] {
  const seen = new Map<string, OU[]>();
  const rec = (left: Map<number, number>, acc: OU[]) => {
    if (left.size === 0) {
      const sorted = [...acc].sort(oCompare);
      seen.set(sorted.map(oKey).join('|'), sorted);
      return;
    }
    const first = Math.min(...left.keys());
    for (const u of oUnits(left, level, trump)) if (u.kinds.includes(first)) rec(oMinus(left, u), [...acc, u]);
  };
  rec(counts, []);
  const splits = [...seen.values()];
  const cmpSplit = (a: OU[], b: OU[]) => {
    for (let i = 0; i < Math.min(a.length, b.length); i++) {
      const d = oCompare(a[i], b[i]);
      if (d !== 0) return d;
    }
    return 0;
  };
  return splits.sort(cmpSplit);
}

// 9.2: some other player holds, in the unit's group, a unit of the same shape (wider/longer count) with a higher top.
function oBeats(hand: readonly number[], u: OU, level: number, trump: Trump): boolean {
  const best: number[] = [];
  for (const [kd, n] of oCounts(hand)) {
    if (oGroup(kd, level, trump) !== u.group) continue;
    const p = oPos(kd, level, trump);
    best[p] = Math.max(best[p] ?? 0, n);
  }
  let run = 0;
  for (let p = 0; p <= 16; p++) {
    run = (best[p] ?? 0) >= u.width ? run + 1 : 0;
    if (run >= u.kinds.length && p > u.top) return true;
  }
  return false;
}

function seeded(seed: number): () => number {
  let s = seed;
  return () => (s = (s * 48271) % 2147483647) / 2147483647;
}

describe('§7/§8/§8.1 against an oracle written from the rule text', () => {
  it('§7.1/§7.2 groups and positions agree with the rule-text ladder for every level and trump', () => {
    for (let level = 2; level <= 14; level++) {
      for (const trump of ['S', 'H', 'C', 'D', 'NT'] as Trump[]) {
        const x = ctx(level, trump);
        for (let kind = 0; kind < 54; kind++) {
          expect(groupOf(kind, x)).toBe(oGroup(kind, level, trump));
          expect(positionOf(kind, x), `kind ${kind} L=${level} ${trump}`).toBe(oPos(kind, level, trump));
        }
      }
    }
  });

  it('§8/§8.1 random throws (2–4 decks, near the special positions): one-unit test, canonical split, split order and the forced unit all match the oracle', () => {
    const rng = seeded(20261128);
    const trumps: Trump[] = ['S', 'H', 'C', 'D', 'NT'];
    let throwsTried = 0;
    let nonCanonical = 0;
    let failedSeen = 0;
    for (let iter = 0; iter < 1500; iter++) {
      const decks = 2 + Math.floor(rng() * 3);
      const level = [2, 7, 13, 14, 2 + Math.floor(rng() * 13)][Math.floor(rng() * 5)];
      const trump = trumps[Math.floor(rng() * 5)];
      const x = ctx(level, trump);
      // pick a group and a window of positions in it
      const groups = [...new Set(Array.from({ length: 54 }, (_, kd) => oGroup(kd, level, trump)))];
      const g = groups[Math.floor(rng() * groups.length)];
      const kindsInG = Array.from({ length: 54 }, (_, kd) => kd).filter((kd) => oGroup(kd, level, trump) === g);
      const maxPos = Math.max(...kindsInG.map((kd) => oPos(kd, level, trump)));
      const width = 3 + Math.floor(rng() * 3);
      const lo = Math.floor(rng() * Math.max(1, maxPos - width + 2));
      const windowKinds = kindsInG.filter((kd) => {
        const p = oPos(kd, level, trump);
        return p >= lo && p < lo + width;
      });
      const pool: number[] = [];
      for (let d = 0; d < decks; d++) for (const kd of windowKinds) pool.push(d * 54 + kd);
      // shuffle
      for (let i = pool.length - 1; i > 0; i--) {
        const j = Math.floor(rng() * (i + 1));
        [pool[i], pool[j]] = [pool[j], pool[i]];
      }
      const n = Math.min(pool.length, 3 + Math.floor(rng() * 6));
      const throwIds = pool.slice(0, n);
      const players = 4 + Math.floor(rng() * 3);
      const rest = pool.slice(n);
      const hands: number[][] = [throwIds.slice()];
      for (let s = 1; s < players; s++) hands.push(rest.splice(0, Math.floor(rng() * 5)));
      const leader = 0;
      const throwKinds = throwIds.map(kindOf);
      const counts = oCounts(throwKinds);
      const all = oUnits(counts, level, trump);
      const isOne = all.some((u) => oSize(u) === n);
      const res = resolveLeadFn(throwIds, leader, hands, x);
      if (!res.ok) throw new Error('lead refused: ' + res.error);
      const label = `L=${level} ${trump} D=${decks} throw ${formatCards(throwIds)} others ${hands.slice(1).map((h) => formatCards(h)).join(' / ')}`;
      if (isOne) {
        expect(res.units.length, label).toBe(1);
        expect(res.failedThrow, label).toBeNull();
        continue;
      }
      throwsTried++;
      const canonical = oCanonical(counts, level, trump);
      const codeCanon = canonicalSplit(throwIds, x).map((u) => `${u.width}:${u.kinds.join('.')}`);
      expect(codeCanon, 'canonical ' + label).toEqual(canonical.map(oKey));
      const beaten = (u: OU) => hands.some((h, s) => s !== leader && oBeats(h.map(kindOf), u, level, trump));
      const splits = oAllSplits(counts, level, trump);
      expect(splits[0].map(oKey), 'canonical is first in split order ' + label).toEqual(canonical.map(oKey));
      const standing = splits.find((sp) => !sp.some(beaten));
      const codeUnits = res.units.map((u) => `${u.width}:${u.kinds.join('.')}`);
      if (standing) {
        if (standing.map(oKey).join('|') !== canonical.map(oKey).join('|')) nonCanonical++;
        expect(res.failedThrow, 'should stand ' + label).toBeNull();
        expect(codeUnits, 'standing split ' + label).toEqual(standing.map(oKey));
      } else {
        failedSeen++;
        expect(res.failedThrow, 'should fail ' + label).not.toBeNull();
        const forced = canonical.filter(beaten).sort((a, b) => {
          if (oSize(a) !== oSize(b)) return oSize(a) - oSize(b);
          if (a.top !== b.top) return a.top - b.top;
          for (let i = 0; i < Math.min(a.kinds.length, b.kinds.length); i++) {
            if (a.kinds[i] !== b.kinds[i]) return oSuitIdx(a.kinds[i]) - oSuitIdx(b.kinds[i]);
          }
          return 0;
        })[0];
        expect(codeUnits, 'forced unit ' + label).toEqual([oKey(forced)]);
        let named = -1;
        for (let step = 1; step < players && named < 0; step++) {
          const seat = (leader + step) % players;
          if (oBeats(hands[seat].map(kindOf), forced, level, trump)) named = seat;
        }
        expect(res.failedThrow!.beatenBy, 'named player ' + label).toBe(named);
      }
    }
    // the random cases really exercised throws, non-canonical splits and failures
    expect(throwsTried).toBeGreaterThan(300);
    expect(nonCanonical).toBeGreaterThan(10);
    expect(failedSeen).toBeGreaterThan(50);
  });
});

describe('§7.2/§8 one-unit tricks against the rule-text oracle', () => {
  it('§7.2 random one-unit leads (2–5 decks): higher position wins, equal positions (identical or off-suit level cards) go to the earlier play, tractors through the special positions match', () => {
    const rng = seeded(4242);
    const trumps: Trump[] = ['S', 'H', 'C', 'D', 'NT'];
    let ties = 0;
    let trumpings = 0;
    for (let iter = 0; iter < 2500; iter++) {
      const decks = 2 + Math.floor(rng() * 4);
      const level = [2, 7, 14, 2 + Math.floor(rng() * 13)][Math.floor(rng() * 4)];
      const trump = trumps[Math.floor(rng() * 5)];
      const x = ctx(level, trump);
      const players = 4 + Math.floor(rng() * 4);
      // a pool biased to the top of the trump group and one plain suit's neighbourhood
      const kinds = Array.from({ length: 54 }, (_, kd) => kd).filter((kd) => {
        const g = oGroup(kd, level, trump);
        const p = oPos(kd, level, trump);
        return (g === 'T' && p >= oPos(53, level, trump) - 5) || (g !== 'T' && g === (trump === 'S' ? 'H' : 'S') && p >= 6);
      });
      const pool: number[] = [];
      for (let d = 0; d < decks; d++) for (const kd of kinds) pool.push(d * 54 + kd);
      for (let i = pool.length - 1; i > 0; i--) {
        const j = Math.floor(rng() * (i + 1));
        [pool[i], pool[j]] = [pool[j], pool[i]];
      }
      const handSize = Math.floor(pool.length / players);
      const hands = Array.from({ length: players }, (_, s) => pool.slice(s * handSize, (s + 1) * handSize));
      const leader = Math.floor(rng() * players);
      const options = oUnits(oCounts(hands[leader].map(kindOf)), level, trump).filter((u) => oSize(u) <= 8);
      if (options.length === 0) continue;
      const leadU = options[Math.floor(rng() * Math.min(options.length, 12))];
      // the lead's ids
      const used = new Set<number>();
      const leadIds: number[] = [];
      for (const kd of leadU.kinds) {
        for (let w = 0; w < leadU.width; w++) {
          const id = hands[leader].find((h) => kindOf(h) === kd && !used.has(h))!;
          used.add(id);
          leadIds.push(id);
        }
      }
      const res = resolveLeadFn(leadIds, leader, hands, x);
      if (!res.ok) throw new Error(res.error);
      expect(res.units.length).toBe(1);
      const size = leadIds.length;
      const plays = [{ seat: leader, cards: leadIds }];
      for (let step = 1; step < players; step++) {
        const seat = (leader + step) % players;
        // half the time a unit of the lead's shape if the hand has one, else random cards
        const same = oUnits(oCounts(hands[seat].map(kindOf)), level, trump).filter((u) => u.width === leadU.width && u.kinds.length === leadU.kinds.length);
        let cards: number[];
        if (same.length > 0 && rng() < 0.6) {
          const u = same[Math.floor(rng() * same.length)];
          const taken = new Set<number>();
          cards = [];
          for (const kd of u.kinds) for (let w = 0; w < u.width; w++) {
            const id = hands[seat].find((h) => kindOf(h) === kd && !taken.has(h))!;
            taken.add(id);
            cards.push(id);
          }
        } else {
          cards = hands[seat].slice(0, size);
        }
        if (cards.length < size) cards = [...cards, ...hands[seat].filter((h) => !cards.includes(h))].slice(0, size);
        plays.push({ seat, cards });
      }
      // oracle
      const ledGroup = leadU.group;
      let best = { seat: leader, top: leadU.top, trumping: false };
      for (const p of plays.slice(1)) {
        const groupsHere = new Set(p.cards.map((id) => oGroup(kindOf(id), level, trump)));
        if (groupsHere.size !== 1) continue;
        const g = [...groupsHere][0];
        const asUnit = oUnits(oCounts(p.cards.map(kindOf)), level, trump).find((u) => oSize(u) === p.cards.length);
        const single = leadU.width === 1 && leadU.kinds.length === 1;
        const top = single ? Math.max(...p.cards.map((id) => oPos(kindOf(id), level, trump))) : asUnit?.top ?? -1;
        const matches = single || (asUnit !== undefined && asUnit.width === leadU.width && asUnit.kinds.length === leadU.kinds.length);
        if (!matches) continue;
        if (g === ledGroup && !best.trumping) {
          if (top === best.top) ties++;
          if (top > best.top) best = { seat: p.seat, top, trumping: false };
        } else if (g === 'T' && ledGroup !== 'T') {
          trumpings++;
          if (best.trumping && top === best.top) ties++;
          if (!best.trumping || top > best.top) best = { seat: p.seat, top, trumping: true };
        }
      }
      const label = `L=${level} ${trump} D=${decks} lead seat ${leader}: ${plays.map((p) => `${p.seat}:${formatCards(p.cards)}`).join(' | ')}`;
      expect(trickWinnerFn(res.units, plays, x), label).toBe(best.seat);
    }
    expect(ties).toBeGreaterThan(100);
    expect(trumpings).toBeGreaterThan(100);
  });
});

describe('§7 in a later round', () => {
  it('§7.1/§7.2 later round: the level rank is the dealer\'s level (A), K tops a plain suit, off-suit aces tie and the first wins, play wraps from seat 3 to 0', () => {
    const m = tableMath(4, 1);
    const H = ['AS KS QS JS 10S 9S 8S 7S 6S 5S 4S 3S',
      'AH KH QH JH 10H 9H 8H 7H 6H 5H 4H 3H',
      'AC KC QC JC 10C 9C 8C 7C 6C 5C 4C 3C',
      'AD KD QD JD 10D 9D 8D 7D 6D 5D 4D 3D'];
    const start = (): RoundState => {
      let s = dealAll(startRound({ math: m, levels: [5, 5, 14, 5], dealer: 2, deck: stackedDeck(H, '2S 2H 2C 2D SJ BJ') }));
      expect(s.level).toBe(14);
      s = must(declare(s, 1, pick(s.hands[1], 'AH')), 'declare');
      s = must(closeDeclarations(s), 'close');
      expect(s).toMatchObject({ dealer: 2, trump: 'H', level: 14, firstRound: false });
      s = must(bury(s, 2, pick(s.hands[2], '3C 4C 5C 6C 7C 8C')), 'bury');
      return must(call(s, 2, [{ kind: k('KH'), together: 1, occurrence: 1 }]), 'call');
    };
    expect(start().turn).toBe(2);
    // K♣ led: seats 3, 0, 1 have no clubs (their aces are trump).
    expect(playAll(start(), 'KC', 'AD', 'AS', 'AH').lastTrick!.winner).toBe(1);
    expect(playAll(start(), 'KC', 'AD', 'AS', '3H').lastTrick!.winner).toBe(3);
    // A♣ led is a trump lead: seat 3 must follow with its only trump A♦, which ties and loses.
    const s = must(step(start(), 'AC'));
    expect(step(s, 'KD')).toEqual({ ok: false, error: 'must-play-all' });
    expect(playAll(s, 'AD', 'AS', '3H').lastTrick!.winner).toBe(2);
  });
});
