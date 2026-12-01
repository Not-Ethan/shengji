import { describe, expect, it } from 'vitest';
import { botPlay, botViewOf, buildDeck, declareOptions, kindOf, rankOfKind, suitOfKind, tableMath } from '../../src/engine/index';
import type { CardId } from '../../src/engine/index';
import * as roomIndex from '../../src/room/index';
import { EMPTY_ROOM_TTL_MS, ROOM_TTL_MS, SEAT_TOKENS_MAX, SPEEDS } from '../../src/room/presets';
import { applyIntent, createRoom, expiresAt, nextWake, seatOf, tick } from '../../src/room/room';
import type { Conn } from '../../src/room/room';
import type { Intent, RoomState } from '../../src/room/types';
import {
  NO_CONN, T0, act, connAt, env, hello, lobbyOf, must, newRoom, playRound, playUntil, seat, seeded, tokenOf,
} from './helpers';

const rng = () => 0.5; // tick never draws from it
const at = (now: number) => ({ now, rng });

// hello with a new token, then join with this name; the join's outcome.
const joinAs = (s: RoomState, name: string, token: string) => act(s, hello(s, token), { t: 'join', name });

// A refusal leaves everything exactly as it was.
function expectRefused(s: RoomState, conn: Conn, intent: Intent, error: string, now = T0, online: string[] = []) {
  const o = act(s, conn, intent, now, online);
  expect(o.error).toBe(error);
  expect(o.state).toBe(s);
  expect(o.changed).toBe(false);
  expect(o.events).toEqual([]);
  return o;
}

// Four players (Ann hosts), speed fast, started at T0: dealTickAt = T0 + 250.
function startedFast(names = ['Ann', 'Bo', 'Cy', 'Di']) {
  let { state: s, conns } = lobbyOf(names);
  s = must(act(s, conns[0], { t: 'settings', speed: 'fast' })).state;
  s = must(act(s, conns[0], { t: 'start' }, T0)).state;
  return { state: s, conns };
}

// The same, with the deal finished at time T (the 26th card, due at T0 + 250 * 26).
const DEAL_DONE = T0 + 250 * 26;
function declaringFast() {
  const { state, conns } = startedFast();
  const done = tick(state, at(DEAL_DONE));
  return { state: done.state, conns };
}

const expectPlain = (s: RoomState) => expect(JSON.parse(JSON.stringify(s))).toStrictEqual(s);
const levelCard = (hand: readonly CardId[], level: number) => hand.find((id) => rankOfKind(kindOf(id)) === level);

