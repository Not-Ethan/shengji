// The declare buttons above the hand while the cards are dealt and in the
// window after (design 5.4; rules 6.1–6.3): one per suit and one for
// no-trump, each holding the declarations the viewer could make with it right
// now, strongest first, with the exact cards each would show. And the hint
// line for that time: what the viewer can declare, override or reinforce.
//
// A button with no choice is off. A button with one choice declares on tap; a
// button with several asks which (a declarer may later only reinforce, so a
// single and a pair of the level card are different promises).

import { BIG_JOKER, SMALL_JOKER, countByKind, suitOfKind } from '../../engine/cards';
import type { CardId, Kind, Suit } from '../../engine/cards';
import { declareOptions, isStronger } from '../../engine/declare';
import type { Declaration } from '../../engine/declare';
import type { RoundView, View } from '../../room/types';
import type { MsgKey } from '../i18n/index';
import { cardFace, suitGlyph } from './cardLabel';
import type { Hint } from './hint';

export type DeclareId = Suit | 'NT';
export interface DeclareChoice {
  kind: Kind;
  count: number;
  cards: CardId[];
}
export interface DeclareButton {
  id: 'S' | 'H' | 'C' | 'D' | 'NT';
  choices: DeclareChoice[]; // strongest first; empty = disabled
}

export const DECLARE_IDS: readonly DeclareId[] = ['S', 'H', 'C', 'D', 'NT'];

export function standingOf(round: RoundView): Declaration | null {
  return round.declarations.length > 0 ? round.declarations[round.declarations.length - 1] : null;
}

const strongestFirst = (a: { kind: Kind; count: number }, b: { kind: Kind; count: number }): number =>
  isStronger(a, b) ? -1 : isStronger(b, a) ? 1 : 0;

// Always five buttons, in the order S H C D NT. Choices come from the engine's
// declareOptions (in Kind order, small jokers before big) and are re-sorted
// strongest first: more cards, then big jokers over small over level cards.
export function declareButtons(round: RoundView, viewerSeat: number): DeclareButton[] {
  const buttons: DeclareButton[] = DECLARE_IDS.map((id) => ({ id, choices: [] }));
  if (round.phase !== 'dealing' && round.phase !== 'declaring') return buttons;
  if (viewerSeat < 0) return buttons;
  const byKind = countByKind(round.hand);
  for (const option of declareOptions(standingOf(round), viewerSeat, round.hand, round.level)) {
    const id = suitOfKind(option.kind) ?? 'NT';
    buttons[DECLARE_IDS.indexOf(id)].choices.push({ kind: option.kind, count: option.count, cards: byKind[option.kind].slice(0, option.count) });
  }
  for (const b of buttons) b.choices.sort(strongestFirst);
  return buttons;
}

// A choice's label in the popover: "×2" for level cards, "small ×2" / "big ×2" for jokers.
export function choiceLabel(choice: { kind: Kind; count: number }): { key: MsgKey; params: { n: number } } {
  const key: MsgKey = choice.kind === BIG_JOKER ? 'declare.big' : choice.kind === SMALL_JOKER ? 'declare.small' : 'declare.count';
  return { key, params: { n: choice.count } };
}

// A declared card as a hint parameter: a level card's text, or the message
// key of a joker's name (hintText translates parameters named "…Key").
function cardParam(name: string, kind: Kind): Record<string, string> {
  const face = cardFace(kind);
  if (face.joker === 'big') return { [`${name}Key`]: 'card.bigJoker' };
  if (face.joker === 'small') return { [`${name}Key`]: 'card.smallJoker' };
  return { [name]: face.rank + suitGlyph(face.suit!) };
}

// What the hint line says while the cards are dealt and the window is open: a
// passed player is told so; otherwise the strongest declaration the viewer can
// make (the first in button order among equals), as a first declaration, an
// override of someone else's, or a reinforcement of their own; otherwise the
// deal's progress (in a first round, that the standing declarer will deal) or
// that declarations close soon.
export function declareHint(view: View): Hint {
  const r = view.round;
  const me = view.you?.seat ?? -1;
  if (r === null) return { key: 'hint.roundOver' };
  if (r.phase === 'declaring' && me >= 0 && r.passed[me]) return { key: 'hint.passed' };
  const choices = declareButtons(r, me).flatMap((b) => b.choices);
  const best = choices.find((ch) => !choices.some((other) => isStronger(other, ch)));
  const standing = standingOf(r);
  if (best !== undefined) {
    const offer = { ...cardParam('card', best.kind), count: best.count };
    if (standing === null) return { key: 'hint.canDeclare', params: offer };
    if (standing.seat === me) return { key: 'hint.canReinforce', params: offer };
    return {
      key: 'hint.canOverride',
      params: { name: view.players[standing.seat]?.name ?? '', ...offer, ...cardParam('standingCard', standing.kind), standingCount: standing.count },
    };
  }
  if (r.phase === 'declaring') return { key: 'hint.declaring' };
  const progress = { dealt: r.dealt, hand: view.math?.hand ?? r.dealt };
  return { key: r.firstRound ? 'hint.dealingFirst' : 'hint.dealing', params: progress };
}
