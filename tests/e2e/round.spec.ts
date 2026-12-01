// The real interface in real browsers (plan Task 21; design section 9: "a
// browser test in which several browser windows play through at least one
// full round using the real interface").
//
// Every move is made through the interface (tests/e2e/helpers.ts act()): the
// cards are tapped and the buttons pressed; the moves themselves are the
// engine bot's suggestion for that player, from that player's own view.
// Screenshots of every phase, in English and Chinese, go to test-results/screens/.

import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import type { BrowserContext, Locator, Page } from '@playwright/test';
import { levelLabel } from '../../src/client/lib/cardLabel';
import { CODE_ALPHABET } from '../../src/room/codes';
import { NAME_MAX } from '../../src/room/presets';
import type { View } from '../../src/room/types';
import {
  DICTS,
  SCREENS_DIR,
  act,
  describeView,
  fill,
  handCardProblems,
  joinRoom,
  layoutProblems,
  phaseOf,
  playUntil,
  readView,
  seatProblems,
  seedRoom,
  setLang,
  shoot,
  shootOpened,
  waitForView,
  watchConsole,
} from './helpers';
import type { ScreenPhase } from './helpers';

const { en, zh } = DICTS;
const NAMES = ['Ann', 'Bo', 'Cy', 'Di'];

const sleep = (ms: number) => new Promise<void>((done) => setTimeout(done, ms));

// Everything at the table where it should be: nothing scrolls, every control
// is on screen, every hand card can be tapped, no two seat chips overlap.
async function expectTableFits(page: Page, what: string): Promise<void> {
  expect(await layoutProblems(page), `${what}: layout`).toEqual([]);
  expect(await handCardProblems(page), `${what}: hand cards`).toEqual([]);
  expect(await seatProblems(page), `${what}: seat chips`).toEqual([]);
}

// The longest announcements a table can make, with the longest names the room
// allows, in both languages. Each must show whole over the bar: cut short, the
// first to go is who deals or who could beat the throw.
function longestToasts(): string[] {
  const texts: string[] = [];
  for (const dict of [en, zh]) {
    for (const name of ['W'.repeat(NAME_MAX), '龘'.repeat(NAME_MAX)]) {
      texts.push(fill(dict['toast.trumpFlipped'], { trump: dict['table.noTrump'], name }));
      texts.push(fill(dict['toast.throwFailed'], { name, beater: name }));
    }
  }
  return texts;
}

// Each text as a toast of its own in the table's toast row (the toasts showing
// are set aside for the measurement): those that are cut short or off screen.
async function cutToasts(page: Page, texts: string[]): Promise<string[]> {
  return page.evaluate((all) => {
    const row = document.querySelector('[data-testid="toasts"]');
    if (!(row instanceof HTMLElement)) return ['there is no toast row'];
    const showing = [...row.children].filter((child): child is HTMLElement => child instanceof HTMLElement);
    const before = showing.map((child) => child.style.display);
    for (const child of showing) child.style.display = 'none';
    const problems: string[] = [];
    for (const text of all) {
      const toast = document.createElement('div');
      toast.className = 'toast';
      toast.textContent = text;
      row.append(toast);
      const box = toast.getBoundingClientRect();
      if (toast.scrollWidth > toast.clientWidth) problems.push(`cut short: ${text} (${toast.scrollWidth} px in ${toast.clientWidth})`);
      else if (box.left < 0 || box.right > window.innerWidth) problems.push(`off screen: ${text} (${Math.round(box.left)} to ${Math.round(box.right)})`);
      toast.remove();
    }
    showing.forEach((child, i) => {
      child.style.display = before[i];
    });
    return problems;
  }, texts);
}

// What the end screen should say about a seat's level (RoundEnd PlayerRow).
function levelText(view: View, seat: number): string {
  const round = view.round!;
  const result = round.result!;
  const before = round.levels[seat];
  const after = result.levelsAfter[seat];
  if (result.passedA.includes(seat)) return fill(en['end.passedA'], { from: levelLabel(before) });
  if (after > before) return fill(en['end.levelUp'], { from: levelLabel(before), to: levelLabel(after) });
  return fill(en['seat.level'], { level: levelLabel(after) });
}

