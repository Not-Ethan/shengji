// The lobby (design 5.2), laid out sideways in two columns: on the left the
// room code, Copy invite link, and the settings with the table's numbers; on
// the right the seating list and Start game. Only the host's controls work;
// everyone else sees the same screen read-only, with a Leave button on their
// own row.
//
// The host moves a seat with its up / down buttons or by dragging its grip
// (pointer events, no drag library); either way one `reorder` intent carries
// the whole new order. The list shows that order at once and keeps showing it
// until the room's view catches up.

import { Fragment, useCallback, useEffect, useId, useRef, useState } from 'react';
import type { PointerEvent as ReactPointerEvent, ReactNode } from 'react';
import { MAX_PLAYERS, MIN_PLAYERS } from '../../engine/table';
import type { Intent, PlayerView, RoomError, Speed, View } from '../../room/types';
import { Screen, useStageSize } from '../components/Stage';
import { errorKey, useI18n } from '../i18n/index';
import type { MsgKey } from '../i18n/index';
import { dragShift, dropIndex, inOrder, moveItem } from '../lib/reorder';
import { roomPath } from '../lib/route';
import type { RoomConn } from '../net/connection';
import '../styles/lobby.css';

const SPEED_CHOICES: readonly { speed: Speed; key: MsgKey }[] = [
  { speed: 'fast', key: 'speed.fast' },
  { speed: 'normal', key: 'speed.normal' },
  { speed: 'slow', key: 'speed.slow' },
  { speed: 'verySlow', key: 'speed.verySlow' },
];

// How long "Link copied" shows, and how long a remove button stays armed.
const COPIED_MS = 2000;
const ARMED_MS = 3000;
// How long the list may show an order the room has not confirmed.
const PENDING_MS = 3000;

// The link that opens this room's join step.
export function inviteLink(origin: string, code: string): string {
  return origin + roomPath(code);
}

// Whether a scrolled list has more rows above and below what it shows (a
// pixel of slack for fractional scroll positions on a scaled stage).
export function listEdges(scrollTop: number, clientHeight: number, scrollHeight: number): { above: boolean; below: boolean } {
  return { above: scrollTop > 1, below: scrollTop + clientHeight < scrollHeight - 1 };
}

export function Lobby(props: { conn: RoomConn }): React.JSX.Element {
  const { conn } = props;
  const { t } = useI18n();
  const view = conn.view;
  if (!view) throw new Error('Lobby needs a view');

  const live = conn.status === 'open';
  const amHost = view.you?.isHost === true;
  const error = conn.lastError;

  // Start and Leave are sent once, then wait for the room to answer.
  const seq = view.seq;
  const [sentAt, setSentAt] = useState<number | null>(null);
  const busy = sentAt === seq && error === null;
  // A dropped connection may have lost the message: let the button work again.
  useEffect(() => {
    if (!live) setSentAt(null);
  }, [live]);

  function send(intent: Intent): void {
    if (!live) return;
    if (conn.lastError !== null) conn.clearError();
    conn.send(intent);
  }

  function sendOnce(intent: Intent): void {
    if (!live || busy) return;
    setSentAt(seq);
    send(intent);
  }

  const canStart = amHost && live && !busy && view.players.length >= MIN_PLAYERS;
  const note = error !== null ? t(errorKey(error)) : amHost ? t('lobby.noteHost') : t('lobby.noteGuest');

  return (
    <Screen testId="phase-lobby">
      <div className="lobby" data-testid="lobby">
        <section className="lobby-side">
          <Invite code={view.code} />
          <SettingsPanel view={view} enabled={amHost && live} send={send} />
        </section>

        <section className="lobby-main">
          <div className="lobby-head">
            <h2 className="section-label">{t('lobby.seating')}</h2>
            <span className="lobby-count">{t('lobby.count', { n: view.players.length, max: MAX_PLAYERS })}</span>
          </div>
          <SeatList
            view={view}
            live={live}
            amHost={amHost}
            leaveBusy={busy}
            send={send}
            leave={() => sendOnce({ t: 'leave' })}
            lastError={error}
          />
          <footer className="lobby-foot">
            <p className={error !== null ? 'lobby-note problem' : 'lobby-note'} role="status" aria-live="polite">
              {note}
            </p>
            {amHost ? (
              <button
                type="button"
                className="btn btn-go lobby-start"
                data-action="start"
                disabled={!canStart}
                onClick={() => sendOnce({ t: 'start' })}
              >
                {t('lobby.start')}
              </button>
            ) : (
              <span className="lobby-waiting">{t('lobby.waiting')}</span>
            )}
          </footer>
        </section>
      </div>
    </Screen>
  );
}

