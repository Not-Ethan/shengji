// Short announcements over the top of the screen (plan Task 20; design 5.7
// and 7.1). Three sources, each shown once:
//
//   events   what came with a view: a declaration, the trump fixed, a friend
//            revealed, a failed throw, a trick won. They only repeat what the
//            view already shows (design 8), so a player who missed one misses
//            nothing.
//   notices  a seat taken back from a new device (view.notices, once per seq).
//            The seq they have been dealt with up to is remembered on this
//            device, per room and per player, so a reload does not announce
//            one again; a player whose seat was taken while they were away is
//            told when they come back. A device new to the room, or new to
//            this seat, starts from the room's seq, so it is not told of
//            claims from before it came (its own claim included).
//   errors   a room error, translated, on the screens with no place of their
//            own for one (the round end and game over); it is cleared from the
//            connection once shown. The lobby, the join step and the table show
//            errors where they happen and clear them themselves.
//
// collectToasts is the pure part (what to show for a connection snapshot,
// given what was shown before); the component keeps that memory and the
// timers that take each toast away.

import { useEffect, useRef, useState } from 'react';
import type { GameEvent, Notice, RoomPhase, View } from '../../room/types';
import { errorKey, translate, useI18n } from '../i18n/index';
import type { Lang, MsgKey, MsgParams } from '../i18n/index';
import { readLocal, writeLocal } from '../net/identity';
import type { RoomConn } from '../net/connection';
import { callOrdinal, cardText } from '../lib/cardLabel';
import { declarationParams, trumpText } from './DeclareBar';
import '../styles/table.css';
import '../styles/summary.css';

export type Translate = (key: MsgKey, params?: MsgParams) => string;
export type ToastTone = 'event' | 'notice' | 'error';

// How long each kind stays: a claim matters most (design 7.1: a mistaken claim
// must be noticed), then an error, then the play-by-play.
const TOAST_MS: Record<ToastTone, number> = { event: 2500, notice: 6000, error: 4000 };
const MAX_TOASTS = 3;
// Over the table's bar toasts sit side by side, and two is what fits.
const BAR_TOASTS = 2;
const NOTICE_KEY = 'shengji.notices.';

// The text announcing an event, from what the view shows; null for events
// that need no announcement (a won trick is not announced over the round end
// screen, which says who won the last trick). The viewer is "You" in every
// kind; where English needs other words for it, it has its own message.
export function announce(event: GameEvent, view: View, t: Translate): string | null {
  const r = view.round;
  const me = view.you?.seat;
  const nameOf = (seat: number) => (seat === me ? t('seat.you') : (view.players[seat]?.name ?? ''));
  switch (event.type) {
    case 'declared':
      return t('toast.declared', { name: nameOf(event.seat), ...declarationParams(event, t) });
    case 'trumpFixed': {
      const mine = event.dealer === me;
      const key: MsgKey = event.flipped ? (mine ? 'toast.trumpFlippedYou' : 'toast.trumpFlipped') : mine ? 'toast.trumpFixedYou' : 'toast.trumpFixed';
      return t(key, { trump: trumpText(event.trump, t), name: nameOf(event.dealer) });
    }
    case 'friend': {
      const call = r?.calls[event.call];
      if (!call) return null;
      const ordinal = callOrdinal(call.occurrence, call.together);
      const together = call.together > 1 ? ` ${t('call.together', { n: call.together })}` : '';
      const text = `${t(ordinal.key, ordinal.params)} ${cardText(call.kind, t)}${together}`;
      return event.seat === me ? t('toast.friendYou', { call: text }) : t('toast.friend', { name: nameOf(event.seat), call: text });
    }
    case 'throwFailed':
      return event.seat === me
        ? t('toast.throwFailedYou', { beater: nameOf(event.beatenBy) })
        : t('toast.throwFailed', { name: nameOf(event.seat), beater: nameOf(event.beatenBy) });
    case 'trickWon': {
      if (view.phase !== 'round') return null;
      const name = nameOf(event.seat);
      const counts = r !== null && r.dealer !== event.seat && !r.friends.includes(event.seat) && event.points > 0;
      return counts ? t('toast.trickPoints', { name, n: event.points }) : t('toast.trickWon', { name });
    }
    default:
      return null;
  }
}