// The result as docs/rules.md 11.1–11.4 work it out from the round's numbers.
function expectResultFollowsTheRules(view: View): void {
  const round = view.round!;
  const result = round.result!;
  const math = view.math!;
  const players = view.players.length;
  const dealerSide = [round.dealer!, ...round.friends];
  const attackers = view.players.map((_, seat) => seat).filter((seat) => !dealerSide.includes(seat));
  // 11.2: P is the attackers' piles plus the kitty bonus.
  const piles = attackers.reduce((sum, seat) => sum + round.piles[seat], 0);
  expect(result.trickPoints).toBe(piles);
  expect(result.attackerPoints).toBe(result.trickPoints + result.kittyBonus);
  // 11.1: the kitty counts, multiplied by the cards led to the last trick, only when an attacker won it.
  const last = round.lastTrick!;
  const ledCards = last.plays[0].cards.length;
  expect(result.multiplier).toBe(ledCards);
  expect(result.kittyBonus).toBe(attackers.includes(last.winning) ? result.kittyPoints * ledCards : 0);
  // 11.3
  const P = result.attackerPoints;
  const T = math.threshold;
  const S = math.step;
  expect(result.dealerSideWins).toBe(P < T);
  const gain = P >= T ? Math.floor((P - T) / S) : P === 0 ? 3 : P < S ? 2 : 1;
  expect(result.gain).toBe(gain);
  const winners = P < T ? dealerSide : attackers;
  expect(result.winningSeats).toEqual([...winners].sort((a, b) => a - b));
  for (let seat = 0; seat < players; seat++) {
    const raised = round.levels[seat] + (winners.includes(seat) ? gain : 0);
    expect(result.levelsAfter[seat]).toBe(Math.min(14, raised));
  }
  // 11.4: the next player after the dealer, in play order, on the winning side.
  let next = round.dealer!;
  do next = (next + 1) % players;
  while (!winners.includes(next));
  expect(result.nextDealer).toBe(next);
}