describe('the plan examples', () => {
  it('the first to join is host; names are cleaned and unique', () => {
    let s = newRoom();
    s = seat(s, '  Wei  ', 'tw').state;
    expect(s.players).toEqual([{ id: 'p1', name: 'Wei', tokens: ['tw'], level: 2 }]);
    expect(s.hostId).toBe('p1');

    expect(joinAs(s, 'wei', 't2').error).toBe('name-taken');
    expect(joinAs(s, ' WEI ', 't2').error).toBe('name-taken');
    expect(joinAs(s, '', 't2').error).toBe('name-empty');
    expect(joinAs(s, '   ', 't2').error).toBe('name-empty');
    const refused = joinAs(s, 'wei', 't2');
    expect(refused.state).toBe(s);
    expect(refused.changed).toBe(false);

    s = seat(s, 'x'.repeat(40), 't3').state;
    s = seat(s, '梅梅', 't4').state;
    s = seat(s, '🙂Dan', 't5').state;
    s = seat(s, '<b>x</b>', 't6').state;
    expect(s.players.map((p) => p.name)).toEqual(['Wei', 'x'.repeat(16), '梅梅', '🙂Dan', '<b>x</b>']);
    expect(s.players[1].name).toHaveLength(16);
    expect(s.hostId).toBe('p1');

    for (let i = s.players.length; i < 16; i++) s = seat(s, `P${i}`, `tp${i}`).state;
    expect(s.players).toHaveLength(16);
    expect(joinAs(s, 'Late', 'late').error).toBe('room-full');
  });

  it('only the host changes settings, order and roster, and only in the lobby', () => {
    let { state: s, conns } = lobbyOf(['Ann', 'Bo', 'Cy', 'Di', 'Ed']);
    const [ann, bo, cy, , ed] = conns;
    const ids = s.players.map((p) => p.id);
    expect(ids).toEqual(['p1', 'p2', 'p3', 'p4', 'p5']);

    expectRefused(s, bo, { t: 'settings', speed: 'fast' }, 'not-host');
    expectRefused(s, bo, { t: 'settings', decks: 1 }, 'not-host');
    expectRefused(s, bo, { t: 'reorder', order: [...ids].reverse() }, 'not-host');
    expectRefused(s, bo, { t: 'remove', playerId: 'p3' }, 'not-host');
    expectRefused(s, bo, { t: 'start' }, 'not-host');

    expectRefused(s, ann, { t: 'reorder', order: ids.slice(1) }, 'bad-order');
    expectRefused(s, ann, { t: 'reorder', order: ['p1', 'p1', 'p2', 'p3', 'p4'] }, 'bad-order');
    expectRefused(s, ann, { t: 'reorder', order: ['p1', 'p2', 'p3', 'p4', 'p9'] }, 'bad-order');
    expectRefused(s, ann, { t: 'reorder', order: [...ids, 'p9'] }, 'bad-order');

    s = must(act(s, ann, { t: 'reorder', order: ['p5', 'p4', 'p3', 'p2', 'p1'] })).state;
    expect(s.players.map((p) => p.name)).toEqual(['Ed', 'Di', 'Cy', 'Bo', 'Ann']);
    expect(s.hostId).toBe('p1'); // the host is a player, not a seat
    expect(seatOf(s, 'p1')).toBe(4);

    const removed = must(act(s, ann, { t: 'remove', playerId: 'p3' }));
    expect(removed.events).toEqual([{ type: 'left', playerId: 'p3' }]);
    s = removed.state;
    expect(s.players.map((p) => p.name)).toEqual(['Ed', 'Di', 'Bo', 'Ann']);
    expectRefused(s, ann, { t: 'remove', playerId: 'p3' }, 'no-such-player');
    expectRefused(s, cy, { t: 'leave' }, 'not-seated'); // Cy's device has no seat any more

    const left = must(act(s, ann, { t: 'leave' }));
    expect(left.events).toEqual([{ type: 'left', playerId: 'p1' }]);
    expect(left.conn).toEqual({ token: tokenOf('Ann'), playerId: null });
    s = left.state;
    expect(s.hostId).toBe('p5'); // Ed sits first
    expectRefused(s, ann, { t: 'settings', speed: 'slow' }, 'not-seated');

    s = must(act(s, ed, { t: 'settings', speed: 'slow' })).state;
    expect(s.settings.speed).toBe('slow');
    s = seat(s, 'Fay', 'tf').state;
    s = must(act(s, ed, { t: 'start' })).state;

    const order = s.players.map((p) => p.id);
    expectRefused(s, ed, { t: 'reorder', order: [...order].reverse() }, 'wrong-phase');
    expectRefused(s, ed, { t: 'remove', playerId: 'p2' }, 'wrong-phase');
    expectRefused(s, bo, { t: 'leave' }, 'wrong-phase');
    expectRefused(s, ed, { t: 'leave' }, 'wrong-phase');
    expectRefused(s, ed, { t: 'settings', decks: 1 }, 'wrong-phase');
    expectRefused(s, ed, { t: 'settings', speed: 'fast' }, 'wrong-phase');
    expectRefused(s, ed, { t: 'start' }, 'wrong-phase');
    expectRefused(s, bo, { t: 'reorder', order: [...order].reverse() }, 'not-host');
  });

  it('decks setting must be allowed and falls back to auto when the table changes', () => {
    let { state: s, conns } = lobbyOf(['Ann', 'Bo', 'Cy', 'Di', 'Ed']);
    const [ann] = conns;
    s = must(act(s, ann, { t: 'settings', decks: 3 })).state;
    expect(s.settings).toEqual({ decks: 3, speed: 'normal' });
    expectRefused(s, ann, { t: 'settings', decks: 4 }, 'bad-setting'); // 42 cards each
    expectRefused(s, ann, { t: 'settings', decks: 0 }, 'bad-setting');
    expectRefused(s, ann, { t: 'settings', decks: 2.5 }, 'bad-setting');

    s = must(act(s, conns[4], { t: 'leave' })).state;
    expect(s.players).toHaveLength(4);
    expect(s.settings.decks).toBe('auto');
    expectRefused(s, ann, { t: 'settings', decks: 3 }, 'bad-setting'); // 39 cards each
    s = must(act(s, ann, { t: 'settings', decks: 1 })).state;
    expect(s.settings.decks).toBe(1);
    s = must(act(s, ann, { t: 'settings', decks: 'auto' })).state;
    expect(s.settings.decks).toBe('auto');
  });

  it('start needs four players and deals on the clock', () => {
    let { state: s, conns } = lobbyOf(['Ann', 'Bo', 'Cy']);
    const [ann] = conns;
    expectRefused(s, ann, { t: 'start' }, 'too-few-players');
    s = seat(s, 'Di', 'td').state;
    s = must(act(s, ann, { t: 'settings', speed: 'fast' })).state;

    const started = must(act(s, ann, { t: 'start' }, 1000));
    expect(started.events).toEqual([{ type: 'started' }]);
    s = started.state;
    expect(s.phase).toBe('round');
    expect(s.dealTickAt).toBe(1250);
    expect(nextWake(s)).toBe(1250);
    expect(s.declareEndsAt).toBeNull();
    expect(s.decks).toBe(2); // auto: floor(4 / 2)
    expect(s.roundNumber).toBe(1);
    const r = s.round!;
    expect(r.math).toEqual(tableMath(4, 2));
    expect(r).toMatchObject({ phase: 'dealing', dealer: null, firstRound: true, level: 2, levels: [2, 2, 2, 2], dealt: 0 });
    expect(r.hands).toEqual([[], [], [], []]);
    expect([...r.stock, ...r.kitty].sort((a, b) => a - b)).toEqual(buildDeck(2)); // the whole deck, shuffled
    expect([...r.stock, ...r.kitty]).not.toEqual(buildDeck(2));

    const early = tick(s, at(1249));
    expect(early.changed).toBe(false);
    expect(early.state).toBe(s);
    expect(early.events).toEqual([]);

    const first = tick(s, at(1250));
    expect(first.changed).toBe(true);
    expect(first.events).toEqual([{ type: 'dealt' }]);
    expect(first.state.round!.hands.map((h) => h.length)).toEqual([1, 1, 1, 1]);
    expect(first.state.dealTickAt).toBe(1500);
    expect(nextWake(first.state)).toBe(1500);

    const more = tick(first.state, at(2000)); // 1500, 1750 and 2000 were due
    expect(more.events).toEqual([{ type: 'dealt' }, { type: 'dealt' }, { type: 'dealt' }]);
    expect(more.state.round!.hands.map((h) => h.length)).toEqual([4, 4, 4, 4]);
    expect(more.state.dealTickAt).toBe(2250);
  });

  it('tick is idempotent', () => {
    const { state: s } = startedFast();
    const once = tick(s, at(1250));
    const twice = tick(once.state, at(1250));
    expect(twice.changed).toBe(false);
    expect(twice.events).toEqual([]);
    expect(twice.state).toBe(once.state);
    expect(twice.state).toEqual(once.state);

    // The same at the end of the deal and at the declaration deadline.
    const dealt = tick(s, at(DEAL_DONE));
    expect(tick(dealt.state, at(DEAL_DONE)).state).toBe(dealt.state);
    const closed = tick(dealt.state, at(dealt.state.declareEndsAt!));
    expect(closed.state.round!.phase).toBe('burying');
    const again = tick(closed.state, at(dealt.state.declareEndsAt!));
    expect(again.changed).toBe(false);
    expect(again.state).toBe(closed.state);
  });

  it('the declaration window opens after the deal, restarts on a declaration, and closes on its deadline', () => {
    const { state: s0, conns } = startedFast();
    const almost = tick(s0, at(DEAL_DONE - 1));
    expect(almost.state.round!).toMatchObject({ phase: 'dealing', dealt: 25 });
    const T = DEAL_DONE;
    const done = tick(almost.state, at(T));
    expect(done.events).toEqual([{ type: 'dealt' }]);
    let s = done.state;
    expect(s.round!.phase).toBe('declaring');
    expect(s.dealTickAt).toBeNull();
    expect(s.declareEndsAt).toBe(T + 6000);
    expect(nextWake(s)).toBe(T + 6000);

    // Someone holds a 2 (8 of them among 104 dealt cards and a kitty of 4).
    const who = s.round!.hands.findIndex((h) => levelCard(h, 2) !== undefined);
    const two = levelCard(s.round!.hands[who], 2)!;
    const declared = must(act(s, connAt(s, conns, who), { t: 'declare', cards: [two] }, T + 1000));
    expect(declared.events).toEqual([{ type: 'declared', seat: who, kind: kindOf(two), count: 1 }]);
    s = declared.state;
    expect(s.declareEndsAt).toBe(T + 7000);
    expect(nextWake(s)).toBe(T + 7000);

    expect(tick(s, at(T + 6999)).changed).toBe(false);
    const closed = tick(s, at(T + 7000));
    const suit = (['S', 'H', 'C', 'D'] as const)[Math.floor(kindOf(two) / 13)];
    expect(closed.events).toEqual([{ type: 'trumpFixed', trump: suit, dealer: who, flipped: false }]);
    expect(closed.state.round!).toMatchObject({ phase: 'burying', dealer: who });
    expect(closed.state.declareEndsAt).toBeNull();
    expect(nextWake(closed.state)).toBeNull();
  });

  it('everyone passing closes the window early', () => {
    const { state: s0, conns } = declaringFast();
    const deadline = s0.declareEndsAt;
    let s = s0;
    for (const who of [0, 1, 2]) {
      s = must(act(s, connAt(s, conns, who), { t: 'pass' }, DEAL_DONE + 100)).state;
      expect(s.round!.phase).toBe('declaring');
      expect(s.declareEndsAt).toBe(deadline); // a pass does not restart the timer
    }
    const last = must(act(s, connAt(s, conns, 3), { t: 'pass' }, DEAL_DONE + 200));
    expect(last.events.map((e) => e.type)).toEqual(['trumpFixed']);
    s = last.state;
    expect(s.round!.phase).toBe('burying');
    expect(s.round!.dealer).toBe(0); // nobody declared in a first round: seat 1 deals (rules 5.1)
    expect(s.declareEndsAt).toBeNull();
    expect(nextWake(s)).toBeNull();
  });

  it('maps intents to seats and passes engine errors through', () => {
    let { state: s, conns } = lobbyOf(['Ann', 'Bo', 'Cy', 'Di']);
    const [ann, bo] = conns;
    expectRefused(s, bo, { t: 'pass' }, 'wrong-phase'); // no round yet
    s = must(act(s, ann, { t: 'reorder', order: ['p4', 'p3', 'p2', 'p1'] })).state;
    s = must(act(s, ann, { t: 'start' })).state;
    s = tick(s, at(T0 + 500 * 26)).state;
    expect(s.round!.phase).toBe('declaring');

    // Ann joined first but now sits in seat 3 (index 3): her pass is seat 3's.
    s = must(act(s, ann, { t: 'pass' })).state;
    expect(s.round!.passed).toEqual([false, false, false, true]);
    expectRefused(s, ann, { t: 'bury', cards: s.round!.hands[3].slice(0, 4) }, 'wrong-phase'); // the engine's error

    const stranger = hello(s, 'stranger');
    expect(stranger).toEqual({ token: 'stranger', playerId: null });
    expectRefused(s, stranger, { t: 'pass' }, 'not-seated');
    expectRefused(s, NO_CONN, { t: 'pass' }, 'bad-message'); // no hello yet

    s = playUntil(s, conns, seeded(3), (x) => x.round!.phase === 'playing').state;
    const turn = s.round!.turn!;
    const other = (turn + 1) % 4;
    const theirCard = s.round!.hands[other][0];
    expectRefused(s, connAt(s, conns, other), { t: 'play', cards: [theirCard] }, 'not-your-turn');
    expectRefused(s, connAt(s, conns, turn), { t: 'play', cards: [theirCard] }, 'not-in-hand');
    expectRefused(s, connAt(s, conns, turn), { t: 'play', cards: [] }, 'empty');
    expectRefused(s, connAt(s, conns, turn), { t: 'declare', cards: s.round!.hands[turn].slice(0, 1) }, 'wrong-phase');
    expectRefused(s, stranger, { t: 'play', cards: [theirCard] }, 'not-seated');
  });

  it('duplicate play is rejected', () => {
    const { state: s0, conns } = lobbyOf(['Ann', 'Bo', 'Cy', 'Di']);
    let s = must(act(s0, conns[0], { t: 'start' })).state;
    const r = seeded(11);
    s = playUntil(s, conns, r, (x) => x.round!.phase === 'playing').state;

    // A lead, sent twice (a double tap).
    const leader = s.round!.turn!;
    const lead = botPlay(botViewOf(s.round!, leader), r);
    const first = must(act(s, connAt(s, conns, leader), { t: 'play', cards: lead }));
    const second = act(first.state, connAt(s, conns, leader), { t: 'play', cards: lead });
    expect(second.error).toBe('not-your-turn');
    expect(second.state).toBe(first.state);
    expect(second.changed).toBe(false);
    expect(second.events).toEqual([]);

    // The last play of a trick, sent again after the trick ended: nobody's turn is skipped.
    s = first.state;
    while (s.round!.trick !== null && s.round!.trick.plays.length < 3) {
      const who = s.round!.turn!;
      s = must(act(s, connAt(s, conns, who), { t: 'play', cards: botPlay(botViewOf(s.round!, who), r) })).state;
    }
    const lastSeat = s.round!.turn!;
    const lastCards = botPlay(botViewOf(s.round!, lastSeat), r);
    const ended = must(act(s, connAt(s, conns, lastSeat), { t: 'play', cards: lastCards }));
    expect(ended.state.round!.trick).toBeNull();
    const late = act(ended.state, connAt(s, conns, lastSeat), { t: 'play', cards: lastCards });
    expect(late.error).not.toBeNull(); // not-your-turn, or not-in-hand when that seat won and leads
    expect(late.state).toBe(ended.state);
    expect(late.state.round!.turn).toBe(ended.state.round!.lastTrick!.winner);
  });

  it('ends a round: levels applied, roundEnd, then nextRound deals again with the next dealer', () => {
    let { state: s, conns } = lobbyOf(['Ann', 'Bo', 'Cy', 'Di']);
    const [ann, bo] = conns;
    s = must(act(s, ann, { t: 'start' })).state;
    const driven = playRound(s, conns, seeded(5));
    s = driven.state;
    expect(s.phase).toBe('roundEnd');
    const round = s.round!;
    expect(round.phase).toBe('done');
    const result = round.result!;
    expect(s.players.map((p) => p.level)).toEqual(result.levelsAfter);
    expect(result.passedA).toEqual([]);
    expect(s.winners).toBeNull();
    expect(driven.events.at(-1)).toEqual({ type: 'roundEnd' });
    expect(s.dealTickAt).toBeNull();
    expect(s.declareEndsAt).toBeNull();
    expect(nextWake(s)).toBeNull();
    expect(tick(s, at(driven.now + 60_000)).state).toBe(s);

    expectRefused(s, bo, { t: 'nextRound' }, 'not-host');
    expectRefused(s, ann, { t: 'start' }, 'wrong-phase');
    expectRefused(s, ann, { t: 'newGame' }, 'wrong-phase');
    expectRefused(s, bo, { t: 'play', cards: [] }, 'wrong-phase');

    const now = driven.now + 5000;
    const next = must(act(s, ann, { t: 'nextRound' }, now));
    expect(next.events).toEqual([]);
    s = next.state;
    expect(s.phase).toBe('round');
    expect(s.roundNumber).toBe(2);
    expect(s.decks).toBe(2);
    expect(s.dealTickAt).toBe(now + SPEEDS.normal.tickMs);
    expect(s.round!).toMatchObject({
      phase: 'dealing', dealer: result.nextDealer, firstRound: false,
      levels: result.levelsAfter, level: result.levelsAfter[result.nextDealer], dealt: 0,
    });
    expect(s.round!.result).toBeNull();
    expectRefused(s, ann, { t: 'nextRound' }, 'wrong-phase');

    // The second round plays out with the dealer it was given.
    const second = playRound(s, conns, seeded(6));
    expect(second.state.round!.dealer).toBe(result.nextDealer);
    expect(second.state.phase).toBe('roundEnd');
    expect(second.state.players.map((p) => p.level)).toEqual(second.state.round!.result!.levelsAfter);
  });

  it('game over when someone passes A, and newGame resets', () => {
    let { state: s, conns } = lobbyOf(['Ann', 'Bo', 'Cy', 'Di']);
    const [ann, bo] = conns;
    s = must(act(s, ann, { t: 'start' })).state;
    const r = seeded(9);
    let driven = playRound(s, conns, r);
    s = driven.state;
    for (let round = 2; s.phase === 'roundEnd'; round++) {
      expect(round).toBeLessThan(40);
      // Everyone at A: any level gained now passes A.
      s = { ...s, players: s.players.map((p) => ({ ...p, level: 14 })) };
      s = must(applyIntent(s, ann, { t: 'nextRound' }, env(driven.now + 1000, [], round))).state;
      expect(s.round!).toMatchObject({ levels: [14, 14, 14, 14], level: 14 });
      driven = playRound(s, conns, r);
      s = driven.state;
    }

    expect(s.phase).toBe('gameOver');
    const result = s.round!.result!;
    expect(result.passedA.length).toBeGreaterThan(0);
    expect(s.winners).toEqual(result.passedA);
    expect(driven.events.slice(-2)).toEqual([{ type: 'roundEnd' }, { type: 'gameOver', winners: result.passedA }]);
    expect(s.players.map((p) => p.level)).toEqual([14, 14, 14, 14]); // capped at A
    expect(nextWake(s)).toBeNull();

    expectRefused(s, ann, { t: 'nextRound' }, 'wrong-phase');
    expectRefused(s, ann, { t: 'settings', speed: 'slow' }, 'wrong-phase');
    expectRefused(s, bo, { t: 'newGame' }, 'not-host');
    expect(joinAs(s, 'Late', 'late').error).toBe('game-started');

    const reset = must(act(s, ann, { t: 'newGame' }, driven.now + 100));
    s = reset.state;
    expect(s).toMatchObject({
      phase: 'lobby', round: null, winners: null, decks: null, roundNumber: 0, dealTickAt: null, declareEndsAt: null, hostId: 'p1',
    });
    expect(s.players.map((p) => [p.id, p.level])).toEqual([['p1', 2], ['p2', 2], ['p3', 2], ['p4', 2]]);
    expectRefused(s, ann, { t: 'newGame' }, 'wrong-phase');

    // The same players can start a new game at once.
    s = must(act(s, ann, { t: 'start' })).state;
    expect(s.roundNumber).toBe(1);
    expect(s.round!).toMatchObject({ firstRound: true, dealer: null, levels: [2, 2, 2, 2], level: 2 });
  });

  it('claim adds a token', () => {
    let { state: s, conns } = lobbyOf(['Ann', 'Bo', 'Cy', 'Di']);
    s = must(act(s, conns[0], { t: 'start' })).state;
    const laptop = hello(s, 'laptop');
    expect(laptop.playerId).toBeNull();

    const claimed = must(act(s, laptop, { t: 'claim', playerId: 'p2' }, T0 + 50, ['p1', 'p3', 'p4']));
    expect(claimed.conn).toEqual({ token: 'laptop', playerId: 'p2' });
    expect(claimed.events).toEqual([{ type: 'claimed', playerId: 'p2' }]);
    s = claimed.state;
    expect(s.players[1].tokens).toEqual([tokenOf('Bo'), 'laptop']);
    expect(s.notices).toEqual([{ seq: s.seq, type: 'claimed', playerId: 'p2' }]);

    // The old device still maps to the seat.
    const phone = applyIntent(s, NO_CONN, { t: 'hello', token: tokenOf('Bo'), build: 'test' }, env(T0 + 60));
    expect(phone.conn).toEqual({ token: tokenOf('Bo'), playerId: 'p2' });
    expect(phone.changed).toBe(false);
    expect(phone.state).toBe(s);

    // An online seat cannot be claimed.
    const tablet = hello(s, 'tablet');
    expectRefused(s, tablet, { t: 'claim', playerId: 'p3' }, 'seat-online', T0, ['p3']);
  });

  it('state is plain JSON at every step', () => {
    let s = newRoom();
    expectPlain(s);
    const conns: Conn[] = [];
    for (const name of ['Ann', 'Bo', 'Cy', 'Di', 'Ed']) {
      const r = seat(s, name, tokenOf(name));
      s = r.state;
      conns.push(r.conn);
      expectPlain(s);
    }
    const steps: Intent[] = [
      { t: 'settings', decks: 3 },
      { t: 'settings', speed: 'fast' },
      { t: 'reorder', order: ['p2', 'p1', 'p3', 'p4', 'p5'] },
      { t: 'remove', playerId: 'p5' },
      { t: 'settings', decks: 2 },
      { t: 'start' },
    ];
    for (const intent of steps) {
      s = must(act(s, conns[0], intent)).state;
      expectPlain(s);
    }
    const driven = playRound(s, conns, seeded(21), { after: expectPlain });
    s = driven.state;
    expect(s.phase).toBe('roundEnd');
    s = must(act(s, conns[0], { t: 'settings', speed: 'slow' }, driven.now + 10)).state;
    expectPlain(s);
    s = must(act(s, conns[0], { t: 'nextRound' }, driven.now + 20)).state;
    expectPlain(s);
    s = tick(s, at(driven.now + 20 + 900 * 3)).state;
    expectPlain(s);
    s = must(act(s, hello(s, 'laptop'), { t: 'claim', playerId: 'p3' })).state;
    expectPlain(s);
  });
});

