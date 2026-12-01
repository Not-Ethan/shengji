// The trick on the table (design 5.3, 5.7; mockup .play, .pot, .slot).
//
// At a table of up to 8 each play lies next to its seat, the viewer's at the
// bottom centre; at a bigger table the plays are a labelled grid in the centre,
// one cell per seat in play order from the leader. Marks who led and who is
// winning, and the points in the trick. When a trick ends it stays on the
// table, its winner marked, until the next lead arrives or 2.5 s pass. A
// failed throw (rules 9.2) is shown with who tried, the cards (by kind: the
// ones taken back are still in the leader's hand), and the one player named
// as able to beat it; the forced cards are the lead itself. Trump cards are
// tinted, as in the hand.

import { useEffect, useState } from 'react';
import { Fragment } from 'react';
import type { CardId } from '../../engine/cards';
import type { RoundView, TrickView, View } from '../../room/types';
import { useI18n } from '../i18n/index';
import type { MsgKey } from '../i18n/index';
import { cardText } from '../lib/cardLabel';
import { trumpTint } from '../lib/hint';
import { MINI_CARD, MINI_STEP, compactGrid, playStep, trickSpots } from '../lib/seatLayout';
import type { PlaySpot, SeatSpot } from '../lib/seatLayout';
import { CardRow } from './PlayingCard';

export const LAST_TRICK_MS = 2500;
// A grid cell this wide has room for "Led" / "Winning" beside the name.
const GRID_TAG_MIN_WIDTH = 72;

// The trick to draw: the one in progress, else the one just finished for
// LAST_TRICK_MS after it ended (or after this screen first saw it).
function useShownTrick(round: RoundView): { trick: TrickView | null; finished: boolean } {
  const [expired, setExpired] = useState<number | null>(null);
  const between = round.trick === null && round.lastTrick !== null;
  const played = round.tricksPlayed;
  useEffect(() => {
    if (!between) return;
    const timer = setTimeout(() => setExpired(played), LAST_TRICK_MS);
    return () => clearTimeout(timer);
  }, [between, played]);
  if (round.trick !== null) return { trick: round.trick, finished: false };
  if (between && expired !== played) return { trick: round.lastTrick, finished: true };
  return { trick: null, finished: false };
}

// The label over a play: who led, who is winning (or won).
function tagFor(trick: TrickView, finished: boolean, seat: number): MsgKey | null {
  const led = seat === trick.leadSeat;
  if (finished) return seat === trick.winning ? 'trick.won' : led ? 'trick.led' : null;
  const winning = seat === trick.winning && trick.plays.length > 1;
  if (led && winning) return 'trick.ledWinning';
  if (led) return 'trick.led';
  return winning ? 'trick.winning' : null;
}

export function TrickArea(props: {
  view: View;
  round: RoundView;
  spots: readonly SeatSpot[];
  width: number;
  height: number;
}): React.JSX.Element {
  const { view, round, spots, width, height } = props;
  const shown = useShownTrick(round);
  const me = view.you?.seat ?? -1;
  const myMove = round.phase === 'playing' && round.turn === me && !shown.finished;
  const compact = spots.length > 0 && spots[0].compact;
  const isTrump = trumpTint(round);
  return (
    <div className="trick-area" data-testid="trick-area">
      {compact ? (
        <TrickGrid view={view} trick={shown.trick} finished={shown.finished} myMove={myMove} isTrump={isTrump} width={width} height={height} />
      ) : (
        <TrickBySeat view={view} trick={shown.trick} finished={shown.finished} myMove={myMove} isTrump={isTrump} spots={spots} width={width} height={height} />
      )}
    </div>
  );
}

// The line under the plays: a failed throw, then the points (or who won them).
function TrickLine(props: { view: View; trick: TrickView; finished: boolean; x: number; y: number; maxWidth: number }): React.JSX.Element {
  const { t } = useI18n();
  const { view, trick, finished } = props;
  const nameOf = (seat: number) => view.players[seat]?.name ?? '';
  const failed = trick.failedThrow;
  return (
    <div className="trick-line" style={{ left: props.x, top: props.y, maxWidth: props.maxWidth }}>
      {failed !== null && (
        <div className="failed-throw" data-testid="failed-throw">
          {t('trick.failed', {
            name: nameOf(failed.seat),
            cards: failed.attempted.map((kind) => cardText(kind, t)).join(' '),
            beater: nameOf(failed.beatenBy),
          })}
        </div>
      )}
      <div className="trick-points" data-testid="trick-points">
        {finished ? t('trick.wonBy', { name: nameOf(trick.winning), n: trick.points }) : <Counted template={t('trick.points')} n={trick.points} />}
      </div>
    </div>
  );
}

// A template with its {n} in bold.
function Counted(props: { template: string; n: number }): React.JSX.Element {
  const pieces = props.template.split('{n}');
  return (
    <>
      {pieces.map((piece, i) => (
        <Fragment key={i}>
          {i > 0 && <b>{props.n}</b>}
          {piece}
        </Fragment>
      ))}
    </>
  );
}