test('four players play a full round through the interface', async ({ browser }) => {
  const contexts: BrowserContext[] = [];
  const pages: Page[] = [];
  const errors: string[][] = [];
  try {
    for (const name of NAMES) {
      const context = await browser.newContext();
      const page = await context.newPage();
      contexts.push(context);
      pages.push(page);
      errors.push(watchConsole(page, name));
    }
    const host = pages[0];

    // The first player creates a room from the home page.
    await host.goto('/');
    await expect(host.getByTestId('home')).toBeVisible();
    await host.getByTestId('name-input').fill(NAMES[0]);
    await host.locator('[data-action="create-room"]').click();
    await expect(host).toHaveURL(/\/r\/[0-9A-Z]{4}$/);
    const code = new URL(host.url()).pathname.split('/').pop()!;
    // The join step remembers the name typed on the home page.
    await expect(host.getByTestId('join')).toBeVisible();
    await expect(host.getByTestId('name-input')).toHaveValue(NAMES[0]);
    await host.locator('[data-action="join-room"]').click();
    await expect(host.getByTestId('lobby')).toBeVisible();
    await expect(host.getByTestId('room-code')).toHaveText(code);

    // The others open the invite link and join; everyone sees the four seats.
    for (let i = 1; i < pages.length; i++) await joinRoom(pages[i], code, NAMES[i]);
    for (const page of pages) {
      await expect(page.locator('.seat-list [data-seat-row]')).toHaveCount(4);
      await expect(page.locator('.seat-list .seat-name')).toHaveText(NAMES);
    }
    // Only the host can start.
    await expect(pages[1].locator('[data-action="start"]')).toHaveCount(0);

    // The host picks the fast dealing speed; every page follows.
    await host.locator('[data-action="speed-fast"]').click();
    for (const page of pages) await expect(page.locator('[data-action="speed-fast"]')).toHaveAttribute('aria-pressed', 'true');
    expect(await layoutProblems(host), 'lobby').toEqual([]);
    await shoot(host, 'lobby');
    await shoot(pages[1], 'lobby-guest');
    await host.locator('[data-action="start"]').click();
    for (const page of pages) await expect(page.getByTestId('phase-round')).toBeVisible();

    // Each page makes its own moves when they are its to make, until every
    // page shows the end of the round.
    const shot = new Set<string>();
    const once = async (key: string, run: () => Promise<void>): Promise<void> => {
      if (shot.has(key)) return;
      shot.add(key);
      await run();
    };
    // The first sight of each phase is checked and photographed before
    // anyone acts in it (a declaration window where everyone passes at once
    // lasts one round of moves).
    const observe = async (): Promise<(View | null)[]> => {
      const views = await Promise.all(pages.map(readView));
      const phase: ScreenPhase = phaseOf(views[0]);
      const round = views[0]?.round ?? null;
      if (phase === 'dealing' && round !== null && round.dealt >= 12) {
        await once('dealing', async () => {
          await expectTableFits(host, 'dealing');
          await shoot(host, 'round-dealing');
        });
      }
      if (phase === 'declaring') {
        await once('declaring', async () => {
          const i = views.findIndex((v) => v?.round !== null && v?.you !== null && !v!.round!.passed[v!.you!.seat]);
          const page = pages[Math.max(0, i)];
          await expectTableFits(page, 'declaring');
          await shoot(page, 'round-declaring');
        });
      }
      if (phase === 'burying' || phase === 'calling') {
        await once(`${phase}-wait`, async () => {
          const i = views.findIndex((v) => v?.round?.dealer !== v?.you?.seat);
          await expectTableFits(pages[i], `${phase}, waiting`);
          await shoot(pages[i], `round-${phase}-wait`);
        });
      }
      return views;
    };
    let lastSeq = -1;
    let lastProgress = Date.now();
    for (;;) {
      const views = await observe();
      if (views.every((v) => v?.phase === 'roundEnd')) break;
      const seq = Math.max(...views.map((v) => v?.seq ?? -1));
      if (seq !== lastSeq) {
        lastSeq = seq;
        lastProgress = Date.now();
      } else if (Date.now() - lastProgress > 45_000) {
        throw new Error(`no progress for 45 s: ${views.map(describeView).join(' | ')}`);
      }

      for (const [i, page] of pages.entries()) {
        if (i > 0) await observe();
        await act(page, {
          dealChance: 0.25,
          beforeSubmit: async (suggestion, view) => {
            if (suggestion.action === 'bury') {
              await once('burying', async () => {
                await expectTableFits(page, 'burying');
                await shoot(page, 'round-burying');
              });
            } else if (suggestion.action === 'call') {
              await once('calling', async () => {
                expect(await layoutProblems(page), 'calling').toEqual([]);
                await shoot(page, 'round-calling');
              });
            } else if (suggestion.action === 'play' && view.round!.tricksPlayed >= 1 && (view.round!.trick?.plays.length ?? 0) >= 2) {
              await once('playing', async () => {
                await expectTableFits(page, 'playing');
                await shoot(page, 'round-playing');
              });
            }
          },
        });
      }
    }
    expect([...shot].sort()).toEqual(
      ['burying', 'burying-wait', 'calling', 'calling-wait', 'dealing', 'declaring', 'playing'].sort(),
    );

    // Every page shows the end of the round, with the same numbers.
    const views = (await Promise.all(pages.map(readView))) as View[];
    const result = views[0].round!.result!;
    for (const view of views) {
      expect(view.round!.result).toEqual(result);
      expect(view.round!.levels).toEqual(views[0].round!.levels);
    }
    expectResultFollowsTheRules(views[0]);
    const threshold = views[0].math!.threshold;
    const next = result.nextDealer;
    const nextLevel = levelLabel(result.levelsAfter[next]);
    for (const [i, page] of pages.entries()) {
      await expect(page.getByTestId('phase-roundEnd')).toBeVisible();
      // The same total against the same threshold…
      await expect(page.getByTestId('end-total').locator('b')).toHaveText([String(result.attackerPoints), String(threshold)]);
      await expect(page.getByTestId('end-caught').locator('b')).toHaveText([String(result.trickPoints)]);
      // …the same level changes for every seat…
      for (let seat = 0; seat < NAMES.length; seat++) {
        await expect(page.getByTestId(`end-row-${seat}`).locator('.end-lv')).toHaveText(levelText(views[0], seat));
      }
      // …the same next dealer, named, or "you" on that player's own page…
      const nextText = views[i].you!.seat === next ? fill(en['end.nextYou'], { level: nextLevel }) : fill(en['end.next'], { name: NAMES[next], level: nextLevel });
      await expect(page.getByTestId('next-dealer')).toHaveText(nextText);
      // …and the buried cards face up.
      await expect(page.locator('[data-testid="kitty"] [data-kitty-card]')).toHaveCount(views[0].math!.kitty);
      expect(await layoutProblems(page), `round end, ${NAMES[i]}`).toEqual([]);
    }
    await shoot(host, 'round-end');
    await shoot(pages[1], 'round-end-guest');

    // The host starts the next round: the next dealer deals at their new level (rules 11.4).
    await expect(pages[1].locator('[data-action="next-round"]')).toHaveCount(0);
    await host.locator('[data-action="next-round"]').click();
    for (const page of pages) {
      const view = await waitForView(page, (v) => v.phase === 'round' && v.roundNumber === 2, 15_000, 'round 2');
      expect(view.round!.dealer).toBe(next);
      expect(view.round!.level).toBe(result.levelsAfter[next]);
      expect(view.players.map((p) => p.level)).toEqual(result.levelsAfter);
      await expect(page.getByTestId('phase-round')).toBeVisible();
    }

    expect(errors.flat(), 'console errors').toEqual([]);
  } finally {
    for (const context of contexts) await context.close();
  }
});

