// Toasts (plan Task 20): announcements from the events that come with a view,
// a seat taken back from a new device (from view.notices, once per seq), and
// room errors on the screens that have no place of their own for them
// (translated, then cleared from the connection). The connection banner, and
// the hint line naming an offline player the table is waiting for. The toast
// logic is a pure function so it can be checked here; the component only
// keeps its memory and its timers.

import { createElement } from 'react';
import type { ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import en from '../../src/client/i18n/en';
import { I18nProvider, translate } from '../../src/client/i18n/index';
import type { MsgKey, MsgParams } from '../../src/client/i18n/index';
import { OfflineBanner } from '../../src/client/components/OfflineBanner';
import { callOrdinal, cardText } from '../../src/client/lib/cardLabel';
import { NEW_TOAST_MEMORY, Toasts, announce, collectToasts, noticeText, storedNoticeSeq, storedNoticeValue, toastsInBothLanguages, visibleToasts } from '../../src/client/components/Toasts';
import type { ToastMemory } from '../../src/client/components/Toasts';
import type { RoomConn } from '../../src/client/net/connection';
import { Table, offlineWaitHint } from '../../src/client/screens/Table';
import type { ConnStatus } from '../../src/client/net/connection';
import type { CallView, GameEvent, Notice, RoomError, RoomState, View } from '../../src/room/types';
import { parseKind } from '../../src/engine/index';
import { buildView } from '../../src/room/view';
import { act, lobbyOf, must, playRound, playUntil, seeded } from '../room/helpers';

afterEach(() => {
  vi.unstubAllGlobals();
});

function render(node: ReactNode): string {
  return renderToStaticMarkup(createElement(I18nProvider, null, node));
}

function plain(markup: string): string {
  return markup
    .replace(/<[^>]*>/g, '')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#x27;/g, "'")
    .replace(/&amp;/g, '&')
    .replace(/\s+/g, ' ')
    .trim();
}

function element(markup: string, testId: string): string {
  const at = markup.indexOf(`data-testid="${testId}"`);
  if (at < 0) return '';
  const open = markup.lastIndexOf('<', at);
  const tags = /<(\/?)([a-zA-Z][\w-]*)[^>]*?(\/?)>/g;
  tags.lastIndex = open;
  let depth = 0;
  for (let m = tags.exec(markup); m !== null; m = tags.exec(markup)) {
    if (m[1] === '/') depth--;
    else if (m[3] !== '/' && !['input', 'img', 'br', 'hr', 'path', 'circle'].includes(m[2])) depth++;
    if (depth === 0) return markup.slice(open, tags.lastIndex);
  }
  return '';
}

const t = (key: MsgKey, params?: MsgParams): string => translate('en', key, params);

function connOf(view: View | null, extra: Partial<RoomConn> = {}): RoomConn {
  return { status: 'open', view, lastError: null, events: [], send: vi.fn(), clearError: vi.fn(), ...extra };
}

const viewFor = (s: RoomState, seat: number, online: Iterable<string> = s.players.map((p) => p.id)): View =>
  buildView(s, s.players[seat].id, new Set(online), 'test');

// A started four-player game played by the bot until `stop` holds.
function played(stop: (s: RoomState) => boolean, seed = 11): RoomState {
  let { state, conns } = lobbyOf(['Wei', 'Lin', 'Jo', 'Mei']);
  state = must(act(state, conns[0], { t: 'settings', speed: 'fast' })).state;
  state = must(act(state, conns[0], { t: 'start' })).state;
  return playUntil(state, conns, seeded(seed), stop).state;
}

// A lobby view with a claim notice for each given player id.
function lobbyView(notices: Notice[], seq = 10, you = 'p1'): View {
  return {
    build: 'test',
    seq,
    code: '7KQ4',
    phase: 'lobby',
    you: { id: you, seat: Number(you.slice(1)) - 1, isHost: you === 'p1' },
    hostId: 'p1',
    players: ['Wei', 'Lin', 'Jo', 'Mei'].map((name, i) => ({ id: `p${i + 1}`, name, level: 2, online: true })),
    settings: { decks: 'auto', speed: 'normal' },
    decks: 2,
    allowedDecks: [1, 2],
    math: { players: 4, decks: 2, totalCards: 108, kitty: 4, hand: 26, friends: 1, totalPoints: 200, threshold: 80, step: 40 },
    canJoin: false,
    claimable: [],
    roundNumber: 0,
    round: null,
    winners: null,
    notices,
  };
}

interface Snapshot {
  view: View | null;
  events: { seq: number; event: GameEvent }[];
  lastError: RoomError | null;
}

const snap = (view: View | null, extra: Partial<Snapshot> = {}): Snapshot => ({ view, events: [], lastError: null, ...extra });

describe('collectToasts', () => {
  it('announces a seat taken back once per notice, from the stored seq on', () => {
    const view = lobbyView([{ seq: 3, type: 'claimed', playerId: 'p2' }]);
    // This device was in the room before, at seq 2.
    const first = collectToasts(NEW_TOAST_MEMORY, snap(view), { errors: false, storedNoticeSeq: 2 }, t);
    expect(first.toasts).toEqual([{ text: t('toast.claimed', { name: 'Lin' }), tone: 'notice' }]);
    expect(first.memory.noticeSeq).toBe(3);
    expect(first.clearError).toBe(false);
    // The same notice again (it stays in every later view): nothing new.
    expect(collectToasts(first.memory, snap({ ...view, seq: 11 }), { errors: false, storedNoticeSeq: 3 }, t).toasts).toEqual([]);
    // Seen on this device before (a reload): nothing.
    expect(collectToasts(NEW_TOAST_MEMORY, snap(view), { errors: false, storedNoticeSeq: 3 }, t).toasts).toEqual([]);
    // A newer one is announced.
    const two = lobbyView([
      { seq: 3, type: 'claimed', playerId: 'p2' },
      { seq: 9, type: 'claimed', playerId: 'p4' },
    ]);
    const next = collectToasts(first.memory, snap(two), { errors: false, storedNoticeSeq: 3 }, t);
    expect(next.toasts).toEqual([{ text: t('toast.claimed', { name: 'Mei' }), tone: 'notice' }]);
    expect(next.memory.noticeSeq).toBe(9);
  });

  it('a stored seq newer than the room itself (an old room under the same code) counts as none: the device is new to this room', () => {
    const view = lobbyView([{ seq: 3, type: 'claimed', playerId: 'p2' }], 10);
    const out = collectToasts(NEW_TOAST_MEMORY, snap(view), { errors: false, storedNoticeSeq: 99 }, t);
    expect(out.toasts).toEqual([]);
    expect(out.memory.noticeSeq).toBe(10);
  });

  it('a claim of the viewer\'s own seat, made while this device was away, says so', () => {
    const view = lobbyView([{ seq: 3, type: 'claimed', playerId: 'p1' }]);
    expect(collectToasts(NEW_TOAST_MEMORY, snap(view), { errors: false, storedNoticeSeq: 2 }, t).toasts).toEqual([
      { text: t('toast.claimedYou'), tone: 'notice' },
    ]);
  });

  // Plan Task 20b E4.
  it('a device with no stored notice seq announces nothing the first time: it starts from the room\'s newest seq', () => {
    const view = lobbyView(
      [
        { seq: 3, type: 'claimed', playerId: 'p2' },
        { seq: 7, type: 'claimed', playerId: 'p4' },
      ],
      10,
    );
    const first = collectToasts(NEW_TOAST_MEMORY, snap(view), { errors: false, storedNoticeSeq: null }, t);
    expect(first.toasts).toEqual([]);
    // Remembered from the room's seq, so that any later claim is newer.
    expect(first.memory.noticeSeq).toBe(10);
    // A claim made after that is announced, whether or not the device kept the seq.
    const later = lobbyView([...view.notices, { seq: 12, type: 'claimed', playerId: 'p3' }], 13);
    for (const stored of [10, null]) {
      expect(collectToasts(first.memory, snap(later), { errors: false, storedNoticeSeq: stored }, t).toasts).toEqual([
        { text: t('toast.claimed', { name: 'Jo' }), tone: 'notice' },
      ]);
    }
  });

  it('the device that claimed a seat is not told its seat was taken', () => {
    // Seat p2 was claimed from this device at seq 10: its first view as p2.
    const view = lobbyView([{ seq: 10, type: 'claimed', playerId: 'p2' }], 10, 'p2');
    expect(noticeText(view.notices[0], view, t)).toBe(t('toast.claimedYou'));
    expect(collectToasts(NEW_TOAST_MEMORY, snap(view), { errors: false, storedNoticeSeq: null }, t).toasts).toEqual([]);
  });

  it('a new player is not shown the claims from before they arrived', () => {
    const view = lobbyView([{ seq: 4, type: 'claimed', playerId: 'p1' }], 9, 'p4');
    expect(collectToasts(NEW_TOAST_MEMORY, snap(view), { errors: false, storedNoticeSeq: null }, t).toasts).toEqual([]);
  });

  it('a device that was in the room before still learns of a claim made while it was away, its own seat or another', () => {
    // Stored at seq 5 when this device last saw the room; claims at 8 and 9 since.
    const view = lobbyView(
      [
        { seq: 3, type: 'claimed', playerId: 'p3' },
        { seq: 8, type: 'claimed', playerId: 'p1' },
        { seq: 9, type: 'claimed', playerId: 'p4' },
      ],
      20,
    );
    const out = collectToasts(NEW_TOAST_MEMORY, snap(view), { errors: false, storedNoticeSeq: 5 }, t);
    expect(out.toasts).toEqual([
      { text: t('toast.claimedYou'), tone: 'notice' },
      { text: t('toast.claimed', { name: 'Mei' }), tone: 'notice' },
    ]);
    expect(out.memory.noticeSeq).toBe(9);
  });

  it('announces each event batch once', () => {
    const state = played((s) => s.round !== null && s.round.friends.length > 0);
    const r = state.round!;
    const friend = r.friends[0];
    const call = r.calls.findIndex((x) => x.friend === friend);
    const view = viewFor(state, 0);
    const events = [{ seq: view.seq, event: { type: 'friend', seat: friend, call } as GameEvent }];
    const first = collectToasts(NEW_TOAST_MEMORY, snap(view, { events }), { errors: false, storedNoticeSeq: null }, t);
    expect(first.toasts).toHaveLength(1);
    expect(first.toasts[0].tone).toBe('event');
    expect(first.toasts[0].text).toContain(state.players[friend].name);
    expect(first.memory.eventSeq).toBe(view.seq);
    expect(collectToasts(first.memory, snap(view, { events }), { errors: false, storedNoticeSeq: null }, t).toasts).toEqual([]);
  });

  it('shows an error and clears it, only where the screen has no place of its own for it', () => {
    const view = lobbyView([]);
    const on: ToastMemory = { ...NEW_TOAST_MEMORY, errorsOn: true };
    // The lobby and the table show errors themselves: leave them alone.
    const off = collectToasts(on, snap(view, { lastError: 'not-host' }), { errors: false, storedNoticeSeq: null }, t);
    expect(off.toasts).toEqual([]);
    expect(off.clearError).toBe(false);
    expect(off.memory.errorsOn).toBe(false);
    // The round end and game over screens: a toast, and the error is cleared.
    const a = snap(view, { lastError: 'not-host' });
    const shown = collectToasts(on, a, { errors: true, storedNoticeSeq: null }, t);
    expect(shown.toasts).toEqual([{ text: en['error.not-host'], tone: 'error' }]);
    expect(shown.clearError).toBe(true);
    // The same snapshot again (a re-run before the clear lands): not twice.
    const again = collectToasts(shown.memory, a, { errors: true, storedNoticeSeq: null }, t);
    expect(again.toasts).toEqual([]);
    // The same error arriving again later is shown again.
    const b = snap(view, { lastError: 'not-host' });
    expect(collectToasts(shown.memory, b, { errors: true, storedNoticeSeq: null }, t).toasts).toHaveLength(1);
  });

  it('an error left over from the screen before is cleared without a toast', () => {
    const view = lobbyView([]);
    const stale = collectToasts(NEW_TOAST_MEMORY, snap(view, { lastError: 'not-your-turn' }), { errors: true, storedNoticeSeq: null }, t);
    expect(stale.toasts).toEqual([]);
    expect(stale.clearError).toBe(true);
    expect(stale.memory.errorsOn).toBe(true);
  });

  it('without a view there is nothing to announce', () => {
    expect(collectToasts(NEW_TOAST_MEMORY, snap(null), { errors: true, storedNoticeSeq: null }, t).toasts).toEqual([]);
  });
});

// The seq is stored with the player it was stored for: a device that sat in
// the room as someone else (it left, or was removed, in the lobby) and later
// takes over an offline seat is new to that seat, and must not be told that
// its own claim took the seat from it.
describe('the notice seq a device stores for a room', () => {
  it('is read back only for the player it was stored for', () => {
    const raw = storedNoticeValue('p2', 7);
    expect(storedNoticeSeq(raw, 'p2')).toBe(7);
    expect(storedNoticeSeq(raw, 'p3')).toBeNull();
    expect(storedNoticeSeq(storedNoticeValue('p2', 0), 'p2')).toBe(0);
  });

  it('nothing stored, or anything that is not a seq stored for a player, counts as none', () => {
    expect(storedNoticeSeq(null, 'p2')).toBeNull();
    for (const raw of ['', '7', 'p2', 'p2:', 'p2:x', 'p2:-1', 'p2:1.5', ':7', 'p22:7', 'p2:7:8']) {
      expect(storedNoticeSeq(raw, 'p2')).toBeNull();
    }
  });

  it('a player id with a colon in it still reads back', () => {
    expect(storedNoticeSeq(storedNoticeValue('a:b', 4), 'a:b')).toBe(4);
    expect(storedNoticeSeq(storedNoticeValue('a:b', 4), 'a')).toBeNull();
  });

  it('a device that sat here as another player, then claims an offline seat, is not told its seat was taken', () => {
    // Stored as p4 at seq 5; p4 left; this device claimed p2's seat at seq 10.
    const view = lobbyView([{ seq: 10, type: 'claimed', playerId: 'p2' }], 10, 'p2');
    const stored = storedNoticeSeq(storedNoticeValue('p4', 5), 'p2');
    expect(collectToasts(NEW_TOAST_MEMORY, snap(view), { errors: false, storedNoticeSeq: stored }, t).toasts).toEqual([]);
    // The same device coming back as p2 later does learn of a newer claim.
    const later = lobbyView([...view.notices, { seq: 14, type: 'claimed', playerId: 'p2' }], 15, 'p2');
    const again = storedNoticeSeq(storedNoticeValue('p2', 10), 'p2');
    expect(collectToasts(NEW_TOAST_MEMORY, snap(later), { errors: false, storedNoticeSeq: again }, t).toasts).toEqual([
      { text: t('toast.claimedYou'), tone: 'notice' },
    ]);
  });
});

describe('announce and noticeText', () => {
  it('a won trick is announced during the round, not over the round end screen', () => {
    let { state, conns } = lobbyOf(['Wei', 'Lin', 'Jo', 'Mei']);
    state = must(act(state, conns[0], { t: 'start' })).state;
    const ended = playRound(state, conns, seeded(5)).state;
    const view = viewFor(ended, 1);
    expect(view.phase).toBe('roundEnd');
    expect(announce({ type: 'trickWon', seat: 2, points: 10 }, view, t)).toBeNull();
    const playing = viewFor(played((s) => s.round !== null && s.round.phase === 'playing' && s.round.tricksPlayed > 0), 1);
    expect(announce({ type: 'trickWon', seat: 2, points: 0 }, playing, t)).toBe(t('toast.trickWon', { name: 'Jo' }));
  });

  it('a friend revealed in the last trick is still announced at the round end', () => {
    let { state, conns } = lobbyOf(['Wei', 'Lin', 'Jo', 'Mei']);
    state = must(act(state, conns[0], { t: 'start' })).state;
    const ended = playRound(state, conns, seeded(5)).state;
    const r = ended.round!;
    const answered = r.calls.findIndex((x) => x.friend !== null);
    if (answered >= 0) {
      const text = announce({ type: 'friend', seat: r.calls[answered].friend!, call: answered }, viewFor(ended, 0), t);
      expect(text).toContain(ended.players[r.calls[answered].friend!].name);
    } else {
      expect(r.friends).toEqual([]);
    }
  });

  // Plan Task 20b E5.
  it('says "You" for the viewer in every kind of announcement, as the declarations do', () => {
    const state = played((s) => s.round !== null && s.round.phase === 'playing' && s.round.calls.length > 0 && s.round.tricksPlayed > 0);
    const r = state.round!;
    const me = [0, 1, 2, 3].find((s) => s !== r.dealer && !r.friends.includes(s))!;
    const other = (me + 1) % 4;
    const view = viewFor(state, me);
    const you = en['seat.you'];
    const call = r.calls[0];
    const ordinal = callOrdinal(call.occurrence, call.together);
    const callText = `${t(ordinal.key, ordinal.params)} ${cardText(call.kind, t)}${call.together > 1 ? ` ${t('call.together', { n: call.together })}` : ''}`;
    expect(announce({ type: 'friend', seat: me, call: 0 }, view, t)).toBe(t('toast.friendYou', { call: callText }));
    expect(announce({ type: 'friend', seat: other, call: 0 }, view, t)).toContain(state.players[other].name);
    // A failed throw: the viewer's own, or the viewer named as able to beat it.
    expect(announce({ type: 'throwFailed', seat: me, beatenBy: other }, view, t)).toBe(t('toast.throwFailedYou', { beater: state.players[other].name }));
    expect(announce({ type: 'throwFailed', seat: other, beatenBy: me }, view, t)).toBe(t('toast.throwFailed', { name: state.players[other].name, beater: you }));
    // A trick won by the viewer, an attacker: with its points, and without.
    expect(announce({ type: 'trickWon', seat: me, points: 15 }, view, t)).toBe(t('toast.trickPoints', { name: you, n: 15 }));
    expect(announce({ type: 'trickWon', seat: me, points: 0 }, view, t)).toBe(t('toast.trickWon', { name: you }));
    expect(announce({ type: 'declared', seat: me, kind: 0, count: 1 }, view, t)).toContain(you);
    // In Chinese too.
    const tz = (key: MsgKey, params?: MsgParams): string => translate('zh', key, params);
    expect(announce({ type: 'throwFailed', seat: me, beatenBy: other }, view, tz)).toBe(tz('toast.throwFailedYou', { beater: state.players[other].name }));
    expect(announce({ type: 'trickWon', seat: me, points: 0 }, view, tz)).toBe(tz('toast.trickWon', { name: tz('seat.you') }));
  });

  it('a claim of a player no longer in the room says nothing', () => {
    const view = lobbyView([]);
    expect(noticeText({ seq: 1, type: 'claimed', playerId: 'gone' }, view, t)).toBeNull();
    expect(noticeText({ seq: 1, type: 'claimed', playerId: 'p3' }, view, t)).toBe(t('toast.claimed', { name: 'Jo' }));
  });

  it('a round\'s play-by-play gives way to the round end screen; claims, errors and a last friend stay', () => {
    const items = [
      { text: 'Bo won the trick', tone: 'event' as const, phase: 'round' as const },
      { text: 'Bo is a friend', tone: 'event' as const, phase: 'roundEnd' as const },
      { text: 'Your seat was taken', tone: 'notice' as const, phase: 'round' as const },
      { text: 'Only the host can do that.', tone: 'error' as const, phase: 'round' as const },
    ];
    expect(visibleToasts(items, 'round').map((x) => x.text)).toEqual(['Bo won the trick', 'Your seat was taken', 'Only the host can do that.']);
    expect(visibleToasts(items, 'roundEnd').map((x) => x.text)).toEqual(['Bo is a friend', 'Your seat was taken', 'Only the host can do that.']);
  });

  it('the component starts empty and shows its toasts in the stage\'s toast layer', () => {
    const markup = render(createElement(Toasts, { conn: connOf(lobbyView([])), errors: false }));
    expect(markup).toContain('data-testid="toasts"');
    expect(markup).not.toMatch(/class="toast( [^"]*)?"/);
  });
});

