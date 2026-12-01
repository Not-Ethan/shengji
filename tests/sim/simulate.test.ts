import { describe, expect, it } from 'vitest';
import * as engine from '../../src/engine/index';
import * as botModule from '../../src/engine/bot';
import {
  allowedDecks,
  botBury,
  botCalls,
  botDeclare,
  botPlay,
  botViewOf,
  buildDeck,
  checkCalls,
  checkDeclare,
  checkFollow,
  closeDeclarations,
  dealOne,
  groupOf,
  kindOf,
  makeKind,
  shuffle,
  singleGroup,
  startRound,
  tableMath,
} from '../../src/engine/index';
import type { BotView, CardId, Ctx, RoundState, Step, TableMath, Unit } from '../../src/engine/index';
import { c, ctx, dealAll, split, unit } from '../helpers';
import { LIMIT_MS, newStats, playGame, playRound } from './invariants';
import type { SimStats } from './invariants';

const seeded = (seed: number) => {
  let s = seed;
  return () => (s = (s * 48271) % 2147483647) / 2147483647;
};

// Set SIM_REPORT=1 to print the slowest engine call and the coverage counts.
const report = (title: string, stats: SimStats) => {
  if (process.env.SIM_REPORT) {
    const { slowest, ...counts } = stats;
    console.log(`${title}: slowest engine call ${slowest.ms.toFixed(1)} ms, ${slowest.what}\n  ${JSON.stringify(counts)}`);
  }
};

describe.each([[4, 1], [4, 2], [5, 2], [5, 3], [6, 3], [7, 3], [8, 4], [9, 4], [10, 5], [13, 6], [16, 8]])('N=%i D=%i', (n, d) => {
  it('plays 40 random rounds with every invariant holding', () => {
    const stats = newStats();
    for (let seed = 1; seed <= 40; seed++) {
      playRound(tableMath(n, d), Array(n).fill(2 + (seed % 13)), seed % 3 === 0 ? null : seed % n, seeded(seed * 7919 + n * 31 + d),
        { stats, label: `seed ${seed}` });
    }
    report(`N=${n} D=${d}`, stats);
    expect(stats.rounds).toBe(40);
    expect(stats.slowest.ms).toBeLessThanOrEqual(LIMIT_MS);
  }, 60_000);
});

it.each([[4, 2], [6, 3], [8, 4]])('plays whole games to a winner (N=%i D=%i)', (n, d) => {
  const stats = newStats();
  for (let seed = 1; seed <= 3; seed++) {
    const g = playGame(n, d, seeded(seed * 104729), { stats, label: `game ${seed}` });
    expect(g.winners.length).toBeGreaterThan(0);
    expect(g.rounds).toBeLessThan(400);
    for (const w of g.winners) expect(g.levels[w]).toBe(14);
  }
  report(`games N=${n} D=${d}`, stats);
}, 120_000);

it('the bot actually exercises throws, trumping, friends and failed throws', () => {
  const stats = newStats();
  const m = tableMath(6, 3);
  for (let seed = 1; seed <= 200; seed++) {
    const first = seed % 2 === 0;
    playRound(m, Array(6).fill(first ? 2 : 2 + (seed % 13)), first ? null : seed % 6, seeded(seed * 6007 + 17), { stats, label: `seed ${seed}` });
  }
  report('coverage N=6 D=3', stats);
  expect(stats.rounds).toBe(200);
  expect(stats.standingThrows).toBeGreaterThan(0);
  expect(stats.failedThrows).toBeGreaterThan(0);
  expect(stats.tractorLeads).toBeGreaterThan(0);
  expect(stats.trumpingWins).toBeGreaterThan(0);
  expect(stats.friendsRevealed).toBeGreaterThan(0);
  expect(stats.lastCallsAnswered).toBeGreaterThan(0);
  expect(stats.multiCopyCallsAnswered).toBeGreaterThan(0);
  expect(stats.unansweredCalls).toBeGreaterThan(0);
  expect(stats.kittyBonuses).toBeGreaterThan(0);
  expect(stats.firstRoundFlips).toBeGreaterThan(0);
  expect(stats.overrides).toBeGreaterThan(0);
  expect(stats.timerCloses).toBeGreaterThan(0);
  expect(stats.noTrumpRounds).toBeGreaterThan(0);
  expect(stats.attackerWins).toBeGreaterThan(0);
  expect(stats.attackerWins).toBeLessThan(200);
  expect(stats.refusals).toBeGreaterThan(200 * 20);
}, 120_000);

