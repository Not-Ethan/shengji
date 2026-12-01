// What one player is sent: the room and its round as that player may see them
// (docs/rules.md section 13, design 7.1 and 8).
//
// A view holds the viewer's own hand and nobody else's; the kitty only for the
// dealer while burying, the cards it buried only for the dealer while calling
// and playing (5.3), and the buried kitty for everyone once the round is done;
// kitty cards turned up under 6.4; every declaration, call and pile; every
// player's level when the round began; the current trick and the previous
// one, with the units the lead is played as and any failed throw. It holds no
// token, no other hand, nothing of the stock still to be dealt and no earlier
// trick. Views are complete: a player who was away misses nothing public by
// reading only the latest view (events merely animate it).
//
// Identical copies cannot be told apart (rules 3 and 13). Card ids are stable
// for a whole round, so an id everyone has seen on a card that stays in a hand
// would let everyone tell, later, whether that very copy was played. Cards
// shown but kept are therefore sent as kinds: declarations, kitty cards turned
// up under 6.4, and the cards of a failed throw taken back into the leader's
// hand. Every card id in a view is the viewer's own card, the dealer's own
// kitty or buried cards, a card played to the current or the previous trick,
// or the buried kitty once the round is done.
//
// Every array and object in a view is new, so a view shares nothing with the
// state it was built from.

import { MAX_PLAYERS, MIN_PLAYERS, allowedDecks, caught, ctxOf, kindOf, pointsOf, resolveDecks, sortHand, tableMath, trickWinner } from '../engine/index';
import type { CardId, Ctx, FailedThrow, Play, RoundResult, RoundState, TrickState, Unit } from '../engine/index';
import { seatOf } from './room';
import type { CallView, FailedThrowView, PlayerView, RoomState, RoundView, TrickView, View } from './types';

export function buildView(state: RoomState, playerId: string | null, online: ReadonlySet<string>, build: string): View {
  const seat = seatOf(state, playerId);
  const me = seat >= 0 ? state.players[seat] : null;
  const n = state.players.length;
  // The lobby describes a table of at least four; a started game keeps the deck count it locked.
  const table = Math.max(MIN_PLAYERS, n);
  const decks = state.decks ?? resolveDecks(state.settings.decks, table);
  return {
    build,
    seq: state.seq,
    code: state.code,
    phase: state.phase,
    you: me === null ? null : { id: me.id, seat, isHost: state.hostId === me.id },
    hostId: state.hostId,
    players: state.players.map((p): PlayerView => ({ id: p.id, name: p.name, level: p.level, online: online.has(p.id) })),
    settings: { decks: state.settings.decks, speed: state.settings.speed },
    decks,
    allowedDecks: allowedDecks(table),
    math: n >= MIN_PLAYERS ? tableMath(n, decks) : null,
    canJoin: me === null && state.phase === 'lobby' && n < MAX_PLAYERS,
    claimable: me === null ? state.players.filter((p) => !online.has(p.id)).map((p) => p.id) : [],
    roundNumber: state.roundNumber,
    round: state.round === null ? null : roundView(state, state.round, seat),
    winners: state.winners === null ? null : state.winners.slice(),
    notices: state.notices.map((x) => ({ seq: x.seq, type: x.type, playerId: x.playerId })),
  };
}

