// One player's chip at the table (design 5.3, mockup .seat). Full: name, the
// 庄 badge for the dealer, level; cards left and, for an attacker, their own
// point pile, or the friend badge. Compact (big tables): name, level and dots
// for dealer and friend. Both outline the player whose move it is and mark an
// offline player: a dashed, dimmed chip with an unplugged mark beside the level
// (the word itself is there for screen readers, and in the levels sheet).
// In the declaration window a player who has passed says so (rules 6.3).

import type { PlayerView, RoundView } from '../../room/types';
import { useI18n } from '../i18n/index';
import { levelLabel } from '../lib/cardLabel';
import type { SeatSpot } from '../lib/seatLayout';

export function Seat(props: { player: PlayerView; spot: SeatSpot; round: RoundView }): React.JSX.Element {
  const { t } = useI18n();
  const { player, spot, round } = props;
  const seat = spot.seat;
  const dealer = round.dealer === seat;
  const friend = round.friends.includes(seat);
  // Whose move: the turn while playing; the dealer while burying or calling.
  const acting =
    (round.phase === 'playing' && round.turn === seat) || ((round.phase === 'burying' || round.phase === 'calling') && dealer);
  const cards = round.handSizes[seat] ?? 0;
  const attacker = round.dealer !== null && !dealer && !friend;
  const passed = round.phase === 'declaring' && round.passed[seat] === true;
  const classes = ['seat', spot.compact ? 'compact' : null, dealer ? 'dealer' : null, acting ? 'turn' : null, player.online ? null : 'offline']
    .filter(Boolean)
    .join(' ');
  const level = t('seat.level', { level: levelLabel(player.level) });
  const cardsText = t(cards === 1 ? 'seat.cards.one' : 'seat.cards.other', { n: cards });

  return (
    <div
      className={classes}
      data-testid={`seat-${seat}`}
      data-dealer={dealer ? 'true' : undefined}
      data-friend={friend ? 'true' : undefined}
      title={player.name}
      style={{ left: spot.x, top: spot.y }}
    >
      {spot.compact ? (
        <>
          <div className="seat-l1">
            <span className="seat-name">{player.name}</span>
          </div>
          <div className="seat-l2">
            <span className="seat-lv">{level}</span>
            {dealer && <span className="dot dot-dealer" title={t('seat.dealerName')} />}
            {friend && <span className="dot dot-friend" title={t('seat.friend')} />}
            {!player.online && <OfflineMark label={t('room.offline')} />}
            {passed && <span className="seat-passed">{t('seat.passed')}</span>}
          </div>
        </>
      ) : (
        <>
          <div className="seat-l1">
            <span className="seat-name">{player.name}</span>
            {dealer && (
              <span className="badge-z" title={t('seat.dealerName')}>
                {t('seat.dealer')}
              </span>
            )}
            {!player.online && <OfflineMark label={t('room.offline')} />}
            <span className="seat-lv">{level}</span>
          </div>
          <div className="seat-l2">
            <span>{cardsText}</span>
            {passed && <span className="seat-passed">{t('seat.passed')}</span>}
            {friend && <span className="badge-f">{t('seat.friend')}</span>}
            {attacker && (
              <>
                <span className="sep">·</span>
                <b>{t('seat.points', { n: round.piles[seat] ?? 0 })}</b>
              </>
            )}
          </div>
        </>
      )}
    </div>
  );
}

// An unplugged mark (a plug with a slash through it) and the word, hidden but read out.
function OfflineMark(props: { label: string }): React.JSX.Element {
  return (
    <span className="seat-offline" title={props.label}>
      <svg viewBox="0 0 12 12" width="11" height="11" aria-hidden="true" focusable="false">
        <path
          d="M4.5 1.5v2.2M7.5 1.5v2.2M3 3.7h6v1.8a3 3 0 0 1-6 0zM6 8.5v2"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.2"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
        <path d="M1.5 10.5l9-9" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" />
      </svg>
      <span className="visually-hidden">{props.label}</span>
    </span>
  );
}