test('the interface works in Chinese', async ({ page }) => {
  const errors = watchConsole(page, 'zh');
  await page.goto('/');
  await expect(page.locator('[data-action="create-room"]')).toHaveText(en['home.create']);

  // Switch the language on the home page.
  await page.locator('[data-action="lang-zh"]').click();
  await expect(page.locator('html')).toHaveAttribute('lang', 'zh-CN');
  await expect(page.locator('[data-action="create-room"]')).toHaveText(zh['home.create']);
  await expect(page.locator('[data-action="join-room"]')).toHaveText(zh['home.join']);
  await page.getByTestId('name-input').fill('小明');
  await page.locator('[data-action="create-room"]').click();

  // The join step and the lobby are in Chinese.
  await expect(page.getByTestId('join')).toBeVisible();
  await expect(page.locator('[data-action="join-room"]')).toHaveText(zh['join.join']);
  await page.locator('[data-action="join-room"]').click();
  await expect(page.getByTestId('lobby')).toBeVisible();
  const lobbyInChinese = async () => {
    await expect(page.locator('[data-action="start"]')).toHaveText(zh['lobby.start']);
    await expect(page.locator('[data-action="copy-link"]')).toContainText(zh['lobby.copy']);
    await expect(page.locator('[data-action="speed-fast"]')).toHaveText(zh['speed.fast']);
    await expect(page.getByTestId('table-math')).toHaveText(fill(zh['lobby.needPlayers'], { n: 4 }));
    await expect(page.locator('.seat-list')).toContainText('小明');
    await expect(page.locator('[data-action="lang-zh"]')).toHaveAttribute('aria-pressed', 'true');
    // No English is left on the screen: apart from the room code and the "EN"
    // of the language switch, no word of Latin letters.
    const words = await page.getByTestId('stage').evaluate((stage) => {
      const found: string[] = [];
      const walker = document.createTreeWalker(stage, NodeFilter.SHOW_TEXT);
      for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
        const el = node.parentElement;
        if (el === null || el.closest('[aria-hidden="true"], [data-testid="room-code"], [data-action="lang-en"]') !== null) continue;
        found.push(...(node.textContent?.match(/[A-Za-z]{2,}/g) ?? []));
      }
      return found;
    });
    expect(words).toEqual([]);
  };
  await lobbyInChinese();
  await shoot(page, 'lobby-alone');

  // A reload keeps the language.
  await page.reload();
  await expect(page.getByTestId('lobby')).toBeVisible();
  await expect(page.locator('html')).toHaveAttribute('lang', 'zh-CN');
  await lobbyInChinese();

  // And switching back works on the lobby too.
  await setLang(page, 'en');
  await expect(page.locator('[data-action="start"]')).toHaveText(en['lobby.start']);
  expect(errors).toEqual([]);
});

// Opening a room that does not exist logs two errors no page code can
// suppress (the refused WebSocket handshake and the 404 of the room check), so
// this test, unlike the others, does not ask for a clean console.
test('an unknown room code is turned away', async ({ page, request }) => {
  let code = '';
  do code = Array.from({ length: 4 }, () => CODE_ALPHABET[Math.floor(Math.random() * CODE_ALPHABET.length)]).join('');
  while ((await request.get(`/api/rooms/${code}`)).status() !== 404);

  // From the home page: typed in lower case, looked up, refused.
  await page.goto('/');
  await page.getByTestId('join-code').fill(code.toLowerCase());
  await page.locator('[data-action="join-room"]').click();
  await expect(page.locator('.form-problem')).toHaveText(en['error.no-room']);
  await expect(page.getByTestId('home')).toBeVisible();
  // A code with look-alike characters is refused before asking.
  await page.getByTestId('join-code').fill('O0I1');
  await page.locator('[data-action="join-room"]').click();
  await expect(page.locator('.form-problem')).toHaveText(en['home.badCode']);

  // From an invite link: the room is missing, with a way home.
  await page.goto(`/r/${code.toLowerCase()}`);
  await expect(page.getByTestId('room-missing')).toBeVisible();
  await expect(page.getByTestId('room-missing')).toContainText(fill(en['room.missing.body'], { code }));
  await expect(page).toHaveURL(new RegExp(`/r/${code}$`));
  await page.locator('[data-action="go-home"]').click();
  await expect(page.getByTestId('home')).toBeVisible();
  await expect(page).toHaveURL(/\/$/);
});

test('the host removes a player from the lobby with two taps', async ({ browser }) => {
  const hostContext = await browser.newContext();
  const guestContext = await browser.newContext();
  try {
    const host = await hostContext.newPage();
    const guest = await guestContext.newPage();
    const errors = [watchConsole(host, 'host'), watchConsole(guest, 'guest')];
    await host.goto('/');
    await host.getByTestId('name-input').fill('Ann');
    await host.locator('[data-action="create-room"]').click();
    await host.locator('[data-action="join-room"]').click();
    await expect(host.getByTestId('lobby')).toBeVisible();
    const code = (await host.getByTestId('room-code').textContent())!;
    const joined = await joinRoom(guest, code, 'Bo');
    const remove = host.locator(`[data-action="remove-${joined.you!.id}"]`);
    await expect(host.locator('.seat-list [data-seat-row]')).toHaveCount(2);

    // The first tap only arms the button.
    await remove.click();
    await expect(remove).toHaveText(en['lobby.removeConfirm']);
    await sleep(500);
    await expect(host.locator('.seat-list [data-seat-row]')).toHaveCount(2);
    await expect(guest.getByTestId('lobby')).toBeVisible();

    // The second removes the player, who is back at the join step.
    await remove.click();
    await expect(host.locator('.seat-list [data-seat-row]')).toHaveCount(1);
    await expect(guest.getByTestId('join')).toBeVisible();
    expect(errors.flat()).toEqual([]);
  } finally {
    await hostContext.close();
    await guestContext.close();
  }
});

