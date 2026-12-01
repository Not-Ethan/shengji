// Whole rounds where every seat is the throw bot (tests/sim/throw-bot.ts), so
// that standing throws, failed throws, splits other than the canonical one,
// following a throw and trumping it are played end to end at every table size,
// with every invariant of the simulation driver (tests/sim/invariants.ts) on.

import { describe, expect, it } from 'vitest';
import {
  asSingleUnit,
  botBury,
  botCalls,
  botPlay,
  botViewOf,
  buildDeck,
  bury,
  call,
  candidateUnits,
  canonicalSplit,
  cardId,
  cardsInGroup,
  closeDeclarations,
  formatCards,
  kindOf,
  makeKind,
  play,
  removeCards,
  resolveLead,
  sameShape,
  shuffle,
  singleGroup,
  startRound,
  SUITS,
  tableMath,
  trickWinner,
} from '../../src/engine/index';
import type { CardId, Ctx, Play, RoundState, Step, Suit, TableMath, Unit } from '../../src/engine/index';
import { c, ctx, dealAll } from '../helpers';
import { LEAD_FOLLOW_LIMIT_MS, LIMIT_MS, newStats, playRound, referenceForced } from './invariants';
import type { SimPlayer, SimStats } from './invariants';
import { riskyThrow, sureThrow, THROW_BOT_DEFAULTS, throwBotPlay } from './throw-bot';

const seeded = (seed: number) => {
  let s = seed;
  return () => (s = (s * 48271) % 2147483647) / 2147483647;
};

const must = (s: Step): RoundState => {
  if (!s.ok) throw new Error(s.error);
  return s.state;
};

const TABLES: [number, number][] = [[4, 2], [5, 3], [6, 3], [8, 4], [10, 5], [12, 6], [16, 8]];
const SEEDS = 24;

// A deck for a round with a known dealer and a level rank of 2 to 10, in which
// the dealer can throw K K K + Q Q in a plain suit X that stands as those two
// units while its canonical split K K Q Q + K fails (rules 8.1, 9.2). Random
// deals almost never give a hand that can do this. The dealer is dealt every K
// of X, three Qs of X and every A of X but one; that one goes to the
// seat after the dealer, where it beats the single K, and nobody but the
// dealer can hold a pair of A or of K, which would beat Q Q. X never becomes
// trump: every level card of X lies in the kitty, behind a level card of
// another suit that a kitty flip turns up first. Needs three decks or more.
function steeredDeck(math: TableMath, dealer: number, level: number, rng: () => number): { deck: CardId[]; suit: Suit } {
  const { players: n, decks: d, hand } = math;
  const x = SUITS[Math.floor(rng() * 4)];
  const y = SUITS[(SUITS.indexOf(x) + 1 + Math.floor(rng() * 3)) % 4];
  const copies = (kind: number, count: number) => Array.from({ length: count }, (_, deck) => cardId(kind, deck));
  const fixed = new Map<number, CardId>();
  const kittyStart = n * hand;
  [cardId(makeKind(y, level), 0), ...copies(makeKind(x, level), d)].forEach((id, i) => fixed.set(kittyStart + i, id));
  [...copies(makeKind(x, 13), d), ...copies(makeKind(x, 12), Math.min(d, 3)), ...copies(makeKind(x, 14), d - 1)]
    .forEach((id, tick) => fixed.set(tick * n + dealer, id));
  fixed.set((dealer + 1) % n, cardId(makeKind(x, 14), d - 1));
  const placed = new Set(fixed.values());
  const rest = shuffle(buildDeck(d), rng).filter((id) => !placed.has(id));
  let next = 0;
  return { deck: Array.from({ length: math.totalCards }, (_, i) => fixed.get(i) ?? rest[next++]), suit: x };
}

