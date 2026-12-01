// The dealer's friend calls (design 5.6; mockup calling.png; rules 10.1), in
// place of the table: one card per call on the left, and on the right the
// picker for the selected call: rank, suit or joker, which copy, how many
// played together, and the line everyone will see, including whether the
// dealer holds the card, worked out from the dealer's own hand.
//
// The calls start as the highest cards of the plain suits (lib/callOptions
// defaultCalls); the table keeps the draft and sends it with Confirm calls.
// Picker buttons carry data-action="call-select-<i>", "call-rank-<2..14>",
// "call-suit-<S|H|C|D|SJ|BJ>", "call-copy-<n|last>", "call-together-<n>".

import { useState } from 'react';
import { SUITS } from '../../engine/cards';
import type { Suit } from '../../engine/cards';
import type { Call } from '../../engine/friends';
import type { RoundView, View } from '../../room/types';
import { useI18n } from '../i18n/index';
import type { MsgKey } from '../i18n/index';
import { callOrdinal, cardFace, cardText, rankLabel, suitGlyph } from '../lib/cardLabel';
import {
  copyLabel,
  dealerHolds,
  kindOfParts,
  neverAnswered,
  occurrenceOptions,
  partsOfKind,
  togetherLabel,
  togetherOptions,
  withTogether,
} from '../lib/callOptions';
import type { CallSuit } from '../lib/callOptions';

export interface CallDraft {
  calls: Call[];
  selected: number;
}

const RANKS = [14, 13, 12, 11, 10, 9, 8, 7, 6, 5, 4, 3, 2];
// Each suit button's accessible name.
const SUIT_NAMES: Record<Suit, MsgKey> = { S: 'suit.S', H: 'suit.H', C: 'suit.C', D: 'suit.D' };

// How the list of calls is drawn: roomy cards for one or two, snug for three,
// small two-line chips in two columns from four (which copy over the card, so
// that "Last" and "Small joker ×6" both stay readable; the selected call's
// "dealer holds" is then in the line under the picker, and in each chip's
// accessible name).
function densityOf(count: number): 'roomy' | 'snug' | 'tight' {
  return count <= 2 ? 'roomy' : count === 3 ? 'snug' : 'tight';
}

// "A♥ ×2": the card, and how many together when more than one.
function CallCard(props: { call: Call }): React.JSX.Element {
  const { t } = useI18n();
  const { call } = props;
  return (
    <>
      <span className={cardFace(call.kind).red ? 'red' : undefined}>{cardText(call.kind, t)}</span>
      {call.together > 1 && <span className="call-x">{t('call.together', { n: call.together })}</span>}
    </>
  );
}

// "1st A♥ ×2": which copy, counted in the call's unit (single cards, pairs or
// sets: 第2张 / 第2对 / 第2组), then the card.
function CallText(props: { call: Call }): React.JSX.Element {
  const { t } = useI18n();
  const ordinal = callOrdinal(props.call.occurrence, props.call.together);
  return (
    <>
      {t(ordinal.key, ordinal.params)} <CallCard call={props.call} />
    </>
  );
}

