// The lobby's seating order: moving one seat to another place (up / down
// buttons and drag and drop both end in moveItem), and the drag maths.

import { describe, expect, it } from 'vitest';
import { dragShift, dropIndex, inOrder, moveItem } from '../../src/client/lib/reorder';

const ABCD = ['a', 'b', 'c', 'd'] as const;

describe('moveItem', () => {
  it('moves the first item to the end', () => {
    expect(moveItem(ABCD, 0, 3)).toEqual(['b', 'c', 'd', 'a']);
  });

  it('moves the last item to the front', () => {
    expect(moveItem(ABCD, 3, 0)).toEqual(['d', 'a', 'b', 'c']);
  });

  it('moves an item one place up or down', () => {
    expect(moveItem(ABCD, 2, 1)).toEqual(['a', 'c', 'b', 'd']);
    expect(moveItem(ABCD, 1, 2)).toEqual(['a', 'c', 'b', 'd']);
    expect(moveItem(ABCD, 1, 3)).toEqual(['a', 'c', 'd', 'b']);
  });

  it('leaves the order alone for the same index, but still returns a new array', () => {
    const list = ['a', 'b', 'c'];
    const moved = moveItem(list, 1, 1);
    expect(moved).toEqual(['a', 'b', 'c']);
    expect(moved).not.toBe(list);
  });

  it('clamps out-of-range indexes to the ends of the list', () => {
    expect(moveItem(ABCD, -5, 10)).toEqual(['b', 'c', 'd', 'a']); // first → last
    expect(moveItem(ABCD, 10, -1)).toEqual(['d', 'a', 'b', 'c']); // last → first
    expect(moveItem(ABCD, 1, 99)).toEqual(['a', 'c', 'd', 'b']);
    expect(moveItem(ABCD, 99, 99)).toEqual(['a', 'b', 'c', 'd']);
    expect(moveItem(ABCD, -1, 0)).toEqual(['a', 'b', 'c', 'd']);
  });

  it('never changes the list it is given', () => {
    const list = ['a', 'b', 'c', 'd'];
    moveItem(list, 0, 3);
    moveItem(list, 3, 0);
    expect(list).toEqual(['a', 'b', 'c', 'd']);
  });

  it('handles empty and one-item lists', () => {
    expect(moveItem([], 0, 0)).toEqual([]);
    expect(moveItem([], 2, -3)).toEqual([]);
    expect(moveItem(['a'], 0, 5)).toEqual(['a']);
    expect(moveItem(['a'], -2, 0)).toEqual(['a']);
  });

  it('keeps every item exactly once (a permutation, as reorder requires)', () => {
    const ids = ['p1', 'p2', 'p3', 'p4', 'p5', 'p6', 'p7'];
    for (let from = -1; from <= ids.length; from++) {
      for (let to = -1; to <= ids.length; to++) {
        const moved = moveItem(ids, from, to);
        expect(moved).toHaveLength(ids.length);
        expect([...moved].sort()).toEqual([...ids].sort());
      }
    }
  });

  it('works on objects, keeping the same objects', () => {
    const rows = [{ id: 'x' }, { id: 'y' }, { id: 'z' }];
    const moved = moveItem(rows, 2, 0);
    expect(moved.map((r) => r.id)).toEqual(['z', 'x', 'y']);
    expect(moved[0]).toBe(rows[2]);
  });
});

describe('dropIndex', () => {
  // Rows 30 px apart, centres at 15, 45, 75, 105.
  const centres = [15, 45, 75, 105];

  it('stays put while the pointer is still over the dragged row', () => {
    expect(dropIndex(centres, 0, 15)).toBe(0);
    expect(dropIndex(centres, 0, 40)).toBe(0);
    expect(dropIndex(centres, 2, 70)).toBe(2);
    expect(dropIndex(centres, 2, 80)).toBe(2);
  });

  it('moves down once the pointer passes the centre of the row below', () => {
    expect(dropIndex(centres, 0, 46)).toBe(1);
    expect(dropIndex(centres, 0, 76)).toBe(2);
    expect(dropIndex(centres, 0, 500)).toBe(3);
  });

  it('moves up once the pointer passes the centre of the row above', () => {
    expect(dropIndex(centres, 3, 74)).toBe(2);
    expect(dropIndex(centres, 3, 44)).toBe(1);
    expect(dropIndex(centres, 3, -500)).toBe(0);
  });

  it('gives the index moveItem expects for the drop', () => {
    const ids = ['a', 'b', 'c', 'd'];
    // a dropped between c and d
    expect(moveItem(ids, 0, dropIndex(centres, 0, 90))).toEqual(['b', 'c', 'a', 'd']);
    // d dropped between a and b
    expect(moveItem(ids, 3, dropIndex(centres, 3, 30))).toEqual(['a', 'd', 'b', 'c']);
  });

  it('a one-row list can only drop where it was', () => {
    expect(dropIndex([10], 0, -100)).toBe(0);
    expect(dropIndex([10], 0, 100)).toBe(0);
  });
});

