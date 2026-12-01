// The table's top bar (design 5.3, mockup .barL): room code; the trump badge
// (level and suit, "no trump", or the level alone before trump is fixed); the
// friend calls as pills (which copy and card, then "waiting" or the friend's
// name, then whether the dealer holds the card: 庄✓ / 庄✗, rules 10.1); the
// points caught against the threshold; a button with the viewer's level that
// opens everyone's levels; the language switch. Only whole pills are shown:
// calls that do not fit are counted on a "+N" pill that opens the same sheet,
// which lists them all with the dealer's holding in words.
//
// Before play there are no calls and nothing caught yet: the table passes a
// note for the calls' room (the standing declaration, who deals) and a status
// for the meter's place (what the dealer has to do), as in the mockups
// dealing.png, burying.png and calling.png.

import { useLayoutEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import type { CallView, RoundView, View } from '../../room/types';
import { useI18n } from '../i18n/index';
import { callOrdinal, cardFace, cardText, levelLabel, suitGlyph } from '../lib/cardLabel';
import { LangSwitch } from './LangSwitch';

export const TOP_BAR_HEIGHT = 32;
// Estimates for a render that cannot measure (before the first layout, and
// static renders): the room taken by everything but the calls (more with a
// badge on the levels button), one call pill, the "Friends" label, the "+N"
// pill and the gap between them (logical px, measured at the phone size). In
// the browser the pills are measured instead.
const FIXED_WIDTH = 445;
const BADGE_WIDTH = 45;
const PILL_WIDTH = 134;
const LABEL_WIDTH = 48;
const MORE_WIDTH = 30;
const CALL_GAP = 6;

export interface CallsFit {
  shown: number; // how many pills, from the first call
  label: boolean; // whether the "Friends" label goes before them
}

// How many call pills fit in `room`: all of them (with the label if that fits
// too), else as many whole pills as fit beside the "+N" pill, at least one.
export function fitCalls(pills: readonly number[], label: number, more: number, gap: number, room: number): CallsFit {
  const n = pills.length;
  if (n === 0) return { shown: 0, label: false };
  const all = pills.reduce((sum, w) => sum + w, 0) + gap * (n - 1);
  if (all + gap + label <= room) return { shown: n, label: true };
  if (all <= room) return { shown: n, label: false };
  let shown = 0;
  let used = more;
  while (shown < n - 1 && used + gap + pills[shown] <= room) used += gap + pills[shown++];
  return { shown: Math.max(1, shown), label: false };
}

// "1st A♥ ×2": which copy (counted in pairs or sets when more than one is
// played together: 第2对 in Chinese), the card, and how many together.
export function CallName(props: { call: Pick<CallView, 'kind' | 'together' | 'occurrence'> }): React.JSX.Element {
  const { t } = useI18n();
  const { call } = props;
  const ordinal = callOrdinal(call.occurrence, call.together);
  const red = cardFace(call.kind).red;
  return (
    <i className={red ? 'call-card red' : 'call-card'}>
      {t(ordinal.key, ordinal.params)} {cardText(call.kind, t)}
      {call.together > 1 && <span className="call-x">{t('call.together', { n: call.together })}</span>}
    </i>
  );
}

// How many pills fit, measured: a hidden ruler holds the label, every pill and
// the "+N" pill at their natural widths, and the calls box is the room left by
// the rest of the bar. Measured again whenever either changes size (a call
// answered, the language switched, the points or the stage grown). Null until
// measured, or when the calls have changed since.
function useMeasuredFit(count: number): {
  boxRef: React.RefObject<HTMLDivElement | null>;
  rulerRef: React.RefObject<HTMLDivElement | null>;
  fit: CallsFit | null;
} {
  const boxRef = useRef<HTMLDivElement>(null);
  const rulerRef = useRef<HTMLDivElement>(null);
  const [measured, setMeasured] = useState<(CallsFit & { count: number }) | null>(null);
  useLayoutEffect(() => {
    const box = boxRef.current;
    const ruler = rulerRef.current;
    if (box === null || ruler === null) return;
    const measure = (): void => {
      // Every width is read the same way, so the stage's scale cancels out.
      const items = [...ruler.children].map((e) => e.getBoundingClientRect());
      if (items.length < 2) return;
      const gap = Math.max(0, items[1].left - items[0].right);
      const pills = items.slice(1, -1).map((r) => r.width);
      const next = { ...fitCalls(pills, items[0].width, items[items.length - 1].width, gap, box.getBoundingClientRect().width), count: pills.length };
      setMeasured((prev) =>
        prev !== null && prev.shown === next.shown && prev.label === next.label && prev.count === next.count ? prev : next,
      );
    };
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure);
    observer.observe(box);
    observer.observe(ruler);
    return () => observer.disconnect();
  }, []);
  return { boxRef, rulerRef, fit: measured !== null && measured.count === count ? measured : null };
}

