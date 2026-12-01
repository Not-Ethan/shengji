// House-rules acceptance probes: the organiser's own statements (A–D), one
// claim at a time, played out through the engine's public functions (the
// round state machine wherever the claim is about play) and the room view.
// Judged only against docs/rules.md and the organiser's words.

import { describe, expect, it } from 'vitest';
import {
  allowedDecks, asSingleUnit, buildDeck, bury, call, caught, closeDeclarations, ctxOf, declare, formatCards,
  groupOf, kindOf, parseCards, parseKind, play, scoreRound, someLegalFollow, startRound, tableMath, trickWinner,
} from '../../src/engine/index';
import type { Call, CardId, Group, RoundState, Step, TableMath, Trump } from '../../src/engine/index';
import { buildView, viewCardIds } from '../../src/room/view';
import { c, ctx, dealAll } from '../helpers';
import { act, connAt, lobbyOf, must as mustRoom, playRound, playUntil, seeded } from '../room/helpers';

// ---------------------------------------------------------------------------
// Helpers

const k = parseKind;

function ok(step: Step): RoundState {
  if (!step.ok) throw new Error(`refused: ${step.error}`);
  return step.state;
}

type Where = number | 'kitty';
type Fill = (kind: number, where: Where) => boolean;

// A full deck for this table: seat s holds at least the cards in hands[s], the
// kitty starts with the cards in kittyText (so a level card first fixes the
// trump when nobody declares), and every other card is placed where `fill`
// allows it, most constrained cards first, round-robin.
function buildDeal(math: TableMath, hands: readonly string[], kittyText: string, fill: Fill): CardId[] {
  const texts = [...Array.from({ length: math.players }, (_, s) => hands[s] ?? ''), kittyText];
  const sizes = texts.map((t) => (t.trim() === '' ? 0 : t.trim().split(/\s+/).length));
  const all = parseCards(texts.join(' '));
  for (const id of all) if (id >= math.totalCards) throw new Error(`more copies of ${formatCards([id])} than there are decks`);
  const parts: CardId[][] = [];
  let at = 0;
  for (const n of sizes) {
    parts.push(all.slice(at, at + n));
    at += n;
  }
  const dests: Where[] = [...Array.from({ length: math.players }, (_, s) => s), 'kitty'];
  const need = (w: Where) => (w === 'kitty' ? math.kitty : math.hand);
  const into = (w: Where) => (w === 'kitty' ? parts[math.players] : parts[w as number]);
  for (const w of dests) if (into(w).length > need(w)) throw new Error(`too many cards given to ${w}`);
  const used = new Set(all);
  const accepting = (id: CardId) => dests.filter((w) => fill(kindOf(id), w)).length;
  const pool = buildDeck(math.decks)
    .filter((id) => !used.has(id))
    .sort((a, b) => accepting(a) - accepting(b) || a - b);
  let turn = 0;
  const left: CardId[] = [];
  for (const id of pool) {
    let placed = false;
    for (let j = 0; j < dests.length && !placed; j++) {
      const w = dests[(turn + j) % dests.length];
      if (into(w).length < need(w) && fill(kindOf(id), w)) {
        into(w).push(id);
        turn = (turn + j + 1) % dests.length;
        placed = true;
      }
    }
    if (!placed) left.push(id);
  }
  if (left.length > 0) throw new Error(`cards with nowhere to go: ${formatCards(left)}`);
  const deck: CardId[] = [];
  for (let t = 0; t < math.hand; t++) for (let s = 0; s < math.players; s++) deck.push(parts[s][t]);
  return [...deck, ...parts[math.players]];
}

// Ids from this hand for the cards in the text (one distinct id per token).
function pick(hand: readonly CardId[], text: string): CardId[] {
  const avail = hand.slice();
  return text
    .trim()
    .split(/\s+/)
    .map((token) => {
      const kind = k(token);
      const i = avail.findIndex((id) => kindOf(id) === kind);
      if (i < 0) throw new Error(`not in hand: ${token} (hand: ${formatCards(hand)})`);
      return avail.splice(i, 1)[0];
    });
}

interface Spec {
  players: number;
  decks: number;
  dealer: number;
  levels?: number[];
  hands: string[];
  kitty?: string;
  fill?: Fill;
  declare?: { seat: number; cards: string };
  bury?: string; // default: bury exactly the cards taken from the kitty
  calls: Call[];
}

// A later round (the dealer is given) dealt, trump fixed, buried and called:
// the dealer is about to lead the first trick.
function setup(spec: Spec): RoundState {
  const math = tableMath(spec.players, spec.decks);
  const deck = buildDeal(math, spec.hands, spec.kitty ?? '', spec.fill ?? (() => true));
  let s = dealAll(startRound({ math, levels: spec.levels ?? new Array<number>(spec.players).fill(2), dealer: spec.dealer, deck }));
  if (spec.declare) s = ok(declare(s, spec.declare.seat, pick(s.hands[spec.declare.seat], spec.declare.cards)));
  s = ok(closeDeclarations(s));
  s = ok(bury(s, spec.dealer, spec.bury ? pick(s.hands[spec.dealer], spec.bury) : s.kittyTaken));
  return ok(call(s, spec.dealer, spec.calls));
}

const callOf = (card: string, together = 1, occurrence: number | 'last' = 1): Call => ({ kind: k(card), together, occurrence });

// The seat whose turn it is plays these cards (picked from their hand).
const P = (s: RoundState, text: string): Step => play(s, s.turn!, pick(s.hands[s.turn!], text));
const playOk = (s: RoundState, text: string): RoundState => ok(P(s, text));
const errorOf = (step: Step): string | null => (step.ok ? null : step.error);

// Whoever's turn it is: a single card when leading, else the engine's first legal follow.
function auto(s: RoundState): RoundState {
  const seat = s.turn!;
  const cards = s.trick === null ? [s.hands[seat][0]] : someLegalFollow(s.trick.units, s.hands[seat], ctxOf(s));
  return ok(play(s, seat, cards));
}
function finishTrick(s: RoundState): RoundState {
  let x = s;
  while (x.trick !== null) x = auto(x);
  return x;
}
function playToEnd(s: RoundState): RoundState {
  let x = s;
  while (x.phase === 'playing') x = auto(x);
  return x;
}

const group = (kind: number, level: number, trump: Trump): Group => groupOf(kind, { level, trump });
const isTrump = (kind: number, level: number, trump: Trump) => group(kind, level, trump) === 'T';

// ---------------------------------------------------------------------------
// A

