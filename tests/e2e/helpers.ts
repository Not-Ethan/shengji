// Helpers for the browser tests (plan Task 21).
//
// act(page) asks the page for the viewer's next move (window.__shengji.suggest(),
// src/client/debug.ts: the engine's random bot, deciding from the viewer's own
// view) and performs it through the interface, as a player would: it taps the
// hand's cards (data-card-id) at their visible left strip, since the cards of
// the hand overlap, and then presses the matching button (data-action: the
// declare buttons and their menu, pass, bury, the friend-call picker and
// Confirm calls, play). It never sends an intent itself. It then waits until
// the room has taken the move.
//
// The rest: reading the view, screenshots of a phase in both languages, layout
// checks (nothing scrolls, every control inside the screen, hand cards wide
// enough to tap, seat chips apart), joining a room through the join step, and
// running tests/integration/seed-room.ts (scripted players) against the
// browser tests' own dev server.

import { spawn } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect } from '@playwright/test';
import type { Locator, Page } from '@playwright/test';
import type { Suggestion } from '../../src/client/debug';
import en from '../../src/client/i18n/en';
import zh from '../../src/client/i18n/zh';
import { kindOf, rankOfKind, suitOfKind } from '../../src/engine/cards';
import type { CardId } from '../../src/engine/cards';
import type { Call } from '../../src/engine/friends';
import type { View } from '../../src/room/types';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
export const SCREENS_DIR = join(ROOT, 'test-results', 'screens');

// Where a hand card is tapped: inside the strip of it the next card leaves in view.
export const CARD_STRIP = { x: 6, y: 30 } as const;
// The narrowest strip of a hand card that still counts as tappable.
export const MIN_CARD_STRIP = 12;

export type Lang = 'en' | 'zh';
export const DICTS = { en, zh } as const;

// A dictionary template with its {placeholders} filled, as the client renders it.
export function fill(template: string, params: Record<string, string | number> = {}): string {
  return template.replace(/\{(\w+)\}/g, (whole, name: string) => (Object.hasOwn(params, name) ? String(params[name]) : whole));
}

const sleep = (ms: number) => new Promise<void>((done) => setTimeout(done, ms));

// ---------------------------------------------------------------------------
// Reading the page

export async function readView(page: Page): Promise<View | null> {
  return page.evaluate(() => window.__shengji?.view() ?? null);
}

// Polls the page's view until `pred` holds; returns that view.
export async function waitForView(page: Page, pred: (v: View) => boolean, ms = 30_000, what = 'a view'): Promise<View> {
  const deadline = Date.now() + ms;
  let last: View | null = null;
  for (;;) {
    last = await readView(page);
    if (last !== null && pred(last)) return last;
    if (Date.now() > deadline) {
      throw new Error(`timed out after ${ms} ms waiting for ${what} (last: seq ${last?.seq}, ${describeView(last)})`);
    }
    await sleep(60);
  }
}

// The phase as the screenshots name it.
export type ScreenPhase = 'none' | 'lobby' | 'dealing' | 'declaring' | 'burying' | 'calling' | 'playing' | 'round-end' | 'game-over';

export function phaseOf(view: View | null): ScreenPhase {
  if (view === null) return 'none';
  if (view.phase === 'lobby') return 'lobby';
  if (view.phase === 'roundEnd') return 'round-end';
  if (view.phase === 'gameOver') return 'game-over';
  switch (view.round?.phase) {
    case 'dealing':
      return 'dealing';
    case 'declaring':
      return 'declaring';
    case 'burying':
      return 'burying';
    case 'calling':
      return 'calling';
    case 'playing':
    case 'done':
      return 'playing';
    default:
      return 'none';
  }
}

export function describeView(view: View | null): string {
  if (view === null) return 'no view';
  const r = view.round;
  return `${view.phase}${r ? ` / ${r.phase}, dealer ${r.dealer}, turn ${r.turn}, tricks ${r.tricksPlayed}` : ''}`;
}

// Console errors and uncaught exceptions of a page, collected from now on.
export function watchConsole(page: Page, label: string): string[] {
  const errors: string[] = [];
  page.on('console', (msg) => {
    if (msg.type() === 'error') errors.push(`${label}: console.error: ${msg.text()}`);
  });
  page.on('pageerror', (error) => errors.push(`${label}: uncaught: ${error.message}`));
  return errors;
}

