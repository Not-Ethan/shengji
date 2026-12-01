// Where things sit in the table area (design 5.3), in the stage's logical px.
//
// The viewer sits at the bottom, without a chip. The others go round the felt
// in play order: up the right side, right to left across the top, down the
// left side (counter-clockwise, as in the mockup, where the turn passes from
// the viewer to the player on their right).
//
// Up to 7 others get full chips (name, level, cards, points, badges): one at
// each side and the rest across the top. Each play is drawn next to its seat:
// below a top chip, inward of a side chip, and the viewer's at the bottom
// centre. The table area is short (168 px on a phone), so it is cut into bands
// that never overlap: the top chips and their plays, then one line for the
// points, then the side chips with their plays and the viewer's play.
//
// 8 or more others get compact chips (name, level, dots) in rows along the top
// and down both sides, and the trick becomes a labelled grid in the centre.

export interface SeatSpot {
  seat: number;
  x: number; // centre of the chip
  y: number;
  side: 'top' | 'left' | 'right';
  compact: boolean;
}

export const FULL_CHIP = { width: 104, height: 40 } as const;
// Wide enough for a name of eight letters or so (table.css .seat.compact).
// 28 px tall: three of them still fit down each side, under the top row, above
// the dealer's two-row burying hand (a 122 px table area on the phone).
export const COMPACT_CHIP = { width: 68, height: 28 } as const;
// The cards of a play beside a full chip (mockup .c.mc).
export const MINI_CARD = { width: 30, height: 42 } as const;
export const MINI_STEP = 16;
// The label above a play ("Led", "Winning").
export const TAG_HEIGHT = 14;
// From this many other players on, chips are compact.
export const COMPACT_FROM = 8;

const EDGE = 1; // kept free at the area's edges
const TOP_PITCH_FULL = 150;
const TOP_PITCH_COMPACT = 80;
const ROW_GAP = 4;
const PLAY_GAP = 8; // between a side chip and its play
const OWN_MAX_WIDTH = 160; // the viewer's play
const SEAT_MAX_WIDTH = 160;
const POT_HALF_HEIGHT = 6;

function chipFor(compact: boolean): { width: number; height: number } {
  return compact ? COMPACT_CHIP : FULL_CHIP;
}

// `count` positions centred on `centre`, `pitch` apart at most and within `span`.
function spread(count: number, centre: number, span: number, maxPitch: number): number[] {
  if (count <= 0) return [];
  if (count === 1) return [centre];
  const pitch = Math.min(maxPitch, span / (count - 1));
  const first = centre - (pitch * (count - 1)) / 2;
  return Array.from({ length: count }, (_, i) => first + pitch * i);
}

// The top row's line, and where a full table's top plays end.
const topRowY = (compact: boolean): number => EDGE + chipFor(compact).height / 2;
const topPlayY = (): number => topRowY(false) + FULL_CHIP.height / 2 + 2 + TAG_HEIGHT + MINI_CARD.height / 2;
const topBandBottom = (): number => topPlayY() + MINI_CARD.height / 2;

// The side chips of a full table: low enough that their plays (tags included)
// start below the top plays; on a tall area, a little below the middle.
function fullSideY(height: number): number {
  const clear = topBandBottom() + TAG_HEIGHT + MINI_CARD.height / 2;
  return Math.min(Math.max(0.58 * height, clear), height - EDGE - FULL_CHIP.height / 2);
}

