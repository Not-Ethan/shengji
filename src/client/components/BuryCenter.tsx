// The centre of the table while the dealer buries (design 5.5; mockup
// burying.png; rules 5.3).
//
// The dealer sees K slots. Tapping a card in the hand puts it in the next free
// slot; tapping it again, in the hand or in its slot, takes it back. Under the
// slots: how many are chosen and how many points they hold. Those points are
// shown to the dealer only (design 4): everyone else sees only that the dealer
// is burying, and the kitty cards turned up to find the trump, if any (6.4).
//
// The centre is the part of the table area clear of the seat chips: below the
// top row and between the side chips.

import { kindOf, pointsOf } from '../../engine/cards';
import type { CardId, Kind } from '../../engine/cards';
import type { RoundView, View } from '../../room/types';
import { useI18n } from '../i18n/index';
import { cardText } from '../lib/cardLabel';
import { COMPACT_CHIP, FULL_CHIP, MINI_CARD } from '../lib/seatLayout';
import { PlayingCard } from './PlayingCard';

export interface Region {
  left: number;
  top: number;
  width: number;
  height: number;
}

const EDGE = 1;
const SIDE_GAP = 8;
const TOP_GAP = 4;

// The part of the table area clear of the seat chips.
export function centreRegion(compact: boolean, width: number, height: number): Region {
  const chip = compact ? COMPACT_CHIP : FULL_CHIP;
  const left = EDGE + chip.width + SIDE_GAP;
  const top = EDGE + chip.height + TOP_GAP;
  return { left, top, width: Math.max(0, width - 2 * left), height: Math.max(0, height - top - 2) };
}

// The chosen cards after a tap on `id`: taken back when chosen, else added
// while fewer than `limit` are chosen; a tap with every slot full changes nothing.
export function toggleBuried(chosen: readonly CardId[], id: CardId, limit: number): CardId[] {
  if (chosen.includes(id)) return chosen.filter((x) => x !== id);
  return chosen.length < limit ? [...chosen, id] : chosen.slice();
}

export interface SlotLayout {
  rows: number;
  columns: number;
  cardWidth: number;
  cardHeight: number;
  gap: number;
}

const SLOT_GAP = 5;
const CARD_RATIO = MINI_CARD.height / MINI_CARD.width;

// `count` slots in a box: the number of rows that shows the cards largest (at
// most trick size, 30 × 42), fewer rows on a tie.
export function slotLayout(count: number, width: number, height: number): SlotLayout {
  let best: SlotLayout | null = null;
  for (let rows = 1; rows <= Math.max(1, count); rows++) {
    const columns = Math.ceil(Math.max(1, count) / rows);
    const byWidth = Math.floor((width - (columns - 1) * SLOT_GAP) / columns);
    const byHeight = Math.floor((height - (rows - 1) * SLOT_GAP) / rows / CARD_RATIO);
    const cardWidth = Math.max(1, Math.min(MINI_CARD.width, byWidth, byHeight));
    if (best === null || cardWidth > best.cardWidth) {
      best = { rows, columns, cardWidth, cardHeight: Math.floor(cardWidth * CARD_RATIO), gap: SLOT_GAP };
    }
  }
  return best!;
}

const COUNT_LINE = 16;
const COUNT_GAP = 6;

export function BuryCenter(props: {
  view: View;
  round: RoundView;
  chosen: readonly CardId[];
  region: Region;
  onReturn(id: CardId): void;
}): React.JSX.Element {
  const { t } = useI18n();
  const { view, round, chosen, region } = props;
  const me = view.you?.seat ?? -1;
  if (round.dealer !== me) {
    return (
      <WaitCenter
        testId="bury-center"
        text={t('bury.waiting', { name: view.players[round.dealer ?? -1]?.name ?? '' })}
        revealed={round.kittyRevealed}
        region={region}
      />
    );
  }

  const k = round.kittySize;
  const s = slotLayout(k, region.width, region.height - COUNT_LINE - COUNT_GAP);
  const fontSize = Math.round(s.cardHeight * 0.4);
  return (
    <div className="phase-center bury-center" data-testid="bury-center" style={region}>
      <div className="slots" style={{ gridTemplateColumns: `repeat(${s.columns}, ${s.cardWidth}px)`, gap: s.gap }}>
        {Array.from({ length: k }, (_, i) => {
          const id = chosen[i];
          if (id === undefined) {
            return <div key={`empty-${i}`} className="slot empty" style={{ width: s.cardWidth, height: s.cardHeight }} aria-label={t('bury.slot')} role="img" />;
          }
          return (
            <button
              key={id}
              type="button"
              className="slot filled"
              data-slot-card={id}
              aria-label={t('bury.take', { card: cardText(kindOf(id), t) })}
              onClick={() => props.onReturn(id)}
            >
              <PlayingCard id={id} size="xs" style={{ width: s.cardWidth, height: s.cardHeight, fontSize }} />
            </button>
          );
        })}
      </div>
      <div className="bury-count" data-testid="bury-count">
        <b>{t('bury.count', { n: chosen.length, k })}</b>
        <span className="sep">·</span>
        <b className="bury-points">{t('bury.points', { n: pointsOf(chosen) })}</b>
      </div>
    </div>
  );
}

// A message in the centre while someone else acts, with the kitty cards
// turned up to find the trump when nobody declared (rules 6.4: everyone sees
// them). They are kinds, and two of them may be alike (rules 3).
export function WaitCenter(props: { testId: string; text: string; revealed: readonly Kind[]; region: Region }): React.JSX.Element {
  const { t } = useI18n();
  const { revealed } = props;
  return (
    <div className="phase-center wait-center" data-testid={props.testId} style={props.region}>
      <div className="wait-text">
        <span className="wait-dots" aria-hidden="true">
          <i />
          <i />
          <i />
        </span>
        {props.text}
      </div>
      {revealed.length > 0 && (
        <div className="kitty-revealed" data-testid="kitty-revealed">
          <span className="phase-tag">{t('kitty.revealed')}</span>
          <div className="card-row">
            {revealed.map((kind, i) => (
              <PlayingCard key={i} id={kind} size="mc" style={{ marginLeft: i === 0 ? 0 : -12 }} />
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
