// The table (design 5.3–5.7; mockups table-playing.png, dealing.png,
// burying.png, calling.png): a column of the top bar (32 px), the table area
// with the seats and the trick, the action row (36 px: hint line and buttons)
// and the hand (84 px, two rows for a long burying hand), all inside the
// stage's logical canvas, so nothing scrolls.
//
// Before play (plan Task 19):
//   dealing, declaring  the hand grows as it is dealt; the centre counts the
//                       deal and shows the standing declaration; five declare
//                       buttons replace the play buttons, with Pass and a
//                       countdown once the deal is over
//   burying             the dealer taps cards into K slots and buries them;
//                       everyone else sees that the dealer is burying
//   calling             the dealer picks the friend calls on a panel in place
//                       of the table, the hint line saying how the call being
//                       picked is answered; everyone else sees that the dealer
//                       is calling
//
// While calling and playing the dealer has a Buried button that opens the
// cards it buried (rules 5.3); nobody else is sent them.
//
// While playing, the viewer picks cards by tapping them; the play button is
// enabled only on their turn and only when the engine says the selection is
// legal: when leading, any cards of one group; when following, checkFollow
// against the lead's units (rules 9.1–9.4). Every move is sent once and its
// button waits for the room's answer. A refused move shows in the hint line
// until the viewer changes the selection or acts again.
//
// While the player the table waits for (the dealer burying or calling, or
// whoever is to play) is offline, the hint line says so (plan Task 20).
//
// Announcements (a declaration, the trump fixed, a friend revealed, a failed
// throw, a trick won) are toasts over the whole room page
// (components/Toasts.tsx), so they also show when the round ends with them.

import { useCallback, useEffect, useMemo, useState } from 'react';
import type { ReactNode } from 'react';
import type { CardId } from '../../engine/cards';
import type { Call } from '../../engine/friends';
import type { Intent, RoomError, RoundView, View } from '../../room/types';
import { ACTION_ROW_HEIGHT, ActionRow, BuriedButton } from '../components/ActionRow';
import { BuriedSheet } from '../components/BuriedSheet';
import { BuryCenter, WaitCenter, centreRegion, toggleBuried } from '../components/BuryCenter';
import { CallPanel } from '../components/CallPanel';
import type { CallDraft } from '../components/CallPanel';
import { DealCenter } from '../components/DealCenter';
import { DeclareBar, StandingNote } from '../components/DeclareBar';
import { Hand, handHeight } from '../components/Hand';
import { HintLine } from '../components/HintLine';
import { LastTrickSheet } from '../components/LastTrickSheet';
import { LevelsSheet } from '../components/LevelsSheet';
import { Seats } from '../components/Seats';
import { useStageSize } from '../components/Stage';
import { TOP_BAR_HEIGHT, TopBar } from '../components/TopBar';
import { TrickArea } from '../components/TrickArea';
import { errorKey, useI18n } from '../i18n/index';
import { callHint, callProblem, defaultCalls } from '../lib/callOptions';
import { cardText } from '../lib/cardLabel';
import { declareHint } from '../lib/declareButtons';
import { hintText, lineHint, playLabel, selectionProblem, turnHint, viewCtx } from '../lib/hint';
import type { Hint, Tone } from '../lib/hint';
import { seatLayout } from '../lib/seatLayout';
import type { RoomConn } from '../net/connection';
import '../styles/cards.css';
import '../styles/table.css';
import '../styles/phases.css';

// From this stage width the declare buttons have room for their "Set trump" label.
const DECLARE_LABEL_FROM = 760;

export function Table(props: { conn: RoomConn }): React.JSX.Element {
  const view = props.conn.view;
  if (view === null || view.round === null || view.you === null) throw new Error('Table needs a seated view of a round');
  return <TableScreen conn={props.conn} view={view} round={view.round} seat={view.you.seat} />;
}

// Whom the table waits for, when that player is offline: the dealer while
// burying or calling, the player to move while playing. Null when nobody is
// awaited, the viewer is, or the awaited player is online.
export function offlineWaitHint(view: View): Hint | null {
  const r = view.round;
  if (r === null || view.phase !== 'round') return null;
  const awaited = r.phase === 'burying' || r.phase === 'calling' ? r.dealer : r.phase === 'playing' ? r.turn : null;
  if (awaited === null || awaited === view.you?.seat) return null;
  const p = view.players[awaited];
  return p !== undefined && !p.online ? { key: 'hint.waitingOffline', params: { name: p.name } } : null;
}

// A refused move first, then the phase's own hint.
function withError(error: RoomError | null, hint: Hint, tone: Tone = 'info'): { hint: Hint; tone: Tone } {
  return error !== null ? { hint: { key: errorKey(error) }, tone: 'problem' } : { hint, tone };
}

