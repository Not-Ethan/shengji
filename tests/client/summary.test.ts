// The round end and game over screens (plan Task 20; design 5.8; mockup
// round-end.png; rules 11 and 12), rendered to static markup in plain Node:
// real rounds and a real game driven with the engine's random bot through the
// room state machine and seen through buildView, plus views built by hand (with
// the engine's own scoreRound) for the cases a random round reaches only by
// chance: nothing caught, the threshold reached without a level, a dealer who
// wins alone, a tractor or a throw in the last trick, players passing A.

import { createElement } from 'react';
import type { ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import en from '../../src/client/i18n/en';
import zh from '../../src/client/i18n/zh';
import { I18nProvider, translate } from '../../src/client/i18n/index';
import type { MsgKey, MsgParams } from '../../src/client/i18n/index';
import { levelLabel } from '../../src/client/lib/cardLabel';
import { hintText } from '../../src/client/lib/hint';
import type { RoomConn } from '../../src/client/net/connection';
import { GameOver, finalStandings, joinNames, winnersText } from '../../src/client/screens/GameOver';
import { RoomContent } from '../../src/client/screens/Room';
import {
  END_BAR_HEIGHT,
  END_FOOT_HEIGHT,
  RoundEnd,
  gainHint,
  headlineKey,
  kittyHint,
  kittyLayout,
  lastTrickHint,
  nextDealerHint,
  summaryRows,
  tableLayout,
  tableRoom,
  totalHint,
} from '../../src/client/screens/RoundEnd';
import { allowedDecks, canonicalSplit, groupOf, kindOf, parseKind, pointsOf, scoreRound, sortHand, tableMath } from '../../src/engine/index';
import type { CardId, TableMath } from '../../src/engine/index';
import { applyIntent } from '../../src/room/room';
import type { CallView, RoomState, View } from '../../src/room/types';
import { buildView } from '../../src/room/view';
import { c } from '../helpers';
import { T0, act, env, lobbyOf, must, playRound, seeded } from '../room/helpers';

afterEach(() => {
  vi.unstubAllGlobals();
});

// ---------------------------------------------------------------------------
// Markup helpers.

function render(node: ReactNode): string {
  return renderToStaticMarkup(createElement(I18nProvider, null, node));
}

// The visible text of some markup: tags dropped (inline bold runs into its
// neighbours, as on screen), entities decoded, spaces collapsed.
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

function html(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#x27;');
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
    else if (m[3] !== '/' && !['input', 'img', 'br', 'hr'].includes(m[2])) depth++;
    if (depth === 0) return markup.slice(open, tags.lastIndex);
  }
  return '';
}

const openTag = (markup: string, testId: string): string => element(markup, testId).match(/^<[^>]*>/)?.[0] ?? '';

function buttons(markup: string, action: string): string[] {
  return [...markup.matchAll(/<button\b[^>]*>/g)].map((m) => m[0]).filter((tag) => tag.includes(`data-action="${action}"`));
}

const isDisabled = (tag: string | undefined): boolean => tag !== undefined && /\sdisabled=""/.test(tag);

const en_ = (key: MsgKey, params?: MsgParams): string => translate('en', key, params);
const zh_ = (key: MsgKey, params?: MsgParams): string => translate('zh', key, params);

function connOf(view: View, extra: Partial<RoomConn> = {}): RoomConn {
  return { status: 'open', view, lastError: null, events: [], send: vi.fn(), clearError: vi.fn(), ...extra };
}

const viewFor = (s: RoomState, seat: number, online: Iterable<string> = s.players.map((p) => p.id)): View =>
  buildView(s, s.players[seat].id, new Set(online), 'test');

// The rows' seats in the order the table lists them.
const rowOrder = (markup: string): number[] => [...markup.matchAll(/data-testid="end-row-(\d+)"/g)].map((m) => Number(m[1]));

// ---------------------------------------------------------------------------
// Real rounds.

// A started game with these players and decks, its first round played to the end.
function endedRound(players: number, decks: number, seed: number): RoomState {
  const names = Array.from({ length: players }, (_, i) => `P${i}`);
  let { state, conns } = lobbyOf(names);
  state = must(act(state, conns[0], { t: 'settings', speed: 'fast', decks })).state;
  state = must(applyIntent(state, conns[0], { t: 'start' }, env(T0, [], seed))).state;
  return playRound(state, conns, seeded(seed)).state;
}

