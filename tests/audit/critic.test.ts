// Critic probes: behaviours the audit's critic found no test pinning down.
// Both were settled by plan Task 20b part D; these keep the audit's scenarios.
import { describe, expect, it } from 'vitest';
import { kindOf, rankOfKind } from '../../src/engine/index';
import { applyIntent, tick } from '../../src/room/room';
import { SPEEDS } from '../../src/room/presets';
import { T0, act, connAt, env, lobbyOf, must, playRound, seeded } from '../room/helpers';

describe('critic probes', () => {
  it('§6.3: a declaration sent after the window deadline is refused by the room even when no tick() ran first; the deadline then closes the window as if it had not been sent', () => {
    let { state: s, conns } = lobbyOf(['Ann', 'Bo', 'Cy', 'Di']);
    s = must(act(s, conns[0], { t: 'settings', speed: 'fast' })).state;
    s = must(act(s, conns[0], { t: 'start' }, T0)).state;
    const dealDone = T0 + SPEEDS.fast.tickMs * s.round!.math.hand;
    s = tick(s, { now: dealDone, rng: () => 0.5 }).state;
    const deadline = s.declareEndsAt!;
    expect(s.round!.phase).toBe('declaring');
    const who = s.round!.hands.findIndex((h) => h.some((id) => rankOfKind(kindOf(id)) === 2));
    expect(who).toBeGreaterThanOrEqual(0);
    const card = s.round!.hands[who].find((id) => rankOfKind(kindOf(id)) === 2)!;
    // Five seconds after the deadline, without a tick first:
    const late = act(s, connAt(s, conns, who), { t: 'declare', cards: [card] }, deadline + 5000);
    expect(late.error).toBe('wrong-phase');
    expect(late.changed).toBe(false);
    expect(late.state).toBe(s);
    expect(late.events).toEqual([]);
    // The window was not reopened: the tick at that moment closes it with nobody declared,
    // so the kitty is turned up and seat 1 deals (rules 5.1, 6.4).
    const closed = tick(late.state, { now: deadline + 5000, rng: () => 0.5 }).state;
    expect(closed.declareEndsAt).toBeNull();
    expect(closed.round!).toMatchObject({ phase: 'burying', dealer: 0, declarations: [] });
    expect(closed.round!.kittyRevealed.length).toBeGreaterThan(0);
  });

  it('§5.2: two rounds of one game are dealt from the room rng, so the next round is not dealt the same cards', () => {
    let { state: s, conns } = lobbyOf(['Ann', 'Bo', 'Cy', 'Di']);
    s = must(applyIntent(s, conns[0], { t: 'start' }, env(T0, [], 7))).state;
    const first = [...s.round!.stock, ...s.round!.kitty];
    const d = playRound(s, conns, seeded(7));
    expect(d.state.phase).toBe('roundEnd');
    const next = must(applyIntent(d.state, conns[0], { t: 'nextRound' }, env(d.now + 10, [], 8))).state;
    const second = [...next.round!.stock, ...next.round!.kitty];
    expect(second).not.toEqual(first);
    expect([...second].sort((a, b) => a - b)).toEqual([...first].sort((a, b) => a - b)); // the same cards, shuffled anew
    // The same rng gives the same next deal: the deal comes from env.rng and nothing else.
    const again = must(applyIntent(d.state, conns[0], { t: 'nextRound' }, env(d.now + 10, [], 8))).state;
    expect([...again.round!.stock, ...again.round!.kitty]).toEqual(second);
  });
});
