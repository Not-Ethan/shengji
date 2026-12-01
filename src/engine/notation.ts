// Text for cards, for tests and logs (never shown to players).
// A token is a rank then a suit ("AS", "10H", "JS"); "SJ" is the small joker
// and "BJ" the big joker. Tokens are separated by whitespace.

import { BIG_JOKER, KINDS_PER_DECK, SMALL_JOKER, SUITS, cardId, kindOf, makeKind } from './cards';
import type { CardId, Kind } from './cards';

const RANK_TOKENS = ['2', '3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K', 'A'];

const TOKEN_OF_KIND: readonly string[] = (() => {
  const tokens: string[] = [];
  for (const suit of SUITS) RANK_TOKENS.forEach((rank, i) => (tokens[makeKind(suit, i + 2)] = rank + suit));
  tokens[SMALL_JOKER] = 'SJ';
  tokens[BIG_JOKER] = 'BJ';
  return tokens;
})();

const KIND_OF_TOKEN: ReadonlyMap<string, Kind> = new Map(TOKEN_OF_KIND.map((token, kind) => [token, kind] as const));

export function parseKind(token: string): Kind {
  const kind = KIND_OF_TOKEN.get(token);
  if (kind === undefined) throw new Error(`not a card: ${JSON.stringify(token)}`);
  return kind;
}

// The n-th time a kind appears it gets deck n-1, so "AS AS" is two different cards.
export function parseCards(text: string): CardId[] {
  const trimmed = text.trim();
  if (trimmed === '') return [];
  const copies = new Array<number>(KINDS_PER_DECK).fill(0);
  return trimmed.split(/\s+/).map((token) => {
    const kind = parseKind(token);
    return cardId(kind, copies[kind]++);
  });
}

export function formatCards(cards: readonly CardId[]): string {
  return cards.map((id) => TOKEN_OF_KIND[kindOf(id)]).join(' ');
}