describe('rooms and connections', () => {
  it('creates an empty lobby', () => {
    expect(createRoom('7KQ4', 123)).toEqual({
      schema: 1, code: '7KQ4', createdAt: 123, lastActiveAt: 123, seq: 0, hostId: null,
      settings: { decks: 'auto', speed: 'normal' }, players: [], phase: 'lobby', decks: null, roundNumber: 0,
      round: null, winners: null, dealTickAt: null, declareEndsAt: null, notices: [],
    });
    expect(nextWake(createRoom('7KQ4', 123))).toBeNull();
  });

  it('hello identifies the seat and changes nothing', () => {
    const { state: s } = lobbyOf(['Ann', 'Bo']);
    const known = applyIntent(s, NO_CONN, { t: 'hello', token: tokenOf('Bo'), build: 'x' }, env(5000));
    expect(known).toEqual({ state: s, conn: { token: tokenOf('Bo'), playerId: 'p2' }, events: [], error: null, changed: false });
    expect(known.state).toBe(s);
    const unknown = applyIntent(s, NO_CONN, { t: 'hello', token: 'nobody', build: 'x' }, env(5000));
    expect(unknown.conn).toEqual({ token: 'nobody', playerId: null });
    expect(unknown.state).toBe(s);
    // A second hello on the same connection switches to that token.
    const again = applyIntent(s, known.conn, { t: 'hello', token: tokenOf('Ann'), build: 'x' }, env(5000));
    expect(again.conn).toEqual({ token: tokenOf('Ann'), playerId: 'p1' });
  });

  it('every message but hello needs a hello first', () => {
    const { state: s } = lobbyOf(['Ann']);
    expectRefused(s, NO_CONN, { t: 'join', name: 'Bo' }, 'bad-message');
    expectRefused(s, NO_CONN, { t: 'claim', playerId: 'p1' }, 'bad-message');
    expectRefused(s, NO_CONN, { t: 'start' }, 'bad-message');
    // A connection's playerId alone proves nothing without the token.
    expectRefused(s, { token: null, playerId: 'p1' }, { t: 'settings', speed: 'fast' }, 'bad-message');
  });

  it('refuses malformed messages without touching the state', () => {
    let { state: s, conns } = lobbyOf(['Ann', 'Bo', 'Cy', 'Di']);
    const [ann] = conns;
    const bad = (intent: unknown, conn: Conn = ann) => expectRefused(s, conn, intent as Intent, 'bad-message');
    bad(null);
    bad('play');
    bad([]);
    bad({});
    bad({ t: 7 });
    bad({ t: 'dance' });
    bad({ t: 'toString' });
    bad({ t: 'hello' }, NO_CONN);
    bad({ t: 'hello', token: '', build: 'x' }, NO_CONN);
    bad({ t: 'hello', token: 'x'.repeat(10_000), build: 'x' }, NO_CONN);
    bad({ t: 'hello', token: 5, build: 'x' }, NO_CONN);
    bad({ t: 'hello', token: 'abc' }, NO_CONN);
    bad({ t: 'join', name: 42 }, hello(s, 'new'));
    bad({ t: 'join' }, hello(s, 'new'));
    bad({ t: 'claim', playerId: null }, hello(s, 'new'));
    bad({ t: 'remove' });
    bad({ t: 'settings' });
    bad({ t: 'settings', decks: 'many' });
    bad({ t: 'settings', decks: null });
    bad({ t: 'settings', speed: 3 });
    bad({ t: 'reorder', order: 'p1,p2' });
    bad({ t: 'reorder', order: [1, 2, 3, 4] });
    s = must(act(s, ann, { t: 'start' })).state;
    bad({ t: 'play' });
    bad({ t: 'play', cards: 'AS' });
    bad({ t: 'play', cards: ['1'] });
    bad({ t: 'play', cards: [1.5] });
    bad({ t: 'declare', cards: [null] });
    bad({ t: 'bury', cards: {} });
    bad({ t: 'call', calls: 'AH' });
    bad({ t: 'call', calls: [null] });
    bad({ t: 'call', calls: [{ kind: 'AH', together: 1, occurrence: 1 }] });
    bad({ t: 'call', calls: [{ kind: 12, together: 1, occurrence: 'first' }] });
    bad({ t: 'call', calls: [{ kind: 12, occurrence: 1 }] });
  });

  it('a well-formed but unknown speed is a bad setting', () => {
    const { state: s, conns } = lobbyOf(['Ann']);
    expectRefused(s, conns[0], { t: 'settings', speed: 'ludicrous' } as unknown as Intent, 'bad-setting');
    expectRefused(s, conns[0], { t: 'settings', speed: 'toString' } as unknown as Intent, 'bad-setting');
  });

  it('every accepted change bumps seq and lastActiveAt', () => {
    let s = newRoom(1000);
    const c = hello(s, 'ta', 2000);
    expect(s.seq).toBe(0);
    const joined = must(applyIntent(s, c, { t: 'join', name: 'Ann' }, env(3000)));
    expect(joined.changed).toBe(true);
    expect(joined.state).toMatchObject({ seq: 1, lastActiveAt: 3000, createdAt: 1000 });
    s = joined.state;
    const refused = applyIntent(s, joined.conn, { t: 'join', name: 'Ann' }, env(4000));
    expect(refused.error).toBe('already-seated');
    expect(refused.state).toBe(s);
    s = must(applyIntent(s, joined.conn, { t: 'settings', speed: 'slow' }, env(5000))).state;
    expect(s).toMatchObject({ seq: 2, lastActiveAt: 5000 });
  });

  it('settings and orders that change nothing are accepted without a change', () => {
    const { state: s, conns } = lobbyOf(['Ann', 'Bo']);
    for (const intent of [
      { t: 'settings', speed: 'normal' },
      { t: 'settings', decks: 'auto' },
      { t: 'reorder', order: ['p1', 'p2'] },
    ] as Intent[]) {
      const o = act(s, conns[0], intent, T0 + 99);
      expect(o).toMatchObject({ error: null, changed: false, events: [] });
      expect(o.state).toBe(s);
    }
  });

  it('settings are applied together or not at all', () => {
    let { state: s, conns } = lobbyOf(['Ann', 'Bo', 'Cy', 'Di']);
    expectRefused(s, conns[0], { t: 'settings', decks: 5, speed: 'fast' }, 'bad-setting');
    s = must(act(s, conns[0], { t: 'settings', decks: 1, speed: 'verySlow' })).state;
    expect(s.settings).toEqual({ decks: 1, speed: 'verySlow' });
  });

  it('with fewer than four players the deck choices are those of a four-player table', () => {
    let { state: s, conns } = lobbyOf(['Ann', 'Bo']);
    s = must(act(s, conns[0], { t: 'settings', decks: 2 })).state;
    expectRefused(s, conns[0], { t: 'settings', decks: 3 }, 'bad-setting');
    s = must(act(s, conns[1], { t: 'leave' })).state; // still a 4-player table's choices
    expect(s.settings.decks).toBe(2);
  });

  it('removing a player also drops a deck count the table no longer allows', () => {
    let { state: s, conns } = lobbyOf(['Ann', 'Bo', 'Cy', 'Di', 'Ed']);
    s = must(act(s, conns[0], { t: 'settings', decks: 3 })).state;
    s = must(act(s, conns[0], { t: 'remove', playerId: 'p5' })).state;
    expect(s.settings.decks).toBe('auto');
  });

  it('joining keeps a fixed deck count', () => {
    let { state: s, conns } = lobbyOf(['Ann', 'Bo', 'Cy', 'Di']);
    s = must(act(s, conns[0], { t: 'settings', decks: 1 })).state;
    s = seat(s, 'Ed', 'te').state;
    expect(s.settings.decks).toBe(1);
  });

  it('start locks the deck count from the setting', () => {
    let { state: s, conns } = lobbyOf(['Ann', 'Bo', 'Cy', 'Di', 'Ed']);
    s = must(act(s, conns[0], { t: 'start' })).state;
    expect(s.decks).toBe(2); // auto for five
    expect(s.round!.math).toEqual(tableMath(5, 2));

    ({ state: s, conns } = lobbyOf(['Ann', 'Bo', 'Cy', 'Di', 'Ed']));
    s = must(act(s, conns[0], { t: 'settings', decks: 3 })).state;
    s = must(act(s, conns[0], { t: 'start' })).state;
    expect(s.decks).toBe(3);
    expect(s.round!.math).toMatchObject({ players: 5, decks: 3, hand: 31, kitty: 7 });
  });

  it('a host who removes themselves hands the host role on', () => {
    let { state: s, conns } = lobbyOf(['Ann', 'Bo']);
    const o = must(act(s, conns[0], { t: 'remove', playerId: 'p1' }));
    expect(o.conn.playerId).toBeNull();
    s = o.state;
    expect(s.hostId).toBe('p2');
    s = must(act(s, conns[1], { t: 'leave' })).state;
    expect(s.players).toEqual([]);
    expect(s.hostId).toBeNull();
    // The next to join hosts the empty room.
    s = seat(s, 'Cy', 'tc').state;
    expect(s.hostId).toBe(s.players[0].id);
  });

  it('a player who left is a stranger again and may join anew', () => {
    let { state: s, conns } = lobbyOf(['Ann', 'Bo']);
    s = must(act(s, conns[1], { t: 'leave' })).state;
    expect(hello(s, tokenOf('Bo')).playerId).toBeNull();
    const back = must(act(s, conns[1], { t: 'join', name: 'Bo' }));
    expect(back.conn).toEqual({ token: tokenOf('Bo'), playerId: 'p3' });
    expect(back.state.players.map((p) => p.name)).toEqual(['Ann', 'Bo']);
  });

  it('two tabs that said hello before either joined cannot make two players', () => {
    const s0 = newRoom();
    const tabA = hello(s0, 'shared');
    const tabB = hello(s0, 'shared');
    const joined = must(act(s0, tabA, { t: 'join', name: 'Ann' }));
    const second = act(joined.state, tabB, { t: 'join', name: 'Ann too' });
    expect(second.error).toBe('already-seated');
    expect(second.conn).toEqual({ token: 'shared', playerId: 'p1' });
    expect(joined.state.players).toHaveLength(1);
    // And tab B acts for that seat from now on.
    expect(must(act(joined.state, tabB, { t: 'settings', speed: 'fast' })).state.settings.speed).toBe('fast');
  });

  it('claims: who may claim what', () => {
    let { state: s, conns } = lobbyOf(['Ann', 'Bo', 'Cy', 'Di']);
    const fresh = hello(s, 'fresh');
    expectRefused(s, conns[0], { t: 'claim', playerId: 'p2' }, 'already-seated');
    expectRefused(s, fresh, { t: 'claim', playerId: 'p9' }, 'no-such-player');
    // In the lobby too: a new device may take an offline seat instead of joining.
    const lobbyClaim = must(act(s, fresh, { t: 'claim', playerId: 'p4' }));
    expect(lobbyClaim.conn.playerId).toBe('p4');
    s = lobbyClaim.state;

    // The new device acts for that seat: here, it passes for seat 3.
    s = must(act(s, conns[0], { t: 'start' })).state;
    s = tick(s, at(T0 + 500 * 26)).state;
    s = must(act(s, lobbyClaim.conn, { t: 'pass' })).state;
    expect(s.round!.passed).toEqual([false, false, false, true]);
  });

  it('keeps the five most recent notices', () => {
    let { state: s } = lobbyOf(['Ann', 'Bo', 'Cy', 'Di']);
    const seqs: number[] = [];
    for (let i = 0; i < 7; i++) {
      const id = `p${(i % 4) + 1}`;
      s = must(act(s, hello(s, `device-${i}`), { t: 'claim', playerId: id })).state;
      seqs.push(s.seq);
    }
    expect(s.notices).toHaveLength(5);
    expect(s.notices.map((n) => n.seq)).toEqual(seqs.slice(-5));
    expect(s.notices.at(-1)).toEqual({ seq: s.seq, type: 'claimed', playerId: 'p3' });
  });

  it('seatOf finds a player\'s seat', () => {
    const { state: s } = lobbyOf(['Ann', 'Bo']);
    expect(seatOf(s, 'p1')).toBe(0);
    expect(seatOf(s, 'p2')).toBe(1);
    expect(seatOf(s, 'p3')).toBe(-1);
    expect(seatOf(s, null)).toBe(-1);
  });
});

