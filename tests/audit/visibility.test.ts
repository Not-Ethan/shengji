// Rules audit probes for hidden information: docs/rules.md §13 (what each
// player can see), §10.1 (what the dealer's "holds at least one / none"
// reveals), §5.2 / §5.3 (own cards only; the kitty and the buried cards are
// secret) and §11.1 (what is shown at the end of the round).
//
// Every state here is reached through the room the app really runs
// (applyIntent / tick in src/room/room.ts), every view is buildView from
// src/room/view.ts, and every event is what applyIntent / tick emit.

import { describe, expect, it } from 'vitest';
import {
  botBury,
  botCalls,
  botDeclare,
  botPlay,
  botViewOf,
  buildDeck,
  formatCards,
  kindOf,
  pointsOf,
  shuffle,
  startRound,
  trickWinner,
} from '../../src/engine/index';
import type { CardId, RoundState, TableMath } from '../../src/engine/index';
import { SPEEDS } from '../../src/room/presets';
import { applyIntent, tick } from '../../src/room/room';
import type { Conn } from '../../src/room/room';
import type { GameEvent, Intent, RoomState, RoundView, View } from '../../src/room/types';
import { buildView, viewCardIds } from '../../src/room/view';
import { c, k } from '../helpers';
import { T0, act, connAt, env, lobbyOf, must, seeded } from '../room/helpers';

const BUILD = 'audit';
const NOBODY: ReadonlySet<string> = new Set();

function assert(cond: unknown, msg: string): asserts cond {
  if (!cond) throw new Error(msg);
}
const sorted = (ids: readonly CardId[]): CardId[] => [...ids].sort((a, b) => a - b);
const sameSet = (a: readonly CardId[], b: readonly CardId[]): boolean => JSON.stringify(sorted(a)) === JSON.stringify(sorted(b));

// ---------------------------------------------------------------------------
// A driver like tests/room/helpers.ts playUntil, but it hands every accepted
// step's events to the callback as well as the state.

type OnStep = (s: RoomState, events: GameEvent[], prev: RoomState) => void;

function drive(
  start: RoomState,
  conns: readonly Conn[],
  rng: () => number,
  onStep: OnStep,
  opts: { now?: number; stop?: (s: RoomState) => boolean } = {},
): { state: RoomState; now: number } {
  let s = start;
  let now = opts.now ?? start.lastActiveAt;
  const stop = opts.stop ?? (() => false);
  const apply = (o: { state: RoomState; events: GameEvent[] }) => {
    const prev = s;
    s = o.state;
    onStep(s, o.events, prev);
  };
  const move = (seat: number, intent: Intent) => {
    now += 10;
    const o = applyIntent(s, connAt(s, conns, seat), intent, env(now));
    if (o.error !== null) throw new Error(`seat ${seat} ${intent.t} refused: ${o.error}`);
    if (!o.changed) throw new Error(`seat ${seat} ${intent.t} changed nothing`);
    apply(o);
  };
  const advance = (to: number) => {
    now = Math.max(now, to);
    const t = tick(s, { now, rng });
    if (!t.changed) throw new Error(`a tick at ${now} changed nothing`);
    apply(t);
  };
  for (let guard = 0; s.phase === 'round' && !stop(s); guard++) {
    if (guard > 200_000) throw new Error('the round never ended');
    const r = s.round!;
    const n = r.math.players;
    switch (r.phase) {
      case 'dealing': {
        advance(s.dealTickAt!);
        const after = s.round!;
        if (after.phase === 'dealing' && rng() < 0.08) {
          const who = Math.floor(rng() * n);
          const cards = botDeclare(botViewOf(after, who), rng);
          if (cards !== null) move(who, { t: 'declare', cards });
        }
        break;
      }
      case 'declaring': {
        if (rng() < 0.05) {
          advance(s.declareEndsAt!);
          break;
        }
        const who = r.passed.findIndex((p) => !p);
        const cards = botDeclare(botViewOf(r, who), rng);
        move(who, cards !== null ? { t: 'declare', cards } : { t: 'pass' });
        break;
      }
      case 'burying':
        move(r.dealer!, { t: 'bury', cards: botBury(botViewOf(r, r.dealer!), rng) });
        break;
      case 'calling':
        move(r.dealer!, { t: 'call', calls: botCalls(botViewOf(r, r.dealer!), rng) });
        break;
      case 'playing':
        move(r.turn!, { t: 'play', cards: botPlay(botViewOf(r, r.turn!), rng) });
        break;
      case 'done':
        throw new Error('the round is done but the room is still in the round phase');
    }
  }
  return { state: s, now };
}

// ---------------------------------------------------------------------------
// What a viewer may know (rules §13, §5.2, §5.3, §6.4, §9.2, §11.1).

// Card ids anyone may know right now: the cards played to the current and the
// previous trick, and the buried cards once the round is done. Kitty cards
// turned up under 6.4 and a failed throw's attempted cards stay in a hand, so
// identical copies being indistinguishable (§3), they are shown as kinds only.
function publicIds(r: RoundState): Set<CardId> {
  const ok = new Set<CardId>();
  for (const t of [r.trick, r.lastTrick]) {
    if (t === null) continue;
    for (const p of t.plays) for (const id of p.cards) ok.add(id);
  }
  if (r.phase === 'done') for (const id of r.kitty) ok.add(id);
  return ok;
}

// A view with everything a seat may know beyond what a spectator knows taken
// out: its own hand, the dealer's own kitty marks while burying and its buried
// cards while calling and playing (§5.3), and the fields that only describe
// the viewer (you, canJoin, claimable).
function stripped(v: View): string {
  return JSON.stringify({
    ...v,
    you: null,
    canJoin: false,
    claimable: [],
    round: v.round === null ? null : { ...v.round, hand: [], kittyTaken: [], buried: [] },
  });
}

const isKind = (x: number): boolean => Number.isInteger(x) && x >= 0 && x < 54;

// The state with every card the viewer at `seat` may not see moved around at
// random among the places it may not see (other hands, the kitty while it is
// hidden from them, the stock), every place keeping its size.
function hiddenShuffled(s: RoomState, seat: number, rng: () => number): RoomState {
  const r = s.round!;
  const hands = r.hands.map((h) => h.slice());
  const kitty = r.kitty.slice();
  const slots: [CardId[], number][] = [];
  hands.forEach((h, q) => {
    if (q !== seat) h.forEach((_, i) => slots.push([h, i]));
  });
  const dealerKnowsKitty = seat >= 0 && seat === r.dealer && (r.phase === 'calling' || r.phase === 'playing');
  if (r.phase !== 'done' && !dealerKnowsKitty) kitty.forEach((_, i) => slots.push([kitty, i]));
  const values = shuffle(
    slots.map(([a, i]) => a[i]),
    rng,
  );
  slots.forEach(([a, i], j) => (a[i] = values[j]));
  return { ...s, round: { ...r, hands, kitty, stock: shuffle(r.stock, rng) } };
}