export function seatLayout(players: number, viewerSeat: number, width: number, height: number): SeatSpot[] {
  const others = players - 1;
  if (others <= 0) return [];
  const order = Array.from({ length: others }, (_, i) => (viewerSeat + 1 + i) % players);
  const compact = others >= COMPACT_FROM;
  const chip = chipFor(compact);
  const perSide = compact ? (others <= 10 ? 2 : 3) : others >= 2 ? 1 : 0;
  const onTop = others - 2 * perSide;

  const leftX = EDGE + chip.width / 2;
  const rightX = width - leftX;
  const topY = topRowY(compact);

  // Side rows, top to bottom.
  let sideYs: number[];
  if (!compact) {
    sideYs = perSide > 0 ? [fullSideY(height)] : [];
  } else {
    const first = topY + chip.height + ROW_GAP;
    const last = height - EDGE - chip.height / 2;
    sideYs = Array.from({ length: perSide }, (_, i) => (perSide === 1 ? last : first + ((last - first) * i) / (perSide - 1)));
  }
  // The top row, left to right.
  const topXs = spread(onTop, width / 2, rightX - leftX, compact ? TOP_PITCH_COMPACT : TOP_PITCH_FULL);

  const places: { x: number; y: number; side: SeatSpot['side'] }[] = [
    ...[...sideYs].reverse().map((y) => ({ x: rightX, y, side: 'right' as const })),
    ...[...topXs].reverse().map((x) => ({ x, y: topY, side: 'top' as const })),
    ...sideYs.map((y) => ({ x: leftX, y, side: 'left' as const })),
  ];
  return order.map((seat, i) => ({ seat, ...places[i], compact }));
}

// ---------------------------------------------------------------------------
// Plays beside full chips.

export interface PlaySpot {
  x: number; // the anchor: the cards' centre, or their left or right edge (see align)
  y: number; // the cards' vertical centre
  align: 'center' | 'left' | 'right';
  maxWidth: number; // the cards may spread this wide without touching anything
}

// Where each seat's play goes at a full table, the viewer's own play, and the
// centre of the line that shows the trick's points.
export function trickSpots(
  spots: readonly SeatSpot[],
  width: number,
  height: number,
): { own: PlaySpot; seats: PlaySpot[]; pot: { x: number; y: number } } {
  const ownY = height - EDGE - MINI_CARD.height / 2;
  const own: PlaySpot = { x: width / 2, y: ownY, align: 'center', maxWidth: OWN_MAX_WIDTH };
  const topXs = spots.filter((s) => s.side === 'top').map((s) => s.x);
  const seats = spots.map((s): PlaySpot => {
    if (s.side === 'top') {
      const nearest = Math.min(...topXs.filter((x) => x !== s.x).map((x) => Math.abs(x - s.x)), Infinity);
      const toEdge = 2 * (Math.min(s.x, width - s.x) - EDGE);
      return { x: s.x, y: topPlayY(), align: 'center', maxWidth: Math.min(SEAT_MAX_WIDTH, nearest - 10, toEdge) };
    }
    const inner = FULL_CHIP.width / 2 + PLAY_GAP;
    const room = width / 2 - OWN_MAX_WIDTH / 2 - PLAY_GAP - (EDGE + FULL_CHIP.width + PLAY_GAP);
    const maxWidth = Math.min(SEAT_MAX_WIDTH, room);
    return s.side === 'left'
      ? { x: s.x + inner, y: s.y, align: 'left', maxWidth }
      : { x: s.x - inner, y: s.y, align: 'right', maxWidth };
  });
  const ownTop = ownY - MINI_CARD.height / 2 - TAG_HEIGHT;
  const potY = Math.max((topBandBottom() + ownTop) / 2, topBandBottom() + POT_HALF_HEIGHT);
  return { own, seats, pot: { x: width / 2, y: potY } };
}

// The step between overlapping cards so that `count` of them fit in
// `maxWidth`: the natural step while they fit, never below 3 px.
export function playStep(count: number, maxWidth: number, cardWidth: number, naturalStep: number): number {
  if (count <= 1) return naturalStep;
  const fit = (maxWidth - cardWidth) / (count - 1);
  return Math.max(3, Math.min(naturalStep, Math.floor(fit * 2) / 2));
}

// ---------------------------------------------------------------------------
// The trick grid of a big table.

export interface CompactGrid {
  left: number; // the grid's top-left corner
  top: number;
  columns: number;
  rows: number;
  cellWidth: number;
  cellHeight: number;
  labelHeight: number; // the name above each play
  cardWidth: number;
  cardHeight: number;
  step: number; // between a play's overlapping cards
  lineY: number; // centre of the points line above the grid
}

