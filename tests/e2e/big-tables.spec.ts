// Big tables and wide hands in the browser (plan Task 21 step 2; design
// section 9: "including the largest hand the lobby allows (33 cards) and the
// largest burying hand at default settings (48 cards with 13 players and 6
// decks)").
//
// Each room is set up by the seed-room script (scripted players on the
// browser tests' server). In the first three the browser sits in seat 1 and
// deals the first round, so it also buries and calls: the bots neither declare
// nor pass, the window closes on its timer, and with no declaration seat 1
// deals (rules 5.1). In the last, the biggest table, the browser sits in the
// last seat and only watches the bots pass and play until its turn.
// At every step: nothing scrolls, every hand card shows at least 12 px of its
// width that the next card leaves uncovered (and a tap there lands on it), no
// two seat chips overlap and nothing spills out of one. Screenshots in English
// and Chinese go to test-results/screens/.

import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import { tableMath } from '../../src/engine/table';
import type { View } from '../../src/room/types';
import { SCREENS_DIR, act, handCardProblems, joinRoom, layoutProblems, seatProblems, seedRoom, setLang, shoot, waitForView, watchConsole } from './helpers';

interface BigTable {
  players: number;
  decks: number;
  hand: number; // cards each (docs/rules.md section 2)
  kitty: number;
}

const TABLES: BigTable[] = [
  { players: 5, decks: 3, hand: 31, kitty: 7 }, // 38 cards while burying
  { players: 11, decks: 7, hand: 33, kitty: 15 }, // the largest hand the lobby allows; 48 while burying
  { players: 13, decks: 6, hand: 23, kitty: 25 }, // 48 while burying, at the default deck count
];

async function expectFits(page: Page, what: string): Promise<void> {
  expect(await layoutProblems(page), `${what}: layout`).toEqual([]);
  expect(await handCardProblems(page), `${what}: hand cards`).toEqual([]);
  expect(await seatProblems(page), `${what}: seat chips`).toEqual([]);
}

const handCards = (page: Page) => page.locator('[data-testid="hand"] [data-card-id]');

// Each friend-call tile lies inside the list's column, clear of the picker, a
// tap at its middle or near its right end lands on it, and its text (which
// copy, and the card) is shown whole, not cut short.
async function callTileProblems(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const problems: string[] = [];
    const column = document.querySelector('.call-col')?.getBoundingClientRect();
    const picker = document.querySelector('[data-testid="call-picker"]')?.getBoundingClientRect();
    for (const tile of document.querySelectorAll<HTMLElement>('[data-action^="call-select-"]')) {
      const r = tile.getBoundingClientRect();
      const name = tile.getAttribute('data-action');
      if (column && r.right > column.right + 0.5) problems.push(`${name} sticks out of its column (${Math.round(r.right)} > ${Math.round(column.right)})`);
      if (column && r.bottom > column.bottom + 0.5) problems.push(`${name} runs below its column (${Math.round(r.bottom)} > ${Math.round(column.bottom)})`);
      if (picker && r.right > picker.left + 0.5) problems.push(`${name} runs under the picker`);
      for (const part of [tile, ...tile.querySelectorAll<HTMLElement>('.call-tile-card, .call-tile-which, .call-tile-n')]) {
        if (part.scrollWidth > part.clientWidth + 0.5) problems.push(`${name}: "${part.textContent}" is cut short (${part.scrollWidth} > ${part.clientWidth})`);
      }
      for (const x of [r.left + r.width / 2, r.right - 4]) {
        const hit = document.elementFromPoint(x, r.top + r.height / 2);
        if (hit?.closest('[data-action^="call-select-"]') !== tile) problems.push(`a tap on ${name} at x ${Math.round(x)} lands elsewhere`);
      }
    }
    return problems;
  });
}