describe('A', () => {
  // "The main difference is my friends and I play a version that's no teams.
  // Whoever is managing the 8 extra cards gets to decide what the teams are by
  // asking for a specific card."
  it('A: no teams; whoever manages the extra cards decides the teams by asking for a card', () => {
    const math = tableMath(4, 2);
    const deck = buildDeal(math, [], '2D', () => true);
    let s = ok(closeDeclarations(dealAll(startRound({ math, levels: [2, 2, 2, 2], dealer: 0, deck }))));
    expect(s.hands[0]).toHaveLength(math.hand + math.kitty); // the dealer manages the kitty
    s = ok(bury(s, 0, s.kittyTaken));
    expect(call(s, 1, [callOf('AS')])).toEqual({ ok: false, error: 'not-dealer' });
    const called = ok(call(s, 0, [callOf('AS')]));
    expect(called.friends).toEqual([]); // nobody is on a team yet
    expect(called.calls.map((x) => x.kind)).toEqual([k('AS')]);
  });

  // "So in a 4 player game if it's my round, I get to say 'first ace of
  // spades'. And then whoever plays the first ace of spades is my teammate."
  it('A: in a 4 player game I say "first ace of spades" and whoever plays it is my teammate', () => {
    let s = setup({
      players: 4, decks: 2, dealer: 0, kitty: '2D', calls: [callOf('AS')],
      hands: ['3S', '4S', 'AS', 'AS'],
      fill: (kind) => kind !== k('AS'),
    });
    s = playOk(s, '3S');
    s = playOk(s, '4S');
    s = playOk(s, 'AS'); // seat 2: the first ace of spades
    expect(s.friends).toEqual([2]);
    s = playOk(s, 'AS'); // seat 3: the second one
    expect(s.friends).toEqual([2]);
    expect(s.calls[0].friend).toBe(2);
  });

  // "Until teams are revealed everyone else is earning points."
  it('A: until teams are revealed everyone else is earning points', () => {
    let s = setup({
      players: 4, decks: 2, dealer: 0, kitty: '2D', calls: [callOf('AS')],
      hands: ['5H AH AS', 'AH AS', 'KH KS', '10H'],
      fill: (kind) => kind !== k('AS') && kind !== k('AH'),
    });
    s = playOk(s, '5H');
    s = playOk(s, 'AH'); // seat 1, who will turn out to be the friend
    s = playOk(s, 'KH');
    s = playOk(s, '10H');
    expect(s.lastTrick!.winner).toBe(1);
    expect(s.piles[1]).toBe(25); // not yet revealed: earning points
    expect(s.friends).toEqual([]);
  });

  // "It's also possible for me to not have a team if I ask for a pair of ace of
  // spades and no one has that specific pair I would just not have teammates."
  it('A: I ask for a pair of ace of spades, no one has that pair, so I have no teammates', () => {
    const start = setup({
      players: 4, decks: 2, dealer: 0, kitty: '2D', calls: [callOf('AS', 2, 1)],
      hands: ['', 'AS', '', 'AS'],
      fill: (kind) => kind !== k('AS'),
    });
    const end = playToEnd(start);
    expect(end.phase).toBe('done');
    expect(end.friends).toEqual([]);
    const r = end.result!;
    expect(r.winningSeats).toEqual(r.dealerSideWins ? [0] : [1, 2, 3]);
  });

  // (control for the claim above) whoever does play that pair is the teammate.
  it('A: (control) a player who plays the called pair of ace of spades is my teammate', () => {
    let s = setup({
      players: 4, decks: 2, dealer: 0, kitty: '2D', calls: [callOf('AS', 2, 1)],
      hands: ['3S 3S', '', 'AS AS', ''],
      fill: (kind) => kind !== k('AS'),
    });
    s = playOk(s, '3S 3S');
    s = auto(s);
    s = playOk(s, 'AS AS');
    expect(s.friends).toEqual([2]);
  });

  // rules.md 10.1 reads the pair call as "how many copies played together": a
  // player who HAS the pair but plays the two copies separately never answers it.
  it('A: (rules.md reading) a player who holds the called pair but plays it one card at a time is not my teammate', () => {
    let s = setup({
      players: 4, decks: 2, dealer: 0, kitty: '2D', calls: [callOf('AS', 2, 1)],
      hands: ['3S', '', 'AS AS', ''],
      fill: (kind, w) => kind !== k('AS') && (w !== 2 || group(kind, 2, 'D') !== 'S'),
    });
    s = playOk(s, '3S');
    s = auto(s);
    expect(errorOf(P(s, 'AS AS'))).toBe('wrong-count');
    s = playOk(s, 'AS'); // a single spade was led: seat 2 must split its pair
    expect(s.friends).toEqual([]);
    s = playToEnd(s);
    expect(s.friends).toEqual([]);
  });

  // "Levels are tracked per player."
  it('A: levels are tracked per player', () => {
    const math = tableMath(4, 2);
    const levels = [5, 3, 9, 2];
    const deck = buildDeal(math, ['', '3H 9H', '', ''], '9D', () => true);
    let s = dealAll(startRound({ math, levels, dealer: 2, deck }));
    expect(s.level).toBe(9); // the round's level rank is the dealer's own level
    // Seat 1 is at level 3, but the round's level cards are the dealer's 9s.
    expect(declare(s, 1, pick(s.hands[1], '3H'))).toEqual({ ok: false, error: 'not-level-or-joker' });
    s = ok(declare(s, 1, pick(s.hands[1], '9H')));
    s = ok(closeDeclarations(s));
    expect(s.dealer).toBe(2);
    s = ok(bury(s, 2, s.kittyTaken));
    s = ok(call(s, 2, [callOf('AS')]));
    const r = playToEnd(s).result!;
    for (let seat = 0; seat < 4; seat++) {
      const expected = r.winningSeats.includes(seat) ? Math.min(14, levels[seat] + r.gain) : levels[seat];
      expect(r.levelsAfter[seat]).toBe(expected);
    }
  });

  // "Couple other clarifications, if the non 庄 team wins the last hand, then
  // the buried points are multiplied by however many cards are played. So for
  // example if the last hand is a pair it's x2, three of a kind is x3 and so on."
  it('A: the non-庄 team wins the last hand with a pair: buried points x2', () => {
    let s = setup({
      players: 4, decks: 2, dealer: 0,
      hands: ['AH AH KH KH 10H 5H 3S', 'BJ BJ SJ SJ 2S 2S 2H 2H 2C 2C 2D 2D AS AS KS KS QS QS JS JS 10S 10S 9S 9S 8S 8S'],
      fill: (kind, w) => !(w === 2 || w === 3) || !isTrump(kind, 2, 'S'),
      declare: { seat: 1, cards: '2S 2S' },
      bury: 'KH KH 10H 5H',
      calls: [callOf('AH')], // the dealer holds both: never answered
    });
    expect(s.trump).toBe('S');
    s = playOk(s, '3S');
    s = playOk(s, '8S');
    s = finishTrick(s);
    expect(s.turn).toBe(1);
    s = finishTrick(playOk(s, '8S'));
    for (const pair of ['BJ BJ', 'SJ SJ', '2S 2S', '2H 2H', '2C 2C', '2D 2D', 'AS AS', 'KS KS', 'QS QS', 'JS JS', '10S 10S', '9S 9S']) {
      expect(s.turn).toBe(1);
      s = finishTrick(playOk(s, pair));
    }
    expect(s.phase).toBe('done');
    expect(s.lastTrick!.winner).toBe(1);
    expect(s.result).toMatchObject({ kittyPoints: 35, multiplier: 2, kittyBonus: 70 });
  });

  it('A: the non-庄 team wins the last hand with three of a kind: buried points x3', () => {
    let s = setup({
      players: 6, decks: 3, dealer: 0,
      hands: [
        '3S KH KH KH 5H 5H 5H AH AH AH',
        'BJ BJ BJ SJ SJ SJ 2S 2S 2S 2H 2H 2H 2C 2C 2C 2D 2D 2D AS AS AS KS KS KS QS QS',
      ],
      fill: (kind, w) => !(w === 3 || w === 4 || w === 5) || !isTrump(kind, 2, 'S'),
      declare: { seat: 1, cards: '2S 2S 2S' },
      bury: 'KH KH KH 5H 5H 5H',
      calls: [callOf('AH', 1, 1), callOf('AH', 1, 2)], // the dealer holds all three: never answered
    });
    s = playOk(s, '3S');
    s = playOk(s, 'QS');
    s = finishTrick(s);
    expect(s.turn).toBe(1);
    s = finishTrick(playOk(s, 'QS'));
    for (const triple of ['BJ BJ BJ', 'SJ SJ SJ', '2S 2S 2S', '2H 2H 2H', '2C 2C 2C', '2D 2D 2D', 'AS AS AS', 'KS KS KS']) {
      expect(s.turn).toBe(1);
      s = finishTrick(playOk(s, triple));
    }
    expect(s.phase).toBe('done');
    expect(s.lastTrick!.winner).toBe(1);
    expect(s.result).toMatchObject({ kittyPoints: 45, multiplier: 3, kittyBonus: 135 });
  });

  it('A: "and so on": a last hand of three cards played as a 甩牌 (A KK) is x3', () => {
    let s = setup({
      players: 4, decks: 2, dealer: 0,
      hands: ['AH AH KH KH 10H 5H 3S', 'BJ BJ SJ SJ 2S 2S 2H 2H 2C 2C 2D 2D AS AS KS KS QS QS JS JS 10S 10S 9S 9S 8S 8S'],
      fill: (kind, w) => !(w === 2 || w === 3) || !isTrump(kind, 2, 'S'),
      declare: { seat: 1, cards: '2S 2S' },
      bury: 'KH KH 10H 5H',
      calls: [callOf('AH')],
    });
    s = finishTrick(playOk(playOk(s, '3S'), '8S'));
    s = finishTrick(playOk(s, '8S'));
    for (const pair of ['BJ BJ', 'SJ SJ', '2S 2S', '2H 2H', '2C 2C', '2D 2D', 'QS QS', 'JS JS', '10S 10S', '9S 9S']) {
      expect(s.turn).toBe(1);
      s = finishTrick(playOk(s, pair));
    }
    s = finishTrick(playOk(s, 'AS'));
    expect(s.turn).toBe(1);
    s = playOk(s, 'AS KS KS');
    expect(s.trick!.failedThrow).toBeNull();
    s = finishTrick(s);
    expect(s.phase).toBe('done');
    expect(s.lastTrick!.winner).toBe(1);
    expect(s.result).toMatchObject({ kittyPoints: 35, multiplier: 3, kittyBonus: 105 });
  });

  it('A: (converse) when the 庄 side wins the last hand the buried points are not multiplied in', () => {
    let s = setup({
      players: 4, decks: 2, dealer: 1,
      hands: ['', 'BJ BJ SJ SJ 2S 2S 2H 2H 2C 2C 2D 2D AS AS KS KS QS QS JS JS 10S 10S 9S 9S 8S 8S'],
      kitty: 'KH KH 10H 5H',
      fill: (kind, w) => !(w === 2 || w === 3) || !isTrump(kind, 2, 'S'),
      declare: { seat: 1, cards: '2S 2S' },
      bury: 'KH KH 10H 5H',
      calls: [callOf('AH')],
    });
    for (const pair of ['BJ BJ', 'SJ SJ', '2S 2S', '2H 2H', '2C 2C', '2D 2D', 'AS AS', 'KS KS', 'QS QS', 'JS JS', '10S 10S', '9S 9S', '8S 8S']) {
      expect(s.turn).toBe(1);
      s = finishTrick(playOk(s, pair));
    }
    expect(s.phase).toBe('done');
    expect(s.lastTrick!.winner).toBe(1);
    expect(s.result).toMatchObject({ kittyPoints: 35, multiplier: 2, kittyBonus: 0 });
  });
});