// The lobby allows hands of up to 33 cards (rules 2): for each table size the
// most decks it offers, which means sets of up to 10 identical cards.
describe.each(Array.from({ length: 13 }, (_, i) => i + 4).map((n) => [n, Math.max(...allowedDecks(n))]))('widest hands: N=%i D=%i', (n, d) => {
  it('plays 10 random rounds with every invariant holding', () => {
    const stats = newStats();
    for (let seed = 1; seed <= 10; seed++) {
      playRound(tableMath(n, d), Array(n).fill(2 + ((seed * 5) % 13)), seed % 4 === 0 ? null : (seed * 3) % n, seeded(seed * 3301 + n * 7 + d),
        { stats, label: `seed ${seed}` });
    }
    report(`widest N=${n} D=${d}`, stats);
    expect(stats.rounds).toBe(10);
  }, 60_000);
});

// ---------------------------------------------------------------------------
// The bot on its own

const must = (s: Step): RoundState => {
  if (!s.ok) throw new Error(s.error);
  return s.state;
};

// A view for tests: the given hand, nothing declared, no lead.
const viewOf = (hand: readonly CardId[], x: Ctx, math: TableMath, over: Partial<BotView> = {}): BotView => ({
  seat: 1, hand, ctx: x, math, phase: 'playing', dealer: 0, standing: null, level: x.level, leadUnits: null, ...over,
});

