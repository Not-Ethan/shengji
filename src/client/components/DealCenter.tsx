// The centre of the table while the cards are dealt and the declaration
// window is open (design 5.4; mockup dealing.png): the deck and "Dealing
// {dealt} / {hand}", then "All cards dealt" with the countdown and whether the
// viewer has passed; beside it the standing declaration's cards and who
// showed them (rules 6.1: everyone sees who declared and with which cards).

import { SPEEDS } from '../../room/presets';
import type { RoundView, View } from '../../room/types';
import { useI18n } from '../i18n/index';
import { standingOf } from '../lib/declareButtons';
import type { Region } from './BuryCenter';
import { Countdown } from './Countdown';
import { PlayingCard } from './PlayingCard';

export function DealCenter(props: { view: View; round: RoundView; region: Region }): React.JSX.Element {
  const { t } = useI18n();
  const { view, round, region } = props;
  const me = view.you?.seat ?? -1;
  const standing = standingOf(round);
  const declaring = round.phase === 'declaring';
  const passed = declaring && me >= 0 && round.passed[me] === true;

  return (
    <div className="phase-center deal-center" data-testid="deal-center" style={region}>
      <div className="deal-col">
        {!declaring && <div className="deck" aria-hidden="true" />}
        <div className="deal-line">
          {declaring ? t('deal.done') : t('deal.progress', { dealt: round.dealt, hand: view.math?.hand ?? round.dealt })}
        </div>
        {declaring && round.declareEndsAt !== null && (
          <Countdown endsAt={round.declareEndsAt} windowMs={SPEEDS[view.settings.speed].windowMs} />
        )}
        {passed && <div className="deal-passed">{t('deal.youPassed')}</div>}
      </div>
      {standing !== null && (
        <div className="showed" data-testid="showed">
          <span className="phase-tag">
            {standing.seat === me ? t('declare.showedYou') : t('declare.showedBy', { name: view.players[standing.seat]?.name ?? '' })}
          </span>
          <div className="card-row">
            {/* The cards by kind only: which copies were shown does not matter. */}
            {Array.from({ length: standing.count }, (_, i) => (
              <PlayingCard key={i} id={standing.kind} size="mc" style={{ marginLeft: i === 0 ? 0 : -16 }} />
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