test.describe('at the smallest phone size, 667 × 320', () => {
  test.use({ viewport: { width: 667, height: 320 } });

  test('nothing scrolls at the phone size during play', async ({ page, baseURL }) => {
    // Three scripted players; the browser is the host and deals the first round.
    const seed = await seedRoom(baseURL!, ['--players', '4', '--host', 'you', '--dealer', 'you', '--no-next']);
    try {
      const errors = watchConsole(page, 'you');
      await joinRoom(page, seed.code, 'Tess');
      await expect(page.locator('.seat-list [data-seat-row]')).toHaveCount(4, { timeout: 30_000 });
      await page.locator('[data-action="speed-fast"]').click();
      await expect(page.locator('[data-action="speed-fast"]')).toHaveAttribute('aria-pressed', 'true');

      const checked: ScreenPhase[] = [];
      const check = async (phase: ScreenPhase, allowScroll: string[] = []) => {
        expect(await layoutProblems(page, allowScroll), phase).toEqual([]);
        expect(await handCardProblems(page), `${phase}: hand cards`).toEqual([]);
        expect(await seatProblems(page), `${phase}: seat chips`).toEqual([]);
        if (phase === 'playing') expect(await cutToasts(page, longestToasts()), 'the longest announcements').toEqual([]);
        await shoot(page, `phone-${phase}`);
        checked.push(phase);
      };
      await check('lobby');
      await page.locator('[data-action="start"]').click();

      let sheets = false;
      let chosen = false;
      for (const deadline = Date.now() + 360_000; ; ) {
        if (Date.now() > deadline) throw new Error(`the round did not end in time (${describeView(await readView(page))})`);
        const view = await readView(page);
        const phase = phaseOf(view);
        const round = view?.round ?? null;
        const ready = phase !== 'none' && (phase !== 'dealing' || (round !== null && round.dealt >= 10));
        if (ready && !checked.includes(phase)) await check(phase);
        if (phase === 'round-end') break;
        // The sheets fit too: the levels, the last trick and the dealer's buried cards.
        if (phase === 'playing' && !sheets && round !== null && round.lastTrick !== null && round.turn === view!.you!.seat) {
          sheets = true;
          for (const [action, name] of [
            ['levels', 'levels'],
            ['last-trick', 'last-trick'],
            ['buried', 'buried'],
          ] as const) {
            await shootOpened(
              page,
              `phone-sheet-${name}`,
              async () => {
                await page.locator(`[data-action="${action}"]`).first().click();
                await expect(page.locator('[role="dialog"]')).toBeVisible();
              },
              async () => {
                await page.locator('[data-action="close-sheet"]').click();
                await expect(page.locator('[role="dialog"]')).toHaveCount(0);
              },
              async () => {
                expect(await layoutProblems(page, ['sheet-body']), `the ${name} sheet`).toEqual([]);
              },
            );
          }
        }
        const result = await act(page, {
          dealChance: 0.3,
          beforeSubmit: async (suggestion) => {
            // The room can reach burying or calling between this loop's look
            // at the view and act()'s own: such a phase is checked here, before
            // the browser's move ends it.
            const acting: ScreenPhase | null = suggestion.action === 'bury' ? 'burying' : suggestion.action === 'call' ? 'calling' : null;
            if (acting !== null && !checked.includes(acting)) await check(acting);
            if (suggestion.action === 'play' && !chosen) {
              chosen = true;
              expect(await layoutProblems(page), 'playing, cards chosen').toEqual([]);
              expect(await handCardProblems(page), 'playing, cards chosen: hand cards').toEqual([]);
            }
          },
        });
        if (result === 'none') await sleep(80);
      }
      expect(sheets, 'the sheets were opened').toBe(true);
      expect(chosen, 'cards were chosen and played').toBe(true);
      for (const phase of ['lobby', 'dealing', 'declaring', 'burying', 'calling', 'playing', 'round-end'] as const) {
        expect(checked, `checked ${phase}`).toContain(phase);
      }
      expect(errors).toEqual([]);
    } finally {
      await seed.stop();
    }
  });
});

