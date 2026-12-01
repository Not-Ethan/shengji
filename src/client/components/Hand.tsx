// The viewer's hand (design 5.3, 6.3, 6.4): one sorted row of full-size cards,
// trump first and tinted, then each plain suit; a gap between groups; tapped
// cards lift with a gold ring; every maximal tractor outlined in green.
//
// While burying (design 5.5, plan Task 19) the dealer's hand also holds the
// kitty: those cards carry a gold dot, and a hand too long to tap in one row
// wraps to a second row (lib/fanLayout wrappedFan). Outside the moments when
// there is something to choose the cards are shown but cannot be tapped.

import { useMemo } from 'react';
import { kindOf } from '../../engine/cards';
import type { CardId } from '../../engine/cards';
import { groupOf, sortHand } from '../../engine/order';
import type { Ctx } from '../../engine/order';
import { maximalTractors } from '../../engine/units';
import { HAND_CARD, ROW_PITCH, groupSizesOf, tractorBoxes, wrappedFan } from '../lib/fanLayout';
import type { OutlineBox } from '../lib/fanLayout';
import { PlayingCard } from './PlayingCard';

export const HAND_HEIGHT = 84;
export const HAND_PADDING = 12;
export const CARD_TOP = 9;
const BOX_TOP = CARD_TOP - 3;
const BOX_INSET = 3; // each nested outline sits this much inside the one around it

// The row the cards are laid out in: the stage's width less the side padding.
function rowWidthOf(width: number): number {
  return Math.max(HAND_CARD.width, width - 2 * HAND_PADDING);
}

function layoutOf(cards: readonly CardId[], ctx: Ctx, width: number, wrap: boolean) {
  const sorted = sortHand(cards, ctx);
  const sizes = groupSizesOf(sorted, ctx);
  // Without wrapping a step of 1 is "tappable enough": the fan stays one row.
  const fan = wrappedFan(sizes, rowWidthOf(width), HAND_CARD.width, wrap ? undefined : 0);
  return { sorted, fan };
}

// The hand's height: one row, or two when a long burying hand wraps.
export function handHeight(cards: readonly CardId[], ctx: Ctx, width: number, wrap: boolean): number {
  return HAND_HEIGHT + (layoutOf(cards, ctx, width, wrap).fan.rows - 1) * ROW_PITCH;
}

export function Hand(props: {
  cards: readonly CardId[];
  ctx: Ctx;
  selected: ReadonlySet<CardId>;
  width: number; // the stage's width; the row is this less the side padding
  onToggle(id: CardId): void;
  marked?: ReadonlySet<CardId>; // the kitty cards, marked with a gold dot
  disabled?: boolean; // nothing to choose now
  wrap?: boolean; // a second row when one row would be too tight to tap
}): React.JSX.Element {
  const { cards, ctx, selected, onToggle, marked, disabled } = props;
  const rowWidth = rowWidthOf(props.width);
  const { level, trump } = ctx;
  const wrap = props.wrap === true;

  const layout = useMemo(() => {
    const c = { level, trump };
    const { sorted, fan } = layoutOf(cards, c, props.width, wrap);
    const tractors = maximalTractors(sorted, c);
    // The outlines of each row, from that row's cards alone.
    const boxes: (OutlineBox & { row: number })[] = [];
    for (let row = 0; row < fan.rows; row++) {
      const at = sorted.map((_, i) => i).filter((i) => fan.row[i] === row);
      const rowBoxes = tractorBoxes(
        at.map((i) => sorted[i]),
        tractors,
        at.map((i) => fan.xs[i]),
        HAND_CARD.width,
      );
      for (const b of rowBoxes) boxes.push({ ...b, row });
    }
    const trumps = new Set(sorted.filter((id) => groupOf(kindOf(id), c) === 'T'));
    return { sorted, fan, boxes, trumps };
  }, [cards, level, trump, props.width, wrap]);

  const height = HAND_HEIGHT + (layout.fan.rows - 1) * ROW_PITCH;
  return (
    <div className={layout.fan.rows > 1 ? 'hand two-rows' : 'hand'} data-testid="hand" style={{ height }}>
      <div className="hand-row" style={{ width: rowWidth, height }}>
        {layout.sorted.map((id, i) => (
          <PlayingCard
            key={id}
            id={id}
            size="lg"
            trump={layout.trumps.has(id)}
            selected={selected.has(id)}
            kitty={marked?.has(id) === true}
            disabled={disabled}
            style={{ left: layout.fan.xs[i], top: CARD_TOP + layout.fan.row[i] * ROW_PITCH }}
            onTap={onToggle}
          />
        ))}
        {layout.boxes.map((b, i) => {
          // A box in the first of two rows ends where the second row's cards begin.
          const tall = b.row < layout.fan.rows - 1 ? ROW_PITCH : HAND_CARD.height + 6;
          return (
            <div
              key={i}
              className="tractor-box"
              aria-hidden="true"
              style={{
                left: b.left + b.layer * BOX_INSET,
                width: Math.max(8, b.width - 2 * b.layer * BOX_INSET),
                top: BOX_TOP + b.row * ROW_PITCH + b.layer * BOX_INSET,
                height: tall - 2 * b.layer * BOX_INSET,
              }}
            />
          );
        })}
      </div>
    </div>
  );
}
