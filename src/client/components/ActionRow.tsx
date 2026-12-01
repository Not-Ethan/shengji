// The row between the table and the hand (mockup .actL): the hint line, then
// (for the dealer) the buried cards, the last trick, Clear and the play
// button. The play button names what will happen ("Play pair", "Throw") and
// works only on the viewer's turn with a legal selection.

import { useI18n } from '../i18n/index';
import type { Tone } from '../lib/hint';
import { HintLine } from './HintLine';

export const ACTION_ROW_HEIGHT = 36;

export function ActionRow(props: {
  hint: { text: string; tone: Tone };
  playLabel: string;
  canPlay: boolean;
  canClear: boolean;
  hasLastTrick: boolean;
  onPlay(): void;
  onClear(): void;
  onLastTrick(): void;
  onBuried?: () => void; // the dealer only: look at the buried cards (rules 5.3)
}): React.JSX.Element {
  const { t } = useI18n();
  return (
    <div className="action-row" data-testid="action-row">
      <HintLine text={props.hint.text} tone={props.hint.tone} />
      {props.onBuried !== undefined && <BuriedButton onClick={props.onBuried} />}
      <button
        type="button"
        className="btn btn-ghost btn-small"
        data-action="last-trick"
        disabled={!props.hasLastTrick}
        onClick={props.onLastTrick}
      >
        {t('trick.last')}
      </button>
      <button type="button" className="btn btn-ghost btn-small" data-action="clear" disabled={!props.canClear} onClick={props.onClear}>
        {t('action.clear')}
      </button>
      <button type="button" className="btn btn-go btn-small btn-play" data-action="play" disabled={!props.canPlay} onClick={props.onPlay}>
        {props.playLabel}
      </button>
    </div>
  );
}

// The dealer's small button that opens the buried cards (while calling and
// playing). Looking needs nothing from the room, so it works offline too.
export function BuriedButton(props: { onClick(): void }): React.JSX.Element {
  const { t } = useI18n();
  return (
    <button
      type="button"
      className="btn btn-ghost btn-small btn-buried"
      data-action="buried"
      aria-label={t('buried.title')}
      title={t('buried.title')}
      onClick={props.onClick}
    >
      {t('buried.button')}
    </button>
  );
}
