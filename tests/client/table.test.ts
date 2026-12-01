// The table screen (plan Task 18), rendered to static markup in plain Node
// from real views: rooms driven with the engine's random bot through the room
// state machine and seen through buildView, plus a view written by hand for
// situations a random game reaches only by chance (a failed throw, a revealed
// friend, an offline player). Taps and timers are covered by the pure helpers
// and by the browser check.

import { readFileSync } from 'node:fs';
import { createElement } from 'react';
import type { ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import en from '../../src/client/i18n/en';
import zh from '../../src/client/i18n/zh';
import { I18nProvider, translate } from '../../src/client/i18n/index';
import type { MsgKey } from '../../src/client/i18n/index';
import { cardText, levelLabel, suitGlyph } from '../../src/client/lib/cardLabel';
import { callHint } from '../../src/client/lib/callOptions';
import { hintText } from '../../src/client/lib/hint';
import { levelRows } from '../../src/client/lib/levels';
import type { RoomConn } from '../../src/client/net/connection';
import { suggestFor } from '../../src/client/debug';
import { BuriedSheet } from '../../src/client/components/BuriedSheet';
import { LastTrickSheet } from '../../src/client/components/LastTrickSheet';
import { LevelsSheet } from '../../src/client/components/LevelsSheet';
import { fitCalls } from '../../src/client/components/TopBar';
import { RoomContent } from '../../src/client/screens/Room';
import { Table } from '../../src/client/screens/Table';
import { canonicalSplit, kindOf, sortHand } from '../../src/engine/index';
import type { CardId } from '../../src/engine/index';
import { applyIntent, tick } from '../../src/room/room';
import type { Intent, RoomState, View } from '../../src/room/types';
import { buildView } from '../../src/room/view';
import { c, k } from '../helpers';
import { T0, act, connAt, env, lobbyOf, must, playUntil, seeded } from '../room/helpers';

afterEach(() => {
  vi.unstubAllGlobals();
});

function render(node: ReactNode): string {
  return renderToStaticMarkup(createElement(I18nProvider, null, node));
}

function html(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#x27;');
}

// The visible text of some markup: tags dropped, entities decoded, spaces collapsed.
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

// The whole element carrying this data-testid, from its opening tag to its
// matching closing tag; '' when there is none.
function element(markup: string, testId: string): string {
  const at = markup.indexOf(`data-testid="${testId}"`);
  if (at < 0) return '';
  const open = markup.lastIndexOf('<', at);
  const tags = /<(\/?)([a-zA-Z][\w-]*)[^>]*?(\/?)>/g;
  tags.lastIndex = open;
  let depth = 0;
  for (let m = tags.exec(markup); m !== null; m = tags.exec(markup)) {
    if (m[1] === '/') depth--;
    else if (m[3] !== '/' && !['input', 'img', 'br', 'hr'].includes(m[2])) depth++;
    if (depth === 0) return markup.slice(open, tags.lastIndex);
  }
  return '';
}

// The opening tag of the element carrying this data-testid.
const openTag = (markup: string, testId: string): string => element(markup, testId).match(/^<[^>]*>/)?.[0] ?? '';

function button(markup: string, action: string): string | null {
  const tags = [...markup.matchAll(/<button\b[^>]*>/g)].map((m) => m[0]).filter((tag) => tag.includes(`data-action="${action}"`));
  if (tags.length > 1) throw new Error(`${tags.length} buttons with data-action="${action}"`);
  return tags[0] ?? null;
}

const isDisabled = (tag: string | null): boolean => tag !== null && /\sdisabled=""/.test(tag);

function connOf(view: View, extra: Partial<RoomConn> = {}): RoomConn {
  return { status: 'open', view, lastError: null, events: [], send: vi.fn(), clearError: vi.fn(), ...extra };
}

// A started game with these players, played by the bot until `stop` holds.
function playedUntil(names: string[], seed: number, stop: (s: RoomState) => boolean, decks?: number): RoomState {
  let { state, conns } = lobbyOf(names);
  state = must(act(state, conns[0], { t: 'settings', speed: 'fast', ...(decks ? { decks } : {}) })).state;
  state = must(act(state, conns[0], { t: 'start' })).state;
  return playUntil(state, conns, seeded(seed), stop).state;
}

// Mid-round, mid-trick: a lead is down and `seat` is to play.
const followingAt = (seat: number) => (s: RoomState) =>
  s.round?.phase === 'playing' && s.round.trick !== null && s.round.turn === seat && s.round.tricksPlayed >= 1;

const viewFor = (s: RoomState, seat: number): View => buildView(s, s.players[seat].id, new Set(s.players.map((p) => p.id)), 'test');

describe('Table', () => {
  const names = ['Wei', '<b>x</b>', 'Lin', 'Mei'];
  const state = playedUntil(names, 11, followingAt(2));
  const view = viewFor(state, 2);
  const markup = render(createElement(Table, { conn: connOf(view) }));

  it('shows the whole hand, sorted, each card tappable with its id', () => {
    const r = view.round!;
    const ids = [...markup.matchAll(/<button\b[^>]*data-card-id="(\d+)"/g)].map((m) => Number(m[1]));
    expect(ids).toEqual(sortHand(r.hand, { level: r.level, trump: r.trump ?? 'NT' }));
  });

  it('shows every other player by name, as text, with level and cards left', () => {
    expect(markup).toContain('&lt;b&gt;x&lt;/b&gt;');
    expect(markup).not.toContain('<b>x</b>');
    for (const seat of [0, 1, 3]) {
      const chip = text(element(markup, `seat-${seat}`));
      expect(chip, `seat ${seat}`).toContain(names[seat]);
      expect(chip).toContain(translate('en', 'seat.level', { level: levelLabel(view.players[seat].level) }));
      expect(chip).toContain(String(view.round!.handSizes[seat]));
    }
    expect(markup).not.toContain('data-testid="seat-2"'); // the viewer sits at the bottom, without a chip
  });

  it('marks who deals, and that it is the viewer\'s turn', () => {
    expect(openTag(markup, `seat-${view.round!.dealer}`)).toContain('data-dealer="true"');
    expect(markup).toContain(html(en['trick.yourTurn']));
  });

  it('shows the trick so far, the lead marked, and the points in it', () => {
    const t = view.round!.trick!;
    for (const p of t.plays) for (const id of p.cards) expect(markup).toContain(`data-trick-card="${id}"`);
    expect(markup).toContain(html(en['trick.led']));
    expect(text(markup)).toContain(text(translate('en', 'trick.points', { n: t.points })));
  });

  it('the play button waits for a selection; Clear, the last trick and the levels are there', () => {
    expect(isDisabled(button(markup, 'play'))).toBe(true);
    expect(button(markup, 'clear')).not.toBeNull();
    expect(button(markup, 'last-trick')).not.toBeNull();
    expect(button(markup, 'levels')).not.toBeNull();
  });

  it('the top bar: room code, trump, calls and points caught', () => {
    const r = view.round!;
    const badge = text(element(markup, 'trump-badge'));
    expect(badge).toContain(levelLabel(r.level));
    if (r.trump === 'NT') expect(badge).toContain(en['table.noTrump']);
    else expect(badge).toContain(suitGlyph(r.trump!));
    expect(markup).toContain(view.code);
    expect([...markup.matchAll(/data-testid="call-\d+"/g)]).toHaveLength(r.calls.length);
    expect(text(markup)).toContain(translate('en', 'table.caughtOf', { caught: r.caught, threshold: view.math!.threshold }));
  });

  it('the hint line says what to do', () => {
    expect(text(element(markup, 'hint-line'))).toContain(' led ');
  });

  it('is the screen for the round phase', () => {
    const room = render(createElement(RoomContent, { code: view.code, conn: connOf(view) }));
    expect(room).toContain('data-testid="phase-round"');
    expect(room).toContain('data-card-id=');
  });

  it('speaks Chinese', () => {
    vi.stubGlobal('navigator', { language: 'zh-CN' });
    const zhMarkup = render(createElement(Table, { conn: connOf(view) }));
    expect(zhMarkup).toContain(html(zh['action.clear']));
    expect(zhMarkup).toContain(html(zh['trick.yourTurn']));
    expect(zhMarkup).not.toContain(html(en['trick.yourTurn']));
  });

  it('shows a refused move in the hint line', () => {
    const refused = render(createElement(Table, { conn: connOf(view, { lastError: 'not-your-turn' }) }));
    expect(text(element(refused, 'hint-line'))).toBe(en['error.not-your-turn']);
  });

  it('cannot play while the connection is down', () => {
    const down = render(createElement(Table, { conn: connOf(view, { status: 'reconnecting' }) }));
    expect(isDisabled(button(down, 'play'))).toBe(true);
  });
});

describe('Table at a big table', () => {
  it('uses compact chips and a labelled grid for twelve players', () => {
    const names = Array.from({ length: 12 }, (_, i) => `P${i}`);
    const state = playedUntil(names, 5, followingAt(4), 6);
    const view = viewFor(state, 4);
    const markup = render(createElement(Table, { conn: connOf(view) }));
    const chips = [...markup.matchAll(/<div[^>]*data-testid="seat-\d+"[^>]*>/g)].map((m) => m[0]);
    expect(chips).toHaveLength(11);
    for (const chip of chips) expect(chip).toMatch(/class="[^"]*\bcompact\b/);
    const grid = element(markup, 'trick-grid');
    expect(grid).not.toBe('');
    for (const p of view.round!.trick!.plays) for (const id of p.cards) expect(grid).toContain(`data-trick-card="${id}"`);
    for (const name of names.filter((_, i) => i !== 4)) expect(text(grid)).toContain(name);
  });
});