// ---------------------------------------------------------------------------
// The room code and Copy invite link.

function Invite(props: { code: string }): React.JSX.Element {
  const { t } = useI18n();
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), COPIED_MS);
    return () => clearTimeout(timer);
  }, [copied]);

  async function onCopy(): Promise<void> {
    const link = inviteLink(location.origin, props.code);
    if (await copyText(link)) setCopied(true);
    else window.prompt(t('lobby.copyPrompt'), link);
  }

  return (
    <div className="lobby-invite">
      <div className="lobby-code-box">
        <div className="section-label lobby-code-label">{t('lobby.code')}</div>
        <div className="lobby-code" data-testid="room-code">
          {props.code}
        </div>
      </div>
      <button type="button" className="btn btn-ghost lobby-copy" data-action="copy-link" onClick={() => void onCopy()}>
        {/* Both labels take up room, so the button keeps its width. */}
        <span className="swap">
          <span aria-hidden={copied}>{t('lobby.copy')}</span>
          <span aria-hidden={!copied}>{t('lobby.copied')}</span>
        </span>
      </button>
    </div>
  );
}

// The clipboard API needs a secure page (https, or localhost); a phone trying
// the dev server over the LAN falls back to the old copy command.
async function copyText(value: string): Promise<boolean> {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(value);
      return true;
    }
  } catch {
    // Refused: try the fallback.
  }
  try {
    const area = document.createElement('textarea');
    area.value = value;
    area.setAttribute('readonly', '');
    area.style.position = 'fixed';
    area.style.opacity = '0';
    document.body.appendChild(area);
    area.select();
    const ok = document.execCommand('copy');
    area.remove();
    return ok;
  } catch {
    return false;
  }
}

// ---------------------------------------------------------------------------
// Settings: decks and dealing speed, then the numbers they give.

function SettingsPanel(props: { view: View; enabled: boolean; send(intent: Intent): void }): React.JSX.Element {
  const { view, enabled, send } = props;
  const { t } = useI18n();
  const decksId = useId();
  const speedId = useId();
  const { settings } = view;
  const auto = settings.decks === 'auto';

  return (
    <div className="panel lobby-settings">
      <div className="lobby-setting">
        <span className="lobby-setting-label" id={decksId}>
          {t('lobby.decks')}
        </span>
        <div
          className={view.allowedDecks.length > 8 ? 'seg seg-decks many' : 'seg seg-decks'}
          role="group"
          aria-labelledby={decksId}
        >
          <SegButton
            action="decks-auto"
            className="seg-auto"
            on={auto}
            enabled={enabled}
            title={t('lobby.decksAutoTitle')}
            onPick={() => send({ t: 'settings', decks: 'auto' })}
          >
            {t('lobby.decksAuto')}
          </SegButton>
          {view.allowedDecks.map((n) => (
            <SegButton
              key={n}
              action={`decks-${n}`}
              on={settings.decks === n}
              implied={auto && view.decks === n}
              enabled={enabled}
              onPick={() => send({ t: 'settings', decks: n })}
            >
              {n}
            </SegButton>
          ))}
        </div>
      </div>

      <div className="lobby-setting">
        <span className="lobby-setting-label" id={speedId}>
          {t('lobby.speed')}
        </span>
        <div className="seg seg-speed" role="group" aria-labelledby={speedId}>
          {SPEED_CHOICES.map((choice) => (
            <SegButton
              key={choice.speed}
              action={`speed-${choice.speed}`}
              on={settings.speed === choice.speed}
              enabled={enabled}
              onPick={() => send({ t: 'settings', speed: choice.speed })}
            >
              {t(choice.key)}
            </SegButton>
          ))}
        </div>
      </div>

      <TableNumbers view={view} />
    </div>
  );
}