test('a player who reloads mid-trick is back in their seat', async ({ page, baseURL }) => {
  const seed = await seedRoom(baseURL!, ['--players', '4', '--no-next']);
  try {
    const errors = watchConsole(page, 'you');
    await joinRoom(page, seed.code, 'Tess');

    // Play (through the interface) until it is this player's turn in the middle of a trick.
    const midTrick = (v: View) => v.round?.phase === 'playing' && v.round.turn === v.you?.seat && (v.round.trick?.plays.length ?? 0) >= 1;
    const before = await playUntil(page, midTrick, { dealChance: 0.2 }, 180_000);
    const seat = before.you!.seat;
    const handIds = () => page.locator('[data-testid="hand"] [data-card-id]').evaluateAll((els) => els.map((el) => el.getAttribute('data-card-id')));
    const trickIds = () => page.locator('[data-trick-card]').evaluateAll((els) => els.map((el) => el.getAttribute('data-trick-card')));
    const shownHand = await handIds();
    const shownTrick = await trickIds();
    expect(shownTrick.length).toBeGreaterThan(0);

    await page.reload();
    await expect(page.getByTestId('phase-round')).toBeVisible();
    const after = await waitForView(page, (v) => v.round?.phase === 'playing' && v.you !== null, 15_000, 'the table again');

    // The same seat, the same hand in the same order, the same trick, still this player's turn.
    expect(after.you).toEqual(before.you);
    expect(after.seq).toBe(before.seq);
    expect(after.round!.hand).toEqual(before.round!.hand);
    expect(after.round!.trick).toEqual(before.round!.trick);
    expect(after.round!.turn).toBe(seat);
    expect(after.players[seat].online).toBe(true);
    expect(await handIds()).toEqual(shownHand);
    expect(await trickIds()).toEqual(shownTrick);
    await expect(page.getByTestId('your-turn')).toBeVisible();

    // And the game goes on: this player plays, and the turn moves on.
    expect(await act(page)).toBe('acted');
    await waitForView(page, (v) => v.round !== null && (v.round.turn !== seat || v.round.tricksPlayed > before.round!.tricksPlayed), 15_000, 'the turn to move on');
    expect(errors).toEqual([]);
  } finally {
    await seed.stop();
  }
});

// Task 21 review: the toast fix (a toast follows a language switch) checked in
// the browser, not only in the pure helper: the claim notice on the returning
// device turns Chinese when the table is switched to Chinese while it shows.
test.describe('review probes', () => {
  test('a toast that is showing switches language with the table', async ({ browser, baseURL }) => {
    const seed = await seedRoom(baseURL!, ['--players', '4', '--no-next']);
    const phone = await browser.newContext();
    const laptop = await browser.newContext();
    try {
      const first = await phone.newPage();
      const errors = [watchConsole(first, 'phone')];
      await joinRoom(first, seed.code, 'Tess');
      const me = (await waitForView(first, (v) => v.phase === 'round', 30_000, 'the game to start')).you!;
      await first.close();

      const laptopPage = await laptop.newPage();
      errors.push(watchConsole(laptopPage, 'laptop'));
      await laptopPage.goto(`/r/${seed.code}`);
      await laptopPage.locator(`[data-action="claim-${me.id}"]`).click();
      await expect(laptopPage.getByTestId('phase-round')).toBeVisible();

      const back = await phone.newPage();
      errors.push(watchConsole(back, 'phone again'));
      await back.goto(`/r/${seed.code}`);
      await expect(back.getByTestId('phase-round')).toBeVisible();
      await expect(back.getByTestId('toasts')).toContainText(en['toast.claimedYou']);
      await setLang(back, 'zh');
      await expect(back.getByTestId('toasts')).toContainText(zh['toast.claimedYou'], { timeout: 3000 });
      await expect(back.getByTestId('toasts')).not.toContainText(en['toast.claimedYou']);
      await setLang(back, 'en');
      await expect(back.getByTestId('toasts')).toContainText(en['toast.claimedYou'], { timeout: 3000 });
      expect(errors.flat()).toEqual([]);
    } finally {
      await phone.close();
      await laptop.close();
      await seed.stop();
    }
  });
});

