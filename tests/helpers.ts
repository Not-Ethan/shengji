// Shorthands shared by the engine and room tests.

import type { CardId } from '../src/engine/cards';
import { parseCards, parseKind } from '../src/engine/notation';
import type { Ctx, Trump } from '../src/engine/order';
import { dealOne } from '../src/engine/round';
import type { RoundState } from '../src/engine/round';
import { asSingleUnit, canonicalSplit } from '../src/engine/units';
import type { Unit } from '../src/engine/units';

// c('AS AS 10H SJ BJ'): cards from text; the n-th repeat of a kind gets deck n-1.
export const c: (text: string) => CardId[] = parseCards;

// ctx(7, 'S'): level rank 7, trump spades. ctx(7, 'NT') is no-trump.
export const ctx = (level: number, trump: Trump): Ctx => ({ level, trump });

// k('7H'): the kind of one card token.
export const k = parseKind;

// unit('5H 5H 6H 6H', x): the cards as one unit; throws when they are not exactly one unit.
export const unit = (text: string, x: Ctx): Unit => {
  const u = asSingleUnit(c(text), x);
  if (!u) throw new Error('not a unit: ' + text);
  return u;
};

// split('3D 3D 3D 2D 2D', x): the canonical split of cards of one group, largest unit first.
export const split = (text: string, x: Ctx): Unit[] => canonicalSplit(c(text), x);

// stackedDeck(['AS KS', '3H 4H', …], '2S BJ'): a deck that deals exactly these
// hands (seat by seat, one card per seat per tick) and leaves this kitty.
// All the text is parsed together, so repeats of a kind across hands get
// different decks. The hands must all have the same size.
export function stackedDeck(hands: string[], kitty: string): CardId[] {
  const parsed = hands.map((hand) => hand.trim().split(/\s+/).filter((t) => t !== '').length);
  const size = parsed[0] ?? 0;
  if (parsed.some((n) => n !== size)) throw new Error(`stackedDeck: hands of different sizes: ${parsed.join(', ')}`);
  const ids = c([...hands, kitty].join(' '));
  const stock: CardId[] = [];
  for (let tick = 0; tick < size; tick++) {
    for (let seat = 0; seat < hands.length; seat++) stock.push(ids[seat * size + tick]);
  }
  return [...stock, ...ids.slice(hands.length * size)];
}

// dealOne until the deal is over and the declaration window is open.
export function dealAll(state: RoundState): RoundState {
  let s = state;
  while (s.phase === 'dealing') s = dealOne(s);
  return s;
}
