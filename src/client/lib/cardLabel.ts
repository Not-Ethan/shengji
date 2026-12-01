// How cards and levels are written: ranks 2–10, J, Q, K, A; the four suit
// symbols (each followed by U+FE0E so phones draw them as text, not emoji);
// what a card's face shows; a card as text; and the ordinal of a friend call.

import { BIG_JOKER, SMALL_JOKER, rankOfKind, suitOfKind } from '../../engine/cards';
import type { Kind, Suit } from '../../engine/cards';
import type { MsgKey } from '../i18n/index';

const PICTURE_RANKS: Readonly<Record<number, string>> = { 11: 'J', 12: 'Q', 13: 'K', 14: 'A' };

export function rankLabel(rank: number): string {
  return PICTURE_RANKS[rank] ?? String(rank);
}

// Levels are ranks (rules section 4).
export function levelLabel(level: number): string {
  return rankLabel(level);
}

const TEXT_STYLE = '︎';
const GLYPHS: Readonly<Record<Suit, string>> = {
  S: '♠' + TEXT_STYLE,
  H: '♥' + TEXT_STYLE,
  C: '♣' + TEXT_STYLE,
  D: '♦' + TEXT_STYLE,
};

export function suitGlyph(suit: Suit): string {
  return GLYPHS[suit];
}

export function isRedSuit(suit: Suit): boolean {
  return suit === 'H' || suit === 'D';
}

export interface CardFace {
  rank: string; // '★' for a joker
  suit: Suit | null;
  joker: 'small' | 'big' | null;
  red: boolean; // hearts, diamonds and the big joker
}

export function cardFace(kind: Kind): CardFace {
  if (kind === BIG_JOKER) return { rank: '★', suit: null, joker: 'big', red: true };
  if (kind === SMALL_JOKER) return { rank: '★', suit: null, joker: 'small', red: false };
  const suit = suitOfKind(kind)!;
  return { rank: rankLabel(rankOfKind(kind)!), suit, joker: null, red: isRedSuit(suit) };
}

// A card as text: "10♥", or the joker's name in the interface language.
export function cardText(kind: Kind, t: (key: MsgKey) => string): string {
  const face = cardFace(kind);
  if (face.joker === 'big') return t('card.bigJoker');
  if (face.joker === 'small') return t('card.smallJoker');
  return face.rank + suitGlyph(face.suit!);
}

// The ordinal messages of each unit a call can count.
const ORDINALS: Readonly<Record<'card' | 'pair' | 'set', { first: MsgKey; second: MsgKey; third: MsgKey; nth: MsgKey; last: MsgKey }>> = {
  card: { first: 'call.first', second: 'call.second', third: 'call.third', nth: 'call.nth', last: 'call.last' },
  pair: { first: 'call.firstPair', second: 'call.secondPair', third: 'call.thirdPair', nth: 'call.nthPair', last: 'call.lastPair' },
  set: { first: 'call.firstSet', second: 'call.secondSet', third: 'call.thirdSet', nth: 'call.nthSet', last: 'call.lastSet' },
};

// Which one of a call's card is meant, in the unit the call counts (rules
// 10.1–10.2): single cards for together = 1, pairs for 2, sets for 3 or more.
// "1st", "2nd", "3rd", "4th" … or "Last" in English, where the ×n beside the
// card says how many; 第2张 / 第2对 / 第2组 in Chinese.
export function callOrdinal(occurrence: number | 'last', together = 1): { key: MsgKey; params?: Record<string, number> } {
  const keys = ORDINALS[together >= 3 ? 'set' : together === 2 ? 'pair' : 'card'];
  if (occurrence === 'last') return { key: keys.last };
  if (occurrence === 1) return { key: keys.first };
  if (occurrence === 2) return { key: keys.second };
  if (occurrence === 3) return { key: keys.third };
  return { key: keys.nth, params: { n: occurrence } };
}