const EVENT_KEYS: Record<string, string[]> = {
  declared: ['count', 'kind', 'seat', 'type'],
  trumpFixed: ['dealer', 'flipped', 'trump', 'type'],
  buried: ['seat', 'type'],
  called: ['type'],
  played: ['seat', 'type'],
  throwFailed: ['beatenBy', 'seat', 'type'],
  friend: ['call', 'seat', 'type'],
  trickWon: ['points', 'seat', 'type'],
  roundEnd: ['type'],
  dealt: ['type'],
  started: ['type'],
  joined: ['playerId', 'type'],
  left: ['playerId', 'type'],
  claimed: ['playerId', 'type'],
  gameOver: ['type', 'winners'],
};

interface Log {
  round: number;
  prev: View | null;
  stats: Record<string, number>;
}

// Everything checked on every state a simulated room passes through.
function checkStep(s: RoomState, events: GameEvent[], log: Log, rng: () => number): void {
  const r = s.round;
  const online = new Set(s.players.filter((_, i) => i % 3 === 0).map((p) => p.id));
  const spectator = buildView(s, null, online, BUILD);
  const stranger = buildView(s, 'stranger', online, BUILD);
  assert(JSON.stringify(spectator) === JSON.stringify(stranger), 'an unknown id does not see what a viewer without a seat sees');
  assert(spectator.you === null && (spectator.round === null || spectator.round.hand.length === 0), 'a spectator has a hand');

  // Notices carry only who claimed a seat.
  for (const x of spectator.notices) assert(JSON.stringify(Object.keys(x).sort()) === '["playerId","seq","type"]', 'a notice has extra fields');

  // Events: only public numbers, never a card id, a hand or a count of copies.
  for (const e of events) {
    const keys = EVENT_KEYS[e.type];
    assert(keys !== undefined, `unknown event ${e.type}`);
    assert(JSON.stringify(Object.keys(e).sort()) === JSON.stringify(keys), `event ${e.type} has fields ${Object.keys(e).join(',')}`);
    for (const [key, value] of Object.entries(e)) {
      if (key === 'winners') continue;
      assert(!Array.isArray(value) && (typeof value !== 'object' || value === null), `event ${e.type}.${key} is not a plain value`);
    }
  }

  if (r === null) return;
  const rv = spectator.round!;
  const where = `${r.math.players}x${r.math.decks} phase ${r.phase}`;

  // A spectator sees only public card ids.
  const pub = publicIds(r);
  for (const id of viewCardIds(spectator)) assert(pub.has(id), `${where}: a spectator is shown ${formatCards([id])}`);
  assert(rv.hand.length === 0 && rv.kittyTaken.length === 0 && rv.buried.length === 0, `${where}: a spectator holds cards`);
  // Turned-up kitty cards: the kinds, in the order turned (§6.4, §3).
  assert(JSON.stringify(rv.kittyRevealed) === JSON.stringify(r.kittyRevealed.map(kindOf)), `${where}: kittyRevealed is not the kinds turned up`);

  // The numbers in the spectator's view follow from public things only.
  assert(JSON.stringify(rv.handSizes) === JSON.stringify(r.hands.map((h) => h.length)), `${where}: hand sizes`);
  assert(rv.kittySize === r.math.kitty, `${where}: kitty size`);
  const dealerSide = (i: number) => i === rv.dealer || rv.friends.includes(i);
  assert(rv.caught === rv.piles.reduce((a, p, i) => (dealerSide(i) ? a : a + p), 0), `${where}: caught is not the attackers' piles`);
  assert(JSON.stringify(spectator.players.map((p) => p.level)) === JSON.stringify(s.players.map((p) => p.level)), `${where}: levels`);
  if (r.phase !== 'done') assert(rv.result === null, `${where}: a result before the round ends`);
  else {
    assert(rv.result !== null && sameSet(rv.result.kitty, r.kitty), `${where}: the buried cards are not shown at the end`);
    assert(rv.result.kittyPoints === pointsOf(r.kitty), `${where}: kitty points at the end`);
  }
  for (const t of [rv.trick, rv.lastTrick]) {
    if (t === null) continue;
    const lead = t.plays[0].cards;
    for (const u of t.units) for (const id of u.cards) assert(lead.includes(id), `${where}: a unit holds a card the lead did not play`);
    assert(t.points === pointsOf(t.plays.flatMap((p) => p.cards)), `${where}: trick points`);
    if (t.failedThrow !== null) {
      assert(sameSet(t.failedThrow.forced, lead), `${where}: forced cards differ from the lead played`);
      // The attempt is sent as kinds; the forced cards are some of them.
      assert(t.failedThrow.attempted.every(isKind), `${where}: attempted holds something other than kinds`);
      const left = t.failedThrow.attempted.slice();
      for (const id of t.failedThrow.forced) {
        const i = left.indexOf(kindOf(id));
        assert(i >= 0, `${where}: forced not among attempted`);
        left.splice(i, 1);
      }
      assert(left.length > 0, `${where}: a failed throw attempted no more than it was forced to play`);
    }
  }
  if (rv.trick !== null) {
    const trump = rv.trump!;
    assert(rv.trick.winning === trickWinner(rv.trick.units, rv.trick.plays, { level: rv.level, trump }), `${where}: winning is not from the public plays`);
  }

  // Every seat sees exactly the spectator's view plus its own hand, and the
  // dealer its kitty marks while burying and its buried cards while calling
  // and playing (§5.3); nothing else differs.
  const base = stripped(spectator);
  s.players.forEach((p, seat) => {
    const v = buildView(s, p.id, online, BUILD);
    const own = v.round!;
    assert(stripped(v) === base, `${where}: seat ${seat}'s view differs from a spectator's beyond its own hand`);
    assert(sameSet(own.hand, r.hands[seat]), `${where}: seat ${seat} is not shown exactly its own hand`);
    const marks = seat === r.dealer && r.phase === 'burying' ? r.kittyTaken : [];
    assert(sameSet(own.kittyTaken, marks), `${where}: seat ${seat} kittyTaken`);
    const buried = seat === r.dealer && (r.phase === 'calling' || r.phase === 'playing') ? r.kitty : [];
    assert(sameSet(own.buried, buried), `${where}: seat ${seat} buried`);
    if (buried.length > 0) log.stats.dealerBuried = (log.stats.dealerBuried ?? 0) + 1;
    // Moving every card this seat may not see changes nothing in its view.
    if (rng() < 0.35) {
      const moved = buildView(hiddenShuffled(s, seat, rng), p.id, online, BUILD);
      assert(JSON.stringify(moved) === JSON.stringify(v), `${where}: seat ${seat}'s view depends on cards it may not see`);
      log.stats.shuffled = (log.stats.shuffled ?? 0) + 1;
    }
  });
  if (rng() < 0.35) {
    const moved = buildView(hiddenShuffled(s, -1, rng), null, online, BUILD);
    assert(JSON.stringify(moved) === JSON.stringify(spectator), `${where}: a spectator's view depends on hidden cards`);
  }
  // A room restored from storage gives the same view (a fresh reconnect).
  assert(JSON.stringify(buildView(JSON.parse(JSON.stringify(s)) as RoomState, null, online, BUILD)) === JSON.stringify(spectator), `${where}: restored view differs`);

  // Events only animate what the view already holds (design 8; rules 10.2 "announced the moment").
  for (const e of events) {
    switch (e.type) {
      case 'declared': {
        const d = rv.declarations[rv.declarations.length - 1];
        assert(d.seat === e.seat && d.kind === e.kind && d.count === e.count, `${where}: declared event vs view`);
        break;
      }
      case 'trumpFixed':
        assert(rv.trump === e.trump && rv.dealer === e.dealer, `${where}: trumpFixed vs view`);
        assert(e.flipped === (rv.declarations.length === 0) && e.flipped === rv.kittyRevealed.length > 0, `${where}: flipped vs kittyRevealed`);
        break;
      case 'friend':
        assert(rv.friends.includes(e.seat) && rv.calls[e.call].friend === e.seat, `${where}: friend event not in the view`);
        log.stats.friends = (log.stats.friends ?? 0) + 1;
        break;
      case 'throwFailed': {
        const t = rv.trick ?? rv.lastTrick;
        assert(t?.failedThrow?.seat === e.seat && t.failedThrow.beatenBy === e.beatenBy, `${where}: throwFailed vs view`);
        log.stats.failedThrows = (log.stats.failedThrows ?? 0) + 1;
        break;
      }
      case 'trickWon':
        assert(rv.lastTrick !== null && rv.lastTrick.winning === e.seat && rv.lastTrick.points === e.points, `${where}: trickWon vs view`);
        break;
      case 'roundEnd':
        assert(rv.result !== null, `${where}: roundEnd without a result`);
        break;
      default:
        break;
    }
  }

  // Nothing public is lost later in the round (rules §13, last paragraph),
  // apart from earlier tricks.
  const prev = log.round === s.roundNumber ? log.prev : null;
  if (prev !== null && prev.round !== null) {
    const pr = prev.round;
    assert(JSON.stringify(rv.declarations.slice(0, pr.declarations.length)) === JSON.stringify(pr.declarations), `${where}: a declaration was lost`);
    if (pr.kittyRevealed.length > 0) assert(JSON.stringify(rv.kittyRevealed) === JSON.stringify(pr.kittyRevealed), `${where}: turned-up kitty cards were lost`);
    if (pr.dealer !== null) assert(rv.dealer === pr.dealer, `${where}: the dealer changed`);
    if (pr.trump !== null) assert(rv.trump === pr.trump, `${where}: the trump changed`);
    if (pr.calls.length > 0) {
      assert(rv.calls.length === pr.calls.length, `${where}: calls were lost`);
      pr.calls.forEach((cl, i) => {
        const now = rv.calls[i];
        assert(now.kind === cl.kind && now.together === cl.together && now.occurrence === cl.occurrence && now.dealerHolds === cl.dealerHolds, `${where}: a call changed`);
        if (cl.friend !== null) assert(now.friend === cl.friend, `${where}: a revealed friend was lost`);
      });
    }
    for (const f of pr.friends) assert(rv.friends.includes(f), `${where}: a friend was lost`);
    const won = events.some((e) => e.type === 'trickWon');
    if (won && pr.trick !== null) {
      assert(JSON.stringify(rv.lastTrick!.plays.slice(0, pr.trick.plays.length)) === JSON.stringify(pr.trick.plays), `${where}: the finished trick is not the previous trick`);
      assert(JSON.stringify(rv.lastTrick!.failedThrow) === JSON.stringify(pr.trick.failedThrow), `${where}: the previous trick lost its failed throw`);
    } else if (!won && pr.lastTrick !== null) {
      assert(JSON.stringify(rv.lastTrick) === JSON.stringify(pr.lastTrick), `${where}: the previous trick changed`);
    }
  }
  log.round = s.roundNumber;
  log.prev = spectator;
  log.stats[`phase:${r.phase}`] = (log.stats[`phase:${r.phase}`] ?? 0) + 1;
  if (r.trump === 'NT') log.stats.noTrumpSteps = (log.stats.noTrumpSteps ?? 0) + 1;
}

