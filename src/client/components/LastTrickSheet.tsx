// The previous trick, to look at again (design 5.7; only the previous trick
// can be reviewed, rules 13): each play in order from the leader, who led and
// who won, the points, and a failed throw if there was one (its attempt by
// kind, rules 3). Trump cards are tinted, as in the hand and on the table.

import type { View } from '../../room/types';
import { useI18n } from '../i18n/index';
import { cardText } from '../lib/cardLabel';
import { trumpTint } from '../lib/hint';
import { MINI_CARD, MINI_STEP, playStep } from '../lib/seatLayout';
import { SheetFrame } from './LevelsSheet';
import { CardRow } from './PlayingCard';

const ROW_MAX_WIDTH = 190;

export function LastTrickSheet(props: { view: View; onClose(): void }): React.JSX.Element {
  const { t } = useI18n();
  const { view } = props;
  const trick = view.round?.lastTrick ?? null;
  const isTrump = view.round !== null ? trumpTint(view.round) : undefined;
  // Rows say "You" for the viewer; sentences use everyone's name ("Wei’s throw failed").
  const realName = (seat: number) => view.players[seat]?.name ?? '';
  const nameOf = (seat: number) => (seat === view.you?.seat ? t('seat.you') : realName(seat));
  return (
    <SheetFrame title={t('last.title')} testId="last-trick-sheet" onClose={props.onClose} wide={view.players.length > 6}>
      {trick === null ? (
        <p className="sheet-note">{t('last.none')}</p>
      ) : (
        <>
          <p className="sheet-note strong">{t('last.winner', { name: realName(trick.winning), n: trick.points })}</p>
          {trick.failedThrow !== null && (
            <p className="failed-throw in-sheet">
              {t('trick.failed', {
                name: realName(trick.failedThrow.seat),
                cards: trick.failedThrow.attempted.map((kind) => cardText(kind, t)).join(' '),
                beater: realName(trick.failedThrow.beatenBy),
              })}
            </p>
          )}
          <ol className="last-plays">
            {trick.plays.map((p) => {
              const step = playStep(p.cards.length, ROW_MAX_WIDTH, MINI_CARD.width, MINI_STEP);
              const tag = p.seat === trick.winning ? 'trick.won' : p.seat === trick.leadSeat ? 'trick.led' : null;
              return (
                <li key={p.seat} className={p.seat === trick.winning ? 'last-play win' : 'last-play'}>
                  <span className="last-name">
                    {nameOf(p.seat)}
                    {tag !== null && <span className="last-tag">{t(tag)}</span>}
                  </span>
                  <CardRow cards={p.cards} size="mc" step={step} cardWidth={MINI_CARD.width} isTrump={isTrump} />
                </li>
              );
            })}
          </ol>
        </>
      )}
    </SheetFrame>
  );
}
