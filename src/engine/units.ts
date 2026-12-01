// Units: sets and tractors (docs/rules.md section 8), the unit order and the
// canonical split (section 8.1), and the tractors a hand outlines (design
// section 6.3).
//
// A set is `width` identical cards. A tractor is sets of one width >= 2 at
// `length` >= 2 consecutive positions of one group. A plain set has length 1.
// Off-suit level cards of different suits share a position but are different
// kinds, so they never form a set together, and a tractor holds one kind per
// position: at the shared position each suit gives its own tractor.

import { countByKind, removeCards } from './cards';
import type { CardId, Kind } from './cards';
import { groupOf, positionOf } from './order';
import type { Ctx, Group } from './order';

export interface Shape {
  width: number;
  length: number;
}

export interface Unit extends Shape {
  group: Group;
  top: number; // highest position in the unit
  kinds: Kind[]; // one kind per position, highest position first (length entries)
  cards: CardId[]; // width * length ids, kind by kind in the order of `kinds`, ids ascending
}

export function unitSize(s: Shape): number {
  return s.width * s.length;
}

export function sameShape(a: Shape, b: Shape): boolean {
  return a.width === b.width && a.length === b.length;
}

// The rules' unit order: more cards first; then the wider unit; then the
// higher top; then, from the top down, the lower kind number (suit order
// S, H, C, D where off-suit level cards share a position). Negative when `a`
// is the larger unit, so sorting with it puts the largest first.
export function compareUnits(a: Unit, b: Unit): number {
  const bySize = unitSize(b) - unitSize(a);
  if (bySize !== 0) return bySize;
  if (a.width !== b.width) return b.width - a.width;
  if (a.top !== b.top) return b.top - a.top;
  for (let i = 0; i < a.kinds.length && i < b.kinds.length; i++) {
    if (a.kinds[i] !== b.kinds[i]) return a.kinds[i] - b.kinds[i];
  }
  return 0;
}

export function singleGroup(cards: readonly CardId[], ctx: Ctx): Group | null {
  if (cards.length === 0) return null;
  const byKind = countByKind(cards);
  let group: Group | null = null;
  for (const key of Object.keys(byKind)) {
    const g = groupOf(Number(key), ctx);
    if (group === null) group = g;
    else if (g !== group) return null;
  }
  return group;
}

// One kind held, with its ids ascending.
interface Held {
  kind: Kind;
  ids: CardId[];
}

// For each group present: position -> the kinds held there, kind ascending.
// The array is sparse where no card sits at a position.
function holdingsByGroup(cards: readonly CardId[], ctx: Ctx): Map<Group, Held[][]> {
  const out = new Map<Group, Held[][]>();
  const byKind = countByKind(cards);
  for (const key of Object.keys(byKind)) {
    const kind = Number(key);
    const group = groupOf(kind, ctx);
    let positions = out.get(group);
    if (!positions) out.set(group, (positions = []));
    (positions[positionOf(kind, ctx)] ??= []).push({ kind, ids: byKind[kind] });
  }
  return out;
}

function widestHeld(positions: readonly Held[][]): number {
  let widest = 0;
  for (const held of positions) for (const h of held ?? []) widest = Math.max(widest, h.ids.length);
  return widest;
}

// The kinds at a position held at least `width` times.
function qualifying(positions: readonly Held[][], pos: number, width: number): Held[] {
  return (positions[pos] ?? []).filter((h) => h.ids.length >= width);
}

// Maximal runs [low, high] of two or more consecutive positions where some
// kind is held at least `width` times.
function runsAt(positions: readonly Held[][], width: number): [number, number][] {
  const runs: [number, number][] = [];
  let start = -1;
  for (let pos = 0; pos <= positions.length; pos++) {
    if (pos < positions.length && qualifying(positions, pos, width).length > 0) {
      if (start < 0) start = pos;
    } else {
      if (start >= 0 && pos - 1 > start) runs.push([start, pos - 1]);
      start = -1;
    }
  }
  return runs;
}

// Every way of picking one kind at each position from `high` down to `low`.
function tractorChoices(positions: readonly Held[][], high: number, low: number, width: number): Held[][] {
  let choices: Held[][] = [[]];
  for (let pos = high; pos >= low; pos--) {
    const here = qualifying(positions, pos, width);
    choices = choices.flatMap((prefix) => here.map((h) => [...prefix, h]));
  }
  return choices;
}