// Plays games at these tables: round 1 (the first round), round 2 with every
// level forced to 2 (a later round at level 2), round 3 with every level
// forced to A (a later round at level A).
function simulate(tables: { players: number; decks: number }[], seed: number): { rounds: number; stats: Record<string, number>; levels: Set<string> } {
  const stats: Record<string, number> = {};
  const levels = new Set<string>();
  let rounds = 0;
  tables.forEach((table, g) => {
    const names = Array.from({ length: table.players }, (_, i) => `P${i}`);
    let { state: s, conns } = lobbyOf(names);
    s = must(act(s, conns[0], { t: 'settings', speed: 'fast', decks: table.decks })).state;
    const rng = seeded(seed + g * 97);
    const log: Log = { round: 0, prev: null, stats };
    const on: OnStep = (st, events) => checkStep(st, events, log, rng);
    const started = must(applyIntent(s, conns[0], { t: 'start' }, env(T0, [], seed + g)));
    s = started.state;
    on(s, started.events, s);
    expect(s.decks).toBe(table.decks);
    let now = T0;
    for (let round = 1; round <= 3; round++) {
      const d = drive(s, conns, rng, on, { now });
      s = d.state;
      now = d.now + 10;
      rounds++;
      levels.add(`${s.round!.firstRound ? 'first' : 'later'}:L${s.round!.level}`);
      if (s.phase !== 'roundEnd' || round === 3) break;
      const forced = round === 1 ? 2 : 14;
      s = { ...s, players: s.players.map((p) => ({ ...p, level: forced })) };
      const next = must(applyIntent(s, conns[0], { t: 'nextRound' }, env(now, [], seed * 7 + g + round)));
      s = next.state;
      on(s, next.events, s);
    }
  });
  return { rounds, stats, levels };
}

// ---------------------------------------------------------------------------
// Hand-built rounds through the room.

// A deck for this table that deals each seat the cards named for it first,
// then tops every hand and the kitty up with unnamed cards, lowest id first.
// All the text is parsed together, so repeats of a kind get different decks.
function deckFor(math: TableMath, named: readonly string[], kitty = ''): CardId[] {
  const texts = [...named, kitty];
  const counts = texts.map((t) => (t.trim() === '' ? 0 : t.trim().split(/\s+/).length));
  const ids = c(texts.join(' '));
  const used = new Set(ids);
  const spare = buildDeck(math.decks).filter((id) => !used.has(id));
  let at = 0;
  const groups = counts.map((n) => {
    const g = ids.slice(at, at + n);
    at += n;
    return g;
  });
  const fill = (cards: CardId[], size: number): CardId[] => {
    if (cards.length > size) throw new Error(`deckFor: ${cards.length} cards named for ${size} places`);
    while (cards.length < size) cards.push(spare.shift()!);
    return cards;
  };
  const hands = Array.from({ length: math.players }, (_, s) => fill(s < named.length ? groups[s] : [], math.hand));
  const kit = fill(groups[named.length], math.kitty);
  const stock: CardId[] = [];
  for (let t = 0; t < math.hand; t++) for (let s = 0; s < math.players; s++) stock.push(hands[s][t]);
  return [...stock, ...kit];
}