// ---------------------------------------------------------------------------
// B

describe('B', () => {
  // "Bigger games should call more than one friend."
  it('B: bigger games call more than one friend', () => {
    expect(tableMath(4, 2).friends).toBe(1);
    expect(tableMath(6, 3).friends).toBe(2);
    expect(tableMath(8, 4).friends).toBe(3);
    // A 6-player round refuses a single call.
    const math = tableMath(6, 3);
    let s = ok(closeDeclarations(dealAll(startRound({ math, levels: new Array(6).fill(2), dealer: 0, deck: buildDeal(math, [], '2D', () => true) }))));
    s = ok(bury(s, 0, s.kittyTaken));
    expect(call(s, 0, [callOf('AS')])).toEqual({ ok: false, error: 'wrong-number' });
    expect(call(s, 0, [callOf('AS'), callOf('AH')]).ok).toBe(true);
  });

  // "Try to balance the players with the odd one out going to the non 庄."
  it('B: sides are balanced with the odd one out going to the non-庄', () => {
    for (let n = 4; n <= 16; n++) {
      const dealerSide = 1 + tableMath(n, Math.floor(n / 2)).friends;
      const attackers = n - dealerSide;
      expect(attackers - dealerSide).toBe(n % 2); // equal, or one more attacker
    }
  });

  // "The next 庄 rotates within the winning team, in playing order."
  it('B: the next 庄 rotates within the winning team, in playing order', () => {
    const m4 = tableMath(4, 2);
    const base = { math: m4, levels: [2, 2, 2, 2], kitty: [] as CardId[], lastLeadCount: 1 };
    // dealer 0 with friend 2 wins: the next 庄 is 2
    expect(scoreRound({ ...base, dealer: 0, friends: [2], piles: [0, 0, 0, 0], lastTrickWinner: 0 }).nextDealer).toBe(2);
    // dealer 2 with friend 0 wins: after 2 comes 3 (lost), then 0
    expect(scoreRound({ ...base, dealer: 2, friends: [0], piles: [0, 0, 0, 0], lastTrickWinner: 2 }).nextDealer).toBe(0);
    // dealer 0 with friend 2 loses: the attackers 1 and 3 won, 1 is next in play order
    expect(scoreRound({ ...base, dealer: 0, friends: [2], piles: [0, 120, 0, 0], lastTrickWinner: 1 }).nextDealer).toBe(1);
    // dealer 1 with friend 3 loses: attackers 0 and 2 won, 2 comes first after 1
    expect(scoreRound({ ...base, dealer: 1, friends: [3], piles: [120, 0, 0, 0], lastTrickWinner: 0 }).nextDealer).toBe(2);
    // six players, dealer 4 with friends 1 and 3 wins: 5 and 0 lost, so 1
    const m6 = tableMath(6, 3);
    expect(scoreRound({ math: m6, levels: new Array(6).fill(2), kitty: [], lastLeadCount: 1, dealer: 4, friends: [1, 3], piles: new Array(6).fill(0), lastTrickWinner: 4 }).nextDealer).toBe(1);
    // a 庄 who wins alone deals again
    expect(scoreRound({ ...base, dealer: 3, friends: [], piles: [0, 0, 0, 0], lastTrickWinner: 3 }).nextDealer).toBe(3);
  });

  it('B: the next 庄 rotates within the winning team (through the room)', () => {
    const { state: lobby, conns } = lobbyOf(['Ann', 'Bo', 'Cy', 'Di', 'Ed']);
    let st = mustRoom(act(lobby, conns[0], { t: 'start' })).state;
    st = playRound(st, conns, seeded(11)).state;
    expect(st.phase).toBe('roundEnd');
    const r = st.round!;
    const result = r.result!;
    const n = 5;
    let expected = -1;
    for (let i = 1; i <= n && expected < 0; i++) if (result.winningSeats.includes((r.dealer! + i) % n)) expected = (r.dealer! + i) % n;
    expect(result.nextDealer).toBe(expected);
    st = mustRoom(act(st, conns[0], { t: 'nextRound' })).state;
    expect(st.round!.dealer).toBe(expected);
    expect(st.round!.level).toBe(st.players[expected].level);
  });

  // "40 points per deck no bonus for winning alone."
  it('B: 40 points per deck', () => {
    const m2 = tableMath(4, 2);
    const base = { math: m2, levels: [2, 2, 2, 2], dealer: 0, friends: [2], kitty: [] as CardId[], lastTrickWinner: 0, lastLeadCount: 1 };
    expect(scoreRound({ ...base, piles: [0, 75, 0, 0] }).dealerSideWins).toBe(true);
    expect(scoreRound({ ...base, piles: [0, 80, 0, 0] }).dealerSideWins).toBe(false);
    const m3 = tableMath(6, 3);
    const base3 = { math: m3, levels: new Array(6).fill(2), dealer: 0, friends: [2, 4], kitty: [] as CardId[], lastTrickWinner: 0, lastLeadCount: 1 };
    expect(scoreRound({ ...base3, piles: [0, 115, 0, 0, 0, 0] }).dealerSideWins).toBe(true);
    expect(scoreRound({ ...base3, piles: [0, 120, 0, 0, 0, 0] }).dealerSideWins).toBe(false);
  });

  it('B: no bonus for winning alone', () => {
    const m2 = tableMath(4, 2);
    const base = { math: m2, levels: [2, 2, 2, 2], dealer: 0, kitty: [] as CardId[], lastTrickWinner: 0, lastLeadCount: 1 };
    for (const piles of [[0, 0, 0, 0], [0, 30, 0, 0], [0, 50, 0, 25]]) {
      const alone = scoreRound({ ...base, friends: [], piles });
      const withFriend = scoreRound({ ...base, friends: [2], piles: piles.map((p, s) => (s === 2 ? 0 : p)) });
      expect(alone.dealerSideWins).toBe(true);
      expect(alone.gain).toBe(withFriend.gain);
    }
  });

  // "拖拉机 is consecutive pairs, allowing skips for levels only. So if the
  // 庄's level is 4, 3355 becomes valid."
  it("B: if the 庄 is level 4, 3355 is a valid 拖拉机", () => {
    expect(asSingleUnit(c('3C 3C 5C 5C'), ctx(4, 'D'))).toMatchObject({ width: 2, length: 2 });
    expect(asSingleUnit(c('3C 3C 5C 5C'), ctx(7, 'D'))).toBeNull(); // no level between them: not a tractor
    expect(asSingleUnit(c('3C 3C 6C 6C'), ctx(4, 'D'))).toBeNull(); // only the level rank may be skipped
    let s = setup({
      players: 4, decks: 2, dealer: 0, levels: [4, 4, 4, 4], kitty: '4D', calls: [callOf('AH')],
      hands: ['3C 3C 5C 5C', '8C 8C 9C 9C 6C'],
      fill: (kind, w) => w !== 1 || group(kind, 4, 'D') !== 'C',
    });
    expect(s.level).toBe(4);
    s = playOk(s, '3C 3C 5C 5C');
    expect(s.trick!.failedThrow).toBeNull();
    expect(s.trick!.units).toHaveLength(1);
    expect(s.trick!.units[0]).toMatchObject({ width: 2, length: 2 });
    // ... and it forces a tractor out of the next player like any other
    expect(errorOf(P(s, '8C 8C 9C 6C'))).toBe('owes-structure');
    expect(errorOf(P(s, '8C 8C 9C 9C'))).toBeNull();
  });

  // "When someone plays a 拖拉机 you need to play (in the suit only) any 拖拉机
  // that you have followed by pairs followed by any cards from the suit."
  it('B: against a 拖拉机 you play any 拖拉机 you have, then pairs, then any cards of the suit', () => {
    let s = setup({
      players: 4, decks: 2, dealer: 0, kitty: '2D', calls: [callOf('AS')],
      hands: ['5H 5H 6H 6H', 'JH JH QH QH 10H 4H', '9H 9H 3H 3H KH 7H', '8H 8H AH 10H 4H'],
      fill: (kind, w) => w === 0 || w === 'kitty' || group(kind, 2, 'D') !== 'H',
    });
    s = playOk(s, '5H 5H 6H 6H');
    // seat 1 holds a 拖拉机: it must be played
    expect(errorOf(P(s, 'JH JH 10H 4H'))).toBe('owes-structure');
    s = playOk(s, 'JH JH QH QH');
    // seat 2 has no 拖拉机 but two pairs: both pairs
    expect(errorOf(P(s, '9H 9H KH 7H'))).toBe('owes-structure');
    s = playOk(s, '9H 9H 3H 3H');
    // seat 3 has one pair: the pair, then any hearts
    expect(errorOf(P(s, 'AH 10H 8H 4H'))).toBe('owes-structure');
    s = playOk(s, '8H 8H AH 4H');
    expect(s.lastTrick!.winner).toBe(1);
  });

  // "This rule doesn't apply if you don't have any cards in the suit (or run
  // out during the hand)."
  it("B: the rule doesn't apply if you have no cards in the suit, or run out during the hand", () => {
    let s = setup({
      players: 4, decks: 2, dealer: 0, kitty: '2D', calls: [callOf('AC')],
      hands: ['5H 5H 6H 6H', '3D 3D 4D 4D 3S 4S 5S 7S', 'KH 7H 8S 9S 10S', '9H 9H 3H JS'],
      fill: (kind, w) => w === 0 || w === 'kitty' || group(kind, 2, 'D') !== 'H',
    });
    s = playOk(s, '5H 5H 6H 6H');
    // seat 1 has no hearts: any four cards, its trump 拖拉机 is not forced
    s = playOk(s, '3S 4S 5S 7S');
    // seat 2 has two hearts: both, then anything
    expect(errorOf(P(s, 'KH 8S 9S 10S'))).toBe('must-play-all');
    s = playOk(s, 'KH 7H 8S 9S');
    // seat 3 has three hearts (a pair among them): all three, then anything
    s = playOk(s, '9H 9H 3H JS');
    expect(s.lastTrick!.winner).toBe(0);
  });

  // "Longer 拖拉机 beats shorter ones and force their play. So 334455 forces you
  // to play AAKKXX and wins over it."
  it('B: 334455 forces you to play AAKKXX and wins over it', () => {
    let s = setup({
      players: 4, decks: 2, dealer: 0, kitty: '2D', calls: [callOf('AH')],
      hands: ['3S 3S 4S 4S 5S 5S', 'AS AS KS KS 9S 8S 7S'],
      fill: (kind, w) => w === 0 || w === 'kitty' || group(kind, 2, 'D') !== 'S',
    });
    s = playOk(s, '3S 3S 4S 4S 5S 5S');
    expect(s.trick!.units).toHaveLength(1);
    expect(s.trick!.units[0]).toMatchObject({ width: 2, length: 3 });
    expect(errorOf(P(s, 'AS AS KS 9S 8S 7S'))).toBe('owes-structure');
    s = finishTrick(playOk(s, 'AS AS KS KS 9S 8S'));
    expect(s.lastTrick!.winner).toBe(0);
  });

  it('B: longer beats shorter when trumping too: trump AAKK+99 cannot take a led 334455, trump QQJJ1010 can', () => {
    let s = setup({
      players: 4, decks: 2, dealer: 0, kitty: '2D', calls: [callOf('AH')],
      hands: ['3S 3S 4S 4S 5S 5S', 'AD AD KD KD 9D 9D', 'QD QD JD JD 10D 10D', ''],
      fill: (kind, w) => !(w === 1 || w === 2) || group(kind, 2, 'D') !== 'S',
    });
    s = playOk(s, '3S 3S 4S 4S 5S 5S');
    s = playOk(s, 'AD AD KD KD 9D 9D');
    expect(trickWinner(s.trick!.units, s.trick!.plays, ctxOf(s))).toBe(0);
    s = playOk(s, 'QD QD JD JD 10D 10D');
    expect(trickWinner(s.trick!.units, s.trick!.plays, ctxOf(s))).toBe(2);
    s = finishTrick(s);
    expect(s.lastTrick!.winner).toBe(2);
  });

  it('B: 334455 forces AAKK and then the pairs that follow (AAKK + 99)', () => {
    const s = playOk(setup({
      players: 4, decks: 2, dealer: 0, kitty: '2D', calls: [callOf('AH')],
      hands: ['3S 3S 4S 4S 5S 5S', 'AS AS KS KS 9S 9S 7S'],
      fill: (kind, w) => w === 0 || w === 'kitty' || group(kind, 2, 'D') !== 'S',
    }), '3S 3S 4S 4S 5S 5S');
    expect(errorOf(P(s, 'AS AS KS KS 9S 7S'))).toBe('owes-structure');
    expect(errorOf(P(s, 'AS AS KS KS 9S 9S'))).toBeNull();
  });

  // "In reverse though AAKK would force one of 3344 or 4455 to be played and beats it."
  it('B: AAKK forces one of 3344 or 4455 and beats it', () => {
    let s = setup({
      players: 4, decks: 2, dealer: 0, kitty: '2D', calls: [callOf('AH')],
      hands: ['AS AS KS KS', '3S 3S 4S 4S 5S 5S 9S'],
      fill: (kind, w) => w === 0 || w === 'kitty' || group(kind, 2, 'D') !== 'S',
    });
    s = playOk(s, 'AS AS KS KS');
    expect(errorOf(P(s, '3S 3S 5S 5S'))).toBe('owes-structure');
    expect(errorOf(P(s, '3S 4S 5S 9S'))).toBe('owes-structure');
    expect(errorOf(P(s, '4S 4S 5S 5S'))).toBeNull();
    s = finishTrick(playOk(s, '3S 3S 4S 4S'));
    expect(s.lastTrick!.winner).toBe(0);
  });

  // "With more decks hands get wider so there's some general rules for those.
  // So 3 of a kind forces pairs out, but a pair cannot force you to split 3oak."
  it('B: 3 of a kind forces pairs out', () => {
    const s = playOk(setup({
      players: 6, decks: 3, dealer: 0, kitty: '2D', calls: [callOf('AS'), callOf('AC')],
      hands: ['8H 8H 8H', '9H 9H 6H 4H'],
      fill: (kind, w) => w !== 1 || group(kind, 2, 'D') !== 'H',
    }), '8H 8H 8H');
    expect(errorOf(P(s, '9H 6H 4H'))).toBe('owes-structure');
    expect(errorOf(P(s, '9H 9H 6H'))).toBeNull();
  });

  it('B: a pair cannot force you to split 3oak', () => {
    const s = playOk(setup({
      players: 6, decks: 3, dealer: 0, kitty: '2D', calls: [callOf('AS'), callOf('AC')],
      hands: ['8H 8H', '5H 5H 5H 9H 7H'],
      fill: (kind, w) => w !== 1 || group(kind, 2, 'D') !== 'H',
    }), '8H 8H');
    expect(errorOf(P(s, '9H 7H'))).toBeNull();
    // (control: an exact pair is forced)
    const t = playOk(setup({
      players: 6, decks: 3, dealer: 0, kitty: '2D', calls: [callOf('AS'), callOf('AC')],
      hands: ['8H 8H', '5H 5H 9H 7H'],
      fill: (kind, w) => w !== 1 || group(kind, 2, 'D') !== 'H',
    }), '8H 8H');
    expect(errorOf(P(t, '9H 7H'))).toBe('owes-structure');
  });

  // "Something like 333444 is a wider 拖拉机 and cannot be forced out by
  // something like AAKK provided you have enough other cards in the suit."
  it('B: 333444 cannot be forced out by AAKK when you have enough other cards in the suit', () => {
    const s = playOk(setup({
      players: 6, decks: 3, dealer: 0, kitty: '2D', calls: [callOf('AS'), callOf('AC')],
      hands: ['AH AH KH KH', '3H 3H 3H 4H 4H 4H 9H 8H 7H 6H'],
      fill: (kind, w) => w !== 1 || group(kind, 2, 'D') !== 'H',
    }), 'AH AH KH KH');
    expect(asSingleUnit(c('3H 3H 3H 4H 4H 4H'), ctx(2, 'D'))).toMatchObject({ width: 3, length: 2 });
    expect(errorOf(P(s, '9H 8H 7H 6H'))).toBeNull();
  });

  it('B: 333444 against AAKK without enough other cards in the suit: four hearts must still be played', () => {
    const s = playOk(setup({
      players: 6, decks: 3, dealer: 0, kitty: '2D', calls: [callOf('AS'), callOf('AC')],
      hands: ['AH AH KH KH', '3H 3H 3H 4H 4H 4H 9H AS AS AS'],
      fill: (kind, w) => w !== 1 || group(kind, 2, 'D') !== 'H',
    }), 'AH AH KH KH');
    expect(errorOf(P(s, '9H AS AS AS'))).toBe('must-follow');
    expect(errorOf(P(s, '3H 3H 4H 4H'))).toBeNull();
    // rules.md 9.4 example: "must play four of those seven cards; nothing more
    // is owed" -- so a play that breaks the 拖拉机 without forming one is legal.
    expect(errorOf(P(s, '3H 3H 3H 9H'))).toBeNull();
  });

  // "Same logic applies all the way up."
  it('B: same logic all the way up (4 of a kind forces triples and pairs; triples cannot split 4oak)', () => {
    const fill: Fill = (kind, w) => w !== 1 || group(kind, 2, 'D') !== 'H';
    const calls = [callOf('AS'), callOf('AC'), callOf('KS')];
    const quadVsTriple = playOk(setup({ players: 8, decks: 4, dealer: 0, kitty: '2D', calls, fill, hands: ['9H 9H 9H 9H', '7H 7H 7H 5H 4H 3H'] }), '9H 9H 9H 9H');
    expect(errorOf(P(quadVsTriple, '7H 7H 5H 4H'))).toBe('owes-structure');
    expect(errorOf(P(quadVsTriple, '7H 7H 7H 5H'))).toBeNull();
    const quadVsPair = playOk(setup({ players: 8, decks: 4, dealer: 0, kitty: '2D', calls, fill, hands: ['9H 9H 9H 9H', '7H 7H 5H 4H 3H'] }), '9H 9H 9H 9H');
    expect(errorOf(P(quadVsPair, '7H 5H 4H 3H'))).toBe('owes-structure');
    expect(errorOf(P(quadVsPair, '7H 7H 5H 4H'))).toBeNull();
    const tripleVsQuad = playOk(setup({ players: 8, decks: 4, dealer: 0, kitty: '2D', calls, fill, hands: ['9H 9H 9H', '7H 7H 7H 7H 5H 4H 3H'] }), '9H 9H 9H');
    expect(errorOf(P(tripleVsQuad, '5H 4H 3H'))).toBeNull();
    const tripleTractorVsQuadTractor = playOk(setup({
      players: 8, decks: 4, dealer: 0, kitty: '2D', calls, fill,
      hands: ['9H 9H 9H 10H 10H 10H', '3H 3H 3H 3H 4H 4H 4H 4H 8H 7H 6H 5H JH QH'],
    }), '9H 9H 9H 10H 10H 10H');
    expect(errorOf(P(tripleTractorVsQuadTractor, '8H 7H 6H 5H JH QH'))).toBeNull();
  });

  // "Failing a 甩牌 means someone else out there calls you out for you not
  // being the highest hand in the suit. So if I play AAQQ and someone else has
  // KK, I've failed and would be forced to play the QQ."
  it('B: I play AAQQ, someone else has KK: the 甩牌 fails and I am forced to play the QQ', () => {
    const s0 = setup({
      players: 4, decks: 2, dealer: 0, kitty: '2D', calls: [callOf('AH')],
      hands: ['AS AS QS QS', '', 'KS KS', ''],
    });
    const step = P(s0, 'AS AS QS QS');
    expect(step.ok).toBe(true);
    const s = ok(step);
    expect(step.ok && step.events).toContainEqual({ type: 'throwFailed', seat: 0, beatenBy: 2 });
    expect(formatCards(s.trick!.plays[0].cards)).toBe('QS QS');
    expect(s.trick!.units).toHaveLength(1);
    expect(s.trick!.failedThrow).toMatchObject({ seat: 0, beatenBy: 2 });
    expect(formatCards(s.trick!.failedThrow!.attempted)).toBe('AS AS QS QS');
    expect(s.hands[0].filter((id) => kindOf(id) === k('AS'))).toHaveLength(2); // the aces go back to the hand
  });

  // "This doesn't count for trump suit (so AAQQ is valid even if someone else
  // has no more of that suit and can kill my hand with two pairs from the trump suit)."
  it('B: AAQQ stands even if someone with no more of the suit can kill it with two trump pairs (and they do)', () => {
    let s = setup({
      players: 4, decks: 2, dealer: 0, kitty: '2D', calls: [callOf('AH')],
      hands: ['AS AS QS QS', '3D 3D 6D 6D', 'KS', 'KS'],
      fill: (kind, w) => w !== 1 || group(kind, 2, 'D') !== 'S',
    });
    s = playOk(s, 'AS AS QS QS');
    expect(s.trick!.failedThrow).toBeNull();
    expect(s.trick!.plays[0].cards).toHaveLength(4);
    expect(s.trick!.units.map((u) => [u.width, u.length])).toEqual([[2, 1], [2, 1]]);
    s = playOk(s, '3D 3D 6D 6D'); // two pairs from the trump suit
    s = finishTrick(s);
    expect(s.lastTrick!.winner).toBe(1);
  });

  // "For the number of buried cards, it should be at least the number of
  // players in the game, rounded up to ensure cards deal out evenly."
  it('B: buried cards are at least the number of players, rounded up so the cards deal out evenly', () => {
    for (let n = 4; n <= 16; n++) {
      for (const d of allowedDecks(n)) {
        const m = tableMath(n, d);
        expect(m.kitty).toBeGreaterThanOrEqual(n);
        expect((54 * d - m.kitty) % n).toBe(0);
        expect(m.kitty - n).toBeLessThan(n); // the smallest such number
        expect(m.hand * n + m.kitty).toBe(54 * d);
      }
    }
    expect(tableMath(5, 2).kitty).toBe(8);
    // In a round: 5 players, 2 decks: the dealer buries exactly 8
    const math = tableMath(5, 2);
    let s = ok(closeDeclarations(dealAll(startRound({ math, levels: new Array(5).fill(2), dealer: 0, deck: buildDeal(math, [], '2D', () => true) }))));
    expect(s.hands.map((h) => h.length)).toEqual([28, 20, 20, 20, 20]);
    expect(bury(s, 0, s.hands[0].slice(0, 7))).toEqual({ ok: false, error: 'wrong-count' });
    s = ok(bury(s, 0, s.hands[0].slice(0, 8)));
    expect(s.kitty).toHaveLength(8);
  });

  // "For calling friends in theory any legal hand is valid to call. So first
  // ace of spades, first pair of anything, last big joker. In practice it's
  // almost always aces or kings in off suits."
  it('B: first ace of spades, first pair of anything, last big joker are all valid calls', () => {
    const math = tableMath(4, 2);
    let s = ok(closeDeclarations(dealAll(startRound({ math, levels: [2, 2, 2, 2], dealer: 0, deck: buildDeal(math, [], '2D', () => true) }))));
    s = ok(bury(s, 0, s.kittyTaken));
    expect(call(s, 0, [callOf('AS', 1, 1)]).ok).toBe(true);
    for (const card of ['AS', '7C', 'KH', 'SJ', '2D']) expect(call(s, 0, [callOf(card, 2, 1)]).ok).toBe(true);
    expect(call(s, 0, [callOf('BJ', 1, 'last')]).ok).toBe(true);
    expect(call(s, 0, [callOf('KC', 1, 1)]).ok).toBe(true); // a king in an off suit
  });

  it('B: "last big joker" is answered by whoever plays the last big joker', () => {
    let s = setup({
      players: 4, decks: 2, dealer: 0, kitty: '2D', calls: [callOf('BJ', 1, 'last')],
      hands: ['3D', '4D', 'BJ', 'BJ'],
      fill: (kind) => kind !== k('BJ'),
    });
    s = playOk(s, '3D');
    s = playOk(s, '4D');
    s = playOk(s, 'BJ'); // seat 2: not the last one, seat 3 still holds one
    expect(s.friends).toEqual([]);
    s = playOk(s, 'BJ'); // seat 3: the last big joker
    expect(s.friends).toEqual([3]);
  });

  // "When calling single cards like first ace of spades typically the 庄 also
  // reveals whether they have one or not, but not necessarily the number. So I
  // would say I have at least one or I don't have."
  it('B: the 庄 reveals "I have at least one" or "I don\'t have", not the number', () => {
    const { state: lobby, conns } = lobbyOf(['Ann', 'Bo', 'Cy', 'Di', 'Ed', 'Fay']);
    let st = mustRoom(act(lobby, conns[0], { t: 'start' })).state;
    st = playUntil(st, conns, seeded(5), (x) => x.round!.phase === 'calling').state;
    const r = st.round!;
    const dealer = r.dealer!;
    const hand = r.hands[dealer];
    const held = kindOf(hand[0]);
    let notHeld = -1;
    for (let kind = 0; kind < 54 && notHeld < 0; kind++) if (!hand.some((id) => kindOf(id) === kind)) notHeld = kind;
    const calls: Call[] = [{ kind: held, together: 1, occurrence: 1 }, { kind: notHeld, together: 1, occurrence: 1 }];
    st = mustRoom(act(st, connAt(st, conns, dealer), { t: 'call', calls })).state;
    const other = (dealer + 1) % 6;
    const view = buildView(st, st.players[other].id, new Set(), 'test');
    const shown = view.round!.calls;
    expect(shown.map((x) => x.dealerHolds)).toEqual([true, false]);
    for (const x of shown) expect(Object.keys(x).sort()).toEqual(['dealerHolds', 'friend', 'kind', 'occurrence', 'together']);
  });
});