function SegButton(props: {
  action: string;
  on: boolean;
  implied?: boolean;
  enabled: boolean;
  className?: string;
  title?: string;
  onPick(): void;
  children: ReactNode;
}): React.JSX.Element {
  const classes = [props.className, props.on ? 'on' : null, props.implied ? 'implied' : null].filter(Boolean).join(' ');
  return (
    <button
      type="button"
      data-action={props.action}
      className={classes || undefined}
      aria-pressed={props.on}
      disabled={!props.enabled}
      title={props.title}
      onClick={() => {
        if (!props.on) props.onPick();
      }}
    >
      {props.children}
    </button>
  );
}

// Players, cards each, cards buried, friends called and points to take over
// (docs/rules.md section 2), or why there are none yet.
function TableNumbers(props: { view: View }): React.JSX.Element {
  const { t } = useI18n();
  const m = props.view.math;
  if (m === null) {
    return (
      <p className="lobby-math lobby-math-wait" data-testid="table-math">
        {t('lobby.needPlayers', { n: MIN_PLAYERS })}
      </p>
    );
  }
  return (
    <ul className="lobby-math" data-testid="table-math">
      <li>
        <Counted template={t('lobby.players')} n={m.players} />
      </li>
      <li>
        <Counted template={t(m.hand === 1 ? 'lobby.hand.one' : 'lobby.hand.other')} n={m.hand} />
      </li>
      <li>
        <Counted template={t('lobby.kitty')} n={m.kitty} />
      </li>
      <li>
        <Counted template={t(m.friends === 1 ? 'lobby.friends.one' : 'lobby.friends.other')} n={m.friends} />
      </li>
      <li className="wide">
        <Counted template={t('lobby.threshold')} n={m.threshold} />
      </li>
    </ul>
  );
}

// A dictionary template with its {n} shown in bold. t(key) without params
// leaves the placeholder in place.
function Counted(props: { template: string; n: number }): React.JSX.Element {
  const parts = props.template.split('{n}');
  return (
    <>
      {parts.map((part, i) => (
        <Fragment key={i}>
          {i > 0 && <b>{props.n}</b>}
          {part}
        </Fragment>
      ))}
    </>
  );
}

// ---------------------------------------------------------------------------
// The seating list.

interface Drag {
  pointerId: number;
  ids: string[]; // the order when the drag began
  from: number;
  startY: number; // viewport px
  centres: number[]; // the rows' centres, logical px within the list
  pitch: number; // logical px from one row to the next
  dy: number; // logical px the row has been dragged
  target: number;
}