// The checks below would pass vacuously if they looked at the wrong things:
// on a page built to break each rule, each one reports it.
test('the layout checks catch what they look for', async ({ page }) => {
  await page.setContent(`
    <div data-testid="stage" style="position: fixed; left: 0; top: 0; width: 740px; height: 340px; overflow: hidden">
      <div data-testid="list" style="overflow: auto; height: 50px"><div style="height: 200px"></div></div>
      <button data-action="cut-off" style="position: absolute; left: 720px; top: 60px; width: 40px">x</button>
      <div data-testid="table" style="position: absolute; left: 0; top: 100px; width: 740px; height: 100px">
        <div class="seat" data-testid="seat-1" style="position: absolute; left: 10px; top: 10px; width: 68px; height: 28px"></div>
        <div class="seat" data-testid="seat-2" style="position: absolute; left: 60px; top: 20px; width: 68px; height: 28px"></div>
        <div class="seat" data-testid="seat-3" style="position: absolute; left: 300px; top: 10px; width: 68px; height: 28px"><div style="height: 40px"></div></div>
      </div>
      <div data-testid="hand" style="position: absolute; left: 0; top: 250px; width: 740px; height: 84px">
        <button data-card-id="1" style="position: absolute; left: 0; top: 0; width: 50px; height: 72px">a</button>
        <button data-card-id="2" style="position: absolute; left: 8px; top: 0; width: 50px; height: 72px">b</button>
        <button data-card-id="3" style="position: absolute; left: 40px; top: 0; width: 50px; height: 72px">c</button>
        <div style="position: absolute; left: 30px; top: 0; width: 60px; height: 80px"></div>
      </div>
    </div>`);
  const layout = await layoutProblems(page);
  expect(layout).toHaveLength(2);
  expect(layout[0]).toMatch(/^div\[list\].* scrolls vertically/);
  expect(layout[1]).toMatch(/^button\[cut-off\].* is outside the screen/);
  expect(await layoutProblems(page, ['list'])).toHaveLength(1);
  expect(await handCardProblems(page)).toEqual([
    'card 1 shows only 8.0 px',
    'a tap at card 3\'s strip lands on div',
  ]);
  expect(await seatProblems(page)).toEqual(['seat-1 overlaps seat-2', "seat-3's content spills out (68×40 in 68×28)"]);
});

