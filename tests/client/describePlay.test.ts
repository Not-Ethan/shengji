// What a selection of cards is, for the play button's label (plan Task 18,
// design 5.7; shapes from docs/rules.md section 8).

import { describe, expect, it } from 'vitest';
import { describePlay } from '../../src/client/lib/describePlay';
import { c, ctx } from '../helpers';

const x = ctx(7, 'S');
const d = (text: string, at = x) => describePlay(c(text), at);

describe('describePlay', () => {
  it('names the plan\'s examples (level 7, trump spades)', () => {
    expect(d('5H')).toMatchObject({ kind: 'single', width: 1, length: 1 });
    expect(d('5H 5H')).toMatchObject({ kind: 'pair', width: 2, length: 1 });
    expect(d('5H 5H 5H')).toMatchObject({ kind: 'set', width: 3, length: 1 });
    expect(d('8H 8H 6H 6H')).toEqual({ kind: 'tractor', width: 2, length: 2 }); // 7 is the level rank, skipped
    expect(d('AH KH').kind).toBe('throw');
    expect(d('AH AS').kind).toBe('mixed'); // AS is trump
    expect(d('')).toEqual({ kind: 'none', width: 0, length: 0 });
  });

  it('knows wider sets and tractors', () => {
    expect(d('5H 5H 5H 5H')).toEqual({ kind: 'set', width: 4, length: 1 });
    expect(d('5D 5D 5D 6D 6D 6D', ctx(2, 'S'))).toEqual({ kind: 'tractor', width: 3, length: 2 });
    expect(d('3C 3C 5C 5C', ctx(4, 'S'))).toMatchObject({ kind: 'tractor' }); // the level rank 4 is skipped
    expect(d('3C 3C 5C 5C', ctx(2, 'S')).kind).toBe('throw'); // 4 lies between
  });

  it('reads the top of the trump group as rules 8 does', () => {
    expect(d('AS AS 7H 7H 7S 7S')).toEqual({ kind: 'tractor', width: 2, length: 3 });
    expect(d('7S 7S SJ SJ BJ BJ')).toEqual({ kind: 'tractor', width: 2, length: 3 });
    expect(d('SJ SJ')).toMatchObject({ kind: 'pair' });
    expect(d('BJ')).toMatchObject({ kind: 'single' });
    expect(d('7H 7D').kind).toBe('throw'); // same position, different cards: two singles of trump, not a pair
    expect(d('7H 7H 7D 7D').kind).toBe('throw'); // two pairs at one position are not a tractor
    expect(d('7H 7H SJ SJ', ctx(7, 'NT'))).toMatchObject({ kind: 'tractor', length: 2 });
  });

  it('gives a throw the shape of its largest unit', () => {
    expect(d('AH AH KH')).toEqual({ kind: 'throw', width: 2, length: 1 });
    expect(d('AH AH KH KH 3H')).toEqual({ kind: 'throw', width: 2, length: 2 });
    expect(d('AH QH 9H')).toEqual({ kind: 'throw', width: 1, length: 1 });
  });

  it('calls anything spanning two groups mixed, jokers and level cards included', () => {
    expect(d('5H 5D').kind).toBe('mixed');
    expect(d('BJ 5H').kind).toBe('mixed');
    expect(d('7H 5H').kind).toBe('mixed'); // 7H is trump at level 7
    expect(d('5H 5D')).toMatchObject({ width: 0, length: 0 });
  });

  it('ignores a card listed twice', () => {
    const [ah] = c('AH');
    expect(describePlay([ah, ah], x)).toMatchObject({ kind: 'single' });
  });
});

describe('review probes', () => {
  it('four and more decks: four of a kind and wide tractors', () => {
    expect(d('5H 5H 5H 5H 6H 6H 6H 6H', ctx(2, 'S'))).toEqual({ kind: 'tractor', width: 4, length: 2 });
    expect(d('5H 5H 5H 6H 6H 6H 8H 8H 8H')).toEqual({ kind: 'tractor', width: 3, length: 3 }); // level 7 skipped
    expect(d('5H 5H 5H 6H 6H').kind).toBe('throw'); // sets of different sizes are not one tractor (rules 8)
  });

  it('level A and level 2: no wrap-around, the ace is trump at level A', () => {
    expect(d('KH KH QH QH', ctx(14, 'S'))).toEqual({ kind: 'tractor', width: 2, length: 2 });
    expect(d('AH AH KH KH', ctx(14, 'S')).kind).toBe('mixed');
    expect(d('AH AH 3H 3H', ctx(2, 'S')).kind).toBe('throw');
    expect(d('3H 3H 4H 4H', ctx(2, 'S'))).toEqual({ kind: 'tractor', width: 2, length: 2 });
  });

  it('no-trump at level 2: level cards of all suits share one position below the jokers', () => {
    const nt = ctx(2, 'NT');
    expect(d('2S 2S SJ SJ BJ BJ', nt)).toEqual({ kind: 'tractor', width: 2, length: 3 });
    expect(d('2S 2S 2H 2H', nt).kind).toBe('throw');
    expect(d('2H 2D', nt).kind).toBe('throw');
    expect(d('2H SJ', nt).kind).toBe('throw');
  });

  it('the trump-suit level card sits right above the off-suit level cards', () => {
    expect(d('7S 7S 7H 7H')).toEqual({ kind: 'tractor', width: 2, length: 2 });
    expect(d('AS AS 7H 7H 7D 7D').kind).toBe('throw');
    expect(d('AS AS 7S 7S').kind).toBe('throw'); // the off-suit level position lies between
  });
});