// Plan Task 22c (final review copy-2, copy-3): a friend found by a call of
// copies played together is announced as which pair or which set; a trump
// turned up from the kitty is announced as such, no trump included.
describe('the wording of the announcements', () => {
  const tz = (key: MsgKey, params?: MsgParams): string => translate('zh', key, params);
  const VS = '︎';
  const state = played((s) => s.round !== null && s.round.phase === 'playing');
  const dealer = state.round!.dealer!;
  const me = (dealer + 1) % 4;
  const other = (dealer + 2) % 4;
  const base = viewFor(state, me);
  const withCalls = (calls: CallView[]): View => ({ ...base, round: { ...base.round!, calls } });
  const pairCall: CallView = { kind: parseKind('AH'), together: 2, occurrence: 2, dealerHolds: false, friend: other };
  const setCall: CallView = { kind: parseKind('KS'), together: 3, occurrence: 1, dealerHolds: true, friend: me };
  const view = withCalls([pairCall, setCall, { kind: parseKind('QD'), together: 1, occurrence: 2, dealerHolds: false, friend: null }]);
  const name = state.players[other].name;

  it('a friend of a second-pair call: "第2对" in Chinese, never "第2张"', () => {
    const zhText = announce({ type: 'friend', seat: other, call: 0 }, view, tz)!;
    expect(zhText).toBe(`${name} 是朋友：第2对 A♥${VS} ×2`);
    expect(zhText).not.toContain('第2张');
    expect(announce({ type: 'friend', seat: other, call: 0 }, view, t)).toBe(`${name} is a friend: 2nd A♥${VS} ×2`);
  });

  it('a friend of a set call: "第1组" in Chinese; the viewer as "you"', () => {
    expect(announce({ type: 'friend', seat: me, call: 1 }, view, tz)).toBe(`你是朋友：第1组 K♠${VS} ×3`);
    expect(announce({ type: 'friend', seat: me, call: 1 }, view, t)).toBe(`You are a friend: 1st K♠${VS} ×3`);
  });

  it('a friend of a single-card call still counts cards', () => {
    expect(announce({ type: 'friend', seat: other, call: 2 }, view, tz)).toBe(`${name} 是朋友：第2张 Q♦${VS}`);
  });

  it('the trump turned up from the kitty, a suit or no trump (rules 6.4)', () => {
    const dealerName = state.players[dealer].name;
    expect(announce({ type: 'trumpFixed', trump: 'NT', dealer, flipped: true }, base, t)).toBe(`Nobody declared, so the bottom cards set the trump: no trump. ${dealerName} deals.`);
    expect(announce({ type: 'trumpFixed', trump: 'D', dealer, flipped: true }, base, t)).toBe(`Nobody declared, so the bottom cards set the trump: ♦${VS}. ${dealerName} deals.`);
    const dealersOwn = viewFor(state, dealer);
    expect(announce({ type: 'trumpFixed', trump: 'H', dealer, flipped: true }, dealersOwn, t)).toBe(`Nobody declared, so the bottom cards set the trump: ♥${VS}. You deal.`);
    expect(announce({ type: 'trumpFixed', trump: 'NT', dealer, flipped: true }, dealersOwn, tz)).toBe('没人亮主，翻底定主：无主。你坐庄。');
  });
});