// ---------------------------------------------------------------------------
// Languages and screenshots

export async function langOf(page: Page): Promise<Lang> {
  const lang = await page.evaluate(() => document.documentElement.lang);
  return lang.startsWith('zh') ? 'zh' : 'en';
}

// Switches the interface language with the language switch on the screen.
export async function setLang(page: Page, lang: Lang): Promise<void> {
  if ((await langOf(page)) !== lang) await page.locator(`[data-action="lang-${lang}"]`).first().click();
  await expect(page.locator('html')).toHaveAttribute('lang', lang === 'zh' ? 'zh-CN' : 'en');
  // The top bar measures how many call pills fit after a re-render; the hand's
  // lifted cards animate. Let both settle.
  await page.waitForTimeout(200);
}

// Saves test-results/screens/<name>-en.png and <name>-zh.png: first in the
// page's current language, then in the other, and switches back.
export async function shoot(page: Page, name: string): Promise<void> {
  mkdirSync(SCREENS_DIR, { recursive: true });
  const first = await langOf(page);
  const second: Lang = first === 'en' ? 'zh' : 'en';
  await page.waitForTimeout(200);
  await page.screenshot({ path: join(SCREENS_DIR, `${name}-${first}.png`) });
  await setLang(page, second);
  await page.screenshot({ path: join(SCREENS_DIR, `${name}-${second}.png`) });
  await setLang(page, first);
}

// The same for something that covers the language switch (a sheet): for each
// language, switch first, then open it, check it, take the picture, close it.
export async function shootOpened(
  page: Page,
  name: string,
  open: () => Promise<void>,
  close: () => Promise<void>,
  check: () => Promise<void> = async () => {},
): Promise<void> {
  mkdirSync(SCREENS_DIR, { recursive: true });
  const first = await langOf(page);
  for (const lang of [first, first === 'en' ? 'zh' : 'en'] as const) {
    await setLang(page, lang);
    await open();
    await check();
    await page.waitForTimeout(200);
    await page.screenshot({ path: join(SCREENS_DIR, `${name}-${lang}.png`) });
    await close();
  }
  await setLang(page, first);
}

// ---------------------------------------------------------------------------
// Layout checks. Each returns a list of problems (empty when all is well), so
// a test can say what was wrong where.

// Nothing scrolls: not the document, and no scroll container inside the stage
// (except the ones named in `allowScroll`, by data-testid or class); the stage
// covers exactly the viewport; every control and every hand card lies inside it.
export async function layoutProblems(page: Page, allowScroll: readonly string[] = []): Promise<string[]> {
  return page.evaluate((allowed) => {
    const problems: string[] = [];
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const doc = document.scrollingElement ?? document.documentElement;
    if (doc.scrollHeight > vh) problems.push(`the document scrolls vertically (${doc.scrollHeight} > ${vh})`);
    if (doc.scrollWidth > vw) problems.push(`the document scrolls horizontally (${doc.scrollWidth} > ${vw})`);
    const stage = document.querySelector<HTMLElement>('[data-testid="stage"]');
    if (stage === null) return [...problems, 'no stage'];
    const box = stage.getBoundingClientRect();
    if (Math.abs(box.left) > 0.5 || Math.abs(box.top) > 0.5 || Math.abs(box.width - vw) > 1 || Math.abs(box.height - vh) > 1) {
      problems.push(`the stage is ${box.width}×${box.height} at ${box.left},${box.top}, not the viewport ${vw}×${vh}`);
    }
    const name = (el: Element): string => {
      const id = el.getAttribute('data-testid') ?? el.getAttribute('data-action');
      return `${el.tagName.toLowerCase()}${id ? `[${id}]` : ''}.${[...el.classList].join('.')}`;
    };
    const isAllowed = (el: Element): boolean =>
      allowed.some((a) => el.getAttribute('data-testid') === a || el.classList.contains(a) || el.closest(`[data-testid="${a}"], .${a}`) !== null);
    for (const el of stage.querySelectorAll<HTMLElement>('*')) {
      const style = getComputedStyle(el);
      const scrollY = style.overflowY === 'auto' || style.overflowY === 'scroll';
      const scrollX = style.overflowX === 'auto' || style.overflowX === 'scroll';
      if (!scrollX && !scrollY) continue;
      if (isAllowed(el)) continue;
      if (scrollY && el.scrollHeight > el.clientHeight + 1) problems.push(`${name(el)} scrolls vertically (${el.scrollHeight} > ${el.clientHeight})`);
      if (scrollX && el.scrollWidth > el.clientWidth + 1) problems.push(`${name(el)} scrolls horizontally (${el.scrollWidth} > ${el.clientWidth})`);
    }
    for (const el of stage.querySelectorAll<HTMLElement>('[data-action], [data-card-id], [data-testid="hand"], [data-testid="action-row"]')) {
      const r = el.getBoundingClientRect();
      if (r.width === 0 || r.height === 0 || getComputedStyle(el).visibility === 'hidden') continue;
      if (el.closest('[aria-hidden="true"]') !== null) continue;
      // Allowed scroll containers may hold controls below their fold.
      if (isAllowed(el)) continue;
      if (r.left < -0.5 || r.top < -0.5 || r.right > vw + 0.5 || r.bottom > vh + 0.5) {
        problems.push(`${name(el)} is outside the screen (${Math.round(r.left)},${Math.round(r.top)} to ${Math.round(r.right)},${Math.round(r.bottom)})`);
      }
    }
    return problems;
  }, allowScroll);
}