// Several card texts parsed together, so that repeats get different ids.
function parts(...texts: string[]): CardId[][] {
  const counts = texts.map((t) => (t.trim() === '' ? 0 : t.trim().split(/\s+/).length));
  const ids = c(texts.join(' '));
  let i = 0;
  return counts.map((n) => ids.slice(i, (i += n)));
}

// Four players, the viewer in seat 2. Wei (seat 0) deals and tried to throw
// AD AD QD QD; Mei could beat the queens, so only those were led. Lin (seat 1)
// answered the call for the first AH and followed. Mei is offline.
function failedThrowView(): View {
  const [tried, hand, linPlay] = parts('AD AD QD QD', '5D 5D 3D 9S', 'KH 4D');
  const forced = tried.slice(2);
  // The attempt travels by kind, in hand order (the aces went back into Wei's hand).
  const attempted = tried.map(kindOf);
  return {
    build: 'test',
    seq: 9,
    code: '7KQ4',
    phase: 'round',
    you: { id: 'p2', seat: 2, isHost: false },
    hostId: 'p0',
    players: ['Wei', 'Lin', 'Jo', 'Mei'].map((name, i) => ({ id: `p${i}`, name, level: 2 + i, online: i !== 3 })),
    settings: { decks: 'auto', speed: 'normal' },
    decks: 2,
    allowedDecks: [1, 2],
    math: { players: 4, decks: 2, totalCards: 108, kitty: 4, hand: 26, friends: 1, totalPoints: 200, threshold: 80, step: 40 },
    canJoin: false,
    claimable: [],
    roundNumber: 1,
    round: {
      phase: 'playing',
      level: 2,
      levels: [2, 3, 4, 5],
      trump: 'S',
      dealer: 0,
      firstRound: true,
      dealt: 26,
      handSizes: [10, 10, 4, 10],
      hand,
      kittySize: 4,
      kittyTaken: [],
      buried: [],
      kittyRevealed: [],
      declarations: [{ seat: 0, kind: k('2S'), count: 1 }],
      passed: [false, false, false, false],
      declareEndsAt: null,
      calls: [{ kind: k('AH'), together: 1, occurrence: 1, dealerHolds: false, friend: 1 }],
      friends: [1],
      piles: [0, 0, 0, 35],
      caught: 35,
      turn: 2,
      trick: {
        leadSeat: 0,
        units: canonicalSplit(forced, { level: 2, trump: 'S' }),
        plays: [
          { seat: 0, cards: forced },
          { seat: 1, cards: linPlay },
        ],
        failedThrow: { seat: 0, attempted, forced, beatenBy: 3 },
        winning: 0,
        points: 10,
      },
      lastTrick: null,
      tricksPlayed: 16,
      result: null,
    },
    winners: null,
    notices: [],
  };
}

