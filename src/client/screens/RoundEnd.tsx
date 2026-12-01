// The end of a round (plan Task 20; design 5.8; mockup round-end.png; rules
// section 11): a bar with the room code, the trump and "Round N finished";
// then, on the left, the headline worded from the viewer's side, how far the
// winners go up, the arithmetic (caught in tricks; the kitty × the cards led
// to the last trick, and who won that trick; the total against the
// threshold) and the buried cards face up; on the right every player's side,
// points and level before → after; at the foot who deals next at which level,
// and for the host the dealing speed and Next round.
//
// Everything comes from the view: the round's result (the engine's
// scoreRound) with the buried kitty, the dealer and friends, the piles, the
// last trick, and every player's level when the round began. A player who
// passed A (the game is then over) shows the level they held and "passed A".
//
// RoundSummary is shared with the game over screen, which shows the last
// round below the final levels.

import { useCallback, useEffect, useId, useState } from 'react';
import { kindOf } from '../../engine/cards';
import type { CardId } from '../../engine/cards';
import { groupOf, sortHand } from '../../engine/order';
import type { Intent, RoundView, Speed, View } from '../../room/types';
import { LangSwitch } from '../components/LangSwitch';
import { LastTrickSheet } from '../components/LastTrickSheet';
import { PlayingCard } from '../components/PlayingCard';
import { useStageSize } from '../components/Stage';
import { translate, useI18n } from '../i18n/index';
import type { Lang, MsgKey } from '../i18n/index';
import { levelLabel, suitGlyph } from '../lib/cardLabel';
import { hintText, viewCtx } from '../lib/hint';
import type { Hint } from '../lib/hint';
import type { RoomConn } from '../net/connection';
import '../styles/cards.css';
import '../styles/table.css';
import '../styles/summary.css';

export type RoundResultView = NonNullable<RoundView['result']>;

// Heights (logical px, mockup .barL and .footL) and the room they leave.
export const END_BAR_HEIGHT = 32;
export const END_FOOT_HEIGHT = 46;
const BODY_PADDING = 20; // .end-body: 14 above, 6 below
const TABLE_PADDING = 10; // .end-table: 4 + 4 inside, 1 + 1 border
const ROW_HEIGHT = 33; // mockup .prow2
const MIN_ROW_HEIGHT = 24; // one column, many players
const MIN_GRID_ROW = 22; // two columns
// The result column: the mockup's 300 px, narrower beside two columns of players.
const RESULT_WIDTH = 300;
const RESULT_WIDTH_NARROW = 250;
// The kitty: 30 × 42 cards in one row (4 px apart, or overlapping down to
// 14 px), else two overlapping rows of 24 × 34 cards.
const KITTY_GAP = 4;
const KITTY_MIN_STEP = 14;
const KITTY_MC = { width: 30, height: 42 } as const;
const KITTY_XS = { width: 24, height: 34, font: 11 } as const;
const KITTY_ROW_OFFSET = 24; // the second row sits this far below the first, leaving its rank and suit in view

const SPEEDS: readonly Speed[] = ['fast', 'normal', 'slow', 'verySlow'];
const SPEED_KEYS: Record<Speed, MsgKey> = { fast: 'speed.fast', normal: 'speed.normal', slow: 'speed.slow', verySlow: 'speed.verySlow' };

// The height the players' rows may use on a stage this tall.
export function tableRoom(stageHeight: number): number {
  return stageHeight - END_BAR_HEIGHT - END_FOOT_HEIGHT - BODY_PADDING - TABLE_PADDING;
}

// One column of 33 px rows while they fit; then shorter rows, down to 24 px;
// then two columns.
export function tableLayout(players: number, room: number): { columns: 1 | 2; rowHeight: number } {
  if (players * ROW_HEIGHT <= room) return { columns: 1, rowHeight: ROW_HEIGHT };
  if (players * MIN_ROW_HEIGHT <= room) return { columns: 1, rowHeight: Math.floor(room / players) };
  const perColumn = Math.ceil(players / 2);
  return { columns: 2, rowHeight: Math.max(MIN_GRID_ROW, Math.min(ROW_HEIGHT, Math.floor(room / perColumn))) };
}