// The same deck with the two given ids exchanged (so two seats, or a seat and
// the kitty, swap one card each).
function swapped(deck: readonly CardId[], a: CardId, b: CardId): CardId[] {
  const out = deck.slice();
  const i = out.indexOf(a);
  const j = out.indexOf(b);
  if (i < 0 || j < 0) throw new Error('swapped: id not in the deck');
  out[i] = b;
  out[j] = a;
  return out;
}

interface Table {
  s: RoomState;
  conns: Conn[];
  now: number;
  events: GameEvent[];
}

// These players seated, speed fast, decks fixed, the game started, the round
// replaced by one dealt from `deck`, and the deal ticked to its end.
function dealt(players: number, decks: number, deckOf: (math: TableMath) => CardId[], opts: { levels?: number[]; dealer?: number | null } = {}): Table {
  const names = Array.from({ length: players }, (_, i) => `P${i}`);
  let { state: s, conns } = lobbyOf(names);
  s = must(act(s, conns[0], { t: 'settings', speed: 'fast', decks })).state;
  s = must(act(s, conns[0], { t: 'start' })).state;
  const math = s.round!.math;
  expect(math.decks).toBe(decks);
  const levels = opts.levels ?? new Array<number>(players).fill(2);
  const dealer = opts.dealer ?? null;
  const round = startRound({ math, levels, dealer, deck: deckOf(math) });
  s = { ...s, round, players: s.players.map((p, i) => ({ ...p, level: levels[i] })), roundNumber: dealer === null ? 1 : 2 };
  const now = s.dealTickAt! + SPEEDS.fast.tickMs * (math.hand - 1);
  const t = tick(s, { now, rng: () => 0.5 });
  s = t.state;
  expect(s.round!.phase).toBe('declaring');
  return { s, conns, now, events: [] };
}

function step(t: Table, seat: number, intent: Intent): void {
  t.now += 10;
  const o = must(act(t.s, t.conns[seat], intent, t.now));
  t.s = o.state;
  t.events.push(...o.events);
}

// The ids in this hand of the cards in the text, each id once (by kind).
function cardsIn(hand: readonly CardId[], text: string): CardId[] {
  const left = hand.slice();
  return text
    .trim()
    .split(/\s+/)
    .map((token) => {
      const i = left.findIndex((id) => kindOf(id) === k(token));
      if (i < 0) throw new Error(`cardsIn: no ${token} left in ${formatCards(hand)}`);
      return left.splice(i, 1)[0];
    });
}

const handOf = (t: Table, seat: number) => t.s.round!.hands[seat];
const playText = (t: Table, seat: number, text: string) => step(t, seat, { t: 'play', cards: cardsIn(handOf(t, seat), text) });
const viewOf = (t: Table, seat: number | null): View => buildView(t.s, seat === null ? null : t.s.players[seat].id, NOBODY, BUILD);
const passAll = (t: Table) => t.s.players.forEach((_, i) => step(t, i, { t: 'pass' }));

// ---------------------------------------------------------------------------

describe('§13 / §5.2 / §5.3 / §11.1 simulated rooms, every table size 4-16, first and later rounds, levels 2 and A', () => {
  it('§13 every seat sees exactly the spectator view plus its own hand (and the dealer its kitty while burying, its buried cards while calling and playing); no view, event or notice holds a hidden card id or number; moving hidden cards never changes a view; nothing public is lost later in the round', () => {
    const tables = [
      { players: 4, decks: 1 },
      { players: 4, decks: 2 },
      { players: 5, decks: 1 },
      { players: 5, decks: 3 },
      { players: 6, decks: 3 },
      { players: 7, decks: 3 },
      { players: 8, decks: 1 },
      { players: 8, decks: 4 },
      { players: 9, decks: 4 },
      { players: 10, decks: 5 },
      { players: 11, decks: 5 },
      { players: 12, decks: 6 },
      { players: 13, decks: 6 },
      { players: 14, decks: 7 },
      { players: 15, decks: 7 },
      { players: 16, decks: 1 },
      { players: 16, decks: 8 },
    ];
    const { rounds, stats, levels } = simulate(tables, 11);
    expect(rounds).toBeGreaterThanOrEqual(tables.length * 2);
    for (const phase of ['dealing', 'declaring', 'burying', 'calling', 'playing', 'done']) expect(stats[`phase:${phase}`] ?? 0).toBeGreaterThan(0);
    expect(levels.has('first:L2')).toBe(true);
    expect(levels.has('later:L2')).toBe(true);
    expect(levels.has('later:L14')).toBe(true);
    expect(stats.shuffled).toBeGreaterThan(1000);
    expect(stats.friends ?? 0).toBeGreaterThan(0);
    expect(stats.failedThrows ?? 0).toBeGreaterThan(0);
    expect(stats.dealerBuried ?? 0).toBeGreaterThan(0);
  }, 600_000);
});