describe('RoundEnd, for every seat of real rounds', () => {
  const tables: [players: number, decks: number, seed: number][] = [
    [4, 2, 5],
    [5, 3, 8],
    [6, 3, 13],
    [8, 4, 21],
    [9, 4, 3],
    [13, 6, 17],
    [16, 8, 2],
  ];

  for (const [players, decks, seed] of tables) {
    it(`${players} players, ${decks} decks: the headline, the arithmetic, the kitty, every player and the next dealer`, () => {
      const state = endedRound(players, decks, seed);
      expect(state.phase).toBe('roundEnd');
      const r = state.round!;
      const res = r.result!;
      const math = r.math;
      const dealerSide = (s: number) => s === r.dealer || r.friends.includes(s);
      const last = r.lastTrick!;
      // The data the screen shows: the engine's own result (rules 11.1–11.4).
      expect(res.multiplier).toBe(last.plays[0].cards.length);
      expect(last.winner).toBe(buildView(state, null, new Set(), 'test').round!.lastTrick!.winning);

      for (let seat = 0; seat < players; seat++) {
        const view = viewFor(state, seat);
        const markup = render(createElement(RoundEnd, { conn: connOf(view) }));
        expect(markup).toContain('data-testid="phase-roundEnd"');

        // Headline, worded from the viewer's side.
        const mine = dealerSide(seat);
        const head: MsgKey = mine ? (res.dealerSideWins ? 'end.hold' : 'end.lose') : res.dealerSideWins ? 'end.lose' : 'end.takeOver';
        expect(plain(element(markup, 'end-headline'))).toBe(en_(head));

        // The arithmetic: caught, kitty × multiplier, total against the threshold.
        expect(plain(element(markup, 'end-caught'))).toBe(en_('end.caught', { n: res.trickPoints }));
        const kittyText = dealerSide(last.winner)
          ? en_('end.kittyNone', { points: res.kittyPoints })
          : en_('end.kitty', { points: res.kittyPoints, multiplier: res.multiplier, bonus: res.kittyBonus });
        expect(plain(element(markup, 'end-kitty'))).toBe(kittyText);
        expect(plain(element(markup, 'end-total'))).toBe(en_(mine ? 'end.totalThey' : 'end.totalYou', { p: res.attackerPoints, t: math.threshold }));
        expect(res.attackerPoints).toBe(res.trickPoints + res.kittyBonus);

        // The buried cards face up, exactly those.
        const kitty = [...element(markup, 'kitty').matchAll(/data-kitty-card="(\d+)"/g)].map((m) => Number(m[1]));
        expect(kitty.slice().sort((a, b) => a - b)).toEqual(r.kitty.slice().sort((a, b) => a - b));
        expect(view.round!.result!.kitty.slice().sort((a, b) => a - b)).toEqual(r.kitty.slice().sort((a, b) => a - b));
        expect(kitty).toHaveLength(math.kitty);
        // Sorted as a hand, the trump cards tinted.
        const ctx = { level: r.level, trump: r.trump! };
        expect(kitty).toEqual(sortHand(r.kitty, ctx));
        for (const id of kitty) {
          const tag = element(markup, 'kitty').match(new RegExp(`data-kitty-card="${id}"[^>]*><div class="([^"]*)"`))![1];
          expect(tag.split(' ').includes('t'), `card ${id}`).toBe(groupOf(kindOf(id), ctx) === 'T');
        }
        // …and they fit the result column: 300 px, or 250 beside two columns of players.
        const kittyWidth = Number(openTag(markup, 'kitty').match(/width:(\d+(?:\.\d+)?)px/)![1]);
        expect(kittyWidth).toBeLessThanOrEqual(openTag(markup, 'end-table').includes('data-columns="2"') ? 250 : 300);

        // Every player: side, an attacker's points, level before → after. In
        // one column the side is written out; in two (a big table) the dealer
        // and the friends carry badges and the attackers have points.
        expect(rowOrder(markup)).toHaveLength(players);
        const compact = openTag(markup, 'end-table').includes('data-columns="2"');
        for (let s = 0; s < players; s++) {
          const row = plain(element(markup, `end-row-${s}`));
          expect(row, `seat ${s}`).toContain(s === seat ? en['seat.you'] : `P${s}`);
          const side = s === r.dealer ? 'dealer' : r.friends.includes(s) ? 'friend' : 'attacker';
          expect(openTag(markup, `end-row-${s}`)).toContain(`data-side="${side}"`);
          if (!compact) expect(row).toContain(en[`end.side.${side}`]);
          else if (side === 'dealer') expect(element(markup, `end-row-${s}`)).toContain(`<span class="badge-z" title="${html(en['end.side.dealer'])}">${en['seat.dealer']}</span>`);
          else if (side === 'friend') expect(element(markup, `end-row-${s}`)).toContain(`<span class="badge-f">${en['seat.friend']}</span>`);
          else expect(element(markup, `end-row-${s}`)).not.toMatch(/badge-[zf]/);
          if (!dealerSide(s)) expect(row).toContain(en_('seat.points', { n: r.piles[s] }));
          else expect(row).not.toContain(en_('seat.points', { n: r.piles[s] }));
          const before = r.levels[s];
          const after = res.levelsAfter[s];
          expect(state.players[s].level).toBe(after);
          const levelText = after > before ? en_('end.levelUp', { from: levelLabel(before), to: levelLabel(after) }) : en_('seat.level', { level: levelLabel(after) });
          expect(row.endsWith(levelText), `seat ${s}: ${row}`).toBe(true);
          expect(element(markup, `end-row-${s}`).includes('class="end-lv up"')).toBe(after > before);
        }

        // Next round: who deals, at which level (11.4).
        const next = res.nextDealer;
        const nextText =
          next === seat
            ? en_('end.nextYou', { level: levelLabel(res.levelsAfter[next]) })
            : en_('end.next', { name: `P${next}`, level: levelLabel(res.levelsAfter[next]) });
        expect(plain(element(markup, 'next-dealer'))).toBe(nextText);

        // The host starts the next round and may change the dealing speed.
        if (seat === 0) {
          expect(buttons(markup, 'next-round')).toHaveLength(1);
          expect(isDisabled(buttons(markup, 'next-round')[0])).toBe(false);
          for (const speed of ['fast', 'normal', 'slow', 'verySlow']) expect(buttons(markup, `speed-${speed}`), speed).toHaveLength(1);
        } else {
          expect(buttons(markup, 'next-round')).toHaveLength(0);
          expect(markup).not.toContain('data-action="speed-');
          expect(plain(element(markup, 'end-waiting'))).toBe(en_('end.waiting', { name: 'P0' }));
        }

        // Nothing but the buried cards: no hand, no trick.
        expect(markup).not.toContain('data-card-id=');
        expect(markup).not.toContain('data-trick-card=');
      }
    });
  }

  it('lists the dealer, then the friends, then the attackers by points', () => {
    const state = endedRound(8, 4, 21);
    const r = state.round!;
    const markup = render(createElement(RoundEnd, { conn: connOf(viewFor(state, 3)) }));
    const order = rowOrder(markup);
    const friends = [...r.friends].sort((a, b) => a - b);
    expect(order.slice(0, 1 + friends.length)).toEqual([r.dealer, ...friends]);
    const attackers = order.slice(1 + friends.length);
    for (let i = 1; i < attackers.length; i++) {
      const [a, b] = [attackers[i - 1], attackers[i]];
      expect(r.piles[a] > r.piles[b] || (r.piles[a] === r.piles[b] && a < b), `${a} before ${b}`).toBe(true);
    }
  });

  it('a big table lists the players in two columns; a small one in one', () => {
    for (const [players, decks, seed, columns] of [
      [4, 2, 5, '1'],
      [8, 4, 21, '1'],
      [9, 4, 3, '2'],
      [16, 8, 2, '2'],
    ] as const) {
      const markup = render(createElement(RoundEnd, { conn: connOf(viewFor(endedRound(players, decks, seed), 1)) }));
      expect(openTag(markup, 'end-table'), `${players} players`).toContain(`data-columns="${columns}"`);
    }
  });

  it('speaks Chinese', () => {
    vi.stubGlobal('navigator', { language: 'zh-CN' });
    const state = endedRound(4, 2, 5);
    const r = state.round!;
    const res = r.result!;
    const markup = render(createElement(RoundEnd, { conn: connOf(viewFor(state, 0)) }));
    expect(plain(element(markup, 'end-caught'))).toBe(zh_('end.caught', { n: res.trickPoints }));
    expect(markup).toContain(html(zh['end.nextRound']));
    expect(markup).not.toContain(html(en['end.nextRound']));
    expect(markup).toContain(html(zh['end.kittyCards']));
    expect(plain(element(markup, 'end-headline'))).toMatch(/[你们庄闲]/);
  });

  it('names are text, never HTML', () => {
    let { state, conns } = lobbyOf(['<b>x</b>', 'Bo', 'Cy', 'Di']);
    state = must(act(state, conns[0], { t: 'start' })).state;
    state = playRound(state, conns, seeded(5)).state;
    const markup = render(createElement(RoundEnd, { conn: connOf(viewFor(state, 1)) }));
    expect(markup).toContain('&lt;b&gt;x&lt;/b&gt;');
    expect(markup).not.toContain('<b>x</b>');
  });

  it('the next round button waits while the connection is down', () => {
    const state = endedRound(4, 2, 5);
    const markup = render(createElement(RoundEnd, { conn: connOf(viewFor(state, 0), { status: 'reconnecting' }) }));
    expect(isDisabled(buttons(markup, 'next-round')[0])).toBe(true);
  });

  it('says when the host is offline', () => {
    const state = endedRound(4, 2, 5);
    const online = state.players.slice(1).map((p) => p.id);
    const markup = render(createElement(RoundEnd, { conn: connOf(viewFor(state, 2, online)) }));
    expect(plain(element(markup, 'end-waiting'))).toBe(en_('end.waitingOffline', { name: 'P0' }));
  });

  it('the last trick can be looked at again', () => {
    const markup = render(createElement(RoundEnd, { conn: connOf(viewFor(endedRound(4, 2, 5), 1)) }));
    expect(buttons(markup, 'last-trick')).toHaveLength(1);
    expect(markup).not.toContain('data-testid="last-trick-sheet"'); // closed at first
  });
});

