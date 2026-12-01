// The lobby's seating order (design 5.2): the host moves a seat with the up /
// down buttons or by dragging it, and both end in one `reorder` intent built
// with moveItem. The drag maths lives here too, as plain functions of the rows'
// positions, so it can be tested without a browser.

const clamp = (i: number, lo: number, hi: number): number => Math.min(Math.max(i, lo), hi);

// A new list with the item at `from` taken out and put back at `to`, so that it
// ends up at index `to`. Indexes outside the list are clamped to its ends; the
// list given is never changed.
export function moveItem<T>(list: readonly T[], from: number, to: number): T[] {
  const out = list.slice();
  if (out.length === 0) return out;
  const last = out.length - 1;
  const [item] = out.splice(clamp(from, 0, last), 1);
  out.splice(clamp(to, 0, last), 0, item);
  return out;
}

// Where a dragged row would land: the number of other rows whose centre is
// above the pointer. `centres` are the rows' vertical centres when the drag
// began (in any one unit), `from` the dragged row's index, `y` the pointer.
// The result is the `to` that moveItem expects.
export function dropIndex(centres: readonly number[], from: number, y: number): number {
  let index = 0;
  centres.forEach((centre, i) => {
    if (i !== from && centre < y) index++;
  });
  return index;
}

// How far row `index` is drawn from its place while row `from` is dragged by
// `dy` towards `target`: the dragged row follows the pointer, and each row it
// has passed moves one `pitch` (the distance between rows) the other way to open
// a gap where it will land.
export function dragShift(index: number, from: number, target: number, dy: number, pitch: number): number {
  if (index === from) return dy;
  if (from < target && index > from && index <= target) return -pitch;
  if (target < from && index >= target && index < from) return pitch;
  return 0;
}

// The items in the order of `order` (their ids), or null when `order` is not
// exactly a rearrangement of the items' ids.
export function inOrder<T extends { id: string }>(items: readonly T[], order: readonly string[]): T[] | null {
  if (order.length !== items.length) return null;
  const byId = new Map(items.map((item) => [item.id, item]));
  if (byId.size !== items.length || new Set(order).size !== order.length) return null;
  const out: T[] = [];
  for (const id of order) {
    const item = byId.get(id);
    if (item === undefined) return null;
    out.push(item);
  }
  return out;
}