describe('OfflineBanner', () => {
  it('shows only while reconnecting', () => {
    const statuses: ConnStatus[] = ['connecting', 'open', 'missing'];
    for (const status of statuses) expect(render(createElement(OfflineBanner, { status }))).toBe('');
    const markup = render(createElement(OfflineBanner, { status: 'reconnecting' }));
    expect(plain(element(markup, 'offline-banner'))).toBe(en['offline.banner']);
    expect(markup).toContain('role="status"');
  });
});

describe('the hint line while the table waits for an offline player', () => {
  for (const phase of ['burying', 'calling'] as const) {
    it(`${phase}: names the offline dealer; the dealer's own view is unchanged`, () => {
      const state = played((s) => s.round !== null && s.round.phase === phase);
      const dealer = state.round!.dealer!;
      const other = (dealer + 1) % 4;
      const offline = state.players.filter((_, i) => i !== dealer).map((p) => p.id);
      const away = viewFor(state, other, offline);
      expect(offlineWaitHint(away)).toEqual({ key: 'hint.waitingOffline', params: { name: state.players[dealer].name } });
      const markup = render(createElement(Table, { conn: connOf(away) }));
      expect(plain(element(markup, 'hint-line'))).toBe(t('hint.waitingOffline', { name: state.players[dealer].name }));
      // Online: the usual hint.
      const here = viewFor(state, other);
      expect(offlineWaitHint(here)).toBeNull();
      const usual = render(createElement(Table, { conn: connOf(here) }));
      expect(plain(element(usual, 'hint-line'))).toBe(t(phase === 'burying' ? 'hint.burying' : 'hint.calling', { name: state.players[dealer].name }));
      // The dealer's own view (offline to the others, here on this device) still says what to do.
      expect(offlineWaitHint(viewFor(state, dealer, offline))).toBeNull();
    });
  }

  it('playing: names the offline player whose turn it is', () => {
    const state = played((s) => s.round !== null && s.round.phase === 'playing' && s.round.turn === 2 && s.round.tricksPlayed > 0);
    const offline = state.players.filter((_, i) => i !== 2).map((p) => p.id);
    const view = viewFor(state, 0, offline);
    expect(offlineWaitHint(view)).toEqual({ key: 'hint.waitingOffline', params: { name: 'Jo' } });
    expect(plain(element(render(createElement(Table, { conn: connOf(view) })), 'hint-line'))).toBe(t('hint.waitingOffline', { name: 'Jo' }));
  });
});

