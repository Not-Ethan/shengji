// The hint line above the hand (design 5.3 and 5.7): one sentence saying what
// the viewer must do now, or whom the table is waiting for; why the cards they
// chose cannot be played; and the play button's label. Everything is worked
// out from the view with the engine, the same rules the server applies.
//
// A Hint is a message key and its parameters. A parameter whose name ends in
// "Key" holds another message key: hintText translates it (with the same
// parameters) and passes the result on under the name without "Key". So
// { key: 'hint.free', params: { groupKey: 'group.trump', leadKey: 'lead.pair' } }
// reads "… led a pair of trump …". Names and other values are never read as keys.

import { kindOf } from '../../engine/cards';
import type { CardId } from '../../engine/cards';
import { declarationTrump } from '../../engine/declare';
import { checkFollow, followRequirement } from '../../engine/follow';
import type { Owed } from '../../engine/follow';
import { groupOf } from '../../engine/order';
import type { Ctx, Group } from '../../engine/order';
import { singleGroup, unitSize } from '../../engine/units';
import type { Unit } from '../../engine/units';
import type { RoomError, RoundView, TrickView, View } from '../../room/types';
import { errorKey, translate } from '../i18n/index';
import type { Lang, MsgKey } from '../i18n/index';
import { suitGlyph } from './cardLabel';
import { describePlay } from './describePlay';

export type Hint = { key: MsgKey; params?: Record<string, string | number> };
export type Tone = 'info' | 'warn' | 'problem';

// The card order in force: the fixed trump, or while declarations are open
// the standing declaration's trump, or no-trump (the engine's ctxOf).
export function viewCtx(round: RoundView): Ctx {
  const standing = round.declarations.length > 0 ? round.declarations[round.declarations.length - 1] : null;
  return { level: round.level, trump: round.trump ?? (standing !== null ? declarationTrump(standing) : 'NT') };
}

// Whether a card is trump in the card order in force (rules 7.1), for the
// trump tint wherever cards are shown.
export function trumpTint(round: RoundView): (id: CardId) => boolean {
  const ctx = viewCtx(round);
  return (id) => groupOf(kindOf(id), ctx) === 'T';
}

// The text of a hint in a language, nested message keys filled in first.
export function hintText(lang: Lang, hint: Hint): string {
  const params: Record<string, string | number> = {};
  const nested: [string, string][] = [];
  for (const [name, value] of Object.entries(hint.params ?? {})) {
    if (name.endsWith('Key') && name.length > 3 && typeof value === 'string') nested.push([name.slice(0, -3), value]);
    else params[name] = value;
  }
  for (const [name, key] of nested) params[name] = translate(lang, key as MsgKey, params);
  return translate(lang, hint.key, params);
}

// The group as a parameter: a suit's glyph, or the word for trump.
function groupParam(group: Group): Record<string, string> {
  return group === 'T' ? { groupKey: 'group.trump' } : { group: suitGlyph(group) };
}

// Who led what, for the follow hints: name, group, the lead's description and size.
function leadParams(view: View, trick: TrickView): Record<string, string | number> {
  const units: readonly Unit[] = trick.units;
  const one = units.length === 1 ? units[0] : null;
  const leadKey: MsgKey =
    one === null ? 'lead.throw' : one.length > 1 ? 'lead.tractor' : one.width === 1 ? 'lead.single' : one.width === 2 ? 'lead.pair' : 'lead.set';
  return {
    name: view.players[trick.leadSeat]?.name ?? '',
    ...groupParam(units[0].group),
    leadKey,
    leadWidth: one?.width ?? 0,
    count: units.reduce((n, u) => n + unitSize(u), 0),
  };
}

// What owing `owed` asks of the viewer, naming only the shapes owed: pairs,
// one wider set, several sets (of which not all pairs), tractors, or tractors
// with sets.
function oweHint(owed: Owed, base: Record<string, string | number>): Hint {
  const { tractors, sets } = owed;
  const cards = tractors.reduce((n, t) => n + unitSize(t), 0) + sets.reduce((n, w) => n + w, 0);
  if (cards === 0) return { key: 'hint.free', params: base };
  if (tractors.length === 0) {
    if (sets.every((w) => w === 2)) {
      return sets.length === 1 ? { key: 'hint.owe.pair', params: base } : { key: 'hint.owe.pairs', params: { ...base, n: sets.length } };
    }
    if (sets.length === 1) return { key: 'hint.owe.set', params: { ...base, width: sets[0] } };
    return { key: 'hint.owe.sets', params: { ...base, n: sets.length, owed: cards } };
  }
  if (sets.length === 0) {
    return tractors.length === 1 ? { key: 'hint.owe.tractor', params: base } : { key: 'hint.owe.tractors', params: { ...base, n: tractors.length } };
  }
  return { key: 'hint.owe.mixed', params: { ...base, owed: cards } };
}

function isViewersTurn(view: View): boolean {
  const r = view.round;
  return r !== null && view.you !== null && r.phase === 'playing' && r.turn === view.you.seat;
}