for (const table of TABLES) {
  const { players, decks } = table;
  const name = `big-${players}p-${decks}d`;

  test(`${players} players and ${decks} decks: ${table.hand} cards each, ${table.hand + table.kitty} to bury`, async ({ page, baseURL }) => {
    const math = tableMath(players, decks);
    expect({ hand: math.hand, kitty: math.kitty }).toEqual({ hand: table.hand, kitty: table.kitty });

    const seed = await seedRoom(baseURL!, ['--players', String(players), '--decks', String(decks), '--dealer', 'you', '--no-next']);
    try {
      const errors = watchConsole(page, name);
      await joinRoom(page, seed.code, 'Tess');
      const me = (v: View) => v.you!.seat;

      // The deal, nearly done (within the last six cards: about 1.5 s at the fast speed).
      const dealing = await waitForView(page, (v) => v.round?.phase === 'dealing' && v.round.dealt >= math.hand - 6, 60_000, 'the end of the deal');
      expect(dealing.math).toEqual(math);
      expect(me(dealing)).toBe(0);
      await expect(page.locator('[data-testid="table"] .seat')).toHaveCount(players - 1);
      await expectFits(page, 'dealing');
      await shoot(page, `${name}-dealing`);

      // The whole hand, in the declaration window.
      await waitForView(page, (v) => v.round?.phase === 'declaring', 30_000, 'the declaration window');
      await expect(handCards(page)).toHaveCount(math.hand);
      await expectFits(page, 'declaring');

      // Burying: the hand holds the kitty too.
      const burying = await waitForView(page, (v) => v.round?.phase === 'burying', 30_000, 'burying');
      expect(burying.round!.dealer).toBe(me(burying));
      await expect(handCards(page)).toHaveCount(math.hand + math.kitty);
      await expect(page.locator('.slot')).toHaveCount(math.kitty);
      await expectFits(page, 'burying');
      await shoot(page, `${name}-burying`);
      expect(
        await act(page, {
          beforeSubmit: async () => {
            // Every slot full and the chosen cards lifted: still all tappable.
            await expectFits(page, 'burying, all chosen');
            await shoot(page, `${name}-burying-chosen`);
          },
        }),
      ).toBe('acted');

      // Calling: one tile per friend. Every tile stays in view and can be
      // tapped, even with the longest names a call can have ("1st Small
      // joker ×7"), set here in the picker before the real calls replace them.
      await waitForView(page, (v) => v.round?.phase === 'calling', 15_000, 'calling');
      await expect(page.locator('[data-action^="call-select-"]')).toHaveCount(math.friends);
      for (let i = 0; i < math.friends; i++) {
        expect(await callTileProblems(page), `before choosing call ${i + 1}`).toEqual([]);
        await page.locator(`[data-action="call-select-${i}"]`).click();
        await page.locator('[data-action="call-suit-SJ"]').click();
        await page.locator(`[data-action="call-together-${decks}"]`).click();
      }
      expect(await callTileProblems(page), 'with the longest names').toEqual([]);
      expect(await layoutProblems(page), 'calling, long names').toEqual([]);
      await shoot(page, `${name}-calling-long`);
      expect(
        await act(page, {
          beforeSubmit: async () => {
            expect(await layoutProblems(page), 'calling').toEqual([]);
            await shoot(page, `${name}-calling`);
          },
        }),
      ).toBe('acted');

      // Playing: the dealer leads, then the others play until it is the
      // dealer's turn again.
      const lead = await waitForView(page, (v) => v.round?.phase === 'playing' && v.round.turn === me(v), 15_000, 'the first lead');
      await expect(handCards(page)).toHaveCount(math.hand);
      await expectFits(page, 'playing, first lead');
      expect(await act(page)).toBe('acted');
      await waitForView(page, (v) => v.round?.phase === 'playing' && v.round.turn === me(v) && v.round.tricksPlayed >= 1, 30_000, 'the next turn');
      expect(lead.round!.calls).toHaveLength(math.friends);
      await expectFits(page, 'playing');
      await shoot(page, `${name}-playing`);

      expect(errors).toEqual([]);
    } finally {
      await seed.stop();
    }
  });
}