// Every hand card shows at least `min` px of its width (viewport px) that the
// next card of its row does not cover, and a tap at its left strip lands on it.
export async function handCardProblems(page: Page, min = MIN_CARD_STRIP): Promise<string[]> {
  return page.evaluate(
    ({ min, strip }) => {
      const problems: string[] = [];
      const cards = [...document.querySelectorAll<HTMLElement>('[data-testid="hand"] [data-card-id]')];
      // Cards of one row share their inline `top`; the lift of a chosen card is a transform.
      const rowOf = (el: HTMLElement) => el.style.top;
      cards.forEach((el, i) => {
        const r = el.getBoundingClientRect();
        const next = cards.slice(i + 1).find((other) => rowOf(other) === rowOf(el));
        const visible = next === undefined ? r.width : Math.min(r.right, next.getBoundingClientRect().left) - r.left;
        const id = el.getAttribute('data-card-id');
        if (visible < min) problems.push(`card ${id} shows only ${visible.toFixed(1)} px`);
        const hit = document.elementFromPoint(r.left + strip.x, r.top + strip.y);
        const card = hit?.closest('[data-card-id]') ?? null;
        if (card !== el) {
          const what = card !== null ? `card ${card.getAttribute('data-card-id')}` : hit !== null ? [hit.tagName.toLowerCase(), ...hit.classList].join('.') : 'nothing';
          problems.push(`a tap at card ${id}'s strip lands on ${what}`);
        }
      });
      return problems;
    },
    { min, strip: CARD_STRIP },
  );
}

// No two seat chips overlap, each lies inside the table area, and nothing
// inside a chip spills out of it.
export async function seatProblems(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const problems: string[] = [];
    const area = document.querySelector('[data-testid="table"]')?.getBoundingClientRect();
    const seats = [...document.querySelectorAll<HTMLElement>('[data-testid="table"] .seat')].map((el) => ({
      el,
      id: el.getAttribute('data-testid') ?? '?',
      r: el.getBoundingClientRect(),
    }));
    for (let i = 0; i < seats.length; i++) {
      const a = seats[i];
      if (a.el.scrollHeight > a.el.clientHeight + 1 || a.el.scrollWidth > a.el.clientWidth + 1) {
        problems.push(`${a.id}'s content spills out (${a.el.scrollWidth}×${a.el.scrollHeight} in ${a.el.clientWidth}×${a.el.clientHeight})`);
      }
      if (area && (a.r.left < area.left - 0.5 || a.r.top < area.top - 0.5 || a.r.right > area.right + 0.5 || a.r.bottom > area.bottom + 0.5)) {
        problems.push(`${a.id} sticks out of the table area`);
      }
      for (let j = i + 1; j < seats.length; j++) {
        const b = seats[j];
        const apart = a.r.right <= b.r.left + 0.5 || b.r.right <= a.r.left + 0.5 || a.r.bottom <= b.r.top + 0.5 || b.r.bottom <= a.r.top + 0.5;
        if (!apart) problems.push(`${a.id} overlaps ${b.id}`);
      }
    }
    return problems;
  });
}

