// The lobby (design 5.2), rendered to static markup in plain Node from real
// views: rooms built with the room state machine and seen through buildView.
// Clicks and drags are covered by the pure helpers in src/client/lib/reorder.ts
// and by the browser check; here we check what each viewer is shown and which
// controls they get.

import { createElement } from 'react';
import type { ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import en from '../../src/client/i18n/en';
import zh from '../../src/client/i18n/zh';
import { I18nProvider } from '../../src/client/i18n/index';
import type { RoomConn } from '../../src/client/net/connection';
import { Lobby, inviteLink, listEdges } from '../../src/client/screens/Lobby';
import { RoomContent } from '../../src/client/screens/Room';
import { allowedDecks } from '../../src/engine/table';
import type { Intent, View } from '../../src/room/types';
import { buildView } from '../../src/room/view';
import { act, lobbyOf, must, tokenOf } from '../room/helpers';

afterEach(() => {
  vi.unstubAllGlobals();
});

function render(node: ReactNode): string {
  return renderToStaticMarkup(createElement(I18nProvider, null, node));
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

// The opening tag of the one button with this data-action, or null.
function button(markup: string, action: string): string | null {
  const tags = [...markup.matchAll(/<button\b[^>]*>/g)].map((m) => m[0]).filter((tag) => tag.includes(`data-action="${action}"`));
  if (tags.length > 1) throw new Error(`${tags.length} buttons with data-action="${action}"`);
  return tags[0] ?? null;
}

const isDisabled = (tag: string | null): boolean => tag !== null && /\sdisabled=""/.test(tag);
const isPressed = (tag: string | null): boolean => tag !== null && tag.includes('aria-pressed="true"');

// A room with these players (the first is host), after the host's intents,
// seen by `viewer`. Everyone is online unless listed in `offline`.
function lobbyView(
  names: readonly string[],
  options: { viewer?: string; offline?: readonly string[]; host?: Intent[] } = {},
): View {
  const { state: seated, conns } = lobbyOf(names);
  let state = seated;
  for (const intent of options.host ?? []) state = must(act(state, conns[0], intent)).state;
  const idOf = (name: string): string => {
    const p = state.players.find((x) => x.name === name);
    if (!p) throw new Error(`no player ${name}`);
    return p.id;
  };
  const offline = new Set((options.offline ?? []).map(idOf));
  const online = new Set(state.players.map((p) => p.id).filter((id) => !offline.has(id)));
  return buildView(state, idOf(options.viewer ?? names[0]), online, 'test');
}

function connOf(view: View, extra: Partial<RoomConn> = {}): RoomConn {
  return { status: 'open', view, lastError: null, events: [], send: vi.fn(), clearError: vi.fn(), ...extra };
}

const lobby = (view: View, extra: Partial<RoomConn> = {}): string => render(createElement(Lobby, { conn: connOf(view, extra) }));

const SIX = ['Wei', 'Dan', 'Mei', 'Lin', 'Jo', 'Ann'];

describe('Lobby: the host', () => {
  const view = lobbyView(SIX);
  const markup = lobby(view);
  const ids = view.players.map((p) => p.id);

  it('is the lobby, with the room code and the copy-link button', () => {
    expect(markup).toContain('data-testid="lobby"');
    expect(text(markup)).toContain(view.code);
    expect(button(markup, 'copy-link')).not.toBeNull();
    expect(text(markup)).toContain(en['lobby.copy']);
  });

  it('gets every deck count the table allows, plus Auto, all enabled', () => {
    expect(view.allowedDecks).toEqual(allowedDecks(6));
    for (const action of ['decks-auto', ...view.allowedDecks.map((n) => `decks-${n}`)]) {
      const tag = button(markup, action);
      expect(tag, action).not.toBeNull();
      expect(isDisabled(tag), action).toBe(false);
    }
    const offered = [...markup.matchAll(/data-action="decks-(\d+)"/g)].map((m) => Number(m[1]));
    expect(offered).toEqual(view.allowedDecks);
  });

  it('gets the four dealing speeds, enabled', () => {
    for (const speed of ['fast', 'normal', 'slow', 'verySlow']) {
      const tag = button(markup, `speed-${speed}`);
      expect(tag, speed).not.toBeNull();
      expect(isDisabled(tag), speed).toBe(false);
    }
    const t = text(markup);
    for (const key of ['speed.fast', 'speed.normal', 'speed.slow', 'speed.verySlow'] as const) expect(t).toContain(en[key]);
  });

  it('can move every seat up and down, except past the ends', () => {
    ids.forEach((id, i) => {
      expect(isDisabled(button(markup, `seat-up-${id}`)), `up ${id}`).toBe(i === 0);
      expect(isDisabled(button(markup, `seat-down-${id}`)), `down ${id}`).toBe(i === ids.length - 1);
    });
  });

  it('can remove everyone but themselves, and has no Leave button', () => {
    expect(button(markup, `remove-${ids[0]}`)).toBeNull();
    for (const id of ids.slice(1)) expect(isDisabled(button(markup, `remove-${id}`)), id).toBe(false);
    expect(button(markup, 'leave')).toBeNull();
  });

  it('can start with four or more players', () => {
    const start = button(markup, 'start');
    expect(start).not.toBeNull();
    expect(isDisabled(start)).toBe(false);
    expect(text(markup)).toContain(en['lobby.start']);
    expect(text(markup)).not.toContain(en['lobby.waiting']);
  });

  it('cannot start with three, and is told why', () => {
    const three = lobby(lobbyView(['Wei', 'Dan', 'Mei']));
    expect(isDisabled(button(three, 'start'))).toBe(true);
    expect(text(three)).toContain(en['lobby.needPlayers'].replace('{n}', '4'));
  });

  it('can start with exactly four', () => {
    expect(isDisabled(button(lobby(lobbyView(['Wei', 'Dan', 'Mei', 'Lin'])), 'start'))).toBe(false);
  });
});

describe('Lobby: everyone else', () => {
  const view = lobbyView(SIX, { viewer: 'Mei' });
  const markup = lobby(view);
  const ids = view.players.map((p) => p.id);
  const mei = ids[2];

  it('sees the same settings panel, read-only', () => {
    for (const action of ['decks-auto', ...view.allowedDecks.map((n) => `decks-${n}`), 'speed-fast', 'speed-normal', 'speed-slow', 'speed-verySlow']) {
      const tag = button(markup, action);
      expect(tag, action).not.toBeNull();
      expect(isDisabled(tag), action).toBe(true);
    }
    expect(text(markup)).toContain('26 cards each');
  });

  it('cannot reorder or remove anyone, and cannot start', () => {
    for (const id of ids) {
      expect(button(markup, `seat-up-${id}`)).toBeNull();
      expect(button(markup, `seat-down-${id}`)).toBeNull();
      expect(button(markup, `remove-${id}`)).toBeNull();
    }
    expect(button(markup, 'start')).toBeNull();
    expect(text(markup)).toContain(en['lobby.waiting']);
  });

  it('gets one Leave button, on their own row', () => {
    const leave = button(markup, 'leave');
    expect(leave).not.toBeNull();
    expect(isDisabled(leave)).toBe(false);
    const row = rowOf(markup, mei);
    expect(row).toContain('data-action="leave"');
    for (const id of ids.filter((x) => x !== mei)) expect(rowOf(markup, id)).not.toContain('data-action="leave"');
  });
});

// The markup of one seat row.
function rowOf(markup: string, id: string): string {
  const start = markup.indexOf(`data-testid="seat-${id}"`);
  if (start < 0) throw new Error(`no row for ${id}`);
  const open = markup.lastIndexOf('<li', start);
  const close = markup.indexOf('</li>', start);
  return markup.slice(open, close + '</li>'.length);
}

describe('Lobby: the seating list', () => {
  const view = lobbyView(SIX, { viewer: 'Dan', offline: ['Lin'] });
  const markup = lobby(view);
  const [wei, dan, mei, lin] = view.players.map((p) => p.id);

  it('lists the players in seat order, numbered from 1', () => {
    view.players.forEach((p, i) => {
      const row = rowOf(markup, p.id);
      expect(text(row).startsWith(`${i + 1} ${p.name}`), p.name).toBe(true);
    });
    const positions = view.players.map((p) => markup.indexOf(`data-testid="seat-${p.id}"`));
    expect(positions).toEqual([...positions].sort((a, b) => a - b));
  });

  it('marks the host, the viewer and who is offline', () => {
    expect(text(rowOf(markup, wei))).toContain(en['room.host']);
    expect(text(rowOf(markup, dan))).toContain(en['room.you']);
    expect(text(rowOf(markup, lin))).toContain(en['room.offline']);
    expect(text(rowOf(markup, mei))).not.toContain(en['room.offline']);
    expect(text(rowOf(markup, mei))).not.toContain(en['room.host']);
    expect(text(rowOf(markup, wei))).not.toContain(en['room.you']);
  });

  it('counts the seats taken out of sixteen', () => {
    expect(text(markup)).toContain('6 / 16');
  });

  it('renders names as text, never as HTML, and keeps long names whole', () => {
    const wide = '一二三四五六七八九十甲乙丙丁戊己'; // 16 wide characters, the longest name allowed
    expect(Array.from(wide)).toHaveLength(16);
    const names = ['Wei', '<b>x</b>', wide, '🙂Dan', 'a&b "q"'];
    const v = lobbyView(names);
    const m = lobby(v);
    expect(m).toContain('&lt;b&gt;x&lt;/b&gt;');
    expect(m).not.toContain('<b>x</b>');
    expect(m).toContain(wide);
    expect(m).toContain('🙂Dan');
    expect(text(m)).toContain('a&b "q"');
    // The full name is also its title, for when the row has to cut it short.
    expect(m).toContain(`title="${wide}"`);
    // The names reached the view unchanged.
    expect(v.players.map((p) => p.name)).toEqual(names);
  });
});

describe('Lobby: the table numbers', () => {
  it('shows players, cards each, cards buried, friends called and points to take over', () => {
    // 6 players, Auto → 3 decks: K 6, H 26, F 2, T 120 (docs/rules.md section 2).
    const t = text(lobby(lobbyView(SIX)));
    for (const s of ['6 players', '26 cards each', '6 cards buried', '2 friends called', '120 points to take over']) expect(t).toContain(s);
  });

  it('follows a fixed deck count', () => {
    // 6 players, 2 decks: K 6, H 17, T 80.
    const t = text(lobby(lobbyView(SIX, { host: [{ t: 'settings', decks: 2 }] })));
    for (const s of ['6 players', '17 cards each', '6 cards buried', '2 friends called', '80 points to take over']) expect(t).toContain(s);
  });

  it('says "friend" for a single friend', () => {
    // 4 players, 1 deck: K 6, H 12, F 1, T 40.
    const t = text(lobby(lobbyView(['Wei', 'Dan', 'Mei', 'Lin'], { host: [{ t: 'settings', decks: 1 }] })));
    for (const s of ['4 players', '12 cards each', '6 cards buried', '1 friend called', '40 points to take over']) expect(t).toContain(s);
    expect(t).not.toContain('1 friends');
  });

  it('matches the examples in docs/rules.md section 2', () => {
    // N 5, D 2 → K 8, H 20, F 1, T 80; N 7, D 3 → K 8, H 22, F 2, T 120; N 8, D 4 → K 8, H 26, F 3, T 160.
    const names = (n: number) => ['Wei', 'Dan', 'Mei', 'Lin', 'Jo', 'Ann', 'Bo', 'Cy'].slice(0, n);
    const five = text(lobby(lobbyView(names(5), { host: [{ t: 'settings', decks: 2 }] })));
    for (const s of ['5 players', '20 cards each', '8 cards buried', '1 friend called', '80 points to take over']) expect(five).toContain(s);
    const seven = text(lobby(lobbyView(names(7))));
    for (const s of ['7 players', '22 cards each', '8 cards buried', '2 friends called', '120 points to take over']) expect(seven).toContain(s);
    const eight = text(lobby(lobbyView(names(8))));
    for (const s of ['8 players', '26 cards each', '8 cards buried', '3 friends called', '160 points to take over']) expect(eight).toContain(s);
  });

  it('with fewer than four players: a note instead of the numbers', () => {
    const t = text(lobby(lobbyView(['Wei', 'Dan'], { viewer: 'Dan' })));
    expect(t).toContain(en['lobby.needPlayers'].replace('{n}', '4'));
    expect(t).not.toContain('cards each');
    expect(t).not.toContain('points to take over');
  });

  it('a lone host can still choose the decks a four-player table allows', () => {
    const m = lobby(lobbyView(['Wei']));
    const offered = [...m.matchAll(/data-action="decks-(\d+)"/g)].map((x) => Number(x[1]));
    expect(offered).toEqual(allowedDecks(4));
    expect(isDisabled(button(m, 'decks-1'))).toBe(false);
  });

  it('offers up to ten deck counts at a full table of sixteen', () => {
    const names = Array.from({ length: 16 }, (_, i) => `P${i + 1}`);
    const m = lobby(lobbyView(names));
    const offered = [...m.matchAll(/data-action="decks-(\d+)"/g)].map((x) => Number(x[1]));
    expect(offered).toEqual(allowedDecks(16));
    expect(text(m)).toContain('16 / 16');
    expect(text(m)).toContain('16 players');
  });
});

describe('Lobby: the chosen settings', () => {
  it('marks Auto and Normal by default, and the deck count Auto stands for', () => {
    const view = lobbyView(SIX);
    const m = lobby(view);
    expect(isPressed(button(m, 'decks-auto'))).toBe(true);
    expect(view.decks).toBe(3);
    for (const n of view.allowedDecks) expect(isPressed(button(m, `decks-${n}`)), `decks-${n}`).toBe(false);
    expect(button(m, 'decks-3')).toMatch(/class="[^"]*\bimplied\b/);
    expect(button(m, 'decks-2')).not.toMatch(/class="[^"]*\bimplied\b/);
    expect(isPressed(button(m, 'speed-normal'))).toBe(true);
    expect(isPressed(button(m, 'speed-fast'))).toBe(false);
  });

  it('marks a fixed deck count and another speed', () => {
    const m = lobby(lobbyView(SIX, { host: [{ t: 'settings', decks: 2, speed: 'verySlow' }] }));
    expect(isPressed(button(m, 'decks-2'))).toBe(true);
    expect(isPressed(button(m, 'decks-auto'))).toBe(false);
    expect(m).not.toMatch(/class="[^"]*\bimplied\b/);
    expect(isPressed(button(m, 'speed-verySlow'))).toBe(true);
    expect(isPressed(button(m, 'speed-normal'))).toBe(false);
  });

  it('shows the same marks to the other players', () => {
    const m = lobby(lobbyView(SIX, { viewer: 'Jo', host: [{ t: 'settings', decks: 1, speed: 'fast' }] }));
    expect(isPressed(button(m, 'decks-1'))).toBe(true);
    expect(isPressed(button(m, 'speed-fast'))).toBe(true);
  });
});