// ---------------------------------------------------------------------------
// Views built by hand, scored by the engine.

const NAMES = ['Wei', 'Lin', 'Jo', 'Mei', 'Dan'];

// Several card texts parsed together, so that repeats get different ids.
function parts(...texts: string[]): CardId[][] {
  const counts = texts.map((t) => (t.trim() === '' ? 0 : t.trim().split(/\s+/).length));
  const ids = c(texts.join(' '));
  let i = 0;
  return counts.map((n) => ids.slice(i, (i += n)));
}

interface EndCase {
  levels: number[];
  dealer: number;
  friends: number[];
  piles: number[];
  kitty: string;
  lead: string; // led to the last trick by `winner`, who won it
  winner: number;
  viewer: number;
  decks?: number;
  host?: number;
  calls?: number; // how many calls the dealer made (default: one per friend, at least one)
}

// A finished round as the viewer sees it. The result comes from the engine.
function endView(o: EndCase): View {
  const n = o.levels.length;
  const math: TableMath = tableMath(n, o.decks ?? 2);
  // Everyone else followed with small spades.
  const leadCount = o.lead.split(' ').length;
  const fill = Array.from({ length: n - 1 }, () => Array.from({ length: leadCount }, () => '3S').join(' '));
  const [kitty, lead, ...rest] = parts(o.kitty, o.lead, ...fill);
  const result = scoreRound({
    math,
    levels: o.levels,
    dealer: o.dealer,
    friends: o.friends,
    piles: o.piles,
    kitty,
    lastTrickWinner: o.winner,
    lastLeadCount: lead.length,
  });
  const plays = [{ seat: o.winner, cards: lead }, ...rest.map((cards, i) => ({ seat: (o.winner + 1 + i) % n, cards }))];
  const callCount = o.calls ?? Math.max(1, o.friends.length);
  const calls: CallView[] = Array.from({ length: callCount }, (_, i) => ({
    kind: parseKind('AH'),
    together: 1,
    occurrence: i + 1,
    dealerHolds: false,
    friend: o.friends[i] ?? null,
  }));
  const over = result.passedA.length > 0;
  const host = o.host ?? 0;
  return {
    build: 'test',
    seq: 40,
    code: '7KQ4',
    phase: over ? 'gameOver' : 'roundEnd',
    you: { id: `p${o.viewer}`, seat: o.viewer, isHost: o.viewer === host },
    hostId: `p${host}`,
    players: o.levels.map((_, i) => ({ id: `p${i}`, name: NAMES[i], level: result.levelsAfter[i], online: true })),
    settings: { decks: 'auto', speed: 'normal' },
    decks: math.decks,
    allowedDecks: allowedDecks(n),
    math,
    canJoin: false,
    claimable: [],
    roundNumber: 7,
    round: {
      phase: 'done',
      level: o.levels[o.dealer],
      levels: o.levels.slice(),
      trump: 'S',
      dealer: o.dealer,
      firstRound: false,
      dealt: math.hand,
      handSizes: o.levels.map(() => 0),
      hand: [],
      kittySize: math.kitty,
      kittyTaken: [],
      buried: [],
      kittyRevealed: [],
      declarations: [],
      passed: o.levels.map(() => false),
      declareEndsAt: null,
      calls,
      friends: o.friends,
      piles: o.piles,
      caught: result.trickPoints,
      turn: null,
      trick: null,
      lastTrick: {
        leadSeat: o.winner,
        units: canonicalSplit(lead, { level: o.levels[o.dealer], trump: 'S' }),
        plays,
        failedThrow: null,
        winning: o.winner,
        points: pointsOf(plays.flatMap((p) => p.cards)),
      },
      tricksPlayed: math.hand,
      result: { ...result, kitty },
    },
    winners: over ? result.passedA.slice() : null,
    notices: [],
  };
}

const markupOf = (view: View): string => render(createElement(view.phase === 'gameOver' ? GameOver : RoundEnd, { conn: connOf(view) }));
const show = (view: View, testId: string): string => plain(element(markupOf(view), testId));
const hint = (h: { key: MsgKey; params?: Record<string, string | number> } | null): string => (h === null ? '' : hintText('en', h));