// ---------------------------------------------------------------------------
// C

describe('C', () => {
  // "One player cannot answer two calls. So if two calls are ace of spades and
  // ace of hearts. Once I play an ace of hearts, the first ace of spades not
  // played by me (or the 庄) is valid."
  it('C: calls AS and AH: once I play an AH, the first AS not played by me (or the 庄) is valid', () => {
    let s = setup({
      players: 6, decks: 3, dealer: 0, kitty: '2D', calls: [callOf('AS'), callOf('AH')],
      hands: ['3H AH AH', 'AH AS', '4H 3S', '5H AS', '6H AS', '7H'],
      fill: (kind) => kind !== k('AS') && kind !== k('AH'),
    });
    s = playOk(s, '3H');
    s = playOk(s, 'AH'); // seat 1 answers the AH call
    expect(s.friends).toEqual([1]);
    for (const card of ['4H', '5H', '6H', '7H']) s = playOk(s, card);
    expect(s.lastTrick!.winner).toBe(1);
    s = playOk(s, 'AS'); // seat 1 plays the first AS: it does not count
    expect(s.friends).toEqual([1]);
    expect(s.calls[0].friend).toBeNull();
    s = playOk(s, '3S');
    s = playOk(s, 'AS'); // seat 3: the first AS not played by seat 1
    expect(s.friends).toEqual([1, 3]);
    expect(s.calls.map((x) => x.friend)).toEqual([3, 1]);
  });

  it('C: one play holding both called cards answers only one call; the other goes to the next player', () => {
    let s = setup({
      players: 6, decks: 3, dealer: 0, kitty: '2D', calls: [callOf('AS'), callOf('AH')],
      hands: ['3C 3C AS AS AH', 'AS AH', '', '5C 5C AH'],
      fill: (kind, w) => kind !== k('AS') && kind !== k('AH') && (w !== 1 || group(kind, 2, 'D') !== 'C'),
    });
    s = playOk(s, '3C 3C');
    s = playOk(s, 'AS AH'); // seat 1 has no clubs and throws off both called cards
    expect(s.friends).toEqual([1]);
    expect(s.calls.map((x) => x.friend)).toEqual([1, null]);
    expect(s.calls[1].count).toBe(0);
    s = auto(s);
    s = playOk(s, '5C 5C');
    s = playToEnd(s);
    expect(s.calls.map((x) => x.friend)).toEqual([1, 3]); // seat 3's AH, the first AH not played by seat 1 or the 庄
  });

  it("C: the 庄's own copies don't count for a \"last\" call either", () => {
    let s = setup({
      players: 4, decks: 2, dealer: 0, kitty: '2D', calls: [callOf('BJ', 1, 'last')],
      hands: ['3D BJ', '', 'BJ', ''],
      fill: (kind) => kind !== k('BJ'),
    });
    s = playOk(s, '3D');
    s = auto(s);
    s = playOk(s, 'BJ'); // only the 庄 still holds a big joker
    expect(s.friends).toEqual([2]);
  });

  // "If I have all the spades and hearts then there's no teammate."
  it('C: if the player who answered holds all the AS and AH, there is no second teammate', () => {
    let s = setup({
      players: 6, decks: 3, dealer: 0, kitty: '2D', calls: [callOf('AS'), callOf('AH')],
      hands: ['3H', 'AH AH AH AS AS AS'],
      fill: (kind) => kind !== k('AS') && kind !== k('AH'),
    });
    s = playOk(s, '3H');
    s = playOk(s, 'AH');
    expect(s.friends).toEqual([1]);
    s = playToEnd(s);
    expect(s.friends).toEqual([1]);
    expect(s.calls[0].friend).toBeNull();
  });

  it('C: if the 庄 holds all the AS and AH, there is no teammate', () => {
    const s = playToEnd(setup({
      players: 6, decks: 3, dealer: 0, kitty: '2D', calls: [callOf('AS'), callOf('AH')],
      hands: ['AH AH AH AS AS AS'],
      fill: (kind) => kind !== k('AS') && kind !== k('AH'),
    }));
    expect(s.friends).toEqual([]);
    expect(s.result!.winningSeats).toEqual(s.result!.dealerSideWins ? [0] : [1, 2, 3, 4, 5]);
  });

  // "Points are thrown out."
  it('C: a friend\'s points are thrown out when they are revealed', () => {
    let s = setup({
      players: 4, decks: 2, dealer: 0, kitty: '2D', calls: [callOf('AS')],
      hands: ['5H AH AS', 'AH AS', 'KH KS', '10H'],
      fill: (kind) => kind !== k('AS') && kind !== k('AH'),
    });
    for (const card of ['5H', 'AH', 'KH', '10H']) s = playOk(s, card);
    expect(s.piles[1]).toBe(25);
    s = playOk(s, 'AS'); // seat 1 leads the called card and is revealed
    expect(s.friends).toEqual([1]);
    expect(s.piles[1]).toBe(0);
    s = playOk(s, 'KS');
    s = finishTrick(s);
    expect(s.lastTrick!.winner).toBe(1);
    expect(s.piles[1]).toBe(0); // the friend's trick scores nothing
    expect(caught(s)).toBe(s.piles[2] + s.piles[3]);
  });

  // "Everyone in the winning side goes up."
  it('C: everyone in the winning side goes up (庄 side wins; attackers win with a margin)', () => {
    const m = tableMath(4, 2);
    const base = { math: m, levels: [3, 6, 4, 9], dealer: 0, friends: [2], kitty: [] as CardId[], lastTrickWinner: 0, lastLeadCount: 1 };
    const dealerWin = scoreRound({ ...base, piles: [0, 30, 0, 20] });
    expect(dealerWin.dealerSideWins).toBe(true);
    expect(dealerWin.levelsAfter).toEqual([4, 6, 5, 9]);
    const attackersWin = scoreRound({ ...base, piles: [0, 70, 0, 60] });
    expect(attackersWin.dealerSideWins).toBe(false);
    expect(attackersWin.levelsAfter).toEqual([3, 7, 4, 10]);
  });

  // rules.md 11.3 and section 14 item 17: the sentence is read as "whenever a
  // side gains levels, every player on it gains them". Attackers who reach the
  // threshold by less than one step win the round, take over the deal, and gain
  // no level.
  it('C: everyone in the winning side goes up: attackers with exactly 40 points per deck win, take over the deal and gain no level (11.3, 14.17)', () => {
    const m = tableMath(4, 2);
    expect([m.threshold, m.step]).toEqual([80, 40]);
    const base = { math: m, levels: [3, 6, 4, 9], dealer: 0, friends: [2], kitty: [] as CardId[], lastTrickWinner: 1, lastLeadCount: 1 };
    const r = scoreRound({ ...base, piles: [0, 50, 0, 30] });
    expect(r.attackerPoints).toBe(80);
    expect(r.dealerSideWins).toBe(false); // the attackers are the winning side...
    expect(r.winningSeats).toEqual([1, 3]);
    expect(r.gain).toBe(0); // ...but floor((80 - 80) / 40) = 0 levels
    expect(r.levelsAfter).toEqual([3, 6, 4, 9]); // nobody moves, on either side
    expect(r.passedA).toEqual([]);
    expect(r.nextDealer).toBe(1); // the deal goes to the next winner after the dealer (11.4)
    // The whole band T <= P < T + S hands over the deal without a level; at T + S every attacker gains one.
    for (const piles of [[0, 60, 0, 20], [0, 115, 0, 0], [0, 0, 0, 115]]) {
      const x = scoreRound({ ...base, piles });
      expect(x.dealerSideWins).toBe(false);
      expect(x.gain).toBe(0);
      expect(x.levelsAfter).toEqual([3, 6, 4, 9]);
      expect(x.nextDealer).toBe(1);
    }
    const oneStep = scoreRound({ ...base, piles: [0, 70, 0, 50] });
    expect(oneStep.gain).toBe(1);
    expect(oneStep.levelsAfter).toEqual([3, 7, 4, 10]);
  });

  // "The 庄's own copies don't count for the calls."
  it("C: the 庄's own copies don't count for the calls", () => {
    let s = setup({
      players: 4, decks: 2, dealer: 0, kitty: '2D', calls: [callOf('AS')],
      hands: ['AS', '3S', 'AS', ''],
      fill: (kind) => kind !== k('AS'),
    });
    s = playOk(s, 'AS'); // the 庄 plays the first AS
    expect(s.friends).toEqual([]);
    s = playOk(s, '3S');
    s = playOk(s, 'AS'); // seat 2: the first AS not played by the 庄
    expect(s.friends).toEqual([2]);
  });

  // "[The multi-card rule] extends to all multi card calls."
  it("C: for multi-card calls too, the 庄's own pair does not count", () => {
    let s = setup({
      players: 8, decks: 4, dealer: 0, kitty: '2D', calls: [callOf('AS', 2, 1), callOf('AH', 2, 1), callOf('KC')],
      hands: ['AS AS', '3S 3S', 'AS AS'],
      fill: (kind) => kind !== k('AS'),
    });
    s = playOk(s, 'AS AS');
    expect(s.friends).toEqual([]);
    s = playOk(s, '3S 3S');
    s = playOk(s, 'AS AS');
    expect(s.friends).toEqual([2]);
    expect(s.calls[0].friend).toBe(2);
  });

  it('C: for multi-card calls too, one player cannot answer two calls', () => {
    let s = setup({
      players: 8, decks: 4, dealer: 0, kitty: '2D', calls: [callOf('AS', 2, 1), callOf('AH', 2, 1), callOf('KC')],
      hands: ['3H 3H AH AH', '4H 4H', 'AH AH AS AS', '5H 5H AS AS'],
      fill: (kind) => kind !== k('AS') && kind !== k('AH'),
    });
    s = playOk(s, '3H 3H');
    s = playOk(s, '4H 4H');
    s = playOk(s, 'AH AH'); // seat 2 answers the AH-pair call
    expect(s.friends).toEqual([2]);
    s = playOk(s, '5H 5H');
    s = finishTrick(s);
    expect(s.lastTrick!.winner).toBe(2);
    s = playOk(s, 'AS AS'); // seat 2's pair of AS does not count
    expect(s.calls[0].friend).toBeNull();
    s = playOk(s, 'AS AS'); // seat 3's does
    expect(s.friends).toEqual([2, 3]);
    expect(s.calls.map((x) => x.friend)).toEqual([3, 2, null]);
  });

  // "Sizes are arbitrary."
  it('C: sizes are arbitrary (a call may name three copies played together with three decks)', () => {
    let s = setup({
      players: 6, decks: 3, dealer: 0, kitty: '2D', calls: [callOf('KH', 3, 1), callOf('AS')],
      hands: ['3H 3H 3H', '', 'KH KH KH'],
      fill: (kind) => kind !== k('KH'),
    });
    s = playOk(s, '3H 3H 3H');
    s = auto(s);
    s = playOk(s, 'KH KH KH');
    expect(s.friends).toEqual([2]);
    // more copies together than there are decks is not a call
    const math = tableMath(6, 3);
    let t = ok(closeDeclarations(dealAll(startRound({ math, levels: new Array(6).fill(2), dealer: 0, deck: buildDeal(math, [], '2D', () => true) }))));
    t = ok(bury(t, 0, t.kittyTaken));
    expect(call(t, 0, [callOf('KH', 4, 1), callOf('AS')])).toEqual({ ok: false, error: 'bad-together' });
  });

  // "At least 4 players but realistically there's nothing stopping 15 person games."
  it('C: at least 4 players, and 15 person games work', () => {
    expect(() => tableMath(3, 1)).toThrow();
    const three = lobbyOf(['Ann', 'Bo', 'Cy']);
    expect(act(three.state, three.conns[0], { t: 'start' }).error).toBe('too-few-players');
    const names = Array.from({ length: 15 }, (_, i) => `P${i + 1}`);
    const fifteen = lobbyOf(names);
    let st = mustRoom(act(fifteen.state, fifteen.conns[0], { t: 'start' })).state;
    expect(st.round!.math).toMatchObject({ players: 15, decks: 7, kitty: 18, hand: 24, friends: 6 });
    st = playRound(st, fifteen.conns, seeded(3)).state;
    expect(['roundEnd', 'gameOver']).toContain(st.phase);
    expect(st.round!.result!.levelsAfter).toHaveLength(15);
  });
});