const GRID_LABEL = 11;
const GRID_LINE = 14; // the points line
const GRID_PAD = 3; // inside a cell, around its cards
const GRID_CARD_MAX = 34;
const GRID_CARD_MIN = 20;
const GRID_CARD_RATIO = 0.7;
const GRID_NAME_WIDTH = 60; // a cell this wide shows a name of eight letters or so

// One cell per seat (so the grid does not move as plays arrive), in the
// centre between the side columns and below the top row. Picks the number of
// rows that shows the cards largest: tall cards for short plays, more rows
// and so wider cells when the plays are long. Cells too narrow for a name
// ("Play…") are taken only when no layout has room for the names; between
// equally good layouts, the one with fewer rows.
export function compactGrid(players: number, cardsPerPlay: number, width: number, height: number): CompactGrid {
  const left = EDGE + COMPACT_CHIP.width + 6;
  const right = width - left;
  const lineTop = EDGE + COMPACT_CHIP.height + ROW_GAP;
  const top = lineTop + GRID_LINE;
  const gridWidth = right - left;
  const gridHeight = height - EDGE - top;
  const cards = Math.max(1, cardsPerPlay);

  let best: CompactGrid | null = null;
  let bestScore = -Infinity;
  let bestNamed = false;
  for (let rows = 1; rows <= players; rows++) {
    const columns = Math.ceil(players / rows);
    const cellWidth = gridWidth / columns;
    const cellHeight = gridHeight / rows;
    let cardHeight = Math.min(GRID_CARD_MAX, Math.floor(cellHeight - GRID_LABEL - GRID_PAD));
    if (cardHeight < GRID_CARD_MIN) break;
    let cardWidth = Math.round(cardHeight * GRID_CARD_RATIO);
    // Very narrow cells (one row of many seats): shrink the card to the cell.
    if (cardWidth > cellWidth - GRID_PAD) {
      cardWidth = Math.floor(cellWidth - GRID_PAD);
      cardHeight = Math.round(cardWidth / GRID_CARD_RATIO);
      if (cardHeight < GRID_CARD_MIN) continue;
    }
    const natural = Math.round(cardWidth * 0.5);
    const step = cards === 1 ? 0 : Math.max(0, Math.min(natural, Math.floor((cellWidth - GRID_PAD - cardWidth) / (cards - 1))));
    const score = cards === 1 ? cardHeight : Math.min(cardHeight / GRID_CARD_MAX, step / natural);
    if (step < 3 && cards > 1) continue;
    const named = cellWidth >= GRID_NAME_WIDTH;
    if ((named && !bestNamed) || (named === bestNamed && score > bestScore)) {
      bestScore = score;
      bestNamed = named;
      best = {
        left,
        top,
        columns,
        rows,
        cellWidth,
        cellHeight,
        labelHeight: GRID_LABEL,
        cardWidth,
        cardHeight,
        step,
        lineY: lineTop + GRID_LINE / 2,
      };
    }
  }
  if (best !== null) return best;
  // Nothing reads well (an absurdly long play): the most rows that still fit, cards squeezed.
  const rows = Math.max(1, Math.min(players, Math.floor(gridHeight / (GRID_CARD_MIN + GRID_LABEL + GRID_PAD))));
  const columns = Math.ceil(players / rows);
  const cellWidth = gridWidth / columns;
  const cardWidth = Math.round(GRID_CARD_MIN * GRID_CARD_RATIO);
  return {
    left,
    top,
    columns,
    rows,
    cellWidth,
    cellHeight: gridHeight / rows,
    labelHeight: GRID_LABEL,
    cardWidth,
    cardHeight: GRID_CARD_MIN,
    step: cards === 1 ? 0 : Math.max(0, (cellWidth - GRID_PAD - cardWidth) / (cards - 1)),
    lineY: lineTop + GRID_LINE / 2,
  };
}
