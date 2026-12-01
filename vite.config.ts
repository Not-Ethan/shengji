import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { cloudflare } from '@cloudflare/vite-plugin';

// One build id shared by the client bundle and the Worker bundle. `vite dev`
// always uses 'dev'; a production build gets a fresh id, so a browser tab left
// open across a deploy is told to reload.
//
// `vite build` loads this file afresh several times (once up front and once
// per environment it builds), so the id cannot be made here per load: it is
// made once and kept in the process environment, where every load in the same
// build finds it. Setting SHENGJI_BUILD_ID beforehand chooses the id.
function buildId(): string {
  return (process.env.SHENGJI_BUILD_ID ??= `b${Date.now()}`);
}

export default defineConfig(({ command }) => ({
  plugins: [react(), cloudflare({ viteEnvironment: { name: 'worker' } })],
  define: { __BUILD_ID__: JSON.stringify(command === 'serve' ? 'dev' : buildId()) },
  environments: { worker: { build: { sourcemap: true } } },
  server: { port: 5173, strictPort: true },
}));