// ---------------------------------------------------------------------------
// D

describe('D', () => {
  // "Points buried shouldn't be public."
  // rules.md 5.3 and 13: nobody but the dealer knows what was buried or how many
  // points, until the round ends; the dealer may look at its buried cards again.
  it("D: points buried shouldn't be public", () => {
    const { state: lobby, conns } = lobbyOf(['Ann', 'Bo', 'Cy', 'Di']);
    let st = mustRoom(act(lobby, conns[0], { t: 'start' })).state;
    st = playUntil(st, conns, seeded(9), (x) => x.round!.phase === 'playing' && x.round!.tricksPlayed >= 3).state;
    const r = st.round!;
    const buried = r.kitty;
    expect(buried).toHaveLength(r.math.kitty);
    const viewers: (string | null)[] = [...st.players.map((p) => p.id), null];
    for (const id of viewers) {
      const view = buildView(st, id, new Set(), 'test');
      const rv = view.round!;
      const isDealer = view.you !== null && view.you.seat === rv.dealer;
      expect(rv.result).toBeNull();
      expect(rv.kittyTaken).toEqual([]);
      // The dealer alone sees the cards it buried; nobody else sees one of them.
      expect(rv.buried).toEqual(isDealer ? buried : []);
      const seen = new Set(viewCardIds(view));
      for (const card of buried) expect(seen.has(card)).toBe(isDealer);
      // No field carries the buried points before the end.
      expect(JSON.stringify(view)).not.toMatch(/kittyPoints|kittyBonus/i);
      let attackerPiles = 0;
      rv.piles.forEach((p, s) => { if (s !== rv.dealer && !rv.friends.includes(s)) attackerPiles += p; });
      expect(rv.caught).toBe(attackerPiles); // the running total holds no kitty points
    }
  });
});