// Each table's rounds are played once; the counting test adds them all up.
// With three decks or more, every third seed (1, 4, 7, …) deals a steered
// deck; seeds 5, 15 and 20 are first rounds (no dealer yet).
const runs = new Map<string, SimStats>();
function runTable(n: number, d: number): SimStats {
  const key = `${n}x${d}`;
  const done = runs.get(key);
  if (done) return done;
  const stats = newStats();
  const math = tableMath(n, d);
  for (let seed = 1; seed <= SEEDS; seed++) {
    const rng = seeded(seed * 9973 + n * 101 + d);
    const steered = d >= 3 && seed % 3 === 1;
    const first = !steered && seed % 5 === 0;
    const level = first ? 2 : steered ? 2 + ((seed + n) % 9) : 2 + ((seed * 3 + n) % 13);
    const dealer = first ? null : (seed * 5) % n;
    const deck = steered ? steeredDeck(math, dealer!, level, rng).deck : undefined;
    playRound(math, Array(n).fill(level), dealer, rng,
      { stats, label: `throw bot seed ${seed}${steered ? ' (steered deck)' : ''}`, play: throwBotPlay, ...(deck ? { deck } : {}) });
  }
  runs.set(key, stats);
  return stats;
}

// Set SIM_REPORT=1 to print the counts and the slowest calls.
const report = (title: string, stats: SimStats) => {
  if (process.env.SIM_REPORT) {
    const { slowest, slowestLead, slowestFollow, ...counts } = stats;
    console.log(`${title}: slowest call ${slowest.ms.toFixed(1)} ms (${slowest.what}); resolveLead ${slowestLead.ms.toFixed(1)} ms (${slowestLead.what}); `
      + `followRequirement ${slowestFollow.ms.toFixed(1)} ms (${slowestFollow.what})\n  ${JSON.stringify(counts)}`);
  }
};

describe.each(TABLES)('throw bot at N=%i D=%i', (n, d) => {
  it(`plays ${SEEDS} rounds with every invariant holding`, () => {
    const stats = runTable(n, d);
    report(`throw bot N=${n} D=${d}`, stats);
    expect(stats.rounds).toBe(SEEDS);
    // It throws whenever it can, so most leads of most rounds are throws.
    expect(stats.standingThrows + stats.failedThrows).toBeGreaterThan(SEEDS * 3);
    expect(stats.standingThrows).toBeGreaterThan(0);
    expect(stats.failedThrows).toBeGreaterThan(0);
    expect(stats.slowest.ms).toBeLessThanOrEqual(LIMIT_MS);
    expect(stats.slowestLead.ms).toBeLessThanOrEqual(LEAD_FOLLOW_LIMIT_MS);
    expect(stats.slowestFollow.ms).toBeLessThanOrEqual(LEAD_FOLLOW_LIMIT_MS);
  }, 180_000);
});

it('exercises standing, failed, followed, trumped, non-canonical and over-trumped throws', () => {
  const total = newStats();
  for (const [n, d] of TABLES) {
    const s = runTable(n, d);
    total.rounds += s.rounds;
    total.standingThrows += s.standingThrows;
    total.failedThrows += s.failedThrows;
    total.throwFollowsOwingStructure += s.throwFollowsOwingStructure;
    total.throwsTrumped += s.throwsTrumped;
    total.nonCanonicalThrows += s.nonCanonicalThrows;
    total.overtrumps += s.overtrumps;
    total.trumpTies += s.trumpTies;
  }
  report('throw bot, every table', total);
  expect(total.rounds).toBe(TABLES.length * SEEDS);
  expect(total.standingThrows).toBeGreaterThan(0);
  expect(total.failedThrows).toBeGreaterThan(0);
  // A follower holding more of the led group than was thrown, who owed a pair or more (9.4).
  expect(total.throwFollowsOwingStructure).toBeGreaterThan(0);
  // A standing throw in a plain suit won by a matching trumping play (9.5).
  expect(total.throwsTrumped).toBeGreaterThan(0);
  // A throw that stands only in a split other than the canonical one (9.2).
  expect(total.nonCanonicalThrows).toBeGreaterThan(0);
  // A later trumping play with a higher key took the trick from an earlier one (9.5).
  expect(total.overtrumps).toBeGreaterThan(0);
  // A later trumping play only equal to the best one before it, which stays ahead (9.5: ties go to the earlier).
  expect(total.trumpTies).toBeGreaterThan(0);
}, 600_000);

