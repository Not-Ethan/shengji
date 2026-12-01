// The Worker's routes (src/worker/index.ts) against a fake ROOMS namespace:
// what each route answers, and that a room object that throws (Durable
// Objects fail now and then with a transient "internal error") never becomes
// an unhandled exception: creating a room tries another code, and the other
// routes answer 503, which the client treats as "cannot tell, try again".

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CREATE_LIMIT, CREATE_WINDOW_MS } from '../../src/worker/limits';

// index.ts imports room-do.ts, which imports `cloudflare:workers` (workerd only).
vi.mock('cloudflare:workers', () => ({
  DurableObject: class {
    ctx: unknown;
    env: unknown;
    constructor(ctx: unknown, env: unknown) {
      this.ctx = ctx;
      this.env = env;
    }
  },
}));

interface Stub {
  create(code: string): Promise<boolean>;
  exists(): Promise<boolean>;
  fetch(request: Request): Promise<Response>;
}

// A non-literal specifier keeps the Worker sources (which need the workerd
// types) out of the tests' TypeScript project; Vitest still loads them.
const workerPath = '../../src/worker/index.ts';
type WorkerModule = { default: { fetch(request: Request, env: unknown): Promise<Response> } };
const loadWorker = async (): Promise<WorkerModule['default']> => ((await import(/* @vite-ignore */ workerPath)) as WorkerModule).default;

// Each test loads the Worker afresh, as a new isolate would: the room
// creation limiter lives in the module, one per isolate.
beforeEach(() => {
  vi.resetModules();
});

afterEach(() => {
  vi.restoreAllMocks();
});

function envWith(stubFor: (code: string) => Partial<Stub>): { env: unknown; asked: string[] } {
  const asked: string[] = [];
  const env = {
    ROOMS: {
      getByName(code: string): Partial<Stub> {
        asked.push(code);
        return stubFor(code);
      },
    },
  };
  return { env, asked };
}

const post = (path: string): Request => new Request(`https://cards.example${path}`, { method: 'POST' });
const get = (path: string): Request => new Request(`https://cards.example${path}`);
const boom = (): never => {
  throw new Error('internal error; reference = abc123');
};

describe('POST /api/rooms', () => {
  it('answers 201 with the code of the room it made', async () => {
    const worker = await loadWorker();
    const { env, asked } = envWith(() => ({ create: async () => true }));
    const res = await worker.fetch(post('/api/rooms'), env);
    expect(res.status).toBe(201);
    const body = (await res.json()) as { code: string };
    expect(body.code).toMatch(/^[0-9A-Z]{4}$/);
    expect(asked).toEqual([body.code]);
  });

  it('draws another code when one is taken, and gives up with 503 after eight', async () => {
    const worker = await loadWorker();
    let calls = 0;
    const third = envWith(() => ({ create: async () => ++calls === 3 }));
    const res = await worker.fetch(post('/api/rooms'), third.env);
    expect(res.status).toBe(201);
    expect(third.asked).toHaveLength(3);
    expect(((await res.json()) as { code: string }).code).toBe(third.asked[2]);

    const never = envWith(() => ({ create: async () => false }));
    const full = await worker.fetch(post('/api/rooms'), never.env);
    expect(full.status).toBe(503);
    expect(await full.json()).toEqual({ error: 'no-free-code' });
    expect(never.asked).toHaveLength(8);
  });

  it('a room object that throws once does not fail the request: the next code is tried', async () => {
    const worker = await loadWorker();
    let calls = 0;
    const { env, asked } = envWith(() => ({
      create: async () => {
        if (++calls === 1) boom();
        return true;
      },
    }));
    const res = await worker.fetch(post('/api/rooms'), env);
    expect(res.status).toBe(201);
    expect(asked).toHaveLength(2);
    expect(((await res.json()) as { code: string }).code).toBe(asked[1]);
  });

  it('room objects that keep throwing end in 503, not in an unhandled exception', async () => {
    const worker = await loadWorker();
    const { env, asked } = envWith(() => ({ create: async () => boom() }));
    const res = await worker.fetch(post('/api/rooms'), env);
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ error: 'unavailable' });
    expect(asked).toHaveLength(8);
  });

  it('only POST is allowed', async () => {
    const worker = await loadWorker();
    const { env, asked } = envWith(() => ({ create: async () => true }));
    const res = await worker.fetch(get('/api/rooms'), env);
    expect(res.status).toBe(405);
    expect(res.headers.get('Allow')).toBe('POST');
    expect(asked).toEqual([]);
  });
});