describe('Lobby: connection and errors', () => {
  it('turns every control off while the connection is down', () => {
    const view = lobbyView(SIX);
    const m = lobby(view, { status: 'reconnecting' });
    for (const action of ['start', 'decks-auto', 'decks-3', 'speed-fast', `seat-down-${view.players[0].id}`, `remove-${view.players[1].id}`]) {
      expect(isDisabled(button(m, action)), action).toBe(true);
    }
    const guest = lobby(lobbyView(SIX, { viewer: 'Dan' }), { status: 'reconnecting' });
    expect(isDisabled(button(guest, 'leave'))).toBe(true);
  });

  it('shows the last error, translated', () => {
    const view = lobbyView(['Wei', 'Dan', 'Mei']);
    expect(text(lobby(view, { lastError: 'too-few-players' }))).toContain(en['error.too-few-players']);
    vi.stubGlobal('navigator', { language: 'zh-CN' });
    expect(text(lobby(view, { lastError: 'bad-order' }))).toContain(zh['error.bad-order']);
  });
});

describe('Lobby: language', () => {
  it('speaks Chinese, with none of the English', () => {
    vi.stubGlobal('navigator', { language: 'zh-CN' });
    const host = text(lobby(lobbyView(SIX)));
    const guest = text(lobby(lobbyView(SIX, { viewer: 'Dan' })));
    const keys = ['lobby.code', 'lobby.copy', 'lobby.decks', 'lobby.decksAuto', 'lobby.speed', 'speed.fast', 'speed.normal', 'speed.slow', 'speed.verySlow', 'lobby.seating', 'lobby.start', 'lobby.noteHost'] as const;
    for (const key of keys) {
      expect(host, key).toContain(zh[key]);
      expect(host, key).not.toContain(en[key]);
    }
    for (const key of ['lobby.waiting', 'lobby.leave', 'lobby.noteGuest'] as const) {
      expect(guest, key).toContain(zh[key]);
      expect(guest, key).not.toContain(en[key]);
    }
    expect(host).toContain(zh['lobby.hand.other'].replace('{n}', '26'));
    expect(host).toContain(zh['lobby.threshold'].replace('{n}', '120'));
  });
});