describe('the steered deck', () => {
  it('deals the dealer K K K + Q Q in a suit that cannot become trump, standing only as those units', () => {
    const count = (hand: readonly CardId[], kind: number) => hand.filter((id) => kindOf(id) === kind).length;
    for (const [n, d] of TABLES.filter(([, decks]) => decks >= 3)) {
      for (let seed = 1; seed <= 8; seed++) {
        const m = tableMath(n, d);
        const dealer = (seed * 3) % n;
        const level = 2 + (seed % 9);
        const { deck, suit } = steeredDeck(m, dealer, level, seeded(seed * 31 + n));
        expect([...deck].sort((a, b) => a - b)).toEqual(buildDeck(d));
        const s = dealAll(startRound({ math: m, levels: Array(n).fill(level), dealer, deck }));
        expect(count(s.hands[dealer], makeKind(suit, 13))).toBe(d);
        expect(count(s.hands[dealer], makeKind(suit, 12))).toBeGreaterThanOrEqual(3);
        expect(count(s.hands[dealer], makeKind(suit, 14))).toBe(d - 1);
        expect(count(s.hands[(dealer + 1) % n], makeKind(suit, 14))).toBe(1);
        // Nobody can declare the suit, and a kitty flip turns up another one.
        for (const hand of s.hands) expect(count(hand, makeKind(suit, level))).toBe(0);
        const closed = must(closeDeclarations(s));
        expect(closed.trump).not.toBe(suit);
        expect(closed.kittyRevealed).toHaveLength(1);
        // K K K + Q Q stands as a triple and a pair; canonically it is K K Q Q + K, and the A beats the K.
        const x: Ctx = { level, trump: closed.trump! };
        const hand = closed.hands[dealer];
        const thrown = [...hand.filter((id) => kindOf(id) === makeKind(suit, 13)).slice(0, 3), ...hand.filter((id) => kindOf(id) === makeKind(suit, 12)).slice(0, 2)];
        const lead = resolveLead(thrown, dealer, closed.hands, x);
        expect(lead.ok && lead.failedThrow).toBeNull();
        expect(lead.ok && lead.units.map((u) => [u.width, u.length])).toEqual([[3, 1], [2, 1]]);
        expect(canonicalSplit(thrown, x).map((u) => [u.width, u.length])).toEqual([[2, 2], [1, 1]]);
      }
    }
  });
});

// ---------------------------------------------------------------------------
// The throw bot on its own

// A round in its playing phase, the dealer to lead, dealt from a seeded deck
// (or a steered one, see steeredDeck), nobody declaring.
function playingState(n: number, d: number, seed: number, steered = false): RoundState {
  const rng = seeded(seed);
  const m = tableMath(n, d);
  const level = steered ? 2 + (seed % 9) : 2 + (seed % 13);
  const deck = steered ? steeredDeck(m, seed % n, level, rng).deck : shuffle(buildDeck(d), rng);
  let s = must(closeDeclarations(dealAll(startRound({ math: m, levels: Array(n).fill(level), dealer: seed % n, deck }))));
  s = must(bury(s, s.dealer!, botBury(botViewOf(s, s.dealer!), rng)));
  return must(call(s, s.dealer!, botCalls(botViewOf(s, s.dealer!), rng)));
}

const splitKey = (units: readonly Unit[]) => units.map((u) => `${u.width}x${u.length}:${u.kinds.join('.')}`).join(' ');

