// The declaration window's countdown (design 5.4, 8: clients are sent absolute
// deadlines and draw their own countdowns). A ring that empties over the
// window's length and the whole seconds left. It restarts whenever a new
// declaration moves the deadline (rules 6.3).

import { useEffect, useState } from 'react';
import { useI18n } from '../i18n/index';

const TICK_MS = 250;
const RING = { size: 22, stroke: 3 } as const;

// Whole seconds until `endsAt`, rounded up, never below zero.
export function secondsLeft(endsAt: number, now: number): number {
  return Math.max(0, Math.ceil((endsAt - now) / 1000));
}

export function Countdown(props: { endsAt: number; windowMs: number }): React.JSX.Element {
  const { t } = useI18n();
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), TICK_MS);
    return () => clearInterval(timer);
  }, []);
  const left = Math.max(0, props.endsAt - now);
  const fraction = props.windowMs > 0 ? Math.min(1, left / props.windowMs) : 0;
  const r = (RING.size - RING.stroke) / 2;
  const around = 2 * Math.PI * r;
  const s = secondsLeft(props.endsAt, now);
  return (
    <div className="countdown" data-testid="countdown" role="timer" aria-live="off">
      <svg width={RING.size} height={RING.size} viewBox={`0 0 ${RING.size} ${RING.size}`} aria-hidden="true" focusable="false">
        <circle className="countdown-track" cx={RING.size / 2} cy={RING.size / 2} r={r} strokeWidth={RING.stroke} fill="none" />
        <circle
          className="countdown-fill"
          cx={RING.size / 2}
          cy={RING.size / 2}
          r={r}
          strokeWidth={RING.stroke}
          fill="none"
          strokeDasharray={around}
          strokeDashoffset={around * (1 - fraction)}
          transform={`rotate(-90 ${RING.size / 2} ${RING.size / 2})`}
        />
      </svg>
      <span>{t('deal.closesIn', { s })}</span>
    </div>
  );
}
