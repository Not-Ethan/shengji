// The join step, shown in a room to a viewer without a seat (design 7.1):
// - in the lobby, a name field and Join;
// - when some seats are offline, "Take your seat back" with one button per
//   offline seat (claiming adds this device to the seat; the table is told);
// - otherwise, why there is no way in (game started, or room full).
//
// Join (a tap or Enter in the name field) and each claim are sent once, then
// wait for the room to answer (a new view or an error), like the Lobby's
// Start; a dropped connection may have lost the message, so it lets them work
// again.

import { useEffect, useId, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { cleanName, sameName } from '../../room/names';
import type { Intent, PlayerView, RoomError } from '../../room/types';
import { errorKey, useI18n } from '../i18n/index';
import type { RoomConn } from '../net/connection';
import { getSavedName, saveName } from '../net/identity';

// The name the server would store, or why it would refuse it: the same
// cleaning and the same uniqueness rule (src/room/names.ts), so the common
// mistakes show at once without a round trip.
export function checkJoinName(
  raw: string,
  players: readonly PlayerView[],
): { ok: true; name: string } | { ok: false; error: 'name-empty' | 'name-taken' } {
  const name = cleanName(raw);
  if (name === '') return { ok: false, error: 'name-empty' };
  if (players.some((p) => sameName(p.name, name))) return { ok: false, error: 'name-taken' };
  return { ok: true, name };
}

export function JoinGate(props: { conn: RoomConn }): React.JSX.Element {
  const { conn } = props;
  const { t } = useI18n();
  const nameId = useId();
  const [name, setName] = useState(getSavedName);
  const [localError, setLocalError] = useState<RoomError | null>(null);

  const view = conn.view;
  if (!view) throw new Error('JoinGate needs a view');
  const live = conn.status === 'open';
  const offline = view.claimable
    .map((id) => view.players.find((p) => p.id === id))
    .filter((p): p is PlayerView => p !== undefined);
  const error = localError ?? conn.lastError;

  // The seq of the view a join or claim was sent under, until the room
  // answers. An answer brings a new connection snapshot; until one comes, the
  // ref also stops a second tap handled before React renders again. A refusal
  // ends the wait for good: typing a new name (which hides the refusal) must
  // not start it again.
  const seq = view.seq;
  const [sentAt, setSentAt] = useState<number | null>(null);
  const sentFrom = useRef<RoomConn | null>(null);
  const busy = sentAt === seq && conn.lastError === null;
  useEffect(() => {
    if (!live) setSentAt(null);
  }, [live]);
  useEffect(() => {
    if (conn.lastError !== null) setSentAt(null);
  }, [conn.lastError]);

  function forget(): void {
    setLocalError(null);
    if (conn.lastError !== null) conn.clearError();
  }

  function waiting(): boolean {
    return busy || sentFrom.current === conn;
  }

  function sendOnce(intent: Intent): void {
    sentFrom.current = conn;
    forget();
    setSentAt(seq);
    conn.send(intent);
  }

  function onJoin(e: FormEvent<HTMLFormElement>): void {
    e.preventDefault();
    if (!live || !view || waiting()) return;
    const checked = checkJoinName(name, view.players);
    if (!checked.ok) {
      setLocalError(checked.error);
      return;
    }
    saveName(checked.name);
    sendOnce({ t: 'join', name: checked.name });
  }

  function onClaim(playerId: string): void {
    if (!live || waiting()) return;
    sendOnce({ t: 'claim', playerId });
  }

  const closedTitle = view.phase === 'lobby' ? t('join.full') : t('join.started');

  return (
    <div className="join" data-testid="join">
      <section className="join-side">
        <h1 className="join-title">{t('join.title', { code: view.code })}</h1>
        {view.phase === 'lobby' && (
          <>
            <h2 className="section-label">{t('join.here')}</h2>
            {view.players.length === 0 ? (
              <p className="muted">{t('join.nobody')}</p>
            ) : (
              <ul className="name-chips">
                {view.players.map((p) => (
                  <li key={p.id} className={p.online ? 'chip' : 'chip chip-offline'}>
                    {p.name}
                    {p.id === view.hostId && <span className="badge-host">{t('room.host')}</span>}
                  </li>
                ))}
              </ul>
            )}
          </>
        )}
      </section>

      <section className="join-main">
        {view.canJoin && (
          <form className="panel join-panel" onSubmit={onJoin}>
            <label className="field-label" htmlFor={nameId}>
              {t('name.label')}
            </label>
            <div className="join-row">
              <input
                id={nameId}
                className="field"
                data-testid="name-input"
                value={name}
                placeholder={t('name.placeholder')}
                autoComplete="nickname"
                enterKeyHint="go"
                onChange={(e) => {
                  setName(e.target.value);
                  forget();
                }}
              />
              <button type="submit" className="btn btn-go" data-action="join-room" disabled={!live || busy}>
                {t('join.join')}
              </button>
            </div>
          </form>
        )}

        {offline.length > 0 && (
          <div className="panel claim-panel">
            <h2 className="panel-title">{t('join.claim.title')}</h2>
            <p className="muted small">{t('join.claim.body')}</p>
            <div className="claim-list">
              {offline.map((p) => (
                <button
                  key={p.id}
                  type="button"
                  className="btn btn-ghost claim-btn"
                  data-action={`claim-${p.id}`}
                  disabled={!live || busy}
                  onClick={() => onClaim(p.id)}
                >
                  {p.name}
                </button>
              ))}
            </div>
          </div>
        )}

        {!view.canJoin && offline.length === 0 && (
          <div className="panel closed-panel">
            <h2 className="panel-title">{closedTitle}</h2>
            {view.phase !== 'lobby' && <p className="muted small">{t('join.startedBody')}</p>}
          </div>
        )}

        <p className="form-problem" role="status" aria-live="polite">
          {error ? t(errorKey(error)) : ''}
        </p>
      </section>
    </div>
  );
}