describe('the throw bot', () => {
  it('follows exactly as the engine bot does, given the same random numbers', () => {
    let compared = 0;
    for (let seed = 1; seed <= 60; seed++) {
      const [n, d] = TABLES[seed % TABLES.length];
      let s = playingState(n, d, seed);
      s = must(play(s, s.turn!, throwBotPlay(s, s.turn!, seeded(seed * 3))));
      for (let i = 0; i < 3 && s.trick !== null; i++) {
        const seat = s.turn!;
        const mine = throwBotPlay(s, seat, seeded(seed * 7 + i));
        expect(mine).toEqual(botPlay(botViewOf(s, seat), seeded(seed * 7 + i)));
        compared++;
        s = must(play(s, seat, mine));
      }
    }
    expect(compared).toBeGreaterThan(150);
  });

  it('leads several units of one group nearly every time a group of its hand holds two kinds', () => {
    let possible = 0;
    let thrown = 0;
    for (let seed = 1; seed <= 200; seed++) {
      const [n, d] = TABLES[seed % TABLES.length];
      const s = playingState(n, d, seed * 11);
      const seat = s.turn!;
      const x: Ctx = { level: s.level, trump: s.trump! };
      const cards = throwBotPlay(s, seat, seeded(seed));
      expect(cards.length).toBeGreaterThan(0);
      expect(new Set(cards).size).toBe(cards.length);
      for (const id of cards) expect(s.hands[seat]).toContain(id);
      expect(singleGroup(cards, x)).not.toBeNull();
      possible++;
      if (asSingleUnit(cards, x) === null) thrown++;
    }
    // Every dealt hand of these sizes holds some group with two kinds.
    expect(possible).toBe(200);
    expect(thrown).toBeGreaterThan(160);
  });

  // What a sure throw must be, whatever the deal: a throw of one group from the
  // hand that stands. Returns the lead it resolves to.
  const expectStands = (s: RoundState, cards: readonly CardId[], what: string) => {
    const seat = s.turn!;
    const x: Ctx = { level: s.level, trump: s.trump! };
    expect(new Set(cards).size).toBe(cards.length);
    for (const id of cards) expect(s.hands[seat]).toContain(id);
    expect(asSingleUnit(cards, x)).toBeNull();
    expect(singleGroup(cards, x)).not.toBeNull();
    const lead = resolveLead(cards, seat, s.hands, x);
    expect(lead.ok && lead.failedThrow, `${what}: ${formatCards(cards)}`).toBeNull();
    return { units: lead.ok ? lead.units : [], canonical: canonicalSplit(cards, x) };
  };

  it('its sure throws always stand', () => {
    let sure = 0;
    for (let seed = 1; seed <= 300; seed++) {
      const [n, d] = TABLES[seed % TABLES.length];
      const s = playingState(n, d, seed * 13 + 5);
      const cards = sureThrow(s, s.turn!, seeded(seed));
      if (cards === null) continue;
      sure++;
      expectStands(s, cards, `seed ${seed}`);
    }
    // At the first lead of a random deal about a quarter of hands have one.
    expect(sure).toBeGreaterThan(50);
  });

  it('given the hand for it, it finds throws that stand only in a split other than the canonical one', () => {
    let sure = 0;
    let nonCanonical = 0;
    for (let seed = 1; seed <= 120; seed++) {
      const [n, d] = TABLES[1 + (seed % (TABLES.length - 1))];
      const s = playingState(n, d, seed * 7 + 2, true);
      const cards = sureThrow(s, s.turn!, seeded(seed), { ...THROW_BOT_DEFAULTS, hiddenChance: 1 });
      if (cards === null) continue;
      sure++;
      const { units, canonical } = expectStands(s, cards, `steered seed ${seed}`);
      if (splitKey(units) !== splitKey(canonical)) nonCanonical++;
    }
    expect(sure).toBeGreaterThan(100);
    // Unless burying broke the pattern up, the throw found stands only in another split.
    expect(nonCanonical).toBeGreaterThan(60);
  });

  it('its risky throws are throws of one group from its hand, and nearly all of them fail', () => {
    let failed = 0;
    for (let seed = 1; seed <= 200; seed++) {
      const [n, d] = TABLES[seed % TABLES.length];
      const s = playingState(n, d, seed * 17 + 3);
      const seat = s.turn!;
      const x: Ctx = { level: s.level, trump: s.trump! };
      const cards = riskyThrow(s, seat, seeded(seed));
      expect(cards).not.toBeNull();
      expect(new Set(cards).size).toBe(cards!.length);
      for (const id of cards!) expect(s.hands[seat]).toContain(id);
      expect(asSingleUnit(cards!, x)).toBeNull();
      const lead = resolveLead(cards!, seat, s.hands, x);
      expect(lead.ok).toBe(true);
      if (lead.ok && lead.failedThrow !== null) failed++;
    }
    expect(failed).toBeGreaterThan(150);
  });

  it('decides only from the state and its random numbers, and leaves the state alone', () => {
    for (let seed = 1; seed <= 30; seed++) {
      const [n, d] = TABLES[seed % TABLES.length];
      const s = playingState(n, d, seed * 19);
      const snapshot = JSON.stringify(s);
      const copy = JSON.parse(snapshot) as RoundState;
      expect(throwBotPlay(copy, copy.turn!, seeded(seed))).toEqual(throwBotPlay(s, s.turn!, seeded(seed)));
      expect(JSON.stringify(s)).toBe(snapshot);
    }
  });
});

// ---------------------------------------------------------------------------
// The driver's reference for a failed throw's forced unit (rules 8.1, 9.2),
// and the engine against it on scripted hands.