describe('Table: what a fresh view shows', () => {
  const view = failedThrowView();
  const markup = render(createElement(Table, { conn: connOf(view) }));

  it('a failed throw: who tried, the cards, and who could beat it', () => {
    const banner = text(element(markup, 'failed-throw'));
    const t = (key: MsgKey) => translate('en', key);
    expect(banner).toContain('Wei');
    expect(banner).toContain('Mei');
    for (const kind of view.round!.trick!.failedThrow!.attempted) expect(banner).toContain(cardText(kind, t));
  });

  it('a revealed friend: the call pill names them and their chip has the badge', () => {
    const pill = text(element(markup, 'call-0'));
    expect(pill).toContain('Lin');
    expect(pill).toContain(en['call.first']);
    expect(openTag(markup, 'seat-1')).toContain('data-friend="true"');
    expect(text(element(markup, 'seat-1'))).toContain(en['seat.friend']);
  });

  it('an attacker\'s chip shows their points', () => {
    expect(text(element(markup, 'seat-3'))).toContain(translate('en', 'seat.points', { n: 35 }));
    expect(text(element(markup, 'seat-1'))).not.toContain(translate('en', 'seat.points', { n: 0 }));
  });

  it('an offline player is marked', () => {
    expect(openTag(markup, 'seat-3')).toMatch(/class="[^"]*\boffline\b/);
    expect(text(element(markup, 'seat-3'))).toContain(en['room.offline']);
  });

  it('an offline player\'s chip still shows their level (design 5.3)', () => {
    const chip = text(element(markup, 'seat-3'));
    expect(chip).toContain(translate('en', 'seat.level', { level: '5' }));
    expect(chip).toContain('Mei');
    expect(chip).toContain(translate('en', 'seat.cards.other', { n: 10 }));
  });

  it('every call pill shows, as well as tells, whether the dealer holds the card (rules 10.1)', () => {
    const pill = element(markup, 'call-0');
    expect(text(pill)).toContain(en['call.noneMark']);
    expect(text(pill)).not.toContain(en['call.holdsMark']);
    expect(pill).toContain(`aria-label="${html(en['call.dealerNone'])}"`);
    const holding = failedThrowView();
    holding.round = { ...holding.round!, calls: [{ ...holding.round!.calls[0], dealerHolds: true, friend: null }], friends: [] };
    const held = element(render(createElement(Table, { conn: connOf(holding) })), 'call-0');
    expect(text(held)).toContain(en['call.holdsMark']);
    expect(text(held)).toContain(en['call.waiting']);
    expect(held).toContain(`aria-label="${html(en['call.dealerHolds'])}"`);
  });

  it('no sheet is open at first', () => {
    expect(markup).not.toContain('data-testid="levels-sheet"');
    expect(markup).not.toContain('data-testid="last-trick-sheet"');
  });
});