// Task 21 review: the 48-card burying hands and the call picker with five or
// more calls, at the smallest supported size (Global Constraints: usable at
// 667 × 320), and the long call names checked in Chinese as well. Also: no
// burying slot is drawn over a seat chip.
test.describe('review probes', () => {
  test.use({ viewport: { width: 667, height: 320 } });

  async function slotOverChip(page: Page): Promise<string[]> {
    return page.evaluate(() => {
      const problems: string[] = [];
      const seats = [...document.querySelectorAll<HTMLElement>('[data-testid="table"] .seat')];
      const center = document.querySelector('[data-testid="bury-center"]');
      if (center === null) return ['no bury centre'];
      const parts = [...center.querySelectorAll<HTMLElement>('.slot, [data-testid="bury-count"]')];
      for (const part of parts) {
        const a = part.getBoundingClientRect();
        for (const seat of seats) {
          const b = seat.getBoundingClientRect();
          const apart = a.right <= b.left + 0.5 || b.right <= a.left + 0.5 || a.bottom <= b.top + 0.5 || b.bottom <= a.top + 0.5;
          if (!apart) problems.push(`${part.className} overlaps ${seat.getAttribute('data-testid')}`);
        }
      }
      return problems;
    });
  }

  // Task 22b review: the Tab round on a sheet with more than one stop. With
  // sixteen players and seven calls the levels sheet scrolls at this size, so
  // its body joins Close on the round and the keys scroll it.
  async function sheetKeyboardRound(page: Page): Promise<void> {
    const stop = () =>
      page.evaluate(() => {
        const el = document.activeElement;
        return el?.getAttribute('data-action') ?? el?.getAttribute('data-testid') ?? el?.tagName.toLowerCase() ?? null;
      });
    const body = page.getByTestId('sheet-body');
    const dialog = page.locator('[role="dialog"]');

    await page.locator('[data-action="levels"]').focus();
    await page.keyboard.press('Enter');
    await expect(dialog).toBeVisible();
    expect(await stop()).toBe('close-sheet');
    const size = await body.evaluate((el) => ({ scroll: el.scrollHeight, client: el.clientHeight }));
    expect(size.scroll, 'the levels sheet scrolls at this size').toBeGreaterThan(size.client + 1);

    // Forwards: Close, the body, Close again.
    await page.keyboard.press('Tab');
    expect(await stop()).toBe('sheet-body');
    await page.screenshot({ path: join(SCREENS_DIR, 'sheet-scrolls-body-focus-en.png') });
    expect(await body.evaluate((el) => el.scrollTop)).toBe(0);
    await page.keyboard.press('End');
    // All the way down: the last line is whole, inside the body and the sheet.
    await expect.poll(() => body.evaluate((el) => el.scrollHeight - el.clientHeight - el.scrollTop)).toBeLessThan(1);
    const end = await body.evaluate((el) => {
      const sheet = el.closest('[role="dialog"]')!.getBoundingClientRect();
      const own = el.getBoundingClientRect();
      let last = own.top;
      for (const child of el.querySelectorAll('*')) last = Math.max(last, child.getBoundingClientRect().bottom);
      return { sheetBottom: sheet.bottom, bodyBottom: own.bottom, lastBottom: last, scrollTop: el.scrollTop };
    });
    expect(end.scrollTop).toBeGreaterThan(0);
    expect(end.lastBottom, JSON.stringify(end)).toBeLessThanOrEqual(end.bodyBottom + 0.5);
    expect(end.bodyBottom, JSON.stringify(end)).toBeLessThan(end.sheetBottom);
    await page.screenshot({ path: join(SCREENS_DIR, 'sheet-scrolls-body-end-en.png') });
    await page.keyboard.press('Tab');
    expect(await stop()).toBe('close-sheet');
    // Backwards: the body, Close.
    await page.keyboard.press('Shift+Tab');
    expect(await stop()).toBe('sheet-body');
    await page.keyboard.press('Shift+Tab');
    expect(await stop()).toBe('close-sheet');

    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
    expect(await stop()).toBe('levels');
  }

  // And the most calls there can be: seven, at sixteen players.
  const PHONE_TABLES: BigTable[] = [...TABLES.filter((x) => x.hand + x.kitty === 48), { players: 16, decks: 8, hand: 26, kitty: 16 }];

  for (const table of PHONE_TABLES) {
    const { players, decks } = table;
    const name = `probe-phone-${players}p-${decks}d`;

    test(`at 667 × 320, ${players} players and ${decks} decks: ${table.hand + table.kitty} cards to bury, then ${tableMath(players, decks).friends} calls`, async ({ page, baseURL }) => {
      const math = tableMath(players, decks);
      const seed = await seedRoom(baseURL!, ['--players', String(players), '--decks', String(decks), '--dealer', 'you', '--no-next']);
      try {
        const errors = watchConsole(page, name);
        await joinRoom(page, seed.code, 'Tess');

        await waitForView(page, (v) => v.round?.phase === 'declaring', 90_000, 'the declaration window');
        await expect(handCards(page)).toHaveCount(math.hand);
        await expectFits(page, 'declaring');

        await waitForView(page, (v) => v.round?.phase === 'burying', 30_000, 'burying');
        await expect(handCards(page)).toHaveCount(math.hand + math.kitty);
        await expectFits(page, 'burying');
        expect(await slotOverChip(page), 'burying: slots and chips').toEqual([]);
        expect(
          await act(page, {
            beforeSubmit: async () => {
              await expectFits(page, 'burying, all chosen');
              expect(await slotOverChip(page), 'burying, all chosen: slots and chips').toEqual([]);
              await shoot(page, `${name}-burying-chosen`);
            },
          }),
        ).toBe('acted');

        await waitForView(page, (v) => v.round?.phase === 'calling', 15_000, 'calling');
        await expect(page.locator('[data-action^="call-select-"]')).toHaveCount(math.friends);
        // The widest first line a chip can have: "Last" (最后一张).
        for (let i = 0; i < math.friends; i++) {
          await page.locator(`[data-action="call-select-${i}"]`).click();
          await page.locator('[data-action="call-copy-last"]').click();
        }
        for (const lang of ['en', 'zh'] as const) {
          await setLang(page, lang);
          expect(await callTileProblems(page), `${lang}: every call "last"`).toEqual([]);
        }
        // The widest second line: the small joker, as many together as there are decks.
        for (let i = 0; i < math.friends; i++) {
          await page.locator(`[data-action="call-select-${i}"]`).click();
          await page.locator('[data-action="call-suit-SJ"]').click();
          await page.locator(`[data-action="call-together-${decks}"]`).click();
        }
        for (const lang of ['en', 'zh'] as const) {
          await setLang(page, lang);
          expect(await callTileProblems(page), `${lang}: the longest names`).toEqual([]);
          expect(await layoutProblems(page), `${lang}: calling, long names`).toEqual([]);
        }
        await setLang(page, 'en');
        await shoot(page, `${name}-calling-long`);
        expect(await act(page)).toBe('acted');

        await waitForView(page, (v) => v.round?.phase === 'playing' && v.round.turn === v.you!.seat, 15_000, 'the first lead');
        await expect(handCards(page)).toHaveCount(math.hand);
        await expectFits(page, 'playing, first lead');
        await shoot(page, `${name}-playing`);
        if (players === 16) await sheetKeyboardRound(page);
        expect(errors).toEqual([]);
      } finally {
        await seed.stop();
      }
    });
  }
});