// How the buried cards sit in a column this wide.
export function kittyLayout(count: number, width: number): { rows: 1 | 2; perRow: number; step: number; size: 'mc' | 'xs' } {
  const apart = KITTY_MC.width + KITTY_GAP;
  if (count <= 1 || count * apart - KITTY_GAP <= width) return { rows: 1, perRow: count, step: apart, size: 'mc' };
  const overlap = (width - KITTY_MC.width) / (count - 1);
  if (overlap >= KITTY_MIN_STEP) return { rows: 1, perRow: count, step: overlap, size: 'mc' };
  const perRow = Math.ceil(count / 2);
  return { rows: 2, perRow, step: Math.min(KITTY_XS.width + KITTY_GAP, (width - KITTY_XS.width) / (perRow - 1)), size: 'xs' };
}

export type Side = 'dealer' | 'friend' | 'attacker';

export interface SummaryRow {
  seat: number;
  id: string;
  name: string;
  you: boolean;
  side: Side;
  points: number | null; // an attacker's pile; the dealer's side has none (rules 10.3)
  before: number; // the level the round began at
  after: number; // the level now (A at most)
  gain: number; // levels gained this round
  passedA: boolean;
}

function finished(view: View): { round: RoundView; result: RoundResultView } | null {
  const round = view.round;
  return round !== null && round.result !== null ? { round, result: round.result } : null;
}

function onDealerSide(round: RoundView, seat: number): boolean {
  return seat === round.dealer || round.friends.includes(seat);
}

// Every player, the dealer first, then the friends, then the attackers by
// points (ties in seat order).
export function summaryRows(view: View): SummaryRow[] {
  const f = finished(view);
  if (f === null) return [];
  const { round, result } = f;
  const rows = view.players.map((p, seat): SummaryRow => {
    const side: Side = seat === round.dealer ? 'dealer' : round.friends.includes(seat) ? 'friend' : 'attacker';
    const gain = result.winningSeats.includes(seat) ? result.gain : 0;
    const passedA = result.passedA.includes(seat);
    const after = result.levelsAfter[seat] ?? p.level;
    return {
      seat,
      id: p.id,
      name: p.name,
      you: view.you?.seat === seat,
      side,
      points: side === 'attacker' ? (round.piles[seat] ?? 0) : null,
      before: round.levels[seat] ?? after - gain,
      after,
      gain,
      passedA,
    };
  });
  const order: Record<Side, number> = { dealer: 0, friend: 1, attacker: 2 };
  return rows.sort((a, b) => order[a.side] - order[b.side] || (b.points ?? 0) - (a.points ?? 0) || a.seat - b.seat);
}

// The headline, from the viewer's side (neutral for a viewer without a seat).
export function headlineKey(view: View): MsgKey {
  const f = finished(view);
  if (f === null) return 'hint.roundOver';
  const { round, result } = f;
  const me = view.you?.seat ?? -1;
  if (me < 0) return result.dealerSideWins ? 'end.dealerHolds' : 'end.attackersTakeOver';
  if (onDealerSide(round, me)) return result.dealerSideWins ? 'end.hold' : 'end.lose';
  return result.dealerSideWins ? 'end.lose' : 'end.takeOver';
}

// How far the winners go up (rules 11.3).
export function gainHint(result: RoundResultView): Hint {
  const n = result.gain;
  if (result.dealerSideWins) return { key: n === 1 ? 'end.up.dealer.one' : 'end.up.dealer.other', params: { n } };
  if (n > 0) return { key: n === 1 ? 'end.up.attackers.one' : 'end.up.attackers.other', params: { n } };
  return { key: 'end.up.none' };
}

// Whether an attacker won the last trick, so the kitty counts (11.1).
function kittyCounts(round: RoundView, result: RoundResultView): boolean {
  return round.lastTrick !== null ? !onDealerSide(round, round.lastTrick.winning) : result.kittyBonus > 0;
}

export function kittyHint(view: View): Hint {
  const f = finished(view);
  if (f === null) return { key: 'end.kittyNone', params: { points: 0 } };
  const { round, result } = f;
  return kittyCounts(round, result)
    ? { key: 'end.kitty', params: { points: result.kittyPoints, multiplier: result.multiplier, bonus: result.kittyBonus } }
    : { key: 'end.kittyNone', params: { points: result.kittyPoints } };
}