describe('the clock', () => {
  it('tick does nothing outside a round', () => {
    const { state: lobby } = lobbyOf(['Ann', 'Bo', 'Cy', 'Di']);
    expect(tick(lobby, at(10 ** 12))).toEqual({ state: lobby, events: [], changed: false });
    expect(tick(lobby, at(10 ** 12)).state).toBe(lobby);
  });

  it('a tick that deals counts as a change', () => {
    const { state: s } = startedFast();
    const t = tick(s, at(1250));
    expect(t.state.seq).toBe(s.seq + 1);
    expect(t.state.lastActiveAt).toBe(1250);
  });

  it('a late tick catches the whole deal up and opens the window from now', () => {
    const { state: s } = startedFast();
    const late = tick(s, at(50_000));
    expect(late.events).toEqual(Array.from({ length: 26 }, () => ({ type: 'dealt' })));
    expect(late.state.round!.phase).toBe('declaring');
    expect(late.state.dealTickAt).toBeNull();
    expect(late.state.declareEndsAt).toBe(56_000);
  });

  it('a declaration during the deal leaves the clocks alone', () => {
    const { state: s0, conns } = startedFast();
    // Deal until someone holds a 2.
    let s = s0;
    let who = -1;
    for (let cards = 0; who < 0 && cards < 25; cards++) {
      const t = tick(s, at(s.dealTickAt!));
      expect(t.changed).toBe(true);
      s = t.state;
      who = s.round!.hands.findIndex((h) => levelCard(h, 2) !== undefined);
    }
    expect(who).toBeGreaterThanOrEqual(0);
    const dealTickAt = s.dealTickAt;
    const declared = must(act(s, connAt(s, conns, who), { t: 'declare', cards: [levelCard(s.round!.hands[who], 2)!] }, dealTickAt! - 1));
    expect(declared.state.round!.phase).toBe('dealing');
    expect(declared.state.dealTickAt).toBe(dealTickAt);
    expect(declared.state.declareEndsAt).toBeNull();
    expect(nextWake(declared.state)).toBe(dealTickAt);
    expectRefused(declared.state, connAt(s, conns, who), { t: 'pass' }, 'wrong-phase'); // passing waits for the window
  });

  it('a refused declaration does not restart the timer', () => {
    const { state: s, conns } = declaringFast();
    const holders = s.round!.hands.map((h) => levelCard(h, 2));
    const who = holders.findIndex((id) => id !== undefined);
    let t = must(act(s, connAt(s, conns, who), { t: 'declare', cards: [holders[who]!] }, DEAL_DONE + 1000)).state;
    expect(t.declareEndsAt).toBe(DEAL_DONE + 7000);
    // The same declaration again is not stronger.
    expectRefused(t, connAt(t, conns, who), { t: 'declare', cards: [holders[who]!] }, 'not-stronger', DEAL_DONE + 3000);
    t = tick(t, at(DEAL_DONE + 7000)).state;
    expect(t.round!.phase).toBe('burying');
  });

  it('speed changes between rounds take effect on the next deal', () => {
    let { state: s, conns } = lobbyOf(['Ann', 'Bo', 'Cy', 'Di']);
    const [ann, bo] = conns;
    s = must(act(s, ann, { t: 'start' })).state;
    const driven = playRound(s, conns, seeded(13));
    s = driven.state;
    expectRefused(s, bo, { t: 'settings', speed: 'verySlow' }, 'not-host');
    expectRefused(s, ann, { t: 'settings', decks: 1 }, 'wrong-phase'); // the deck count is locked for the game
    s = must(act(s, ann, { t: 'settings', speed: 'verySlow' }, driven.now + 1)).state;
    s = must(act(s, ann, { t: 'nextRound' }, driven.now + 2)).state;
    expect(s.dealTickAt).toBe(driven.now + 2 + 1500);
    const dealt = tick(s, at(driven.now + 2 + 1500 * 26));
    expect(dealt.state.round!.phase).toBe('declaring');
    expect(dealt.state.declareEndsAt).toBe(driven.now + 2 + 1500 * 26 + 20_000);
  });

  it('nextWake follows the round', () => {
    const { state: s, conns } = startedFast();
    expect(nextWake(s)).toBe(s.dealTickAt);
    const declaring = tick(s, at(DEAL_DONE)).state;
    expect(nextWake(declaring)).toBe(declaring.declareEndsAt);
    const playing = playUntil(declaring, conns, seeded(2), (x) => x.round!.phase === 'playing').state;
    expect(nextWake(playing)).toBeNull();
  });
});