describe('§5.3 the kitty and the buried cards are secret', () => {
  it('§5.3 later round, level A, dealer in the last seat: the known dealer does not see the kitty during the deal or the window; nobody else sees it while burying or after; the 6.4 cards turned up stay public (as kinds) and the face-down ones stay hidden until the end', () => {
    // Five players, two decks: K = 8, H = 20. Every level is A, seat 4 deals.
    // Nobody declares: 3S, KD are turned, then AC (a level card) fixes clubs.
    const t = dealt(5, 2, (m) => deckFor(m, [], '3S KD AC 4H 5H 6H 7H 8H'), { levels: [14, 14, 14, 14, 14], dealer: 4 });
    const r0 = t.s.round!;
    expect(r0.math).toMatchObject({ kitty: 8, hand: 20 });
    const kitty = r0.kitty.slice();
    for (const seat of [0, 1, 2, 3, 4, null]) {
      const v = viewOf(t, seat);
      expect(v.round!.dealer).toBe(4);
      expect(v.round!.kittyTaken).toEqual([]);
      expect(viewCardIds(v).some((id) => kitty.includes(id))).toBe(false);
    }
    passAll(t);
    const r = t.s.round!;
    expect(r).toMatchObject({ phase: 'burying', trump: 'C', dealer: 4, level: 14 });
    const turned = [k('3S'), k('KD'), k('AC')];
    expect(formatCards(r.kittyRevealed)).toBe('3S KD AC');
    for (const seat of [0, 1, 2, 3, 4, null]) {
      const v = viewOf(t, seat);
      expect(v.round!.kittyRevealed).toEqual(turned);
      expect(v.round!.kittyTaken).toEqual(seat === 4 ? kitty : []);
      expect(v.round!.handSizes).toEqual([20, 20, 20, 20, 28]);
      // The turned-up cards are now in the dealer's hand: nobody else is sent their ids (§3).
      const shown = new Set(viewCardIds(v));
      if (seat !== 4) expect(kitty.filter((id) => shown.has(id))).toEqual([]);
    }
    step(t, 4, { t: 'bury', cards: kitty });
    step(t, 4, { t: 'call', calls: [{ kind: k('BJ'), together: 1, occurrence: 1 }] });
    const log: Log = { round: 0, prev: null, stats: {} };
    const rng = seeded(5);
    let midRound = 0;
    const end = drive(t.s, t.conns, rng, (st, events) => {
      checkStep(st, events, log, rng);
      const rr = st.round!;
      for (const seat of [0, 1, 2, 3, 4, null]) {
        const v = buildView(st, seat === null ? null : st.players[seat].id, NOBODY, BUILD);
        const shown = new Set(viewCardIds(v));
        expect(v.round!.kittyRevealed).toEqual(turned);
        if (rr.phase !== 'done') {
          // Only the dealer may look at the buried kitty again (§5.3).
          expect(v.round!.buried).toEqual(seat === 4 ? kitty : []);
          expect(kitty.filter((id) => shown.has(id))).toEqual(seat === 4 ? kitty : []);
          midRound++;
        } else {
          expect(v.round!.buried).toEqual([]);
          expect(v.round!.result!.kitty).toEqual(kitty);
        }
      }
    }, { now: t.now });
    expect(end.state.round!.phase).toBe('done');
    expect(midRound).toBeGreaterThan(6 * 20);
  });

  it('§5.3 how many points are buried: burying 35 points or none gives every other seat and a spectator exactly the same views through calling and the first lead', () => {
    // Four players, two decks, level 2. Seat 0 declares 2S and deals. It buries
    // either 3C 4C 6C 7C (0 points) or 5S 10S KS KS (35 points), calls the same
    // card, and leads AD.
    const run = (buried: string) => {
      const t = dealt(4, 2, (m) => deckFor(m, ['2S 5S 10S KS KS 3C 4C 6C 7C AD']));
      step(t, 0, { t: 'declare', cards: cardsIn(handOf(t, 0), '2S') });
      passAll(t);
      step(t, 0, { t: 'bury', cards: cardsIn(handOf(t, 0), buried) });
      const atCalling = [1, 2, 3, null].map((seat) => JSON.stringify(viewOf(t, seat)));
      step(t, 0, { t: 'call', calls: [{ kind: k('AH'), together: 1, occurrence: 1 }] });
      const atPlaying = [1, 2, 3, null].map((seat) => JSON.stringify(viewOf(t, seat)));
      playText(t, 0, 'AD');
      const afterLead = [1, 2, 3, null].map((seat) => JSON.stringify(viewOf(t, seat)));
      return { atCalling, atPlaying, afterLead, points: pointsOf(t.s.round!.kitty) };
    };
    const none = run('3C 4C 6C 7C');
    const some = run('5S 10S KS KS');
    expect([none.points, some.points]).toEqual([0, 35]);
    expect(some.atCalling).toEqual(none.atCalling);
    expect(some.atPlaying).toEqual(none.atPlaying);
    expect(some.afterLead).toEqual(none.afterLead);
  });

  it('§5.3 / §9.2 a throw is checked against hands only: a card the dealer buried does not beat it, so the throw stands and nobody is told the dealer has it', () => {
    // Four players, one deck (K 6, H 12), level 2. Seat 0 declares 2S and
    // deals; the kitty holds the only AH and is buried as it is. Seat 1 wins
    // the first trick with AC and throws KH QH: only the buried AH is higher.
    const named = ['2S 3C', 'AC KH QH', '4C JH', '5C 10H'];
    const play = (deckOf: (m: TableMath) => CardId[]) => {
      const t = dealt(4, 1, deckOf);
      step(t, 0, { t: 'declare', cards: cardsIn(handOf(t, 0), '2S') });
      passAll(t);
      step(t, 0, { t: 'bury', cards: t.s.round!.kittyTaken });
      step(t, 0, { t: 'call', calls: [{ kind: k('BJ'), together: 1, occurrence: 1 }] });
      playText(t, 0, '3C');
      playText(t, 1, 'AC');
      playText(t, 2, '4C');
      playText(t, 3, '5C');
      expect(t.s.round!.turn).toBe(1);
      playText(t, 1, 'KH QH');
      return t;
    };
    const kittyText = 'AH 6C 7C 8C 9C 10C';
    const buriedAce = play((m) => deckFor(m, named, kittyText));
    expect(formatCards(buriedAce.s.round!.kitty)).toContain('AH');
    for (const seat of [0, 1, 2, 3, null]) {
      const tr = viewOf(buriedAce, seat).round!.trick!;
      expect(tr.failedThrow).toBeNull();
      expect(formatCards(tr.plays[0].cards)).toBe('KH QH');
    }
    expect(buriedAce.events.some((e) => e.type === 'throwFailed')).toBe(false);
    // Control: the same AH dealt to seat 3 instead (exchanged with its 5H) beats the queen.
    const held = play((m) => {
      const d = deckFor(m, named, kittyText);
      const seat3 = d.slice(0, m.players * m.hand).filter((_, i) => i % 4 === 3);
      return swapped(d, c('AH')[0], seat3.find((id) => kindOf(id) === k('7D'))!);
    });
    expect(viewOf(held, null).round!.trick!.failedThrow).toMatchObject({ seat: 1, beatenBy: 3 });
  });
});