// A seat taken back from a new device; null when that player has left.
export function noticeText(notice: Notice, view: View, t: Translate): string | null {
  if (notice.playerId === view.you?.id) return t('toast.claimedYou');
  const player = view.players.find((p) => p.id === notice.playerId);
  return player ? t('toast.claimed', { name: player.name }) : null;
}

export interface ToastMemory {
  eventSeq: number; // the newest event batch announced
  noticeSeq: number; // the newest notice announced
  errorsOn: boolean; // whether the last snapshot's screen took errors as toasts
  errorFrom: object | null; // the snapshot whose error was last shown
}

export const NEW_TOAST_MEMORY: ToastMemory = { eventSeq: -1, noticeSeq: -1, errorsOn: false, errorFrom: null };

export interface NewToast {
  text: string;
  tone: ToastTone;
}

// What to announce for this snapshot of the connection. `storedNoticeSeq` is
// the room seq up to which this device has dealt with notices before (null:
// none); one newer than the room itself belongs to an older room that had the
// same code, and counts as none. A device new to the room (nothing stored,
// nothing seen yet) announces nothing at first and starts from the room's seq:
// the device that just claimed a seat is not told its seat was taken, and a
// new player is not shown claims from before they came. A device that was
// here before still learns of a claim made while it was away. An error
// already there when errors start being taken (a refusal left over from the
// table) is cleared without a toast.
export function collectToasts(
  memory: ToastMemory,
  conn: Pick<RoomConn, 'view' | 'events' | 'lastError'>,
  options: { errors: boolean; storedNoticeSeq: number | null },
  t: Translate,
): { memory: ToastMemory; toasts: NewToast[]; clearError: boolean } {
  const view = conn.view;
  const toasts: NewToast[] = [];
  let { eventSeq, noticeSeq, errorFrom } = memory;
  let clearError = false;
  if (view !== null) {
    for (const e of conn.events) {
      if (e.seq <= memory.eventSeq) continue;
      const text = announce(e.event, view, t);
      if (text !== null) toasts.push({ text, tone: 'event' });
    }
    for (const e of conn.events) eventSeq = Math.max(eventSeq, e.seq);

    const stored = options.storedNoticeSeq !== null && options.storedNoticeSeq <= view.seq ? options.storedNoticeSeq : null;
    const seen = noticeSeq >= 0 ? Math.max(noticeSeq, stored ?? -1) : (stored ?? view.seq);
    for (const notice of view.notices) {
      if (notice.seq <= seen) continue;
      const text = noticeText(notice, view, t);
      if (text !== null) toasts.push({ text, tone: 'notice' });
    }
    noticeSeq = Math.max(seen, ...view.notices.map((n) => n.seq));

    if (conn.lastError !== null && options.errors && memory.errorFrom !== conn) {
      if (memory.errorsOn) toasts.push({ text: t(errorKey(conn.lastError)), tone: 'error' });
      errorFrom = conn;
      clearError = true;
    }
  }
  return { memory: { eventSeq, noticeSeq, errorsOn: options.errors, errorFrom }, toasts, clearError };
}

// The toasts for this snapshot with their text in every language, so that a
// toast showing when the viewer switches language switches with the screen.
export function toastsInBothLanguages(
  memory: ToastMemory,
  conn: Pick<RoomConn, 'view' | 'events' | 'lastError'>,
  options: { errors: boolean; storedNoticeSeq: number | null },
): { memory: ToastMemory; toasts: { tone: ToastTone; texts: Record<Lang, string> }[]; clearError: boolean } {
  const en = collectToasts(memory, conn, options, (key, params) => translate('en', key, params));
  const zh = collectToasts(memory, conn, options, (key, params) => translate('zh', key, params));
  return {
    memory: en.memory,
    toasts: en.toasts.map((toast, i) => ({ tone: toast.tone, texts: { en: toast.text, zh: zh.toasts[i]?.text ?? toast.text } })),
    clearError: en.clearError,
  };
}

