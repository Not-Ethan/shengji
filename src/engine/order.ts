// Card order for a round (docs/rules.md section 7) and the display order of a
// hand (design section 6.4).
//
// Every card belongs to one group: TRUMP ('T') or one plain suit. Inside a
// group, cards are ranked by position, consecutive integers from 0 (lowest).
// Plain groups and the trump suit skip the level rank, so the ranks on either
// side of it are neighbours.
//
//   plain group, or the trump suit X:   2 .. A without the level rank -> 0..11
//   TRUMP, trump is a suit X:           off-suit level cards -> 12, level card of X -> 13,
//                                       small joker -> 14, big joker -> 15
//   TRUMP, no-trump:                    every level card -> 0, small joker -> 1, big joker -> 2

import { SMALL_JOKER, SUITS, kindOf, rankOfKind, suitOfKind } from './cards';
import type { CardId, Kind, Suit } from './cards';

export type Trump = Suit | 'NT';
export type Group = Suit | 'T';
export interface Ctx {
  level: number;
  trump: Trump;
}

export function groupOf(kind: Kind, ctx: Ctx): Group {
  const suit = suitOfKind(kind);
  if (suit === null || suit === ctx.trump || rankOfKind(kind) === ctx.level) return 'T';
  return suit;
}

// Position of a non-level rank among 2..A once the level rank is taken out.
function plainPos(rank: number, level: number): number {
  return rank - 2 - (rank > level ? 1 : 0);
}

export function positionOf(kind: Kind, ctx: Ctx): number {
  const noTrump = ctx.trump === 'NT';
  const suit = suitOfKind(kind);
  const rank = rankOfKind(kind);
  if (suit === null || rank === null) {
    const small = kind === SMALL_JOKER;
    if (noTrump) return small ? 1 : 2;
    return small ? 14 : 15;
  }
  if (rank === ctx.level) {
    if (noTrump) return 0;
    return suit === ctx.trump ? 13 : 12;
  }
  return plainPos(rank, ctx.level);
}

// The cards of one group, in the order given.
export function cardsInGroup(cards: readonly CardId[], group: Group, ctx: Ctx): CardId[] {
  return cards.filter((id) => groupOf(kindOf(id), ctx) === group);
}

// Plain suits alternate colour where possible.
const PLAIN_SUIT_ORDER: Readonly<Record<Trump, readonly Suit[]>> = {
  S: ['H', 'C', 'D'],
  H: ['S', 'D', 'C'],
  C: ['H', 'S', 'D'],
  D: ['S', 'H', 'C'],
  NT: ['S', 'H', 'C', 'D'],
};

export function plainSuitOrder(trump: Trump): Suit[] {
  return PLAIN_SUIT_ORDER[trump].slice();
}

// TRUMP first, then each plain suit in plainSuitOrder; inside a group the
// highest position first. Off-suit level cards share a position and are
// ordered S, H, C, D. Identical cards sit together, lowest id first.
export function sortHand(cards: readonly CardId[], ctx: Ctx): CardId[] {
  const blockOf: Record<string, number> = { T: 0 };
  plainSuitOrder(ctx.trump).forEach((suit, i) => (blockOf[suit] = i + 1));
  const keyed = cards.map((id) => {
    const kind = kindOf(id);
    const suit = suitOfKind(kind);
    return {
      id,
      block: blockOf[groupOf(kind, ctx)],
      position: positionOf(kind, ctx),
      suit: suit === null ? -1 : SUITS.indexOf(suit),
    };
  });
  keyed.sort((a, b) => a.block - b.block || b.position - a.position || a.suit - b.suit || a.id - b.id);
  return keyed.map((entry) => entry.id);
}
