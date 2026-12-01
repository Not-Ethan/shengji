// Everyone's level (design 5.3: "a way to open a levels table for all
// players"), highest first, with this round's sides and the attackers' piles;
// then every declaration of the round in order (who, which card, how many),
// the standing one marked, or, when nobody declared, the kitty cards turned up
// to fix the trump (rules 13: public for the rest of the round); and every
// friend call with its status and whether the dealer holds the card (rules
// 10.1). Also the frame all the sheets share.

import { useEffect, useRef } from 'react';
import type { ReactNode } from 'react';
import type { View } from '../../room/types';
import { useI18n } from '../i18n/index';
import { cardText, levelLabel } from '../lib/cardLabel';
import { levelRows } from '../lib/levels';
import { declarationParams, trumpText } from './DeclareBar';
import { CallName } from './TopBar';

// A panel over the table, closed by its button, a tap outside it, or Escape.
// The head stays put; the body scrolls when it is taller than the stage
// leaves room for (a sheet is at most 304 px tall on a phone).
//
// Keyboard focus: opening moves it to Close; Tab and Shift+Tab go round the
// sheet's controls (and its body, while that scrolls) without leaving it; and
// closing gives it back to whatever had it before, such as the button that
// opened the sheet. Not a <dialog> opened with showModal(): the top layer
// would escape the stage's scale transform.
export function SheetFrame(props: { title: string; testId: string; onClose(): void; children: ReactNode; wide?: boolean }): React.JSX.Element {
  const { t } = useI18n();
  const sheetRef = useRef<HTMLElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  // The latest onClose, so the effect below runs once per opening.
  const onCloseRef = useRef(props.onClose);
  useEffect(() => {
    onCloseRef.current = props.onClose;
  });
  useEffect(() => {
    const opener = document.activeElement;
    closeRef.current?.focus();
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') onCloseRef.current();
      else if (e.key === 'Tab' && sheetRef.current !== null) {
        e.preventDefault();
        moveFocus(sheetRef.current, e.shiftKey ? -1 : 1);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('keydown', onKey);
      if (opener instanceof HTMLElement && opener !== document.body && opener.isConnected) opener.focus();
    };
  }, []);
  const close = (): void => onCloseRef.current();
  return (
    <div className="sheet-scrim" onClick={(e) => e.target === e.currentTarget && close()}>
      <section
        ref={sheetRef}
        className={props.wide ? 'sheet wide' : 'sheet'}
        data-testid={props.testId}
        role="dialog"
        aria-modal="true"
        aria-label={props.title}
      >
        <header className="sheet-head">
          <h2 className="sheet-title">{props.title}</h2>
          <button ref={closeRef} type="button" className="btn btn-ghost btn-small" data-action="close-sheet" onClick={close}>
            {t('sheet.close')}
          </button>
        </header>
        {/* Focusable from script only, and a stop on the Tab round only while it scrolls. */}
        <div className="sheet-body" data-testid="sheet-body" tabIndex={-1}>
          {props.children}
        </div>
      </section>
    </div>
  );
}

const TAB_STOPS = 'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

// The sheet's stops in document order: its enabled, visible controls, and its
// body while that scrolls (so the keys can scroll it).
function tabStops(sheet: HTMLElement): HTMLElement[] {
  return Array.from(sheet.querySelectorAll<HTMLElement>(`${TAB_STOPS}, .sheet-body`)).filter((el) =>
    el.classList.contains('sheet-body') ? el.scrollHeight > el.clientHeight + 1 : el.getClientRects().length > 0,
  );
}

// Moves the focus to the next (+1) or previous (-1) stop, round the end; from
// outside the sheet, to its first or last stop.
function moveFocus(sheet: HTMLElement, step: 1 | -1): void {
  const stops = tabStops(sheet);
  if (stops.length === 0) return;
  const at = stops.indexOf(document.activeElement as HTMLElement);
  const next = at < 0 ? (step === 1 ? 0 : stops.length - 1) : (at + step + stops.length) % stops.length;
  stops[next].focus();
}

// From this many players the rows go in two columns on a wide sheet, so that
// at a table of eight everyone and the three calls fit without scrolling.
const TWO_COLUMNS_FROM = 7;

export function LevelsSheet(props: { view: View; onClose(): void }): React.JSX.Element {
  const { t } = useI18n();
  const { view } = props;
  const rows = levelRows(view);
  const calls = view.round?.calls ?? [];
  const two = rows.length >= TWO_COLUMNS_FROM;
  const r = view.round;
  const declarations = r?.declarations ?? [];
  const nameOf = (seat: number) => (seat === view.you?.seat ? t('seat.you') : (view.players[seat]?.name ?? ''));
  // Nobody declared: the kitty cards turned up fixed the trump (6.4).
  const flipped =
    r !== null && r.trump !== null && declarations.length === 0 && r.kittyRevealed.length > 0
      ? t('levels.trumpFlipped', { trump: trumpText(r.trump, t), cards: r.kittyRevealed.map((kind) => cardText(kind, t)).join(' ') })
      : null;
  return (
    <SheetFrame title={t('levels.title')} testId="levels-sheet" onClose={props.onClose} wide={two}>
      <ol className={two ? 'level-rows two' : 'level-rows'}>
        {rows.map((r) => (
          <li key={r.id} className={r.online ? 'level-row' : 'level-row offline'}>
            <span className="level-seat" title={t('levels.seat', { n: r.seat + 1 })}>
              {r.seat + 1}
            </span>
            <span className="level-name">{r.name}</span>
            {r.you && <span className="level-you">{t('room.you')}</span>}
            {r.dealer && <span className="badge-z">{t('seat.dealer')}</span>}
            {r.friend && <span className="badge-f">{t('seat.friend')}</span>}
            {!r.online && <span className="seat-off">{t('room.offline')}</span>}
            <span className="level-points">{r.points !== null ? t('seat.points', { n: r.points }) : ''}</span>
            <b className="level-lv">{t('seat.level', { level: levelLabel(r.level) })}</b>
          </li>
        ))}
      </ol>
      {declarations.length > 0 && (
        <>
          <h3 className="section-label sheet-sub">{t('levels.declarations')}</h3>
          <ol className="decl-rows" data-testid="levels-declarations">
            {declarations.map((d, i) => {
              const standing = i === declarations.length - 1;
              return (
                <li key={i} className={standing ? 'decl-row standing' : 'decl-row'}>
                  {t('levels.declared', { name: nameOf(d.seat), ...declarationParams(d, t) })}
                  {standing && <span className="decl-tag">{t('levels.standing')}</span>}
                </li>
              );
            })}
          </ol>
        </>
      )}
      {flipped !== null && (
        <p className="sheet-note levels-trump" data-testid="levels-trump">
          {flipped}
        </p>
      )}
      <h3 className="section-label sheet-sub">{t('levels.calls')}</h3>
      {calls.length === 0 ? (
        <p className="sheet-note">{t('levels.noCalls')}</p>
      ) : (
        <ul className="call-rows">
          {calls.map((call, i) => (
            <li key={i} className="call-row">
              <CallName call={call} />
              <span className={call.friend !== null ? 'call-row-status answered' : 'call-row-status'}>
                {call.friend !== null ? (view.players[call.friend]?.name ?? '') : t('call.waiting')}
              </span>
              <span className="call-row-holds">{t(call.dealerHolds ? 'call.dealerHolds' : 'call.dealerNone')}</span>
            </li>
          ))}
        </ul>
      )}
    </SheetFrame>
  );
}