// ---------------------------------------------------------------------------
// Review probes (Task 20, review round 1).

describe('review probes', () => {
  it('the deal waits for nobody: no offline hint while dealing or declaring (design 7.2)', () => {
    for (const phase of ['dealing', 'declaring'] as const) {
      const state = played((s) => s.round !== null && s.round.phase === phase);
      // Seat 1 looks at a table where everybody else is offline.
      expect(offlineWaitHint(viewFor(state, 1, [state.players[1].id])), phase).toBeNull();
    }
  });

  it('no offline hint at the round end (the host is named there instead)', () => {
    let { state, conns } = lobbyOf(['Wei', 'Lin', 'Jo', 'Mei']);
    state = must(act(state, conns[0], { t: 'start' })).state;
    const ended = playRound(state, conns, seeded(5)).state;
    expect(offlineWaitHint(viewFor(ended, 1, [ended.players[1].id]))).toBeNull();
  });

  it('a trick won by an attacker announces its points; by the dealer or a friend, none (rules 10.3)', () => {
    const state = played((s) => s.round !== null && s.round.phase === 'playing' && s.round.friends.length > 0 && s.round.tricksPlayed > 0);
    const r = state.round!;
    const attackers = [0, 1, 2, 3].filter((s) => s !== r.dealer && !r.friends.includes(s));
    expect(attackers).toHaveLength(2);
    const attacker = attackers[0];
    // Seen by the other attacker, so that every name here is someone else's.
    const view = viewFor(state, attackers[1]);
    expect(announce({ type: 'trickWon', seat: attacker, points: 15 }, view, t)).toBe(t('toast.trickPoints', { name: state.players[attacker].name, n: 15 }));
    expect(announce({ type: 'trickWon', seat: r.dealer!, points: 15 }, view, t)).toBe(t('toast.trickWon', { name: state.players[r.dealer!].name }));
    expect(announce({ type: 'trickWon', seat: r.friends[0], points: 15 }, view, t)).toBe(t('toast.trickWon', { name: state.players[r.friends[0]].name }));
  });

  it('an event and a claim in the same snapshot are both announced; the claim outlives the phase', () => {
    const state = played((s) => s.round !== null && s.round.friends.length > 0);
    const r = state.round!;
    const friend = r.friends[0];
    const call = r.calls.findIndex((x) => x.friend === friend);
    const base = viewFor(state, 0);
    const view: View = { ...base, notices: [{ seq: base.seq, type: 'claimed', playerId: state.players[3].id }] };
    // This device saw the room just before the claim.
    const out = collectToasts(NEW_TOAST_MEMORY, snap(view, { events: [{ seq: view.seq, event: { type: 'friend', seat: friend, call } }] }), { errors: false, storedNoticeSeq: base.seq - 1 }, t);
    expect(out.toasts.map((x) => x.tone)).toEqual(['event', 'notice']);
    expect(visibleToasts(out.toasts.map((x) => ({ ...x, phase: 'round' as const })), 'roundEnd').map((x) => x.tone)).toEqual(['notice']);
  });

  // The browser test's screenshots showed English toasts on a screen just
  // switched to Chinese: a toast keeps its text in every language and shows
  // the one in use now.
  it('a toast carries its text in both languages, so it follows a language switch while it shows', () => {
    const state = played((s) => s.round !== null && s.round.friends.length > 0);
    const r = state.round!;
    const friend = r.friends[0];
    const call = r.calls.findIndex((x) => x.friend === friend);
    const base = viewFor(state, 0);
    const view: View = { ...base, notices: [{ seq: base.seq, type: 'claimed', playerId: state.players[3].id }] };
    const conn = snap(view, { events: [{ seq: view.seq, event: { type: 'friend', seat: friend, call } }] });
    const options = { errors: false, storedNoticeSeq: base.seq - 1 };
    const inLang = (lang: 'en' | 'zh') => collectToasts(NEW_TOAST_MEMORY, conn, options, (key, params) => translate(lang, key, params));
    const both = toastsInBothLanguages(NEW_TOAST_MEMORY, conn, options);
    expect(both.toasts.map((x) => x.tone)).toEqual(['event', 'notice']);
    expect(both.toasts.map((x) => x.texts.en)).toEqual(inLang('en').toasts.map((x) => x.text));
    expect(both.toasts.map((x) => x.texts.zh)).toEqual(inLang('zh').toasts.map((x) => x.text));
    for (const toast of both.toasts) expect(toast.texts.zh).not.toBe(toast.texts.en);
    expect(both.memory).toEqual(inLang('en').memory);
    expect(both.clearError).toBe(false);
  });

  // Task 21 review: toastsInBothLanguages pairs the two languages by index, so
  // an event that says nothing (a won trick over the round end) and an error
  // in the same snapshot must not shift one language against the other.
  it('both languages stay paired when an event says nothing and an error follows', () => {
    let { state, conns } = lobbyOf(['Wei', 'Lin', 'Jo', 'Mei']);
    state = must(act(state, conns[0], { t: 'start' })).state;
    const ended = playRound(state, conns, seeded(5)).state;
    const view = viewFor(ended, 0);
    expect(view.phase).toBe('roundEnd');
    expect(view.round!.calls.length).toBeGreaterThan(0);
    const conn = snap(view, {
      events: [
        { seq: view.seq, event: { type: 'trickWon', seat: 1, points: 10 } },
        { seq: view.seq, event: { type: 'friend', seat: 1, call: 0 } },
      ],
      lastError: 'wrong-phase',
    });
    const memory: ToastMemory = { ...NEW_TOAST_MEMORY, errorsOn: true };
    const options = { errors: true, storedNoticeSeq: view.seq };
    const inLang = (lang: 'en' | 'zh') => collectToasts(memory, conn, options, (key, params) => translate(lang, key, params));
    const both = toastsInBothLanguages(memory, conn, options);
    expect(both.toasts.map((x) => x.tone)).toEqual(['event', 'error']);
    expect(both.toasts.map((x) => x.texts.en)).toEqual(inLang('en').toasts.map((x) => x.text));
    expect(both.toasts.map((x) => x.texts.zh)).toEqual(inLang('zh').toasts.map((x) => x.text));
    expect(both.toasts[1].texts).toEqual({ en: translate('en', 'error.wrong-phase'), zh: translate('zh', 'error.wrong-phase') });
    expect(both.clearError).toBe(true);
    expect(both.memory).toEqual(inLang('zh').memory);
  });

  it('a refused move on the round end is shown in the viewer\'s language', () => {
    const view = lobbyView([]);
    const tz = (key: MsgKey, params?: MsgParams): string => translate('zh', key, params);
    const on: ToastMemory = { ...NEW_TOAST_MEMORY, errorsOn: true };
    const out = collectToasts(on, snap(view, { lastError: 'wrong-phase' }), { errors: true, storedNoticeSeq: null }, tz);
    expect(out.toasts).toEqual([{ text: translate('zh', 'error.wrong-phase'), tone: 'error' }]);
  });
});

