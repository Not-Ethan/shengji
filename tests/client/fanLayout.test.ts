// The hand as one overlapping row (plan Task 18, design 5.3 and 6.3): card
// positions, groups split by a gap, and the tractor outlines.

import { describe, expect, it } from 'vitest';
import { GROUP_GAP, HAND_CARD, MAX_STEP, MIN_TAP_STEP, fanLayout, groupSizesOf, tractorBoxes, wrappedFan } from '../../src/client/lib/fanLayout';
import { formatCards, maximalTractors, sortHand } from '../../src/engine/index';
import type { CardId, Ctx } from '../../src/engine/index';
import { c, ctx } from '../helpers';

const sum = (xs: readonly number[]) => xs.reduce((a, b) => a + b, 0);

// The first index of each group after the first.
function groupStarts(sizes: readonly number[]): number[] {
  const starts: number[] = [];
  let i = 0;
  for (const n of sizes.slice(0, -1)) {
    i += n;
    starts.push(i);
  }
  return starts;
}

function checkFan(sizes: number[], width: number, cardWidth: number): ReturnType<typeof fanLayout> {
  const fan = fanLayout(sizes, width, cardWidth);
  const n = sum(sizes);
  expect(fan.xs).toHaveLength(n);
  expect(fan.xs[0]).toBe(0);
  for (let i = 1; i < n; i++) expect(fan.xs[i]).toBeGreaterThan(fan.xs[i - 1]);
  expect(fan.xs[n - 1] + cardWidth).toBeLessThanOrEqual(width);
  const starts = new Set(groupStarts(sizes));
  for (let i = 1; i < n; i++) {
    expect(fan.xs[i] - fan.xs[i - 1]).toBeCloseTo(starts.has(i) ? fan.step + fan.gap : fan.step, 6);
  }
  return fan;
}

describe('fanLayout', () => {
  it('lays out 26 cards at the full step, with a gap between groups', () => {
    const fan = checkFan([9, 6, 6, 5], 736, 50);
    expect(fan.step).toBe(26);
    expect(fan.gap).toBe(7);
    expect(MAX_STEP).toBe(26);
    expect(GROUP_GAP).toBe(7);
  });

  it('shrinks the step for the largest hand the lobby allows (33 cards)', () => {
    const fan = checkFan([11, 7, 7, 8], 736, 50);
    expect(fan.step).toBeLessThan(26);
    expect(fan.step).toBeGreaterThanOrEqual(20);
  });

  it('fits a 26-card hand on the phone\'s stage (696 px less the side padding)', () => {
    const fan = checkFan([9, 6, 6, 5], 672, HAND_CARD.width);
    expect(fan.step).toBeGreaterThanOrEqual(23);
    checkFan([11, 7, 7, 8], 643, HAND_CARD.width); // 667 px stage
  });

  it('handles one card, one group, empty groups and an empty hand', () => {
    expect(fanLayout([1], 736, 50).xs).toEqual([0]);
    checkFan([12], 736, 50);
    expect(fanLayout([0, 3, 0, 2], 736, 50).xs).toEqual(fanLayout([3, 2], 736, 50).xs);
    expect(fanLayout([], 736, 50).xs).toEqual([]);
    expect(fanLayout([0, 0], 736, 50).xs).toEqual([]);
  });

  it('keeps every card at least a pixel apart however tight it gets', () => {
    const fan = fanLayout([20, 20, 20], 300, 50);
    for (let i = 1; i < fan.xs.length; i++) expect(fan.xs[i] - fan.xs[i - 1]).toBeGreaterThanOrEqual(1);
  });
});

describe('groupSizesOf', () => {
  it('counts the runs of each group in a sorted hand', () => {
    const x = ctx(7, 'S');
    const hand = sortHand(c('BJ 7H AS 3H KH 2C 9D 9D 5D'), x);
    expect(formatCards(hand)).toBe('BJ 7H AS KH 3H 2C 9D 9D 5D');
    expect(groupSizesOf(hand, x)).toEqual([3, 2, 1, 3]);
    expect(groupSizesOf([], x)).toEqual([]);
  });
});