// The biggest table, from a seat that does not deal: 15 compact chips, all but
// one marked "passed" while the window waits for the browser, then the trick
// grid filling up until it is the browser's turn.
test('16 players and 8 decks, from the last seat', async ({ page, baseURL }) => {
  const players = 16;
  const decks = 8;
  const math = tableMath(players, decks);
  expect({ hand: math.hand, kitty: math.kitty }).toEqual({ hand: 26, kitty: 16 });
  const name = `big-${players}p-${decks}d`;

  const seed = await seedRoom(baseURL!, ['--players', String(players), '--decks', String(decks), '--no-next']);
  try {
    const errors = watchConsole(page, name);
    await joinRoom(page, seed.code, 'Tess');

    const dealing = await waitForView(page, (v) => v.round?.phase === 'dealing' && v.round.dealt >= math.hand - 6, 60_000, 'the end of the deal');
    expect(dealing.math).toEqual(math);
    expect(dealing.you!.seat).toBe(players - 1);
    await expect(page.locator('[data-testid="table"] .seat')).toHaveCount(players - 1);
    await expectFits(page, 'dealing');
    await shoot(page, `${name}-dealing`);

    // Every scripted player passes; the window then waits for the browser.
    await waitForView(page, (v) => v.round?.phase === 'declaring' && v.round.passed.filter(Boolean).length === players - 1, 30_000, 'everyone else to pass');
    await expect(page.locator('[data-testid="table"] .seat-passed')).toHaveCount(players - 1);
    await expect(handCards(page)).toHaveCount(math.hand);
    await expectFits(page, 'declaring, everyone else passed');
    await shoot(page, `${name}-declaring`);

    // The others play until it is the browser's turn.
    const turn = await waitForView(page, (v) => v.round?.phase === 'playing' && v.round.turn === v.you!.seat, 60_000, 'the browser’s turn');
    await expect(page.getByTestId('trick-grid')).toBeVisible();
    await expect(page.locator('[data-testid="trick-grid"] [data-trick-card]')).toHaveCount(turn.round!.trick!.plays.reduce((n, p) => n + p.cards.length, 0));
    await expectFits(page, 'playing');
    await shoot(page, `${name}-playing`);
    expect(await act(page)).toBe('acted');
    expect(errors).toEqual([]);
  } finally {
    await seed.stop();
  }
});
