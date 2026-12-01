// Setting the trump (docs/rules.md section 6).
//
// A declaration shows identical cards from the hand: one or more level cards
// (the trump suit becomes their suit) or two or more identical jokers
// (no-trump). A new declaration replaces the standing one only when it is
// stronger; the standing declarer may only reinforce with more copies of the
// same card. When nobody declared, the kitty is turned up to find the trump.

import { BIG_JOKER, KINDS_PER_DECK, SMALL_JOKER, countByKind, isJokerKind, kindOf, rankOfKind, suitOfKind } from './cards';
import type { CardId, Kind, Suit } from './cards';
import type { Trump } from './order';

export interface Declaration {
  seat: number;
  kind: Kind;
  count: number;
}

export type DeclareError =
  | 'not-identical'
  | 'not-in-hand'
  | 'not-level-or-joker'
  | 'too-few-jokers'
  | 'not-stronger'
  | 'cannot-switch';

// A level card's suit, or no-trump for jokers.
export function declarationTrump(d: { kind: Kind }): Trump {
  return suitOfKind(d.kind) ?? 'NT';
}

// Between declarations of the same size: level cards (any suit) < small jokers < big jokers.
function classOf(kind: Kind): number {
  if (kind === BIG_JOKER) return 2;
  if (kind === SMALL_JOKER) return 1;
  return 0;
}

// More cards wins; with the same count the higher class wins. Level cards of
// different suits are the same class, so neither beats the other.
export function isStronger(a: { kind: Kind; count: number }, b: { kind: Kind; count: number }): boolean {
  if (a.count !== b.count) return a.count > b.count;
  return classOf(a.kind) > classOf(b.kind);
}

// Every id is in the hand, each used at most as often as the hand holds it.
function allInHand(cards: readonly CardId[], hand: readonly CardId[]): boolean {
  const available = new Map<CardId, number>();
  for (const id of hand) available.set(id, (available.get(id) ?? 0) + 1);
  for (const id of cards) {
    const left = available.get(id);
    if (!left) return false;
    available.set(id, left - 1);
  }
  return true;
}

export function checkDeclare(
  standing: Declaration | null,
  seat: number,
  cards: readonly CardId[],
  hand: readonly CardId[],
  level: number,
): { ok: true; declaration: Declaration } | { ok: false; error: DeclareError } {
  if (cards.length === 0) return { ok: false, error: 'not-identical' };
  const kind = kindOf(cards[0]);
  for (let i = 1; i < cards.length; i++) {
    if (kindOf(cards[i]) !== kind) return { ok: false, error: 'not-identical' };
  }
  if (!allInHand(cards, hand)) return { ok: false, error: 'not-in-hand' };
  const joker = isJokerKind(kind);
  if (!joker && rankOfKind(kind) !== level) return { ok: false, error: 'not-level-or-joker' };
  if (joker && cards.length < 2) return { ok: false, error: 'too-few-jokers' };

  const declaration: Declaration = { seat, kind, count: cards.length };
  if (standing !== null) {
    if (standing.seat === seat) {
      if (kind !== standing.kind) return { ok: false, error: 'cannot-switch' };
      if (declaration.count <= standing.count) return { ok: false, error: 'not-stronger' };
    } else if (!isStronger(declaration, standing)) {
      return { ok: false, error: 'not-stronger' };
    }
  }
  return { ok: true, declaration };
}

// Every (kind, count) checkDeclare would accept from this hand right now,
// by kind in Kind order, the larger count first.
export function declareOptions(
  standing: Declaration | null,
  seat: number,
  hand: readonly CardId[],
  level: number,
): { kind: Kind; count: number }[] {
  const byKind = countByKind(hand);
  const options: { kind: Kind; count: number }[] = [];
  for (let kind = 0; kind < KINDS_PER_DECK; kind++) {
    const ids = byKind[kind];
    if (!ids) continue;
    for (let count = ids.length; count >= 1; count--) {
      if (checkDeclare(standing, seat, ids.slice(0, count), hand, level).ok) options.push({ kind, count });
    }
  }
  return options;
}

// Nobody declared (rules 6.4): turn the kitty up in order. The first level
// card fixes the trump as its suit and nothing more is turned. Otherwise the
// whole kitty is turned and the highest-ranked non-joker card (the earliest
// on ties) gives the suit; an all-joker kitty means no-trump.
export function flipKitty(kitty: readonly CardId[], level: number): { trump: Trump; revealed: CardId[] } {
  let best: { suit: Suit; rank: number } | null = null;
  for (let i = 0; i < kitty.length; i++) {
    const kind = kindOf(kitty[i]);
    const suit = suitOfKind(kind);
    const rank = rankOfKind(kind);
    if (suit === null || rank === null) continue;
    if (rank === level) return { trump: suit, revealed: kitty.slice(0, i + 1) };
    if (best === null || rank > best.rank) best = { suit, rank };
  }
  return { trump: best === null ? 'NT' : best.suit, revealed: kitty.slice() };
}
