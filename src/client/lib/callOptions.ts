// The friend-call picker (design 5.6; rules 10.1): which copies a call may
// name, how many may be played together, how a call is labelled, the calls the
// panel starts from, and what the panel tells the dealer about each call.

import { BIG_JOKER, SMALL_JOKER, kindOf, makeKind, rankOfKind, suitOfKind } from '../../engine/cards';
import type { CardId, Kind, Suit } from '../../engine/cards';
import { checkCalls } from '../../engine/friends';
import type { Call } from '../../engine/friends';
import { plainSuitOrder } from '../../engine/order';
import type { Ctx } from '../../engine/order';
import type { TableMath } from '../../engine/table';
import type { MsgKey } from '../i18n/index';
import { callOrdinal, cardFace, suitGlyph } from './cardLabel';
import type { Hint } from './hint';

// Which occurrence: 1st … floor(decks / together), and "last" for single cards.
export function occurrenceOptions(together: number, decks: number): (number | 'last')[] {
  const most = Math.floor(decks / together);
  const options: (number | 'last')[] = Array.from({ length: Math.max(0, most) }, (_, i) => i + 1);
  if (together === 1) options.push('last');
  return options;
}

// How many copies played together: 1 … decks.
export function togetherOptions(decks: number): number[] {
  return Array.from({ length: Math.max(0, decks) }, (_, i) => i + 1);
}

// "1st", "2nd", "3rd", "4th" … or "Last", in the call's unit: single cards,
// pairs or sets (第2张 / 第2对 / 第2组).
export function callLabel(call: Call): { ordinalKey: MsgKey; ordinalParams?: Record<string, number> } {
  const ordinal = callOrdinal(call.occurrence, call.together);
  return ordinal.params === undefined ? { ordinalKey: ordinal.key } : { ordinalKey: ordinal.key, ordinalParams: ordinal.params };
}

// The label of a "which copy" button: short, as up to nine share a row.
export function copyLabel(occurrence: number | 'last'): { key: MsgKey; params?: Record<string, number> } {
  if (occurrence === 'last') return { key: 'pick.last' };
  if (occurrence === 1) return { key: 'pick.first' };
  if (occurrence === 2) return { key: 'pick.second' };
  if (occurrence === 3) return { key: 'pick.third' };
  return { key: 'pick.nth', params: { n: occurrence } };
}

// The label of a "played together" choice: one card, pair, three, then ×n.
export function togetherLabel(together: number): { key: MsgKey; params?: Record<string, number> } {
  if (together === 1) return { key: 'call.one' };
  if (together === 2) return { key: 'call.pair' };
  if (together === 3) return { key: 'call.three' };
  return { key: 'call.together', params: { n: together } };
}

// The picker's two rows: a rank 2–14 and a suit, or one of the jokers.
export type CallSuit = Suit | 'SJ' | 'BJ';

export function kindOfParts(rank: number, suit: CallSuit): Kind {
  if (suit === 'SJ') return SMALL_JOKER;
  if (suit === 'BJ') return BIG_JOKER;
  return makeKind(suit, rank);
}

export function partsOfKind(kind: Kind): { rank: number | null; suit: CallSuit } {
  if (kind === SMALL_JOKER) return { rank: null, suit: 'SJ' };
  if (kind === BIG_JOKER) return { rank: null, suit: 'BJ' };
  return { rank: rankOfKind(kind), suit: suitOfKind(kind)! };
}

// The calls the panel starts from: the highest card of each plain suit (the
// ace, or the king when aces are the level cards), then the next rank down,
// first copy, one card each, never two alike.
export function defaultCalls(count: number, ctx: Ctx): Call[] {
  const suits = plainSuitOrder(ctx.trump);
  const calls: Call[] = [];
  for (let rank = 14; rank >= 2 && calls.length < count; rank--) {
    if (rank === ctx.level) continue;
    for (const suit of suits) {
      if (calls.length === count) break;
      calls.push({ kind: makeKind(suit, rank), together: 1, occurrence: 1 });
    }
  }
  return calls;
}

// The call with a new number played together, its copy kept when still
// allowed, else the nearest allowed one ("last" becomes the first).
export function withTogether(call: Call, together: number, decks: number): Call {
  const most = Math.max(1, Math.floor(decks / together));
  const occurrence = call.occurrence === 'last' ? (together === 1 ? 'last' : 1) : Math.min(call.occurrence, most);
  return { kind: call.kind, together, occurrence };
}

// Whether the dealer holds at least one copy of the called card (what
// everyone will be told, from the hand after burying).
export function dealerHolds(call: Call, hand: readonly CardId[]): boolean {
  return hand.some((id) => kindOf(id) === call.kind);
}

// Too few copies outside the dealer's hand for anyone else ever to answer the
// call: a numbered call needs `together` copies per occurrence, "last" needs
// one (rules 10.2). Buried copies are not counted against it, so a call this
// says can be answered may still never be.
export function neverAnswered(call: Call, hand: readonly CardId[], decks: number): boolean {
  const outside = decks - hand.filter((id) => kindOf(id) === call.kind).length;
  if (call.occurrence === 'last') return outside <= 0;
  return Math.floor(outside / call.together) < call.occurrence;
}

// The hint line while the dealer picks the calls: how the call being picked
// is answered (rules 10.2). The dealer's own copies never count. A first
// single goes to the first other player to play the card; an nth single to
// whoever plays the nth copy; "last" to whoever plays the last copy outside
// the dealer's hand; copies played together count only when they are played
// together in one play, and the ordinal then counts pairs or sets. The card is
// a parameter (a joker's name is a message key, translated by hintText).
export function callHint(call: Call): Hint {
  const card: Record<string, string> =
    call.kind === SMALL_JOKER ? { cardKey: 'card.smallJoker' } : call.kind === BIG_JOKER ? { cardKey: 'card.bigJoker' } : { card: cardFace(call.kind).rank + suitGlyph(suitOfKind(call.kind)!) };
  const ordinal = callOrdinal(call.occurrence, call.together);
  const ordinalParams = { ordinalKey: ordinal.key, ...ordinal.params };
  if (call.together > 1) return { key: 'call.hint.together', params: { ...card, count: call.together, ...ordinalParams } };
  if (call.occurrence === 'last') return { key: 'call.hint.last', params: card };
  if (call.occurrence === 1) return { key: 'call.hint.first', params: card };
  return { key: 'call.hint.nth', params: { ...card, ...ordinalParams } };
}

// The first thing to tell the dealer about the calls: two alike (they cannot
// be sent), then the first call nobody else can answer (a warning only: a
// dealer may choose to play alone).
export function callProblem(calls: readonly Call[], hand: readonly CardId[], math: TableMath): Hint | null {
  const checked = checkCalls(calls, math);
  if (!checked.ok) return checked.error === 'duplicate' ? { key: 'call.duplicate' } : { key: `error.${checked.error}` };
  const never = calls.findIndex((call) => neverAnswered(call, hand, math.decks));
  return never >= 0 ? { key: 'call.never', params: { n: never + 1 } } : null;
}