describe('RoundEnd: the rules\' edge cases (rules 11)', () => {
  // Wei deals at 5, Jo answered the call. Nobody caught anything, and Jo won
  // the last trick: the 25 kitty points do not count (11.1). P = 0: +3 (11.3).
  const holds: EndCase = {
    levels: [5, 3, 9, 2],
    dealer: 0,
    friends: [2],
    piles: [0, 0, 0, 0],
    kitty: '5S 10H KD 3C',
    lead: '8D',
    winner: 2,
    viewer: 2,
  };

  it('nothing caught: the dealer\'s side holds and goes up 3; a friend winning the last trick leaves the kitty out', () => {
    const view = endView(holds);
    expect(view.round!.result).toMatchObject({ attackerPoints: 0, dealerSideWins: true, gain: 3, kittyBonus: 0, kittyPoints: 25 });
    expect(show(view, 'end-headline')).toBe(en['end.hold']);
    expect(show(view, 'end-gain')).toBe(en_('end.up.dealer.other', { n: 3 }));
    expect(show(view, 'end-kitty')).toBe(en_('end.kittyNone', { points: 25 }));
    expect(show(view, 'end-last')).toBe(en_('end.lastTrickDealer', { name: en['seat.you'] }));
    expect(show(view, 'end-total')).toBe(en_('end.totalThey', { p: 0, t: 80 }));
    expect(show(view, 'end-row-0')).toBe(`Wei${en['end.side.dealer']}${en_('end.levelUp', { from: '5', to: '8' })}`);
    expect(show(view, 'end-row-2')).toBe(`${en['seat.you']}${en['end.side.friend']}${en_('end.levelUp', { from: '9', to: 'Q' })}`);
    expect(show(view, 'end-row-1')).toBe(`Lin${en['end.side.attacker']}${en_('seat.points', { n: 0 })}${en_('seat.level', { level: '3' })}`);
    // 11.4: the next winner after the dealer in play order is Jo, at Q.
    expect(show(view, 'next-dealer')).toBe(en_('end.nextYou', { level: 'Q' }));
  });

  it('the same round from an attacker\'s seat: your side loses', () => {
    const view = endView({ ...holds, viewer: 1 });
    expect(show(view, 'end-headline')).toBe(en['end.lose']);
    expect(show(view, 'end-total')).toBe(en_('end.totalYou', { p: 0, t: 80 }));
    expect(show(view, 'end-last')).toBe(en_('end.lastTrickDealer', { name: 'Jo' }));
    expect(show(view, 'next-dealer')).toBe(en_('end.next', { name: 'Jo', level: 'Q' }));
  });

  // Lin deals, Mei is the friend. The attackers caught 70 and Wei won the last
  // trick with a pair: 5 kitty points × 2 = 10, P = 80 = T. The attackers win
  // with floor((80 − 80) / 40) = 0 levels: the deal passes, nobody moves.
  const threshold: EndCase = {
    levels: [4, 6, 7, 3],
    dealer: 1,
    friends: [3],
    piles: [40, 0, 30, 0],
    kitty: '5H 3C 4C 6S',
    lead: '9C 9C',
    winner: 0,
    viewer: 0,
  };

  it('the threshold reached without a level: the attackers take the deal and nobody goes up', () => {
    const view = endView(threshold);
    expect(view.round!.result).toMatchObject({ attackerPoints: 80, dealerSideWins: false, gain: 0, kittyBonus: 10, nextDealer: 2 });
    expect(show(view, 'end-headline')).toBe(en['end.takeOver']);
    expect(show(view, 'end-gain')).toBe(en['end.up.none']);
    expect(show(view, 'end-caught')).toBe(en_('end.caught', { n: 70 }));
    expect(show(view, 'end-kitty')).toBe(en_('end.kitty', { points: 5, multiplier: 2, bonus: 10 }));
    expect(show(view, 'end-last')).toBe(en_('end.lastTrick', { name: en['seat.you'], play: en['end.play.pair'] }));
    expect(show(view, 'end-total')).toBe(en_('end.totalYou', { p: 80, t: 80 }));
    const markup = markupOf(view);
    for (let s = 0; s < 4; s++) expect(element(markup, `end-row-${s}`)).not.toContain('class="end-lv up"');
    expect(show(view, 'end-row-2')).toBe(`Jo${en['end.side.attacker']}${en_('seat.points', { n: 30 })}${en_('seat.level', { level: '7' })}`);
    expect(show(view, 'next-dealer')).toBe(en_('end.next', { name: 'Jo', level: '7' }));
    expect(show(endView({ ...threshold, viewer: 1 }), 'end-headline')).toBe(en['end.lose']);
    expect(show(endView({ ...threshold, viewer: 3 }), 'end-headline')).toBe(en['end.lose']);
  });

  it('a dealer whose call was never answered plays alone, wins alone and deals again (10.2, 11.4)', () => {
    const alone: EndCase = { levels: [2, 2, 2, 2], dealer: 3, friends: [], piles: [10, 20, 5, 0], kitty: '3H 4H 6C 7C', lead: 'AS', winner: 3, viewer: 3 };
    const view = endView(alone);
    expect(view.round!.result).toMatchObject({ attackerPoints: 35, dealerSideWins: true, gain: 2, winningSeats: [3], nextDealer: 3 });
    expect(show(view, 'end-headline')).toBe(en['end.hold']);
    expect(show(view, 'end-gain')).toBe(en_('end.up.dealer.other', { n: 2 }));
    expect(show(view, 'next-dealer')).toBe(en_('end.nextYou', { level: '4' }));
    expect(show(endView({ ...alone, viewer: 0 }), 'next-dealer')).toBe(en_('end.next', { name: 'Mei', level: '4' }));
    expect(show(view, 'end-row-3')).toBe(`${en['seat.you']}${en['end.side.dealer']}${en_('end.levelUp', { from: '2', to: '4' })}`);
  });

  it('one level is "level", more are "levels"', () => {
    // P = 50: S ≤ P < T, the dealer's side goes up 1.
    const one = endView({ levels: [2, 2, 2, 2], dealer: 0, friends: [1], piles: [0, 0, 30, 20], kitty: '3H 4H 6C 7C', lead: 'AS', winner: 0, viewer: 0 });
    expect(show(one, 'end-gain')).toBe(en_('end.up.dealer.one', { n: 1 }));
    // P = 170: the attackers go up floor(90 / 40) = 2.
    const two = endView({ levels: [2, 2, 2, 2], dealer: 0, friends: [1], piles: [0, 0, 100, 70], kitty: '3H 4H 6C 7C', lead: 'AS', winner: 2, viewer: 2 });
    expect(show(two, 'end-gain')).toBe(en_('end.up.attackers.other', { n: 2 }));
    // P = 120: the attackers go up 1.
    const up1 = endView({ levels: [2, 2, 2, 2], dealer: 0, friends: [1], piles: [0, 0, 60, 60], kitty: '3H 4H 6C 7C', lead: 'AS', winner: 2, viewer: 2 });
    expect(show(up1, 'end-gain')).toBe(en_('end.up.attackers.one', { n: 1 }));
  });

  it('the kitty is multiplied by the cards led to the last trick: a tractor ×4, a throw ×3, three of a kind ×3 (11.1)', () => {
    const base: EndCase = { levels: [2, 2, 2, 2], dealer: 0, friends: [1], piles: [0, 0, 10, 0], kitty: '10S KS 3D 4D', lead: '', winner: 2, viewer: 3 };
    const tractor = endView({ ...base, lead: '5H 5H 6H 6H' });
    expect(show(tractor, 'end-kitty')).toBe(en_('end.kitty', { points: 20, multiplier: 4, bonus: 80 }));
    expect(show(tractor, 'end-last')).toBe(en_('end.lastTrick', { name: 'Jo', play: en_('end.play.tractor', { n: 4 }) }));
    expect(show(tractor, 'end-total')).toBe(en_('end.totalYou', { p: 90, t: 80 }));
    const thrown = endView({ ...base, lead: 'AH KH KH' });
    expect(show(thrown, 'end-kitty')).toBe(en_('end.kitty', { points: 20, multiplier: 3, bonus: 60 }));
    expect(show(thrown, 'end-last')).toBe(en_('end.lastTrick', { name: 'Jo', play: en_('end.play.throw', { n: 3 }) }));
    const single = endView({ ...base, lead: 'QC' });
    expect(show(single, 'end-last')).toBe(en_('end.lastTrick', { name: 'Jo', play: en['end.play.single'] }));
    // Three decks: three identical cards.
    const triple = endView({ ...base, levels: [2, 2, 2, 2, 2], piles: [0, 0, 10, 0, 0], decks: 3, lead: '7C 7C 7C' });
    expect(show(triple, 'end-kitty')).toBe(en_('end.kitty', { points: 20, multiplier: 3, bonus: 60 }));
    expect(show(triple, 'end-last')).toBe(en_('end.lastTrick', { name: 'Jo', play: en_('end.play.set', { n: 3 }) }));
  });

  it('a friend\'s thrown-out points are not shown; an attacker with nothing shows 0 pts (10.3)', () => {
    const view = endView({ ...threshold, viewer: 2 });
    expect(show(view, 'end-row-3')).toBe(`Mei${en['end.side.friend']}${en_('seat.level', { level: '3' })}`);
    expect(show(endView(holds), 'end-row-3')).toContain(en_('seat.points', { n: 0 }));
  });

  it('the pure helpers agree with the screen', () => {
    const view = endView(threshold);
    expect(headlineKey(view)).toBe('end.takeOver');
    expect(hint(gainHint(view.round!.result!))).toBe(en['end.up.none']);
    expect(hint(kittyHint(view))).toBe(en_('end.kitty', { points: 5, multiplier: 2, bonus: 10 }));
    expect(hint(lastTrickHint(view))).toBe(en_('end.lastTrick', { name: en['seat.you'], play: en['end.play.pair'] }));
    expect(hint(totalHint(view))).toBe(en_('end.totalYou', { p: 80, t: 80 }));
    expect(hint(nextDealerHint(view))).toBe(en_('end.next', { name: 'Jo', level: '7' }));
    const rows = summaryRows(view);
    expect(rows.map((r) => r.seat)).toEqual([1, 3, 0, 2]);
    expect(rows.find((r) => r.seat === 0)).toMatchObject({ side: 'attacker', points: 40, before: 4, after: 4, gain: 0, passedA: false, you: true });
    expect(rows.find((r) => r.seat === 3)).toMatchObject({ side: 'friend', points: null });
    // Without a seat the headline is neutral.
    expect(headlineKey({ ...view, you: null })).toBe('end.attackersTakeOver');
    expect(headlineKey({ ...endView(holds), you: null })).toBe('end.dealerHolds');
  });
});

