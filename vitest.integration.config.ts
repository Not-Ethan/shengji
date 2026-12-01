// Protocol-level integration tests: scripted clients against the real app
// (`vite dev` with the Worker and the Durable Objects in workerd) on port
// 5199, so they never collide with a developer's `npm run dev` on 5173.
// tests/integration/server.ts starts the server before the tests and stops it
// after them, even when a test fails.
import { defineConfig } from 'vitest/config';

export default defineConfig({
  // The bots say hello with this build id. `vite dev` gives the Worker 'dev'
  // (vite.config.ts), so a hello that is accepted shows the Worker really
  // received the shared define.
  define: { __BUILD_ID__: JSON.stringify('dev') },
  test: {
    environment: 'node',
    include: ['tests/integration/**/*.test.ts'],
    globalSetup: ['tests/integration/server.ts'],
    // One server, one file at a time (a test restarts the server).
    fileParallelism: false,
    testTimeout: 120_000,
    hookTimeout: 120_000,
    teardownTimeout: 30_000,
  },
});