describe('the forced unit of a failed throw', () => {
  // Parses every hand in one go, so repeats of a kind across hands get different decks.
  const handsOf = (texts: string[]): CardId[][] => {
    const sizes = texts.map((t) => t.trim().split(/\s+/).length);
    const ids = c(texts.join(' '));
    let at = 0;
    return sizes.map((size) => ids.slice(at, (at += size)));
  };
  const kindsOf = (cards: readonly CardId[]) => formatCards([...cards].sort((a, b) => kindOf(a) - kindOf(b)));

  // The whole of hands[0] is thrown by seat 0 and must fail. The reference lists
  // every unit still tied at the end; the rules always leave exactly one here.
  const forcedBoth = (texts: string[], x: Ctx) => {
    const hands = handsOf(texts);
    const ref = referenceForced(hands[0], 0, hands, x);
    const lead = resolveLead(hands[0], 0, hands, x);
    if (!lead.ok || lead.failedThrow === null) throw new Error('the throw was meant to fail');
    return { reference: ref.map((u) => kindsOf(u.cards)), engine: kindsOf(lead.failedThrow.forced) };
  };
  const expected = (text: string) => ({ reference: [kindsOf(c(text))], engine: kindsOf(c(text)) });

  it('rules 9.2 example: AA QQ against a KK is forced to QQ', () => {
    expect(forcedBoth(['AH AH QH QH', 'KH KH 3C 4C'], ctx(2, 'S'))).toEqual(expected('QH QH'));
  });

  it('the fewest cards come first, then the lowest top, whatever the width', () => {
    const x = ctx(2, 'S');
    // K and 88 are both beaten (by the A and by 99): the single goes although its top is higher.
    expect(forcedBoth(['KH 8H 8H', 'AH 9H 9H'], x)).toEqual(expected('KH'));
    // 9999 and 7766 are both four cards and both beaten: the lower top, 7766, goes
    // although the set is wider.
    expect(forcedBoth(['9H 9H 9H 9H 7H 7H 6H 6H', 'KH KH KH KH 3C 4C 5C 6C', 'QH QH JH JH 3D 4D 5D 6D'], x))
      .toEqual(expected('7H 7H 6H 6H'));
    // Only beaten units count: AAKK stands against these cards, so the beaten 9 goes.
    expect(forcedBoth(['AH AH KH KH 9H', 'QH QH JH JH 10H'], x)).toEqual(expected('9H'));
  });

  it('same size and top: suit order at the shared level position decides, not the width', () => {
    // Level 7, trump spades, four decks. The canonical split is 7♦7♦7♦7♦ (the wider)
    // and 7♥7♥ A♠A♠, both four cards with their top at the off-suit level position,
    // both beaten. ♥ comes before ♦, so the tractor goes although the set is wider.
    const x = ctx(7, 'S');
    expect(forcedBoth(['7D 7D 7D 7D 7H 7H AS AS', '7S 7S 7S 7S 3C 4C 5C 6C', 'SJ SJ BJ BJ 3D 4D 5D 6D'], x))
      .toEqual(expected('7H 7H AS AS'));
    // With the suits the other way round the set goes.
    expect(forcedBoth(['7H 7H 7H 7H 7D 7D AS AS', '7S 7S 7S 7S 3C 4C 5C 6C', 'SJ SJ BJ BJ 3D 4D 5D 6D'], x))
      .toEqual(expected('7H 7H 7H 7H'));
  });

  it('two singles at the shared level position: ♠ ♥ ♣ ♦ decides', () => {
    const x = ctx(7, 'S');
    expect(forcedBoth(['7D 7C', '7S 3H'], x)).toEqual(expected('7C'));
    expect(forcedBoth(['7D 7H 7C', '7S 3H 4H'], x)).toEqual(expected('7H'));
  });

  it('a canonical split with no beaten unit gives no forced unit', () => {
    const hands = handsOf(['AH AH KH', '3H 4H 5H']);
    expect(referenceForced(hands[0], 0, hands, ctx(2, 'S'))).toEqual([]);
  });
});