// Review round 1 of plan Task 22c: the friend toast names which pair or which
// set for wide calls and jokers; the plain trump toasts are unchanged.
describe('review probes', () => {
  const tz = (key: MsgKey, params?: MsgParams): string => translate('zh', key, params);
  const VS = '︎';
  const state = played((s) => s.round !== null && s.round.phase === 'playing');
  const dealer = state.round!.dealer!;
  const me = (dealer + 1) % 4;
  const other = (dealer + 3) % 4;
  const base = viewFor(state, me);
  const view: View = {
    ...base,
    round: {
      ...base.round!,
      calls: [
        { kind: parseKind('AH'), together: 2, occurrence: 4, dealerHolds: false, friend: other },
        { kind: parseKind('BJ'), together: 5, occurrence: 1, dealerHolds: false, friend: me },
        { kind: parseKind('10C'), together: 1, occurrence: 'last', dealerHolds: true, friend: other },
      ],
    },
  };
  const name = state.players[other].name;

  it('the fourth pair: "4th A♥ ×2" / "第4对 A♥ ×2"', () => {
    expect(announce({ type: 'friend', seat: other, call: 0 }, view, t)).toBe(`${name} is a friend: 4th A♥${VS} ×2`);
    expect(announce({ type: 'friend', seat: other, call: 0 }, view, tz)).toBe(`${name} 是朋友：第4对 A♥${VS} ×2`);
  });

  it('five big jokers together: the first set', () => {
    expect(announce({ type: 'friend', seat: me, call: 1 }, view, tz)).toBe('你是朋友：第1组 大王 ×5');
    expect(announce({ type: 'friend', seat: me, call: 1 }, view, t)).toBe('You are a friend: 1st Big joker ×5');
  });

  it('a "last" single still reads as a card', () => {
    expect(announce({ type: 'friend', seat: other, call: 2 }, view, tz)).toBe(`${name} 是朋友：最后一张 10♣${VS}`);
  });

  it('a declared trump is announced as before', () => {
    const dealerName = state.players[dealer].name;
    expect(announce({ type: 'trumpFixed', trump: 'D', dealer, flipped: false }, base, t)).toBe(`Trump: ♦${VS}. ${dealerName} deals.`);
  });
});