function SeatList(props: {
  view: View;
  live: boolean;
  amHost: boolean;
  leaveBusy: boolean;
  send(intent: Intent): void;
  leave(): void;
  lastError: RoomError | null;
}): React.JSX.Element {
  const { view, live, amHost, send } = props;
  const { t } = useI18n();
  const { scale } = useStageSize();
  const listRef = useRef<HTMLOListElement>(null);

  // Which edges of the list have more rows beyond them (they fade out).
  const [edges, setEdges] = useState({ above: false, below: false });
  const measureEdges = useCallback(() => {
    const list = listRef.current;
    if (!list) return;
    const next = listEdges(list.scrollTop, list.clientHeight, list.scrollHeight);
    setEdges((prev) => (prev.above === next.above && prev.below === next.below ? prev : next));
  }, []);
  useEffect(measureEdges); // after every render: rows come and go
  useEffect(() => {
    window.addEventListener('resize', measureEdges);
    return () => window.removeEventListener('resize', measureEdges);
  }, [measureEdges]);

  // An order sent to the room and not yet seen in a view.
  const [pending, setPending] = useState<string[] | null>(null);
  const players: PlayerView[] = (pending && inOrder(view.players, pending)) || view.players;
  const ids = players.map((p) => p.id);
  const viewOrder = view.players.map((p) => p.id).join(' ');

  useEffect(() => {
    if (pending === null) return;
    if (pending.join(' ') === viewOrder) {
      setPending(null);
      return;
    }
    const timer = setTimeout(() => setPending(null), PENDING_MS);
    return () => clearTimeout(timer);
  }, [pending, viewOrder]);

  // A refused reorder: show the room's order again.
  useEffect(() => {
    if (props.lastError !== null) setPending(null);
  }, [props.lastError]);

  function reorder(order: string[]): void {
    if (!amHost || !live || order.join(' ') === ids.join(' ')) return;
    setPending(order);
    send({ t: 'reorder', order });
  }

  // Removing someone takes two taps on the same button.
  const [armed, setArmed] = useState<string | null>(null);
  useEffect(() => {
    if (armed === null) return;
    const timer = setTimeout(() => setArmed(null), ARMED_MS);
    return () => clearTimeout(timer);
  }, [armed]);

  function onRemove(playerId: string): void {
    if (armed !== playerId) {
      setArmed(playerId);
      return;
    }
    setArmed(null);
    send({ t: 'remove', playerId });
  }

  // Dragging. The ref holds the live drag for the pointer handlers; the state
  // copy redraws the rows.
  const dragRef = useRef<Drag | null>(null);
  const [drag, setDrag] = useState<Drag | null>(null);

  function setDragBoth(next: Drag | null): void {
    dragRef.current = next;
    setDrag(next);
  }

  // Someone joined or left mid-drag: the indexes no longer mean anything.
  const order = ids.join(' ');
  useEffect(() => {
    const d = dragRef.current;
    if (d !== null && d.ids.join(' ') !== order) setDragBoth(null);
  }, [order]);

  function onGripDown(e: ReactPointerEvent<HTMLElement>, from: number): void {
    if (!amHost || !live || dragRef.current !== null) return;
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    const list = listRef.current;
    if (!list) return;
    const rows = Array.from(list.querySelectorAll<HTMLElement>('[data-seat-row]'));
    if (rows.length !== ids.length) return;
    // Layout positions (offsetTop ignores transforms and the stage's scale).
    const centres = rows.map((row) => row.offsetTop + row.offsetHeight / 2);
    const pitch = rows.length > 1 ? rows[1].offsetTop - rows[0].offsetTop : rows[0].offsetHeight;
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    setDragBoth({ pointerId: e.pointerId, ids, from, startY: e.clientY, centres, pitch, dy: 0, target: from });
  }

  function onGripMove(e: ReactPointerEvent<HTMLElement>): void {
    const d = dragRef.current;
    if (d === null || e.pointerId !== d.pointerId) return;
    // The row's centre may go one pixel past the end rows' centres: just far
    // enough to land at either end, without leaving the list.
    const last = d.centres.length - 1;
    const lo = d.centres[0] - d.centres[d.from] - 1;
    const hi = d.centres[last] - d.centres[d.from] + 1;
    const dy = Math.min(Math.max((e.clientY - d.startY) / scale, lo), hi);
    const target = dropIndex(d.centres, d.from, d.centres[d.from] + dy);
    if (dy !== d.dy || target !== d.target) setDragBoth({ ...d, dy, target });
  }

  function onGripUp(e: ReactPointerEvent<HTMLElement>): void {
    const d = dragRef.current;
    if (d === null || e.pointerId !== d.pointerId) return;
    setDragBoth(null);
    if (d.target !== d.from && d.ids.join(' ') === ids.join(' ')) reorder(moveItem(ids, d.from, d.target));
  }

  function onGripCancel(e: ReactPointerEvent<HTMLElement>): void {
    const d = dragRef.current;
    if (d !== null && e.pointerId === d.pointerId) setDragBoth(null);
  }

  return (
    <ol
      ref={listRef}
      className={['seat-list', drag ? 'is-dragging' : null, edges.above ? 'more-above' : null, edges.below ? 'more-below' : null]
        .filter(Boolean)
        .join(' ')}
      onScroll={measureEdges}
    >
      {players.map((p, i) => {
        const me = p.id === view.you?.id;
        const shift = drag ? dragShift(i, drag.from, drag.target, drag.dy, drag.pitch) : 0;
        const classes = ['seat-row', p.online ? null : 'offline', drag?.from === i ? 'dragging' : null].filter(Boolean).join(' ');
        return (
          <li
            key={p.id}
            className={classes}
            data-testid={`seat-${p.id}`}
            data-seat-row=""
            style={shift !== 0 ? { transform: `translateY(${shift}px)` } : undefined}
          >
            <span className="seat-num">{i + 1}</span>
            <span className="seat-name" title={p.name}>
              {p.name}
            </span>
            {p.id === view.hostId && <span className="badge-host">{t('room.host')}</span>}
            {me && <span className="seat-you">{t('room.you')}</span>}
            {!p.online && <span className="seat-offline">{t('room.offline')}</span>}

            {amHost ? (
              <span className="seat-tools">
                <button
                  type="button"
                  className="seat-tool"
                  data-action={`seat-up-${p.id}`}
                  aria-label={t('lobby.moveUp', { name: p.name })}
                  disabled={!live || i === 0}
                  onClick={() => reorder(moveItem(ids, i, i - 1))}
                >
                  <Icon path={UP} />
                </button>
                <button
                  type="button"
                  className="seat-tool"
                  data-action={`seat-down-${p.id}`}
                  aria-label={t('lobby.moveDown', { name: p.name })}
                  disabled={!live || i === players.length - 1}
                  onClick={() => reorder(moveItem(ids, i, i + 1))}
                >
                  <Icon path={DOWN} />
                </button>
                {me ? (
                  <span className="seat-tool-gap" />
                ) : (
                  <button
                    type="button"
                    className={armed === p.id ? 'seat-tool remove armed' : 'seat-tool remove'}
                    data-action={`remove-${p.id}`}
                    aria-label={t('lobby.remove', { name: p.name })}
                    disabled={!live}
                    onClick={() => onRemove(p.id)}
                  >
                    {armed === p.id ? t('lobby.removeConfirm') : <Icon path={CROSS} />}
                  </button>
                )}
                <span
                  className="seat-grip"
                  title={t('lobby.drag', { name: p.name })}
                  aria-hidden="true"
                  onPointerDown={(e) => onGripDown(e, i)}
                  onPointerMove={onGripMove}
                  onPointerUp={onGripUp}
                  onPointerCancel={onGripCancel}
                  onLostPointerCapture={onGripCancel}
                >
                  <Grip />
                </span>
              </span>
            ) : me ? (
              <button
                type="button"
                className="btn btn-ghost seat-leave"
                data-action="leave"
                disabled={!live || props.leaveBusy}
                onClick={props.leave}
              >
                {t('lobby.leave')}
              </button>
            ) : null}
          </li>
        );
      })}
    </ol>
  );
}

const UP = 'M4 10l4-4 4 4';
const DOWN = 'M4 6l4 4 4-4';
const CROSS = 'M5 5l6 6M11 5l-6 6';

function Icon(props: { path: string }): React.JSX.Element {
  return (
    <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true" focusable="false">
      <path d={props.path} fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

function Grip(): React.JSX.Element {
  return (
    <svg viewBox="0 0 10 16" width="10" height="16" aria-hidden="true" focusable="false">
      {[3, 8, 13].map((y) =>
        [2.5, 7.5].map((x) => <circle key={`${x}-${y}`} cx={x} cy={y} r="1.5" fill="currentColor" />),
      )}
    </svg>
  );
}