// What a device keeps for a room: "<player id>:<seq>". The seq counts only for
// the player it was stored for: a device that sat here as someone else and
// then took over an offline seat is new to that seat.
export function storedNoticeValue(playerId: string, seq: number): string {
  return `${playerId}:${seq}`;
}

export function storedNoticeSeq(raw: string | null, playerId: string): number | null {
  const prefix = `${playerId}:`;
  if (raw === null || !raw.startsWith(prefix)) return null;
  const digits = raw.slice(prefix.length);
  return /^\d+$/.test(digits) ? Number(digits) : null;
}

export interface ShownToast extends NewToast {
  phase: RoomPhase | null; // the room's phase when it was announced
}

// The play-by-play belongs to the phase it was announced in: when the round
// ends, the toasts of its last tricks give way to the round end screen (a
// friend revealed by the last trick arrives with that screen, and shows).
export function visibleToasts<T extends Pick<ShownToast, 'tone' | 'phase'>>(items: readonly T[], phase: RoomPhase | null): T[] {
  return items.filter((item) => item.tone !== 'event' || item.phase === phase);
}

interface Item {
  tone: ToastTone;
  texts: Record<Lang, string>;
  phase: RoomPhase | null;
  id: number;
  until: number;
}

// `errors`: the screen takes room errors as toasts. `tall`: the screen's bar is
// the 44 px one of the screens outside the table (the lobby). `onBar`: the
// toasts sit over the middle of the bar instead of under it (the table, where
// everything under the bar is a seat or a card).
export function Toasts(props: { conn: RoomConn; errors: boolean; tall?: boolean; onBar?: boolean }): React.JSX.Element {
  const { lang } = useI18n();
  const { conn, errors } = props;
  const [items, setItems] = useState<Item[]>([]);
  const memory = useRef<ToastMemory>(NEW_TOAST_MEMORY);
  const nextId = useRef(0);

  useEffect(() => {
    const code = conn.view?.code ?? null;
    const me = conn.view?.you?.id ?? null;
    const stored = code !== null && me !== null ? storedNoticeSeq(readLocal(NOTICE_KEY + code), me) : null;
    // In both languages: the one in use when it shows.
    const out = toastsInBothLanguages(memory.current, conn, { errors, storedNoticeSeq: stored });
    memory.current = out.memory;
    if (code !== null && me !== null && out.memory.noticeSeq >= 0 && out.memory.noticeSeq !== stored) {
      writeLocal(NOTICE_KEY + code, storedNoticeValue(me, out.memory.noticeSeq));
    }
    if (out.clearError) conn.clearError();
    if (out.toasts.length === 0) return;
    const now = Date.now();
    const phase = conn.view?.phase ?? null;
    setItems((prev) =>
      [...visibleToasts(prev, phase), ...out.toasts.map((toast) => ({ ...toast, phase, id: nextId.current++, until: now + TOAST_MS[toast.tone] }))].slice(-MAX_TOASTS),
    );
    // Each snapshot of the connection is looked at once.
  }, [conn, errors]);

  // Each toast goes when its time is up, however many follow it.
  useEffect(() => {
    if (items.length === 0) return;
    const first = Math.min(...items.map((item) => item.until));
    const timer = setTimeout(() => setItems((prev) => prev.filter((item) => item.until > Date.now())), Math.max(0, first - Date.now()));
    return () => clearTimeout(timer);
  }, [items]);

  const visible = visibleToasts(items, conn.view?.phase ?? null);
  const shown = props.onBar ? visible.slice(-BAR_TOASTS) : visible;
  return (
    <div className={props.onBar ? 'toast-layer on-bar' : props.tall ? 'toast-layer tall' : 'toast-layer'}>
      <div className="toasts" data-testid="toasts" aria-live="polite">
        {shown.map((item) => (
          <div key={item.id} className={item.tone === 'error' ? 'toast error' : item.tone === 'notice' ? 'toast notice' : 'toast'} role={item.tone === 'error' ? 'alert' : undefined}>
            {item.texts[lang]}
          </div>
        ))}
      </div>
    </div>
  );
}
