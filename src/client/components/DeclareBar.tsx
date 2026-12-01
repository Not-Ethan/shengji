// The declare buttons that replace the play buttons while the cards are dealt
// and the declaration window is open (design 5.4; mockup dealing.png; rules
// 6.1–6.3): one per suit and one for no-trump, lit when the viewer could
// declare, override or reinforce with it right now. A button with one choice
// declares on tap; with several it opens a small menu of them, strongest
// first. Once the deal is over a Pass button joins them; a player who passed
// sees "Passed" until a new declaration clears every pass.
//
// Every message names the exact cards to show. The buttons carry
// data-action="declare-S" … "declare-NT", the menu's choices
// data-action="declare-choice" with data-kind and data-count, Pass "pass".
//
// Also the top bar's note for this time: the standing declaration and who
// made it, or that no trump is set yet.

import { useEffect, useRef, useState } from 'react';
import type { CardId, Kind } from '../../engine/cards';
import type { Trump } from '../../engine/order';
import { declarationTrump } from '../../engine/declare';
import type { RoundView, View } from '../../room/types';
import { useI18n } from '../i18n/index';
import type { MsgKey, MsgParams } from '../i18n/index';
import { cardText, suitGlyph } from '../lib/cardLabel';
import { choiceLabel, declareButtons, standingOf } from '../lib/declareButtons';
import type { DeclareButton, DeclareId } from '../lib/declareButtons';

type Translate = (key: MsgKey, params?: MsgParams) => string;

// A trump as text: the suit's symbol, or "no trump".
export function trumpText(trump: Trump, t: Translate): string {
  return trump === 'NT' ? t('table.noTrump') : suitGlyph(trump);
}

// The parameters of a declaration's text: "{card} ×{count}".
export function declarationParams(d: { kind: Kind; count: number }, t: Translate): { card: string; count: number } {
  return { card: cardText(d.kind, t), count: d.count };
}

export function StandingNote(props: { view: View; round: RoundView }): React.JSX.Element {
  const { t } = useI18n();
  const { view, round } = props;
  const standing = standingOf(round);
  if (standing === null) return <span className="muted">{t('declare.none')}</span>;
  const params = { trump: trumpText(declarationTrump(standing), t), ...declarationParams(standing, t) };
  return (
    <span>
      {standing.seat === view.you?.seat
        ? t('declare.standingYou', params)
        : t('declare.standing', { ...params, name: view.players[standing.seat]?.name ?? '' })}
    </span>
  );
}

const JOKERS = '★★';

// What a button shows: its suit (or ★★ and "no trump"), and when lit the
// strongest declaration it makes, with ▾ when it offers more than one.
function ButtonFace(props: { button: DeclareButton }): React.JSX.Element {
  const { t } = useI18n();
  const { id, choices } = props.button;
  const best = choices[0];
  const more = choices.length > 1 ? ' ▾' : '';
  if (id === 'NT') {
    return (
      <>
        <span className="sbtn-jk" aria-hidden="true">
          {JOKERS}
        </span>
        <small>{best !== undefined && choices.length === 1 ? t(choiceLabel(best).key, choiceLabel(best).params) : t('table.noTrump') + more}</small>
      </>
    );
  }
  return (
    <>
      <span className={id === 'H' || id === 'D' ? 'sbtn-suit red' : 'sbtn-suit'} aria-hidden="true">
        {suitGlyph(id)}
      </span>
      {best !== undefined && <small>{t(choiceLabel(best).key, choiceLabel(best).params) + more}</small>}
    </>
  );
}

export function DeclareBar(props: {
  round: RoundView;
  seat: number;
  enabled: boolean; // connected, and not waiting for an answer
  showLabel: boolean; // "Set trump" before the buttons, when there is room
  onDeclare(cards: CardId[]): void;
  onPass(): void;
}): React.JSX.Element {
  const { t } = useI18n();
  const { round, seat, enabled } = props;
  const buttons = declareButtons(round, seat);
  const [open, setOpen] = useState<DeclareId | null>(null);
  const menuFor = open === null ? undefined : buttons.find((b) => b.id === open && b.choices.length > 1);
  const showMenu = enabled && menuFor !== undefined;
  const barRef = useRef<HTMLDivElement>(null);

  // The menu closes on a tap anywhere else, or Escape.
  useEffect(() => {
    if (!showMenu) return;
    const onDown = (e: PointerEvent): void => {
      if (barRef.current !== null && e.target instanceof Node && !barRef.current.contains(e.target)) setOpen(null);
    };
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') setOpen(null);
    };
    document.addEventListener('pointerdown', onDown);
    window.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('pointerdown', onDown);
      window.removeEventListener('keydown', onKey);
    };
  }, [showMenu]);

  const declare = (cards: CardId[]): void => {
    setOpen(null);
    props.onDeclare(cards);
  };
  const tap = (b: DeclareButton): void => {
    if (b.choices.length === 1) declare(b.choices[0].cards);
    else if (b.choices.length > 1) setOpen(open === b.id ? null : b.id);
  };
  const passed = round.phase === 'declaring' && round.passed[seat] === true;
  const nameOf = (id: DeclareId) => trumpText(id, t);

  return (
    <div className="declare-bar" ref={barRef} role="group" aria-label={t('declare.label')} data-testid="declare-bar">
      {props.showLabel && <span className="declare-label">{t('declare.label')}</span>}
      {buttons.map((b) => {
        const lit = b.choices.length > 0;
        const isOpen = showMenu && menuFor?.id === b.id;
        return (
          <div key={b.id} className="declare-slot">
            <button
              type="button"
              className={['sbtn', b.id === 'NT' ? 'sbtn-nt' : null, lit ? 'on' : null, isOpen ? 'open' : null].filter(Boolean).join(' ')}
              data-action={`declare-${b.id}`}
              disabled={!lit || !enabled}
              aria-label={t('declare.button', { trump: nameOf(b.id) })}
              aria-haspopup={b.choices.length > 1 ? 'menu' : undefined}
              aria-expanded={b.choices.length > 1 ? isOpen : undefined}
              onClick={() => tap(b)}
            >
              <ButtonFace button={b} />
            </button>
            {isOpen && (
              <div className="declare-menu" role="menu" aria-label={t('declare.choose', { trump: nameOf(b.id) })} data-testid="declare-menu">
                <span className="declare-menu-title">{t('declare.choose', { trump: nameOf(b.id) })}</span>
                {b.choices.map((ch) => {
                  const label = choiceLabel(ch);
                  return (
                    <button
                      key={`${ch.kind}-${ch.count}`}
                      type="button"
                      role="menuitem"
                      className="declare-choice"
                      data-action="declare-choice"
                      data-kind={ch.kind}
                      data-count={ch.count}
                      onClick={() => declare(ch.cards)}
                    >
                      {t(label.key, label.params)}
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        );
      })}
      {round.phase === 'declaring' && (
        <button type="button" className="btn btn-ghost btn-small declare-pass" data-action="pass" disabled={passed || !enabled} onClick={props.onPass}>
          {passed ? t('declare.passed') : t('declare.pass')}
        </button>
      )}
    </div>
  );
}