describe('the bot', () => {
  it('is exported from the engine index', () => {
    const all = engine as unknown as Record<string, unknown>;
    for (const [name, value] of Object.entries(botModule)) expect(all[name], name).toBe(value);
  });

  it('sees only what its seat may see', () => {
    const m = tableMath(4, 2);
    let s = dealAll(startRound({ math: m, levels: [5, 5, 5, 5], dealer: 2, deck: shuffle(buildDeck(2), seeded(3)) }));
    const v = botViewOf(s, 1);
    expect(v).toEqual({
      seat: 1, hand: s.hands[1], ctx: { level: 5, trump: 'NT' }, math: m, phase: 'declaring',
      dealer: 2, standing: null, level: 5, leadUnits: null,
    });
    expect(Object.keys(v).sort()).toEqual(['ctx', 'dealer', 'hand', 'leadUnits', 'level', 'math', 'phase', 'seat', 'standing']);
    s = must(closeDeclarations(s));
    expect(botViewOf(s, 2).hand).toHaveLength(m.hand + m.kitty);    // the dealer holds the kitty while burying
  });

  it('shows a follower the units of the lead, and the leader none', () => {
    const rng = seeded(11);
    const m = tableMath(4, 2);
    let s = must(closeDeclarations(dealAll(startRound({ math: m, levels: [2, 2, 2, 2], dealer: 0, deck: shuffle(buildDeck(2), rng) }))));
    s = must(engine.bury(s, 0, botBury(botViewOf(s, 0), rng)));
    s = must(engine.call(s, 0, botCalls(botViewOf(s, 0), rng)));
    expect(botViewOf(s, 0).leadUnits).toBeNull();
    s = must(engine.play(s, 0, botPlay(botViewOf(s, 0), rng)));
    expect(botViewOf(s, 1).leadUnits).toEqual(s.trick!.units);
  });

  it('declares about half the times it can, always legally, and never when it cannot', () => {
    const m = tableMath(4, 2);
    const x = ctx(7, 'NT');
    const rng = seeded(5);
    expect(botDeclare(viewOf(c('3H 4H 5S SJ BJ'), x, m, { phase: 'declaring' }), rng)).toBeNull();
    const hand = c('7H 7H 7S SJ SJ 3D');
    let declared = 0;
    for (let i = 0; i < 400; i++) {
      const cards = botDeclare(viewOf(hand, x, m, { phase: 'declaring' }), rng);
      if (cards === null) continue;
      declared++;
      expect(checkDeclare(null, 1, cards, hand, 7).ok).toBe(true);
    }
    expect(declared).toBeGreaterThan(140);
    expect(declared).toBeLessThan(260);
    // It overrides only with something stronger, and stays quiet outside the declaring phases.
    const standing = { seat: 0, kind: makeKind('S', 7), count: 2 };
    for (let i = 0; i < 50; i++) {
      const cards = botDeclare(viewOf(hand, x, m, { phase: 'dealing', standing }), rng);
      if (cards !== null) expect(checkDeclare(standing, 1, cards, hand, 7).ok).toBe(true);
      expect(botDeclare(viewOf(hand, x, m, { phase: 'burying' }), rng)).toBeNull();
    }
  });

  it('buries exactly the kitty size, distinct cards from its hand', () => {
    const rng = seeded(9);
    for (const [n, d] of [[4, 1], [6, 3], [16, 8]]) {
      const m = tableMath(n, d);
      const hand = shuffle(buildDeck(d), rng).slice(0, m.hand + m.kitty);
      const cards = botBury(viewOf(hand, ctx(2, 'S'), m, { phase: 'burying', seat: 0 }), rng);
      expect(cards).toHaveLength(m.kitty);
      expect(new Set(cards).size).toBe(m.kitty);
      for (const id of cards) expect(hand).toContain(id);
    }
  });

  it('makes valid, distinct calls at every table, mixing aces, kings, cards played together and "last"', () => {
    const rng = seeded(13);
    const seen = { ace: 0, king: 0, together: 0, last: 0 };
    for (let n = 4; n <= 16; n++) {
      for (const d of allowedDecks(n)) {
        const m = tableMath(n, d);
        for (let i = 0; i < 20; i++) {
          const hand = shuffle(buildDeck(d), rng).slice(0, m.hand);
          const calls = botCalls(viewOf(hand, ctx(2, 'S'), m, { phase: 'calling', seat: 0 }), rng);
          expect(checkCalls(calls, m)).toEqual({ ok: true });
          for (const call of calls) {
            if (call.occurrence === 'last') seen.last++;
            else if (call.together > 1) seen.together++;
            else if (call.kind % 13 === 12 && call.kind < 52) seen.ace++;
            else if (call.kind % 13 === 11 && call.kind < 52) seen.king++;
          }
        }
      }
    }
    for (const count of Object.values(seen)) expect(count).toBeGreaterThan(50);
  });

  it('leads cards of one group from its hand: one unit usually, a throw about one time in six', () => {
    const rng = seeded(17);
    const m = tableMath(6, 3);
    const x = ctx(9, 'H');
    let throws = 0;
    const tries = 600;
    for (let i = 0; i < tries; i++) {
      const hand = shuffle(buildDeck(3), rng).slice(0, 26);
      const cards = botPlay(viewOf(hand, x, m), rng);
      expect(cards.length).toBeGreaterThan(0);
      expect(new Set(cards).size).toBe(cards.length);
      for (const id of cards) expect(hand).toContain(id);
      expect(singleGroup(cards, x)).not.toBeNull();
      if (engine.asSingleUnit(cards, x) === null) throws++;
    }
    expect(throws).toBeGreaterThan(tries / 6 - 40);
    expect(throws).toBeLessThan(tries / 6 + 40);
  });

  it('leads one unit when no group holds two kinds, and breaks up a whole-group tractor it means to throw', () => {
    const m = tableMath(4, 3);
    const x = ctx(2, 'S');
    const rng = seeded(19);
    for (let i = 0; i < 100; i++) {
      // Every group holds a single kind, so every lead is one unit.
      expect(engine.asSingleUnit(botPlay(viewOf(c('AD AD 3C KH KH KH'), x, m), rng), x)).not.toBeNull();
    }
    let throws = 0;
    for (let i = 0; i < 300; i++) {
      // The only group is one tractor: a throw from it must leave a card out.
      const cards = botPlay(viewOf(c('5H 5H 6H 6H'), x, m), rng);
      expect(singleGroup(cards, x)).toBe('H');
      if (engine.asSingleUnit(cards, x) === null) throws++;
    }
    expect(throws).toBeGreaterThan(20);
  });

  it('always follows legally, often in another arrangement than the engine\'s example, and trumps when void', () => {
    const rng = seeded(23);
    const x = ctx(2, 'S');
    const m = tableMath(8, 4);
    const leads: Unit[][] = [
      [unit('AH AH', x)], [unit('AH AH AH', x)], [unit('AH AH KH KH', x)], [unit('KH', x)],
      split('AH AH KH KH 9H 9H 8H 8H', x), split('AH AH AH QH QH 10H', x), [unit('3S 3S 4S 4S', x)],
    ];
    let trumped = 0;
    let differs = 0;
    for (let i = 0; i < 200; i++) {
      const hand = shuffle(buildDeck(4), rng).slice(0, 26);
      for (const lead of leads) {
        const cards = botPlay(viewOf(hand, x, m, { leadUnits: lead }), rng);
        expect(checkFollow(lead, hand, cards, x)).toEqual({ ok: true });
        const example = engine.someLegalFollow(lead, hand, x);
        if ([...cards].sort().join() !== [...example].sort().join()) differs++;
      }
      // Void in hearts: about half the time the bot trumps with matching trump.
      const voidHand = hand.filter((id) => groupOf(kindOf(id), x) !== 'H');
      const lead = [unit('AH AH', x)];
      const cards = botPlay(viewOf(voidHand, x, m, { leadUnits: lead }), rng);
      expect(checkFollow(lead, voidHand, cards, x)).toEqual({ ok: true });
      if (engine.trickWinner(lead, [{ seat: 0, cards: lead[0].cards }, { seat: 1, cards }], x) === 1) trumped++;
    }
    expect(differs).toBeGreaterThan(200);
    expect(trumped).toBeGreaterThan(40);
  });

  it('uses only its view: the same view and random numbers give the same move', () => {
    const m = tableMath(5, 2);
    let s = startRound({ math: m, levels: [3, 3, 3, 3, 3], dealer: 1, deck: shuffle(buildDeck(2), seeded(29)) });
    for (let i = 0; i < 10; i++) s = dealOne(s);
    const view = botViewOf(s, 3);
    const copy = JSON.parse(JSON.stringify(view)) as BotView;
    expect(botDeclare(copy, seeded(31))).toEqual(botDeclare(view, seeded(31)));
    expect(botPlay(copy, seeded(37))).toEqual(botPlay(view, seeded(37)));
  });
});