describe('Room', () => {
  it('shows a seated player the lobby while the room is in the lobby', () => {
    const view = lobbyView(SIX, { viewer: 'Dan' });
    const m = render(createElement(RoomContent, { code: view.code, conn: connOf(view) }));
    expect(m).toContain('data-testid="lobby"');
    expect(m).not.toContain('data-testid="join"');
  });

  it('still sends a viewer without a seat to the join step', () => {
    const { state } = lobbyOf(SIX);
    const view = buildView(state, null, new Set(), 'test');
    const m = render(createElement(RoomContent, { code: view.code, conn: connOf(view) }));
    expect(m).toContain('data-testid="join"');
    expect(m).not.toContain('data-testid="lobby"');
  });
});

describe('inviteLink', () => {
  it('is the origin plus the room path', () => {
    expect(inviteLink('https://shengji.example', '7KQ4')).toBe('https://shengji.example/r/7KQ4');
    expect(inviteLink('http://localhost:5173', 'ABCD')).toBe('http://localhost:5173/r/ABCD');
  });
});

describe('listEdges', () => {
  it('a list that fits has nothing beyond either edge', () => {
    expect(listEdges(0, 186, 186)).toEqual({ above: false, below: false });
    expect(listEdges(0, 186, 120)).toEqual({ above: false, below: false });
  });

  it('a long list: more below at the top, more above at the bottom, both in between', () => {
    // 16 rows 31 px apart in a 186 px list.
    const full = 16 * 31 - 3;
    expect(listEdges(0, 186, full)).toEqual({ above: false, below: true });
    expect(listEdges(100, 186, full)).toEqual({ above: true, below: true });
    expect(listEdges(full - 186, 186, full)).toEqual({ above: true, below: false });
  });

  it('ignores a fraction of a pixel left over by the stage scale', () => {
    expect(listEdges(0.6, 186, 186.8)).toEqual({ above: false, below: false });
  });
});