// Who won the last trick, and with what (the lead's shape: the winner's play
// matches it), or that it went to the dealer's side.
export function lastTrickHint(view: View): Hint | null {
  const f = finished(view);
  const last = f?.round.lastTrick ?? null;
  if (f === null || last === null) return null;
  const seat = last.winning;
  const name: Record<string, string> = seat === view.you?.seat ? { nameKey: 'seat.you' } : { name: view.players[seat]?.name ?? '' };
  if (!kittyCounts(f.round, f.result)) return { key: 'end.lastTrickDealer', params: name };
  const units = last.units;
  const cards = last.plays[0]?.cards.length ?? 0;
  let play: { playKey: MsgKey; n: number };
  if (units.length !== 1) play = { playKey: 'end.play.throw', n: cards };
  else if (units[0].length > 1) play = { playKey: 'end.play.tractor', n: cards };
  else if (units[0].width === 1) play = { playKey: 'end.play.single', n: 1 };
  else if (units[0].width === 2) play = { playKey: 'end.play.pair', n: 2 };
  else play = { playKey: 'end.play.set', n: units[0].width };
  return { key: 'end.lastTrick', params: { ...name, ...play } };
}

// The attackers' total against the threshold: "they" for the dealer's side.
export function totalHint(view: View): Hint {
  const f = finished(view);
  const p = f?.result.attackerPoints ?? 0;
  const t = view.math?.threshold ?? 0;
  const me = view.you?.seat ?? -1;
  const attacker = f !== null && me >= 0 && !onDealerSide(f.round, me);
  return { key: attacker ? 'end.totalYou' : 'end.totalThey', params: { p, t } };
}

// Who deals the next round, at their level after this one (11.4).
export function nextDealerHint(view: View): Hint {
  const f = finished(view);
  if (f === null) return { key: 'hint.roundOver' };
  const next = f.result.nextDealer;
  const level = levelLabel(f.result.levelsAfter[next] ?? view.players[next]?.level ?? 2);
  return next === view.you?.seat ? { key: 'end.nextYou', params: { level } } : { key: 'end.next', params: { name: view.players[next]?.name ?? '', level } };
}

// A hint with its values in bold: the template is split at its placeholders.
// A parameter whose name ends in "Key" is a message key translated first, as
// in hintText.
function Bold(props: { hint: Hint }): React.JSX.Element {
  const { lang } = useI18n();
  const values = hintValues(lang, props.hint);
  const parts = translate(lang, props.hint.key).split(/\{(\w+)\}/);
  return (
    <>
      {parts.map((part, i) => (i % 2 === 0 ? part : <b key={i}>{Object.hasOwn(values, part) ? values[part] : `{${part}}`}</b>))}
    </>
  );
}

function hintValues(lang: Lang, hint: Hint): Record<string, string | number> {
  const values: Record<string, string | number> = {};
  const nested: [string, string][] = [];
  for (const [name, value] of Object.entries(hint.params ?? {})) {
    if (name.endsWith('Key') && name.length > 3 && typeof value === 'string') nested.push([name.slice(0, -3), value]);
    else values[name] = value;
  }
  for (const [name, key] of nested) values[name] = translate(lang, key as MsgKey, values);
  return values;
}

// ---------------------------------------------------------------------------
// The summary: the result on the left, the players on the right.

export function RoundSummary(props: { view: View; height: number; onLastTrick(): void }): React.JSX.Element | null {
  const { lang, t } = useI18n();
  const { view } = props;
  const f = finished(view);
  if (f === null) return null;
  const { round, result } = f;
  const rows = summaryRows(view);
  const layout = tableLayout(rows.length, tableRoom(props.height));
  const perColumn = Math.ceil(rows.length / layout.columns);
  const compact = layout.columns === 2;
  const resultWidth = compact ? RESULT_WIDTH_NARROW : RESULT_WIDTH;
  const head = headlineKey(view);
  const last = lastTrickHint(view);
  const lost = head === 'end.lose';

  return (
    <div className={compact ? 'end-body narrow' : 'end-body'} data-testid="end-summary">
      <section className="end-result" style={{ width: resultWidth }}>
        <h2 className={lost ? 'end-headline lose' : 'end-headline'} data-testid="end-headline">
          {t(head)}
        </h2>
        <p className="end-gain" data-testid="end-gain">
          {hintText(lang, gainHint(result))}
        </p>
        <div className="end-math">
          <p data-testid="end-caught">
            <Bold hint={{ key: 'end.caught', params: { n: result.trickPoints } }} />
          </p>
          <p data-testid="end-kitty">
            <Bold hint={kittyHint(view)} />
          </p>
          {last !== null && (
            <button
              type="button"
              className="end-last"
              data-testid="end-last"
              data-action="last-trick"
              title={t('end.lastTrickTitle')}
              onClick={props.onLastTrick}
            >
              {hintText(lang, last)}
            </button>
          )}
          <p className="end-total" data-testid="end-total">
            <Bold hint={totalHint(view)} />
          </p>
        </div>
        <KittyCards round={round} kitty={result.kitty} width={resultWidth} />
      </section>
      <section
        className="end-table"
        data-testid="end-table"
        data-columns={layout.columns}
        style={{ gridTemplateRows: `repeat(${perColumn}, ${layout.rowHeight}px)` }}
      >
        {rows.map((row, i) => (
          <PlayerRow key={row.id} row={row} compact={compact} last={i % perColumn === perColumn - 1 || i === rows.length - 1} />
        ))}
      </section>
    </div>
  );
}

