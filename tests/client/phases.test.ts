// The table before play (plan Task 19; design 5.4–5.6; mockups dealing.png,
// burying.png, calling.png): dealing and declaring, burying, calling. Rendered
// to static markup in plain Node from real rooms driven through the room state
// machine and seen through buildView, as tests/client/table.test.ts does for
// play. Taps, the popover and the countdown's ticking are covered by the pure
// helpers below and by the browser check.

import { readFileSync } from 'node:fs';
import { createElement } from 'react';
import type { ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { slotLayout, toggleBuried } from '../../src/client/components/BuryCenter';
import { CallPanel } from '../../src/client/components/CallPanel';
import type { CallDraft } from '../../src/client/components/CallPanel';
import { LevelsSheet } from '../../src/client/components/LevelsSheet';
import { announce } from '../../src/client/components/Toasts';
import { secondsLeft } from '../../src/client/components/Countdown';
import { CARD_TOP } from '../../src/client/components/Hand';
import en from '../../src/client/i18n/en';
import zh from '../../src/client/i18n/zh';
import { I18nProvider, translate } from '../../src/client/i18n/index';
import type { MsgKey } from '../../src/client/i18n/index';
import { cardText, suitGlyph } from '../../src/client/lib/cardLabel';
import { callHint, defaultCalls } from '../../src/client/lib/callOptions';
import { declareButtons } from '../../src/client/lib/declareButtons';
import { hintText, viewCtx } from '../../src/client/lib/hint';
import { HAND_CARD, MIN_TAP_STEP, ROW_PITCH } from '../../src/client/lib/fanLayout';
import type { RoomConn } from '../../src/client/net/connection';
import { Table } from '../../src/client/screens/Table';
import { declareOptions, groupOf, isStronger, kindOf, parseKind, sortHand, suitOfKind } from '../../src/engine/index';
import type { Call, CardId } from '../../src/engine/index';
import { applyIntent, tick } from '../../src/room/room';
import type { Conn } from '../../src/room/room';
import type { Intent, RoomState, View } from '../../src/room/types';
import { buildView } from '../../src/room/view';
import { act, connAt, env, lobbyOf, must, playUntil, seeded } from '../room/helpers';

afterEach(() => {
  vi.unstubAllGlobals();
});

// ---------------------------------------------------------------------------
// Markup helpers.

function render(node: ReactNode): string {
  return renderToStaticMarkup(createElement(I18nProvider, null, node));
}

function text(markup: string): string {
  return markup
    .replace(/<[^>]*>/g, ' ')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#x27;/g, "'")
    .replace(/&amp;/g, '&')
    .replace(/\s+/g, ' ')
    .trim();
}

// The whole element carrying this data-testid; '' when there is none.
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

// Every <button> opening tag whose data-action is exactly `action`.
const buttons = (markup: string, action: string): string[] =>
  [...markup.matchAll(/<button\b[^>]*>/g)].map((m) => m[0]).filter((tag) => tag.includes(`data-action="${action}"`));

function button(markup: string, action: string): string | null {
  const found = buttons(markup, action);
  if (found.length > 1) throw new Error(`${found.length} buttons with data-action="${action}"`);
  return found[0] ?? null;
}

const isDisabled = (tag: string | null): boolean => tag !== null && /\sdisabled=""/.test(tag);

// The hand's cards: id, left and top, in document order.
function handCards(markup: string): { id: CardId; left: number; top: number; disabled: boolean; tag: string }[] {
  return [...markup.matchAll(/<button\b[^>]*data-card-id="(\d+)"[^>]*>/g)].map((m) => ({
    id: Number(m[1]),
    left: Number(/left:\s*(-?[\d.]+)(?:px)?/.exec(m[0])?.[1] ?? NaN), // React writes 0 without a unit
    top: Number(/top:\s*(-?[\d.]+)(?:px)?/.exec(m[0])?.[1] ?? NaN),
    disabled: /\sdisabled=""/.test(m[0]),
    tag: m[0],
  }));
}

const t = (key: MsgKey, params?: Record<string, string | number>) => translate('en', key, params);

function connOf(view: View, extra: Partial<RoomConn> = {}): RoomConn {
  return { status: 'open', view, lastError: null, events: [], send: vi.fn(), clearError: vi.fn(), ...extra };
}

const viewFor = (s: RoomState, seat: number): View => buildView(s, s.players[seat].id, new Set(s.players.map((p) => p.id)), 'test');
const markupFor = (s: RoomState, seat: number, extra: Partial<RoomConn> = {}): string => render(createElement(Table, { conn: connOf(viewFor(s, seat), extra) }));

// ---------------------------------------------------------------------------
// Rooms.

interface Room {
  state: RoomState;
  conns: Conn[];
  now: number;
}

function started(names: readonly string[], decks?: number): Room {
  const { state, conns } = lobbyOf(names);
  let s = must(act(state, conns[0], { t: 'settings', speed: 'fast', ...(decks ? { decks } : {}) })).state;
  s = must(act(s, conns[0], { t: 'start' })).state;
  return { state: s, conns, now: s.lastActiveAt };
}

// Driven by the random bot until `stop` holds.
function driven(names: readonly string[], seed: number, stop: (s: RoomState) => boolean, decks?: number): Room {
  const room = started(names, decks);
  const d = playUntil(room.state, room.conns, seeded(seed), stop);
  return { state: d.state, conns: room.conns, now: d.now };
}

// One intent from the player in `seat`, which must be accepted.
function intent(room: Room, seat: number, i: Intent): Room {
  const now = room.now + 10;
  const o = must(applyIntent(room.state, connAt(room.state, room.conns, seat), i, env(now)));
  return { ...room, state: o.state, now };
}

// The deal ticked on its clock with nobody declaring, until `dealt` cards each.
function dealtQuietly(room: Room, dealt: number): Room {
  let { state, now } = room;
  while (state.round!.phase === 'dealing' && state.round!.dealt < dealt) {
    now = Math.max(now + 1, state.dealTickAt!);
    state = tick(state, { now, rng: seeded(1) }).state;
  }
  return { ...room, state, now };
}

// A first round in which nobody declares: everyone passes, the kitty is turned
// up (rules 6.4) and seat 1 (index 0) deals and is burying.
function nobodyDeclares(names: readonly string[], decks?: number): Room {
  let room = dealtQuietly(started(names, decks), Infinity);
  for (let seat = 0; seat < names.length; seat++) room = intent(room, seat, { t: 'pass' });
  expect(room.state.round!.phase).toBe('burying');
  expect(room.state.round!.dealer).toBe(0);
  return room;
}

const FOUR = ['Wei', '<b>x</b>', 'Lin', 'Mei'];
const SIX = ['Wei', 'Lin', 'Mei', 'Jo', 'Dan', 'Ann'];

// ---------------------------------------------------------------------------

describe('dealing', () => {
  const room = dealtQuietly(started(FOUR), 9);
  const markup = markupFor(room.state, 2);
  const view = viewFor(room.state, 2);

  it('the hand grows as it is dealt, and its cards cannot be chosen yet', () => {
    const cards = handCards(markup);
    expect(cards.map((c) => c.id).sort((a, b) => a - b)).toEqual([...view.round!.hand].sort((a, b) => a - b));
    expect(cards).toHaveLength(9);
    for (const c of cards) expect(c.disabled).toBe(true);
  });

  it('the centre counts the deal', () => {
    expect(text(element(markup, 'deal-center'))).toContain(t('deal.progress', { dealt: 9, hand: 26 }));
  });

  it('five declare buttons replace the play buttons, lit exactly when the viewer could declare with them', () => {
    const bar = declareButtons(view.round!, 2);
    for (const b of bar) {
      const tag = button(markup, `declare-${b.id}`);
      expect(tag, b.id).not.toBeNull();
      expect(isDisabled(tag), b.id).toBe(b.choices.length === 0);
      expect(/class="[^"]*\bon\b/.test(tag!), b.id).toBe(b.choices.length > 0);
    }
    expect(button(markup, 'play')).toBeNull();
    expect(button(markup, 'pass')).toBeNull(); // only once the deal is over
  });

  it('the top bar says no trump is set yet, with the level badge', () => {
    expect(text(element(markup, 'top-note'))).toBe(en['declare.none']);
    // Plan Task 22c (final review copy-4): beside a badge whose no-trump reads
    // "no trump", the note says that nobody has declared.
    expect(text(element(markup, 'top-note'))).toBe('Nobody has declared yet');
    expect(text(element(markup, 'trump-badge'))).toContain(en['table.level']);
  });

  it('the hint line: the deal\'s progress, saying the first round\'s standing declarer deals, or what the viewer can declare', () => {
    const hint = text(element(markup, 'hint-line'));
    const r = view.round!;
    const options = declareOptions(null, 2, r.hand, r.level);
    if (options.length === 0) {
      expect(hint).toBe(text(t('hint.dealingFirst', { dealt: 9, hand: 26 })));
    } else {
      // The strongest choice; between equally strong ones, the first in button order.
      const all = declareButtons(r, 2).flatMap((b) => b.choices);
      const best = all.find((ch) => !all.some((other) => isStronger(other, ch)))!;
      expect(hint).toBe(text(t('hint.canDeclare', { card: cardText(best.kind, (key) => t(key)), count: best.count })));
    }
  });

  it('speaks Chinese', () => {
    vi.stubGlobal('navigator', { language: 'zh-CN' });
    const zhMarkup = markupFor(room.state, 2);
    expect(text(zhMarkup)).toContain(text(translate('zh', 'deal.progress', { dealt: 9, hand: 26 })));
    expect(text(zhMarkup)).toContain(zh['declare.none']);
  });
});

