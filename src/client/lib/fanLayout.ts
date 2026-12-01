// The hand as one row of overlapping cards (design 5.3, mockup hand-ideas.html
// option C): at most 26 px per card, a 7 px gap between groups, the step
// shrinking as needed so the whole hand fits. And the tractor outlines drawn
// over it (design 6.3).

import { kindOf } from '../../engine/cards';
import type { CardId } from '../../engine/cards';
import { groupOf } from '../../engine/order';
import type { Ctx } from '../../engine/order';
import type { Unit } from '../../engine/units';

export const HAND_CARD = { width: 50, height: 72 } as const;
export const MAX_STEP = 26;
export const GROUP_GAP = 7;
const MIN_STEP = 1;

// Card positions (left edges, from 0) for groups of these sizes, in order.
export function fanLayout(groupSizes: readonly number[], width: number, cardWidth: number): { step: number; gap: number; xs: number[] } {
  const sizes = groupSizes.filter((n) => n > 0);
  const total = sizes.reduce((a, b) => a + b, 0);
  const gap = GROUP_GAP;
  if (total === 0) return { step: MAX_STEP, gap, xs: [] };
  const free = width - cardWidth - (sizes.length - 1) * gap;
  const step = total > 1 ? Math.max(MIN_STEP, Math.min(MAX_STEP, Math.floor(free / (total - 1)))) : MAX_STEP;
  const xs: number[] = [];
  let x = 0;
  sizes.forEach((n, g) => {
    if (g > 0) x += gap; // x is already one step past the group's last card
    for (let i = 0; i < n; i++) {
      xs.push(x);
      x += step;
    }
  });
  return { step, gap, xs };
}

// The burying hand (plan Task 19, design 9): the dealer holds the kitty as
// well, 48 cards with 13 players and 6 decks and up to 60 at other tables. One
// row would leave about 12 px of each card to tap, so below MIN_TAP_STEP the
// fan wraps to a second row, ROW_PITCH lower, that overlaps the first and
// leaves its ranks, suits and kitty marks in view.
export const MIN_TAP_STEP = 16;
export const ROW_PITCH = 46;

export interface FanRows {
  rows: number; // 1 or 2
  xs: number[]; // each card's left edge within its row
  row: number[]; // each card's row, 0 or 1
  step: number; // the smallest step between neighbours in a row
}

// Splits the cards, in order, after `at` cards: each row laid out on its own.
function splitAt(sizes: readonly number[], at: number, width: number, cardWidth: number): FanRows {
  const first: number[] = [];
  const second: number[] = [];
  let seen = 0;
  for (const n of sizes) {
    const before = Math.max(0, Math.min(n, at - seen));
    if (before > 0) first.push(before);
    if (n - before > 0) second.push(n - before);
    seen += n;
  }
  const a = fanLayout(first, width, cardWidth);
  const b = fanLayout(second, width, cardWidth);
  return {
    rows: 2,
    xs: [...a.xs, ...b.xs],
    row: [...a.xs.map(() => 0), ...b.xs.map(() => 1)],
    step: Math.min(a.step, b.step),
  };
}

// One row while its step is at least `minStep`; otherwise two rows, split
// between groups where the rows come out most even (the larger step of the
// two rows' smaller ones), or, when the groups are too lopsided for that to
// reach `minStep`, at the middle card if that does better.
export function wrappedFan(groupSizes: readonly number[], width: number, cardWidth: number, minStep: number = MIN_TAP_STEP): FanRows {
  const sizes = groupSizes.filter((n) => n > 0);
  const one = fanLayout(sizes, width, cardWidth);
  const total = sizes.reduce((a, b) => a + b, 0);
  if (one.step >= minStep || total < 2) return { rows: 1, xs: one.xs, row: one.xs.map(() => 0), step: one.step };

  let best: FanRows | null = null;
  let at = 0;
  for (const n of sizes.slice(0, -1)) {
    at += n;
    const option = splitAt(sizes, at, width, cardWidth);
    if (best === null || option.step > best.step) best = option;
  }
  if (best === null || best.step < minStep) {
    const middle = splitAt(sizes, Math.ceil(total / 2), width, cardWidth);
    if (best === null || middle.step > best.step) best = middle;
  }
  return best;
}

// The sizes of the runs of one group in a sorted hand (trump first, then each
// plain suit): the groups fanLayout separates.
export function groupSizesOf(sorted: readonly CardId[], ctx: Ctx): number[] {
  const sizes: number[] = [];
  let last: string | null = null;
  for (const id of sorted) {
    const g = groupOf(kindOf(id), ctx);
    if (g === last) sizes[sizes.length - 1]++;
    else sizes.push(1);
    last = g;
  }
  return sizes;
}

// One outline box: from `left` across `width` px of the fan, and its nesting
// depth among the boxes before it that it overlaps (drawn inset by depth).
export interface OutlineBox {
  left: number;
  width: number;
  layer: number;
}

const OUTSET = 3;

// The boxes for the tractors of a sorted hand laid out at `xs`. Identical
// cards are interchangeable on screen, so each tractor is drawn over the
// copies that sit next to its neighbouring kinds: the last `width` copies of
// its top kind and the first `width` of each kind below. Where other cards
// still sit between its sets (an off-suit level card of another suit, a
// third copy of a middle kind), the box is drawn per contiguous segment.
export function tractorBoxes(sorted: readonly CardId[], tractors: readonly Unit[], xs: readonly number[], cardWidth: number): OutlineBox[] {
  const indexesOf = new Map<number, number[]>();
  sorted.forEach((id, i) => {
    const kind = kindOf(id);
    const list = indexesOf.get(kind);
    if (list) list.push(i);
    else indexesOf.set(kind, [i]);
  });
  const boxes: OutlineBox[] = [];
  for (const tractor of tractors) {
    const picked: number[] = [];
    tractor.kinds.forEach((kind, k) => {
      const at = indexesOf.get(kind) ?? [];
      picked.push(...(k === 0 ? at.slice(-tractor.width) : at.slice(0, tractor.width)));
    });
    picked.sort((a, b) => a - b);
    let start = 0;
    for (let i = 1; i <= picked.length; i++) {
      if (i < picked.length && picked[i] === picked[i - 1] + 1) continue;
      const first = picked[start];
      const last = picked[i - 1];
      const left = xs[first] - OUTSET;
      const shown = last + 1 < xs.length ? Math.min(xs[last] + cardWidth, xs[last + 1]) : xs[last] + cardWidth;
      const box = { left, width: shown + OUTSET - left, layer: 0 };
      box.layer = boxes.filter((b) => b.left < box.left + box.width && box.left < b.left + b.width).length;
      boxes.push(box);
      start = i;
    }
  }
  return boxes;
}