describe('§10.1 what "dealer holds at least one / none" reveals', () => {
  it('§10.1 the statement is about the hand after burying: a dealer who buried every copy (two of them from the kitty) "holds none"; one who kept a kitty copy "holds at least one", also for a pair call', () => {
    // Six players, three decks (K 6, H 26), level 2. Seat 0 holds one AH, the
    // kitty the other two. Seat 0 declares 2S and deals.
    const run = (bury: (hand: CardId[], taken: CardId[]) => CardId[]) => {
      const t = dealt(6, 3, (m) => deckFor(m, ['2S AH'], 'AH AH 3C 4C 5C 6C'));
      step(t, 0, { t: 'declare', cards: cardsIn(handOf(t, 0), '2S') });
      passAll(t);
      step(t, 0, { t: 'bury', cards: bury(handOf(t, 0), t.s.round!.kittyTaken) });
      step(t, 0, { t: 'call', calls: [{ kind: k('AH'), together: 1, occurrence: 1 }, { kind: k('AH'), together: 2, occurrence: 1 }] });
      return [0, 1, 2, 3, 4, 5, null].map((seat) => viewOf(t, seat).round!.calls.map((cl) => cl.dealerHolds));
    };
    const allBuried = run((hand) => cardsIn(hand, 'AH AH AH 3C 4C 5C'));
    for (const v of allBuried) expect(v).toEqual([false, false]);
    const keptOne = run((hand, taken) => {
      const own = hand.find((id) => kindOf(id) === k('AH') && !taken.includes(id))!;
      const kittyAce = taken.find((id) => kindOf(id) === k('AH'))!;
      return [own, kittyAce, ...cardsIn(hand, '3C 4C 5C 6C')];
    });
    for (const v of keptOne) expect(v).toEqual([true, true]);
  });

  it('§10.1 no-trump: a dealer holding 2H but no 2C "holds none" of a call on 2C (off-suit level cards share a position but are not copies), "holds at least one" of 2H; jokers too', () => {
    // Six players, three decks, level 2. Seat 0 declares SJ SJ (no-trump) and
    // deals. All three 2C are with seat 3; no BJ is with seat 0.
    const t = dealt(6, 3, (m) => deckFor(m, ['SJ SJ 2H', '', '', '2C 2C 2C BJ BJ BJ']));
    step(t, 0, { t: 'declare', cards: cardsIn(handOf(t, 0), 'SJ SJ') });
    passAll(t);
    expect(t.s.round!.trump).toBe('NT');
    step(t, 0, { t: 'bury', cards: t.s.round!.kittyTaken });
    step(t, 0, { t: 'call', calls: [{ kind: k('2C'), together: 1, occurrence: 1 }, { kind: k('2H'), together: 1, occurrence: 'last' }] });
    for (const seat of [0, 1, 2, 3, 4, 5, null]) expect(viewOf(t, seat).round!.calls.map((cl) => cl.dealerHolds)).toEqual([false, true]);
    const t2 = dealt(6, 3, (m) => deckFor(m, ['SJ SJ 2H', '', '', '2C 2C 2C BJ BJ BJ']));
    step(t2, 0, { t: 'declare', cards: cardsIn(handOf(t2, 0), 'SJ SJ') });
    passAll(t2);
    step(t2, 0, { t: 'bury', cards: t2.s.round!.kittyTaken });
    step(t2, 0, { t: 'call', calls: [{ kind: k('BJ'), together: 1, occurrence: 1 }, { kind: k('SJ'), together: 2, occurrence: 1 }] });
    for (const seat of [0, 3, null]) expect(viewOf(t2, seat).round!.calls.map((cl) => cl.dealerHolds)).toEqual([false, true]);
  });

  it('§10.1 the exact number is not shown: a dealer holding one AC or all three gives every seat that holds none, and a spectator, the very same views', () => {
    // Six players, three decks. History A: seat 0 holds one AC, seat 4 two.
    // History B: seat 0 holds all three (it exchanged JD QD for seat 4's two).
    const named = ['2S AC JD QD', '', '', '', 'AC AC'];
    const run = (history: 'A' | 'B') => {
      const t = dealt(6, 3, (m) => {
        const d = deckFor(m, named);
        if (history === 'A') return d;
        const [, ac1, ac2] = c('AC AC AC');
        return swapped(swapped(d, c('JD')[0], ac1), c('QD')[0], ac2);
      });
      step(t, 0, { t: 'declare', cards: cardsIn(handOf(t, 0), '2S') });
      passAll(t);
      step(t, 0, { t: 'bury', cards: t.s.round!.kittyTaken });
      step(t, 0, { t: 'call', calls: [{ kind: k('AC'), together: 1, occurrence: 1 }, { kind: k('AC'), together: 1, occurrence: 'last' }] });
      const copies = handOf(t, 0).filter((id) => kindOf(id) === k('AC')).length;
      return { copies, views: [1, 2, 3, 5, null].map((seat) => JSON.stringify(viewOf(t, seat))), holds: viewOf(t, 1).round!.calls.map((cl) => cl.dealerHolds) };
    };
    const a = run('A');
    const b = run('B');
    expect([a.copies, b.copies]).toEqual([1, 3]);
    expect(a.holds).toEqual([true, true]);
    expect(b.views).toEqual(a.views);
  });
});