describe('review probes', () => {
  // rules.md 11.3 and section 14 item 17 scale with the deck count: T = 40·D,
  // S = 20·D. The deal passes to the next winner after the dealer in play
  // order, wrapping past the last seat (11.4).
  it('C at one and three decks: attackers on T..T+S-5 take the deal with no level, at T+S each gains one; the dealer\'s side gains 3 / 2 / 1 below T', () => {
    const cases: { players: number; decks: number; dealer: number; friends: number[]; attackers: number[]; nextIfAttackersWin: number; nextIfDealerWins: number }[] = [
      { players: 4, decks: 1, dealer: 3, friends: [0], attackers: [1, 2], nextIfAttackersWin: 1, nextIfDealerWins: 0 },
      { players: 6, decks: 3, dealer: 5, friends: [1, 3], attackers: [0, 2, 4], nextIfAttackersWin: 0, nextIfDealerWins: 1 },
    ];
    for (const x of cases) {
      const m = tableMath(x.players, x.decks);
      expect([m.threshold, m.step]).toEqual([40 * x.decks, 20 * x.decks]);
      const levels = Array.from({ length: x.players }, (_, s) => 3 + s);
      const pilesFor = (p: number) => {
        const piles = new Array<number>(x.players).fill(0);
        piles[x.attackers[x.attackers.length - 1]] = p; // all on the last attacker, so the first one is not chosen for its pile
        return piles;
      };
      const score = (p: number) =>
        scoreRound({ math: m, levels, dealer: x.dealer, friends: x.friends, piles: pilesFor(p), kitty: [], lastTrickWinner: x.dealer, lastLeadCount: 1 });
      for (const p of [m.threshold, m.threshold + m.step - 5]) {
        const r = score(p);
        expect(r).toMatchObject({ attackerPoints: p, dealerSideWins: false, gain: 0, passedA: [], nextDealer: x.nextIfAttackersWin });
        expect(r.winningSeats).toEqual(x.attackers);
        expect(r.levelsAfter).toEqual(levels);
      }
      const up = score(m.threshold + m.step);
      expect(up.gain).toBe(1);
      expect(up.levelsAfter).toEqual(levels.map((l, s) => (x.attackers.includes(s) ? l + 1 : l)));
      for (const [p, gain] of [[0, 3], [5, 2], [m.step - 5, 2], [m.step, 1], [m.threshold - 5, 1]]) {
        const r = score(p);
        expect(r).toMatchObject({ dealerSideWins: true, gain, nextDealer: x.nextIfDealerWins });
        expect(r.levelsAfter).toEqual(levels.map((l, s) => (s === x.dealer || x.friends.includes(s) ? l + gain : l)));
      }
    }
  });
});