describe('the round end layout at the phone size', () => {
  it('the players\' table: one column of 33 px rows while they fit, then shorter rows, then two columns', () => {
    expect(tableLayout(4, 212)).toEqual({ columns: 1, rowHeight: 33 });
    expect(tableLayout(6, 212)).toEqual({ columns: 1, rowHeight: 33 });
    expect(tableLayout(7, 212)).toEqual({ columns: 1, rowHeight: 30 });
    expect(tableLayout(8, 212)).toEqual({ columns: 1, rowHeight: 26 });
    expect(tableLayout(9, 212)).toEqual({ columns: 2, rowHeight: 33 });
    expect(tableLayout(16, 212)).toEqual({ columns: 2, rowHeight: 26 });
    // A laptop has room for everyone in one column.
    expect(tableLayout(16, 600)).toEqual({ columns: 1, rowHeight: 33 });
  });

  it('the room for the rows is what the bar, the footer and the paddings leave', () => {
    expect(END_BAR_HEIGHT).toBe(32);
    expect(END_FOOT_HEIGHT).toBe(46);
    expect(tableRoom(320)).toBe(212);
  });

  it('the kitty: one row with gaps, one overlapping row, or two rows of smaller cards', () => {
    expect(kittyLayout(6, 300)).toEqual({ rows: 1, perRow: 6, step: 34, size: 'mc' });
    const fourteen = kittyLayout(14, 300);
    expect(fourteen).toMatchObject({ rows: 1, perRow: 14, size: 'mc' });
    expect(fourteen.step).toBeCloseTo(270 / 13);
    const big = kittyLayout(25, 250);
    expect(big).toMatchObject({ rows: 2, perRow: 13, size: 'xs' });
    expect(12 * big.step + 24).toBeLessThanOrEqual(250);
  });

  it('every table the lobby allows fits at 667 × 320: the rows in their room, the kitty in its column', () => {
    for (let n = 4; n <= 16; n++) {
      for (const d of allowedDecks(n)) {
        const math = tableMath(n, d);
        const layout = tableLayout(n, tableRoom(320));
        const perColumn = Math.ceil(n / layout.columns);
        expect(perColumn * layout.rowHeight, `${n} × ${d}`).toBeLessThanOrEqual(tableRoom(320));
        expect(layout.rowHeight).toBeGreaterThanOrEqual(22);
        const width = layout.columns === 2 ? 250 : 300;
        const k = kittyLayout(math.kitty, width);
        const cardWidth = k.size === 'mc' ? 30 : 24;
        expect((k.perRow - 1) * k.step + cardWidth, `${n} × ${d}: kitty ${math.kitty}`).toBeLessThanOrEqual(width + 0.001);
        expect(k.step, `${n} × ${d}: kitty ${math.kitty}`).toBeGreaterThanOrEqual(14);
        expect(k.rows * k.perRow).toBeGreaterThanOrEqual(math.kitty);
      }
    }
  });
});

// ---------------------------------------------------------------------------
// Game over.

// A real game: the first round is played, then everyone is put at A (as the
// room tests do) and rounds are played until somebody passes A.
function finishedGame(names: string[], seed: number): RoomState {
  let { state: s, conns } = lobbyOf(names);
  s = must(act(s, conns[0], { t: 'settings', speed: 'fast' })).state;
  s = must(applyIntent(s, conns[0], { t: 'start' }, env(T0, [], seed))).state;
  const r = seeded(seed);
  let driven = playRound(s, conns, r);
  s = driven.state;
  for (let round = 2; s.phase === 'roundEnd'; round++) {
    if (round > 40) throw new Error('nobody passed A');
    s = { ...s, players: s.players.map((p) => ({ ...p, level: 14 })) };
    s = must(applyIntent(s, conns[0], { t: 'nextRound' }, env(driven.now + 1000, [], seed + round))).state;
    driven = playRound(s, conns, r);
    s = driven.state;
  }
  return s;
}

describe('GameOver, for every seat of a real game', () => {
  const names = ['Ann', 'Bo', 'Cy', 'Di', 'Ed'];
  const state = finishedGame(names, 9);
  const winners = state.winners!;

  it('the game is over: somebody passed A', () => {
    expect(state.phase).toBe('gameOver');
    expect(winners.length).toBeGreaterThan(0);
    expect(state.round!.result!.passedA).toEqual(winners);
  });

  for (let seat = 0; seat < names.length; seat++) {
    it(`seat ${seat + 1}: the winners by name, everyone's final level, the last round below, New game for the host`, () => {
      const view = viewFor(state, seat);
      const markup = render(createElement(GameOver, { conn: connOf(view) }));
      expect(markup).toContain('data-testid="phase-gameOver"');
      const t = (key: MsgKey, params?: MsgParams) => translate('en', key, params);
      expect(plain(element(markup, 'over-headline'))).toBe(winnersText(view, t));
      const others = winners.filter((s) => s !== seat).map((s) => names[s]);
      const expected = winners.includes(seat)
        ? others.length === 0
          ? en['over.youWin']
          : en_('over.youShare', { names: joinNames(others, t) })
        : winners.length === 1
          ? en_('over.winOne', { name: names[winners[0]] })
          : en_('over.winMany', { names: joinNames(others, t) });
      expect(winnersText(view, t)).toBe(expected);
      expect(plain(element(markup, 'over-passed'))).toBe(en_('over.passed', { n: state.roundNumber }));

      // Everyone's final level; the winners marked.
      for (let s = 0; s < names.length; s++) {
        const chip = element(markup, `final-${s}`);
        expect(plain(chip), `seat ${s}`).toContain(s === seat ? en['seat.you'] : names[s]);
        expect(plain(chip)).toContain(en_('seat.level', { level: levelLabel(state.players[s].level) }));
        expect(plain(chip).includes(en['over.won'])).toBe(winners.includes(s));
      }

      // The last round's summary, below.
      const summary = element(markup, 'end-summary');
      expect(summary).not.toBe('');
      expect(markup.indexOf('data-testid="end-summary"')).toBeGreaterThan(markup.indexOf('data-testid="final-levels"'));
      expect(plain(element(summary, 'end-caught'))).toBe(en_('end.caught', { n: state.round!.result!.trickPoints }));
      // A winner's row: the level they held when the round began, and "passed A".
      for (const w of winners) expect(plain(element(summary, `end-row-${w}`))).toContain(en_('end.passedA', { from: levelLabel(state.round!.levels[w]) }));

      // New game for the host only.
      if (seat === 0) {
        expect(buttons(markup, 'new-game')).toHaveLength(1);
        expect(isDisabled(buttons(markup, 'new-game')[0])).toBe(false);
      } else {
        expect(buttons(markup, 'new-game')).toHaveLength(0);
        expect(plain(element(markup, 'over-waiting'))).toBe(en_('over.waiting', { name: 'Ann' }));
      }
      // The game is over: no next round, no speed control, no cards but the kitty.
      expect(buttons(markup, 'next-round')).toHaveLength(0);
      expect(markup).not.toContain('data-action="speed-');
      expect(markup).not.toContain('data-card-id=');
    });
  }
});