describe('§13 failed throws and the previous trick', () => {
  // Four players, two decks, level 2. Seat 0 declares 2S and deals. Every
  // heart is placed: seat 0 AH AH QH QH, seat 2 KH KH 3H 3H, seats 1 and 3 one
  // each of 4H-JH and a 2H. Trick 1: seat 0 throws AH QH QH; seat 2's KH KH
  // beats the pair, so the throw fails, QH QH is played and seat 2 is named;
  // seat 2 wins with KH KH. Trick 2: seat 2 leads 3H, seat 3 plays 7H, seat 0
  // plays its other AH.
  const NAMED = ['2S AH AH QH QH', '4H 5H 6H 7H 8H 9H 10H JH 2H', 'KH KH 3H 3H', '4H 5H 6H 7H 8H 9H 10H JH 2H 3C'];
  const KITTY = '6C 7C 8C 9C';
  const ids = c([...NAMED, KITTY].join(' '));
  const AH0 = ids[1];
  const AH1 = ids[2];
  const QH0 = ids[3];
  const QH1 = ids[4];
  // What every seat and a spectator are sent: the attempt by kind in hand order
  // (A♥ before Q♥), the forced cards that were played by id.
  const FAILED_VIEW = { seat: 0, attempted: [k('AH'), k('QH'), k('QH')], forced: sorted([QH0, QH1]), beatenBy: 2 };
  function failedThrowGame(): Table {
    expect(formatCards([AH0, AH1, QH0, QH1])).toBe('AH AH QH QH');
    const t = dealt(4, 2, (m) => deckFor(m, NAMED, KITTY));
    step(t, 0, { t: 'declare', cards: cardsIn(handOf(t, 0), '2S') });
    passAll(t);
    step(t, 0, { t: 'bury', cards: t.s.round!.kittyTaken });
    step(t, 0, { t: 'call', calls: [{ kind: k('BJ'), together: 1, occurrence: 1 }] });
    step(t, 0, { t: 'play', cards: [AH0, QH0, QH1] });
    expect(t.s.round!.trick!.failedThrow).toEqual({ seat: 0, attempted: [AH0, QH0, QH1], forced: sorted([QH0, QH1]), beatenBy: 2 });
    for (const seat of [0, 1, 2, 3, null]) expect(viewOf(t, seat).round!.trick!.failedThrow).toEqual(FAILED_VIEW);
    playText(t, 1, '4H 6H');
    playText(t, 2, 'KH KH');
    playText(t, 3, '4H 6H');
    expect(t.s.round!.lastTrick!.winner).toBe(2);
    playText(t, 2, '3H');
    playText(t, 3, '7H');
    step(t, 0, { t: 'play', cards: [AH1] });
    return t;
  }

  it('§13 a failed throw: everyone sees the attempted cards, the forced play and the one named player (wrapping past the last seat); the named player\'s cards are not shown', () => {
    // Four players, two decks, level 2. Seat 3 declares 2S and deals, so it
    // leads: it throws JH QH QH. QH QH is beaten by seat 2's KH KH and seat
    // 1's AH AH, JH by either; the forced unit is JH (fewest cards) and the
    // first seat after seat 3 holding a beater is seat 1 (seat 0 holds none).
    const t = dealt(4, 2, (m) => deckFor(m, ['', 'AH AH', 'KH KH', '2S JH QH QH']));
    step(t, 3, { t: 'declare', cards: cardsIn(handOf(t, 3), '2S') });
    passAll(t);
    expect(t.s.round!.dealer).toBe(3);
    step(t, 3, { t: 'bury', cards: t.s.round!.kittyTaken });
    step(t, 3, { t: 'call', calls: [{ kind: k('BJ'), together: 1, occurrence: 1 }] });
    const attempted = cardsIn(handOf(t, 3), 'JH QH QH');
    step(t, 3, { t: 'play', cards: attempted });
    expect(t.events.filter((e) => e.type === 'throwFailed')).toEqual([{ type: 'throwFailed', seat: 3, beatenBy: 1 }]);
    const seat1 = handOf(t, 1);
    const takenBack = cardsIn(attempted, 'QH QH');
    for (const id of takenBack) expect(handOf(t, 3)).toContain(id);
    for (const seat of [0, 1, 2, 3, null]) {
      const v = viewOf(t, seat);
      // The attempt by kind, in hand order (Q♥Q♥ before J♥): the Q♥Q♥ went back into seat 3's hand (§3).
      expect(v.round!.trick!.failedThrow).toEqual({ seat: 3, attempted: [k('QH'), k('QH'), k('JH')], forced: cardsIn(attempted, 'JH'), beatenBy: 1 });
      expect(formatCards(v.round!.trick!.plays[0].cards)).toBe('JH');
      expect(v.round!.handSizes[3]).toBe(25);
      if (seat !== 1) expect(viewCardIds(v).filter((id) => seat1.includes(id))).toEqual([]);
      if (seat !== 3) expect(viewCardIds(v).filter((id) => takenBack.includes(id))).toEqual([]);
    }
  });

  it('§13 the units a lead is played as: a throw that stands only as a non-canonical split (triple + pair, not tractor + single) is shown as that split to every seat and a spectator, also from a restored room', () => {
    // Six players, three decks, level 2. Seat 0 declares 2S, deals and throws
    // QH QH QH JH JH. Seats 1-3 each hold a single KH and AH: the canonical
    // split's single QH is beaten, the triple QH and the pair JH are not.
    const t = dealt(6, 3, (m) => deckFor(m, ['2S QH QH QH JH JH', 'KH AH', 'KH AH', 'KH AH']));
    step(t, 0, { t: 'declare', cards: cardsIn(handOf(t, 0), '2S') });
    passAll(t);
    step(t, 0, { t: 'bury', cards: t.s.round!.kittyTaken });
    step(t, 0, { t: 'call', calls: [{ kind: k('BJ'), together: 1, occurrence: 1 }, { kind: k('SJ'), together: 1, occurrence: 1 }] });
    step(t, 0, { t: 'play', cards: cardsIn(handOf(t, 0), 'QH QH QH JH JH') });
    const restored = JSON.parse(JSON.stringify(t.s)) as RoomState;
    for (const seat of [0, 1, 2, 3, 4, 5, null]) {
      for (const room of [t.s, restored]) {
        const tr = buildView(room, seat === null ? null : room.players[seat].id, NOBODY, BUILD).round!.trick!;
        expect(tr.failedThrow).toBeNull();
        expect(tr.units.map((u) => [u.width, u.length, formatCards(u.cards)])).toEqual([[3, 1, 'QH QH QH'], [2, 1, 'JH JH']]);
      }
    }
  });

  it('§13 the previous trick only: once a second trick is finished, no view holds a card played to the first', () => {
    const t = failedThrowGame();
    const first = t.s.round!.lastTrick!.plays.flatMap((p) => p.cards);
    playText(t, 1, '8H');
    expect(t.s.round!.tricksPlayed).toBe(2);
    for (const seat of [0, 1, 2, 3, null]) {
      const shown = new Set(viewCardIds(viewOf(t, seat)));
      expect(first.filter((id) => shown.has(id))).toEqual([]);
    }
  });

  // The two copy-identity scenarios (the A♥ taken back after a failed throw,
  // and a kitty 3♠ turned up under 6.4) live in tests/room/view.test.ts
  // ("identical copies cannot be told apart"), ported there by plan Task 20b.

  it('§9.2 / §13 reconnecting: a fresh view shows the failed throw with its trick and while that is the previous trick, and not once a later trick is finished ("except earlier tricks and what happened in them")', () => {
    const t = failedThrowGame();
    // A fresh view, also from a room restored from storage, for every seat and a spectator.
    const fresh = (seat: number | null): RoundView[] => {
      const restored = JSON.parse(JSON.stringify(t.s)) as RoomState;
      return [t.s, restored].map((room) => buildView(room, seat === null ? null : room.players[seat].id, NOBODY, BUILD).round!);
    };
    // Trick 2 is under way: trick 1, with its failed throw, is the previous trick.
    expect(t.s.round!).toMatchObject({ phase: 'playing', tricksPlayed: 1 });
    for (const seat of [0, 1, 2, 3, null]) {
      for (const v of fresh(seat)) {
        expect(v.trick!.failedThrow).toBeNull();
        expect(v.lastTrick!.failedThrow).toEqual(FAILED_VIEW);
      }
    }
    playText(t, 1, '8H');
    expect(t.s.round!).toMatchObject({ phase: 'playing', tricksPlayed: 2 });
    for (const seat of [0, 1, 2, 3, null]) {
      for (const v of fresh(seat)) {
        expect(v.trick).toBeNull();
        expect(v.lastTrick!.failedThrow).toBeNull();
        expect(JSON.stringify(v)).not.toContain('"attempted"');
      }
    }
  });
});

describe('§13 / §6.4 / §3 kitty cards turned up', () => {
  // Four players, two decks (K 4, H 26), level 2, nobody declares. The kitty
  // turns up 3S then 2D (a level card): diamonds are trump, seat 0 deals.
  // Seat 0 buries 2D 4C 5H 9C, keeps the turned-up 3S, calls the 1st big joker
  // and leads that 3S. (Whether the dealer's later 3S can be told from another
  // copy is tested in tests/room/view.test.ts, plan Task 20b part A.)
  const NAMED = ['3S 9C', '4S'];
  const KITTY = '3S 2D 4C 5H';
  const ids = c([...NAMED, KITTY].join(' '));
  const S3_KITTY = ids[3];
  const D2_KITTY = ids[4];

  it('§13 kitty cards turned up under 6.4 are seen by everyone, as kinds in the order turned, and stay in every fresh view while the round goes on', () => {
    const t = dealt(4, 2, (m) => deckFor(m, NAMED, KITTY));
    passAll(t);
    const r = t.s.round!;
    expect(r).toMatchObject({ phase: 'burying', trump: 'D', dealer: 0 });
    expect(r.kittyRevealed).toEqual([S3_KITTY, D2_KITTY]);
    const turned = [k('3S'), k('2D')];
    const check = (room: RoomState) => {
      for (const st of [room, JSON.parse(JSON.stringify(room)) as RoomState]) {
        for (const seat of [0, 1, 2, 3, null]) {
          const v = buildView(st, seat === null ? null : st.players[seat].id, NOBODY, BUILD);
          expect(v.round!.kittyRevealed).toEqual(turned);
          // Not by id: the turned-up 3S is in the dealer's hand until it is played.
          if (seat !== 0 && st.round!.hands[0].includes(S3_KITTY)) expect(viewCardIds(v)).not.toContain(S3_KITTY);
        }
      }
    };
    check(t.s);
    step(t, 0, { t: 'bury', cards: cardsIn(handOf(t, 0), '2D 4C 5H 9C') });
    check(t.s);
    step(t, 0, { t: 'call', calls: [{ kind: k('BJ'), together: 1, occurrence: 1 }] });
    check(t.s);
    expect(handOf(t, 0)).toContain(S3_KITTY);
    step(t, 0, { t: 'play', cards: [S3_KITTY] });
    check(t.s);
    let steps = 0;
    const end = drive(t.s, t.conns, seeded(21), (st) => {
      check(st);
      steps++;
    }, { now: t.now });
    expect(end.state.round!.phase).toBe('done');
    expect(steps).toBeGreaterThan(90);
  });
});

