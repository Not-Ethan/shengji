// A window hook for checks and browser tests: window.__shengji.view() is the
// latest view, and window.__shengji.suggest() is a legal move for the viewer
// right now, chosen by the engine's random bot from that view alone (what the
// player may see, rules 13). The browser test (plan Task 21) performs the
// suggestion through the interface: it taps the cards and then presses the
// button named by `action`. Installed in development, or with ?debug=1.

import { botBury, botCalls, botDeclare, botPlay } from '../engine/bot';
import type { BotView } from '../engine/bot';
import type { CardId } from '../engine/cards';
import type { Call } from '../engine/friends';
import type { View } from '../room/types';
import { viewCtx } from './lib/hint';
import type { RoomConn } from './net/connection';

export type Suggestion =
  | { action: 'none' }
  | { action: 'declare'; cards: CardId[] }
  | { action: 'pass' }
  | { action: 'bury'; cards: CardId[] }
  | { action: 'call'; calls: Call[] }
  | { action: 'play'; cards: CardId[] };

export interface DebugHandle {
  view(): View | null;
  suggest(): Suggestion;
}

declare global {
  interface Window {
    __shengji?: DebugHandle;
  }
}

// What the engine's bot needs, from the viewer's view; null when nothing is
// the viewer's to do (no seat or round, the window already passed, burying
// or calling for someone else, someone else's turn, or the round is over).
export function botViewOfView(view: View): BotView | null {
  const r = view.round;
  const you = view.you;
  if (you === null || r === null || view.math === null || view.phase !== 'round') return null;
  const seat = you.seat;
  const mine =
    r.phase === 'dealing' ||
    (r.phase === 'declaring' && !r.passed[seat]) ||
    ((r.phase === 'burying' || r.phase === 'calling') && r.dealer === seat) ||
    (r.phase === 'playing' && r.turn === seat);
  if (!mine) return null;
  return {
    seat,
    hand: r.hand,
    ctx: viewCtx(r),
    math: view.math,
    phase: r.phase,
    dealer: r.dealer,
    standing: r.declarations.length > 0 ? r.declarations[r.declarations.length - 1] : null,
    level: r.level,
    leadUnits: r.phase === 'playing' && r.trick !== null ? r.trick.units : null,
  };
}

export function suggestFor(view: View | null, rng: () => number): Suggestion {
  const bv = view === null ? null : botViewOfView(view);
  if (bv === null) return { action: 'none' };
  switch (bv.phase) {
    case 'dealing': {
      const cards = botDeclare(bv, rng);
      return cards === null ? { action: 'none' } : { action: 'declare', cards };
    }
    case 'declaring': {
      const cards = botDeclare(bv, rng);
      return cards === null ? { action: 'pass' } : { action: 'declare', cards };
    }
    case 'burying':
      return { action: 'bury', cards: botBury(bv, rng) };
    case 'calling':
      return { action: 'call', calls: botCalls(bv, rng) };
    case 'playing':
      return { action: 'play', cards: botPlay(bv, rng) };
    case 'done':
      return { action: 'none' };
  }
}

// Whether to install the hook: in development, or with ?debug=1 in the address.
export function debugWanted(): boolean {
  if (import.meta.env.DEV) return true;
  try {
    return new URLSearchParams(globalThis.location?.search ?? '').get('debug') === '1';
  } catch {
    return false;
  }
}

export function installDebug(getConn: () => RoomConn): void {
  window.__shengji = {
    view: () => getConn().view,
    suggest: () => suggestFor(getConn().view, Math.random),
  };
}