describe('GameOver: passing A (rules 4 and 12)', () => {
  // Wei (dealer, at A) and Mei (the friend, at Q) hold with nothing caught:
  // +3 takes both past A, and they share the win.
  const shared: EndCase = { levels: [14, 13, 9, 12], dealer: 0, friends: [3], piles: [0, 0, 0, 0], kitty: '3H 4H 6C 7C', lead: 'AS', winner: 0, viewer: 1 };

  it('several players passing A share the win', () => {
    const view = endView(shared);
    expect(view.phase).toBe('gameOver');
    expect(view.winners).toEqual([0, 3]);
    expect(show(view, 'over-headline')).toBe(en_('over.winMany', { names: 'Wei and Mei' }));
    expect(show(endView({ ...shared, viewer: 0 }), 'over-headline')).toBe(en_('over.youShare', { names: 'Mei' }));
    expect(show(endView({ ...shared, viewer: 3 }), 'over-headline')).toBe(en_('over.youShare', { names: 'Wei' }));
  });

  it('the winners come first, then the highest levels; a level past A shows as A', () => {
    const view = endView(shared);
    expect(finalStandings(view).map((r) => r.seat)).toEqual([0, 3, 1, 2]);
    expect(finalStandings(view).map((r) => r.level)).toEqual([14, 14, 13, 9]);
    const markup = markupOf(view);
    const order = [...markup.matchAll(/data-testid="final-(\d+)"/g)].map((m) => Number(m[1]));
    expect(order).toEqual([0, 3, 1, 2]);
    expect(plain(element(markup, 'final-0'))).toBe(`Wei${en_('seat.level', { level: 'A' })}${en['over.won']}`);
    expect(plain(element(markup, 'final-1'))).toBe(`${en['seat.you']}${en_('seat.level', { level: 'K' })}`);
  });

  // Plan Task 20b part C: the view carries the levels at the start of the round.
  it('in the last round\'s table a player past A shows the level they held and "passed A"; the others before → after', () => {
    const markup = markupOf(endView(shared));
    const summary = element(markup, 'end-summary');
    expect(plain(element(summary, 'end-row-0'))).toBe(`Wei${en['end.side.dealer']}${en_('end.passedA', { from: 'A' })}`);
    expect(plain(element(summary, 'end-row-3'))).toBe(`Mei${en['end.side.friend']}${en_('end.passedA', { from: 'Q' })}`);
    expect(plain(element(summary, 'end-row-2'))).toBe(`Jo${en['end.side.attacker']}${en_('seat.points', { n: 0 })}${en_('seat.level', { level: '9' })}`);
    expect(element(summary, 'end-row-3')).toContain('class="end-lv up"');
    const rows = summaryRows(endView(shared));
    expect(rows.find((r) => r.seat === 0)).toMatchObject({ passedA: true, before: 14, after: 14, gain: 3 });
    expect(rows.find((r) => r.seat === 3)).toMatchObject({ passedA: true, before: 12, after: 14, gain: 3 });
    expect(rows.find((r) => r.seat === 1)).toMatchObject({ passedA: false, before: 13, after: 13, gain: 0 });
  });

  it('the levels before come from the view, not from the levels after less the gain', () => {
    // Wei at J and Lin at K win with nothing caught: +3. Lin passes A from K;
    // Wei goes J → A without passing it.
    const view = endView({ levels: [11, 13, 4, 6], dealer: 0, friends: [1], piles: [0, 0, 0, 0], kitty: '3H 4H 6C 7C', lead: 'AS', winner: 0, viewer: 2 });
    expect(view.round!.levels).toEqual([11, 13, 4, 6]);
    expect(view.round!.result!.passedA).toEqual([1]);
    expect(show(view, 'end-row-0')).toBe(`Wei${en['end.side.dealer']}${en_('end.levelUp', { from: 'J', to: 'A' })}`);
    expect(show(view, 'end-row-1')).toBe(`Lin${en['end.side.friend']}${en_('end.passedA', { from: 'K' })}`);
    // In Chinese too.
    vi.stubGlobal('navigator', { language: 'zh-CN' });
    expect(show(view, 'end-row-1')).toBe(`Lin${zh['end.side.friend']}${zh_('end.passedA', { from: 'K' })}`);
  });

  it('one winner', () => {
    const one: EndCase = { levels: [14, 2, 2, 2], dealer: 0, friends: [1], piles: [0, 0, 0, 0], kitty: '3H 4H 6C 7C', lead: 'AS', winner: 0, viewer: 2 };
    expect(show(endView(one), 'over-headline')).toBe(en_('over.winOne', { name: 'Wei' }));
    expect(show(endView({ ...one, viewer: 0 }), 'over-headline')).toBe(en['over.youWin']);
    // Lin went from 2 to 5 without passing A: no win for Lin.
    expect(endView(one).winners).toEqual([0]);
    expect(show(endView(one), 'final-1')).toBe(`Lin${en_('seat.level', { level: '5' })}`);
  });

  it('attackers can pass A too, whatever side they were on (rules 12)', () => {
    // P = 200 + 0: the attackers (Jo at K, Mei at 9) go up floor(120 / 40) = 3: Jo passes A.
    const attackers: EndCase = { levels: [5, 5, 13, 9], dealer: 0, friends: [1], piles: [0, 0, 120, 80], kitty: '3H 4H 6C 7C', lead: 'AS', winner: 2, viewer: 3 };
    const view = endView(attackers);
    expect(view.winners).toEqual([2]);
    expect(show(view, 'over-headline')).toBe(en_('over.winOne', { name: 'Jo' }));
    expect(plain(element(element(markupOf(view), 'end-summary'), 'end-row-3'))).toContain(en_('end.levelUp', { from: '9', to: 'Q' }));
  });

  it('names join with commas and "and", or 、 and 和 in Chinese', () => {
    const t = (key: MsgKey, params?: MsgParams) => translate('en', key, params);
    const tz = (key: MsgKey, params?: MsgParams) => translate('zh', key, params);
    expect(joinNames(['Ann'], t)).toBe('Ann');
    expect(joinNames(['Ann', 'Bo'], t)).toBe('Ann and Bo');
    expect(joinNames(['Ann', 'Bo', 'Cy'], t)).toBe('Ann, Bo and Cy');
    expect(joinNames(['Ann', 'Bo', 'Cy'], tz)).toBe('Ann、Bo和Cy');
  });

  it('New game is the host\'s; the others wait, and are told when the host is offline', () => {
    const view = endView({ ...shared, viewer: 0, host: 0 });
    expect(buttons(markupOf(view), 'new-game')).toHaveLength(1);
    const guest = endView({ ...shared, viewer: 2, host: 0 });
    expect(show(guest, 'over-waiting')).toBe(en_('over.waiting', { name: 'Wei' }));
    const offline: View = { ...guest, players: guest.players.map((p, i) => (i === 0 ? { ...p, online: false } : p)) };
    expect(show(offline, 'over-waiting')).toBe(en_('over.waitingOffline', { name: 'Wei' }));
  });

  it('speaks Chinese', () => {
    vi.stubGlobal('navigator', { language: 'zh-CN' });
    const markup = markupOf(endView({ ...shared, viewer: 0 }));
    expect(plain(element(markup, 'over-headline'))).toBe(zh_('over.youShare', { names: 'Mei' }));
    expect(markup).toContain(html(zh['over.newGame']));
    expect(markup).not.toContain(html(en['over.newGame']));
  });
});