// A seat that can declare while the cards are dealt, and its declaration.
function withDeclaration(): { room: Room; seat: number; kind: number; count: number } {
  for (let dealt = 1; ; dealt++) {
    const room = dealtQuietly(started(FOUR), dealt);
    const r = room.state.round!;
    for (let seat = 0; seat < 4; seat++) {
      const options = declareOptions(null, seat, r.hands[seat], r.level);
      if (options.length === 0) continue;
      const { kind, count } = options[0];
      const cards = r.hands[seat].filter((id) => kindOf(id) === kind).slice(0, count);
      return { room: intent(room, seat, { t: 'declare', cards }), seat, kind, count };
    }
  }
}

describe('a declaration during the deal', () => {
  const { room, seat, kind, count } = withDeclaration();
  const other = (seat + 1) % 4;

  it('the top bar names the standing declaration and who made it', () => {
    const note = text(element(markupFor(room.state, other), 'top-note'));
    expect(note).toContain(FOUR[seat]);
    expect(note).toContain(cardText(kind, (key) => t(key)));
    expect(note).toContain(`×${count}`);
    const own = text(element(markupFor(room.state, seat), 'top-note'));
    const suit = suitOfKind(kind);
    const trump = suit === null ? en['table.noTrump'] : suitGlyph(suit);
    expect(own).toBe(text(t('declare.standingYou', { trump, card: cardText(kind, (key) => t(key)), count })));
  });

  it('the centre shows the cards shown, by name, without any card id', () => {
    const markup = markupFor(room.state, other);
    const shown = element(markup, 'showed');
    expect(text(shown)).toContain(FOUR[seat]);
    expect([...shown.matchAll(/class="card /g)]).toHaveLength(count);
    expect(shown).not.toMatch(/data-(card-id|trick-card|slot-card)/);
  });

  it('the cards in hand are sorted, and tinted, with the declared suit as trump', () => {
    const view = viewFor(room.state, other);
    const x = viewCtx(view.round!);
    expect(x.trump).toBe(suitOfKind(kind) ?? 'NT');
    const cards = handCards(markupFor(room.state, other));
    expect(cards.map((c) => c.id)).toEqual(sortHand(view.round!.hand, x));
    for (const c of cards) expect(/class="[^"]*\bt\b/.test(c.tag)).toBe(groupOf(kindOf(c.id), x) === 'T');
  });
});

describe('the declaration window', () => {
  const opened = dealtQuietly(started(FOUR), Infinity);
  const passed = intent(opened, 0, { t: 'pass' });

  it('a countdown and a Pass button appear', () => {
    const markup = markupFor(opened.state, 1);
    expect(element(markup, 'countdown')).not.toBe('');
    const pass = button(markup, 'pass');
    expect(pass).not.toBeNull();
    expect(isDisabled(pass)).toBe(false);
    expect(text(element(markup, 'deal-center'))).toContain(en['deal.done']);
  });

  it('a player who passed sees that they passed, and cannot pass twice', () => {
    const markup = markupFor(passed.state, 0);
    expect(isDisabled(button(markup, 'pass'))).toBe(true);
    expect(text(markup)).toContain(en['declare.passed']);
    expect(text(element(markup, 'hint-line'))).toBe(en['hint.passed']);
  });

  it('the others see on that player\'s seat that they passed', () => {
    const markup = markupFor(passed.state, 2);
    expect(text(element(markup, 'seat-0'))).toContain(en['seat.passed']);
    expect(text(element(markup, 'seat-1'))).not.toContain(en['seat.passed']);
  });

  it('a new declaration clears the passes', () => {
    const r = passed.state.round!;
    for (let seat = 1; seat < 4; seat++) {
      const options = declareOptions(null, seat, r.hands[seat], r.level);
      if (options.length === 0) continue;
      const cards = r.hands[seat].filter((id) => kindOf(id) === options[0].kind).slice(0, options[0].count);
      const after = intent(passed, seat, { t: 'declare', cards });
      expect(text(element(markupFor(after.state, 2), 'seat-0'))).not.toContain(en['seat.passed']);
      expect(isDisabled(button(markupFor(after.state, 0), 'pass'))).toBe(false);
      return;
    }
  });
});

describe('burying', () => {
  const room = driven(SIX, 17, (s) => s.round?.phase === 'burying');
  const r = room.state.round!;
  const dealer = r.dealer!;
  const other = (dealer + 1) % 6;
  const mine = markupFor(room.state, dealer);
  const theirs = markupFor(room.state, other);

  it('the dealer\'s hand holds the kitty, each kitty card marked, every card tappable', () => {
    const cards = handCards(mine);
    expect(cards).toHaveLength(r.math.hand + r.math.kitty);
    for (const c of cards) expect(c.disabled).toBe(false);
    const marked = cards.filter((c) => /class="[^"]*\bkitty\b/.test(c.tag)).map((c) => c.id);
    expect(new Set(marked)).toEqual(new Set(r.kittyTaken));
    expect(r.kittyTaken).toHaveLength(r.math.kitty);
  });

  it('K empty slots in the centre, the count and the points (none yet), and Bury waits for K cards', () => {
    const centre = element(mine, 'bury-center');
    expect([...centre.matchAll(/class="slot empty"/g)]).toHaveLength(r.math.kitty);
    expect(text(centre)).toContain(t('bury.count', { n: 0, k: r.math.kitty }));
    expect(text(centre)).toContain(t('bury.points', { n: 0 }));
    expect(isDisabled(button(mine, 'bury'))).toBe(true);
    expect(text(mine)).toContain(t('bury.button', { n: 0, k: r.math.kitty }));
    expect(button(mine, 'clear')).not.toBeNull();
    expect(text(element(mine, 'hint-line'))).toBe(t('bury.hintMarks', { n: r.math.kitty }));
    expect(text(element(mine, 'top-note'))).toContain(en['phase.youDeal']);
  });

  it('everyone else sees only that the dealer is burying: no slots, no points, no buttons', () => {
    const centre = element(theirs, 'bury-center');
    expect(text(centre)).toContain(t('bury.waiting', { name: SIX[dealer] }));
    expect(theirs).not.toContain('class="slot');
    expect(text(theirs)).not.toContain(text(t('bury.points', { n: 0 })));
    expect(button(theirs, 'bury')).toBeNull();
    for (const c of handCards(theirs)) expect(c.disabled).toBe(true);
    expect(theirs).not.toMatch(/class="[^"]*\bkitty\b/);
    expect(text(element(theirs, 'top-note'))).toContain(t('phase.dealerIs', { name: SIX[dealer] }));
  });
});