describe('tractorBoxes', () => {
  // Boxes for a hand: sorted, laid out at 26 px per card, gap 7.
  function boxes(text: string, x: Ctx) {
    const sorted = sortHand(c(text), x);
    const fan = fanLayout(groupSizesOf(sorted, x), 736, 50);
    return { sorted, fan, boxes: tractorBoxes(sorted, maximalTractors(sorted, x), fan.xs, 50) };
  }
  // The cards a box surrounds: those whose left edge lies inside it (a box's
  // right edge reaches 3 px onto the card after its last one).
  const under = (sorted: readonly CardId[], fan: { xs: number[] }, b: { left: number; width: number }) =>
    formatCards(sorted.filter((_, i) => fan.xs[i] >= b.left && fan.xs[i] + 3 < b.left + b.width));

  it('draws one box around each tractor and nothing around pairs or triples', () => {
    const x = ctx(7, 'S');
    const { sorted, fan, boxes: bs } = boxes('KS KS QS QS 9S 9S 5H 5H 5H 10C 10C 9C 9C 3D', x);
    expect(bs).toHaveLength(2);
    expect(bs.map((b) => under(sorted, fan, b))).toEqual(['KS KS QS QS', '10C 10C 9C 9C']);
    for (const b of bs) expect(b.layer).toBe(0);
  });

  it('a box spans exactly its cards: from just before the first to where the next card covers the last', () => {
    const x = ctx(2, 'S');
    const { fan, boxes: bs } = boxes('AH AH KH KH 9C', x);
    expect(bs).toHaveLength(1);
    expect(bs[0].left).toBe(fan.xs[0] - 3);
    expect(bs[0].left + bs[0].width).toBe(fan.xs[4] + 3); // up to where the clubs start, across the gap
    const last = boxes('9C AD AD KD KD', x); // the tractor ends the hand: the last card shows whole
    expect(last.boxes[0].left + last.boxes[0].width).toBe(last.fan.xs[4] + 50 + 3);
  });

  it('hugs the neighbouring kind when a tractor uses two of three copies', () => {
    const x = ctx(2, 'S');
    const { sorted, fan, boxes: bs } = boxes('5D 5D 5D 4D 4D', x);
    expect(bs).toHaveLength(1);
    expect(bs[0].left).toBe(fan.xs[1] - 3); // the first 5D stays outside
    expect(under(sorted, fan, bs[0])).toBe('5D 5D 4D 4D');
  });

  it('splits a box where other cards sit between a tractor\'s sets', () => {
    const x = ctx(7, 'S');
    // A♠A♠ 7♥7♥ 7♠7♠ is a tractor (rules 8); the 7♦ sorts between 7♥7♥ and A♠A♠.
    const { sorted, fan, boxes: bs } = boxes('AS AS 7H 7H 7S 7S 7D 3C', x);
    expect(formatCards(sorted)).toBe('7S 7S 7H 7H 7D AS AS 3C');
    expect(bs.map((b) => under(sorted, fan, b))).toEqual(['7S 7S 7H 7H', 'AS AS']);
  });

  it('draws overlapping tractors each, the later ones inside the earlier', () => {
    const x = ctx(2, 'S');
    // The triple tractor 444 333, and the pair tractor 55 44 33, whose middle
    // kind has a third copy that is not part of it: that one splits its box.
    const { sorted, fan, boxes: bs } = boxes('3D 3D 3D 4D 4D 4D 5D 5D', x);
    expect(bs.map((b) => under(sorted, fan, b))).toEqual(['4D 4D 4D 3D 3D 3D', '5D 5D 4D 4D', '3D 3D']);
    expect(bs.map((b) => b.layer)).toEqual([0, 1, 1]);
  });

  it('draws tractors that cover the same cards once (no-trump level cards)', () => {
    const x = ctx(2, 'NT');
    const { boxes: bs } = boxes('2H 2H 2S 2S SJ SJ', x);
    expect(bs.length).toBeGreaterThanOrEqual(2); // two tractors, never one of six cards
    for (const b of bs) expect(b.width).toBeLessThanOrEqual(26 * 4 + 6);
  });
});

describe('review probes', () => {
  function boxesOf(text: string, x: Ctx) {
    const sorted = sortHand(c(text), x);
    const fan = fanLayout(groupSizesOf(sorted, x), 736, 50);
    return { sorted, fan, boxes: tractorBoxes(sorted, maximalTractors(sorted, x), fan.xs, 50) };
  }
  const under = (sorted: readonly CardId[], fan: { xs: number[] }, b: { left: number; width: number }) =>
    formatCards(sorted.filter((_, i) => fan.xs[i] >= b.left && fan.xs[i] + 3 < b.left + b.width));

  it('fits the largest no-trump hand (five groups, 33 cards) on the 667 px stage', () => {
    checkFan([5, 8, 7, 7, 6], 643, HAND_CARD.width);
  });

  it('outlines a tractor across the skipped level rank, and nothing when no tractor is held', () => {
    const x = ctx(4, 'S');
    const skip = boxesOf('5C 5C 3C 3C 9H', x);
    expect(skip.boxes).toHaveLength(1);
    expect(under(skip.sorted, skip.fan, skip.boxes[0])).toBe('5C 5C 3C 3C');
    expect(boxesOf('5C 5C 9C 9C 7D 7D', x).boxes).toEqual([]);
  });

  it('three decks: the triple tractor and the pair tractor inside it are both drawn', () => {
    const { sorted, fan, boxes: bs } = boxesOf('9D 9D 9D 8D 8D 8D', ctx(2, 'S'));
    expect(bs.map((b) => under(sorted, fan, b))).toEqual(['9D 9D 9D 8D 8D 8D', '9D 9D 8D 8D']);
    expect(bs.map((b) => b.layer)).toEqual([0, 1]);
  });

  it('each suit at the shared level position gives its own outline (design 6.3)', () => {
    const x = ctx(7, 'S');
    const { sorted, fan, boxes: bs } = boxesOf('7S 7S 7H 7H 7C 7C', x);
    expect(formatCards(sorted)).toBe('7S 7S 7H 7H 7C 7C');
    // 7S7S+7H7H, and 7S7S+7C7C drawn in two pieces around the 7H7H; never 7H7H+7C7C (one position).
    expect(bs.map((b) => under(sorted, fan, b))).toEqual(['7S 7S 7H 7H', '7S 7S', '7C 7C']);
  });

  it('outlines nothing for a pair of off-suit level cards of two suits', () => {
    expect(boxesOf('7H 7H 7D 7D 3C', ctx(7, 'S')).boxes).toEqual([]);
  });
});