// Plan Task 22c (final review copy-5): the viewer among several winners. The
// other winners are joined as a list, so the sentence never reads "You and Bo
// and Cy".
describe('GameOver: the viewer shares the win', () => {
  const NAMES = ['Ann', 'Bo', 'Cy', 'Di', 'Ed', 'Flo'];
  const over = (winners: number[], me: number): View => ({
    build: 'test',
    seq: 5,
    code: '7KQ4',
    phase: 'gameOver',
    you: { id: `p${me}`, seat: me, isHost: me === 0 },
    hostId: 'p0',
    players: NAMES.map((name, i) => ({ id: `p${i}`, name, level: 14, online: true })),
    settings: { decks: 'auto', speed: 'normal' },
    decks: 3,
    allowedDecks: [3],
    math: tableMath(6, 3),
    canJoin: false,
    claimable: [],
    roundNumber: 9,
    round: null,
    winners,
    notices: [],
  });

  it('the viewer and two others: "You share the win with Bo and Cy!"', () => {
    expect(winnersText(over([0, 1, 2], 0), en_)).toBe('You share the win with Bo and Cy!');
    expect(winnersText(over([0, 1, 2], 0), zh_)).toBe('你赢了！一起赢的还有Bo和Cy。');
  });

  it('the viewer and one other, or three others', () => {
    expect(winnersText(over([0, 3], 0), en_)).toBe('You share the win with Di!');
    expect(winnersText(over([0, 3], 0), zh_)).toBe('你赢了！一起赢的还有Di。');
    expect(winnersText(over([0, 1, 2, 3], 0), en_)).toBe('You share the win with Bo, Cy and Di!');
    expect(winnersText(over([0, 1, 2, 3], 0), zh_)).toBe('你赢了！一起赢的还有Bo、Cy和Di。');
  });

  it('the viewer in the middle of the winners: the others keep their seat order', () => {
    expect(winnersText(over([1, 2, 4], 2), en_)).toBe('You share the win with Bo and Ed!');
  });

  it('a viewer who did not win, and a viewer who won alone, read as before', () => {
    expect(winnersText(over([1, 2, 3], 0), en_)).toBe('Bo, Cy and Di share the win!');
    expect(winnersText(over([4], 0), en_)).toBe('Ed wins the game!');
    expect(winnersText(over([0], 0), en_)).toBe('You win the game!');
  });
});

// ---------------------------------------------------------------------------
// The room page picks these screens.

describe('RoomContent at the end of a round and of the game', () => {
  it('shows the round end in roundEnd and the final screen in gameOver', () => {
    const roundEnd = endView({ levels: [5, 3, 9, 2], dealer: 0, friends: [2], piles: [0, 0, 0, 0], kitty: '5S 10H KD 3C', lead: '8D', winner: 2, viewer: 1 });
    const a = render(createElement(RoomContent, { code: '7KQ4', conn: connOf(roundEnd) }));
    expect(a).toContain('data-testid="phase-roundEnd"');
    expect(a).not.toContain('data-testid="phase-gameOver"');
    const over = endView({ levels: [14, 2, 2, 2], dealer: 0, friends: [1], piles: [0, 0, 0, 0], kitty: '3H 4H 6C 7C', lead: 'AS', winner: 0, viewer: 1 });
    const b = render(createElement(RoomContent, { code: '7KQ4', conn: connOf(over) }));
    expect(b).toContain('data-testid="phase-gameOver"');
  });

  it('a banner says so while the connection is being re-established, on every screen', () => {
    const roundEnd = endView({ levels: [5, 3, 9, 2], dealer: 0, friends: [2], piles: [0, 0, 0, 0], kitty: '5S 10H KD 3C', lead: '8D', winner: 2, viewer: 1 });
    const down = render(createElement(RoomContent, { code: '7KQ4', conn: connOf(roundEnd, { status: 'reconnecting' }) }));
    expect(plain(element(down, 'offline-banner'))).toBe(en['offline.banner']);
    const up = render(createElement(RoomContent, { code: '7KQ4', conn: connOf(roundEnd) }));
    expect(up).not.toContain('data-testid="offline-banner"');
    const joining = render(createElement(RoomContent, { code: '7KQ4', conn: connOf({ ...roundEnd, you: null }, { status: 'reconnecting' }) }));
    expect(joining).toContain('data-testid="offline-banner"');
  });
});

// ---------------------------------------------------------------------------
// Review probes (Task 20, review round 1).