describe('the driver with a player of its own', () => {
  it('notices a player that changes the state it was shown', () => {
    const meddling = (s: RoundState, seat: number, rng: () => number): CardId[] => {
      const cards = throwBotPlay(s, seat, rng);
      s.hands[(seat + 1) % s.hands.length].reverse();
      return cards;
    };
    expect(() => playRound(tableMath(4, 2), [2, 2, 2, 2], 0, seeded(5), { play: meddling })).toThrow(/changed the state/);
  });

  it('gives the player the whole state, other hands included', () => {
    const seen: number[] = [];
    const watching = (s: RoundState, seat: number, rng: () => number): CardId[] => {
      seen.push(s.hands.filter((h) => h.length > 0).length);
      return throwBotPlay(s, seat, rng);
    };
    playRound(tableMath(5, 2), [3, 3, 3, 3, 3], 1, seeded(7), { play: watching });
    expect(seen.length).toBeGreaterThan(0);
    expect(seen[0]).toBe(5);
  });
});

// ---------------------------------------------------------------------------
// Review probes (Task 20d review, round 1).

describe('review probes', () => {
  // Rules 8.1 unit order written out again: more cards, then the wider, then the
  // higher top, then the kinds from the top down (suit order at the shared
  // level position). Negative when `a` is the larger.
  const ruleOrder = (a: Unit, b: Unit): number => {
    const size = b.width * b.length - a.width * a.length;
    if (size !== 0) return size;
    if (a.width !== b.width) return b.width - a.width;
    if (a.top !== b.top) return b.top - a.top;
    for (let i = 0; i < Math.min(a.kinds.length, b.kinds.length); i++) if (a.kinds[i] !== b.kinds[i]) return a.kinds[i] - b.kinds[i];
    return 0;
  };
  // Every split of the cards into units, each listed largest first.
  const allSplits = (cards: readonly CardId[], x: Ctx): Unit[][] => {
    if (cards.length === 0) return [[]];
    const lowest = Math.min(...cards.map(kindOf));
    const out: Unit[][] = [];
    for (const u of candidateUnits(cards, x)) {
      if (!u.kinds.includes(lowest)) continue;
      for (const rest of allSplits(removeCards(cards, u.cards), x)) out.push([u, ...rest].sort(ruleOrder));
    }
    return out;
  };
  const compareSplits = (a: readonly Unit[], b: readonly Unit[]): number => {
    for (let i = 0; i < Math.min(a.length, b.length); i++) {
      const d = ruleOrder(a[i], b[i]);
      if (d !== 0) return d;
    }
    return a.length - b.length;
  };
  // Rules 9.2: the first split in split order in which no other hand beats a unit.
  const firstStanding = (cards: readonly CardId[], leader: number, hands: readonly (readonly CardId[])[], x: Ctx): Unit[] | null => {
    const memo = new Map<string, boolean>();
    const beaten = (u: Unit): boolean => {
      const key = `${u.width}x${u.length}@${u.top}`;
      let b = memo.get(key);
      if (b === undefined) {
        b = hands.some((hand, s) => s !== leader && candidateUnits(cardsInGroup(hand, u.group, x), x).some((v) => sameShape(v, u) && v.top > u.top));
        memo.set(key, b);
      }
      return b;
    };
    const standing = allSplits(cards, x).filter((split) => !split.some(beaten)).sort(compareSplits);
    return standing[0] ?? null;
  };
  const shapes = (units: readonly Unit[]) => units.map((u) => [u.width, u.length]);

  it('KKKK + QQQ (seven cards, four decks) stands as the set and the triple, the first standing split after the canonical KKKQQQ + K', () => {
    const x = ctx(2, 'S');
    const ids = c('KH KH KH KH QH QH QH AH 3C 4C JH JH JH 5D');
    const hands = [ids.slice(0, 7), ids.slice(7, 10), ids.slice(10)];
    expect(shapes(canonicalSplit(hands[0], x))).toEqual([[3, 2], [1, 1]]);
    const lead = resolveLead(hands[0], 0, hands, x);
    expect(lead.ok && lead.failedThrow).toBeNull();
    expect(lead.ok && splitKey(lead.units)).toBe(splitKey(firstStanding(hands[0], 0, hands, x)!));
    expect(lead.ok && shapes(lead.units)).toEqual([[4, 1], [3, 1]]);
  });

  it('throw-bot rounds: every throw of 7 to 9 cards (past the driver\'s exhaustive limit of 6) resolves as rules 9.2 say', () => {
    let standingChecked = 0;
    let nonCanonicalBig = 0;
    let failedChecked = 0;
    const wrong: string[] = [];
    const checking: SimPlayer = (s, seat, rng) => {
      const cards = throwBotPlay(s, seat, rng);
      const x: Ctx = { level: s.level, trump: s.trump! };
      if (s.trick === null && cards.length >= 7 && cards.length <= 9 && asSingleUnit(cards, x) === null) {
        const lead = resolveLead(cards, seat, s.hands, x);
        const first = firstStanding(cards, seat, s.hands, x);
        if (!lead.ok) wrong.push(`refused ${formatCards(cards)}`);
        else if (lead.failedThrow === null) {
          standingChecked++;
          if (splitKey(lead.units) !== splitKey(canonicalSplit(cards, x))) nonCanonicalBig++;
          if (first === null || splitKey(first) !== splitKey(lead.units)) {
            wrong.push(`${formatCards(cards)} (level ${x.level}, trump ${x.trump}) stands as ${splitKey(lead.units)}, rules give ${first ? splitKey(first) : 'none'}`);
          }
        } else {
          failedChecked++;
          if (first !== null) wrong.push(`${formatCards(cards)} (level ${x.level}, trump ${x.trump}) failed but stands as ${splitKey(first)}`);
        }
      }
      return cards;
    };
    for (const [n, d] of TABLES.filter(([, decks]) => decks >= 3)) {
      const m = tableMath(n, d);
      for (let seed = 1; seed <= 10; seed++) {
        const rng = seeded(seed * 7727 + n * 13 + d);
        const dealer = (seed * 3) % n;
        const level = 2 + ((seed + n) % 9);
        const deck = seed % 2 === 1 ? steeredDeck(m, dealer, level, rng).deck : shuffle(buildDeck(d), rng);
        playRound(m, Array(n).fill(level), dealer, rng, { label: `review probe seed ${seed}`, play: checking, deck });
      }
    }
    expect(wrong).toEqual([]);
    expect(standingChecked).toBeGreaterThan(0);
    expect(failedChecked).toBeGreaterThan(0);
    // Steered decks make the bot throw KKKK + QQQ (seven cards, canonically KKKQQQ + K):
    // standing only in a non-canonical split, and beyond the driver's exhaustive check.
    expect(nonCanonicalBig).toBeGreaterThan(0);
  }, 300_000);

  // Hands parsed in one go, so repeats of a kind across hands get different decks.
  const handsOf = (texts: string[]): CardId[][] => {
    const sizes = texts.map((t) => t.trim().split(/\s+/).length);
    const ids = c(texts.join(' '));
    let at = 0;
    return sizes.map((size) => ids.slice(at, (at += size)));
  };
  const sortedKinds = (cards: readonly CardId[]) => formatCards([...cards].sort((a, b) => kindOf(a) - kindOf(b)));
  const forced = (texts: string[], x: Ctx) => {
    const hands = handsOf(texts);
    const lead = resolveLead(hands[0], 0, hands, x);
    if (!lead.ok || lead.failedThrow === null) throw new Error('the throw was meant to fail');
    return { engine: sortedKinds(lead.failedThrow.forced), reference: referenceForced(hands[0], 0, hands, x).map((u) => sortedKinds(u.cards)) };
  };

  it('no-trump: every suit\'s level card shares one position, so suit order picks the forced single (9.2)', () => {
    const x = ctx(7, 'NT');
    expect(forced(['7D 7H', 'SJ 3C'], x)).toEqual({ engine: sortedKinds(c('7H')), reference: [sortedKinds(c('7H'))] });
    expect(forced(['7D 7C 7S', 'BJ 3C 4C'], x)).toEqual({ engine: sortedKinds(c('7S')), reference: [sortedKinds(c('7S'))] });
  });

  it('no-trump, four decks: a set and a tractor of four cards both beaten, the lower top goes although the set is wider and canonically first', () => {
    // Canonical split: 7♦7♦7♦7♦ (position 0) then 7♥7♥ SJ SJ (top 1). BJ×4 beats the set,
    // SJ SJ BJ BJ beats the tractor. Fewest cards tie; the lowest top is the set's.
    const x = ctx(7, 'NT');
    const r = forced(['7D 7D 7D 7D 7H 7H SJ SJ', 'BJ BJ BJ BJ SJ SJ 3C 4C'], x);
    expect(r).toEqual({ engine: sortedKinds(c('7D 7D 7D 7D')), reference: [sortedKinds(c('7D 7D 7D 7D'))] });
  });

  it('level A: the plain suit tops out at K and an A of that suit is trump, so it neither beats nor is beaten in the suit', () => {
    const x = ctx(14, 'S');
    // K♥ Q♥ against A♥ A♥ (trump) and a J♥: nothing in hearts beats either single, the throw stands.
    const stands = handsOf(['KH QH', 'AH AH 3C', 'JH 4C 5C']);
    const lead = resolveLead(stands[0], 0, stands, x);
    expect(lead.ok && lead.failedThrow).toBeNull();
    expect(lead.ok && lead.units.length).toBe(2);
    // Another K♥ beats the single Q♥: forced to Q♥, by the engine and the reference.
    expect(forced(['KH QH', 'AH AH 3C', 'KH 4C 5C'], x)).toEqual({ engine: sortedKinds(c('QH')), reference: [sortedKinds(c('QH'))] });
  });

  it('level 2: 3 is the lowest plain card and A K are neighbours; the named player wraps from the last seat to seat 0', () => {
    const x = ctx(2, 'D');
    // Seat 3 of 4 throws A♥A♥ K♥K♥ 3♥ (canonically the tractor and a single 3).
    // Seats 0 and 2 can beat the single 3; seat 0 comes first after seat 3.
    const hands = handsOf(['5C 6C 4H', '7C 8C 9C', '10C JC 5H', 'AH AH KH KH 3H']);
    const lead = resolveLead(hands[3], 3, hands, x);
    expect(lead.ok && lead.failedThrow !== null).toBe(true);
    if (lead.ok && lead.failedThrow !== null) {
      expect(sortedKinds(lead.failedThrow.forced)).toBe(sortedKinds(c('3H')));
      expect(lead.failedThrow.beatenBy).toBe(0);
    }
  });

  it('no-trump: a later trump at the same shared position (7♠ after 7♥) does not take the trick (9.5 ties go to the earlier)', () => {
    const x = ctx(7, 'NT');
    const [lead, a, b, d] = handsOf(['3D', '7H', '7S', '4D']);
    const unit = asSingleUnit(lead, x)!;
    const plays: Play[] = [{ seat: 0, cards: lead }, { seat: 1, cards: a }, { seat: 2, cards: b }, { seat: 3, cards: d }];
    expect(trickWinner([unit], plays, x)).toBe(1);
    // Pairs as well: 7♥7♥ then 7♠7♠ against a led pair of diamonds.
    const [lp, pa, pb, pd] = handsOf(['3D 3D', '7H 7H', '7S 7S', '4D 4D']);
    const pairPlays: Play[] = [{ seat: 0, cards: lp }, { seat: 1, cards: pa }, { seat: 2, cards: pb }, { seat: 3, cards: pd }];
    expect(trickWinner([asSingleUnit(lp, x)!], pairPlays, x)).toBe(1);
  });

  it('the throw bot leads a real throw from a hand whose only group is one tractor, or two pairs at the shared level position', () => {
    const base = playingState(5, 3, 41);
    const seat = base.turn!;
    const cases: [string, Ctx][] = [['5H 5H 6H 6H', { level: 2, trump: 'S' }], ['7H 7H 7D 7D', { level: 7, trump: 'S' }], ['7H 7D', { level: 7, trump: 'NT' }]];
    for (const [text, x] of cases) {
      const s: RoundState = { ...base, level: x.level, trump: x.trump, hands: base.hands.map((h, i) => (i === seat ? c(text) : h)) };
      for (let seed = 1; seed <= 40; seed++) {
        for (const cards of [riskyThrow(s, seat, seeded(seed))!, throwBotPlay(s, seat, seeded(seed))]) {
          expect(new Set(cards).size).toBe(cards.length);
          for (const id of cards) expect(s.hands[seat]).toContain(id);
          expect(singleGroup(cards, x)).not.toBeNull();
        }
        const risky = riskyThrow(s, seat, seeded(seed))!;
        expect(asSingleUnit(risky, x), `${text}: ${formatCards(risky)}`).toBeNull();
      }
    }
  });
});
