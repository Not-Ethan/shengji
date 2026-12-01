import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import vitestConfig from '../vitest.config.ts';

// The Worker entry imports `cloudflare:workers`, which only exists inside workerd.
// A stand-in base class lets the unit-test run load the entry in plain Node.
vi.mock('cloudflare:workers', () => ({ DurableObject: class {} }));

describe('toolchain', () => {
  it('runs TypeScript tests on a supported Node', () => {
    expect(Number(process.versions.node.split('.')[0])).toBe(24);
  });

  it('runs on the Node major pinned in .nvmrc', () => {
    const pinned = readFileSync(new URL('../.nvmrc', import.meta.url), 'utf8').trim();
    expect(pinned).toMatch(/^\d+\.\d+\.\d+$/);
    expect(pinned.split('.')[0]).toBe(process.versions.node.split('.')[0]);
  });

  it('runs unit tests in the plain node environment, without a DOM', () => {
    expect(typeof document).toBe('undefined');
    expect(typeof window).toBe('undefined');
  });
});

const readRepoFile = (path: string): string => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');

// Removes // and /* */ comments outside strings, so wrangler.jsonc can go through JSON.parse.
function stripJsonComments(text: string): string {
  let out = '';
  let inString = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inString) {
      out += ch;
      if (ch === '\\') {
        out += text[i + 1];
        i++;
      } else if (ch === '"') {
        inString = false;
      }
    } else if (ch === '"') {
      inString = true;
      out += ch;
    } else if (ch === '/' && text[i + 1] === '/') {
      while (i < text.length && text[i] !== '\n') i++;
      out += '\n';
    } else if (ch === '/' && text[i + 1] === '*') {
      i += 2;
      while (i < text.length && !(text[i] === '*' && text[i + 1] === '/')) i++;
      i++;
    } else {
      out += ch;
    }
  }
  return out;
}

type WorkerEntry = {
  default: { fetch(request: Request): Promise<Response> };
  RoomDO: unknown;
};

// A non-literal specifier keeps the Worker sources (which need the workerd types)
// out of the tests' TypeScript project; Vitest still transforms and loads them.
const workerEntryPath = '../src/worker/index.ts';
const loadWorker = async (): Promise<WorkerEntry> => (await import(/* @vite-ignore */ workerEntryPath)) as WorkerEntry;

describe('review probes', () => {
  it('wrangler.jsonc: name, entry, SPA routing, ROOMS -> RoomDO and the legacy v1 sqlite migration', () => {
    const cfg = JSON.parse(stripJsonComments(readRepoFile('wrangler.jsonc')));
    expect(cfg.name).toBe('shengji');
    expect(cfg.main).toBe('./src/worker/index.ts');
    expect(cfg.assets.not_found_handling).toBe('single-page-application');
    expect(cfg.assets.run_worker_first).toEqual(['/api/*']);
    expect(cfg.assets.directory).toBeUndefined();
    expect(cfg.durable_objects.bindings).toEqual([{ name: 'ROOMS', class_name: 'RoomDO' }]);
    expect(cfg.migrations).toEqual([{ tag: 'v1', new_sqlite_classes: ['RoomDO'] }]);
    expect(cfg.exports).toBeUndefined();
    expect(cfg.compatibility_date).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });

  it('worker-configuration.d.ts is generated for the ROOMS binding and is not git-ignored', () => {
    expect(readRepoFile('worker-configuration.d.ts')).toContain(
      'ROOMS: DurableObjectNamespace<import("./src/worker/index").RoomDO>;',
    );
    const ignored = readRepoFile('.gitignore').split('\n').map((l) => l.trim());
    for (const entry of ['node_modules/', '.wrangler/', 'dist/', 'test-results/', 'playwright-report/']) {
      expect(ignored).toContain(entry);
    }
    expect(ignored.some((l) => l.startsWith('worker-configuration') || l === '*.d.ts')).toBe(false);
  });

  it('package.json: module type, Node 24 engine, every planned script and the pinned versions', () => {
    const pkg = JSON.parse(readRepoFile('package.json'));
    expect(pkg.type).toBe('module');
    expect(pkg.engines).toEqual({ node: '>=24 <25' });
    expect(Object.keys(pkg.scripts).sort()).toEqual(
      ['build', 'cf-typegen', 'deploy', 'dev', 'preview', 'test', 'test:e2e', 'test:integration', 'typecheck'].sort(),
    );
    expect(pkg.scripts.test).toBe('vitest run');
    expect(pkg.scripts['test:integration']).toBe('vitest run --config vitest.integration.config.ts');
    expect(pkg.scripts['test:e2e']).toBe('playwright test');
    expect(pkg.scripts.typecheck).toBe('tsc -b --noEmit');
    const deps = { ...pkg.dependencies, ...pkg.devDependencies };
    expect(deps).toMatchObject({
      vite: '^8.4.0',
      '@vitejs/plugin-react': '^6.3.0',
      '@cloudflare/vite-plugin': '^1.70.2',
      wrangler: '^4.169.0',
      react: '^19.3.1',
      'react-dom': '^19.3.1',
      typescript: '~7.0.2',
      vitest: '^5.1.2',
      '@playwright/test': '^1.65.1',
    });
    expect(deps['@cloudflare/vitest-plugin']).toBeUndefined();
    expect(readRepoFile('.nvmrc').trim()).toBe('24.12.0');
  });

  it('vitest.config.ts: node environment, tests/**/*.test.ts, e2e and integration excluded', () => {
    const test = vitestConfig.test;
    expect(test?.environment).toBe('node');
    expect(test?.include).toEqual(['tests/**/*.test.ts']);
    expect(test?.exclude).toEqual(expect.arrayContaining(['tests/e2e/**', 'tests/integration/**']));
  });

  it('index.html at the repo root has #root and loads /src/client/main.tsx', () => {
    const html = readRepoFile('index.html');
    expect(html).toContain('<div id="root"></div>');
    expect(html).toMatch(/<script type="module" src="\/src\/client\/main\.tsx"><\/script>/);
  });

  it('GET /api/health answers 200 {"ok":true} as JSON, query strings included', async () => {
    const worker = (await loadWorker()).default;
    for (const url of ['http://localhost/api/health', 'http://localhost/api/health?x=1']) {
      const res = await worker.fetch(new Request(url));
      expect(res.status).toBe(200);
      expect(res.headers.get('content-type')).toMatch(/^application\/json/);
      expect(await res.text()).toBe('{"ok":true}');
    }
  });

  it('other methods on /api/health get 405 and other paths get 404', async () => {
    const worker = (await loadWorker()).default;
    const post = await worker.fetch(new Request('http://localhost/api/health', { method: 'POST' }));
    expect(post.status).toBe(405);
    expect(post.headers.get('allow')).toBe('GET');
    for (const path of ['/api/nope', '/api/health/', '/api/healthz', '/health', '/']) {
      const res = await worker.fetch(new Request(`http://localhost${path}`));
      expect(res.status).toBe(404);
    }
  });

  it('the Worker entry re-exports the RoomDO class', async () => {
    const entry = await loadWorker();
    expect(typeof entry.RoomDO).toBe('function');
  });
});
