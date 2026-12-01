// The dealer's own look at what it buried (rules 5.3: the dealer may look at
// the buried cards again during the round; rules 13: nobody else sees them, or
// how many points they hold, until the round ends). The cards in hand order,
// trump tinted, and their point total. Only the dealer's view holds them
// (RoundView.buried, while calling and playing), so only the dealer has the
// button that opens this sheet.

import { pointsOf } from '../../engine/cards';
import { sortHand } from '../../engine/order';
import type { View } from '../../room/types';
import { useI18n } from '../i18n/index';
import { trumpTint, viewCtx } from '../lib/hint';
import { SheetFrame } from './LevelsSheet';
import { PlayingCard } from './PlayingCard';

export function BuriedSheet(props: { view: View; onClose(): void }): React.JSX.Element {
  const { t } = useI18n();
  const round = props.view.round;
  const cards = round !== null ? sortHand(round.buried, viewCtx(round)) : [];
  const isTrump = round !== null ? trumpTint(round) : () => false;
  return (
    <SheetFrame title={t('buried.title')} testId="buried-sheet" onClose={props.onClose}>
      {cards.length === 0 ? (
        <p className="sheet-note">{t('buried.none')}</p>
      ) : (
        <>
          <p className="sheet-note strong" data-testid="buried-points">
            {t('buried.points', { n: pointsOf(cards) })}
          </p>
          <div className="buried-cards">
            {cards.map((id) => (
              <span key={id} className="buried-slot" data-buried-card={id}>
                <PlayingCard id={id} size="mc" trump={isTrump(id)} />
              </span>
            ))}
          </div>
          <p className="sheet-note buried-note">{t('buried.note')}</p>
        </>
      )}
    </SheetFrame>
  );
}