test('a seat taken back from a new device does not lock out the old one', async ({ browser, baseURL }) => {
  const seed = await seedRoom(baseURL!, ['--players', '4', '--no-next']);
  const phone = await browser.newContext();
  const laptop = await browser.newContext();
  try {
    const first = await phone.newPage();
    const errors = [watchConsole(first, 'phone')];
    await joinRoom(first, seed.code, 'Tess');
    const me = (await waitForView(first, (v) => v.phase === 'round', 30_000, 'the game to start')).you!;
    // The phone goes away: the seat is offline.
    await first.close();

    // On the laptop the join step offers that seat, and only that one (the
    // scripted players are online).
    const laptopPage = await laptop.newPage();
    errors.push(watchConsole(laptopPage, 'laptop'));
    await laptopPage.goto(`/r/${seed.code}`);
    await expect(laptopPage.getByTestId('join')).toBeVisible();
    await expect(laptopPage.locator('[data-action^="claim-"]')).toHaveCount(1);
    await expect(laptopPage.locator(`[data-action="claim-${me.id}"]`)).toHaveText('Tess');
    await laptopPage.locator(`[data-action="claim-${me.id}"]`).click();
    await expect(laptopPage.getByTestId('phase-round')).toBeVisible();
    expect((await waitForView(laptopPage, (v) => v.you !== null, 15_000, 'the seat')).you).toEqual(me);

    // The phone comes back: still in its seat, with the same cards, and told
    // that the seat was taken from another device. The laptop, new to the
    // room, was not told about its own claim.
    const back = await phone.newPage();
    errors.push(watchConsole(back, 'phone again'));
    await back.goto(`/r/${seed.code}`);
    await expect(back.getByTestId('phase-round')).toBeVisible();
    expect((await waitForView(back, (v) => v.you !== null, 15_000, 'the seat')).you).toEqual(me);
    await expect(back.getByTestId('toasts')).toContainText(en['toast.claimedYou']);
    await expect(laptopPage.getByTestId('toasts')).not.toContainText(en['toast.claimedYou']);
    for (let tries = 0; ; tries++) {
      const [a, b] = await Promise.all([readView(back), readView(laptopPage)]);
      if (a !== null && b !== null && a.seq === b.seq) {
        expect(a.round!.hand).toEqual(b.round!.hand);
        expect(a.players[me.seat].online).toBe(true);
        break;
      }
      if (tries > 100) throw new Error('the two devices never showed the same moment');
      await sleep(50);
    }
    expect(errors.flat()).toEqual([]);
  } finally {
    await phone.close();
    await laptop.close();
    await seed.stop();
  }
});