describe('review probes', () => {
  // docs/rules.md section 2, worked out here from the formulas, not through the engine.
  function rules(n: number, d: number): { kitty: number; hand: number; friends: number; threshold: number } {
    const total = 54 * d;
    let kitty = n;
    while ((total - kitty) % n !== 0) kitty++;
    return { kitty, hand: (total - kitty) / n, friends: Math.floor(n / 2) - 1, threshold: 40 * d };
  }
  const offeredDecks = (m: string): number[] => [...m.matchAll(/data-action="decks-(\d+)"/g)].map((x) => Number(x[1]));
  const impliedTags = (m: string): string[] =>
    [...m.matchAll(/<button\b[^>]*>/g)].map((x) => x[0]).filter((tag) => /class="[^"]*\bimplied\b/.test(tag));
  function mathItems(m: string): string[] {
    const ul = /<ul[^>]*data-testid="table-math"[^>]*>([\s\S]*?)<\/ul>/.exec(m);
    if (!ul) throw new Error('no table numbers');
    return [...ul[1].matchAll(/<li[^>]*>([\s\S]*?)<\/li>/g)].map((x) => text(x[1]));
  }
  const players = (n: number): string[] => Array.from({ length: n }, (_, i) => `P${i + 1}`);

  it('at every table size, offers exactly the deck counts with hands of 33 or fewer, and shows the section 2 numbers for each', () => {
    for (let n = 4; n <= 16; n++) {
      const allowed = Array.from({ length: 20 }, (_, i) => i + 1).filter((d) => rules(n, d).hand <= 33);
      const check = (m: string, d: number): void => {
        const r = rules(n, d);
        expect(mathItems(m), `N ${n} D ${d}`).toEqual([
          `${n} players`,
          `${r.hand} cards each`,
          `${r.kitty} cards buried`,
          `${r.friends} ${r.friends === 1 ? 'friend' : 'friends'} called`,
          `${r.threshold} points to take over`,
        ]);
      };
      const auto = lobby(lobbyView(players(n)));
      expect(offeredDecks(auto), `N ${n}`).toEqual(allowed);
      // Auto stands for floor(N / 2), which is always one of the offered counts.
      const implied = impliedTags(auto);
      expect(implied, `N ${n}`).toHaveLength(1);
      expect(implied[0]).toContain(`data-action="decks-${Math.floor(n / 2)}"`);
      check(auto, Math.floor(n / 2));
      for (const d of allowed) check(lobby(lobbyView(players(n), { host: [{ t: 'settings', decks: d }] })), d);
    }
  });

  it('shows a reordered table in its new order, the host marks following the host to the new seat', () => {
    const view = lobbyView(['Wei', 'Dan', 'Mei', 'Lin', 'Jo'], { host: [{ t: 'reorder', order: ['p2', 'p3', 'p1', 'p5', 'p4'] }] });
    const m = lobby(view);
    expect(view.players.map((p) => p.name)).toEqual(['Dan', 'Mei', 'Wei', 'Jo', 'Lin']);
    view.players.forEach((p, i) => expect(text(rowOf(m, p.id)).startsWith(`${i + 1} ${p.name}`), p.name).toBe(true));
    expect(text(rowOf(m, 'p1'))).toContain(en['room.host']);
    expect(text(rowOf(m, 'p1'))).toContain(en['room.you']);
    expect(text(rowOf(m, 'p2'))).not.toContain(en['room.host']);
    expect(isDisabled(button(m, 'seat-up-p1'))).toBe(false);
    expect(isDisabled(button(m, 'seat-down-p1'))).toBe(false);
    expect(isDisabled(button(m, 'seat-up-p2'))).toBe(true); // now in seat 1
    expect(isDisabled(button(m, 'seat-down-p4'))).toBe(true); // now in the last seat
    expect(button(m, 'remove-p1')).toBeNull();
    expect(button(m, 'remove-p2')).not.toBeNull();
  });

  it('after a removal rules out the fixed deck count, shows Auto again with the four-player numbers', () => {
    // 5 players, 3 decks (hands of 31) is allowed; with 4 players 3 decks would give hands of 39, so the setting falls back to Auto.
    const view = lobbyView(['Wei', 'Dan', 'Mei', 'Lin', 'Jo'], { host: [{ t: 'settings', decks: 3 }, { t: 'remove', playerId: 'p5' }] });
    const m = lobby(view);
    expect(offeredDecks(m)).toEqual([1, 2]);
    expect(isPressed(button(m, 'decks-auto'))).toBe(true);
    expect(impliedTags(m)).toHaveLength(1);
    expect(button(m, 'decks-2')).toMatch(/class="[^"]*\bimplied\b/);
    expect(mathItems(m)).toEqual(['4 players', '26 cards each', '4 cards buried', '1 friend called', '80 points to take over']);
  });

  it('a guest sees an offline host marked as both host and offline, and has Leave on their own row only', () => {
    const view = lobbyView(SIX, { viewer: 'Jo', offline: ['Wei'] });
    const m = lobby(view);
    const host = text(rowOf(m, 'p1'));
    expect(host).toContain(en['room.host']);
    expect(host).toContain(en['room.offline']);
    expect(host).not.toContain(en['room.you']);
    expect(rowOf(m, 'p5')).toContain('data-action="leave"');
    expect(text(rowOf(m, 'p5'))).toContain(en['room.you']);
  });

  it('never puts a token in the page, for any viewer', () => {
    for (const viewer of SIX) {
      const m = lobby(lobbyView(SIX, { viewer }));
      for (const name of SIX) expect(m, viewer).not.toContain(tokenOf(name));
    }
  });

  it('gives the table numbers in Chinese', () => {
    vi.stubGlobal('navigator', { language: 'zh-CN' });
    const m = lobby(lobbyView(['Wei', 'Dan', 'Mei', 'Lin'], { host: [{ t: 'settings', decks: 1 }] }));
    expect(mathItems(m)).toEqual(['4 名玩家', '每人 12 张', '底牌 6 张', '叫 1 个朋友', '抓 40 分上台']);
  });

  it('shows the lobby only in the lobby phase', () => {
    const { state: seated, conns } = lobbyOf(['Wei', 'Dan', 'Mei', 'Lin']);
    const started = must(act(seated, conns[0], { t: 'start' })).state;
    const view = buildView(started, 'p2', new Set(['p1', 'p2', 'p3', 'p4']), 'test');
    const m = render(createElement(RoomContent, { code: view.code, conn: connOf(view) }));
    expect(m).not.toContain('data-testid="lobby"');
    expect(m).toContain('data-testid="phase-round"');
  });
});