function TableScreen(props: { conn: RoomConn; view: View; round: RoundView; seat: number }): React.JSX.Element {
  const { conn, view, round, seat } = props;
  const { lang, t } = useI18n();
  const { width, height } = useStageSize();
  const live = conn.status === 'open';
  const phase = round.phase;
  const dealing = phase === 'dealing' || phase === 'declaring';
  const isDealer = round.dealer === seat;
  const burying = phase === 'burying' && isDealer;
  const calling = phase === 'calling' && isDealer;
  const playing = phase === 'playing' || phase === 'done';

  const ctx = useMemo(() => viewCtx(round), [round]);
  const handH = useMemo(() => handHeight(round.hand, ctx, width, burying), [round.hand, ctx, width, burying]);
  const areaHeight = Math.max(80, height - TOP_BAR_HEIGHT - ACTION_ROW_HEIGHT - handH);

  // The selection: the cards to play, or while burying the cards chosen for
  // the slots, in the order chosen. When a chosen card leaves the hand (it
  // was played or buried, or a new round was dealt) the whole selection is dropped.
  const [picked, setPicked] = useState<CardId[]>([]);
  const held = useMemo(() => new Set(round.hand), [round.hand]);
  const stale = picked.some((id) => !held.has(id));
  const selected = stale ? [] : picked;
  useEffect(() => {
    if (stale) setPicked([]);
  }, [stale]);
  const selectedSet = useMemo(() => new Set(selected), [selected]);

  // A move is sent once; its button waits until the room answers.
  const [sentSeq, setSentSeq] = useState<number | null>(null);
  const busy = sentSeq === view.seq && conn.lastError === null;
  useEffect(() => {
    if (!live) setSentSeq(null); // a dropped connection may have lost it
  }, [live]);
  const ready = live && !busy;
  function send(intent: Intent): void {
    if (!ready) return;
    conn.clearError();
    setSentSeq(view.seq);
    conn.send(intent);
  }

  const kittySize = round.kittySize;
  const toggle = useCallback(
    (id: CardId) => {
      conn.clearError();
      if (burying) setPicked((prev) => toggleBuried(prev, id, kittySize));
      else setPicked((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
    },
    [conn, burying, kittySize],
  );
  function clear(): void {
    conn.clearError();
    setPicked([]);
  }

  // The dealer's friend calls, kept for the round being called.
  const friends = view.math?.friends ?? 0;
  const draftKey = `${view.roundNumber}`;
  const [draftState, setDraftState] = useState<(CallDraft & { key: string }) | null>(null);
  const draft: CallDraft = draftState !== null && draftState.key === draftKey ? draftState : { calls: defaultCalls(friends, ctx), selected: 0 };
  const setDraft = useCallback((d: CallDraft) => setDraftState({ ...d, key: draftKey }), [draftKey]);

  const [sheet, setSheet] = useState<'levels' | 'last' | 'buried' | null>(null);
  const closeSheet = useCallback(() => setSheet(null), []);
  // Only the dealer's view holds the buried cards, while calling and playing.
  const canSeeBuried = isDealer && round.buried.length > 0;
  const openBuried = canSeeBuried ? () => setSheet('buried') : undefined;

  const spots = useMemo(() => seatLayout(view.players.length, seat, width, areaHeight), [view.players.length, seat, width, areaHeight]);
  const compact = spots.length > 0 && spots[0].compact;
  const region = centreRegion(compact, width, areaHeight);

  // What each phase puts in the top bar, the table's centre, and the action row.
  let note: ReactNode | undefined;
  let status: ReactNode | undefined;
  let centre: ReactNode = null;
  let line: { hint: Hint; tone: Tone };
  let actions: ReactNode = null;
  if (dealing) {
    note = <StandingNote view={view} round={round} />;
    status = null;
    centre = <DealCenter view={view} round={round} region={region} />;
    line = withError(conn.lastError, declareHint(view));
    actions = (
      <DeclareBar
        round={round}
        seat={seat}
        enabled={ready}
        showLabel={width >= DECLARE_LABEL_FROM}
        onDeclare={(cards) => send({ t: 'declare', cards })}
        onPass={() => send({ t: 'pass' })}
      />
    );
  } else if (phase === 'burying' || phase === 'calling') {
    note = <DealerNote view={view} round={round} />;
    status = burying ? t('phase.bury', { n: kittySize }) : calling ? t(friends === 1 ? 'phase.callN.one' : 'phase.callN.other', { n: friends }) : null;
    if (phase === 'burying') {
      centre = <BuryCenter view={view} round={round} chosen={selected} region={region} onReturn={toggle} />;
    } else if (!calling) {
      centre = (
        <WaitCenter
          testId="call-wait"
          text={t('call.waitingFor', { name: view.players[round.dealer ?? -1]?.name ?? '' })}
          revealed={round.kittyRevealed}
          region={region}
        />
      );
    }
    if (burying) {
      line = withError(conn.lastError, { key: selected.length < kittySize ? 'bury.hintMarks' : 'bury.hintReady', params: { n: kittySize } });
      actions = (
        <>
          <button type="button" className="btn btn-ghost btn-small" data-action="clear" disabled={selected.length === 0} onClick={clear}>
            {t('action.clear')}
          </button>
          <button
            type="button"
            className="btn btn-go btn-small btn-bury"
            data-action="bury"
            disabled={!ready || selected.length !== kittySize}
            onClick={() => send({ t: 'bury', cards: selected })}
          >
            {t('bury.button', { n: selected.length, k: kittySize })}
          </button>
        </>
      );
    } else if (calling) {
      const problem = view.math !== null ? callProblem(draft.calls, round.hand, view.math) : null;
      // How the call being picked is answered (rules 10.2).
      const picked = draft.calls[Math.min(draft.selected, draft.calls.length - 1)];
      const howAnswered: Hint = picked !== undefined ? callHint(picked) : { key: 'hint.call', params: { n: friends } };
      line = withError(conn.lastError, problem ?? howAnswered, problem === null ? 'info' : problem.key === 'call.never' ? 'warn' : 'problem');
      const sendable = problem === null || problem.key === 'call.never';
      actions = (
        <>
          {openBuried !== undefined && <BuriedButton onClick={openBuried} />}
          <button
            type="button"
            className="btn btn-go btn-small btn-call"
            data-action="call"
            disabled={!ready || !sendable}
            onClick={() => send({ t: 'call', calls: draft.calls.map((c): Call => ({ ...c })) })}
          >
            {t('call.confirm')}
          </button>
        </>
      );
    } else {
      line = withError(conn.lastError, offlineWaitHint(view) ?? turnHint(view));
    }
  } else {
    line = lineHint(view, selected, conn.lastError);
  }

  const problem = useMemo(() => selectionProblem(view, selected), [view, selected]);
  const label = playLabel(view, selected);
  const canPlay = ready && problem === null;
  function play(): void {
    if (!canPlay) return;
    send({ t: 'play', cards: selected });
  }

  const hint = { text: hintText(lang, line.hint), tone: line.tone };
  const handActive = playing || burying;

  return (
    <div className="table-screen" data-testid="phase-round" data-round-phase={phase}>
      <TopBar view={view} round={round} width={width} onLevels={() => setSheet('levels')} note={note} status={status} />
      <div className={calling ? 'table-area call-area' : 'table-area'} data-testid="table" style={{ height: areaHeight }}>
        {calling ? (
          <CallPanel view={view} round={round} draft={draft} onChange={setDraft} />
        ) : (
          <>
            <div className={compact ? 'felt compact' : 'felt'} aria-hidden="true" />
            <Seats view={view} round={round} spots={spots} />
            {playing ? <TrickArea view={view} round={round} spots={spots} width={width} height={areaHeight} /> : centre}
          </>
        )}
      </div>
      {playing ? (
        <ActionRow
          hint={hint}
          playLabel={t(label.key, label.params)}
          canPlay={canPlay}
          canClear={selected.length > 0}
          hasLastTrick={round.lastTrick !== null}
          onPlay={play}
          onClear={clear}
          onLastTrick={() => setSheet('last')}
          onBuried={openBuried}
        />
      ) : (
        <div className="action-row" data-testid="action-row">
          <HintLine text={hint.text} tone={hint.tone} />
          {actions}
        </div>
      )}
      <Hand
        cards={round.hand}
        ctx={ctx}
        selected={handActive ? selectedSet : new Set<CardId>()}
        width={width}
        onToggle={toggle}
        marked={burying ? new Set(round.kittyTaken) : undefined}
        disabled={!handActive}
        wrap={burying}
      />
      {sheet === 'levels' && <LevelsSheet view={view} onClose={closeSheet} />}
      {sheet === 'last' && <LastTrickSheet view={view} onClose={closeSheet} />}
      {sheet === 'buried' && canSeeBuried && <BuriedSheet view={view} onClose={closeSheet} />}
    </div>
  );
}

// The top bar while burying and calling: who deals and, when nobody declared,
// the kitty cards turned up to find the trump (rules 6.4), by kind.
function DealerNote(props: { view: View; round: RoundView }): React.JSX.Element {
  const { t } = useI18n();
  const { view, round } = props;
  const who = round.dealer === view.you?.seat ? t('phase.youDeal') : t('phase.dealerIs', { name: view.players[round.dealer ?? -1]?.name ?? '' });
  const revealed = round.kittyRevealed.map((kind) => cardText(kind, t)).join(' ');
  return (
    <span>
      {who}
      {revealed !== '' && (
        <>
          <span className="sep"> · </span>
          {t('phase.revealed', { cards: revealed })}
        </>
      )}
    </span>
  );
}