describe('review probes', () => {
  // Four players (Ann hosts) started at T0 with this shuffle seed and speed.
  function startedWith(seed: number, speed: 'fast' | 'normal' = 'fast') {
    let { state: s, conns } = lobbyOf(['Ann', 'Bo', 'Cy', 'Di']);
    if (speed !== 'normal') s = must(act(s, conns[0], { t: 'settings', speed })).state;
    s = must(applyIntent(s, conns[0], { t: 'start' }, env(T0, [], seed))).state;
    return { state: s, conns };
  }

  // The first seed for which `found` returns something.
  function search<T>(found: (seed: number) => T | null): T {
    for (let seed = 1; seed < 500; seed++) {
      const r = found(seed);
      if (r !== null) return r;
    }
    throw new Error('no seed found');
  }

  const idsOfKind = (hand: readonly CardId[], kind: number) => hand.filter((id) => kindOf(id) === kind);

  // A finished first round, then the second round dealt to its end (normal speed).
  function roundTwo(seed: number) {
    const { state: s0, conns } = startedWith(seed, 'normal');
    const d = playRound(s0, conns, seeded(seed));
    expect(d.state.phase).toBe('roundEnd');
    const result = d.state.round!.result!;
    const now = d.now + 100;
    let s = must(applyIntent(d.state, conns[0], { t: 'nextRound' }, env(now, [], seed + 1000))).state;
    const dealDone = now + SPEEDS.normal.tickMs * s.round!.math.hand;
    s = tick(s, at(dealDone)).state;
    expect(s.round!.phase).toBe('declaring');
    return { state: s, conns, result, dealDone };
  }

  it('rules 5.1 / 6.3: in a later round a declaration by another player sets the trump but not the dealer', () => {
    const found = search((seed) => {
      const r = roundTwo(seed);
      const round = r.state.round!;
      const dealer = round.dealer!;
      for (let who = 0; who < 4; who++) {
        if (who === dealer) continue;
        const options = declareOptions(null, who, round.hands[who], round.level);
        if (options.length > 0) return { ...r, who, cards: idsOfKind(round.hands[who], options[0].kind).slice(0, options[0].count) };
      }
      return null;
    });
    const { state: s, conns, result, dealDone, who, cards } = found;
    expect(s.round!.dealer).toBe(result.nextDealer);
    expect(s.round!.level).toBe(s.players[result.nextDealer].level); // 5.1: the dealer's current level
    const declared = must(act(s, connAt(s, conns, who), { t: 'declare', cards }, dealDone + 500));
    expect(declared.state.declareEndsAt).toBe(dealDone + 500 + SPEEDS.normal.windowMs);
    const closed = tick(declared.state, at(dealDone + 500 + SPEEDS.normal.windowMs));
    expect(closed.state.round!.phase).toBe('burying');
    expect(closed.state.round!.dealer).toBe(result.nextDealer);
    expect(closed.state.round!.trump).toBe(suitOfKind(kindOf(cards[0])) ?? 'NT');
    expect(closed.events).toEqual([
      { type: 'trumpFixed', trump: suitOfKind(kindOf(cards[0])) ?? 'NT', dealer: result.nextDealer, flipped: false },
    ]);
  });

  it('rules 6.4: in a later round where nobody declares, the kitty is turned up and the dealer stays', () => {
    const { state: s0, conns, result, dealDone } = roundTwo(4);
    let s = s0;
    for (let who = 0; who < 4; who++) s = must(act(s, connAt(s, conns, who), { t: 'pass' }, dealDone + 100 + who)).state;
    expect(s.round!.phase).toBe('burying');
    expect(s.round!.dealer).toBe(result.nextDealer);
    expect(s.round!.kittyRevealed.length).toBeGreaterThan(0);
    expect(s.declareEndsAt).toBeNull();
  });

  it('rules 6.3: reinforcing restarts the declaration timer', () => {
    const found = search((seed) => {
      const { state, conns } = startedWith(seed);
      const s = tick(state, at(DEAL_DONE)).state;
      for (let who = 0; who < 4; who++) {
        const hand = s.round!.hands[who];
        for (let kind = 0; kind < 52; kind++) {
          if (rankOfKind(kind) !== 2) continue;
          const ids = idsOfKind(hand, kind);
          if (ids.length >= 2) return { s, conns, who, ids };
        }
      }
      return null;
    });
    const { s: s0, conns, who, ids } = found;
    const conn = connAt(s0, conns, who);
    let s = must(act(s0, conn, { t: 'declare', cards: ids.slice(0, 1) }, DEAL_DONE + 1000)).state;
    expect(s.declareEndsAt).toBe(DEAL_DONE + 7000);
    s = must(act(s, conn, { t: 'declare', cards: ids.slice(0, 2) }, DEAL_DONE + 3000)).state;
    expect(s.declareEndsAt).toBe(DEAL_DONE + 9000);
    expect(tick(s, at(DEAL_DONE + 8999)).changed).toBe(false);
    const closed = tick(s, at(DEAL_DONE + 9000)).state;
    expect(closed.round!).toMatchObject({ phase: 'burying', dealer: who });
  });

  it('rules 6.3: an override clears every pass and restarts the timer; the window then needs every pass again', () => {
    const found = search((seed) => {
      const { state, conns } = startedWith(seed);
      const s = tick(state, at(DEAL_DONE)).state;
      const r = s.round!;
      const a = r.hands.findIndex((h) => levelCard(h, 2) !== undefined);
      if (a < 0) return null;
      const single = levelCard(r.hands[a], 2)!;
      const standing = { seat: a, kind: kindOf(single), count: 1 };
      for (let b = 0; b < 4; b++) {
        if (b === a) continue;
        const options = declareOptions(standing, b, r.hands[b], r.level);
        if (options.length > 0) return { s, conns, a, b, single, over: idsOfKind(r.hands[b], options[0].kind).slice(0, options[0].count) };
      }
      return null;
    });
    const { s: s0, conns, a, b, single, over } = found;
    let s = must(act(s0, connAt(s0, conns, a), { t: 'declare', cards: [single] }, DEAL_DONE + 1000)).state;
    const others = [0, 1, 2, 3].filter((x) => x !== b);
    for (const x of others) s = must(act(s, connAt(s, conns, x), { t: 'pass' }, DEAL_DONE + 1500)).state;
    expect(s.round!.phase).toBe('declaring');
    s = must(act(s, connAt(s, conns, b), { t: 'declare', cards: over }, DEAL_DONE + 2000)).state;
    expect(s.round!.passed).toEqual([false, false, false, false]);
    expect(s.declareEndsAt).toBe(DEAL_DONE + 8000);
    for (const x of others) s = must(act(s, connAt(s, conns, x), { t: 'pass' }, DEAL_DONE + 2500)).state;
    expect(s.round!.phase).toBe('declaring');
    s = must(act(s, connAt(s, conns, b), { t: 'pass' }, DEAL_DONE + 2600)).state;
    expect(s.round!).toMatchObject({ phase: 'burying', dealer: b });
    expect(s.declareEndsAt).toBeNull();
  });

  it('rules 5.1: a first round with no declaration is dealt by whoever now sits in seat 1 after a reorder', () => {
    let { state: s, conns } = lobbyOf(['Ann', 'Bo', 'Cy', 'Di']);
    s = must(act(s, conns[0], { t: 'reorder', order: ['p3', 'p1', 'p4', 'p2'] })).state;
    s = must(act(s, conns[0], { t: 'start' })).state;
    s = tick(s, at(T0 + 500 * 26)).state;
    for (let who = 0; who < 4; who++) s = must(act(s, connAt(s, conns, who), { t: 'pass' })).state;
    expect(s.round!.dealer).toBe(0);
    expect(s.players[0].id).toBe('p3');
    expect(s.round!.hands[0]).toHaveLength(26 + 4); // the dealer took the kitty
  });

  it('a pass sent twice (a double tap) changes nothing the second time', () => {
    const { state: s0, conns } = declaringFast();
    const conn = connAt(s0, conns, 1);
    const first = must(act(s0, conn, { t: 'pass' }, DEAL_DONE + 100));
    expect(first.changed).toBe(true);
    const second = act(first.state, conn, { t: 'pass' }, DEAL_DONE + 200);
    expect(second.changed).toBe(false);
    expect(second.state).toBe(first.state);
    expect(second.events).toEqual([]);
  });

  it('every other repeated intent is refused or a no-op, never a second change', () => {
    const { state: s0, conns } = startedWith(7, 'normal');
    let s = playUntil(s0, conns, seeded(7), (x) => x.round!.phase === 'burying').state;
    const dealer = s.round!.dealer!;
    const dc = connAt(s, conns, dealer);
    const buryCards = s.round!.hands[dealer].slice(0, s.round!.math.kitty);
    const buried = must(act(s, dc, { t: 'bury', cards: buryCards }));
    expectRefused(buried.state, dc, { t: 'bury', cards: buryCards }, 'wrong-phase');
    s = buried.state;
    const calls = [{ kind: 12, together: 1, occurrence: 1 as const }];
    const called = must(act(s, dc, { t: 'call', calls }));
    expectRefused(called.state, dc, { t: 'call', calls }, 'wrong-phase');
  });

  it('a declaration that arrives after the deadline is refused once the clock has run', () => {
    const { state: s0, conns } = declaringFast();
    const s = tick(s0, at(s0.declareEndsAt!)).state;
    const who = s.round!.hands.findIndex((h) => levelCard(h, 2) !== undefined);
    expectRefused(s, connAt(s, conns, who), { t: 'declare', cards: [levelCard(s.round!.hands[who], 2)!] }, 'wrong-phase');
  });

  it('a tick changes nothing while burying, calling or playing', () => {
    const { state: s0, conns } = startedWith(3, 'normal');
    const r = seeded(3);
    for (const phase of ['burying', 'calling', 'playing'] as const) {
      const s = playUntil(s0, conns, r, (x) => x.round!.phase === phase).state;
      const t = tick(s, at(10 ** 12));
      expect(t.changed).toBe(false);
      expect(t.state).toBe(s);
      expect(nextWake(s)).toBeNull();
    }
  });

  it('claims work in every phase: lobby, round, roundEnd and gameOver', () => {
    let { state: s, conns } = lobbyOf(['Ann', 'Bo', 'Cy', 'Di']);
    s = must(act(s, conns[0], { t: 'start' })).state;
    const d = playRound(s, conns, seeded(5));
    s = d.state;
    expect(s.phase).toBe('roundEnd');
    const inRoundEnd = must(act(s, hello(s, 'phone2'), { t: 'claim', playerId: 'p2' }, d.now + 1));
    expect(inRoundEnd.conn.playerId).toBe('p2');
    const over = { ...s, phase: 'gameOver' as const, winners: [0] };
    const inGameOver = must(act(over, hello(over, 'phone3'), { t: 'claim', playerId: 'p3' }, d.now + 2));
    expect(inGameOver.conn.playerId).toBe('p3');
    expect(inGameOver.state.players[2].tokens).toEqual([tokenOf('Cy'), 'phone3']);
  });

  it('names that differ only in case or spaces cannot both join', () => {
    let s = newRoom();
    s = seat(s, 'Wei  Li', 'a').state;
    expect(s.players[0].name).toBe('Wei Li');
    expect(joinAs(s, ' wei li ', 'b').error).toBe('name-taken');
    expect(joinAs(s, 'WEI\tLI', 'c').error).toBe('name-taken');
  });

  it('names that look the same cannot both join: an invisible joiner or tag character does not make a new name', () => {
    // names.ts removes invisible format characters "that could make one name look like another"
    // (zero-width space, word joiner, …), but keeps the zero-width joiner and tag characters
    // anywhere, where after a letter they show nothing either (design 7.1: names are unique).
    let s = newRoom();
    s = seat(s, 'Wei', 'a').state;
    expect(joinAs(s, 'Wei\u200D', 'b').error).toBe('name-taken');
    expect(joinAs(s, 'Wei\u{E0061}', 'c').error).toBe('name-taken');
    // The 16-code-point cut can leave a joiner dangling at the end of a name.
    s = seat(s, 'x'.repeat(14) + '👩', 'd').state;
    expect(joinAs(s, 'x'.repeat(14) + '👩\u200D👩', 'e').error).toBe('name-taken');
  });

  it('sixteen players: the deck choices, auto decks and the deal', () => {
    const names = Array.from({ length: 16 }, (_, i) => `P${i + 1}`);
    let { state: s, conns } = lobbyOf(names);
    const host = conns[0];
    s = must(act(s, host, { t: 'settings', decks: 10 })).state; // 32 cards each
    expectRefused(s, host, { t: 'settings', decks: 11 }, 'bad-setting'); // 36 cards each
    s = must(act(s, host, { t: 'settings', decks: 'auto', speed: 'fast' })).state;
    s = must(act(s, host, { t: 'start' })).state;
    expect(s.decks).toBe(8);
    expect(s.round!.math).toMatchObject({ players: 16, decks: 8, hand: 26, kitty: 16, friends: 7, threshold: 320 });
    const dealt = tick(s, at(T0 + 250 * 26));
    expect(dealt.state.round!.hands.every((h) => h.length === 26)).toBe(true);
    expect(dealt.state.round!.phase).toBe('declaring');
    expect(dealt.state.declareEndsAt).toBe(T0 + 250 * 26 + 6000);
  });

  it('no event ever carries a token', () => {
    const tokens: string[] = [];
    let s = newRoom();
    const conns: Conn[] = [];
    const events: unknown[] = [];
    for (const name of ['Ann', 'Bo', 'Cy', 'Di', 'Ed']) {
      tokens.push(tokenOf(name));
      const c = hello(s, tokenOf(name));
      const o = must(act(s, c, { t: 'join', name }));
      events.push(...o.events);
      s = o.state;
      conns.push(o.conn);
    }
    const left = must(act(s, conns[4], { t: 'leave' }));
    events.push(...left.events);
    s = left.state;
    const claimed = must(act(s, hello(s, 'secret-laptop'), { t: 'claim', playerId: 'p2' }));
    tokens.push('secret-laptop');
    events.push(...claimed.events);
    s = claimed.state;
    const started = must(act(s, conns[0], { t: 'start' }));
    events.push(...started.events);
    const d = playRound(started.state, conns.slice(0, 4), seeded(8));
    events.push(...d.events);
    const text = JSON.stringify(events);
    for (const token of tokens) expect(text).not.toContain(token);
    expect(JSON.stringify(s.notices)).not.toContain('secret-laptop');
  });

  // Round 2 probes.

  // The next dealer by rules 11.4: the first seat after the dealer, in play
  // order (wrapping), on the winning side; the dealer when they won alone.
  const nextDealerByRule = (dealer: number, winners: readonly number[], n: number) => {
    for (let i = 1; i <= n; i++) if (winners.includes((dealer + i) % n)) return (dealer + i) % n;
    return dealer;
  };

  it('rules 4, 5.1, 11.3, 11.4, 12: a whole 5-player 3-deck game through the room, from the first deal to passing A', () => {
    let { state: s, conns } = lobbyOf(['Ann', 'Bo', 'Cy', 'Di', 'Ed']);
    s = must(act(s, conns[0], { t: 'settings', decks: 3 })).state;
    s = must(act(s, conns[0], { t: 'start' })).state;
    const r = seeded(31);
    let now = T0;
    for (let round = 1; ; round++) {
      expect(round).toBeLessThan(300);
      expect(s.roundNumber).toBe(round);
      const before = s.players.map((p) => p.level);
      const dealer0 = s.round!.dealer;
      expect(s.round!.levels).toEqual(before);
      expect(s.round!.firstRound).toBe(round === 1);
      // 5.1: level 2 in the first round, the known dealer's current level later.
      expect(s.round!.level).toBe(dealer0 === null ? 2 : before[dealer0]);
      const d = playRound(s, conns, r, { now });
      s = d.state;
      now = d.now;
      const res = s.round!.result!;
      if (dealer0 !== null) expect(s.round!.dealer).toBe(dealer0); // 5.1: the trump does not change the dealer
      const dealer = s.round!.dealer!;
      // 11.3: every winner moves up by the gain, capped at A in the stored level; nobody else moves.
      expect(s.players.map((p) => p.level)).toEqual(before.map((lv, seat) => (res.winningSeats.includes(seat) ? Math.min(14, lv + res.gain) : lv)));
      // 4 and 12: a winner whose gain takes them past A wins the game.
      const passed = res.winningSeats.filter((seat) => before[seat] + res.gain > 14);
      expect(res.passedA).toEqual(passed);
      if (passed.length > 0) {
        expect(s.phase).toBe('gameOver');
        expect(s.winners).toEqual(passed);
        expect(nextWake(s)).toBeNull();
        expect(round).toBeGreaterThan(4); // a real game: nobody climbs from 2 past A in a handful of rounds
        break;
      }
      expect(s.phase).toBe('roundEnd');
      expect(s.winners).toBeNull();
      // 11.4, then the next round is dealt by that player at their new level.
      const next = nextDealerByRule(dealer, res.winningSeats, 5);
      expect(res.nextDealer).toBe(next);
      now += 1000;
      s = must(applyIntent(s, conns[0], { t: 'nextRound' }, env(now, [], 500 + round))).state;
      expect(s.round!.dealer).toBe(next);
      expect(s.round!.level).toBe(s.players[next].level);
    }
  });

  it('rules 5.1: a later round\'s level rank is the dealer\'s own level, not seat 1\'s, with mixed levels up to A', () => {
    let { state: s, conns } = lobbyOf(['Ann', 'Bo', 'Cy', 'Di']);
    s = must(act(s, conns[0], { t: 'start' })).state;
    const d = playRound(s, conns, seeded(5));
    s = d.state;
    expect(s.phase).toBe('roundEnd');
    const dealer = s.round!.result!.nextDealer;
    // Give every seat a different level; the next dealer is at A.
    const mixed = [3, 7, 11, 13].map((lv, seat) => (seat === dealer ? 14 : lv));
    s = { ...s, players: s.players.map((p, seat) => ({ ...p, level: mixed[seat] })) };
    s = must(act(s, conns[0], { t: 'nextRound' }, d.now + 10)).state;
    expect(s.round!).toMatchObject({ dealer, level: 14, levels: mixed, firstRound: false });
    const second = playRound(s, conns, seeded(55), { now: d.now + 10 });
    const res = second.state.round!.result!;
    expect(second.state.round!.dealer).toBe(dealer);
    expect(second.state.players.map((p) => p.level)).toEqual(res.levelsAfter);
    expect(res.levelsAfter).toEqual(mixed.map((lv, seat) => (res.winningSeats.includes(seat) ? Math.min(14, lv + res.gain) : lv)));
  });

  it('rules 12: several players passing A in one round share the win', () => {
    const found = search((seed) => {
      let { state: s, conns } = lobbyOf(['Ann', 'Bo', 'Cy', 'Di', 'Ed', 'Fay']);
      s = must(applyIntent(s, conns[0], { t: 'start' }, env(T0, [], seed))).state;
      const d = playRound(s, conns, seeded(seed));
      s = { ...d.state, players: d.state.players.map((p) => ({ ...p, level: 14 })) };
      s = must(applyIntent(s, conns[0], { t: 'nextRound' }, env(d.now + 10, [], seed + 7))).state;
      const end = playRound(s, conns, seeded(seed + 1), { now: d.now + 10 });
      return end.state.phase === 'gameOver' && end.state.winners!.length >= 2 ? end : null;
    });
    const res = found.state.round!.result!;
    expect(found.state.winners).toEqual(res.winningSeats); // everyone was at A, so every winner passed it
    expect(found.events.at(-1)).toEqual({ type: 'gameOver', winners: res.winningSeats });
  });

  it('13 players with 6 decks: a round played through the room ends with levels applied and the next dealer set', () => {
    const names = Array.from({ length: 13 }, (_, i) => `P${i + 1}`);
    let { state: s, conns } = lobbyOf(names);
    s = must(act(s, conns[0], { t: 'start' })).state;
    expect(s.decks).toBe(6);
    expect(s.round!.math).toMatchObject({ players: 13, decks: 6, kitty: 25, hand: 23, friends: 5 });
    const d = playRound(s, conns, seeded(17));
    s = d.state;
    expect(['roundEnd', 'gameOver']).toContain(s.phase);
    const res = s.round!.result!;
    expect(s.players.map((p) => p.level)).toEqual(res.levelsAfter);
    expect(res.nextDealer).toBe(nextDealerByRule(s.round!.dealer!, res.winningSeats, 13));
    s = must(act(s, conns[0], { t: 'nextRound' }, d.now + 10)).state;
    expect(s.round!).toMatchObject({ dealer: res.nextDealer, level: res.levelsAfter[res.nextDealer] });
  });

  it('rules 13: no event in a whole round carries a card id or anything private', () => {
    let { state: s, conns } = lobbyOf(['Ann', 'Bo', 'Cy', 'Di', 'Ed']);
    s = must(act(s, conns[0], { t: 'start' })).state;
    const d = playRound(s, conns, seeded(23));
    const allowed = new Set(['type', 'seat', 'kind', 'count', 'trump', 'dealer', 'flipped', 'beatenBy', 'call', 'points', 'playerId', 'winners']);
    for (const e of d.events) for (const key of Object.keys(e)) expect(allowed).toContain(key);
    expect(d.events.some((e) => e.type === 'buried')).toBe(true);
  });

  it('newGame reopens a working lobby: people can join, leave and change the deck count again', () => {
    let { state: s, conns } = lobbyOf(['Ann', 'Bo', 'Cy', 'Di']);
    s = must(act(s, conns[0], { t: 'start' })).state;
    const d = playRound(s, conns, seeded(5));
    s = { ...d.state, phase: 'gameOver' as const, winners: [0] };
    s = must(act(s, conns[0], { t: 'newGame' }, d.now + 1)).state;
    s = seat(s, 'Ed', 'te').state;
    expect(s.players).toHaveLength(5);
    s = must(act(s, conns[0], { t: 'settings', decks: 3 })).state;
    s = must(act(s, conns[3], { t: 'leave' })).state;
    expect(s.settings.decks).toBe('auto');
    s = must(act(s, conns[0], { t: 'start' }, d.now + 2)).state;
    expect(s.round!).toMatchObject({ firstRound: true, dealer: null, level: 2, levels: [2, 2, 2, 2] });
  });
});

