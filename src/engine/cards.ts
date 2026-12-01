// Cards as numbers (docs/rules.md section 3).
//
// A kind is one of the 54 distinct cards: suitIndex * 13 + (rank - 2) for the
// suits S, H, C, D and ranks 2..14 (J=11, Q=12, K=13, A=14), then 52 for the
// small joker and 53 for the big joker. A card id tells the D identical copies
// of a kind apart: id = deck * 54 + kind.

export type Suit = 'S' | 'H' | 'C' | 'D';
export const SUITS: readonly Suit[] = ['S', 'H', 'C', 'D'];

export type CardId = number;
export type Kind = number;

export const KINDS_PER_DECK = 54;
export const SMALL_JOKER: Kind = 52;
export const BIG_JOKER: Kind = 53;

const RANKS_PER_SUIT = 13;

export function makeKind(suit: Suit, rank: number): Kind {
  const suitIndex = SUITS.indexOf(suit);
  if (suitIndex < 0) throw new RangeError(`unknown suit: ${String(suit)}`);
  if (!Number.isInteger(rank) || rank < 2 || rank > 14) throw new RangeError(`rank must be an integer 2..14, got ${rank}`);
  return suitIndex * RANKS_PER_SUIT + (rank - 2);
}

export function cardId(kind: Kind, deck: number): CardId {
  return deck * KINDS_PER_DECK + kind;
}

export function kindOf(id: CardId): Kind {
  return id % KINDS_PER_DECK;
}

export function isJokerKind(kind: Kind): boolean {
  return kind === SMALL_JOKER || kind === BIG_JOKER;
}

export function suitOfKind(kind: Kind): Suit | null {
  return kind >= SMALL_JOKER ? null : SUITS[Math.floor(kind / RANKS_PER_SUIT)];
}

export function rankOfKind(kind: Kind): number | null {
  return kind >= SMALL_JOKER ? null : (kind % RANKS_PER_SUIT) + 2;
}

// Every 5 is worth 5, every 10 and every K is worth 10; nothing else scores.
export function pointsOfKind(kind: Kind): number {
  const rank = rankOfKind(kind);
  if (rank === 5) return 5;
  if (rank === 10 || rank === 13) return 10;
  return 0;
}

export function pointsOf(cards: readonly CardId[]): number {
  let total = 0;
  for (const id of cards) total += pointsOfKind(kindOf(id));
  return total;
}

export function buildDeck(decks: number): CardId[] {
  return Array.from({ length: decks * KINDS_PER_DECK }, (_, id) => id);
}

// Fisher–Yates on a copy. rng() must return a number in [0, 1).
export function shuffle<T>(items: readonly T[], rng: () => number): T[] {
  const out = items.slice();
  for (let i = out.length - 1; i > 0; i--) {
    const r = rng();
    if (!(r >= 0 && r < 1)) throw new RangeError(`rng() must return a number in [0, 1), got ${r}`);
    const j = Math.floor(r * (i + 1));
    const held = out[i];
    out[i] = out[j];
    out[j] = held;
  }
  return out;
}

// kind -> the ids of that kind, ascending.
export function countByKind(cards: readonly CardId[]): Record<number, CardId[]> {
  const byKind: Record<number, CardId[]> = {};
  for (const id of [...cards].sort((a, b) => a - b)) {
    const kind = kindOf(id);
    (byKind[kind] ??= []).push(id);
  }
  return byKind;
}

// `from` without the ids in `remove`, in the original order. Each id in
// `remove` takes away one occurrence; an id that is not there throws.
export function removeCards(from: readonly CardId[], remove: readonly CardId[]): CardId[] {
  const pending = new Map<CardId, number>();
  for (const id of remove) pending.set(id, (pending.get(id) ?? 0) + 1);
  const out: CardId[] = [];
  for (const id of from) {
    const left = pending.get(id);
    if (left) {
      if (left === 1) pending.delete(id);
      else pending.set(id, left - 1);
    } else {
      out.push(id);
    }
  }
  if (pending.size > 0) throw new Error(`cards not found: ${[...pending.keys()].join(', ')}`);
  return out;
}
