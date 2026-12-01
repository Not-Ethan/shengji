// A room's page, /r/CODE. It holds the connection and shows, in order of
// precedence: the room does not exist; connecting (no view yet); the join step
// (no seat); or the screen for the room's phase. Over the seated screens sit
// the toasts (announcements, seats taken back, errors on the end screens); over
// every screen with a view, the banner while the connection is re-established.

import { useEffect, useRef } from 'react';
import type { MouseEvent, ReactNode } from 'react';
import type { View } from '../../room/types';
import { OfflineBanner } from '../components/OfflineBanner';
import { Screen } from '../components/Stage';
import { Toasts } from '../components/Toasts';
import { debugWanted, installDebug } from '../debug';
import { useI18n } from '../i18n/index';
import { navigate } from '../lib/route';
import { useRoom } from '../net/connection';
import type { RoomConn } from '../net/connection';
import { GameOver } from './GameOver';
import { JoinGate } from './JoinGate';
import { Lobby } from './Lobby';
import { RoundEnd } from './RoundEnd';
import { Table } from './Table';

export function Room(props: { code: string }): React.JSX.Element {
  const conn = useRoom(props.code);
  // window.__shengji (src/client/debug.ts) always reads the latest connection.
  const latest = useRef(conn);
  useEffect(() => {
    latest.current = conn;
  });
  useEffect(() => {
    if (debugWanted()) installDebug(() => latest.current);
  }, []);
  return <RoomContent code={props.code} conn={conn} />;
}

// What Room shows for a given connection state (separate from the hook so it
// can be rendered with any RoomConn).
export function RoomContent(props: { code: string; conn: RoomConn }): React.JSX.Element {
  const { conn, code } = props;

  if (conn.status === 'missing') return <Missing code={code} />;
  if (conn.view === null) return <Connecting code={code} reconnecting={conn.status === 'reconnecting'} />;
  if (conn.view.you === null) {
    return (
      <>
        <Screen testId="room" bar={<CodeTag code={code} />}>
          <JoinGate conn={conn} />
        </Screen>
        <OfflineBanner status={conn.status} />
      </>
    );
  }
  const phase = conn.view.phase;
  return (
    <>
      <PhaseScreen conn={conn} view={conn.view} />
      {/* The lobby, the join step and the table show errors where they happen;
          the end screens have no such place, so their errors are toasts. */}
      <Toasts conn={conn} errors={phase === 'roundEnd' || phase === 'gameOver'} tall={phase === 'lobby'} onBar={phase === 'round'} />
      <OfflineBanner status={conn.status} />
    </>
  );
}

// The screen for each phase. A round is kept through roundEnd and gameOver
// (src/room/types.ts), so the fallback only shows for a view that breaks that.
function PhaseScreen(props: { conn: RoomConn; view: View }): React.JSX.Element {
  const { view } = props;
  const finished = view.round !== null && view.round.result !== null;
  switch (view.phase) {
    case 'lobby':
      return <Lobby conn={props.conn} />;
    case 'round':
      return view.round !== null ? <Table conn={props.conn} /> : <Placeholder view={view} title="phase.round" />;
    case 'roundEnd':
      return finished ? <RoundEnd conn={props.conn} /> : <Placeholder view={view} title="phase.roundEnd" />;
    case 'gameOver':
      return finished ? <GameOver conn={props.conn} /> : <Placeholder view={view} title="phase.gameOver" />;
  }
}

function CodeTag(props: { code: string }): React.JSX.Element {
  const { t } = useI18n();
  return (
    <span className="code-tag">
      <span className="code-tag-label">{t('room.label')}</span>
      <span className="code-tag-code">{props.code}</span>
    </span>
  );
}

function HomeLink(props: { children: ReactNode }): React.JSX.Element {
  const onClick = (e: MouseEvent<HTMLAnchorElement>): void => {
    if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    e.preventDefault();
    navigate('/');
  };
  return (
    <a href="/" className="btn btn-ghost" data-action="go-home" onClick={onClick}>
      {props.children}
    </a>
  );
}

function Missing(props: { code: string }): React.JSX.Element {
  const { t } = useI18n();
  return (
    <Screen testId="room-missing" bar={<CodeTag code={props.code} />}>
      <div className="message">
        <h1>{t('room.missing.title')}</h1>
        <p>{t('room.missing.body', { code: props.code })}</p>
        <HomeLink>{t('room.home')}</HomeLink>
      </div>
    </Screen>
  );
}

function Connecting(props: { code: string; reconnecting: boolean }): React.JSX.Element {
  const { t } = useI18n();
  return (
    <Screen testId="room-connecting" bar={<CodeTag code={props.code} />}>
      <div className="message">
        <div className="spinner" aria-hidden="true" />
        <p>{props.reconnecting ? t('room.reconnecting') : t('room.connecting')}</p>
      </div>
    </Screen>
  );
}

function Placeholder(props: {
  view: View;
  title: 'phase.lobby' | 'phase.round' | 'phase.roundEnd' | 'phase.gameOver';
}): React.JSX.Element {
  const { t } = useI18n();
  const { view } = props;
  return (
    <Screen testId={`phase-${view.phase}`} bar={<CodeTag code={view.code} />}>
      <div className="message">
        <h1>{t(props.title, { n: view.roundNumber })}</h1>
        <h2 className="section-label">{t('room.players')}</h2>
        <ol className="name-chips">
          {view.players.map((p) => (
            <li key={p.id} className={p.online ? 'chip' : 'chip chip-offline'}>
              {p.name}
              {p.id === view.you?.id && <span className="muted"> {t('room.you')}</span>}
              {p.id === view.hostId && <span className="badge-host">{t('room.host')}</span>}
              {!p.online && <span className="muted"> · {t('room.offline')}</span>}
            </li>
          ))}
        </ol>
      </div>
    </Screen>
  );
}