// ---------------------------------------------------------------------------
// Plan Task 20b part D: the pure function is safe on its own.

describe('room hardening', () => {
  it('a declaration or a pass sent at or after the window\'s deadline, with no tick first, is refused and changes nothing', () => {
    const { state: s, conns } = declaringFast();
    const deadline = s.declareEndsAt!;
    expect(s.round!.phase).toBe('declaring');
    const who = s.round!.hands.findIndex((h) => levelCard(h, 2) !== undefined);
    expect(who).toBeGreaterThanOrEqual(0);
    const declare: Intent = { t: 'declare', cards: [levelCard(s.round!.hands[who], 2)!] };
    for (const now of [deadline, deadline + 1, deadline + 60_000]) {
      expectRefused(s, connAt(s, conns, who), declare, 'wrong-phase', now);
      for (let seatIndex = 0; seatIndex < 4; seatIndex++) expectRefused(s, connAt(s, conns, seatIndex), { t: 'pass' }, 'wrong-phase', now);
    }
    // A seat that already passed, passing again after the deadline: refused as well.
    const passed = must(act(s, connAt(s, conns, 1), { t: 'pass' }, deadline - 1)).state;
    expectRefused(passed, connAt(passed, conns, 1), { t: 'pass' }, 'wrong-phase', deadline);
    // A moment before the deadline both are still accepted.
    expect(must(act(s, connAt(s, conns, who), declare, deadline - 1)).changed).toBe(true);
    expect(must(act(s, connAt(s, conns, 2), { t: 'pass' }, deadline - 1)).changed).toBe(true);
    // The tick then closes the window as usual.
    expect(tick(s, at(deadline)).state.round!.phase).toBe('burying');
  });

  it('a declaration during the deal is not held to a deadline (there is none yet)', () => {
    const { state: s0, conns } = startedFast();
    let s = s0;
    let now = T0;
    for (let i = 0; i < 26 && s.round!.phase === 'dealing'; i++) {
      now = s.dealTickAt!;
      s = tick(s, at(now)).state;
      const who = s.round!.hands.findIndex((h) => levelCard(h, 2) !== undefined);
      if (s.round!.phase === 'dealing' && who >= 0) {
        expect(s.declareEndsAt).toBeNull();
        const o = must(act(s, connAt(s, conns, who), { t: 'declare', cards: [levelCard(s.round!.hands[who], 2)!] }, now + 10 ** 9));
        expect(o.changed).toBe(true);
        return;
      }
    }
    throw new Error('nobody held a level card during the deal');
  });

  it('start deals from env.rng: the same numbers give the same deal, other numbers another', () => {
    const startWith = (rng: () => number) => {
      const { state, conns } = lobbyOf(['Ann', 'Bo', 'Cy', 'Di']);
      return applyIntent(state, conns[0], { t: 'start' }, { ...env(T0), rng }).state.round!;
    };
    const a = startWith(seeded(11));
    const b = startWith(seeded(11));
    const other = startWith(seeded(12));
    expect(a.stock).toEqual(b.stock);
    expect(a.kitty).toEqual(b.kitty);
    expect(other.stock).not.toEqual(a.stock);
    // Every card is dealt or set aside, once.
    expect([...a.stock, ...a.kitty].sort((x, y) => x - y)).toEqual(buildDeck(2));
  });

  it('nextRound deals from env.rng too, and two rounds of one game (one stream of numbers, as on the server) do not deal the same hands', () => {
    let { state: s, conns } = lobbyOf(['Ann', 'Bo', 'Cy', 'Di']);
    s = must(act(s, conns[0], { t: 'settings', speed: 'fast' })).state;
    // One generator for the whole game, as the Durable Object draws from crypto.
    const stream = seeded(77);
    s = applyIntent(s, conns[0], { t: 'start' }, { ...env(T0), rng: stream }).state;
    const first = s.round!;
    const ended = playRound(s, conns, seeded(5));
    expect(ended.state.phase).toBe('roundEnd');
    const nextWith = (rng: () => number) => applyIntent(ended.state, conns[0], { t: 'nextRound' }, { ...env(ended.now + 10), rng }).state.round!;
    const second = nextWith(stream);
    expect(second.stock).not.toEqual(first.stock);
    for (let seatIndex = 0; seatIndex < 4; seatIndex++) {
      const dealtTo = (r: typeof first) => r.stock.filter((_, i) => i % 4 === seatIndex).sort((x, y) => x - y);
      expect(dealtTo(second)).not.toEqual(dealtTo(first));
    }
    // The same numbers give the same next deal; other numbers another.
    expect(nextWith(seeded(5)).stock).toEqual(nextWith(seeded(5)).stock);
    expect(nextWith(seeded(6)).stock).not.toEqual(nextWith(seeded(5)).stock);
  });
});