export function TopBar(props: {
  view: View;
  round: RoundView;
  width: number;
  onLevels(): void;
  note?: ReactNode; // shown instead of the call pills
  status?: ReactNode; // shown instead of the points meter (null: nothing there)
}): React.JSX.Element {
  const { t } = useI18n();
  const { view, round, width } = props;
  const me = view.you?.seat ?? -1;
  const myLevel = me >= 0 ? (view.players[me]?.level ?? round.level) : round.level;
  const threshold = view.math?.threshold ?? 0;
  const fill = threshold > 0 ? Math.min(1, round.caught / threshold) : 0;

  const calls = round.calls;
  const badged = round.dealer === me || round.friends.includes(me);
  const { boxRef, rulerRef, fit: measured } = useMeasuredFit(calls.length);
  const fit =
    measured ??
    fitCalls(
      calls.map(() => PILL_WIDTH),
      LABEL_WIDTH,
      MORE_WIDTH,
      CALL_GAP,
      width - FIXED_WIDTH - (badged ? BADGE_WIDTH : 0),
    );

  return (
    <header className="topbar" data-testid="top-bar">
      <span className="topbar-code">{view.code}</span>
      <TrumpBadge round={round} />
      <div className="calls" ref={boxRef}>
        {props.note !== undefined ? (
          <div className="topbar-note" data-testid="top-note">
            {props.note}
          </div>
        ) : (
          <>
            {fit.label && <span className="calls-label">{t('table.friends')}</span>}
            {calls.slice(0, fit.shown).map((call, i) => (
              <CallPill key={i} testId={`call-${i}`} call={call} view={view} />
            ))}
            {fit.shown < calls.length && (
              <button type="button" className="call-more" data-action="more-calls" onClick={props.onLevels}>
                {t('table.moreCalls', { n: calls.length - fit.shown })}
              </button>
            )}
          </>
        )}
        <div className="calls-ruler" ref={rulerRef} aria-hidden="true">
          <span className="calls-label">{t('table.friends')}</span>
          {calls.map((call, i) => (
            <CallPill key={i} call={call} view={view} />
          ))}
          <span className="call-more">{t('table.moreCalls', { n: calls.length })}</span>
        </div>
      </div>
      {props.status !== undefined ? (
        props.status !== null && (
          <div className="topbar-status" data-testid="top-status">
            {props.status}
          </div>
        )
      ) : (
        <div className="meter" data-testid="caught">
          <span>{t('table.caught')}</span>
          <span className="meter-track" aria-hidden="true">
            <span className="meter-fill" style={{ width: `${fill * 100}%` }} />
          </span>
          <b>{t('table.caughtOf', { caught: round.caught, threshold })}</b>
        </div>
      )}
      <button type="button" className="levels-btn" data-action="levels" aria-label={t('table.levels')} title={t('table.levels')} onClick={props.onLevels}>
        {round.dealer === me && <span className="badge-z">{t('seat.dealer')}</span>}
        {round.friends.includes(me) && <span className="badge-f">{t('seat.friend')}</span>}
        <span>{t('seat.level', { level: levelLabel(myLevel) })}</span>
        <svg viewBox="0 0 10 10" width="8" height="8" aria-hidden="true" focusable="false">
          <path d="M1 3l4 4 4-4" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </button>
      <LangSwitch />
    </header>
  );
}

function TrumpBadge(props: { round: RoundView }): React.JSX.Element {
  const { t } = useI18n();
  const { round } = props;
  const level = levelLabel(round.level);
  if (round.trump === null) {
    return (
      <div className="trump-badge" data-testid="trump-badge">
        <span className="badge-label">{t('table.level')}</span>
        {level}
      </div>
    );
  }
  return (
    <div className="trump-badge" data-testid="trump-badge">
      <span className="badge-label">{t('table.trump')}</span>
      {round.trump === 'NT' ? (
        <>
          {level} <small>{t('table.noTrump')}</small>
        </>
      ) : (
        <>
          {level}
          {suitGlyph(round.trump)}
        </>
      )}
    </div>
  );
}

// One call: the card, its status, and the dealer's holding as a mark (the
// words are its accessible name and tooltip).
function CallPill(props: { testId?: string; call: CallView; view: View }): React.JSX.Element {
  const { t } = useI18n();
  const { call, view } = props;
  const friend = call.friend !== null ? (view.players[call.friend]?.name ?? '') : null;
  const holds = t(call.dealerHolds ? 'call.dealerHolds' : 'call.dealerNone');
  return (
    <div className={friend !== null ? 'call-pill answered' : 'call-pill'} data-testid={props.testId} title={`${cardText(call.kind, t)} · ${holds}`}>
      <CallName call={call} />
      <span className="call-status">{friend ?? t('call.waiting')}</span>
      <span className={call.dealerHolds ? 'call-holds yes' : 'call-holds'} role="img" aria-label={holds}>
        {t(call.dealerHolds ? 'call.holdsMark' : 'call.noneMark')}
      </span>
    </div>
  );
}