// The dealer's hand while burying holds the kitty as well: 48 cards with 13
// players and 6 decks (design 9), up to 60 at other allowed tables. Plan Task
// 19: the fan wraps to a second row so that every card stays tappable.
describe('wrappedFan', () => {
  // Checks a two-row (or one-row) fan: each row fits, its cards strictly
  // increase, row 0 comes before row 1, and no card is closer than `minStep`
  // to the next one in its row.
  function checkWrapped(sizes: number[], width: number, minStep = MIN_TAP_STEP) {
    const fan = wrappedFan(sizes, width, HAND_CARD.width, minStep);
    const n = sum(sizes);
    expect(fan.xs).toHaveLength(n);
    expect(fan.row).toHaveLength(n);
    for (let i = 1; i < n; i++) expect(fan.row[i]).toBeGreaterThanOrEqual(fan.row[i - 1]);
    for (let i = 0; i < n; i++) {
      expect(fan.xs[i]).toBeGreaterThanOrEqual(0);
      expect(fan.xs[i] + HAND_CARD.width).toBeLessThanOrEqual(width);
      if (i > 0 && fan.row[i] === fan.row[i - 1]) expect(fan.xs[i] - fan.xs[i - 1]).toBeGreaterThanOrEqual(fan.step);
    }
    expect(fan.rows).toBe(Math.max(...fan.row, 0) + 1);
    return fan;
  }

  it('keeps one row, exactly as fanLayout, while the step stays tappable (26 and 33 cards)', () => {
    for (const [sizes, width] of [
      [[9, 6, 6, 5], 672],
      [[11, 7, 7, 8], 643],
      [[5, 8, 7, 7, 6], 643],
    ] as const) {
      const fan = checkWrapped([...sizes], width);
      expect(fan.rows).toBe(1);
      expect(fan.xs).toEqual(fanLayout(sizes, width, HAND_CARD.width).xs);
      expect(fan.step).toBe(fanLayout(sizes, width, HAND_CARD.width).step);
      expect(fan.step).toBeGreaterThanOrEqual(MIN_TAP_STEP);
    }
  });

  it('wraps the 48-card burying hand to two rows, split between suits, at a roomy step', () => {
    for (const width of [643, 672]) {
      const sizes = [14, 12, 11, 11];
      expect(fanLayout(sizes, width, HAND_CARD.width).step).toBeLessThan(MIN_TAP_STEP);
      const fan = checkWrapped(sizes, width);
      expect(fan.rows).toBe(2);
      expect(fan.step).toBeGreaterThanOrEqual(22);
      const split = fan.row.indexOf(1);
      expect(groupStarts(sizes)).toContain(split);
      expect(fan.xs[split]).toBe(0);
    }
  });

  it('balances the rows: the split leaves the larger row as small as the suits allow', () => {
    const fan = checkWrapped([10, 14, 12, 12], 643);
    expect(fan.row.indexOf(1)).toBe(24); // 24 + 24, not 10 + 38 or 36 + 12
  });

  it('the largest burying hand the lobby allows (60 cards, 16 players and 10 decks) stays tappable', () => {
    const fan = checkWrapped([18, 14, 14, 14], 643);
    expect(fan.rows).toBe(2);
    expect(fan.step).toBeGreaterThanOrEqual(MIN_TAP_STEP);
  });

  it('splits inside a group when the suits are too lopsided to split between', () => {
    const one = checkWrapped([48], 643);
    expect(one.rows).toBe(2);
    expect(one.row.indexOf(1)).toBe(24);
    expect(one.step).toBeGreaterThanOrEqual(MIN_TAP_STEP);
    const lopsided = checkWrapped([40, 8], 643);
    expect(lopsided.rows).toBe(2);
    expect(lopsided.step).toBeGreaterThanOrEqual(MIN_TAP_STEP);
  });

  it('an empty hand, and empty groups ignored', () => {
    expect(wrappedFan([], 643, HAND_CARD.width)).toEqual({ rows: 1, xs: [], row: [], step: MAX_STEP });
    expect(wrappedFan([0, 14, 0, 12, 11, 11], 643, HAND_CARD.width)).toEqual(wrappedFan([14, 12, 11, 11], 643, HAND_CARD.width));
  });
});
