// Passages of docs/rules.md that the final review found could be read two
// ways. The rules now say which reading holds (7.2, 8, 9.2, 5.3 and 14.13,
// 14.21); these tests pin the engine to it. Each comment gives the other
// reading, the one that is wrong.
import { describe, expect, it } from 'vitest';
import {
  asSingleUnit,
  bury,
  buildDeck,
  call,
  checkThrow,
  declare,
  formatCards,
  kindOf,
  pass,
  resolveLead,
  startRound,
  tableMath,
} from '../../src/engine/index';
import type { RoundState, Step } from '../../src/engine/index';
import { c, ctx, dealAll, k, stackedDeck } from '../helpers';

const must = (s: Step): RoundState => {
  if (!s.ok) throw new Error(s.error);
  return s.state;
};

describe('rules readings', () => {
  it('7.2: in no-trump the absent lines are closed up, so a level pair and a small-joker pair form a tractor', () => {
    const nt = ctx(7, 'NT');
    const u = asSingleUnit(c('7H 7H SJ SJ'), nt);
    // Other reading of "the next position after the last position of the line
    // before it" with line 3 absent: a gap, and no tractor.
    expect(u).not.toBeNull();
    expect({ width: u!.width, length: u!.length }).toEqual({ width: 2, length: 2 });
  });

  it('9.2: the suit-order tie-break of the forced unit picks the spade pair (the largest by 8.1), not the diamond pair', () => {
    const nt = ctx(7, 'NT');
    const thrown = c('7S 7S 7D 7D'); // two pairs at the shared level position: a throw
    const r = checkThrow(thrown, 0, [thrown, c('SJ SJ'), c('3C'), c('4C')], nt);
    expect(r.stands).toBe(false);
    // Fewest cards and lowest top pick the smallest unit; continuing that
    // reading, suit order would pick 7D7D. The engine picks 7S7S.
    expect(formatCards(r.forced!.cards)).toBe('7S 7S');
  });

  it('8.1 and 9.2: the worked examples assume a plain suit and a level rank that is none of the ranks shown', () => {
    // 8.1: "3D3D3D 2D2D splits canonically into the tractor 3D3D 2D2D and the single 3D".
    // At level 2 (every first round) the 2s are trump: not one group at all.
    expect(resolveLead(c('3D 3D 3D 2D 2D'), 0, [c('3D 3D 3D 2D 2D'), [], [], []], ctx(2, 'S'))).toEqual({ ok: false, error: 'mixed-groups' });
    // 9.2: "the leader throws AH AH QH QH. Another player holds KH KH ... the throw fails".
    // At level K the KH are trump, beat nothing in hearts, and the throw stands.
    const t = c('AH AH QH QH');
    expect(checkThrow(t, 0, [t, c('KH KH'), c('3C'), c('4C')], ctx(13, 'S')).stands).toBe(true);
    expect(checkThrow(t, 0, [t, c('KH KH'), c('3C'), c('4C')], ctx(9, 'S')).stands).toBe(false);
  });

  it('5.3 and 10.1: a declared pair of level cards plus the automatic "holds none" tells everyone what was buried', () => {
    // Four players, two decks, a later round at level 10 with seat 0 dealing.
    // Seat 1 is dealt both 10H and declares them; seat 1 is not the dealer, so
    // take seat 0 instead: seat 0 is dealt both 10H, declares 10H 10H (shown
    // to everyone), buries both, then calls the 1st 10H.
    const all = formatCards(buildDeck(2)).split(' ');
    const take = (token: string) => {
      const i = all.indexOf(token);
      all.splice(i, 1);
      return token;
    };
    const dealer = [take('10H'), take('10H')];
    const rest = all; // 106 cards
    const hands = [
      [...dealer, ...rest.slice(0, 24)],
      rest.slice(24, 50),
      rest.slice(50, 76),
      rest.slice(76, 102),
    ].map((h) => h.join(' '));
    const kitty = rest.slice(102, 106).join(' ');
    const deck = stackedDeck(hands, kitty);
    let s = dealAll(startRound({ math: tableMath(4, 2), levels: [10, 10, 10, 10], dealer: 0, deck }));
    const tens = s.hands[0].filter((id) => kindOf(id) === k('10H'));
    expect(tens).toHaveLength(2);
    s = must(declare(s, 0, tens));
    expect(s.declarations.at(-1)).toMatchObject({ seat: 0, kind: k('10H'), count: 2 }); // public (rules 6.1, 13)
    for (let seat = 0; seat < 4; seat++) s = must(pass(s, seat));
    expect(s.phase).toBe('burying');
    const toBury = [...tens, ...s.hands[0].filter((id) => kindOf(id) !== k('10H')).slice(0, s.math.kitty - 2)];
    s = must(bury(s, 0, toBury));
    s = must(call(s, 0, [{ kind: k('10H'), together: 1, occurrence: 1 }]));
    // Public (rules 10.1, 13): the dealer holds none. With two decks and both
    // copies shown in the dealer's declaration, everyone can now work out that
    // 20 points are buried (rules 5.3 says so, and 14.13 lists it for review).
    expect(s.calls[0].dealerHolds).toBe(false);
  });
});
