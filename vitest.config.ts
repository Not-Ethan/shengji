// Vitest prefers this file over vite.config.ts, so the Cloudflare dev plugin is
// not loaded for unit tests: they run in plain Node.
import { defaultExclude, defineConfig } from 'vitest/config';

export default defineConfig({
  define: { __BUILD_ID__: JSON.stringify('test') },
  test: {
    environment: 'node',
    include: ['tests/**/*.test.ts'],
    exclude: [...defaultExclude, 'tests/e2e/**', 'tests/integration/**'],
  },
});