// ---------------------------------------------------------------------------
// Review probes

describe('review probes', () => {
  // Parses every hand in one go, so repeats of a kind across hands get different decks.
  const handsOf = (texts: string[]): CardId[][] => {
    const sizes = texts.map((t) => t.trim().split(/\s+/).length);
    const ids = c(texts.join(' '));
    let at = 0;
    return sizes.map((n) => ids.slice(at, (at += n)));
  };
  const sortedOf = (cards: readonly CardId[]) => [...cards].sort((a, b) => a - b);
  const playOk = (s: RoundState, seat: number, cards: readonly CardId[]): RoundState => must(engine.play(s, seat, cards));

  // Rules 9.2: a throw that stands only in a split other than the canonical one is
  // played as that split, followers respond to it (9.4) and a trumping play must
  // match it (9.5). The simulations never reach this (nonCanonicalThrows stays 0).
  // Level 9, trump spades, three decks. Canonical KKQQJJ + K fails (seat 1's single
  // ace beats the single K), so the throw stands as QQJJ + KKK.
  const nonCanonical = () => {
    const m = tableMath(5, 3);
    const hands = handsOf([
      'KH KH KH QH QH JH JH 3C 4C 5C',
      'AH 4H 4H 2H 3H 3D 4D 5D 6D 7D',
      '8H 8H 8H 7H 7H 6H 6H 5H 3C 4C',
      '3S 3S 4S 4S 6S 6S 6S 8C 10C JC',
      '6C 7C 8C 10C JC QC KC AC 2C 3D',
    ]);
    const base = startRound({ math: m, levels: [9, 9, 9, 9, 9], dealer: 0, deck: buildDeck(3) });
    // A scripted mid-round state: play() reads only the hands, trump, level, turn, dealer and calls.
    const s0: RoundState = { ...base, phase: 'playing', hands, trump: 'S', turn: 0, calls: [], kitty: [] };
    return { s0, hands, x: ctx(9, 'S') };
  };

  it('a throw standing only in a non-canonical split is played, followed and trumped as that split', () => {
    const { s0, hands, x } = nonCanonical();
    const thrown = hands[0].slice(0, 7);
    let s = playOk(s0, 0, thrown);
    expect(s.trick!.failedThrow).toBeNull();
    expect(s.trick!.units.map((u) => [u.width, u.length])).toEqual([[2, 2], [3, 1]]);
    expect(sortedOf(s.trick!.plays[0].cards)).toEqual(sortedOf(thrown));
    // Seat 1 holds five hearts, fewer than seven: all of them plus any two.
    s = playOk(s, 1, [...hands[1].slice(0, 5), ...hands[1].slice(5, 7)]);
    // Seat 2 owes the tractor 7766 and the triple 888 against QQJJ + KKK; against the
    // canonical reading the triple would not be owed.
    const noTriple = [hands[2][0], hands[2][1], hands[2][3], hands[2][4], hands[2][5], hands[2][6], hands[2][7]];
    expect(engine.checkFollow(engine.canonicalSplit(thrown, x), hands[2], noTriple, x)).toEqual({ ok: true });
    expect(engine.play(s, 2, noTriple)).toEqual({ ok: false, error: 'owes-structure' });
    s = playOk(s, 2, hands[2].slice(0, 7));
    // Seat 3 is void in hearts: 3344 + 666 of spades matches QQJJ + KKK (and could not
    // match the canonical KKQQJJ + K).
    const trumping = hands[3].slice(0, 7);
    expect(engine.bestMatch(trumping, engine.canonicalSplit(thrown, x), x)).toBeNull();
    s = playOk(s, 3, trumping);
    s = playOk(s, 4, hands[4].slice(0, 7));
    expect(s.lastTrick!.winner).toBe(3);
    expect(s.lastTrick!.points).toBe(50);
    expect(s.piles[3]).toBe(50);
    expect(s.turn).toBe(3);
  });

  it('the bot follows a non-canonical standing split legally (seat 2 has only one legal play)', () => {
    const { s0, hands } = nonCanonical();
    let s = playOk(s0, 0, hands[0].slice(0, 7));
    s = playOk(s, 1, [...hands[1].slice(0, 5), ...hands[1].slice(5, 7)]);
    for (let seed = 1; seed <= 60; seed++) {
      const cards = botPlay(botViewOf(s, 2), seeded(seed));
      expect(sortedOf(cards)).toEqual(sortedOf(hands[2].slice(0, 7)));
    }
    s = playOk(s, 2, hands[2].slice(0, 7));
    let trumped = 0;
    for (let seed = 1; seed <= 60; seed++) {
      const v = botViewOf(s, 3);
      const cards = botPlay(v, seeded(seed * 13));
      expect(checkFollow(v.leadUnits!, v.hand, cards, v.ctx)).toEqual({ ok: true });
      const after = playOk(s, 3, cards);
      if (engine.trickWinner(after.trick!.units, after.trick!.plays, v.ctx) === 3) trumped++;
    }
    expect(trumped).toBeGreaterThan(10);
  });

  it('what the bot sees does not change with other seats\' hands, the kitty or the undealt stock', () => {
    const m = tableMath(6, 3);
    const rng = seeded(41);
    let s = startRound({ math: m, levels: [4, 4, 4, 4, 4, 4], dealer: 2, deck: shuffle(buildDeck(3), rng) });
    for (let i = 0; i < 5; i++) s = dealOne(s);
    const swapOthers = (st: RoundState, seat: number): RoundState => {
      const others = st.hands.map((_, x) => x).filter((x) => x !== seat);
      const rotated = others.map((_, i) => st.hands[others[(i + 1) % others.length]]);
      const hands = st.hands.map((h, x) => (x === seat ? h : rotated[others.indexOf(x)]));
      return { ...st, hands, kitty: [...st.kitty].reverse(), stock: [...st.stock].reverse() };
    };
    for (let seat = 0; seat < 6; seat++) expect(botViewOf(swapOthers(s, seat), seat)).toEqual(botViewOf(s, seat));
    s = must(closeDeclarations(dealAll(s)));
    s = must(engine.bury(s, 2, botBury(botViewOf(s, 2), rng)));
    s = must(engine.call(s, 2, botCalls(botViewOf(s, 2), rng)));
    s = must(engine.play(s, 2, botPlay(botViewOf(s, 2), rng)));
    for (let seat = 0; seat < 6; seat++) expect(botViewOf(swapOthers(s, seat), seat)).toEqual(botViewOf(s, seat));
  });

  it('follows the rules 9.4 throw example the only legal way', () => {
    const x = ctx(2, 'S');
    const m = tableMath(4, 2);
    const lead = split('AH AH KH KH 9H 9H 8H 8H', x);
    const hand = c('3H 3H 4H 4H 5H 5H 6H 6H QH QH 3D');
    for (let seed = 1; seed <= 100; seed++) {
      const cards = botPlay(viewOf(hand, x, m, { leadUnits: lead }), seeded(seed));
      expect(engine.formatCards(sortedOf(cards))).toBe(engine.formatCards(sortedOf(c('3H 3H 4H 4H 5H 5H 6H 6H'))));
    }
  });

  it('five decks: against five identical cards it always plays a triple, the rest free (rules 9.4)', () => {
    const x = ctx(2, 'S');
    const m = tableMath(10, 5);
    const lead = [unit('AH AH AH AH AH', x)];
    const hand = c('7H 7H 7H 8H 8H 8H JH 4H 3C 5D');
    for (let seed = 1; seed <= 100; seed++) {
      const cards = botPlay(viewOf(hand, x, m, { leadUnits: lead }), seeded(seed));
      expect(cards).toHaveLength(5);
      expect(cards.every((id) => groupOf(kindOf(id), x) === 'H')).toBe(true);
      const counts = Object.values(engine.countByKind(cards)).map((ids) => ids.length);
      expect(Math.max(...counts)).toBeGreaterThanOrEqual(3);
    }
  });

  it('as the standing declarer it only reinforces with the same card; others only override with something stronger', () => {
    const x = ctx(7, 'NT');
    const m = tableMath(6, 3);
    const hand = c('7H 7H 7H 7S 7S SJ SJ BJ BJ BJ 3D');
    const mine = { seat: 1, kind: engine.parseKind('7H'), count: 1 };
    const theirs = { seat: 0, kind: engine.parseKind('7S'), count: 2 };
    for (let seed = 1; seed <= 200; seed++) {
      const own = botDeclare(viewOf(hand, x, m, { phase: 'declaring', standing: mine }), seeded(seed));
      if (own !== null) {
        expect(own.every((id) => kindOf(id) === mine.kind)).toBe(true);
        expect(own.length).toBeGreaterThan(1);
      }
      const over = botDeclare(viewOf(hand, x, m, { phase: 'declaring', standing: theirs }), seeded(seed));
      if (over !== null) {
        const kind = kindOf(over[0]);
        expect(over.every((id) => kindOf(id) === kind)).toBe(true);
        const stronger = over.length > 2 || (over.length === 2 && kind >= 52);
        expect(stronger).toBe(true);
      }
    }
  });

  // The simulations only check a bot's follow with checkFollow, from the module the
  // bot builds its follows with, so a wrong reading of rules 9.4 would pass them.
  // Here rules 9.4 is read again, step by step, and compared with checkFollow on the
  // bot's follows, the engine's example and random plays of the led group.
  type Owing = { tractors: number[]; sets: number[] }; // tractor sizes in cards, set widths
  const owingOptions = (lead: readonly Unit[], inGroup: readonly CardId[], x: Ctx): { shapes: [number, number][] }[] => {
    const held: Record<number, number> = {};
    for (const id of inGroup) held[kindOf(id)] = (held[kindOf(id)] ?? 0) + 1;
    const kinds = Object.keys(held).map(Number);
    const all: { shapes: [number, number][]; owing: Owing }[] = [];
    const next = (ui: number, used: ReadonlySet<number>, shapes: [number, number][], owing: Owing): void => {
      if (ui === lead.length) {
        all.push({ shapes, owing });
        return;
      }
      const n = lead[ui].width;
      const free = (k: number, u: ReadonlySet<number>) => !u.has(k);
      // Step 3: the largest set of exactly s copies, 2 <= s < n, that fits; then the next unit.
      const narrower = (u: ReadonlySet<number>, sh: [number, number][], o: Owing, cards: number): void => {
        const s = Math.max(0, ...kinds.filter((k) => free(k, u) && held[k] >= 2 && held[k] < n && held[k] <= cards).map((k) => held[k]));
        if (s < 2) return next(ui + 1, u, sh, o);
        for (const k of kinds.filter((k) => free(k, u) && held[k] === s)) {
          narrower(new Set([...u, k]), [...sh, [s, 1]], { tractors: o.tractors, sets: [...o.sets, s] }, cards - s);
        }
      };
      // Step 2: a set of exactly n copies for each set still owed.
      const sets = (u: ReadonlySet<number>, sh: [number, number][], o: Owing, owed: number): void => {
        const exact = kinds.filter((k) => free(k, u) && held[k] === n);
        if (n < 2 || owed === 0 || exact.length === 0) return narrower(u, sh, o, owed * n);
        for (const k of exact) sets(new Set([...u, k]), [...sh, [n, 1]], { tractors: o.tractors, sets: [...o.sets, n] }, owed - 1);
      };
      // Step 1: the longest tractor of exact n-sets, up to the sets still owed.
      const tractors = (u: ReadonlySet<number>, sh: [number, number][], o: Owing, owed: number): void => {
        const at = new Map<number, number[]>();
        for (const k of kinds.filter((k) => free(k, u) && held[k] === n)) at.set(engine.positionOf(k, x), [...(at.get(engine.positionOf(k, x)) ?? []), k]);
        const runFrom = (p: number) => { let len = 0; while (at.has(p + len)) len++; return len; };
        const longest = Math.max(0, ...[...at.keys()].map(runFrom));
        if (n < 2 || owed < 2 || longest < 2) return sets(u, sh, o, owed);
        const len = Math.min(longest, owed);
        for (const p of [...at.keys()].filter((q) => runFrom(q) >= len)) {
          const choose = (i: number, picked: number[]): void => {
            if (i === len) return tractors(new Set([...u, ...picked]), [...sh, [n, len]], { tractors: [...o.tractors, n * len], sets: o.sets }, owed - len);
            for (const k of at.get(p + i)!) choose(i + 1, [...picked, k]);
          };
          choose(0, []);
        }
      };
      tractors(used, shapes, owing, lead[ui].length);
    };
    next(0, new Set(), [], { tractors: [], sets: [] });
    const total = (v: number[]) => v.reduce((a, b) => a + b, 0);
    const mostT = Math.max(...all.map((a) => total(a.owing.tractors)));
    const byT = all.filter((a) => total(a.owing.tractors) === mostT);
    const mostS = Math.max(...byT.map((a) => total(a.owing.sets)));
    return byT.filter((a) => total(a.owing.sets) === mostS);
  };
  // The play holds disjoint units of these shapes (any cards that form them).
  const holds = (play: readonly CardId[], shapes: readonly [number, number][], x: Ctx): boolean => {
    const left: Record<number, number> = {};
    for (const id of play) left[kindOf(id)] = (left[kindOf(id)] ?? 0) + 1;
    const order = [...shapes].sort((a, b) => b[0] * b[1] - a[0] * a[1]);
    const fit = (i: number): boolean => {
      if (i === order.length) return true;
      const [w, len] = order[i];
      const at = new Map<number, number[]>();
      for (const k of Object.keys(left).map(Number).filter((k) => left[k] >= w)) at.set(engine.positionOf(k, x), [...(at.get(engine.positionOf(k, x)) ?? []), k]);
      const choose = (p: number, j: number, picked: number[]): boolean => {
        if (j === len) {
          picked.forEach((k) => (left[k] -= w));
          const ok = fit(i + 1);
          picked.forEach((k) => (left[k] += w));
          return ok;
        }
        return (at.get(p + j) ?? []).some((k) => choose(p, j + 1, [...picked, k]));
      };
      return [...at.keys()].some((p) => choose(p, 0, []));
    };
    return fit(0);
  };
  const legalByRules = (lead: readonly Unit[], hand: readonly CardId[], play: readonly CardId[], x: Ctx): boolean => {
    const count = lead.reduce((a, u) => a + u.width * u.length, 0);
    const inGroup = hand.filter((id) => groupOf(kindOf(id), x) === lead[0].group);
    if (play.length !== count) return false;
    if (inGroup.length <= count) return inGroup.every((id) => play.includes(id));
    if (!play.every((id) => groupOf(kindOf(id), x) === lead[0].group)) return false;
    return owingOptions(lead, inGroup, x).some((o) => holds(play, o.shapes, x));
  };

  it('the step-by-step reading of rules 9.4 gives the rules\' own examples', () => {
    const x = ctx(2, 'S');
    const lead1 = (t: string) => [unit(t, x)];
    const legal = (lead: Unit[], hand: string, play: string) => legalByRules(lead, c(hand), c(play), x);
    expect(legal(lead1('AH AH'), '5H 5H 5H 9H 8H', '9H 8H')).toBe(true);
    expect(legal(lead1('AH AH'), '5H 5H 5H 9H 8H', '5H 5H')).toBe(true);
    expect(legal(lead1('AH AH'), '5H 5H 5H 9H 9H', '9H 9H')).toBe(true);
    expect(legal(lead1('AH AH'), '5H 5H 5H 9H 9H', '5H 5H')).toBe(true);
    expect(legal(lead1('AH AH'), '5H 5H 5H 9H 9H', '9H 5H')).toBe(false);
    expect(legal(lead1('AH AH AH'), '9H 9H 8H 6H', '9H 9H 8H')).toBe(true);
    expect(legal(lead1('AH AH AH'), '9H 9H 8H 6H', '9H 8H 6H')).toBe(false);
    expect(legal(lead1('AH AH KH KH'), '3H 3H 3H 4H 4H 4H 9H 8H 7H 6H', '9H 8H 7H 6H')).toBe(true);
    expect(legal(lead1('AH AH KH KH'), '3H 3H 3H 4H 4H 4H 9H', '9H 3H 4H 4H')).toBe(true);
    expect(legal(lead1('3H 3H 4H 4H 5H 5H'), 'AH AH KH KH 9H 9H 7H', 'AH AH KH KH 9H 9H')).toBe(true);
    expect(legal(lead1('3H 3H 4H 4H 5H 5H'), 'AH AH KH KH 9H 9H 7H', 'AH AH KH KH 9H 7H')).toBe(false);
    expect(legal(lead1('AH AH KH KH'), '3H 3H 4H 4H 5H 5H', '4H 4H 5H 5H')).toBe(true);
    expect(legal(lead1('AH AH KH KH'), '3H 3H 4H 4H 5H 5H', '3H 3H 5H 5H')).toBe(false);
    expect(legal(lead1('AH AH AH AH AH'), '7H 7H 7H 8H 8H 8H JH 4H', '7H 7H 7H JH 4H')).toBe(true);
    expect(legal(lead1('AH AH AH AH AH'), '7H 7H 7H 8H 8H 8H JH 4H', '7H 7H 8H 8H JH')).toBe(false);
    const thrown = split('AH AH KH KH 9H 9H 8H 8H', x);
    expect(legal(thrown, '3H 3H 4H 4H 5H 5H 6H 6H QH QH', '3H 3H 4H 4H 5H 5H 6H 6H')).toBe(true);
    expect(legal(thrown, '3H 3H 4H 4H 5H 5H 6H 6H QH QH', '4H 4H 5H 5H 3H 3H QH QH')).toBe(false);
  });

  it('checkFollow agrees with rules 9.4 read step by step, for single units and throws, 2 to 5 decks', () => {
    const trumps = ['S', 'H', 'C', 'D', 'NT'] as const;
    let compared = 0;
    let refused = 0;
    for (let seed = 1; seed <= 3000; seed++) {
      const rng = seeded(seed * 31 + 7);
      const d = 2 + (seed % 4);
      const x = ctx(2 + Math.floor(rng() * 13), trumps[Math.floor(rng() * 5)]);
      const deck = shuffle(buildDeck(d), rng);
      const g = groupOf(kindOf(deck[0]), x);
      const pool = deck.filter((id) => groupOf(kindOf(id), x) === g).slice(0, 6 + Math.floor(rng() * 20));
      const units = engine.candidateUnits(pool, x);
      const lead = rng() < 0.5
        ? [units[Math.floor(rng() * Math.min(6, units.length))]]
        : engine.canonicalSplit(shuffle(pool, rng).slice(0, 2 + Math.floor(rng() * 6)), x);
      const used = new Set(lead.flatMap((u) => u.cards));
      const rest = deck.filter((id) => !used.has(id));
      // Neighbouring kinds of the led group, so the follower holds sets and runs.
      const near = rest.filter((id) => groupOf(kindOf(id), x) === g).sort((a, b) => kindOf(a) - kindOf(b));
      const from = Math.floor(rng() * Math.max(1, near.length - 20));
      const hand = [...shuffle(near.slice(from, from + 20), rng).slice(0, 6 + Math.floor(rng() * 10)),
        ...rest.filter((id) => groupOf(kindOf(id), x) !== g).slice(0, 4)];
      const count = lead.reduce((a, u) => a + u.width * u.length, 0);
      const inGroup = hand.filter((id) => groupOf(kindOf(id), x) === g);
      if (inGroup.length <= count) continue;
      const view = viewOf(hand, x, tableMath(4, 2), { leadUnits: lead });
      const plays = [engine.someLegalFollow(lead, hand, x), ...Array.from({ length: 4 }, () => botPlay(view, rng)),
        ...Array.from({ length: 8 }, () => shuffle(inGroup, rng).slice(0, count))];
      for (const p of plays) {
        const byRules = legalByRules(lead, hand, p, x);
        const what = `level ${x.level} trump ${x.trump}: lead ${lead.map((u) => engine.formatCards(u.cards)).join(' + ')}, holding ${engine.formatCards(inGroup)}, play ${engine.formatCards(p)}`;
        expect(checkFollow(lead, hand, p, x).ok, what).toBe(byRules);
        compared++;
        if (!byRules) refused++;
      }
    }
    expect(compared).toBeGreaterThan(20_000);
    expect(refused).toBeGreaterThan(2_000);
  }, 120_000);
});