describe('review probes', () => {
  // The kitty tint and the bar's badge follow the round's own card order (rules 7.1).
  function withTrump(view: View, trump: 'NT' | 'S' | 'H' | 'C' | 'D'): View {
    return { ...view, round: { ...view.round!, trump } };
  }

  it('a no-trump round: the badge says no trump; every level card and joker in the kitty is tinted, nothing else', () => {
    const base = endView({ levels: [7, 3, 4, 5], dealer: 0, friends: [1], piles: [0, 0, 10, 0], kitty: '7H 7C SJ 3D', lead: 'AS', winner: 0, viewer: 2 });
    const view = withTrump(base, 'NT');
    const markup = markupOf(view);
    expect(plain(element(markup, 'trump-badge'))).toBe(`${en['table.trump']}7 ${en['table.noTrump']}`);
    const ctx = { level: 7, trump: 'NT' as const };
    const kitty = [...element(markup, 'kitty').matchAll(/data-kitty-card="(\d+)"/g)].map((m) => Number(m[1]));
    expect(kitty).toEqual(sortHand(view.round!.result!.kitty, ctx));
    const tinted = (id: number) => element(markup, 'kitty').match(new RegExp(`data-kitty-card="${id}"[^>]*><div class="([^"]*)"`))![1].split(' ').includes('t');
    const byText = (text: string) => kitty.filter((id) => kindOf(id) === parseKind(text));
    for (const id of [...byText('7H'), ...byText('7C'), ...byText('SJ')]) expect(tinted(id), `card ${id}`).toBe(true);
    for (const id of byText('3D')) expect(tinted(id)).toBe(false);
  });

  it('level rank 2: the off-suit 2s in the kitty are trump, and so is the trump suit', () => {
    const base = endView({ levels: [2, 2, 2, 2], dealer: 0, friends: [1], piles: [0, 0, 10, 0], kitty: '2S 2D 3H 4C', lead: 'AS', winner: 0, viewer: 2 });
    const view = withTrump(base, 'H');
    const markup = markupOf(view);
    expect(plain(element(markup, 'trump-badge'))).toBe(`${en['table.trump']}2♥︎`);
    const kitty = [...element(markup, 'kitty').matchAll(/data-kitty-card="(\d+)"/g)].map((m) => Number(m[1]));
    const tinted = (id: number) => element(markup, 'kitty').match(new RegExp(`data-kitty-card="${id}"[^>]*><div class="([^"]*)"`))![1].split(' ').includes('t');
    for (const id of kitty) expect(tinted(id), `card ${id}`).toBe(kindOf(id) !== parseKind('4C'));
  });

  it('a dealer at K who goes up 1 reaches A without passing it, and deals again at A (rules 4, 11.4)', () => {
    const view = endView({ levels: [13, 2, 2, 2], dealer: 0, friends: [], calls: 1, piles: [0, 30, 20, 0], kitty: '3H 4H 6C 7C', lead: 'AS', winner: 0, viewer: 0 });
    expect(view.phase).toBe('roundEnd');
    expect(view.round!.result).toMatchObject({ attackerPoints: 50, dealerSideWins: true, gain: 1, passedA: [], nextDealer: 0 });
    const markup = markupOf(view);
    expect(plain(element(markup, 'end-row-0'))).toBe(`${en['seat.you']}${en['end.side.dealer']}${en_('end.levelUp', { from: 'K', to: 'A' })}`);
    expect(element(markup, 'end-row-0')).toContain('class="end-lv up"');
    expect(plain(element(markup, 'next-dealer'))).toBe(en_('end.nextYou', { level: 'A' }));
  });

  it('the next dealer wraps from the last seat to the first (rules 5.4, 11.4)', () => {
    // Mei (seat 3) deals at 8 with Lin; Wei and Jo catch 120: the attackers go
    // up 1, and the first winner after seat 3 is seat 0.
    const view = endView({ levels: [5, 6, 7, 8], dealer: 3, friends: [1], piles: [70, 0, 50, 0], kitty: '3H 4H 6C 7C', lead: 'AS', winner: 3, viewer: 2 });
    expect(view.round!.result).toMatchObject({ attackerPoints: 120, dealerSideWins: false, gain: 1, nextDealer: 0 });
    expect(show(view, 'next-dealer')).toBe(en_('end.next', { name: 'Wei', level: '6' }));
    expect(show(view, 'end-headline')).toBe(en['end.takeOver']);
    expect(show(view, 'end-row-0')).toBe(`Wei${en['end.side.attacker']}${en_('seat.points', { n: 70 })}${en_('end.levelUp', { from: '5', to: '6' })}`);
    expect(show(view, 'end-row-3')).toBe(`Mei${en['end.side.dealer']}${en_('seat.level', { level: '8' })}`);
  });

  it('three decks: a triple tractor in the last trick multiplies the kitty by 6 (rules 8, 11.1)', () => {
    const view = endView({
      levels: [2, 2, 2, 2, 2],
      dealer: 0,
      friends: [1],
      piles: [0, 0, 10, 0, 0],
      decks: 3,
      kitty: '10S KS 3D 4D 6C 7C 8C 9C',
      lead: '5H 5H 5H 6H 6H 6H',
      winner: 2,
      viewer: 4,
    });
    expect(view.round!.result).toMatchObject({ kittyPoints: 20, multiplier: 6, kittyBonus: 120, attackerPoints: 130 });
    expect(show(view, 'end-kitty')).toBe(en_('end.kitty', { points: 20, multiplier: 6, bonus: 120 }));
    expect(show(view, 'end-last')).toBe(en_('end.lastTrick', { name: 'Jo', play: en_('end.play.tractor', { n: 6 }) }));
    expect(show(view, 'end-total')).toBe(en_('end.totalYou', { p: 130, t: 120 }));
  });

  it('four decks: four of a kind in the last trick is ×4 and says so', () => {
    const view = endView({
      levels: [2, 2, 2, 2, 2],
      dealer: 0,
      friends: [1],
      piles: [0, 0, 10, 0, 0],
      decks: 4,
      kitty: '5S 3D 4D 6C 7C 8C',
      lead: 'QC QC QC QC',
      winner: 3,
      viewer: 3,
    });
    expect(view.round!.result).toMatchObject({ multiplier: 4, kittyBonus: 20 });
    expect(show(view, 'end-last')).toBe(en_('end.lastTrick', { name: en['seat.you'], play: en_('end.play.set', { n: 4 }) }));
  });

  it('attackers tied on points are listed in seat order', () => {
    const view = endView({ levels: [2, 2, 2, 2, 2], dealer: 2, friends: [4], piles: [20, 30, 0, 20, 0], kitty: '3H 4H 6C 7C 8C', lead: 'AS', winner: 2, viewer: 0 });
    expect(rowOrder(markupOf(view))).toEqual([2, 4, 1, 0, 3]);
  });

  it('the total and threshold use the locked deck count, not the lobby setting', () => {
    const state = endedRound(5, 3, 8);
    const view = viewFor(state, 1);
    expect(view.math!.threshold).toBe(120);
    expect(plain(element(markupOf(view), 'end-total'))).toContain('120');
  });
});

// Review round 1 of plan Task 22c: the viewer sharing the win with many, or
// seated last among the winners (rules 12).
describe('review probes', () => {
  const NAMES = ['Ann', 'Bo', 'Cy', 'Di', 'Ed', 'Flo'];
  const over = (winners: number[], me: number): View => ({
    build: 'test',
    seq: 5,
    code: '7KQ4',
    phase: 'gameOver',
    you: { id: `p${me}`, seat: me, isHost: me === 0 },
    hostId: 'p0',
    players: NAMES.map((name, i) => ({ id: `p${i}`, name, level: 14, online: true })),
    settings: { decks: 'auto', speed: 'normal' },
    decks: 3,
    allowedDecks: [3],
    math: tableMath(6, 3),
    canJoin: false,
    claimable: [],
    roundNumber: 9,
    round: null,
    winners,
    notices: [],
  });

  it('everyone wins, seen from seat 4', () => {
    expect(winnersText(over([0, 1, 2, 3, 4, 5], 4), en_)).toBe('You share the win with Ann, Bo, Cy, Di and Flo!');
    expect(winnersText(over([0, 1, 2, 3, 4, 5], 4), zh_)).toBe('你赢了！一起赢的还有Ann、Bo、Cy、Di和Flo。');
  });

  it('the viewer seated last among the winners', () => {
    expect(winnersText(over([1, 5], 5), en_)).toBe('You share the win with Bo!');
    expect(winnersText(over([1, 5], 5), zh_)).toBe('你赢了！一起赢的还有Bo。');
  });
});