// The round as the player in `seat` sees it (-1: a viewer without a seat).
function roundView(state: RoomState, r: RoundState, seat: number): RoundView {
  const seated = seat >= 0 && seat < r.hands.length;
  const isDealer = seated && seat === r.dealer;
  const ctx = ctxOf(r);
  return {
    phase: r.phase,
    level: r.level,
    levels: r.levels.slice(),
    trump: r.trump,
    dealer: r.dealer,
    firstRound: r.firstRound,
    dealt: r.dealt,
    handSizes: r.hands.map((hand) => hand.length),
    hand: seated ? r.hands[seat].slice() : [],
    kittySize: r.math.kitty,
    // The dealer's own marks on the cards it took, while it chooses what to bury (5.3).
    kittyTaken: isDealer && r.phase === 'burying' ? r.kittyTaken.slice() : [],
    // The dealer may look at what it buried again during the round (5.3, 13).
    buried: isDealer && (r.phase === 'calling' || r.phase === 'playing') ? r.kitty.slice() : [],
    // Turned up under 6.4, now in the dealer's hand: by kind only.
    kittyRevealed: r.kittyRevealed.map(kindOf),
    declarations: r.declarations.map((d) => ({ seat: d.seat, kind: d.kind, count: d.count })),
    passed: r.passed.slice(),
    declareEndsAt: r.phase === 'declaring' ? state.declareEndsAt : null,
    calls: r.calls.map((c): CallView => ({ kind: c.kind, together: c.together, occurrence: c.occurrence, dealerHolds: c.dealerHolds, friend: c.friend })),
    friends: r.friends.slice(),
    piles: r.piles.slice(),
    caught: caught(r),
    turn: r.turn,
    trick: r.trick === null ? null : trickView(r.trick, trickWinner(r.trick.units, r.trick.plays, ctx), pointsOf(r.trick.plays.flatMap((p) => p.cards)), ctx),
    lastTrick: r.lastTrick === null ? null : trickView(r.lastTrick, r.lastTrick.winner, r.lastTrick.points, ctx),
    tricksPlayed: r.tricksPlayed,
    // The buried cards are shown to everyone at the end of the round (11.1).
    result: r.phase === 'done' && r.result !== null ? { ...resultCopy(r.result), kitty: r.kitty.slice() } : null,
  };
}

// A trick: for the one in progress, who is winning it so far (9.5) and the
// points among the cards played to it (a failed throw's cards taken back were
// never played).
function trickView(t: TrickState, winning: number, points: number, ctx: Ctx): TrickView {
  return {
    leadSeat: t.leadSeat,
    units: t.units.map(unitCopy),
    plays: t.plays.map(playCopy),
    failedThrow: t.failedThrow === null ? null : failedThrowView(t.failedThrow, ctx),
    winning,
    points,
  };
}

function unitCopy(u: Unit): Unit {
  return { width: u.width, length: u.length, group: u.group, top: u.top, kinds: u.kinds.slice(), cards: u.cards.slice() };
}

function playCopy(p: Play): Play {
  return { seat: p.seat, cards: p.cards.slice() };
}

// The attempt by kind, in hand order (a kind is the id of its copy in the
// first deck, so sortHand orders kinds too): which copies the leader showed
// cannot matter. The forced cards were played, so they keep their ids.
function failedThrowView(f: FailedThrow, ctx: Ctx): FailedThrowView {
  return { seat: f.seat, attempted: sortHand(f.attempted.map(kindOf), ctx), forced: f.forced.slice(), beatenBy: f.beatenBy };
}

function resultCopy(x: RoundResult): RoundResult {
  return { ...x, winningSeats: x.winningSeats.slice(), levelsAfter: x.levelsAfter.slice(), passedA: x.passedA.slice() };
}

// Every card id anywhere in the view, each once, ascending: the hand, the
// kitty the dealer took, the cards it buried, the current and previous trick
// (units, plays, a failed throw's forced cards) and the buried kitty in the
// result. Kinds (declarations, turned-up kitty cards, a failed throw's
// attempt) are not card ids.
export function viewCardIds(view: View): CardId[] {
  const r = view.round;
  if (r === null) return [];
  const ids = new Set<CardId>();
  const add = (cards: readonly CardId[]) => {
    for (const id of cards) ids.add(id);
  };
  add(r.hand);
  add(r.kittyTaken);
  add(r.buried);
  for (const t of [r.trick, r.lastTrick]) {
    if (t === null) continue;
    for (const u of t.units) add(u.cards);
    for (const p of t.plays) add(p.cards);
    if (t.failedThrow !== null) add(t.failedThrow.forced);
  }
  if (r.result !== null) add(r.result.kitty);
  return [...ids].sort((a, b) => a - b);
}
