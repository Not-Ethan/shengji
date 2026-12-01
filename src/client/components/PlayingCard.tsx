// One card face, drawn in HTML and CSS (mockups .c): the rank, and the suit
// symbol under it, or ★ over BIG / SML for a joker. Sizes: 'lg' in the hand
// (50 × 72), 'mc' in a trick (30 × 42), 'xs' sized by the caller (the trick
// grid of a big table). A card in the hand is a toggle button carrying its id
// in data-card-id (disabled while there is nothing to choose); a card played
// to a trick carries it in data-trick-card. A card the dealer took from the
// kitty is marked with a gold dot while burying (design 5.5). A card shown by
// kind only (a declaration, a kitty card turned up, a failed throw's attempt:
// rules 3) is drawn from its kind passed as the id, with no id attribute.

import type { CSSProperties } from 'react';
import { kindOf } from '../../engine/cards';
import type { CardId } from '../../engine/cards';
import { useI18n } from '../i18n/index';
import { cardFace, cardText, suitGlyph } from '../lib/cardLabel';

export function PlayingCard(props: {
  id: CardId;
  size: 'lg' | 'mc' | 'xs';
  trump?: boolean;
  selected?: boolean;
  kitty?: boolean; // came from the kitty (the dealer's own view while burying)
  disabled?: boolean; // in the hand, but not to be chosen now
  trickCard?: boolean; // marks a card played to the trick on the table
  style?: CSSProperties;
  onTap?(id: CardId): void;
}): React.JSX.Element {
  const { t } = useI18n();
  const { id, size } = props;
  const kind = kindOf(id);
  const face = cardFace(kind);
  const classes = ['card', `card-${size}`, face.red ? 'red' : null, props.trump ? 't' : null, props.selected ? 'sel' : null, props.kitty ? 'kitty' : null]
    .filter(Boolean)
    .join(' ');
  const label = cardText(kind, t);
  const content = (
    <>
      <span className={face.rank === '10' ? 'card-rank ten' : 'card-rank'} aria-hidden="true">
        {face.rank}
      </span>
      <span className={face.joker ? 'card-suit jk' : 'card-suit'} aria-hidden="true">
        {face.joker === 'big' ? t('card.big') : face.joker === 'small' ? t('card.small') : suitGlyph(face.suit!)}
      </span>
    </>
  );

  if (props.onTap) {
    const onTap = props.onTap;
    return (
      <button
        type="button"
        className={classes}
        data-card-id={id}
        aria-pressed={props.selected === true}
        aria-label={label}
        disabled={props.disabled === true}
        style={props.style}
        onClick={() => onTap(id)}
      >
        {content}
      </button>
    );
  }
  return (
    <div className={classes} data-trick-card={props.trickCard ? id : undefined} role="img" aria-label={label} style={props.style}>
      {content}
    </div>
  );
}

// A row of overlapping cards, `step` px apart, the trump cards tinted when
// `isTrump` says which they are.
export function CardRow(props: {
  cards: readonly CardId[];
  size: 'mc' | 'xs';
  step: number;
  cardWidth: number;
  trickCards?: boolean;
  isTrump?: (id: CardId) => boolean;
  cardStyle?: CSSProperties;
}): React.JSX.Element {
  return (
    <div className="card-row">
      {props.cards.map((id, i) => (
        <PlayingCard
          key={id}
          id={id}
          size={props.size}
          trump={props.isTrump?.(id) === true}
          trickCard={props.trickCards}
          style={{ ...props.cardStyle, marginLeft: i === 0 ? 0 : props.step - props.cardWidth }}
        />
      ))}
    </div>
  );
}
