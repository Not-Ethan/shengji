// Throws (docs/rules.md section 9.2): whether a unit is beaten, the split a
// standing throw is played as, and what a failed throw is forced down to.
//
// A unit is beaten when another player holds, in the same group, cards that
// form a unit of the same shape with a higher top. Wider and longer holdings
// count, and only the group matters: being able to trump a plain-suit throw
// does not beat it. A throw stands when some split of it has no beaten unit;
// splits are tried in split order (rules 8.1), so the canonical split first.

import { kindOf, removeCards } from './cards';
import type { CardId, Kind } from './cards';
import { groupOf, positionOf } from './order';
import type { Ctx, Group } from './order';
import { asSingleUnit, candidateUnits, canonicalSplit, compareUnits, singleGroup, unitSize } from './units';
import type { Shape, Unit } from './units';

// For one hand and one group: at each position, the most identical copies of
// one kind held there. Off-suit level cards of different suits share a
// position but never add up. Sparse where nothing is held.
function copiesByPosition(hand: readonly CardId[], group: Group, ctx: Ctx): number[] {
  const perKind = new Map<Kind, number>();
  for (const id of hand) {
    const kind = kindOf(id);
    if (groupOf(kind, ctx) === group) perKind.set(kind, (perKind.get(kind) ?? 0) + 1);
  }
  const copies: number[] = [];
  for (const [kind, n] of perKind) {
    const pos = positionOf(kind, ctx);
    if (n > (copies[pos] ?? 0)) copies[pos] = n;
  }
  return copies;
}

// The highest top of a unit of this shape the holding can form, or -1 when it
// can form none: the highest position ending `length` consecutive positions
// that each hold at least `width` copies.
function highestTop(copies: readonly number[], shape: Shape): number {
  let run = 0;
  let top = -1;
  for (let pos = 0; pos < copies.length; pos++) {
    run = (copies[pos] ?? 0) >= shape.width ? run + 1 : 0;
    if (run >= shape.length) top = pos;
  }
  return top;
}

export function holdsBeater(unit: Unit, hand: readonly CardId[], ctx: Ctx): boolean {
  return highestTop(copiesByPosition(hand, unit.group, ctx), unit) > unit.top;
}

export interface ThrowResult {
  stands: boolean;
  units: Unit[]; // stands: the chosen split, largest first. fails: the canonical split
  forced: Unit | null; // fails: the unit that must be led instead
  beatenBy: number | null; // fails: seat of the one named player
}

// `hands` is indexed by seat and includes the leader's own hand, which is
// ignored. The cards must be a non-empty set of one group.
export function checkThrow(
  cards: readonly CardId[],
  leader: number,
  hands: readonly (readonly CardId[])[],
  ctx: Ctx,
): ThrowResult {
  const group = singleGroup(cards, ctx);
  if (group === null) throw new Error('checkThrow: the cards must be a non-empty set of one group');

  // Whether a unit is beaten depends only on its shape and top, so each shape
  // is looked up once: the highest top any other player can form in it.
  const others = hands.flatMap((hand, seat) => (seat === leader ? [] : [copiesByPosition(hand, group, ctx)]));
  const bestOther = new Map<string, number>();
  const isBeaten = (u: Unit): boolean => {
    const key = `${u.width}x${u.length}`;
    let best = bestOther.get(key);
    if (best === undefined) {
      best = -1;
      for (const copies of others) best = Math.max(best, highestTop(copies, u));
      bestOther.set(key, best);
    }
    return best > u.top;
  };

  const standing = standingSplit(cards, isBeaten, ctx);
  if (standing !== null) return { stands: true, units: standing, forced: null, beatenBy: null };

  const units = canonicalSplit(cards, ctx);
  // A failed throw always has a beaten unit in its canonical split, or that split would stand.
  // The forced unit (rules 9.2): the fewest cards, then the lowest top, then suit order
  // ♠ ♥ ♣ ♦. Width is not one of these tie-breaks.
  const forced = units
    .filter(isBeaten)
    .sort((a, b) => unitSize(a) - unitSize(b) || a.top - b.top || bySuitOrder(a, b))[0];
  let beatenBy: number | null = null;
  for (let step = 1; step < hands.length && beatenBy === null; step++) {
    const seat = (leader + step) % hands.length;
    if (holdsBeater(forced, hands[seat], ctx)) beatenBy = seat;
  }
  return { stands: false, units, forced, beatenBy };
}

