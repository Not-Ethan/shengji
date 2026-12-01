// Where the other players sit around the felt, where their plays go, and the
// labelled trick grid of a big table (plan Task 18, design 5.3).

import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  COMPACT_CHIP,
  FULL_CHIP,
  MINI_CARD,
  compactGrid,
  playStep,
  seatLayout,
  trickSpots,
} from '../../src/client/lib/seatLayout';
import type { PlaySpot, SeatSpot } from '../../src/client/lib/seatLayout';
import { ROW_PITCH } from '../../src/client/lib/fanLayout';
import { ACTION_ROW_HEIGHT } from '../../src/client/components/ActionRow';
import { HAND_HEIGHT } from '../../src/client/components/Hand';
import { STAGE_MIN_HEIGHT } from '../../src/client/components/Stage';
import { TOP_BAR_HEIGHT } from '../../src/client/components/TopBar';

interface Box {
  left: number;
  right: number;
  top: number;
  bottom: number;
}

const chipOf = (s: SeatSpot) => (s.compact ? COMPACT_CHIP : FULL_CHIP);
const chipBox = (s: SeatSpot): Box => {
  const c = chipOf(s);
  return { left: s.x - c.width / 2, right: s.x + c.width / 2, top: s.y - c.height / 2, bottom: s.y + c.height / 2 };
};
const overlap = (a: Box, b: Box) => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;
const inside = (a: Box, width: number, height: number) => a.left >= 0 && a.top >= 0 && a.right <= width && a.bottom <= height;

// The box a play of this width takes at a play spot, its tag line included.
const TAG = 14;
function playBox(p: PlaySpot, width: number): Box {
  const left = p.align === 'left' ? p.x : p.align === 'right' ? p.x - width : p.x - width / 2;
  return { left, right: left + width, top: p.y - MINI_CARD.height / 2 - TAG, bottom: p.y + MINI_CARD.height / 2 };
}

const afterViewer = (players: number, viewer: number) =>
  Array.from({ length: players - 1 }, (_, i) => (viewer + 1 + i) % players);

// The plan's box, the phone's table area at 740 × 340 (the stage is 696 × 320
// logical px, less the top bar, action row and hand) and at 667 × 320, and a laptop.
const SIZES: [number, number][] = [
  [740, 180],
  [696, 168],
  [667, 168],
  [900, 300],
];

describe('seatLayout', () => {
  it('places every other player, in play order after the viewer, inside the box, apart on each row', () => {
    for (const [width, height] of SIZES) {
      for (let players = 4; players <= 16; players++) {
        for (const viewer of [0, Math.floor(players / 2), players - 1]) {
          const spots = seatLayout(players, viewer, width, height);
          const what = `${players} players, viewer ${viewer}, ${width}×${height}`;
          expect(spots, what).toHaveLength(players - 1);
          expect(spots.map((s) => s.seat), what).toEqual(afterViewer(players, viewer));
          const compact = players - 1 >= 8;
          for (const s of spots) {
            expect(s.compact, what).toBe(compact);
            expect(inside(chipBox(s), width, height), `${what}: seat ${s.seat} at ${s.x},${s.y}`).toBe(true);
          }
          for (let i = 0; i < spots.length; i++) {
            for (let j = i + 1; j < spots.length; j++) {
              const a = spots[i];
              const b = spots[j];
              if (a.y === b.y) expect(Math.abs(a.x - b.x), what).toBeGreaterThanOrEqual(compact ? 60 : 92);
              expect(overlap(chipBox(a), chipBox(b)), `${what}: seats ${a.seat} and ${b.seat}`).toBe(false);
            }
          }
        }
      }
    }
  });

  // While the dealer buries, a long hand (up to 48 cards at 13 players and 6
  // decks) takes two rows, and the table area above it shrinks: on the phone,
  // the 320 px stage less the top bar, the action row and the two-row hand.
  // The browser test (tests/e2e/big-tables.spec.ts) found the side columns of
  // compact chips overlapping there.
  it('keeps the chips apart above the dealer\'s two-row burying hand', () => {
    const height = STAGE_MIN_HEIGHT - TOP_BAR_HEIGHT - ACTION_ROW_HEIGHT - (HAND_HEIGHT + ROW_PITCH);
    expect(height).toBe(122);
    for (const width of [696, 667]) {
      for (let players = 4; players <= 16; players++) {
        const spots = seatLayout(players, 0, width, height);
        const what = `${players} players, ${width}×${height}`;
        for (const s of spots) expect(inside(chipBox(s), width, height), `${what}: seat ${s.seat} at ${s.x},${s.y}`).toBe(true);
        for (let i = 0; i < spots.length; i++) {
          for (let j = i + 1; j < spots.length; j++) {
            expect(overlap(chipBox(spots[i]), chipBox(spots[j])), `${what}: seats ${spots[i].seat} and ${spots[j].seat}`).toBe(false);
          }
        }
      }
    }
  });

  it('goes up the right side, right to left across the top, and down the left side', () => {
    for (let players = 4; players <= 16; players++) {
      const spots = seatLayout(players, 0, 696, 168);
      const sides = spots.map((s) => s.side);
      const firstTop = sides.indexOf('top');
      const lastTop = sides.lastIndexOf('top');
      expect(sides.slice(0, firstTop).every((s) => s === 'right')).toBe(true);
      expect(sides.slice(firstTop, lastTop + 1).every((s) => s === 'top')).toBe(true);
      expect(sides.slice(lastTop + 1).every((s) => s === 'left')).toBe(true);
      expect(sides[0]).toBe('right');
      expect(sides[sides.length - 1]).toBe('left');
      const right = spots.filter((s) => s.side === 'right');
      const top = spots.filter((s) => s.side === 'top');
      const left = spots.filter((s) => s.side === 'left');
      expect(right.length).toBe(left.length);
      for (let i = 1; i < right.length; i++) expect(right[i].y).toBeLessThan(right[i - 1].y); // upwards
      for (let i = 1; i < top.length; i++) expect(top[i].x).toBeLessThan(top[i - 1].x); // leftwards
      for (let i = 1; i < left.length; i++) expect(left[i].y).toBeGreaterThan(left[i - 1].y); // downwards
      for (const s of right) expect(s.x).toBeGreaterThan(696 / 2);
      for (const s of left) expect(s.x).toBeLessThan(696 / 2);
    }
  });

  it('seats six players as in the mockup: one at each side, three across the top', () => {
    const spots = seatLayout(6, 2, 696, 168);
    expect(spots.map((s) => s.side)).toEqual(['right', 'top', 'top', 'top', 'left']);
    expect(spots.map((s) => s.seat)).toEqual([3, 4, 5, 0, 1]);
    expect(spots[2].x).toBeCloseTo(696 / 2); // the middle of the top row faces the viewer
  });

  // A compact chip's name line: "Player12" in 10.5 px bold is about 50 px,
  // inside 5 px of padding and a 1 px border on each side.
  it('makes compact chips wide enough for an eight-letter name', () => {
    expect(COMPACT_CHIP.width - 2 * 5 - 2).toBeGreaterThanOrEqual(54);
  });

  it('seats four players right, opposite and left', () => {
    expect(seatLayout(4, 3, 696, 168).map((s) => [s.seat, s.side])).toEqual([
      [0, 'right'],
      [1, 'top'],
      [2, 'left'],
    ]);
  });
});