// ---------------------------------------------------------------------------
// Plan Task 22a: one connection cannot grow a room without bound, and a room
// nobody sits in does not stay for a month.

describe('server limits', () => {
  // Fixed-width device tokens, so every claim adds the same number of bytes.
  const device = (i: number) => `device-${String(i).padStart(3, '0')}`;
  const OTHERS_ONLINE = ['p1', 'p3', 'p4']; // Bo (p2) is offline

  // Four players, started; then `claims` times: hello with a fresh token, and
  // claim Bo's seat. One connection, as an attacker's socket would do it.
  function claimedOver(claims: number) {
    let { state: s, conns } = lobbyOf(['Ann', 'Bo', 'Cy', 'Di']);
    // A few changes first, so that seq (kept in the notices too) has two
    // digits throughout and only the tokens can change the state's size.
    for (const speed of ['fast', 'normal', 'fast', 'normal', 'fast', 'normal'] as const) s = must(act(s, conns[0], { t: 'settings', speed })).state;
    s = must(act(s, conns[0], { t: 'start' })).state;
    expect(s.seq).toBeGreaterThanOrEqual(10);
    const sizes: number[] = [];
    let conn: Conn = NO_CONN;
    for (let i = 1; i <= claims; i++) {
      const now = T0 + 1000 + i;
      conn = applyIntent(s, conn, { t: 'hello', token: device(i), build: 'test' }, env(now, OTHERS_ONLINE)).conn;
      expect(conn.playerId).toBeNull();
      const o = must(act(s, conn, { t: 'claim', playerId: 'p2' }, now, OTHERS_ONLINE));
      expect(o.changed).toBe(true);
      expect(o.conn).toEqual({ token: device(i), playerId: 'p2' });
      expect(o.events).toEqual([{ type: 'claimed', playerId: 'p2' }]);
      s = o.state;
      conn = o.conn;
      sizes.push(JSON.stringify(s).length);
    }
    return { state: s, conns, sizes };
  }

  it('the numbers are the ones the design gives', () => {
    expect(SEAT_TOKENS_MAX).toBe(8);
    expect(EMPTY_ROOM_TTL_MS).toBe(60 * 60_000);
    expect(roomIndex.SEAT_TOKENS_MAX).toBe(SEAT_TOKENS_MAX);
    expect(roomIndex.EMPTY_ROOM_TTL_MS).toBe(EMPTY_ROOM_TTL_MS);
    expect(roomIndex.expiresAt).toBe(expiresAt);
  });

  it('twenty claims of one offline seat leave SEAT_TOKENS_MAX tokens: the seat\'s first, and the newest seven', () => {
    const { state: s, sizes } = claimedOver(20);
    const tokens = s.players[1].tokens;
    expect(tokens).toHaveLength(SEAT_TOKENS_MAX);
    expect(tokens[0]).toBe(tokenOf('Bo'));
    expect(tokens.at(-1)).toBe(device(20));
    expect(tokens).toEqual([tokenOf('Bo'), ...Array.from({ length: SEAT_TOKENS_MAX - 1 }, (_, i) => device(20 - (SEAT_TOKENS_MAX - 2) + i))]);
    // The other seats are untouched.
    expect(s.players.filter((_, seatIndex) => seatIndex !== 1).map((p) => p.tokens)).toEqual([[tokenOf('Ann')], [tokenOf('Cy')], [tokenOf('Di')]]);
    // The original device still maps to the seat.
    expect(hello(s, tokenOf('Bo')).playerId).toBe('p2');
    expect(hello(s, device(20)).playerId).toBe('p2');
    // The state stops growing once the seat is full: no longer after claim 20 than after claim 8.
    expect(sizes[19]).toBeLessThanOrEqual(sizes[7]);
    for (let i = 8; i < 20; i++) expect(sizes[i]).toBeLessThanOrEqual(sizes[7]);
    expectPlain(s);
  });

  it('up to SEAT_TOKENS_MAX tokens nothing is dropped', () => {
    const { state: s } = claimedOver(SEAT_TOKENS_MAX - 1);
    expect(s.players[1].tokens).toEqual([tokenOf('Bo'), ...Array.from({ length: SEAT_TOKENS_MAX - 1 }, (_, i) => device(i + 1))]);
    const once = claimedOver(SEAT_TOKENS_MAX).state.players[1].tokens;
    expect(once).toHaveLength(SEAT_TOKENS_MAX);
    // The first claim's device is the one dropped, not the seat's own.
    expect(once).toEqual([tokenOf('Bo'), ...Array.from({ length: SEAT_TOKENS_MAX - 1 }, (_, i) => device(i + 2))]);
  });

  it('a dropped device is simply unseated, and can claim the seat again', () => {
    const { state: s0 } = claimedOver(20);
    const dropped = hello(s0, device(1));
    expect(dropped).toEqual({ token: device(1), playerId: null });
    // Its seat's actions are refused: it holds no seat any more.
    expectRefused(s0, dropped, { t: 'pass' }, 'not-seated', T0 + 5000, OTHERS_ONLINE);
    const again = must(act(s0, dropped, { t: 'claim', playerId: 'p2' }, T0 + 5000, OTHERS_ONLINE));
    expect(again.conn).toEqual({ token: device(1), playerId: 'p2' });
    const tokens = again.state.players[1].tokens;
    expect(tokens).toHaveLength(SEAT_TOKENS_MAX);
    expect(tokens[0]).toBe(tokenOf('Bo'));
    expect(tokens.at(-1)).toBe(device(1));
    expect(tokens).not.toContain(device(14));
  });

  it('the cap holds in the lobby too, and for the host\'s seat', () => {
    let { state: s } = lobbyOf(['Ann', 'Bo', 'Cy', 'Di']);
    let conn: Conn = NO_CONN;
    for (let i = 1; i <= 12; i++) {
      conn = applyIntent(s, conn, { t: 'hello', token: device(i), build: 'test' }, env(T0 + i, ['p2', 'p3', 'p4'])).conn;
      const o = must(act(s, conn, { t: 'claim', playerId: 'p1' }, T0 + i, ['p2', 'p3', 'p4']));
      s = o.state;
      conn = o.conn;
    }
    expect(s.phase).toBe('lobby');
    expect(s.players[0].tokens).toHaveLength(SEAT_TOKENS_MAX);
    expect(s.players[0].tokens[0]).toBe(tokenOf('Ann'));
    expect(s.hostId).toBe('p1');
    // The newest device has the host's powers.
    expect(must(act(s, conn, { t: 'settings', speed: 'slow' }, T0 + 100)).state.settings.speed).toBe('slow');
  });

  it('expiresAt: an empty room an hour after its last change, a room with players thirty days after', () => {
    const empty = createRoom('7KQ4', 5000);
    expect(expiresAt(empty)).toBe(5000 + EMPTY_ROOM_TTL_MS);

    const { state: lobby, conns } = lobbyOf(['Ann'], 7000);
    expect(lobby.players).toHaveLength(1);
    expect(expiresAt(lobby)).toBe(lobby.lastActiveAt + ROOM_TTL_MS);

    // The last player leaving makes it empty again, from the time they left.
    const left = must(act(lobby, conns[0], { t: 'leave' }, 9000)).state;
    expect(left.players).toEqual([]);
    expect(expiresAt(left)).toBe(9000 + EMPTY_ROOM_TTL_MS);

    const { state: started } = startedFast();
    expect(started.phase).toBe('round');
    expect(expiresAt(started)).toBe(started.lastActiveAt + ROOM_TTL_MS);
    // Every change moves it on.
    const dealt = tick(started, at(started.dealTickAt!)).state;
    expect(expiresAt(dealt)).toBe(started.dealTickAt! + ROOM_TTL_MS);
  });
});