// ---------------------------------------------------------------------------
// Joining

// The join step of /r/CODE: types the name and presses Join; resolves once the
// page has a seat.
export async function joinRoom(page: Page, code: string, name: string): Promise<View> {
  await page.goto(`/r/${code}`);
  await expect(page.getByTestId('join')).toBeVisible();
  await page.getByTestId('name-input').fill(name);
  await page.locator('[data-action="join-room"]').click();
  await expect(page.getByTestId('lobby').or(page.getByTestId('phase-round'))).toBeVisible();
  return waitForView(page, (v) => v.you !== null, 15_000, 'a seat');
}

// ---------------------------------------------------------------------------
// The seed-room script (tests/integration/seed-room.ts): scripted players in a
// room on the browser tests' server, leaving one seat for the browser.

export interface SeedRoom {
  code: string;
  output: string[];
  stop(): Promise<void>;
}

export async function seedRoom(baseURL: string, args: readonly string[]): Promise<SeedRoom> {
  const script = join(ROOT, 'tests', 'integration', 'seed-room.ts');
  const child: ChildProcess = spawn(process.execPath, [script, '--base', baseURL, ...args], {
    cwd: ROOT,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const output: string[] = [];
  let exited: string | null = null;
  child.once('exit', (code, signal) => (exited = `exited with code ${code}, signal ${signal}`));
  const code = await new Promise<string>((done, fail) => {
    const timer = setTimeout(() => fail(new Error(`seed-room printed no room code within 30 s:\n${output.join('')}`)), 30_000);
    const onData = (chunk: Buffer) => {
      output.push(chunk.toString());
      const match = /Room ([0-9A-Z]{4}):/.exec(output.join(''));
      if (match) {
        clearTimeout(timer);
        done(match[1]);
      }
    };
    child.stdout?.on('data', onData);
    child.stderr?.on('data', (chunk: Buffer) => output.push(chunk.toString()));
    child.once('exit', () => {
      clearTimeout(timer);
      fail(new Error(`seed-room ${exited}:\n${output.join('')}`));
    });
  });
  return {
    code,
    output,
    async stop() {
      if (exited !== null) return;
      const gone = new Promise<void>((done) => child.once('exit', () => done()));
      child.kill('SIGTERM');
      await Promise.race([gone, sleep(5000)]);
      if (exited === null) {
        child.kill('SIGKILL');
        await gone;
      }
    },
  };
}

// ---------------------------------------------------------------------------
// Acting through the interface

export type ActResult = 'none' | 'acted' | 'stale';

export interface ActOptions {
  // While the cards are dealt, act on a suggested declaration only this often
  // (so that declarations spread over the deal and the window).
  dealChance?: number;
  // Called once the cards are chosen or the calls set, before the confirming
  // button is pressed (to take a screenshot of the choice).
  beforeSubmit?: (suggestion: Suggestion, view: View) => Promise<void>;
}

// The page's state after a move was sent.
async function settle(page: Page, done: (v: View) => boolean, ms = 15_000): Promise<{ view: View | null; outcome: 'done' | 'refused' | 'timeout' }> {
  const deadline = Date.now() + ms;
  for (;;) {
    const { view, problem } = await page.evaluate(() => ({
      view: window.__shengji?.view() ?? null,
      problem: document.querySelector('[data-testid="hint-line"].problem') !== null,
    }));
    if (view !== null && done(view)) return { view, outcome: 'done' };
    if (problem) return { view, outcome: 'refused' };
    if (Date.now() > deadline) return { view, outcome: 'timeout' };
    await sleep(40);
  }
}

async function hintText(page: Page): Promise<string> {
  const hint = page.getByTestId('hint-line');
  return (await hint.count()) > 0 ? ((await hint.first().textContent()) ?? '') : '';
}

// A move that may lose a race (declaring, passing): the view it was decided on
// is no longer the room's when the room has another declaration since, or has
// left the deal and the window.
function movedOn(before: View, now: View | null): boolean {
  const a = before.round;
  const b = now?.round ?? null;
  if (a === null || b === null) return true;
  return b.declarations.length !== a.declarations.length || (b.phase !== 'dealing' && b.phase !== 'declaring');
}

async function tapCards(page: Page, cards: readonly CardId[]): Promise<void> {
  for (const id of cards) {
    await page.locator(`[data-testid="hand"] [data-card-id="${id}"]`).click({ position: CARD_STRIP });
  }
}

// The hand cards currently chosen (lifted), by id.
async function chosenCards(page: Page): Promise<number[]> {
  const ids = await page.locator('[data-testid="hand"] [data-card-id][aria-pressed="true"]').evaluateAll((els) =>
    els.map((el) => Number(el.getAttribute('data-card-id'))),
  );
  return ids.sort((a, b) => a - b);
}

const sorted = (cards: readonly number[]) => [...cards].sort((a, b) => a - b);

async function press(button: Locator): Promise<void> {
  await expect(button).toBeEnabled();
  await button.click();
}

export async function act(page: Page, options: ActOptions = {}): Promise<ActResult> {
  const got = await page.evaluate(() => {
    const handle = window.__shengji;
    const view = handle?.view() ?? null;
    return handle !== undefined && view !== null ? { view, suggestion: handle.suggest() } : null;
  });
  if (got === null) return 'none';
  const { view, suggestion } = got;
  const seat = view.you?.seat ?? -1;
  const round = view.round;
  if (round === null || seat < 0) return 'none';

  switch (suggestion.action) {
    case 'none':
      return 'none';

    case 'declare': {
      if (round.phase === 'dealing' && Math.random() >= (options.dealChance ?? 1)) return 'none';
      const kind = kindOf(suggestion.cards[0]);
      const count = suggestion.cards.length;
      const button = page.locator(`[data-action="declare-${suitOfKind(kind) ?? 'NT'}"]`);
      const choice = page.locator(`[data-action="declare-choice"][data-kind="${kind}"][data-count="${count}"]`);
      try {
        if (!(await button.isEnabled())) throw new Error('the declare button is off');
        if ((await button.getAttribute('aria-haspopup')) === 'menu') {
          if (!(await choice.isVisible())) await button.click({ timeout: 2000 });
          await choice.click({ timeout: 2000 });
        } else {
          await button.click({ timeout: 2000 });
        }
      } catch (error) {
        if (movedOn(view, await readView(page))) return 'stale';
        throw error;
      }
      const after = await settle(page, (v) => v.round?.declarations.some((d) => d.seat === seat && d.kind === kind && d.count === count) === true);
      if (after.outcome === 'done') return 'acted';
      if (movedOn(view, after.view)) return 'stale';
      throw new Error(`declaring ${count}× kind ${kind} was not taken (${after.outcome}): "${await hintText(page)}"`);
    }

    case 'pass': {
      try {
        await page.locator('[data-action="pass"]').click({ timeout: 2000 });
      } catch (error) {
        if (movedOn(view, await readView(page))) return 'stale';
        throw error;
      }
      // Taken: this seat has passed, unless a declaration since cleared every
      // pass or the window closed (either way the room has moved on).
      const after = await settle(page, (v) => v.round?.passed[seat] === true || movedOn(view, v));
      if (after.outcome === 'done') return 'acted';
      if (movedOn(view, after.view)) return 'stale';
      throw new Error(`passing was not taken (${after.outcome}): "${await hintText(page)}"`);
    }

    case 'bury': {
      await tapCards(page, suggestion.cards);
      expect(await chosenCards(page), 'the chosen cards are the ones tapped').toEqual(sorted(suggestion.cards));
      await expect(page.locator('[data-slot-card]')).toHaveCount(suggestion.cards.length);
      await options.beforeSubmit?.(suggestion, view);
      await press(page.locator('[data-action="bury"]'));
      const after = await settle(page, (v) => v.round?.phase !== 'burying');
      if (after.outcome !== 'done') throw new Error(`burying was not taken (${after.outcome}): "${await hintText(page)}"`);
      expect(sorted(after.view!.round!.buried), 'the dealer’s view holds the cards it buried').toEqual(sorted(suggestion.cards));
      return 'acted';
    }

    case 'call': {
      await setCalls(page, suggestion.calls);
      await options.beforeSubmit?.(suggestion, view);
      await press(page.locator('[data-action="call"]'));
      const after = await settle(page, (v) => v.round?.phase !== 'calling');
      if (after.outcome !== 'done') throw new Error(`calling was not taken (${after.outcome}): "${await hintText(page)}"`);
      const sent = after.view!.round!.calls.map((c): Call => ({ kind: c.kind, together: c.together, occurrence: c.occurrence }));
      expect(sent, 'the calls the room took are the ones set in the picker').toEqual(suggestion.calls);
      return 'acted';
    }

    case 'play': {
      await tapCards(page, suggestion.cards);
      expect(await chosenCards(page), 'the chosen cards are the ones tapped').toEqual(sorted(suggestion.cards));
      await options.beforeSubmit?.(suggestion, view);
      await press(page.locator('[data-action="play"]'));
      // Taken: cards left the hand. All of them, or, when a throw failed
      // (rules 9.2), only the forced part, the rest taken back.
      const after = await settle(page, (v) => v.round !== null && v.round.hand.length < round.hand.length);
      if (after.outcome !== 'done') throw new Error(`playing ${suggestion.cards.join(' ')} was not taken (${after.outcome}): "${await hintText(page)}"`);
      const left = round.hand.filter((id) => !after.view!.round!.hand.includes(id));
      if (left.length !== suggestion.cards.length) {
        const r = after.view!.round!;
        const failed = [r.trick, r.lastTrick].find((t) => t?.failedThrow?.seat === seat && t.leadSeat === seat)?.failedThrow ?? null;
        expect(failed, `a play that left only ${left.join(' ')} of ${suggestion.cards.join(' ')} in the trick is a failed throw`).not.toBeNull();
        expect(sorted(failed!.forced)).toEqual(sorted(left));
        expect(sorted(failed!.attempted)).toEqual(sorted(suggestion.cards.map(kindOf)));
      } else {
        expect(sorted(left)).toEqual(sorted(suggestion.cards));
      }
      return 'acted';
    }
  }
}

// Sets every friend call in the picker: the call's tile, then its card (rank
// and suit, or a joker), how many played together, and which copy.
async function setCalls(page: Page, calls: readonly Call[]): Promise<void> {
  for (const [i, call] of calls.entries()) {
    await page.locator(`[data-action="call-select-${i}"]`).click();
    await expect(page.locator(`[data-action="call-select-${i}"]`)).toHaveAttribute('aria-pressed', 'true');
    const suit = suitOfKind(call.kind);
    const rank = rankOfKind(call.kind);
    if (suit === null) {
      await page.locator(`[data-action="call-suit-${call.kind === 52 ? 'SJ' : 'BJ'}"]`).click();
    } else {
      await page.locator(`[data-action="call-rank-${rank}"]`).click();
      await page.locator(`[data-action="call-suit-${suit}"]`).click();
    }
    await page.locator(`[data-action="call-together-${call.together}"]`).click();
    await page.locator(`[data-action="call-copy-${call.occurrence}"]`).click();
    for (const action of [`call-together-${call.together}`, `call-copy-${call.occurrence}`]) {
      await expect(page.locator(`[data-action="${action}"]`)).toHaveAttribute('aria-pressed', 'true');
    }
  }
}

// Acts for the page until `until` holds for its view (checked before each move).
export async function playUntil(page: Page, until: (v: View) => boolean, options: ActOptions = {}, ms = 120_000): Promise<View> {
  const deadline = Date.now() + ms;
  for (;;) {
    const view = await readView(page);
    if (view !== null && until(view)) return view;
    if (Date.now() > deadline) throw new Error(`timed out after ${ms} ms acting for the page (${describeView(view)})`);
    const result = await act(page, options);
    if (result === 'none') await sleep(80);
  }
}
