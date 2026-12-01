// The end of the game (plan Task 20; design 5.8; rules 4 and 12): the winner
// or winners by name (several players passing A in the same round share the
// win), everyone's final level, and below them the last round's summary, the
// same as the round end screen showed it. The body scrolls; the bar and the
// foot stay put. The host can start a new game in the same room, which
// reopens the lobby with everyone back at level 2.

import { useCallback, useState } from 'react';
import type { View } from '../../room/types';
import { LastTrickSheet } from '../components/LastTrickSheet';
import { useStageSize } from '../components/Stage';
import { useI18n } from '../i18n/index';
import type { MsgKey, MsgParams } from '../i18n/index';
import { levelLabel } from '../lib/cardLabel';
import type { RoomConn } from '../net/connection';
import { EndBar, HostWait, RoundSummary, useSendOnce } from './RoundEnd';
import '../styles/summary.css';

type Translate = (key: MsgKey, params?: MsgParams) => string;

export interface Standing {
  seat: number;
  id: string;
  name: string;
  level: number; // A at most: a winner's level shows as A
  you: boolean;
  winner: boolean;
  online: boolean;
}

// Everyone, the winners first, then by level, highest first (ties in seat order).
export function finalStandings(view: View): Standing[] {
  const winners = view.winners ?? [];
  return view.players
    .map((p, seat): Standing => ({ seat, id: p.id, name: p.name, level: p.level, you: view.you?.seat === seat, winner: winners.includes(seat), online: p.online }))
    .sort((a, b) => Number(b.winner) - Number(a.winner) || b.level - a.level || a.seat - b.seat);
}

// "Ann", "Ann and Bo", "Ann, Bo and Cy" (Chinese: "Ann、Bo和Cy").
export function joinNames(names: readonly string[], t: Translate): string {
  if (names.length <= 1) return names[0] ?? '';
  return names.slice(0, -1).join(t('list.sep')) + t('list.last') + names[names.length - 1];
}

// The headline: who won, from the viewer's side.
export function winnersText(view: View, t: Translate): string {
  const winners = view.winners ?? [];
  const me = view.you?.seat ?? -1;
  const nameOf = (seat: number) => view.players[seat]?.name ?? '';
  if (winners.includes(me)) {
    const others = winners.filter((s) => s !== me).map(nameOf);
    return others.length === 0 ? t('over.youWin') : t('over.youShare', { names: joinNames(others, t) });
  }
  if (winners.length === 1) return t('over.winOne', { name: nameOf(winners[0]) });
  return t('over.winMany', { names: joinNames(winners.map(nameOf), t) });
}

export function GameOver(props: { conn: RoomConn }): React.JSX.Element {
  const view = props.conn.view;
  if (view === null || view.you === null || view.round === null || view.round.result === null) {
    throw new Error('GameOver needs a seated view of a finished game');
  }
  return <GameOverScreen conn={props.conn} view={view} />;
}

function GameOverScreen(props: { conn: RoomConn; view: View }): React.JSX.Element {
  const { conn, view } = props;
  const { t } = useI18n();
  const { height } = useStageSize();
  const { live, busy, sendOnce } = useSendOnce(conn, view.seq);
  const [sheet, setSheet] = useState(false);
  const closeSheet = useCallback(() => setSheet(false), []);
  const amHost = view.you?.isHost === true;
  const standings = finalStandings(view);

  return (
    <div className="end-screen over-screen" data-testid="phase-gameOver">
      <EndBar view={view} title={t('phase.gameOver')} />
      <div className="over-scroll" data-testid="over-scroll">
        <section className="over-top">
          <h1 className="over-headline" data-testid="over-headline">
            {winnersText(view, t)}
          </h1>
          <p className="over-passed" data-testid="over-passed">
            {t('over.passed', { n: view.roundNumber })}
          </p>
          <h2 className="section-label over-label">{t('over.final')}</h2>
          <ol className="over-levels" data-testid="final-levels">
            {standings.map((s) => (
              <li key={s.id} className={s.winner ? 'over-chip won' : 'over-chip'} data-testid={`final-${s.seat}`}>
                <span className="over-name">{s.you ? t('seat.you') : s.name}</span>
                <b className="over-lv">{t('seat.level', { level: levelLabel(s.level) })}</b>
                {s.winner && <span className="over-badge">{t('over.won')}</span>}
              </li>
            ))}
          </ol>
          <h2 className="section-label over-label">{t('over.lastRound')}</h2>
        </section>
        <RoundSummary view={view} height={height} onLastTrick={() => setSheet(true)} />
      </div>
      <footer className="end-foot">
        {amHost ? (
          <>
            <p className="end-next over-note">{t('over.newGameNote')}</p>
            <button type="button" className="btn btn-go end-go" data-action="new-game" disabled={!live || busy} onClick={() => sendOnce({ t: 'newGame' })}>
              {t('over.newGame')}
            </button>
          </>
        ) : (
          <HostWait view={view} testId="over-waiting" waiting="over.waiting" offline="over.waitingOffline" />
        )}
      </footer>
      {sheet && <LastTrickSheet view={view} onClose={closeSheet} />}
    </div>
  );
}