describe('the 48-card burying hand (13 players, 6 decks; design 9)', () => {
  const names = Array.from({ length: 13 }, (_, i) => `P${i}`);
  const room = nobodyDeclares(names, 6);
  const markup = markupFor(room.state, 0);
  const view = viewFor(room.state, 0);

  it('wraps to two rows of tappable cards, and the table makes room for them', () => {
    expect(view.round!.hand).toHaveLength(48);
    const cards = handCards(markup);
    expect(cards).toHaveLength(48);
    const tops = [...new Set(cards.map((c) => c.top))].sort((a, b) => a - b);
    expect(tops).toEqual([CARD_TOP, CARD_TOP + ROW_PITCH]);
    for (const row of tops) {
      const xs = cards.filter((c) => c.top === row).map((c) => c.left);
      expect(xs.length).toBeGreaterThan(12);
      for (let i = 1; i < xs.length; i++) expect(xs[i] - xs[i - 1]).toBeGreaterThanOrEqual(MIN_TAP_STEP);
      expect(xs[xs.length - 1] + HAND_CARD.width).toBeLessThanOrEqual(667 - 24);
    }
    const area = Number(/data-testid="table"[^>]*style="height:\s*([\d.]+)px/.exec(markup)?.[1]);
    const hand = Number(/data-testid="hand"[^>]*style="height:\s*([\d.]+)px/.exec(markup)?.[1]);
    expect(area + hand + 32 + 36).toBe(320);
    expect(hand).toBe(84 + ROW_PITCH);
  });

  it('25 slots that fit in the centre, between the side chips', () => {
    const centre = element(markup, 'bury-center');
    expect([...centre.matchAll(/class="slot empty"/g)]).toHaveLength(25);
  });

  it('the kitty turned up to find the trump is named in the top bar (rules 6.4)', () => {
    const revealed = view.round!.kittyRevealed;
    expect(revealed.length).toBeGreaterThan(0);
    // Kinds, the same as the engine turned up.
    expect(revealed).toEqual(room.state.round!.kittyRevealed.map(kindOf));
    const note = text(element(markup, 'top-note'));
    for (const kind of revealed) expect(note).toContain(cardText(kind, (key) => t(key)));
  });
});

describe('the kitty turned up when nobody declared (rules 6.4)', () => {
  const room = nobodyDeclares(FOUR);
  const r = room.state.round!;

  it('everyone else sees the turned-up cards in the centre, without card ids', () => {
    const markup = markupFor(room.state, 1);
    const shown = element(markup, 'kitty-revealed');
    expect([...shown.matchAll(/class="card /g)]).toHaveLength(r.kittyRevealed.length);
    expect(shown).not.toMatch(/data-(card-id|trick-card|slot-card)/);
    const note = text(element(markup, 'top-note'));
    for (const id of r.kittyRevealed) expect(note).toContain(cardText(kindOf(id), (key) => t(key)));
    // Shown by kind: the same in the centre, in the order turned.
    const labels = [...shown.matchAll(/aria-label="([^"]*)"/g)].map((m) => m[1]);
    expect(labels).toEqual(r.kittyRevealed.map((id) => cardText(kindOf(id), (key) => t(key))));
  });

  it('the dealer\'s hand marks every kitty card, the turned-up ones included', () => {
    const marked = handCards(markupFor(room.state, 0)).filter((c) => /class="[^"]*\bkitty\b/.test(c.tag)).map((c) => c.id);
    expect(new Set(marked)).toEqual(new Set(r.kittyTaken));
    for (const id of r.kittyRevealed) expect(marked).toContain(id);
  });
});

describe('a 33-card hand while playing (11 players, 7 decks)', () => {
  it('stays one row at the full tap width', () => {
    const names = Array.from({ length: 11 }, (_, i) => `P${i}`);
    const room = driven(names, 5, (s) => s.round?.phase === 'playing' && s.round.tricksPlayed === 0 && s.round.trick === null, 7);
    const seat = (room.state.round!.dealer! + 1) % 11;
    const cards = handCards(markupFor(room.state, seat));
    expect(cards).toHaveLength(33);
    expect(new Set(cards.map((c) => c.top))).toEqual(new Set([CARD_TOP]));
    for (let i = 1; i < cards.length; i++) expect(cards[i].left - cards[i - 1].left).toBeGreaterThanOrEqual(MIN_TAP_STEP);
  });
});

describe('calling', () => {
  const room = driven(SIX, 23, (s) => s.round?.phase === 'calling');
  const r = room.state.round!;
  const dealer = r.dealer!;
  const other = (dealer + 2) % 6;
  const mine = markupFor(room.state, dealer);
  const theirs = markupFor(room.state, other);
  const view = viewFor(room.state, dealer);

  it('the dealer sees the call panel instead of the table: one card per call, and the picker', () => {
    const panel = element(mine, 'call-panel');
    expect(panel).not.toBe('');
    expect(mine).not.toContain('data-testid="seat-');
    expect(buttons(mine, 'call-select-0')).toHaveLength(1);
    expect(buttons(mine, 'call-select-1')).toHaveLength(1);
    expect(buttons(mine, 'call-select-2')).toHaveLength(0);
    for (const rank of ['14', '13', '12', '11', '10', '9', '8', '7', '6', '5', '4', '3', '2']) expect(buttons(panel, `call-rank-${rank}`)).toHaveLength(1);
    for (const suit of ['S', 'H', 'C', 'D', 'SJ', 'BJ']) expect(buttons(panel, `call-suit-${suit}`)).toHaveLength(1);
    expect(buttons(panel, 'call-copy-1')).toHaveLength(1);
    expect(buttons(panel, 'call-copy-3')).toHaveLength(1);
    expect(buttons(panel, 'call-copy-last')).toHaveLength(1);
    expect(buttons(panel, 'call-copy-4')).toHaveLength(0);
    for (const n of [1, 2, 3]) expect(buttons(panel, `call-together-${n}`)).toHaveLength(1);
  });

  it('defaults to the aces of the plain suits, first copy, one card, and Confirm is ready', () => {
    const defaults = defaultCalls(2, viewCtx(view.round!));
    const panel = element(mine, 'call-panel');
    expect(text(element(panel, 'call-tile-0'))).toContain(en['call.first']);
    expect(text(element(panel, 'call-tile-0'))).toContain(cardText(defaults[0].kind, (key) => t(key)));
    expect(text(element(panel, 'call-tile-1'))).toContain(cardText(defaults[1].kind, (key) => t(key)));
    const confirm = button(mine, 'call');
    expect(confirm).not.toBeNull();
    expect(isDisabled(confirm)).toBe(false);
    expect(/class="[^"]*\bon\b/.test(button(panel, 'call-rank-14')!)).toBe(true);
    expect(/class="[^"]*\bon\b/.test(button(panel, 'call-copy-1')!)).toBe(true);
    expect(/class="[^"]*\bon\b/.test(button(panel, 'call-together-1')!)).toBe(true);
  });

  it('"everyone will see" states whether the dealer holds the card, from the dealer\'s hand', () => {
    const first = defaultCalls(2, viewCtx(view.round!))[0];
    const holds = view.round!.hand.some((id) => kindOf(id) === first.kind);
    const see = text(element(mine, 'call-see'));
    expect(see).toContain(en[holds ? 'call.dealerHolds' : 'call.dealerNone']);
    expect(text(element(mine, 'call-tile-0'))).toContain(en[holds ? 'call.youHold' : 'call.youNone']);
  });

  it('the suit buttons are named from the dictionaries, in either language (plan Task 20b E3)', () => {
    const panel = element(mine, 'call-panel');
    for (const suit of ['S', 'H', 'C', 'D'] as const) {
      const tag = button(panel, `call-suit-${suit}`)!;
      expect(tag).toContain(`aria-label="${en[`suit.${suit}`]}"`);
      expect(tag).not.toContain(`aria-label="${suit}"`);
    }
    vi.stubGlobal('navigator', { language: 'zh-CN' });
    const zhPanel = element(markupFor(room.state, dealer), 'call-panel');
    for (const suit of ['S', 'H', 'C', 'D'] as const) expect(button(zhPanel, `call-suit-${suit}`)).toContain(`aria-label="${zh[`suit.${suit}`]}"`);
  });

  it('the top bar says how many friends to call', () => {
    expect(text(element(mine, 'top-status'))).toBe(t('phase.callN.other', { n: 2 }));
  });

  it('everyone else sees the table and that the dealer is calling, and no panel', () => {
    expect(element(theirs, 'call-panel')).toBe('');
    expect(text(theirs)).toContain(t('call.waitingFor', { name: SIX[dealer] }));
    expect(button(theirs, 'call')).toBeNull();
    expect(theirs).toContain('data-testid="seat-');
    for (const c of handCards(theirs)) expect(c.disabled).toBe(true);
  });

  it('speaks Chinese', () => {
    vi.stubGlobal('navigator', { language: 'zh-CN' });
    const zhMarkup = markupFor(room.state, dealer);
    expect(text(zhMarkup)).toContain(zh['call.confirm']);
    expect(text(zhMarkup)).toContain(zh['call.yourCalls']);
    expect(text(zhMarkup)).not.toContain(en['call.confirm']);
    // Plan Task 22c: the button calls friends, and the row asks which one.
    expect(button(zhMarkup, 'call')).not.toBeNull();
    expect(text(zhMarkup)).toContain('确认叫朋友');
    expect(text(element(zhMarkup, 'call-picker'))).toContain('第几个');
    expect(text(element(zhMarkup, 'call-picker'))).not.toContain('第几张');
  });
});

// Plan Task 22c (final review copy-2): a call of copies played together counts
// pairs or sets (rules 10.1–10.2). In Chinese it reads "第2对" / "第1组"
// wherever the call is shown, and never "第2张".
describe('a call of copies played together reads as which pair or which set', () => {
  const names = Array.from({ length: 16 }, (_, i) => `P${i}`);
  const room = driven(names, 9, (s) => s.round?.phase === 'calling', 8);
  const dealer = room.state.round!.dealer!;
  const other = (dealer + 1) % 16;
  const VS = '︎';
  const pair: Call = { kind: parseKind('AH'), together: 2, occurrence: 2 };
  const set: Call = { kind: parseKind('KS'), together: 3, occurrence: 1 };
  const single: Call = { kind: parseKind('QD'), together: 1, occurrence: 2 };
  const defaults = defaultCalls(7, viewCtx(viewFor(room.state, dealer).round!));
  const calls = [pair, set, single, ...defaults.filter((d) => d.kind !== single.kind)].slice(0, 7);
  const panelFor = (draft: CallDraft): string => {
    const view = viewFor(room.state, dealer);
    return render(createElement(CallPanel, { view, round: view.round!, draft, onChange: () => {} }));
  };
  const zhPanel = (draft: CallDraft): string => {
    vi.stubGlobal('navigator', { language: 'zh-CN' });
    return panelFor(draft);
  };

  it('on the small chips of a long list (seven calls)', () => {
    const markup = zhPanel({ calls, selected: 0 });
    expect(markup).toContain('class="call-col tight"');
    const which = (i: number): string => text(/<span class="call-tile-which"[^>]*>(.*?)<\/span>/.exec(element(markup, `call-tile-${i}`))?.[1] ?? '');
    expect(which(0)).toBe('第2对');
    expect(which(1)).toBe('第1组');
    expect(which(2)).toBe('第2张');
    expect(text(element(markup, 'call-tile-0'))).not.toContain('第2张');
    // In English the words stay as they were.
    vi.unstubAllGlobals();
    const enMarkup = panelFor({ calls, selected: 0 });
    expect(text(/<span class="call-tile-which"[^>]*>(.*?)<\/span>/.exec(element(enMarkup, 'call-tile-0'))?.[1] ?? '')).toBe('2nd');
  });

  it('on the roomy cards of a short list, and in the line everyone will see', () => {
    const markup = zhPanel({ calls: [pair, set], selected: 0 });
    expect(markup).toContain('class="call-col roomy"');
    expect(text(element(markup, 'call-tile-0'))).toContain(`第2对 A♥${VS}`);
    expect(text(element(markup, 'call-tile-1'))).toContain(`第1组 K♠${VS}`);
    expect(text(element(markup, 'call-see'))).toContain(`第2对 A♥${VS}`);
    expect(text(markup)).not.toContain('第2张');
    // The set selected: the line everyone will see follows it.
    expect(text(element(zhPanel({ calls: [pair, set], selected: 1 }), 'call-see'))).toContain(`第1组 K♠${VS}`);
  });

  it('in the dealer\'s hint line', () => {
    expect(hintText('zh', callHint(pair))).toContain(`第2对A♥${VS}`);
    expect(hintText('zh', callHint(pair))).not.toContain('第2张');
    expect(hintText('zh', callHint(set))).toContain(`第1组K♠${VS}`);
  });

  // The calls sent, as everyone sees them while playing.
  const playing = intent(room, dealer, { t: 'call', calls });
  const view = viewFor(playing.state, other);

  it('on the top bar\'s pill, in the levels sheet and in the friend toast', () => {
    expect(view.round!.phase).toBe('playing');
    expect(view.round!.calls.slice(0, 3).map((x) => ({ kind: x.kind, together: x.together, occurrence: x.occurrence }))).toEqual([pair, set, single]);
    vi.stubGlobal('navigator', { language: 'zh-CN' });
    const table = render(createElement(Table, { conn: connOf(view) }));
    const pill = text(element(table, 'call-0'));
    expect(pill).toContain(`第2对 A♥${VS}`);
    expect(pill).not.toContain('第2张');
    const sheet = text(render(createElement(LevelsSheet, { view, onClose: () => {} })));
    expect(sheet).toContain(`第2对 A♥${VS}`);
    expect(sheet).toContain(`第1组 K♠${VS}`);
    expect(sheet).toContain(`第2张 Q♦${VS}`);
    expect(sheet).not.toContain(`第2张 A♥${VS}`);
    const tz = (key: MsgKey, params?: Record<string, string | number>) => translate('zh', key, params);
    const toast = announce({ type: 'friend', seat: other, call: 0 }, view, tz)!;
    expect(toast).toContain(`第2对 A♥${VS}`);
    expect(toast).not.toContain('第2张');
    expect(announce({ type: 'friend', seat: other, call: 1 }, view, tz)).toContain(`第1组 K♠${VS}`);
  });
});

describe('calling with many friends (16 players, 8 decks)', () => {
  it('seven calls and every copy up to the eighth', () => {
    const names = Array.from({ length: 16 }, (_, i) => `P${i}`);
    const room = driven(names, 9, (s) => s.round?.phase === 'calling', 8);
    const markup = markupFor(room.state, room.state.round!.dealer!);
    for (let i = 0; i < 7; i++) expect(buttons(markup, `call-select-${i}`)).toHaveLength(1);
    expect(buttons(markup, 'call-copy-8')).toHaveLength(1);
    expect(buttons(markup, 'call-together-8')).toHaveLength(1);
    expect(isDisabled(button(markup, 'call'))).toBe(false);
  });

  // The chips of a long list are small: which copy goes on a line of its own
  // over the card, so neither is cut short (tests/e2e/big-tables.spec.ts
  // measures that in the browser).
  it('each chip of a long list has its number, which copy, and the card, as separate parts', () => {
    const names = Array.from({ length: 16 }, (_, i) => `P${i}`);
    const room = driven(names, 9, (s) => s.round?.phase === 'calling', 8);
    const dealer = room.state.round!.dealer!;
    const markup = markupFor(room.state, dealer);
    const defaults = defaultCalls(7, viewCtx(viewFor(room.state, dealer).round!));
    expect(markup).toContain('class="call-col tight"');
    for (let i = 0; i < 7; i++) {
      const tile = element(markup, `call-tile-${i}`);
      const part = (cls: string): string => text(new RegExp(`<(span|b) class="${cls}"[^>]*>(.*?)</\\1>`).exec(tile)?.[2] ?? '');
      expect(part('call-tile-n')).toBe(String(i + 1));
      expect(part('call-tile-which')).toBe(en['call.first']);
      expect(part('call-tile-card')).toBe(cardText(defaults[i].kind, (key) => t(key)));
    }
  });
});

describe('a refused move shows in the hint line in every phase', () => {
  it('declaring, burying and calling', () => {
    const declaring = dealtQuietly(started(FOUR), Infinity);
    expect(text(element(markupFor(declaring.state, 0, { lastError: 'not-stronger' }), 'hint-line'))).toBe(en['error.not-stronger']);
    const burying = nobodyDeclares(FOUR);
    expect(text(element(markupFor(burying.state, 0, { lastError: 'wrong-count' }), 'hint-line'))).toBe(en['error.wrong-count']);
  });

  it('nothing can be sent while the connection is down', () => {
    const burying = nobodyDeclares(FOUR);
    const declaring = dealtQuietly(started(FOUR), Infinity);
    expect(isDisabled(button(markupFor(declaring.state, 0, { status: 'reconnecting' }), 'pass'))).toBe(true);
    for (const id of ['S', 'H', 'C', 'D', 'NT']) expect(isDisabled(button(markupFor(declaring.state, 0, { status: 'reconnecting' }), `declare-${id}`))).toBe(true);
    expect(isDisabled(button(markupFor(burying.state, 0, { status: 'reconnecting' }), 'bury'))).toBe(true);
  });
});

// Rules 13: a player's markup carries no card id they may not know, in any phase.
describe('review probes', () => {
  it('no card id outside the viewer\'s own hand, before play', () => {
    for (const [names, decks, seed] of [
      [FOUR, 2, 31],
      [SIX, 3, 32],
      [Array.from({ length: 10 }, (_, i) => `P${i}`), 5, 33],
    ] as const) {
      const room = started(names, decks);
      playUntil(room.state, room.conns, seeded(seed), () => false, {
        after: (s) => {
          const phase = s.round?.phase;
          if (phase !== 'dealing' && phase !== 'declaring' && phase !== 'burying' && phase !== 'calling') return;
          if (phase === 'dealing' && s.round!.dealt % 7 !== 3) return;
          for (let seat = 0; seat < names.length; seat++) {
            const markup = markupFor(s, seat);
            const ids = [...markup.matchAll(/data-(?:card-id|trick-card|slot-card)="(\d+)"/g)].map((m) => Number(m[1]));
            const hand = new Set(s.round!.hands[seat]);
            for (const id of ids) expect(hand.has(id), `${phase}: seat ${seat}, card ${id}`).toBe(true);
          }
        },
      });
    }
  });

  it('the points being buried are shown to the dealer only (design 4)', () => {
    const room = nobodyDeclares(SIX);
    for (let seat = 1; seat < 6; seat++) {
      const markup = markupFor(room.state, seat);
      expect(markup).not.toContain('data-testid="bury-count"');
      expect(text(markup)).not.toMatch(new RegExp(text(t('bury.points', { n: 0 })).replace(/0/, '\\d+')));
    }
    expect(markupFor(room.state, 0)).toContain('data-testid="bury-count"');
  });
});

// ---------------------------------------------------------------------------
// Pure helpers behind the taps and the slots.

describe('toggleBuried', () => {
  it('adds a card while there is a free slot, takes a chosen one back, and ignores taps when full', () => {
    expect(toggleBuried([], 5, 2)).toEqual([5]);
    expect(toggleBuried([5], 9, 2)).toEqual([5, 9]);
    expect(toggleBuried([5, 9], 7, 2)).toEqual([5, 9]);
    expect(toggleBuried([5, 9], 5, 2)).toEqual([9]);
    expect(toggleBuried([5, 9, 7], 9, 3)).toEqual([5, 7]);
  });
});

describe('slotLayout', () => {
  const fits = (n: number, w: number, h: number) => {
    const s = slotLayout(n, w, h);
    expect(s.columns * s.rows).toBeGreaterThanOrEqual(n);
    expect(s.columns * s.cardWidth + (s.columns - 1) * s.gap).toBeLessThanOrEqual(w);
    expect(s.rows * s.cardHeight + (s.rows - 1) * s.gap).toBeLessThanOrEqual(h);
    return s;
  };

  it('one row of trick-sized cards for a small kitty', () => {
    expect(fits(6, 440, 100)).toMatchObject({ rows: 1, columns: 6, cardWidth: 30, cardHeight: 42 });
  });

  it('two rows for the 25-card kitty of 13 players on a phone, still readable', () => {
    const s = fits(25, 517, 70);
    expect(s.rows).toBe(2);
    expect(s.cardWidth).toBeGreaterThanOrEqual(20);
  });

  it('the largest kitty (31 cards) in a short centre', () => {
    expect(fits(31, 517, 56).cardWidth).toBeGreaterThanOrEqual(14);
  });
});

// The declare menu and the centre of the table sit under an open sheet.
describe('phases.css', () => {
  it('stacks nothing above the sheets\' scrim', () => {
    const zOf = (css: string): [string, number][] =>
      [...css.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/([^{}]+)\{([^{}]*)\}/g)].flatMap((m) => {
        const z = /z-index:\s*(\d+)/.exec(m[2]);
        return z === null ? [] : [[m[1].trim(), Number(z[1])] as [string, number]];
      });
    const scrim = zOf(readFileSync('src/client/styles/table.css', 'utf8')).find(([sel]) => sel === '.sheet-scrim')![1];
    const phases = zOf(readFileSync('src/client/styles/phases.css', 'utf8'));
    expect(phases.length).toBeGreaterThan(0);
    for (const [selector, z] of phases) expect(z, selector).toBeLessThan(scrim);
  });
});