// What the viewer must do now, or whom everyone is waiting for.
export function turnHint(view: View): Hint {
  const r = view.round;
  const me = view.you?.seat ?? -1;
  if (r === null) return { key: 'hint.roundOver' };
  const nameOf = (seat: number | null) => (seat === null ? '' : (view.players[seat]?.name ?? ''));
  switch (r.phase) {
    case 'dealing':
      return { key: 'hint.dealing', params: { dealt: r.dealt, hand: view.math?.hand ?? r.dealt } };
    case 'declaring':
      return { key: 'hint.declaring' };
    case 'burying':
      return r.dealer === me ? { key: 'hint.bury', params: { n: r.kittySize } } : { key: 'hint.burying', params: { name: nameOf(r.dealer) } };
    case 'calling':
      return r.dealer === me
        ? { key: 'hint.call', params: { n: view.math?.friends ?? r.calls.length } }
        : { key: 'hint.calling', params: { name: nameOf(r.dealer) } };
    case 'done':
      return { key: 'hint.roundOver' };
    case 'playing':
      break;
  }
  if (r.turn !== me) {
    const p = r.turn === null ? null : view.players[r.turn];
    return { key: p && !p.online ? 'hint.waitingOffline' : 'hint.waiting', params: { name: p?.name ?? '' } };
  }
  if (r.trick === null) return { key: 'hint.lead' };

  const base = leadParams(view, r.trick);
  const req = followRequirement(r.trick.units, r.hand, viewCtx(r));
  if (req.playAll) {
    const have = req.inGroup.length;
    if (have === 0) return { key: 'hint.any', params: base };
    if (have === req.count) return { key: 'hint.exact', params: base };
    return { key: 'hint.short', params: { ...base, have, extra: req.count - have } };
  }
  const owed = req.options[0];
  if (owed.tractors.length === 0 && owed.sets.length === 0) return { key: 'hint.free', params: base };
  return oweHint(owed, base);
}

// Why the chosen cards cannot be played now, or null when they can.
export function selectionProblem(view: View, selected: readonly CardId[]): Hint | null {
  const r = view.round;
  if (r === null || !isViewersTurn(view)) return { key: 'problem.notYourTurn' };
  if (selected.length === 0) return { key: 'problem.empty' };
  const held = new Set(r.hand);
  if (new Set(selected).size !== selected.length || selected.some((id) => !held.has(id))) return { key: 'problem.notInHand' };
  const ctx = viewCtx(r);
  // Leading: any cards of one group, one unit or a throw (rules 9.1).
  if (r.trick === null) return singleGroup(selected, ctx) === null ? { key: 'problem.mixed' } : null;

  const units = r.trick.units;
  const checked = checkFollow(units, r.hand, selected, ctx);
  if (checked.ok) return null;
  const count = units.reduce((n, u) => n + unitSize(u), 0);
  const group = groupParam(units[0].group);
  switch (checked.error) {
    case 'wrong-count':
      return selected.length < count
        ? { key: 'problem.tooFew', params: { n: count - selected.length, count } }
        : { key: 'problem.tooMany', params: { n: selected.length - count, count } };
    case 'not-in-hand':
      return { key: 'problem.notInHand' };
    case 'must-play-all':
      return { key: 'problem.playAll', params: group };
    case 'must-follow':
      return { key: 'problem.follow', params: group };
    case 'owes-structure':
      return oweHint(followRequirement(units, r.hand, ctx).options[0], leadParams(view, r.trick));
  }
}

// What the hint line shows: a refused move first; on the viewer's turn with
// cards chosen, why they cannot be played (a card or more still to choose is
// only guidance) or, for a throw, the warning that a failed throw is forced
// down to its smallest beaten part; otherwise the turn hint.
export function lineHint(view: View, selected: readonly CardId[], error: RoomError | null): { hint: Hint; tone: Tone } {
  if (error !== null) return { hint: { key: errorKey(error) }, tone: 'problem' };
  if (isViewersTurn(view) && selected.length > 0) {
    const problem = selectionProblem(view, selected);
    if (problem !== null) return { hint: problem, tone: problem.key === 'problem.tooFew' ? 'info' : 'problem' };
    const r = view.round!;
    if (r.trick === null && describePlay(selected, viewCtx(r)).kind === 'throw') return { hint: { key: 'hint.throw' }, tone: 'warn' };
  }
  return { hint: turnHint(view), tone: 'info' };
}

// The play button's label for the chosen cards. "Throw" only for a lead; a
// follow that is not one unit is just so many cards.
export function playLabel(view: View, selected: readonly CardId[]): Hint {
  const r = view.round;
  if (r === null || selected.length === 0) return { key: 'play.play' };
  const d = describePlay(selected, viewCtx(r));
  const leading = r.phase === 'playing' && r.trick === null;
  switch (d.kind) {
    case 'single':
      return { key: 'play.single' };
    case 'pair':
      return { key: 'play.pair' };
    case 'set':
      return d.width === 3 ? { key: 'play.three' } : { key: 'play.set', params: { n: d.width } };
    case 'tractor':
      return { key: 'play.tractor' };
    case 'throw':
      return leading ? { key: 'play.throw' } : { key: 'play.cards', params: { n: selected.length } };
    case 'mixed':
      return { key: 'play.cards', params: { n: selected.length } };
    case 'none':
      return { key: 'play.play' };
  }
}