function YourTurn(props: { x: number; y: number }): React.JSX.Element {
  const { t } = useI18n();
  return (
    <div className="your-turn" data-testid="your-turn" style={{ left: props.x, top: props.y }}>
      {t('trick.yourTurn')}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Up to 8 players: each play beside its seat.

function TrickBySeat(props: {
  view: View;
  trick: TrickView | null;
  finished: boolean;
  myMove: boolean;
  isTrump: (id: CardId) => boolean;
  spots: readonly SeatSpot[];
  width: number;
  height: number;
}): React.JSX.Element {
  const { t } = useI18n();
  const { view, trick, finished, spots, width, height } = props;
  const me = view.you?.seat ?? -1;
  const { own, seats, pot } = trickSpots(spots, width, height);
  const spotOf = new Map<number, PlaySpot>(spots.map((s, i) => [s.seat, seats[i]]));
  const iPlayed = trick !== null && trick.plays.some((p) => p.seat === me);

  return (
    <>
      {trick?.plays.map((p) => {
        const at = p.seat === me ? own : spotOf.get(p.seat);
        if (!at) return null;
        const step = playStep(p.cards.length, at.maxWidth, MINI_CARD.width, MINI_STEP);
        const w = MINI_CARD.width + step * (p.cards.length - 1);
        const left = at.align === 'center' ? at.x - w / 2 : at.align === 'left' ? at.x : at.x - w;
        const tag = tagFor(trick, finished, p.seat);
        const win = p.seat === trick.winning && (finished || trick.plays.length > 1);
        return (
          <div
            key={p.seat}
            className={win ? 'play win' : 'play'}
            data-testid={`play-${p.seat}`}
            style={{ left, top: at.y - MINI_CARD.height / 2, width: w }}
          >
            {tag !== null && <span className="play-tag">{t(tag)}</span>}
            <CardRow cards={p.cards} size="mc" step={step} cardWidth={MINI_CARD.width} trickCards isTrump={props.isTrump} />
          </div>
        );
      })}
      {props.myMove && !iPlayed && <YourTurn x={own.x} y={own.y} />}
      {trick !== null && <TrickLine view={view} trick={trick} finished={finished} x={pot.x} y={pot.y} maxWidth={Math.max(200, width - 260)} />}
    </>
  );
}

// ---------------------------------------------------------------------------
// 9 players or more: a labelled grid, one cell per seat from the leader.

function TrickGrid(props: {
  view: View;
  trick: TrickView | null;
  finished: boolean;
  myMove: boolean;
  isTrump: (id: CardId) => boolean;
  width: number;
  height: number;
}): React.JSX.Element {
  const { t } = useI18n();
  const { view, trick, finished, width, height } = props;
  const me = view.you?.seat ?? -1;
  const n = view.players.length;
  const cards = trick !== null ? trick.plays[0].cards.length : 1;
  const g = compactGrid(n, cards, width, height);
  const centreY = g.top + (g.rows * g.cellHeight) / 2;
  if (trick === null) return <>{props.myMove && <YourTurn x={width / 2} y={centreY} />}</>;

  const playOf = new Map(trick.plays.map((p) => [p.seat, p.cards]));
  const order = Array.from({ length: n }, (_, i) => (trick.leadSeat + i) % n);
  const lastRow = Math.floor((n - 1) / g.columns);
  const inLastRow = n - lastRow * g.columns;
  return (
    <>
      <TrickLine view={view} trick={trick} finished={finished} x={width / 2} y={g.lineY} maxWidth={g.columns * g.cellWidth} />
      <div
        className="trick-grid"
        data-testid="trick-grid"
        style={{ left: g.left, top: g.top, width: g.columns * g.cellWidth, height: g.rows * g.cellHeight }}
      >
        {order.map((seat, i) => {
          const row = Math.floor(i / g.columns);
          const col = i % g.columns;
          const shift = row === lastRow ? ((g.columns - inLastRow) * g.cellWidth) / 2 : 0;
          const played = playOf.get(seat);
          const tag = tagFor(trick, finished, seat);
          const win = seat === trick.winning && (finished || trick.plays.length > 1);
          const waitingForMe = seat === me && props.myMove && played === undefined;
          const led = seat === trick.leadSeat;
          const classes = ['grid-cell', win ? 'win' : null, led ? 'led' : null].filter(Boolean).join(' ');
          return (
            <div
              key={seat}
              className={classes}
              data-testid={`play-${seat}`}
              style={{ left: col * g.cellWidth + shift, top: row * g.cellHeight, width: g.cellWidth, height: g.cellHeight }}
            >
              <div className="grid-label" style={{ height: g.labelHeight }} title={tag !== null ? t(tag) : undefined}>
                <span className="grid-name">{seat === me ? t('seat.you') : (view.players[seat]?.name ?? '')}</span>
                {/* In a narrow cell the gold ring and the name's colour mark the winner, the first cell the leader. */}
                {tag !== null && g.cellWidth >= GRID_TAG_MIN_WIDTH && <span className="grid-tag">{t(tag)}</span>}
              </div>
              {played !== undefined ? (
                <CardRow
                  cards={played}
                  size="xs"
                  step={g.step}
                  cardWidth={g.cardWidth}
                  trickCards
                  isTrump={props.isTrump}
                  cardStyle={{ width: g.cardWidth, height: g.cardHeight, fontSize: Math.round(g.cardHeight * 0.4) }}
                />
              ) : (
                <div className={waitingForMe ? 'grid-wait mine' : 'grid-wait'} style={{ width: g.cardWidth, height: g.cardHeight }} />
              )}
            </div>
          );
        })}
      </div>
    </>
  );
}