describe('§11.1 what is shown at the end of the round', () => {
  it('§11.1 the buried cards are shown to every seat and a spectator at the end, in roundEnd and gameOver alike; until then only the dealer\'s own view holds a buried card (turned-up ones included: those travel as kinds)', () => {
    for (const [players, decks, seed] of [[4, 1, 3], [7, 3, 4], [16, 8, 5]] as const) {
      const names = Array.from({ length: players }, (_, i) => `P${i}`);
      let { state: s, conns } = lobbyOf(names);
      s = must(act(s, conns[0], { t: 'settings', speed: 'fast', decks })).state;
      s = must(applyIntent(s, conns[0], { t: 'start' }, env(T0, [], seed))).state;
      let buried: CardId[] | null = null;
      const end = drive(s, conns, seeded(seed * 3), (st) => {
        const r = st.round!;
        if (r.phase === 'calling' || r.phase === 'playing') buried = r.kitty.slice();
        if (buried === null || r.phase === 'done') return;
        for (const seat of [...st.players.keys(), null]) {
          const v = buildView(st, seat === null ? null : st.players[seat].id, NOBODY, BUILD);
          const shown = new Set(viewCardIds(v));
          const isDealer = seat === r.dealer;
          assert(sameSet(v.round!.buried, isDealer ? buried : []), `seat ${seat}'s view has the wrong buried cards (${players}x${decks})`);
          for (const id of buried) assert(shown.has(id) === isDealer, `a buried card is shown to seat ${seat} before the end (${players}x${decks})`);
        }
      }, { now: T0 });
      const st = end.state;
      expect(st.round!.phase).toBe('done');
      for (const room of [st, { ...st, phase: 'gameOver' as const, winners: [0] }]) {
        for (const seat of [...room.players.keys(), null]) {
          const rv = buildView(room, seat === null ? null : room.players[seat].id, NOBODY, BUILD).round!;
          expect(sorted(rv.result!.kitty)).toEqual(sorted(buried!));
          expect(rv.result!.kittyPoints).toBe(pointsOf(buried!));
          expect(rv.result!.multiplier).toBe(rv.lastTrick!.plays[0].cards.length);
        }
      }
    }
  }, 120_000);
});

describe('review probes', () => {
  it('§9.2 / §13 two failed throws in a row: while the second trick is played, every fresh view shows both records (the previous trick\'s and the current one\'s), the attempts as kinds in hand order; once it is finished only the second remains', () => {
    // Four players, one deck (K 6, H 12), level 2. Seat 0 declares 2S and deals,
    // burying the kitty as taken. Trick 1: seat 0 throws AH QH; seat 2's KH
    // beats the queen, so QH is forced and seat 2 named; seat 2 wins with KH.
    // Trick 2: seat 2 throws the trumps AS 2D 2H; seat 3's jokers beat every
    // single, so the lowest, AS, is forced and seat 3 (the first after seat 2)
    // named. In hand order the off-suit level cards come before AS, hearts
    // before diamonds (rules 7.2, 8.1).
    const named = [
      '2S AH QH 3C 4C 5C 6C 7C 8C 9C 10C JC',
      '3H 5H 6H 3D 4D 5D 6D 7D 8D 9D 10D JD',
      'KH AS 2D 2H QC KC AC QD KD AD 3S 4S',
      '4H 7H 8H SJ BJ 5S 6S 7S 8S 9S 10S JS',
    ];
    const kitty = 'QS KS 9H 10H JH 2C';
    const t = dealt(4, 1, (m) => deckFor(m, named, kitty));
    step(t, 0, { t: 'declare', cards: cardsIn(handOf(t, 0), '2S') });
    passAll(t);
    expect(t.s.round!).toMatchObject({ phase: 'burying', trump: 'S', dealer: 0, level: 2 });
    step(t, 0, { t: 'bury', cards: t.s.round!.kittyTaken });
    step(t, 0, { t: 'call', calls: [{ kind: k('QS'), together: 1, occurrence: 1 }] });

    const first = cardsIn(handOf(t, 0), 'AH QH');
    step(t, 0, { t: 'play', cards: first });
    const firstView = { seat: 0, attempted: [k('AH'), k('QH')], forced: [first[1]], beatenBy: 2 };
    playText(t, 1, '3H');
    playText(t, 2, 'KH');
    playText(t, 3, '4H');
    expect(t.s.round!.lastTrick!.winner).toBe(2);

    const second = cardsIn(handOf(t, 2), 'AS 2D 2H');
    step(t, 2, { t: 'play', cards: second });
    const secondView = { seat: 2, attempted: [k('2H'), k('2D'), k('AS')], forced: [second[0]], beatenBy: 3 };
    const takenBack = [first[0], second[1], second[2]];
    for (const seat of [0, 1, 2, 3, null]) {
      for (const room of [t.s, JSON.parse(JSON.stringify(t.s)) as RoomState]) {
        const v = buildView(room, seat === null ? null : room.players[seat].id, NOBODY, BUILD);
        expect(v.round!.lastTrick!.failedThrow).toEqual(firstView);
        expect(v.round!.trick!.failedThrow).toEqual(secondView);
        expect(formatCards(v.round!.trick!.plays[0].cards)).toBe('AS');
        // The cards taken back are still in a hand: only their holder sees their ids.
        const shown = new Set(viewCardIds(v));
        for (const id of takenBack) expect(shown.has(id)).toBe(seat !== null && handOf(t, seat).includes(id));
      }
    }

    playText(t, 3, 'BJ');
    playText(t, 0, '2S');
    playText(t, 1, '3D');
    expect(t.s.round!).toMatchObject({ phase: 'playing', tricksPlayed: 2, turn: 3 });
    for (const seat of [0, 1, 2, 3, null]) {
      const v = viewOf(t, seat).round!;
      expect(v.trick).toBeNull();
      expect(v.lastTrick!.failedThrow).toEqual(secondView);
      expect(JSON.stringify(v).split('"attempted"').length - 1).toBe(1);
    }
  });
});
