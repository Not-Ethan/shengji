// The Task 16 screens, rendered to static markup in plain Node (the unit tests
// have no DOM). Interaction is covered by the pure helpers they use, and the
// JoinGate's taps by a shallow renderer (below); the browser tests (Task 21)
// click through the real thing.

import { Fragment, createElement, isValidElement } from 'react';
import type { ReactElement, ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import en from '../../src/client/i18n/en';
import zh from '../../src/client/i18n/zh';
import { I18nProvider, translate } from '../../src/client/i18n/index';
import type { MsgKey } from '../../src/client/i18n/index';
import { LangSwitch } from '../../src/client/components/LangSwitch';
import { RotatePrompt } from '../../src/client/components/RotatePrompt';
import { stageBox } from '../../src/client/components/Stage';
import { Home } from '../../src/client/screens/Home';
import { JoinGate, checkJoinName } from '../../src/client/screens/JoinGate';
import { RoomContent } from '../../src/client/screens/Room';
import type { RoomConn } from '../../src/client/net/connection';
import type { Intent, PlayerView, RoomError, View } from '../../src/room/types';

// ---------------------------------------------------------------------------
// A shallow renderer, for taps on a component that renders only plain
// elements. There is no DOM here, so the component is called as a function
// while these hooks stand in for React's; state and refs persist between
// renders, and effects run after each render as React runs them after a
// commit. Everything else in this file renders with the real React.

type HookName = 'useState' | 'useRef' | 'useEffect' | 'useId' | 'useContext';
type FakeHooks = Record<HookName, (...args: never[]) => unknown>;

const hooks = vi.hoisted(() => ({ active: null as FakeHooks | null }));

vi.mock('react', async (importOriginal) => {
  const real = await importOriginal<typeof import('react')>();
  const hook = <K extends HookName>(name: K): (typeof real)[K] =>
    ((...args: unknown[]) => {
      const fn = (hooks.active !== null ? hooks.active[name] : real[name]) as (...a: unknown[]) => unknown;
      return fn(...args);
    }) as (typeof real)[K];
  return {
    ...real,
    useState: hook('useState'),
    useRef: hook('useRef'),
    useEffect: hook('useEffect'),
    useId: hook('useId'),
    useContext: hook('useContext'),
  };
});

type Props = Record<string, unknown>;

class Shallow<P extends object> {
  tree: ReactNode = null;
  private slots: { value?: unknown; deps?: readonly unknown[]; cleanup?: unknown }[] = [];
  private index = 0;
  private effects: (() => void)[] = [];
  private dirty = false;
  private readonly fake: FakeHooks;
  private readonly component: (props: P) => ReactNode;
  private readonly props: () => P;

  constructor(component: (props: P) => ReactNode, props: () => P, context: unknown) {
    this.component = component;
    this.props = props;
    const slot = () => (this.slots[this.index] ??= {});
    const next = () => {
      const s = slot();
      this.index++;
      return s;
    };
    const fake = {
      useState: (initial: unknown) => {
        const s = next();
        if (!('value' in s)) s.value = typeof initial === 'function' ? (initial as () => unknown)() : initial;
        const set = (value: unknown) => {
          const v = typeof value === 'function' ? (value as (prev: unknown) => unknown)(s.value) : value;
          if (!Object.is(v, s.value)) {
            s.value = v;
            this.dirty = true;
          }
        };
        return [s.value, set];
      },
      useRef: (initial: unknown) => {
        const s = next();
        if (!('value' in s)) s.value = { current: initial };
        return s.value;
      },
      useEffect: (run: () => unknown, deps?: readonly unknown[]) => {
        const s = next();
        const changed = s.deps === undefined || deps === undefined || deps.some((d, i) => !Object.is(d, s.deps![i]));
        if (!changed) return;
        this.effects.push(() => {
          if (typeof s.cleanup === 'function') (s.cleanup as () => void)();
          s.cleanup = run();
          s.deps = deps;
        });
      },
      useId: () => `:id${this.index++}:`,
      useContext: () => {
        this.index++;
        return context;
      },
    };
    this.fake = fake as unknown as FakeHooks;
    this.render();
  }

  // Renders with the current props, then runs the effects; again while a
  // state changed (React's commit after an event).
  render(): void {
    for (let pass = 0; pass < 20; pass++) {
      this.dirty = false;
      this.index = 0;
      this.effects = [];
      hooks.active = this.fake;
      try {
        this.tree = this.component(this.props());
      } finally {
        hooks.active = null;
      }
      for (const run of this.effects) run();
      if (!this.dirty) return;
    }
    throw new Error('the component never settles');
  }

  // The plain elements of the last render that match.
  all(match: (el: ReactElement<Props>) => boolean): ReactElement<Props>[] {
    const found: ReactElement<Props>[] = [];
    const walk = (node: ReactNode): void => {
      if (Array.isArray(node)) node.forEach(walk);
      else if (isValidElement<Props>(node)) {
        if (node.type !== Fragment) {
          if (typeof node.type !== 'string') throw new Error('Shallow renders plain elements only');
          if (match(node)) found.push(node);
        }
        walk(node.props.children as ReactNode);
      }
    };
    walk(this.tree);
    return found;
  }

  one(match: (el: ReactElement<Props>) => boolean, what: string): ReactElement<Props> {
    const found = this.all(match);
    if (found.length !== 1) throw new Error(`${found.length} elements for ${what}`);
    return found[0];
  }
}

const i18nEn = { lang: 'en', setLang: () => {}, t: (key: MsgKey, params?: Record<string, string | number>) => translate('en', key, params) };

afterEach(() => {
  hooks.active = null;
  vi.unstubAllGlobals();
});

function render(node: ReactNode): string {
  return renderToStaticMarkup(createElement(I18nProvider, null, node));
}

// React escapes text the same way in attribute values and text nodes; this is
// how a dictionary text appears in the markup.
function html(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#x27;');
}

const player = (id: string, name: string, online = true, level = 2): PlayerView => ({ id, name, level, online });

function viewOf(extra: Partial<View> = {}): View {
  return {
    build: 'test',
    seq: 1,
    code: '7KQ4',
    phase: 'lobby',
    you: null,
    hostId: 'p1',
    players: [player('p1', 'Wei'), player('p2', 'Dan', false)],
    settings: { decks: 'auto', speed: 'normal' },
    decks: 2,
    allowedDecks: [1, 2],
    math: null,
    canJoin: true,
    claimable: ['p2'],
    roundNumber: 0,
    round: null,
    winners: null,
    notices: [],
    ...extra,
  };
}

function connOf(extra: Partial<RoomConn> = {}): RoomConn {
  return {
    status: 'open',
    view: viewOf(),
    lastError: null,
    events: [],
    send: vi.fn(),
    clearError: vi.fn(),
    ...extra,
  };
}

describe('stageBox', () => {
  it('fits the phone target with a logical canvas of at least 667 × 320', () => {
    const box = stageBox(740, 340);
    expect(box.scale).toBeCloseTo(340 / 320);
    expect(box.height).toBeCloseTo(320);
    expect(box.width).toBeCloseTo(740 / (340 / 320));
    expect(box.width).toBeGreaterThanOrEqual(667);
  });

  it('is exactly the minimum canvas at 667 × 320', () => {
    expect(stageBox(667, 320)).toEqual({ scale: 1, width: 667, height: 320 });
  });

  it('never scales below 1: a smaller screen gets its own size', () => {
    expect(stageBox(568, 320)).toEqual({ scale: 1, width: 568, height: 320 });
    expect(stageBox(390, 844)).toEqual({ scale: 1, width: 390, height: 844 });
  });

  it('never scales above 1.6: a big screen gets more room', () => {
    const box = stageBox(1920, 1080);
    expect(box.scale).toBe(1.6);
    expect(box.width).toBeCloseTo(1200);
    expect(box.height).toBeCloseTo(675);
  });

  it('scales by the tighter of the two directions', () => {
    const wide = stageBox(1000, 400); // height-bound: 1.25
    expect(wide.scale).toBeCloseTo(1.25);
    expect(wide.height).toBeCloseTo(320);
    const tall = stageBox(800, 600); // width-bound: 800 / 667
    expect(tall.scale).toBeCloseTo(800 / 667);
    expect(tall.width).toBeCloseTo(667);
  });
});

describe('checkJoinName', () => {
  const here = [player('p1', 'Wei'), player('p2', '梅梅')];

  it('cleans the name the way the server will', () => {
    expect(checkJoinName('  Wei  ', [])).toEqual({ ok: true, name: 'Wei' });
    expect(checkJoinName('x'.repeat(40), [])).toEqual({ ok: true, name: 'x'.repeat(16) });
    expect(checkJoinName('🙂Dan', [])).toEqual({ ok: true, name: '🙂Dan' });
    expect(checkJoinName('<b>x</b>', [])).toEqual({ ok: true, name: '<b>x</b>' });
  });

  it('refuses an empty name', () => {
    expect(checkJoinName('', here)).toEqual({ ok: false, error: 'name-empty' });
    expect(checkJoinName('   ', here)).toEqual({ ok: false, error: 'name-empty' });
  });

  it('refuses a name already taken, ignoring case and spacing', () => {
    expect(checkJoinName('wei', here)).toEqual({ ok: false, error: 'name-taken' });
    expect(checkJoinName('  WEI ', here)).toEqual({ ok: false, error: 'name-taken' });
    expect(checkJoinName('梅梅', here)).toEqual({ ok: false, error: 'name-taken' });
    expect(checkJoinName('Wei2', here)).toEqual({ ok: true, name: 'Wei2' });
  });
});

describe('Home', () => {
  it('has the title, the language switch, a name field, Create room and a code field with Join', () => {
    const markup = render(createElement(Home));
    for (const hook of [
      'data-action="create-room"',
      'data-testid="join-code"',
      'data-action="join-room"',
      'data-testid="name-input"',
      'data-action="lang-en"',
      'data-action="lang-zh"',
    ]) {
      expect(markup).toContain(hook);
    }
    expect(markup).toContain(html(en['home.create']));
    expect(markup).toContain(html(en['home.join']));
    expect(markup).toContain('升级');
  });

  it('fills the name field with the remembered name', () => {
    vi.stubGlobal('localStorage', {
      getItem: (k: string) => (k === 'shengji.name' ? 'Dan <3' : null),
      setItem: () => {},
    });
    expect(render(createElement(Home))).toContain('value="Dan &lt;3"');
  });

  it('speaks Chinese on a Chinese browser', () => {
    vi.stubGlobal('navigator', { language: 'zh-CN' });
    const markup = render(createElement(Home));
    expect(markup).toContain(html(zh['home.create']));
    expect(markup).not.toContain(html(en['home.create']));
  });

  it('keeps a saved language over the browser\'s', () => {
    vi.stubGlobal('navigator', { language: 'zh-CN' });
    vi.stubGlobal('localStorage', { getItem: (k: string) => (k === 'shengji.lang' ? 'en' : null), setItem: () => {} });
    expect(render(createElement(Home))).toContain(html(en['home.create']));
  });
});

describe('LangSwitch and RotatePrompt', () => {
  it('marks the current language', () => {
    const markup = render(createElement(LangSwitch));
    expect(markup).toMatch(/data-action="lang-en"[^>]*aria-pressed="true"|aria-pressed="true"[^>]*data-action="lang-en"/);
    expect(markup).toMatch(/data-action="lang-zh"[^>]*aria-pressed="false"|aria-pressed="false"[^>]*data-action="lang-zh"/);
  });

  it('asks to turn the phone, in the current language', () => {
    expect(render(createElement(RotatePrompt))).toContain(html(en['rotate.title']));
    vi.stubGlobal('navigator', { language: 'zh' });
    expect(render(createElement(RotatePrompt))).toContain(html(zh['rotate.title']));
  });
});

describe('JoinGate', () => {
  it('in the lobby: a name field and Join, plus a way back to an offline seat', () => {
    const markup = render(createElement(JoinGate, { conn: connOf() }));
    expect(markup).toContain('data-testid="name-input"');
    expect(markup).toContain('data-action="join-room"');
    expect(markup).toContain('data-action="claim-p2"');
    expect(markup).not.toContain('data-action="claim-p1"'); // online seats cannot be claimed
    expect(markup).toContain(html(en['join.claim.title']));
  });

  it('renders player names as text, never as HTML', () => {
    const conn = connOf({
      view: viewOf({ players: [player('p1', 'Wei'), player('p2', '<b>x</b>', false)], claimable: ['p2'] }),
    });
    const markup = render(createElement(JoinGate, { conn }));
    expect(markup).toContain('&lt;b&gt;x&lt;/b&gt;');
    expect(markup).not.toContain('<b>x</b>');
  });

  it('mid-game: only the offline seats to take back', () => {
    const conn = connOf({ view: viewOf({ phase: 'round', canJoin: false, claimable: ['p2'] }) });
    const markup = render(createElement(JoinGate, { conn }));
    expect(markup).toContain('data-action="claim-p2"');
    expect(markup).toContain('>Dan<');
    expect(markup).not.toContain('data-action="join-room"');
    expect(markup).not.toContain('data-testid="name-input"');
  });

  it('says so when the game has started and every seat is taken', () => {
    const conn = connOf({ view: viewOf({ phase: 'round', canJoin: false, claimable: [] }) });
    const markup = render(createElement(JoinGate, { conn }));
    expect(markup).toContain(html(en['join.started']));
    expect(markup).not.toContain('data-action="join-room"');
    expect(markup).not.toContain('data-action="claim-');
  });

  it('says so when the lobby is full', () => {
    const conn = connOf({ view: viewOf({ canJoin: false, claimable: [] }) });
    expect(render(createElement(JoinGate, { conn }))).toContain(html(en['join.full']));
  });

  it('shows the last error, translated', () => {
    const conn = connOf({ lastError: 'name-taken' });
    expect(render(createElement(JoinGate, { conn }))).toContain(html(en['error.name-taken']));
    vi.stubGlobal('navigator', { language: 'zh-CN' });
    expect(render(createElement(JoinGate, { conn }))).toContain(html(zh['error.name-taken']));
  });

  it('cannot send while the connection is down', () => {
    const conn = connOf({ status: 'reconnecting' });
    const markup = render(createElement(JoinGate, { conn }));
    expect(markup).toMatch(/<button[^>]*data-action="join-room"[^>]*disabled=""|<button[^>]*disabled=""[^>]*data-action="join-room"/);
    expect(markup).toMatch(/<button[^>]*data-action="claim-p2"[^>]*disabled=""|<button[^>]*disabled=""[^>]*data-action="claim-p2"/);
  });
});

// The join step under a connection the test changes as the room's messages
// would. Each tap is followed by commit(): React renders again after every
// event, before the next one can arrive.
function joinGate(view: View = viewOf()) {
  const sent: Intent[] = [];
  let snap: RoomConn = {
    status: 'open',
    view,
    lastError: null,
    events: [],
    send: (intent) => void sent.push(intent),
    clearError: () => {
      snap = { ...snap, lastError: null };
    },
  };
  const s = new Shallow(JoinGate, () => ({ conn: snap }), i18nEn);
  const byAction = (action: string) => s.one((el) => el.props['data-action'] === action, action);
  const call = (handler: unknown, arg?: unknown) => (handler as (arg: unknown) => void)(arg);
  return {
    sent,
    conn: () => snap,
    type(name: string) {
      call(s.one((el) => el.props['data-testid'] === 'name-input', 'the name field').props.onChange, { target: { value: name } });
    },
    // A tap on Join, or Enter in the name field: either submits the form.
    submit() {
      call(s.one((el) => el.type === 'form', 'the form').props.onSubmit, { preventDefault: () => {} });
    },
    claim(playerId: string) {
      call(byAction(`claim-${playerId}`).props.onClick);
    },
    commit() {
      s.render();
    },
    // The room answers (or the connection changes): the page renders again.
    answer(patch: Partial<RoomConn>) {
      snap = { ...snap, ...patch };
      s.render();
    },
    disabled: (action: string) => byAction(action).props.disabled === true,
    problem: () => s.one((el) => el.props.className === 'form-problem', 'the problem line').props.children,
  };
}

describe('JoinGate: join and claim send once', () => {
  it('a second tap on Join before any answer sends nothing; the claims wait too', () => {
    const g = joinGate();
    g.type('Tess');
    g.commit();
    expect(g.disabled('join-room')).toBe(false);
    g.submit();
    g.commit();
    expect(g.sent).toEqual([{ t: 'join', name: 'Tess' }]);
    expect(g.disabled('join-room')).toBe(true);
    expect(g.disabled('claim-p2')).toBe(true);

    g.submit(); // the name field's Enter
    g.commit();
    g.claim('p2');
    g.commit();
    expect(g.sent).toHaveLength(1);

    // A view of the same moment (another hello answered, someone's
    // connection dropping) is not the room's answer.
    g.answer({ view: { ...g.conn().view!, players: [player('p1', 'Wei', false), player('p2', 'Dan', false)] } });
    expect(g.disabled('join-room')).toBe(true);
    g.submit();
    g.commit();
    expect(g.sent).toHaveLength(1);
  });

  it('two taps inside one event still send once', () => {
    const g = joinGate();
    g.type('Tess');
    g.commit();
    g.submit();
    g.submit();
    g.claim('p2');
    g.commit();
    expect(g.sent).toEqual([{ t: 'join', name: 'Tess' }]);
  });

  it('after an error the button works again', () => {
    const g = joinGate();
    g.type('Tess');
    g.commit();
    g.submit();
    g.commit();
    g.answer({ lastError: 'name-taken' });
    expect(g.disabled('join-room')).toBe(false);
    expect(g.disabled('claim-p2')).toBe(false);
    expect(g.problem()).toBe(en['error.name-taken']);

    g.type('Tess2');
    g.commit();
    g.submit();
    g.commit();
    expect(g.sent).toEqual([
      { t: 'join', name: 'Tess' },
      { t: 'join', name: 'Tess2' },
    ]);
    expect(g.conn().lastError).toBeNull();
    expect(g.disabled('join-room')).toBe(true);
    // The same refusal again lets it try again again.
    g.answer({ lastError: 'name-taken' });
    expect(g.disabled('join-room')).toBe(false);
  });

  it('a new view is an answer too', () => {
    const g = joinGate();
    g.type('Tess');
    g.commit();
    g.submit();
    g.commit();
    expect(g.disabled('join-room')).toBe(true);
    g.answer({ view: { ...g.conn().view!, seq: 2 } });
    expect(g.disabled('join-room')).toBe(false);
    g.submit();
    g.commit();
    expect(g.sent).toHaveLength(2);
  });

  it('a dropped connection may have lost it: once back, the button works again', () => {
    const g = joinGate();
    g.type('Tess');
    g.commit();
    g.submit();
    g.commit();
    g.answer({ status: 'reconnecting' });
    expect(g.disabled('join-room')).toBe(true);
    g.submit();
    g.commit();
    expect(g.sent).toHaveLength(1);
    g.answer({ status: 'open' });
    expect(g.disabled('join-room')).toBe(false);
    g.submit();
    g.commit();
    expect(g.sent).toHaveLength(2);
  });

  it('a claim is sent once until the room answers', () => {
    const g = joinGate(viewOf({ phase: 'round', canJoin: false, claimable: ['p2'] }));
    g.claim('p2');
    g.commit();
    expect(g.sent).toEqual([{ t: 'claim', playerId: 'p2' }]);
    expect(g.disabled('claim-p2')).toBe(true);
    g.claim('p2');
    g.commit();
    expect(g.sent).toHaveLength(1);
    // The seat came back online meanwhile.
    const refusal: RoomError = 'seat-online';
    g.answer({ lastError: refusal });
    expect(g.disabled('claim-p2')).toBe(false);
    expect(g.problem()).toBe(en['error.seat-online']);
    g.claim('p2');
    g.commit();
    expect(g.sent).toHaveLength(2);
  });

  it('a name refused on the spot is not sent and blocks nothing', () => {
    const g = joinGate();
    g.submit(); // empty
    g.commit();
    expect(g.sent).toEqual([]);
    expect(g.problem()).toBe(en['error.name-empty']);
    expect(g.disabled('join-room')).toBe(false);
    g.type('wei'); // taken, ignoring case
    g.commit();
    g.submit();
    g.commit();
    expect(g.sent).toEqual([]);
    expect(g.problem()).toBe(en['error.name-taken']);
    g.type('Tess');
    g.commit();
    g.submit();
    g.commit();
    expect(g.sent).toEqual([{ t: 'join', name: 'Tess' }]);
  });
});

describe('review probes', () => {
  // Task 22b, review round 1: the JoinGate's send-once guard.
  it('typing another name while a join is on its way does not let a second join go', () => {
    const g = joinGate();
    g.type('Tess');
    g.commit();
    g.submit();
    g.commit();
    g.type('Tessa');
    g.commit();
    expect(g.disabled('join-room')).toBe(true);
    g.submit();
    g.commit();
    expect(g.sent).toEqual([{ t: 'join', name: 'Tess' }]);
  });

  it('a join waiting for its answer holds back every claim, and an answering view frees them', () => {
    const g = joinGate();
    g.type('Tess');
    g.commit();
    g.submit();
    g.commit();
    g.claim('p2');
    g.commit();
    expect(g.sent).toEqual([{ t: 'join', name: 'Tess' }]);
    // Someone else joined first (a new view): the join step works again.
    g.answer({ view: { ...g.conn().view!, seq: 2, players: [player('p1', 'Wei'), player('p2', 'Dan', false), player('p3', 'Cy')] } });
    expect(g.disabled('claim-p2')).toBe(false);
    g.claim('p2');
    g.commit();
    expect(g.sent).toEqual([
      { t: 'join', name: 'Tess' },
      { t: 'claim', playerId: 'p2' },
    ]);
    expect(g.disabled('claim-p2')).toBe(true);
    expect(g.disabled('join-room')).toBe(true);
  });

  it('a refusal that arrives while the connection is down still frees the buttons once it is back', () => {
    const g = joinGate();
    g.type('Tess');
    g.commit();
    g.submit();
    g.commit();
    g.answer({ status: 'reconnecting', lastError: 'room-full' });
    g.answer({ status: 'open' });
    expect(g.disabled('join-room')).toBe(false);
    expect(g.problem()).toBe(en['error.room-full']);
  });

  // A dictionary text as a whole text node or a whole attribute value.
  const shows = (markup: string, text: string): boolean =>
    markup.includes(`>${html(text)}<`) || markup.includes(`="${html(text)}"`);

  it('Home in Chinese shows the Chinese text and none of the English', () => {
    vi.stubGlobal('navigator', { language: 'zh-CN' });
    const markup = render(createElement(Home));
    const keys = [
      'app.subtitle',
      'home.tagline',
      'name.label',
      'name.placeholder',
      'home.nameNote',
      'home.create',
      'home.or',
      'home.code',
      'home.codePlaceholder',
      'home.join',
      'lang.label',
    ] as const;
    for (const key of keys) {
      expect(shows(markup, zh[key]), key).toBe(true);
      expect(shows(markup, en[key]), key).toBe(false);
    }
  });

  it('JoinGate mid-game in Chinese: the claim panel in Chinese, no English', () => {
    vi.stubGlobal('navigator', { language: 'zh-CN' });
    const conn = connOf({ view: viewOf({ phase: 'round', canJoin: false, claimable: ['p2'] }) });
    const markup = render(createElement(JoinGate, { conn }));
    for (const key of ['join.claim.title', 'join.claim.body'] as const) {
      expect(shows(markup, zh[key]), key).toBe(true);
      expect(shows(markup, en[key]), key).toBe(false);
    }
    expect(markup).toContain(html(translate('zh', 'join.title', { code: '7KQ4' })));
  });

  it('an empty lobby says the first to join is the host', () => {
    const conn = connOf({ view: viewOf({ players: [], hostId: null, claimable: [] }) });
    const markup = render(createElement(JoinGate, { conn }));
    expect(markup).toContain(html(en['join.nobody']));
    expect(markup).toContain('data-action="join-room"');
    expect(markup).not.toContain('data-action="claim-');
  });

  it('a full lobby with an offline seat offers the claim and no join field', () => {
    const conn = connOf({ view: viewOf({ canJoin: false, claimable: ['p2'] }) });
    const markup = render(createElement(JoinGate, { conn }));
    expect(markup).toContain('data-action="claim-p2"');
    expect(markup).not.toContain('data-testid="name-input"');
    expect(markup).not.toContain(html(en['join.full']));
  });

  it('a seated viewer gets the phase screen, not the join step', () => {
    const view = viewOf({ you: { id: 'p1', seat: 0, isHost: true }, canJoin: false, claimable: [] });
    const markup = render(createElement(RoomContent, { code: '7KQ4', conn: connOf({ view }) }));
    expect(markup).not.toContain('data-testid="join"');
    expect(markup).not.toContain('data-action="join-room"');
    expect(markup).toContain('data-testid="phase-lobby"');
  });

  it('a missing room wins over a stale view', () => {
    const markup = render(createElement(RoomContent, { code: '7KQ4', conn: connOf({ status: 'missing' }) }));
    expect(markup).toContain(html(en['room.missing.title']));
    expect(markup).not.toContain('data-testid="join"');
  });
});

describe('RoomContent', () => {
  it('says when the room does not exist, with a way home', () => {
    const markup = render(createElement(RoomContent, { code: '7KQ4', conn: connOf({ status: 'missing', view: null }) }));
    expect(markup).toContain(html(en['room.missing.title']));
    expect(markup).toContain('7KQ4');
    expect(markup).toMatch(/<a[^>]*href="\/"/);
  });

  it('shows that it is connecting until the first view arrives', () => {
    const markup = render(createElement(RoomContent, { code: '7KQ4', conn: connOf({ status: 'connecting', view: null }) }));
    expect(markup).toContain(html(en['room.connecting']));
    const again = render(createElement(RoomContent, { code: '7KQ4', conn: connOf({ status: 'reconnecting', view: null }) }));
    expect(again).toContain(html(en['room.reconnecting']));
  });

  it('sends a viewer without a seat to the join step', () => {
    const markup = render(createElement(RoomContent, { code: '7KQ4', conn: connOf() }));
    expect(markup).toContain('data-action="join-room"');
    expect(markup).toContain(html(translate('en', 'join.title', { code: '7KQ4' })));
  });
});
