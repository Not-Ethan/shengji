// One or two lines above the hand saying what to do, why a choice cannot be
// played, or a warning (design 5.3, mockup .hint).

import type { Tone } from '../lib/hint';

export function HintLine(props: { text: string; tone: Tone }): React.JSX.Element {
  return (
    <p className={`hint-line ${props.tone}`} data-testid="hint-line" role="status" aria-live="polite" title={props.text}>
      <span>{props.text}</span>
    </p>
  );
}
