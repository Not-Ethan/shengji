// Who wins a trick (docs/rules.md section 9.5).
//
// A play matches the lead when all its cards are in one group and they can be
// split into units with exactly the shapes of the lead's units, using every
// card. A matching play's key is the highest top among its units of the shape
// of the lead's largest unit (8.1), in the split that makes it highest.
//
// In the led group only a one-unit lead can be beaten: by a matching play with
// a strictly higher top. A throw cannot be beaten in its own group. When the
// led group is a plain suit, a matching play made only of TRUMP beats every
// play in the led group, and between two such trumping plays the higher key
// wins. Anything else (no match, another plain suit, mixed groups) cannot win.
// Ties go to the play made earlier.

import { countByKind, kindOf, removeCards } from './cards';
import type { CardId } from './cards';
import { positionOf } from './order';
import type { Ctx } from './order';
import { candidateUnits, sameShape, singleGroup, unitSize } from './units';
import type { Shape, Unit } from './units';

export interface Play {
  seat: number;
  cards: CardId[];
}

// The unit order of rules 8.1 restricted to shapes: more cards first, then the
// wider. The first shape after sorting is the shape of the largest unit.
function compareShapes(a: Shape, b: Shape): number {
  return unitSize(b) - unitSize(a) || b.width - a.width;
}

function isSingle(s: Shape): boolean {
  return s.width === 1 && s.length === 1;
}

function shapesOf(units: readonly Unit[]): Shape[] {
  return units.map((u) => ({ width: u.width, length: u.length })).sort(compareShapes);
}

// The units of one shape the cards can form, highest top first.
function unitsOfShape(cards: readonly CardId[], shape: Shape, ctx: Ctx): Unit[] {
  return candidateUnits(cards, ctx).filter((u) => sameShape(u, shape));
}

// Identical cards are interchangeable, so a hand is known by its kind counts.
function kindsKey(cards: readonly CardId[]): string {
  const byKind = countByKind(cards);
  return Object.keys(byKind)
    .map((kind) => `${kind}x${byKind[Number(kind)].length}`)
    .join(',');
}

export function bestMatch(cards: readonly CardId[], leadUnits: readonly Unit[], ctx: Ctx): { key: number } | null {
  if (cards.length === 0 || leadUnits.length === 0) return null;
  if (new Set(cards).size !== cards.length) return null;
  if (singleGroup(cards, ctx) === null) return null;
  const shapes = shapesOf(leadUnits);
  if (shapes.reduce((n, s) => n + unitSize(s), 0) !== cards.length) return null;

  // A lead of singles only: any cards of one group match, keyed by the highest.
  if (isSingle(shapes[0])) {
    let key = -1;
    for (const id of cards) key = Math.max(key, positionOf(kindOf(id), ctx));
    return { key };
  }

  // Can `remaining` be split into units of shapes[index..]? The shapes are
  // largest first, so once a single is reached every shape left is a single,
  // and the cards left (exactly that many) are those singles. Failures are
  // memoised on the kinds left.
  const failed = new Set<string>();
  const fits = (remaining: readonly CardId[], index: number): boolean => {
    if (index === shapes.length) return remaining.length === 0;
    if (isSingle(shapes[index])) return true;
    const memo = `${index}|${kindsKey(remaining)}`;
    if (failed.has(memo)) return false;
    for (const u of unitsOfShape(remaining, shapes[index], ctx)) {
      if (fits(removeCards(remaining, u.cards), index + 1)) return true;
    }
    failed.add(memo);
    return false;
  };

  // shapes[0] is the key shape. Its candidates come highest top first, so the
  // first one the rest of the cards can complete has the highest key of any
  // split: a split whose key were higher would contain a unit of that shape
  // with that higher top, and that unit, tried earlier, would have been
  // completed by the rest of that split.
  for (const u of unitsOfShape(cards, shapes[0], ctx)) {
    if (fits(removeCards(cards, u.cards), 1)) return { key: u.top };
  }
  return null;
}

interface Best {
  seat: number;
  key: number;
  trumping: boolean;
}

export function trickWinner(leadUnits: readonly Unit[], plays: readonly Play[], ctx: Ctx): number {
  if (plays.length === 0) throw new Error('trickWinner: the trick has no plays');
  if (leadUnits.length === 0) throw new Error('trickWinner: the lead has no units');
  const ledGroup = leadUnits[0].group;
  const oneUnit = leadUnits.length === 1;
  const keyShape = shapesOf(leadUnits)[0];
  let leadKey = -1;
  for (const u of leadUnits) if (sameShape(u, keyShape)) leadKey = Math.max(leadKey, u.top);

  let best: Best = { seat: plays[0].seat, key: leadKey, trumping: false };
  for (let i = 1; i < plays.length; i++) {
    const play = plays[i];
    const group = singleGroup(play.cards, ctx);
    if (group === null) continue;
    if (group === ledGroup) {
      // Only a one-unit lead can be beaten in its own group, and never once trumped.
      if (!oneUnit || best.trumping) continue;
      const match = bestMatch(play.cards, leadUnits, ctx);
      if (match !== null && match.key > best.key) best = { seat: play.seat, key: match.key, trumping: false };
    } else if (group === 'T') {
      // The led group is a plain suit here: this is a trumping play if it matches.
      const match = bestMatch(play.cards, leadUnits, ctx);
      if (match !== null && (!best.trumping || match.key > best.key)) {
        best = { seat: play.seat, key: match.key, trumping: true };
      }
    }
  }
  return best.seat;
}