export function CallPanel(props: { view: View; round: RoundView; draft: CallDraft; onChange(draft: CallDraft): void }): React.JSX.Element {
  const { t } = useI18n();
  const { view, round, draft } = props;
  const decks = view.decks;
  const hand = round.hand;
  const calls = draft.calls;
  const selected = Math.min(draft.selected, calls.length - 1);
  const call = calls[selected];
  const density = densityOf(calls.length);

  // The last rank and suit picked for each call, so that a joker and back
  // returns to the same card.
  const [memo, setMemo] = useState<Record<number, { rank: number; suit: Suit }>>({});
  const parts = partsOfKind(call.kind);
  const remembered = memo[selected] ?? { rank: parts.rank ?? 14, suit: parts.suit === 'SJ' || parts.suit === 'BJ' ? 'S' : parts.suit };

  const duplicate = (i: number): boolean =>
    calls.some((other, j) => j !== i && other.kind === calls[i].kind && other.together === calls[i].together && other.occurrence === calls[i].occurrence);

  const update = (next: Call): void => {
    props.onChange({ calls: calls.map((c, i) => (i === selected ? next : c)), selected });
  };
  const pickRank = (rank: number): void => {
    const suit = parts.suit === 'SJ' || parts.suit === 'BJ' ? remembered.suit : parts.suit;
    setMemo({ ...memo, [selected]: { rank, suit } });
    update({ ...call, kind: kindOfParts(rank, suit) });
  };
  const pickSuit = (suit: CallSuit): void => {
    if (suit !== 'SJ' && suit !== 'BJ') {
      const rank = parts.rank ?? remembered.rank;
      setMemo({ ...memo, [selected]: { rank, suit } });
      update({ ...call, kind: kindOfParts(rank, suit) });
    } else {
      if (parts.rank !== null) setMemo({ ...memo, [selected]: { rank: parts.rank, suit: parts.suit as Suit } });
      update({ ...call, kind: kindOfParts(0, suit) });
    }
  };

  const holds = dealerHolds(call, hand);
  const pb = (on: boolean, extra?: string | null): string => ['pb', on ? 'on' : null, extra ?? null].filter(Boolean).join(' ');

  return (
    <div className="call-panel" data-testid="call-panel">
      <div className={`call-col ${density}`}>
        <h2 className="call-col-title">{t('call.yourCalls')}</h2>
        <ol className={`call-list ${density}`}>
          {calls.map((c, i) => {
            const mine = dealerHolds(c, hand);
            const which = callOrdinal(c.occurrence, c.together);
            const classes = ['call-tile', i === selected ? 'on' : null, duplicate(i) ? 'dup' : null, neverAnswered(c, hand, decks) ? 'never' : null]
              .filter(Boolean)
              .join(' ');
            return (
              <li key={i}>
                <button
                  type="button"
                  className={classes}
                  data-action={`call-select-${i}`}
                  data-testid={`call-tile-${i}`}
                  aria-pressed={i === selected}
                  onClick={() => props.onChange({ calls, selected: i })}
                >
                  {density === 'tight' ? (
                    <>
                      <span className="call-tile-top">
                        <span className="call-tile-n" title={t('call.friendN', { n: i + 1 })}>
                          {i + 1}
                        </span>
                        <span className="call-tile-which">{t(which.key, which.params)}</span>
                      </span>
                      <b className="call-tile-card">
                        <CallCard call={c} />
                      </b>
                      <span className="visually-hidden">{t(mine ? 'call.youHold' : 'call.youNone')}</span>
                    </>
                  ) : (
                    <>
                      <span className="call-tile-n">{t('call.friendN', { n: i + 1 })}</span>
                      <b className="call-tile-card">
                        <CallText call={c} />
                      </b>
                      <span className="call-tile-sub">
                        {t(togetherLabel(c.together).key, togetherLabel(c.together).params)} · {t(mine ? 'call.youHold' : 'call.youNone')}
                      </span>
                    </>
                  )}
                </button>
              </li>
            );
          })}
        </ol>
      </div>

      <div className="picker" data-testid="call-picker">
        <div className="prow">
          <span className="lb">{t('call.rank')}</span>
          {RANKS.map((rank) => (
            <button key={rank} type="button" className={pb(parts.rank === rank)} data-action={`call-rank-${rank}`} aria-pressed={parts.rank === rank} onClick={() => pickRank(rank)}>
              {rankLabel(rank)}
            </button>
          ))}
        </div>
        <div className="prow">
          <span className="lb">{t('call.suit')}</span>
          {SUITS.map((suit) => (
            <button
              key={suit}
              type="button"
              className={pb(parts.suit === suit, suit === 'H' || suit === 'D' ? 'red' : null)}
              data-action={`call-suit-${suit}`}
              aria-pressed={parts.suit === suit}
              aria-label={t(SUIT_NAMES[suit])}
              onClick={() => pickSuit(suit)}
            >
              {suitGlyph(suit)}
            </button>
          ))}
          {(['SJ', 'BJ'] as const).map((jk) => (
            <button
              key={jk}
              type="button"
              className={pb(parts.suit === jk, jk === 'BJ' ? 'red jk' : 'jk')}
              data-action={`call-suit-${jk}`}
              aria-pressed={parts.suit === jk}
              onClick={() => pickSuit(jk)}
            >
              ★ {t(jk === 'SJ' ? 'card.smallJoker' : 'card.bigJoker')}
            </button>
          ))}
        </div>
        <div className="prow">
          <span className="lb">{t('call.which')}</span>
          {occurrenceOptions(call.together, decks).map((o) => {
            const ordinal = copyLabel(o);
            return (
              <button key={o} type="button" className={pb(call.occurrence === o)} data-action={`call-copy-${o}`} aria-pressed={call.occurrence === o} onClick={() => update({ ...call, occurrence: o })}>
                {t(ordinal.key, ordinal.params)}
              </button>
            );
          })}
        </div>
        <div className="prow">
          <span className="lb">{t('call.togetherLabel')}</span>
          {togetherOptions(decks).map((n) => {
            const label = togetherLabel(n);
            return (
              <button key={n} type="button" className={pb(call.together === n)} data-action={`call-together-${n}`} aria-pressed={call.together === n} onClick={() => update(withTogether(call, n, decks))}>
                {t(label.key, label.params)}
              </button>
            );
          })}
        </div>
        <div className="see" data-testid="call-see">
          {t('call.everyone')}{' '}
          <b>
            <CallText call={call} /> · {t(holds ? 'call.dealerHolds' : 'call.dealerNone')}
          </b>
        </div>
      </div>
    </div>
  );
}
