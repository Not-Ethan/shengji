// What a set of cards is as a play (docs/rules.md section 8), for the play
// button's label (design 5.7): nothing, one unit (a single, a pair, a wider
// set, a tractor), several units of one group (a throw, when led), or cards of
// more than one group.

import type { CardId } from '../../engine/cards';
import type { Ctx } from '../../engine/order';
import { asSingleUnit, canonicalSplit, singleGroup } from '../../engine/units';

export type PlayKind = 'none' | 'single' | 'pair' | 'set' | 'tractor' | 'throw' | 'mixed';

// width and length are the unit's, or for a throw its largest unit's; 0 for
// none and mixed.
export function describePlay(cards: readonly CardId[], ctx: Ctx): { kind: PlayKind; width: number; length: number } {
  const ids = [...new Set(cards)];
  if (ids.length === 0) return { kind: 'none', width: 0, length: 0 };
  if (singleGroup(ids, ctx) === null) return { kind: 'mixed', width: 0, length: 0 };
  const unit = asSingleUnit(ids, ctx);
  if (unit === null) {
    const largest = canonicalSplit(ids, ctx)[0];
    return { kind: 'throw', width: largest.width, length: largest.length };
  }
  const { width, length } = unit;
  if (length > 1) return { kind: 'tractor', width, length };
  if (width === 1) return { kind: 'single', width, length };
  if (width === 2) return { kind: 'pair', width, length };
  return { kind: 'set', width, length };
}
