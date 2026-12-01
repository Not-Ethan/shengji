// The browser tests (tests/e2e): Chromium only, one worker, at the phone size
// the table is designed for (740 × 340 CSS px, landscape).
//
// Playwright starts its own dev server on port 5198, so the browser tests
// never depend on, or disturb, a developer's `npm run dev` on 5173 or the
// integration tests' server on 5199. Vite 8 refuses a second dev server for
// the same project without --bypass-lock. The server is never reused: if
// something already listens on 5198 the run stops (lsof -i :5198).
//
// Screenshots of every phase, in English and Chinese, are saved under
// test-results/screens/ (tests/e2e/helpers.ts shoot()).

import { defineConfig } from '@playwright/test';

const E2E_PORT = 5198;
const BASE_URL = `http://localhost:${E2E_PORT}`;

export default defineConfig({
  testDir: 'tests/e2e',
  testMatch: '**/*.spec.ts',
  outputDir: 'test-results',
  fullyParallel: false,
  workers: 1,
  retries: 0,
  forbidOnly: !!process.env.CI,
  // A full round played through four browser windows takes one to two
  // minutes, more on a busy machine.
  timeout: 420_000,
  expect: { timeout: 15_000 },
  reporter: [['list']],
  use: {
    baseURL: BASE_URL,
    browserName: 'chromium',
    viewport: { width: 740, height: 340 },
    locale: 'en-US',
    actionTimeout: 15_000,
    navigationTimeout: 30_000,
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  projects: [{ name: 'chromium', use: { browserName: 'chromium' } }],
  webServer: {
    command: `npx vite dev --port ${E2E_PORT} --strictPort --bypass-lock`,
    url: `${BASE_URL}/api/health`,
    reuseExistingServer: false,
    timeout: 120_000,
    stdout: 'ignore',
    stderr: 'pipe',
  },
});