describe('POST /api/rooms: how many rooms one address may create', () => {
  const from = (ip: string | null, url = 'https://cards.example/api/rooms', extra: Record<string, string> = {}): Request =>
    new Request(url, { method: 'POST', headers: ip === null ? extra : { 'CF-Connecting-IP': ip, ...extra } });

  it(`the ${CREATE_LIMIT + 1}th creation in a minute from one address is 429 and asks no room object; another address is still served`, async () => {
    const worker = await loadWorker();
    const { env, asked } = envWith(() => ({ create: async () => true }));
    for (let i = 0; i < CREATE_LIMIT; i++) expect((await worker.fetch(from('203.0.113.7'), env)).status, `creation ${i + 1}`).toBe(201);
    expect(asked).toHaveLength(CREATE_LIMIT);

    const refused = await worker.fetch(from('203.0.113.7'), env);
    expect(refused.status).toBe(429);
    expect(refused.headers.get('Retry-After')).toBe('60');
    expect(await refused.json()).toEqual({ error: 'rate-limited' });
    expect(asked).toHaveLength(CREATE_LIMIT);

    const other = await worker.fetch(from('198.51.100.20'), env);
    expect(other.status).toBe(201);
    expect(asked).toHaveLength(CREATE_LIMIT + 1);
    // The refused address stays refused; the other routes are not limited.
    expect((await worker.fetch(from('203.0.113.7'), env)).status).toBe(429);
    const { env: roomEnv } = envWith(() => ({ exists: async () => true }));
    expect((await worker.fetch(new Request('https://cards.example/api/rooms/7KQ4', { headers: { 'CF-Connecting-IP': '203.0.113.7' } }), roomEnv)).status).toBe(200);
  });

  it('the first creation of the next minute is served again', async () => {
    const clock = { now: 1_800_000_000_000 };
    vi.spyOn(Date, 'now').mockImplementation(() => clock.now);
    const worker = await loadWorker();
    const { env } = envWith(() => ({ create: async () => true }));
    for (let i = 0; i < CREATE_LIMIT; i++) expect((await worker.fetch(from('203.0.113.8'), env)).status).toBe(201);
    clock.now += CREATE_WINDOW_MS - 1;
    expect((await worker.fetch(from('203.0.113.8'), env)).status).toBe(429);
    clock.now += 1;
    expect((await worker.fetch(from('203.0.113.8'), env)).status).toBe(201);
  });

  it('requests without CF-Connecting-IP share one count; a spoofed X-Forwarded-For changes nothing', async () => {
    const worker = await loadWorker();
    const { env, asked } = envWith(() => ({ create: async () => true }));
    for (let i = 0; i < CREATE_LIMIT; i++) {
      expect((await worker.fetch(from(null, undefined, { 'X-Forwarded-For': `192.0.2.${i}` }), env)).status).toBe(201);
    }
    expect((await worker.fetch(from(null, undefined, { 'X-Forwarded-For': '192.0.2.99' }), env)).status).toBe(429);
    for (let i = 0; i < CREATE_LIMIT; i++) {
      expect((await worker.fetch(from('203.0.113.9', undefined, { 'X-Forwarded-For': `192.0.2.${i}` }), env)).status).toBe(201);
    }
    expect((await worker.fetch(from('203.0.113.9', undefined, { 'X-Forwarded-For': '192.0.2.200' }), env)).status).toBe(429);
    expect(asked).toHaveLength(2 * CREATE_LIMIT);
  });

  it('addresses of one IPv6 /64 network share a count', async () => {
    const worker = await loadWorker();
    const { env } = envWith(() => ({ create: async () => true }));
    for (let i = 0; i < CREATE_LIMIT; i++) expect((await worker.fetch(from(`2001:db8:7:9::${(i + 1).toString(16)}`), env)).status).toBe(201);
    expect((await worker.fetch(from('2001:db8:7:9:abcd::1'), env)).status).toBe(429);
    expect((await worker.fetch(from('2001:db8:7:a::1'), env)).status).toBe(201);
  });

  it('local addresses are never limited: http://localhost:5199/api/rooms, 127.0.0.1 and [::1]', async () => {
    const worker = await loadWorker();
    const { env, asked } = envWith(() => ({ create: async () => true }));
    for (const url of ['http://localhost:5199/api/rooms', 'http://127.0.0.1:5199/api/rooms', 'http://[::1]:5199/api/rooms', 'http://localhost:5173/api/rooms']) {
      for (let i = 0; i < CREATE_LIMIT * 4; i++) {
        expect((await worker.fetch(from('203.0.113.10', url), env)).status, url).toBe(201);
        expect((await worker.fetch(from(null, url), env)).status, url).toBe(201);
      }
    }
    expect(asked).toHaveLength(4 * CREATE_LIMIT * 4 * 2);
    // The same address from the public hostname is counted from nothing.
    expect((await worker.fetch(from('203.0.113.10'), env)).status).toBe(201);
    // A hostname that only starts like a local one is not local.
    const lookalike = 'https://localhost.cards.example/api/rooms';
    for (let i = 0; i < CREATE_LIMIT; i++) expect((await worker.fetch(from('203.0.113.11', lookalike), env)).status).toBe(201);
    expect((await worker.fetch(from('203.0.113.11', lookalike), env)).status).toBe(429);
  });
});