describe('trickSpots', () => {
  it('keeps every play clear of the chips, of the other plays and of the points line, at its widest', () => {
    for (const [width, height] of SIZES) {
      for (let players = 4; players <= 8; players++) {
        const spots = seatLayout(players, 0, width, height);
        const { own, seats, pot } = trickSpots(spots, width, height);
        expect(seats).toHaveLength(spots.length);
        const plays = [own, ...seats].map((p) => playBox(p, p.maxWidth));
        const potBox: Box = { left: pot.x - 60, right: pot.x + 60, top: pot.y - 6, bottom: pot.y + 6 };
        const what = `${players} players, ${width}×${height}`;
        for (const [i, a] of plays.entries()) {
          expect(inside(a, width, height), `${what}: play ${i}`).toBe(true);
          expect(overlap(a, potBox), `${what}: play ${i} and the points`).toBe(false);
          for (const s of spots) expect(overlap(a, chipBox(s)), `${what}: play ${i} and seat ${s.seat}`).toBe(false);
          for (const [j, b] of plays.entries()) if (j > i) expect(overlap(a, b), `${what}: plays ${i} and ${j}`).toBe(false);
        }
        for (const p of [own, ...seats]) expect(p.maxWidth, what).toBeGreaterThanOrEqual(MINI_CARD.width + 4 * 16);
      }
    }
  });

  it('puts the viewer\'s play at the bottom centre', () => {
    const { own } = trickSpots(seatLayout(5, 0, 696, 168), 696, 168);
    expect(own.x).toBeCloseTo(348);
    expect(own.align).toBe('center');
    expect(own.y + MINI_CARD.height / 2).toBeLessThanOrEqual(168);
    expect(own.y).toBeGreaterThan(168 / 2);
  });
});

describe('playStep', () => {
  it('overlaps cards by the natural step while they fit, and squeezes them when they do not', () => {
    expect(playStep(1, 100, 30, 16)).toBe(16);
    expect(playStep(2, 100, 30, 16)).toBe(16);
    expect(playStep(5, 100, 30, 16)).toBe(16); // 30 + 4 × 16 = 94
    const step = playStep(12, 100, 30, 16);
    expect(step).toBeLessThan(16);
    expect(30 + 11 * step).toBeLessThanOrEqual(100);
  });

  it('never squeezes below a few pixels', () => {
    expect(playStep(40, 60, 30, 16)).toBeGreaterThanOrEqual(3);
  });
});