// `chosen` is one kind per position, highest first; each gives its lowest `width` ids.
function makeUnit(group: Group, top: number, chosen: readonly Held[], width: number): Unit {
  return {
    width,
    length: chosen.length,
    group,
    top,
    kinds: chosen.map((h) => h.kind),
    cards: chosen.flatMap((h) => h.ids.slice(0, width)),
  };
}

// Every unit the cards can form: for each kind held n times a set of each
// width 1..n, and for each width w >= 2 every tractor (every stretch of two or
// more consecutive positions of a run, and every choice of suit at the shared
// level position). Cards of several groups may be passed; units never mix
// groups. Largest first.
export function candidateUnits(cards: readonly CardId[], ctx: Ctx): Unit[] {
  const units: Unit[] = [];
  for (const [group, positions] of holdingsByGroup(cards, ctx)) {
    positions.forEach((held, pos) => {
      for (const h of held) for (let w = 1; w <= h.ids.length; w++) units.push(makeUnit(group, pos, [h], w));
    });
    const widest = widestHeld(positions);
    for (let w = 2; w <= widest; w++) {
      for (const [low, high] of runsAt(positions, w)) {
        for (let top = high; top > low; top--) {
          for (let bottom = top - 1; bottom >= low; bottom--) {
            for (const chosen of tractorChoices(positions, top, bottom, w)) units.push(makeUnit(group, top, chosen, w));
          }
        }
      }
    }
  }
  return units.sort(compareUnits);
}

// The unit the cards form when they are exactly one unit (the given ids), else
// null: empty, a repeated id, mixed groups, sets of different sizes, singles
// side by side, or positions that are not consecutive.
export function asSingleUnit(cards: readonly CardId[], ctx: Ctx): Unit | null {
  if (cards.length === 0 || new Set(cards).size !== cards.length) return null;
  const group = singleGroup(cards, ctx);
  if (group === null) return null;
  const byKind = countByKind(cards);
  const held = Object.keys(byKind)
    .map((key) => ({ kind: Number(key), ids: byKind[Number(key)], pos: positionOf(Number(key), ctx) }))
    .sort((a, b) => b.pos - a.pos);
  const width = held[0].ids.length;
  if (held.some((h) => h.ids.length !== width)) return null;
  if (held.length > 1 && width < 2) return null;
  for (let i = 1; i < held.length; i++) if (held[i - 1].pos - held[i].pos !== 1) return null;
  return makeUnit(group, held[0].pos, held, width);
}

// Repeatedly take the largest unit until no cards are left (rules 8.1). The
// cards must all be in one group; the result is largest first.
export function canonicalSplit(cards: readonly CardId[], ctx: Ctx): Unit[] {
  if (cards.length === 0) return [];
  if (singleGroup(cards, ctx) === null) throw new Error('canonicalSplit: the cards must all be in one group');
  const units: Unit[] = [];
  let remaining: CardId[] = cards.slice();
  while (remaining.length > 0) {
    const largest = candidateUnits(remaining, ctx)[0];
    units.push(largest);
    remaining = removeCards(remaining, largest.cards);
  }
  return units;
}

// The tractors to outline in a hand (design 6.3): for each width w >= 2, each
// run that cannot be extended at either end at that width, using exactly w
// copies (the lowest ids) at each position, one tractor per suit at the shared
// level position. Cards of every group may be passed. Tractors with the same
// card set are listed once. Largest first.
export function maximalTractors(cards: readonly CardId[], ctx: Ctx): Unit[] {
  const units: Unit[] = [];
  const seen = new Set<string>();
  for (const [group, positions] of holdingsByGroup(cards, ctx)) {
    const widest = widestHeld(positions);
    for (let w = 2; w <= widest; w++) {
      for (const [low, high] of runsAt(positions, w)) {
        for (const chosen of tractorChoices(positions, high, low, w)) {
          const tractor = makeUnit(group, high, chosen, w);
          const key = [...tractor.cards].sort((a, b) => a - b).join(',');
          if (seen.has(key)) continue;
          seen.add(key);
          units.push(tractor);
        }
      }
    }
  }
  return units.sort(compareUnits);
}