describe('the sheets', () => {
  // The previous trick: the viewer (Jo, seat 2) threw A♠ 3♠ and Mei could beat
  // the 3♠; Lin won it.
  function withLastTrick(): View {
    const base = failedThrowView();
    const [tried, mei, wei, lin] = parts('AS 3S', '4S', '5S', 'KS');
    const forced = tried.slice(1);
    const attempted = tried.map(kindOf);
    return {
      ...base,
      round: {
        ...base.round!,
        lastTrick: {
          leadSeat: 2,
          units: canonicalSplit(forced, { level: 2, trump: 'H' }),
          plays: [
            { seat: 2, cards: forced },
            { seat: 3, cards: mei },
            { seat: 0, cards: wei },
            { seat: 1, cards: lin },
          ],
          failedThrow: { seat: 2, attempted, forced, beatenBy: 3 },
          winning: 1,
          points: 15,
        },
      },
    };
  }

  it('the last trick: every play from the leader, who won, the points, and the failed throw by name', () => {
    const markup = render(createElement(LastTrickSheet, { view: withLastTrick(), onClose: () => {} }));
    const shown = text(markup);
    expect(shown).toContain(translate('en', 'last.winner', { name: 'Lin', n: 15 }));
    expect(shown).toContain('Jo’s throw failed');
    expect(shown).not.toContain('You’s');
    expect(shown).toContain('Mei could beat it');
    expect(shown.indexOf(en['seat.you'])).toBeLessThan(shown.indexOf('Mei', shown.indexOf(en['seat.you']))); // the viewer's row first
    expect(markup).toContain('data-action="close-sheet"');
  });

  it('the last trick before any trick is finished', () => {
    expect(text(render(createElement(LastTrickSheet, { view: failedThrowView(), onClose: () => {} })))).toContain(en['last.none']);
  });

  it('the levels: everyone, and every call with whether the dealer holds it', () => {
    const markup = render(createElement(LevelsSheet, { view: failedThrowView(), onClose: () => {} }));
    const shown = text(markup);
    for (const name of ['Wei', 'Lin', 'Jo', 'Mei']) expect(shown).toContain(name);
    expect(shown).toContain(translate('en', 'seat.level', { level: '5' }));
    expect(shown).toContain(en['call.dealerNone']);
    expect(shown).toContain(en['call.first']);
  });

  // At 667 × 320 a sheet is at most 304 px tall: what does not fit must scroll
  // inside it, never be cut off (16 players have 7 calls; rules 10.1 and 13).
  it('a sheet\'s content sits in a body that scrolls, under a fixed head', () => {
    const names = Array.from({ length: 16 }, (_, i) => `P${i}`);
    const state = playedUntil(names, 7, followingAt(2), 8);
    const view = viewFor(state, 2);
    expect(view.round!.calls).toHaveLength(7);
    for (const markup of [
      render(createElement(LevelsSheet, { view, onClose: () => {} })),
      render(createElement(LastTrickSheet, { view, onClose: () => {} })),
    ]) {
      const body = element(markup, 'sheet-body');
      expect(openTag(markup, 'sheet-body')).toMatch(/class="sheet-body"/);
      expect(body).not.toContain('data-action="close-sheet"'); // the head stays put
      expect(markup.indexOf('data-action="close-sheet"')).toBeLessThan(markup.indexOf('data-testid="sheet-body"'));
      if (markup.includes('data-testid="levels-sheet"')) {
        expect([...body.matchAll(/class="call-row"/g)]).toHaveLength(7);
        expect([...body.matchAll(/class="level-row"/g)]).toHaveLength(16);
      } else {
        const plays = view.round!.lastTrick!.plays;
        expect([...body.matchAll(/<li class="last-play/g)]).toHaveLength(16);
        expect([...body.matchAll(/class="card card-mc/g)]).toHaveLength(plays.reduce((n, p) => n + p.cards.length, 0));
      }
    }
    const rules = cssRules(readFileSync('src/client/styles/table.css', 'utf8'));
    expect(rules.get('.sheet')).toMatchObject({ display: 'flex', 'flex-direction': 'column', 'max-height': '100%' });
    expect(rules.get('.sheet-body')).toMatchObject({ 'min-height': '0', 'overflow-y': 'auto' });
    expect(rules.get('.sheet-head')).toMatchObject({ flex: 'none' });
  });

  it('the levels sheet uses two columns from seven players, so a table of eight needs no scrolling', () => {
    const view = (n: number): View => {
      const base = failedThrowView();
      return { ...base, players: Array.from({ length: n }, (_, i) => ({ id: `p${i}`, name: `P${i}`, level: 2, online: true })) };
    };
    const markupOf = (n: number) => render(createElement(LevelsSheet, { view: view(n), onClose: () => {} }));
    expect(markupOf(6)).toContain('class="level-rows"');
    expect(markupOf(7)).toContain('class="level-rows two"');
    expect(openTag(markupOf(8), 'levels-sheet')).toContain('class="sheet wide"');
  });

  // In a grid cell the name comes first: a "Led · winning" tag that does not
  // fit beside it wraps onto a second line, which the label's height hides,
  // instead of squeezing the name down to "S…".
  it('a trick grid cell\'s tag never squeezes the name', () => {
    const rules = cssRules(readFileSync('src/client/styles/table.css', 'utf8'));
    expect(rules.get('.grid-label')).toMatchObject({ 'flex-wrap': 'wrap', overflow: 'hidden', 'justify-content': 'center' });
    expect(rules.get('.grid-tag')).toMatchObject({ flex: 'none' });
    const names = Array.from({ length: 12 }, (_, i) => `P${i}`);
    const view = viewFor(playedUntil(names, 5, followingAt(4), 6), 4);
    const grid = element(render(createElement(Table, { conn: connOf(view) })), 'trick-grid');
    for (const m of grid.matchAll(/<div class="grid-label" style="([^"]*)"/g)) expect(m[1]).toMatch(/height:\s*11px/);
  });

  // The tractor outlines in the hand are drawn under an open sheet and its scrim.
  it('nothing on the table is stacked above the sheets', () => {
    const rules = cssRules(readFileSync('src/client/styles/table.css', 'utf8'));
    const scrim = Number(rules.get('.sheet-scrim')!['z-index']);
    for (const [selector, decls] of rules) {
      if (selector === '.sheet-scrim' || decls['z-index'] === undefined) continue;
      expect(Number(decls['z-index']), selector).toBeLessThan(scrim);
    }
  });
});

// The declarations of each rule in a stylesheet, by selector (simple flat CSS only).
function cssRules(css: string): Map<string, Record<string, string>> {
  const rules = new Map<string, Record<string, string>>();
  const stripped = css.replace(/\/\*[\s\S]*?\*\//g, '');
  for (const m of stripped.matchAll(/([^{}@]+)\{([^{}]*)\}/g)) {
    const decls: Record<string, string> = {};
    for (const d of m[2].split(';')) {
      const at = d.indexOf(':');
      if (at > 0) decls[d.slice(0, at).trim()] = d.slice(at + 1).trim();
    }
    for (const selector of m[1].split(',').map((s) => s.trim()).filter(Boolean)) rules.set(selector, { ...rules.get(selector), ...decls });
  }
  return rules;
}

describe('fitCalls: how many call pills the top bar has room for', () => {
  it('every pill, with the "Friends" label when that fits too', () => {
    expect(fitCalls([100, 100], 48, 30, 6, 300)).toEqual({ shown: 2, label: true });
    expect(fitCalls([100, 100], 48, 30, 6, 206)).toEqual({ shown: 2, label: false });
  });

  it('otherwise as many whole pills as fit beside the "+N" pill, at least one', () => {
    expect(fitCalls([100, 100, 100], 48, 30, 6, 250)).toEqual({ shown: 2, label: false }); // 100 + 6 + 100 + 6 + 30 = 242
    expect(fitCalls([100, 100, 100], 48, 30, 6, 240)).toEqual({ shown: 1, label: false });
    expect(fitCalls([130, 100, 100], 48, 30, 6, 120)).toEqual({ shown: 1, label: false });
    expect(fitCalls([], 48, 30, 6, 300)).toEqual({ shown: 0, label: false });
  });
});

describe('levelRows', () => {
  it('lists every player, highest level first, with their side and points', () => {
    const rows = levelRows(failedThrowView());
    expect(rows.map((r) => r.name)).toEqual(['Mei', 'Jo', 'Lin', 'Wei']);
    expect(rows.map((r) => r.level)).toEqual([5, 4, 3, 2]);
    expect(rows.find((r) => r.name === 'Wei')).toMatchObject({ seat: 0, dealer: true, friend: false, you: false, points: null });
    expect(rows.find((r) => r.name === 'Lin')).toMatchObject({ friend: true, points: null });
    expect(rows.find((r) => r.name === 'Mei')).toMatchObject({ points: 35, online: false });
    expect(rows.find((r) => r.name === 'Jo')).toMatchObject({ you: true, points: 0 });
  });

  it('ties keep seat order; without a round nobody has a side or points', () => {
    const base = failedThrowView();
    const rows = levelRows({ ...base, round: null, players: base.players.map((p) => ({ ...p, level: 7 })) });
    expect(rows.map((r) => r.seat)).toEqual([0, 1, 2, 3]);
    for (const r of rows) expect(r).toMatchObject({ dealer: false, friend: false, points: null });
  });
});

describe('the debug hook\'s suggestions', () => {
  // Plays whole rounds with nothing but suggestFor on each seat's own view:
  // every suggestion must be accepted by the room, and nobody but the player
  // whose move it is gets one.
  it('are always legal moves for the viewer, and only theirs', () => {
    for (const [players, decks, seed] of [
      [4, 2, 1],
      [5, 2, 2],
      [6, 3, 3],
      [9, 4, 4],
    ] as const) {
      const names = Array.from({ length: players }, (_, i) => `P${i}`);
      let { state: s, conns } = lobbyOf(names);
      s = must(act(s, conns[0], { t: 'settings', speed: 'fast', decks })).state;
      s = must(applyIntent(s, conns[0], { t: 'start' }, env(T0, [], seed))).state;
      const rng = seeded(seed * 7919);
      let now = T0;
      let moves = 0;
      for (let guard = 0; s.phase === 'round'; guard++) {
        if (guard > 20_000) throw new Error('the round never ended');
        const r = s.round!;
        const suggestions = s.players.map((_, seat) => suggestFor(viewFor(s, seat), rng));
        if (r.phase === 'burying' || r.phase === 'calling' || r.phase === 'playing') {
          const actor = r.phase === 'playing' ? r.turn! : r.dealer!;
          suggestions.forEach((sg, seat) => {
            if (seat !== actor) expect(sg, `${r.phase}: seat ${seat}`).toEqual({ action: 'none' });
          });
        }
        const seat = r.phase === 'playing' ? r.turn! : r.phase === 'burying' || r.phase === 'calling' ? r.dealer! : r.passed.indexOf(false);
        const sg = seat >= 0 ? suggestions[seat] : { action: 'none' as const };
        if (sg.action === 'none') {
          // The deal and the window run on the clock.
          now = Math.max(now + 10, r.phase === 'dealing' ? s.dealTickAt! : s.declareEndsAt ?? now);
          s = tick(s, { now, rng }).state;
          continue;
        }
        const intent: Intent =
          sg.action === 'declare' ? { t: 'declare', cards: sg.cards }
          : sg.action === 'pass' ? { t: 'pass' }
          : sg.action === 'bury' ? { t: 'bury', cards: sg.cards }
          : sg.action === 'call' ? { t: 'call', calls: sg.calls }
          : { t: 'play', cards: sg.cards };
        now += 10;
        const o = applyIntent(s, connAt(s, conns, seat), intent, env(now));
        expect(o.error, `seat ${seat} ${intent.t}`).toBeNull();
        s = o.state;
        moves++;
      }
      expect(['roundEnd', 'gameOver']).toContain(s.phase);
      expect(moves).toBeGreaterThan(players * 2);
    }
  });

  it('suggest nothing without a view or a round', () => {
    expect(suggestFor(null, Math.random)).toEqual({ action: 'none' });
    expect(suggestFor({ ...failedThrowView(), round: null }, Math.random)).toEqual({ action: 'none' });
  });
});

describe('review probes', () => {
  // Rules 13: the only card ids in a player's markup are their own hand and
  // the cards played to the current (or just finished) trick.
  it('a seat\'s markup carries no card id it may not know', () => {
    for (const [players, decks, seed] of [
      [4, 2, 21],
      [6, 3, 22],
      [10, 5, 23],
    ] as const) {
      const names = Array.from({ length: players }, (_, i) => `P${i}`);
      const state = playedUntil(names, seed, followingAt(1), decks);
      for (let seat = 0; seat < players; seat++) {
        const view = viewFor(state, seat);
        const markup = render(createElement(Table, { conn: connOf(view) }));
        const r = view.round!;
        const handIds = [...markup.matchAll(/data-card-id="(\d+)"/g)].map((m) => Number(m[1]));
        expect(new Set(handIds), `seat ${seat}`).toEqual(new Set(state.round!.hands[seat]));
        const played = new Set([...(r.trick?.plays ?? []), ...(r.lastTrick?.plays ?? [])].flatMap((p) => p.cards));
        for (const m of markup.matchAll(/data-trick-card="(\d+)"/g)) expect(played.has(Number(m[1])), `seat ${seat}`).toBe(true);
      }
    }
  });

  // Round 2.
  it('the trick grid runs from the leader in play order, wrapping past the last seat', () => {
    const names = Array.from({ length: 16 }, (_, i) => `P${i}`);
    const state = playedUntil(names, 41, (s) => s.round?.phase === 'playing' && s.round.trick !== null && s.round.trick.leadSeat >= 10 && s.round.turn === 2, 8);
    const view = viewFor(state, 2);
    const lead = view.round!.trick!.leadSeat;
    const grid = element(render(createElement(Table, { conn: connOf(view) })), 'trick-grid');
    const cells = [...grid.matchAll(/data-testid="play-(\d+)"/g)].map((m) => Number(m[1]));
    expect(cells).toEqual(Array.from({ length: 16 }, (_, i) => (lead + i) % 16));
    // The viewer's own cell says "You", and nobody else's name is missing.
    expect(text(grid)).toContain(en['seat.you']);
    for (const [seat, name] of names.entries()) if (seat !== 2) expect(text(grid)).toContain(name);
  });

  it('compact chips: a dot for the dealer and each friend, and an offline player keeps their level', () => {
    const names = Array.from({ length: 12 }, (_, i) => `P${i}`);
    const base = viewFor(playedUntil(names, 5, followingAt(4), 6), 4);
    const r = base.round!;
    const friend = [0, 1, 2, 3, 5, 6].find((s) => s !== r.dealer)!;
    const offline = [7, 8, 9].find((s) => s !== r.dealer)!;
    const view: View = {
      ...base,
      players: base.players.map((p, i) => (i === offline ? { ...p, online: false, level: 13 } : p)),
      round: { ...r, friends: [friend] },
    };
    const markup = render(createElement(Table, { conn: connOf(view) }));
    expect(element(markup, `seat-${r.dealer}`)).toContain('dot-dealer');
    expect(element(markup, `seat-${friend}`)).toContain('dot-friend');
    const off = element(markup, `seat-${offline}`);
    expect(openTag(markup, `seat-${offline}`)).toMatch(/class="[^"]*\boffline\b/);
    expect(text(off)).toContain(translate('en', 'seat.level', { level: 'K' }));
    expect(text(off)).toContain(en['room.offline']);
  });

  it('the trump badge: no-trump, and the level written as a letter', () => {
    const base = failedThrowView();
    const nt: View = { ...base, round: { ...base.round!, level: 14, trump: 'NT', trick: null, turn: 0 } };
    const badge = text(element(render(createElement(Table, { conn: connOf(nt) })), 'trump-badge'));
    expect(badge).toContain('A');
    expect(badge).toContain(en['table.noTrump']);
    const queen: View = { ...base, round: { ...base.round!, level: 12, trump: 'H', trick: null, turn: 0 } };
    const qBadge = text(element(render(createElement(Table, { conn: connOf(queen) })), 'trump-badge'));
    expect(qBadge).toContain('Q' + suitGlyph('H'));
    expect(qBadge).not.toContain('12');
  });

  it('the hint line names whom the table waits for, and says when they are offline', () => {
    const base = failedThrowView();
    const waiting: View = { ...base, round: { ...base.round!, turn: 3 } };
    const markup = render(createElement(Table, { conn: connOf(waiting) }));
    expect(text(element(markup, 'hint-line'))).toBe(translate('en', 'hint.waitingOffline', { name: 'Mei' }));
    expect(isDisabled(button(markup, 'play'))).toBe(true);
  });

  it('a trick just finished stays on the table with its winner and points until the next lead', () => {
    const base = failedThrowView();
    const [lead, lin, mei, wei] = parts('AS AS', 'KS KS', '5S 4S', '3S 3S');
    const finished = {
      leadSeat: 2,
      units: canonicalSplit(lead, { level: 2, trump: 'H' }),
      plays: [
        { seat: 2, cards: lead },
        { seat: 3, cards: mei },
        { seat: 0, cards: wei },
        { seat: 1, cards: lin },
      ],
      failedThrow: null,
      winning: 2,
      points: 25,
    };
    const view: View = { ...base, round: { ...base.round!, trick: null, lastTrick: finished, turn: 2, tricksPlayed: 17 } };
    const markup = render(createElement(Table, { conn: connOf(view) }));
    for (const p of finished.plays) for (const id of p.cards) expect(markup).toContain(`data-trick-card="${id}"`);
    expect(text(element(markup, 'trick-points'))).toBe(translate('en', 'trick.wonBy', { name: 'Jo', n: 25 }));
    expect(text(element(markup, 'play-2'))).toContain(en['trick.won']);
    expect(isDisabled(button(markup, 'last-trick'))).toBe(false);
  });

  it('every call is in the levels sheet with whether the dealer holds it, at a table of eight', () => {
    const names = Array.from({ length: 8 }, (_, i) => `P${i}`);
    const state = playedUntil(names, 31, followingAt(2), 4);
    const view = viewFor(state, 2);
    const markup = render(createElement(LevelsSheet, { view, onClose: () => {} }));
    const rows = [...markup.matchAll(/class="call-row"/g)];
    expect(rows).toHaveLength(view.round!.calls.length);
    expect(view.round!.calls.length).toBe(3);
  });
});

// ---------------------------------------------------------------------------
// Plan Task 20b.

// The face-up cards in some markup, in order: their accessible names and whether each is tinted as trump.
function faces(markup: string): { label: string; trump: boolean }[] {
  return [...markup.matchAll(/<div class="(card [^"]*)"[^>]*aria-label="([^"]*)"/g)].map((m) => ({ label: m[2], trump: m[1].split(' ').includes('t') }));
}
const label = (kind: number) => cardText(kind, (key: MsgKey) => translate('en', key));

describe('cards shown but kept travel as kinds (rules 3 and 13; plan Task 20b part A)', () => {
  it('a failed throw\'s banner and the last-trick sheet read the attempt by kind', () => {
    const base = failedThrowView();
    const f = base.round!.trick!.failedThrow!;
    expect(f.attempted).toEqual([k('AD'), k('AD'), k('QD'), k('QD')]);
    const banner = text(element(render(createElement(Table, { conn: connOf(base) })), 'failed-throw'));
    expect(banner).toBe(text(translate('en', 'trick.failed', { name: 'Wei', cards: [label(k('AD')), label(k('AD')), label(k('QD')), label(k('QD'))].join(' '), beater: 'Mei' })));
    const last: View = { ...base, round: { ...base.round!, lastTrick: { ...base.round!.trick!, plays: [...base.round!.trick!.plays, { seat: 2, cards: c('3D 4D') }, { seat: 3, cards: c('5D 6D') }] } } };
    const sheet = text(element(render(createElement(LastTrickSheet, { view: last, onClose: () => {} })), 'last-trick-sheet'));
    expect(sheet).toContain(text(translate('en', 'trick.failed', { name: 'Wei', cards: `${label(k('AD'))} ${label(k('AD'))} ${label(k('QD'))} ${label(k('QD'))}`, beater: 'Mei' })));
  });

  it('kitty cards turned up under 6.4, two of them alike, are all shown by kind, in the centre and the top bar', () => {
    const base = failedThrowView();
    const view: View = {
      ...base,
      round: { ...base.round!, phase: 'burying', trump: 'D', declarations: [], kittyRevealed: [k('3S'), k('3S'), k('2D')], trick: null, turn: null, calls: [], friends: [] },
    };
    const markup = render(createElement(Table, { conn: connOf(view) }));
    const shown = element(markup, 'kitty-revealed');
    expect(faces(shown).map((x) => x.label)).toEqual([label(k('3S')), label(k('3S')), label(k('2D'))]);
    expect(shown).not.toMatch(/data-(card-id|trick-card|slot-card|kitty-card|buried-card)/);
    expect(text(element(markup, 'top-note'))).toContain(text(translate('en', 'phase.revealed', { cards: `${label(k('3S'))} ${label(k('3S'))} ${label(k('2D'))}` })));
  });
});

describe('the dealer can look at what it buried (rules 5.3; plan Task 20b part B)', () => {
  // Wei (seat 0) deals with ♠ trump and buried 10♥ K♣ 3♦ 5♠: 25 points.
  function dealerView(phase: 'burying' | 'calling' | 'playing', seat: number): View {
    const base = failedThrowView();
    const [hand, buried] = parts('AS 9H 9H 4C 6C', '10H KC 3D 5S');
    const dealer = seat === 0;
    return {
      ...base,
      you: { id: `p${seat}`, seat, isHost: seat === 0 },
      round: {
        ...base.round!,
        phase,
        hand: dealer ? hand : base.round!.hand,
        kittyTaken: dealer && phase === 'burying' ? hand.slice(0, 4) : [],
        buried: dealer && phase !== 'burying' ? buried : [],
        calls: phase === 'playing' ? base.round!.calls : [],
        friends: phase === 'playing' ? base.round!.friends : [],
        trick: phase === 'playing' ? base.round!.trick : null,
        turn: phase === 'playing' ? 2 : null,
      },
    };
  }
  const BURIED_IN_HAND_ORDER = ['5S', '10H', 'KC', '3D'];

  it('the dealer has a Buried button while calling and while playing; nobody else has one, and nobody while burying', () => {
    for (const phase of ['calling', 'playing'] as const) {
      const markup = render(createElement(Table, { conn: connOf(dealerView(phase, 0)) }));
      const tag = button(markup, 'buried');
      expect(tag, phase).not.toBeNull();
      expect(isDisabled(tag)).toBe(false);
      for (const seat of [1, 2, 3]) expect(button(render(createElement(Table, { conn: connOf(dealerView(phase, seat)) })), 'buried'), `${phase}: seat ${seat}`).toBeNull();
    }
    expect(button(render(createElement(Table, { conn: connOf(dealerView('burying', 0)) })), 'buried')).toBeNull();
    // Still there while the connection is down: looking needs nothing from the server.
    expect(isDisabled(button(render(createElement(Table, { conn: connOf(dealerView('playing', 0), { status: 'reconnecting' }) })), 'buried'))).toBe(false);
    // Its name comes from the dictionaries.
    expect(button(render(createElement(Table, { conn: connOf(dealerView('playing', 0)) })), 'buried')).toContain(`aria-label="${html(en['buried.title'])}"`);
  });

  it('the sheet shows the buried cards in hand order, trump tinted, with their point total', () => {
    const view = dealerView('playing', 0);
    const markup = render(createElement(BuriedSheet, { view, onClose: () => {} }));
    const sheet = element(markup, 'buried-sheet');
    expect(sheet).not.toBe('');
    expect(text(sheet)).toContain(en['buried.title']);
    const ids = [...sheet.matchAll(/data-buried-card="(\d+)"/g)].map((m) => Number(m[1]));
    expect(ids).toEqual(sortHand(view.round!.buried, { level: 2, trump: 'S' }));
    expect(faces(sheet).map((x) => x.label)).toEqual(BURIED_IN_HAND_ORDER.map((t) => label(k(t))));
    expect(faces(sheet).map((x) => x.trump)).toEqual([true, false, false, false]);
    expect(text(element(sheet, 'buried-points'))).toBe(translate('en', 'buried.points', { n: 25 }));
    expect(markup).toContain('data-action="close-sheet"');
    // In Chinese.
    vi.stubGlobal('navigator', { language: 'zh-CN' });
    const zhSheet = render(createElement(BuriedSheet, { view, onClose: () => {} }));
    expect(text(element(zhSheet, 'buried-points'))).toBe(translate('zh', 'buried.points', { n: 25 }));
    expect(zhSheet).toContain(html(zh['buried.title']));
  });

  it('while calling, the dealer\'s hint line describes the selected call (plan Task 20b E2)', () => {
    const view = dealerView('calling', 0);
    const markup = render(createElement(Table, { conn: connOf(view) }));
    // The panel starts on the first call: the first A♥, which the dealer does not hold.
    expect(text(element(markup, 'call-tile-0'))).toContain(label(k('AH')));
    expect(text(element(markup, 'hint-line'))).toBe(hintText('en', callHint({ kind: k('AH'), together: 1, occurrence: 1 })));
  });

  it('nothing buried, nothing to show: the sheet says so', () => {
    const view = dealerView('burying', 0);
    const sheet = element(render(createElement(BuriedSheet, { view, onClose: () => {} })), 'buried-sheet');
    expect(sheet).not.toMatch(/data-buried-card/);
    expect(text(sheet)).toContain(en['buried.none']);
  });

  it('no seat but the dealer\'s is sent a buried card, so no other markup can show one', () => {
    for (const seat of [1, 2, 3]) {
      const markup = render(createElement(Table, { conn: connOf(dealerView('playing', seat)) }));
      expect(markup).not.toMatch(/data-buried-card/);
      expect(markup).not.toContain('data-testid="buried-sheet"');
    }
  });
});

describe('the levels sheet keeps every declaration (rules 13; plan Task 20b E1)', () => {
  it('lists every declaration in order, who and with what, the standing one marked', () => {
    const base = failedThrowView();
    const declarations = [
      { seat: 1, kind: k('2H'), count: 1 },
      { seat: 2, kind: k('2S'), count: 2 },
      { seat: 1, kind: k('SJ'), count: 2 },
    ];
    const view: View = { ...base, round: { ...base.round!, declarations, trump: 'NT' } };
    const list = element(render(createElement(LevelsSheet, { view, onClose: () => {} })), 'levels-declarations');
    const items = [...list.matchAll(/<li class="([^"]*)"[^>]*>([\s\S]*?)<\/li>/g)].map((m) => ({ classes: m[1], text: text(m[2]) }));
    expect(items.map((x) => x.text)).toEqual([
      text(translate('en', 'levels.declared', { name: 'Lin', card: label(k('2H')), count: 1 })),
      text(translate('en', 'levels.declared', { name: en['seat.you'], card: label(k('2S')), count: 2 })),
      `${text(translate('en', 'levels.declared', { name: 'Lin', card: en['card.smallJoker'], count: 2 }))} ${en['levels.standing']}`,
    ]);
    expect(items.map((x) => x.classes.split(' ').includes('standing'))).toEqual([false, false, true]);
  });

  it('while the cards are dealt the declarations so far are listed too', () => {
    const base = failedThrowView();
    const view: View = { ...base, round: { ...base.round!, phase: 'dealing', trump: null, trick: null, turn: null, calls: [], friends: [], declarations: [{ seat: 3, kind: k('2C'), count: 1 }] } };
    const list = element(render(createElement(LevelsSheet, { view, onClose: () => {} })), 'levels-declarations');
    expect(text(list)).toContain(text(translate('en', 'levels.declared', { name: 'Mei', card: label(k('2C')), count: 1 })));
    expect(text(list)).toContain(en['levels.standing']);
  });

  it('when nobody declared: the kitty cards turned up, and no list', () => {
    const base = failedThrowView();
    const view: View = { ...base, round: { ...base.round!, declarations: [], trump: 'D', kittyRevealed: [k('3S'), k('3S'), k('2D')] } };
    const markup = render(createElement(LevelsSheet, { view, onClose: () => {} }));
    expect(element(markup, 'levels-declarations')).toBe('');
    expect(text(element(markup, 'levels-trump'))).toBe(text(translate('en', 'levels.trumpFlipped', { trump: suitGlyph('D'), cards: `${label(k('3S'))} ${label(k('3S'))} ${label(k('2D'))}` })));
  });
});

describe('trump cards are tinted wherever cards are shown (plan Task 20b E6)', () => {
  // Trump ♠ at level 2: the ♠ and the 2s are trump.
  function withTrumps(): View {
    const base = failedThrowView();
    const [lead, lin, jo, mei] = parts('9H', '4S', '2D', 'KH');
    const plays = [
      { seat: 2, cards: lead },
      { seat: 3, cards: mei },
      { seat: 0, cards: jo },
      { seat: 1, cards: lin },
    ];
    return {
      ...base,
      round: {
        ...base.round!,
        trick: { leadSeat: 0, units: canonicalSplit(c('6H'), { level: 2, trump: 'S' }), plays: [{ seat: 0, cards: c('6H') }, { seat: 1, cards: c('3S') }], failedThrow: null, winning: 1, points: 0 },
        lastTrick: { leadSeat: 2, units: canonicalSplit(lead, { level: 2, trump: 'S' }), plays, failedThrow: null, winning: 0, points: 10 },
      },
    };
  }

  it('in the last-trick sheet', () => {
    const sheet = element(render(createElement(LastTrickSheet, { view: withTrumps(), onClose: () => {} })), 'last-trick-sheet');
    expect(faces(sheet)).toEqual([
      { label: label(k('9H')), trump: false },
      { label: label(k('KH')), trump: false },
      { label: label(k('2D')), trump: true },
      { label: label(k('4S')), trump: true },
    ]);
  });

  it('in the trick on the table', () => {
    const markup = render(createElement(Table, { conn: connOf(withTrumps()) }));
    expect(faces(element(markup, 'play-0'))).toEqual([{ label: label(k('6H')), trump: false }]);
    expect(faces(element(markup, 'play-1'))).toEqual([{ label: label(k('3S')), trump: true }]);
  });
});