describe('compactGrid', () => {
  it('fits one cell per seat inside the centre of a big table', () => {
    for (const [width, height] of SIZES) {
      for (let players = 9; players <= 16; players++) {
        for (const cards of [1, 2, 4, 8]) {
          const g = compactGrid(players, cards, width, height);
          const what = `${players} players, ${cards} cards, ${width}×${height}`;
          expect(g.columns * g.rows, what).toBeGreaterThanOrEqual(players);
          expect(g.left, what).toBeGreaterThanOrEqual(COMPACT_CHIP.width);
          expect(g.left + g.columns * g.cellWidth, what).toBeLessThanOrEqual(width - COMPACT_CHIP.width);
          expect(g.top, what).toBeGreaterThanOrEqual(COMPACT_CHIP.height);
          expect(g.top + g.rows * g.cellHeight, what).toBeLessThanOrEqual(height);
          expect(g.cardHeight, what).toBeGreaterThanOrEqual(20);
          expect(g.cardHeight + g.labelHeight, what).toBeLessThanOrEqual(g.cellHeight);
          expect(g.cardWidth + (cards - 1) * g.step, what).toBeLessThanOrEqual(g.cellWidth);
          expect(g.step, what).toBeGreaterThanOrEqual(cards > 1 ? 3 : 0);
        }
      }
    }
  });

  // Each cell is labelled with its player's name: a single card per play must
  // not squeeze 16 cells into one row of 33 px cells that show "Play…".
  it('gives every cell room for a name of eight letters or so (60 px)', () => {
    for (const [width, height] of SIZES) {
      for (let players = 9; players <= 16; players++) {
        for (const cards of [1, 2, 4, 8]) {
          const g = compactGrid(players, cards, width, height);
          expect(g.cellWidth, `${players} players, ${cards} cards, ${width}×${height}`).toBeGreaterThanOrEqual(60);
        }
      }
    }
  });

  it('still shows single cards at full size at sixteen players', () => {
    const g = compactGrid(16, 1, 667, 168);
    expect(g.cardHeight).toBe(34);
    expect(g.rows).toBe(2);
  });

  it('leaves room above the grid for the points line', () => {
    const g = compactGrid(16, 2, 696, 168);
    expect(g.lineY).toBeGreaterThanOrEqual(COMPACT_CHIP.height);
    expect(g.lineY).toBeLessThan(g.top);
  });
});

describe('review probes', () => {
  it('the trick grid still fits a long throw at the biggest tables', () => {
    for (const [width, height] of SIZES) {
      for (const players of [9, 12, 16]) {
        for (const cards of [13, 26, 33]) {
          const g = compactGrid(players, cards, width, height);
          const what = `${players} players, ${cards} cards, ${width}×${height}`;
          expect(g.columns * g.rows, what).toBeGreaterThanOrEqual(players);
          expect(g.cardWidth + (cards - 1) * g.step, what).toBeLessThanOrEqual(g.cellWidth);
          expect(g.top + g.rows * g.cellHeight, what).toBeLessThanOrEqual(height);
        }
      }
    }
  });

  // Task 21 review: the layout maths and the stylesheet must agree on the
  // compact chip's size, or the overlap test above checks boxes the browser
  // does not draw.
  it('table.css draws the compact chip at COMPACT_CHIP and the compact felt below the top row', () => {
    const css = readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), '../../src/client/styles/table.css'), 'utf8');
    const block = (selector: string): string => {
      const at = css.indexOf(`\n${selector} {`);
      expect(at, selector).toBeGreaterThanOrEqual(0);
      return css.slice(at, css.indexOf('}', at));
    };
    const px = (body: string, prop: string): number => Number(new RegExp(`\\n\\s*${prop}:\\s*([\\d.]+)px`).exec(body)?.[1]);
    const chip = block('.seat.compact');
    expect({ width: px(chip, 'width'), height: px(chip, 'height') }).toEqual({ ...COMPACT_CHIP });
    // The compact felt starts below the top row of chips (EDGE 1 + chip height).
    expect(px(block('.felt.compact'), 'top')).toBeGreaterThanOrEqual(1 + COMPACT_CHIP.height);
    // The two lines of a compact chip (name 10.5 px, level 9 px, line-height
    // 1.2) fit inside its padding and border, also with the turn's thicker border.
    const content = (10.5 + 9) * 1.2;
    expect(content + 2 * 1 + 2 * 1).toBeLessThanOrEqual(COMPACT_CHIP.height);
    expect(content + 2 * 0.5 + 2 * 1.5).toBeLessThanOrEqual(COMPACT_CHIP.height);
  });

  it('a 16-card play beside a full chip stays within its spot', () => {
    for (const [width, height] of SIZES) {
      for (let players = 4; players <= 8; players++) {
        const spots = seatLayout(players, players - 1, width, height);
        const { own, seats } = trickSpots(spots, width, height);
        for (const p of [own, ...seats]) {
          const step = playStep(16, p.maxWidth, MINI_CARD.width, 16);
          expect(MINI_CARD.width + 15 * step, `${players} players ${width}×${height}`).toBeLessThanOrEqual(p.maxWidth);
        }
      }
    }
  });
});