describe('dragShift', () => {
  const pitch = 30;

  it('moves only the dragged row while the target is where it started', () => {
    expect(dragShift(1, 1, 1, 12, pitch)).toBe(12);
    expect(dragShift(0, 1, 1, 12, pitch)).toBe(0);
    expect(dragShift(2, 1, 1, 12, pitch)).toBe(0);
  });

  it('dragging down: the rows passed move up one place to open the gap', () => {
    // row 0 dragged to index 2
    expect(dragShift(0, 0, 2, 61, pitch)).toBe(61);
    expect(dragShift(1, 0, 2, 61, pitch)).toBe(-30);
    expect(dragShift(2, 0, 2, 61, pitch)).toBe(-30);
    expect(dragShift(3, 0, 2, 61, pitch)).toBe(0);
  });

  it('dragging up: the rows passed move down one place', () => {
    // row 3 dragged to index 1
    expect(dragShift(3, 3, 1, -62, pitch)).toBe(-62);
    expect(dragShift(2, 3, 1, -62, pitch)).toBe(30);
    expect(dragShift(1, 3, 1, -62, pitch)).toBe(30);
    expect(dragShift(0, 3, 1, -62, pitch)).toBe(0);
  });

  it('shows the order the drop will produce', () => {
    // Where each row appears (start position + shift) must be the order moveItem gives.
    const ids = ['a', 'b', 'c', 'd', 'e'];
    for (let from = 0; from < ids.length; from++) {
      for (let target = 0; target < ids.length; target++) {
        const shown = ids
          .map((id, i) => ({ id, y: i * pitch + (i === from ? (target - from) * pitch : dragShift(i, from, target, 0, pitch)) }))
          .sort((x, y) => x.y - y.y)
          .map((r) => r.id);
        expect(shown, `from ${from} to ${target}`).toEqual(moveItem(ids, from, target));
      }
    }
  });
});

describe('inOrder', () => {
  const players = [{ id: 'p1' }, { id: 'p2' }, { id: 'p3' }];

  it('puts the items in the order given, keeping the same objects', () => {
    const out = inOrder(players, ['p3', 'p1', 'p2']);
    expect(out?.map((p) => p.id)).toEqual(['p3', 'p1', 'p2']);
    expect(out?.[0]).toBe(players[2]);
  });

  it('is null unless the order is exactly a rearrangement of the ids', () => {
    expect(inOrder(players, ['p1', 'p2'])).toBeNull(); // someone missing (a player joined)
    expect(inOrder(players, ['p1', 'p2', 'p3', 'p4'])).toBeNull(); // someone extra (a player left)
    expect(inOrder(players, ['p1', 'p2', 'p4'])).toBeNull(); // someone else
    expect(inOrder(players, ['p1', 'p1', 'p2'])).toBeNull(); // twice
    expect(inOrder([], [])).toEqual([]);
  });
});

describe('review probes', () => {
  // Rows 31 px apart, as in the lobby's list.
  const centres = [14, 45, 76, 107, 138];

  it('a row dragged just past another row\'s centre lands in its place; one pixel past the end rows reaches the ends', () => {
    const ids = ['a', 'b', 'c', 'd', 'e'];
    for (let from = 0; from < centres.length; from++) {
      for (let to = 0; to < centres.length; to++) {
        if (to === from) continue;
        const y = to > from ? centres[to] + 1 : centres[to] - 1;
        expect(dropIndex(centres, from, y), `from ${from} to ${to}`).toBe(to);
        expect(moveItem(ids, from, dropIndex(centres, from, y))[to]).toBe(ids[from]);
      }
      // The lobby lets the dragged row's centre go one pixel past the first and last rows' centres.
      expect(dropIndex(centres, from, centres[0] - 1)).toBe(0);
      expect(dropIndex(centres, from, centres[centres.length - 1] + 1)).toBe(centres.length - 1);
    }
  });

  it('an up or down press on the shown order always gives a permutation the room accepts', () => {
    const ids = ['p1', 'p2', 'p3', 'p4', 'p5', 'p6'];
    const rows = ids.map((id) => ({ id }));
    for (let i = 0; i < ids.length; i++) {
      for (const to of [i - 1, i + 1]) {
        const order = moveItem(ids, i, to);
        expect(inOrder(rows, order)?.map((r) => r.id)).toEqual(order);
      }
    }
  });

  it('inOrder refuses items that share an id', () => {
    expect(inOrder([{ id: 'a' }, { id: 'a' }], ['a', 'a'])).toBeNull();
  });
});