// The buried cards face up, sorted as a hand.
function KittyCards(props: { round: RoundView; kitty: readonly CardId[]; width: number }): React.JSX.Element {
  const { t } = useI18n();
  const ctx = viewCtx(props.round);
  const cards = sortHand(props.kitty, ctx);
  const layout = kittyLayout(cards.length, props.width);
  const card = layout.size === 'mc' ? KITTY_MC : KITTY_XS;
  const used = Math.min(cards.length, layout.perRow);
  const width = used > 0 ? (used - 1) * layout.step + card.width : 0;
  const height = layout.rows === 2 ? KITTY_ROW_OFFSET + card.height : card.height;
  const ctxTrump = (id: CardId): boolean => groupOf(kindOf(id), ctx) === 'T';
  return (
    <div className="end-kitty">
      <div className="section-label end-kitty-label">{t('end.kittyCards')}</div>
      <div className="end-kitty-cards" data-testid="kitty" style={{ width, height }}>
        {cards.map((id, i) => {
          const row = Math.floor(i / layout.perRow);
          const col = i % layout.perRow;
          return (
            <span key={id} className="kitty-slot" data-kitty-card={id} style={{ left: col * layout.step, top: row * KITTY_ROW_OFFSET }}>
              {layout.size === 'mc' ? (
                <PlayingCard id={id} size="mc" trump={ctxTrump(id)} />
              ) : (
                <PlayingCard
                  id={id}
                  size="xs"
                  trump={ctxTrump(id)}
                  style={{ width: KITTY_XS.width, height: KITTY_XS.height, fontSize: KITTY_XS.font }}
                />
              )}
            </span>
          );
        })}
      </div>
    </div>
  );
}

function PlayerRow(props: { row: SummaryRow; compact: boolean; last: boolean }): React.JSX.Element {
  const { t } = useI18n();
  const { row, compact } = props;
  const rose = row.passedA || row.after > row.before;
  const level = row.passedA
    ? t('end.passedA', { from: levelLabel(row.before) })
    : rose
      ? t('end.levelUp', { from: levelLabel(row.before), to: levelLabel(row.after) })
      : t('seat.level', { level: levelLabel(row.after) });
  const sideKey: MsgKey = row.side === 'dealer' ? 'end.side.dealer' : row.side === 'friend' ? 'end.side.friend' : 'end.side.attacker';
  const classes = ['end-row', compact ? 'compact' : null, props.last ? 'last' : null, row.you ? 'you' : null].filter(Boolean).join(' ');
  return (
    <div className={classes} data-testid={`end-row-${row.seat}`} data-side={row.side}>
      <span className="end-who">
        <span className="end-name">{row.you ? t('seat.you') : row.name}</span>
        {compact && row.side === 'dealer' && (
          <span className="badge-z" title={t(sideKey)}>
            {t('seat.dealer')}
          </span>
        )}
        {compact && row.side === 'friend' && <span className="badge-f">{t('seat.friend')}</span>}
      </span>
      {!compact && <span className={row.side === 'attacker' ? 'end-side' : 'end-side g'}>{t(sideKey)}</span>}
      <span className="end-pts">{row.points !== null ? t('seat.points', { n: row.points }) : ''}</span>
      <span className={rose ? 'end-lv up' : 'end-lv'}>{level}</span>
    </div>
  );
}

// ---------------------------------------------------------------------------
// The bar and the parts of the foot shared with the game over screen.