describe('secondsLeft', () => {
  it('whole seconds, rounded up, never below zero', () => {
    expect(secondsLeft(10_000, 4_000)).toBe(6);
    expect(secondsLeft(10_000, 9_001)).toBe(1);
    expect(secondsLeft(10_000, 10_000)).toBe(0);
    expect(secondsLeft(10_000, 12_000)).toBe(0);
  });
});

// Review round 1 of plan Task 22c: the snug list (three calls) names which
// pair or which set too, and the hint under the picker follows the selection.
describe('review probes', () => {
  const VS = '︎';
  const room = driven(SIX, 9, (s) => s.round?.phase === 'calling', 3);
  const dealer = room.state.round!.dealer!;
  const calls: Call[] = [
    { kind: parseKind('AH'), together: 2, occurrence: 1 },
    { kind: parseKind('SJ'), together: 3, occurrence: 1 },
    { kind: parseKind('AH'), together: 1, occurrence: 'last' },
  ];
  const zhPanel = (selected: number): string => {
    vi.stubGlobal('navigator', { language: 'zh-CN' });
    const view = viewFor(room.state, dealer);
    return render(createElement(CallPanel, { view, round: view.round!, draft: { calls, selected }, onChange: () => {} }));
  };

  it('three calls in Chinese: 第1对, 第1组, 最后一张', () => {
    const markup = zhPanel(1);
    expect(markup).toContain('class="call-col snug"');
    expect(text(element(markup, 'call-tile-0'))).toContain(`第1对 A♥${VS}`);
    expect(text(element(markup, 'call-tile-1'))).toContain('第1组 小王');
    expect(text(element(markup, 'call-tile-2'))).toContain(`最后一张 A♥${VS}`);
    expect(text(element(markup, 'call-see'))).toContain('第1组 小王');
    expect(text(element(markup, 'call-tile-0'))).not.toContain('第1张');
  });
});