// Suit order between two units with the same top (rules 8.1 and 9.2). Their kinds
// run down from that top one position at a time, so index by index they sit at
// the same position. Cards at one position differ only where off-suit level cards
// of different suits share it, and there the lower kind is the earlier suit in
// ♠ ♥ ♣ ♦. The first difference may lie below a shared top card. Two units of one
// canonical split with the same size and the same top always differ somewhere
// they overlap: if they agreed there, their sets together would form a unit with
// more cards than either, which the split would have taken first.
function bySuitOrder(a: Unit, b: Unit): number {
  for (let i = 0; i < a.kinds.length && i < b.kinds.length; i++) {
    if (a.kinds[i] !== b.kinds[i]) return a.kinds[i] - b.kinds[i];
  }
  return 0;
}

// The first split in split order with no beaten unit, or null. Depth-first:
// at each step try the units of what is left, largest first, never one larger
// than the unit taken just before (so each split is met once, as its list of
// units largest first, and splits are met in split order).
//
// Failures are remembered by the kinds left alone, although the bound differs
// between visits. That is sound: if the cards left R failed under bound b and
// are met again under a larger bound b' that would succeed with some list S',
// then the first path to R followed by S', sorted, is a valid split that comes
// before the second path in split order, so the search would already have
// returned it. The `coverable` check only ever reports real failures.
function standingSplit(cards: readonly CardId[], isBeaten: (u: Unit) => boolean, ctx: Ctx): Unit[] | null {
  const failed = new Set<string>();

  const search = (remaining: CardId[], bound: Unit | null): Unit[] | null => {
    if (remaining.length === 0) return [];
    const kinds = remaining.map(kindOf).sort((a, b) => a - b);
    const key = kinds.join(',');
    if (failed.has(key)) return null;
    const options = candidateUnits(remaining, ctx).filter(
      (u) => (bound === null || compareUnits(u, bound) >= 0) && !isBeaten(u),
    );
    if (coverable(kinds, options)) {
      for (const u of options) {
        const rest = search(removeCards(remaining, u.cards), u);
        if (rest !== null) return [u, ...rest];
      }
    }
    failed.add(key);
    return null;
  };

  return search(cards.slice(), null);
}

// A quick necessary condition for splitting the cards (their kinds, sorted)
// into the given units: every kind's count must be a sum of the widths of the
// units that contain that kind.
function coverable(kinds: readonly Kind[], options: readonly Unit[]): boolean {
  const widths = new Map<Kind, Set<number>>();
  for (const u of options) {
    for (const kind of u.kinds) {
      let set = widths.get(kind);
      if (!set) widths.set(kind, (set = new Set()));
      set.add(u.width);
    }
  }
  for (let i = 0; i < kinds.length; ) {
    let j = i;
    while (j < kinds.length && kinds[j] === kinds[i]) j++;
    const count = j - i;
    const usable = widths.get(kinds[i]);
    if (!usable) return false;
    const reachable = [true];
    for (let n = 1; n <= count; n++) {
      reachable[n] = false;
      for (const w of usable) if (w <= n && reachable[n - w]) reachable[n] = true;
    }
    if (!reachable[count]) return false;
    i = j;
  }
  return true;
}

export interface FailedThrow {
  seat: number;
  attempted: CardId[];
  forced: CardId[];
  beatenBy: number;
}

export type LeadResult =
  | { ok: true; units: Unit[]; played: CardId[]; failedThrow: FailedThrow | null }
  | { ok: false; error: 'empty' | 'mixed-groups' };

// A lead of one unit is that unit. Any other lead of one group is a throw:
// if it stands all its cards are played in its chosen split; if it fails only
// the forced unit is played and the attempt is recorded for everyone to see.
export function resolveLead(
  cards: readonly CardId[],
  leader: number,
  hands: readonly (readonly CardId[])[],
  ctx: Ctx,
): LeadResult {
  if (cards.length === 0) return { ok: false, error: 'empty' };
  if (singleGroup(cards, ctx) === null) return { ok: false, error: 'mixed-groups' };
  const single = asSingleUnit(cards, ctx);
  if (single !== null) return { ok: true, units: [single], played: cards.slice(), failedThrow: null };
  const result = checkThrow(cards, leader, hands, ctx);
  if (result.stands) return { ok: true, units: result.units, played: cards.slice(), failedThrow: null };
  const forced = result.forced!;
  return {
    ok: true,
    units: [forced],
    played: forced.cards.slice(),
    failedThrow: { seat: leader, attempted: cards.slice(), forced: forced.cards.slice(), beatenBy: result.beatenBy! },
  };
}