describe('review probes', () => {
  // Task 22a: the seat-token cap and the empty-room expiry.

  it('22a: a seat saved before the cap with more than SEAT_TOKENS_MAX tokens is cut to the first and the newest seven on its next claim', () => {
    const { state: lobby } = lobbyOf(['Ann', 'Bo', 'Cy', 'Di']);
    const old = Array.from({ length: 20 }, (_, i) => `old-device-${String(i).padStart(2, '0')}`);
    const s: RoomState = JSON.parse(JSON.stringify(lobby));
    s.players[1].tokens = [tokenOf('Bo'), ...old];
    const conn = hello(s, 'brand-new-device-1', T0 + 10);
    expect(conn.playerId).toBeNull();
    const o = must(act(s, conn, { t: 'claim', playerId: 'p2' }, T0 + 10, ['p1', 'p3', 'p4']));
    expect(o.state.players[1].tokens).toEqual([tokenOf('Bo'), ...old.slice(-(SEAT_TOKENS_MAX - 2)), 'brand-new-device-1']);
    expect(hello(o.state, tokenOf('Bo')).playerId).toBe('p2');
    expect(hello(o.state, old[0]).playerId).toBeNull();
  });

  it('22a: a claim that drops a device does not touch the state it was given', () => {
    let { state: s } = lobbyOf(['Ann', 'Bo', 'Cy', 'Di']);
    for (let i = 0; i < SEAT_TOKENS_MAX - 1; i++) {
      s = must(act(s, hello(s, `dev-${i}-xxxxxxxx`), { t: 'claim', playerId: 'p2' }, T0 + i, ['p1', 'p3', 'p4'])).state;
    }
    expect(s.players[1].tokens).toHaveLength(SEAT_TOKENS_MAX);
    const snapshot = JSON.parse(JSON.stringify(s));
    const tokensBefore = s.players[1].tokens;
    const o = must(act(s, hello(s, 'one-more-device-x'), { t: 'claim', playerId: 'p2' }, T0 + 100, ['p1', 'p3', 'p4']));
    expect(s).toStrictEqual(snapshot);
    expect(s.players[1].tokens).toBe(tokensBefore);
    expect(o.state.players[1].tokens).toHaveLength(SEAT_TOKENS_MAX);
    expect(o.state.players[1].tokens).not.toBe(tokensBefore);
    expectPlain(o.state);
  });

  it('22a: an online seat still cannot be claimed, however many devices it has', () => {
    const { state: s } = claimedTo(SEAT_TOKENS_MAX);
    expectRefused(s, hello(s, 'intruder-device'), { t: 'claim', playerId: 'p2' }, 'seat-online', T0 + 500, ['p1', 'p2', 'p3', 'p4']);
  });

  it('22a: expiresAt for a finished game with players is thirty days, and a hello never moves it', () => {
    const { state: started } = startedFast();
    const over: RoomState = { ...JSON.parse(JSON.stringify(started)), phase: 'gameOver', round: null, winners: [0, 2], dealTickAt: null, declareEndsAt: null };
    expect(expiresAt(over)).toBe(over.lastActiveAt + ROOM_TTL_MS);
    const empty = createRoom('7KQ4', 5000);
    const o = applyIntent(empty, NO_CONN, { t: 'hello', token: 'visitor-token-1', build: 'test' }, env(9_999_999));
    expect(o.changed).toBe(false);
    expect(expiresAt(o.state)).toBe(5000 + EMPTY_ROOM_TTL_MS);
  });

  // Claims of Bo's offline seat by `n - 1` fresh devices: the seat then holds n tokens.
  function claimedTo(n: number) {
    let { state: s } = lobbyOf(['Ann', 'Bo', 'Cy', 'Di']);
    for (let i = 1; i < n; i++) s = must(act(s, hello(s, `claim-dev-${i}`), { t: 'claim', playerId: 'p2' }, T0 + i, ['p1', 'p3', 'p4'])).state;
    return { state: s };
  }
});