describe('GET /api/rooms/:code', () => {
  it('says whether the room exists, for a code written in any case', async () => {
    const worker = await loadWorker();
    const { env, asked } = envWith((code) => ({ exists: async () => code === '7KQ4' }));
    const yes = await worker.fetch(get('/api/rooms/7kq4'), env);
    expect(yes.status).toBe(200);
    expect(await yes.json()).toEqual({ exists: true });
    const no = await worker.fetch(get('/api/rooms/ABCD'), env);
    expect(no.status).toBe(404);
    expect(await no.json()).toEqual({ exists: false });
    expect(asked).toEqual(['7KQ4', 'ABCD']);
  });

  it('a code that cannot be a room code is 404 without asking any room', async () => {
    const worker = await loadWorker();
    const { env, asked } = envWith(() => ({ exists: async () => true }));
    for (const path of ['/api/rooms/toolong', '/api/rooms/ab', '/api/rooms/%E0%A4%A', '/api/rooms/AB-D']) {
      const res = await worker.fetch(get(path), env);
      expect(res.status, path).toBe(404);
    }
    expect(asked).toEqual([]);
  });

  it('a room object that throws answers 503, which is neither "exists" nor "no such room"', async () => {
    const worker = await loadWorker();
    const { env } = envWith(() => ({ exists: async () => boom() }));
    const res = await worker.fetch(get('/api/rooms/7KQ4'), env);
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ error: 'unavailable' });
  });
});

describe('GET /api/rooms/:code/ws', () => {
  it('hands the request to the room object', async () => {
    const worker = await loadWorker();
    const seen: Request[] = [];
    const { env, asked } = envWith(() => ({
      fetch: async (request: Request) => {
        seen.push(request);
        return new Response('from the room', { status: 426 });
      },
    }));
    const request = get('/api/rooms/7kq4/ws');
    const res = await worker.fetch(request, env);
    expect(res.status).toBe(426);
    expect(await res.text()).toBe('from the room');
    expect(asked).toEqual(['7KQ4']);
    expect(seen).toEqual([request]);
  });

  it('a room object that throws answers 503', async () => {
    const worker = await loadWorker();
    const { env } = envWith(() => ({ fetch: async () => boom() }));
    const res = await worker.fetch(get('/api/rooms/7KQ4/ws'), env);
    expect(res.status).toBe(503);
  });
});

describe('everything else', () => {
  it('health, and 404 for unknown paths', async () => {
    const worker = await loadWorker();
    const { env, asked } = envWith(() => ({}));
    const health = await worker.fetch(get('/api/health'), env);
    expect(health.status).toBe(200);
    expect(await health.json()).toEqual({ ok: true });
    expect((await worker.fetch(get('/api/nothing'), env)).status).toBe(404);
    expect((await worker.fetch(post('/api/rooms/7KQ4'), env)).status).toBe(405);
    expect(asked).toEqual([]);
  });
});

describe('review probes', () => {
  const fromIp = (ip: string, method = 'POST', path = '/api/rooms'): Request =>
    new Request(`https://cards.example${path}`, { method, headers: { 'CF-Connecting-IP': ip } });

  it('requests that are not POST /api/rooms do not use up the creation limit', async () => {
    const worker = await loadWorker();
    const { env } = envWith(() => ({ create: async () => true, exists: async () => true }));
    for (let i = 0; i < 20; i++) {
      expect((await worker.fetch(fromIp('203.0.113.50', 'GET'), env)).status).toBe(405);
      expect((await worker.fetch(fromIp('203.0.113.50', 'GET', '/api/rooms/7KQ4'), env)).status).toBe(200);
      expect((await worker.fetch(fromIp('203.0.113.50', 'GET', '/api/health'), env)).status).toBe(200);
    }
    for (let i = 0; i < CREATE_LIMIT; i++) expect((await worker.fetch(fromIp('203.0.113.50'), env)).status).toBe(201);
    expect((await worker.fetch(fromIp('203.0.113.50'), env)).status).toBe(429);
  });

  it('the limiter is one per isolate: the same Worker module keeps counting across requests from one address', async () => {
    const worker = await loadWorker();
    const again = await loadWorker();
    const { env } = envWith(() => ({ create: async () => true }));
    for (let i = 0; i < CREATE_LIMIT; i++) expect((await (i % 2 === 0 ? worker : again).fetch(fromIp('203.0.113.51'), env)).status).toBe(201);
    expect((await again.fetch(fromIp('203.0.113.51'), env)).status).toBe(429);
  });

  it('a 429 answer is JSON', async () => {
    const worker = await loadWorker();
    const { env } = envWith(() => ({ create: async () => true }));
    for (let i = 0; i < CREATE_LIMIT; i++) await worker.fetch(fromIp('203.0.113.52'), env);
    const res = await worker.fetch(fromIp('203.0.113.52'), env);
    expect(res.status).toBe(429);
    expect(res.headers.get('Content-Type')).toMatch(/^application\/json/);
  });
});