export function EndBar(props: { view: View; title: string; trump?: boolean }): React.JSX.Element {
  const { t } = useI18n();
  const round = props.view.round;
  return (
    <header className="topbar end-bar" data-testid="end-bar">
      <span className="topbar-code">{props.view.code}</span>
      {props.trump && round !== null && round.trump !== null && (
        <div className="trump-badge" data-testid="trump-badge">
          <span className="badge-label">{t('table.trump')}</span>
          {round.trump === 'NT' ? (
            <>
              {levelLabel(round.level)} <small>{t('table.noTrump')}</small>
            </>
          ) : (
            <>
              {levelLabel(round.level)}
              {suitGlyph(round.trump)}
            </>
          )}
        </div>
      )}
      <span className="end-bar-title">{props.title}</span>
      <LangSwitch />
    </header>
  );
}

// A move the host sends once: its button waits until the room answers, or
// refuses (the refusal is shown as a toast), or the connection drops.
export function useSendOnce(conn: RoomConn, seq: number): { live: boolean; busy: boolean; sendOnce(intent: Intent): void } {
  const live = conn.status === 'open';
  const [sentSeq, setSentSeq] = useState<number | null>(null);
  useEffect(() => {
    if (!live) setSentSeq(null);
  }, [live]);
  useEffect(() => {
    if (conn.lastError !== null) setSentSeq(null);
  }, [conn.lastError]);
  const busy = sentSeq === seq;
  return {
    live,
    busy,
    sendOnce(intent) {
      if (!live || busy) return;
      setSentSeq(seq);
      conn.send(intent);
    },
  };
}

function SpeedPicker(props: { speed: Speed; enabled: boolean; onPick(speed: Speed): void }): React.JSX.Element {
  const { t } = useI18n();
  const labelId = useId();
  return (
    <div className="end-speed" role="group" aria-labelledby={labelId}>
      <span className="end-speed-label" id={labelId}>
        {t('lobby.speed')}
      </span>
      <div className="end-seg">
        {SPEEDS.map((speed) => {
          const on = props.speed === speed;
          return (
            <button
              key={speed}
              type="button"
              data-action={`speed-${speed}`}
              className={on ? 'on' : undefined}
              aria-pressed={on}
              disabled={!props.enabled}
              onClick={() => {
                if (!on) props.onPick(speed);
              }}
            >
              {t(SPEED_KEYS[speed])}
            </button>
          );
        })}
      </div>
    </div>
  );
}

// What a guest sees in place of the host's button: whom they wait for.
export function HostWait(props: { view: View; testId: string; waiting: MsgKey; offline: MsgKey }): React.JSX.Element {
  const { t } = useI18n();
  const host = props.view.players.find((p) => p.id === props.view.hostId) ?? null;
  const name = host?.name ?? '';
  return (
    <span className="end-waiting" data-testid={props.testId}>
      {t(host !== null && !host.online ? props.offline : props.waiting, { name })}
    </span>
  );
}

// ---------------------------------------------------------------------------
// The screen.

export function RoundEnd(props: { conn: RoomConn }): React.JSX.Element {
  const view = props.conn.view;
  if (view === null || view.you === null || finished(view) === null) throw new Error('RoundEnd needs a seated view of a finished round');
  return <RoundEndScreen conn={props.conn} view={view} />;
}

function RoundEndScreen(props: { conn: RoomConn; view: View }): React.JSX.Element {
  const { conn, view } = props;
  const { t } = useI18n();
  const { height } = useStageSize();
  const { live, busy, sendOnce } = useSendOnce(conn, view.seq);
  const [sheet, setSheet] = useState(false);
  const closeSheet = useCallback(() => setSheet(false), []);
  const amHost = view.you?.isHost === true;

  return (
    <div className="end-screen" data-testid="phase-roundEnd">
      <EndBar view={view} title={t('phase.roundEnd', { n: view.roundNumber })} trump />
      <RoundSummary view={view} height={height} onLastTrick={() => setSheet(true)} />
      <footer className="end-foot">
        <p className="end-next" data-testid="next-dealer">
          <Bold hint={nextDealerHint(view)} />
        </p>
        {amHost ? (
          <>
            <SpeedPicker
              speed={view.settings.speed}
              enabled={live}
              onPick={(speed) => {
                if (live) conn.send({ t: 'settings', speed });
              }}
            />
            <button
              type="button"
              className="btn btn-go end-go"
              data-action="next-round"
              disabled={!live || busy}
              onClick={() => sendOnce({ t: 'nextRound' })}
            >
              {t('end.nextRound')}
            </button>
          </>
        ) : (
          <HostWait view={view} testId="end-waiting" waiting="end.waiting" offline="end.waitingOffline" />
        )}
      </footer>
      {sheet && <LastTrickSheet view={view} onClose={closeSheet} />}
    </div>
  );
}