// Task 22b (final review: client-1, client-2, client-3).
test.describe('client robustness', () => {
  // Where the keyboard focus is: in the open sheet or not, and on what.
  const focusOf = (page: Page) =>
    page.evaluate(() => {
      const el = document.activeElement;
      return {
        inDialog: el?.closest('[role="dialog"]') != null,
        action: el?.getAttribute('data-action') ?? null,
        tag: el?.tagName.toLowerCase() ?? null,
      };
    });
  const userSelect = (locator: Locator) => locator.evaluate((el) => getComputedStyle(el).userSelect);

  test('a sheet keeps the keyboard focus inside it and gives it back on closing', async ({ page, baseURL }) => {
    const seed = await seedRoom(baseURL!, ['--players', '4', '--no-next', '--speed', 'slow']);
    try {
      const errors = watchConsole(page, 'you');
      await joinRoom(page, seed.code, 'Tess');
      await expect(page.getByTestId('phase-round')).toBeVisible({ timeout: 30_000 });
      const levels = page.locator('[data-action="levels"]');
      const dialog = page.locator('[role="dialog"]');

      // Opened from the keyboard: the focus moves to Close, and shows.
      await levels.focus();
      await page.keyboard.press('Enter');
      await expect(dialog).toBeVisible();
      expect(await focusOf(page)).toEqual({ inDialog: true, action: 'close-sheet', tag: 'button' });
      const ring = await page.locator('[data-action="close-sheet"]').evaluate((el) => {
        const style = getComputedStyle(el);
        return { style: style.outlineStyle, width: style.outlineWidth };
      });
      expect(ring.style).not.toBe('none');
      expect(parseFloat(ring.width)).toBeGreaterThan(0);
      mkdirSync(SCREENS_DIR, { recursive: true });
      await page.screenshot({ path: join(SCREENS_DIR, 'sheet-keyboard-focus-en.png') });

      // Tab and Shift+Tab go round inside the sheet, never out of it, while
      // the deal goes on behind it.
      for (const key of ['Tab', 'Tab', 'Tab', 'Shift+Tab', 'Shift+Tab', 'Shift+Tab', 'Shift+Tab', 'Tab']) {
        await page.keyboard.press(key);
        expect((await focusOf(page)).inDialog, `the focus after ${key}`).toBe(true);
      }

      // Close, pressed from the keyboard, gives the focus back to the levels button.
      await page.locator('[data-action="close-sheet"]').focus();
      await page.keyboard.press('Enter');
      await expect(dialog).toHaveCount(0);
      expect(await focusOf(page)).toEqual({ inDialog: false, action: 'levels', tag: 'button' });
      await page.screenshot({ path: join(SCREENS_DIR, 'sheet-keyboard-focus-back-en.png') });

      // So does Escape, after opening it again from the button that has the focus.
      await page.keyboard.press('Enter');
      await expect(dialog).toBeVisible();
      expect((await focusOf(page)).action).toBe('close-sheet');
      await page.keyboard.press('Escape');
      await expect(dialog).toHaveCount(0);
      expect((await focusOf(page)).action).toBe('levels');
      expect(errors).toEqual([]);
    } finally {
      await seed.stop();
    }
  });

  test('a long press selects nothing at the table; the name field and the room code stay selectable', async ({ page, baseURL }) => {
    const seed = await seedRoom(baseURL!, ['--players', '4', '--host', 'you', '--no-next', '--speed', 'slow']);
    try {
      const errors = watchConsole(page, 'you');
      await page.goto(`/r/${seed.code}`);
      await expect(page.getByTestId('join')).toBeVisible();

      // The name field: selectable, and it still takes typing, key by key.
      const name = page.getByTestId('name-input');
      expect(await userSelect(name)).not.toBe('none');
      await name.fill('');
      await name.pressSequentially('Tess');
      await expect(name).toHaveValue('Tess');
      await name.selectText();
      expect(await name.evaluate((el: HTMLInputElement) => [el.selectionStart, el.selectionEnd])).toEqual([0, 4]);
      expect(await userSelect(page.locator('.join-title'))).toBe('none');
      await page.locator('[data-action="join-room"]').click();
      await expect(page.getByTestId('lobby')).toBeVisible();

      // The lobby: its room code can be copied by hand; the seat names cannot be selected.
      expect(await userSelect(page.getByTestId('room-code'))).not.toBe('none');
      expect(await userSelect(page.locator('.seat-list .seat-name').first())).toBe('none');
      await expect(page.locator('.seat-list [data-seat-row]')).toHaveCount(4, { timeout: 30_000 });
      await page.locator('[data-action="start"]').click();
      await expect(page.getByTestId('phase-round')).toBeVisible();
      await waitForView(page, (v) => v.round !== null && v.round.dealt >= 2, 30_000, 'the deal');

      // The table: nothing there is selectable.
      const table: [string, Locator][] = [
        ['a seat name', page.locator('[data-testid="table"] .seat .seat-name').first()],
        ['the hint line', page.getByTestId('hint-line')],
        ['the top bar', page.getByTestId('top-bar')],
        ['a hand card', page.locator('[data-testid="hand"] [data-card-id]').first()],
      ];
      for (const [what, locator] of table) expect(await userSelect(locator), what).toBe('none');
      // A double click, which would select a word, selects nothing.
      await page.evaluate(() => window.getSelection()?.removeAllRanges());
      await page.getByTestId('hint-line').dblclick();
      await page.locator('[data-testid="table"] .seat .seat-name').first().dblclick();
      expect(await page.evaluate(() => window.getSelection()?.toString() ?? '')).toBe('');
      expect(errors).toEqual([]);
    } finally {
      await seed.stop();
    }
  });

  test('a double tap on Join, or Enter twice, sends one join', async ({ browser }) => {
    const contexts: BrowserContext[] = [];
    try {
      // The room's answer to each join is held back a moment, so that the
      // second tap surely comes before it.
      const open = async (): Promise<{ page: Page; joins: string[]; errors: string[] }> => {
        const context = await browser.newContext();
        contexts.push(context);
        const page = await context.newPage();
        const joins: string[] = [];
        await page.routeWebSocket(/\/api\/rooms\/[^/]+\/ws$/, (ws) => {
          const server = ws.connectToServer();
          ws.onMessage((message) => {
            if (typeof message === 'string' && message.includes('"t":"join"')) {
              joins.push(message);
              setTimeout(() => server.send(message), 600);
            } else {
              server.send(message);
            }
          });
        });
        return { page, joins, errors: watchConsole(page, `page ${contexts.length}`) };
      };

      const first = await open();
      await first.page.goto('/');
      await first.page.getByTestId('name-input').fill('Ann');
      await first.page.locator('[data-action="create-room"]').click();
      await expect(first.page.getByTestId('join')).toBeVisible();
      await first.page.locator('[data-action="join-room"]').dblclick();
      await expect(first.page.getByTestId('lobby')).toBeVisible();
      await sleep(800);
      expect(first.joins).toHaveLength(1);
      // No refusal of a second join on the lobby's note.
      await expect(first.page.locator('.lobby-note')).toHaveText(en['lobby.noteHost']);
      const code = (await first.page.getByTestId('room-code').textContent())!;

      const second = await open();
      await second.page.goto(`/r/${code}`);
      const name = second.page.getByTestId('name-input');
      await name.fill('Bo');
      await name.press('Enter');
      await expect(second.page.locator('[data-action="join-room"]')).toBeDisabled();
      await name.press('Enter');
      await expect(second.page.getByTestId('lobby')).toBeVisible();
      await sleep(800);
      expect(second.joins).toHaveLength(1);
      await expect(second.page.locator('.lobby-note')).toHaveText(en['lobby.noteGuest']);
      await expect(first.page.locator('.seat-list [data-seat-row]')).toHaveCount(2);
      expect([...first.errors, ...second.errors]).toEqual([]);
    } finally {
      for (const context of contexts) await context.close();
    }
  });
});
