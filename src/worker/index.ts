// The Worker: creates rooms and routes each room's sockets to its Durable
// Object. Everything else under /api/ is 404; the client's files are served
// as static assets before the Worker runs (wrangler.jsonc).
//
//   POST /api/rooms            201 { "code": "7KQ4" }
//   GET  /api/rooms/:code      200 { "exists": true }  |  404 { "exists": false }
//   GET  /api/rooms/:code/ws   the room's WebSocket (404 JSON when there is no such room)
//   GET  /api/health           200 { "ok": true }
//
// A room object can fail with a passing error (Durable Objects do, now and
// then). Creating a room then tries the next code; the other routes answer
// 503 { "error": "unavailable" }, which the client takes as "try again", never
// as "no such room".
//
// One address may create CREATE_LIMIT rooms a minute (counted in this
// isolate's memory, so approximately); past that POST /api/rooms answers
// 429 { "error": "rate-limited" } with Retry-After, and no room object is
// asked. Requests to localhost are never limited: local development and the
// test servers create rooms in bursts, and in production the hostname is the
// owner's domain.

import { makeCode, normalizeCode } from '../room/codes';
import { CREATE_WINDOW_MS, CreateLimiter, createKey } from './limits';
import { secureRandom } from './room-do';

export { RoomDO } from './room-do';

// Codes are drawn at random until one is free.
const CREATE_TRIES = 8;

const LOCAL_HOSTNAMES = new Set(['localhost', '127.0.0.1', '[::1]']);

// Rooms created per address, in this isolate.
const creations = new CreateLimiter();

const ROOM_PATH = /^\/api\/rooms\/([^/]+)(\/ws)?$/;

function methodNotAllowed(allow: string): Response {
  return new Response(null, { status: 405, headers: { Allow: allow } });
}

const noSuchRoom = (): Response => Response.json({ exists: false }, { status: 404 });
const unavailable = (): Response => Response.json({ error: 'unavailable' }, { status: 503 });
const rateLimited = (): Response =>
  Response.json({ error: 'rate-limited' }, { status: 429, headers: { 'Retry-After': String(CREATE_WINDOW_MS / 1000) } });

// Whether this request may create a room now (and counts it if so).
function mayCreate(request: Request, url: URL): boolean {
  if (LOCAL_HOSTNAMES.has(url.hostname)) return true;
  return creations.allow(createKey(request.headers.get('CF-Connecting-IP')), Date.now());
}

function codeFrom(segment: string): string | null {
  try {
    return normalizeCode(decodeURIComponent(segment));
  } catch {
    return null;
  }
}

export default {
  async fetch(request, env): Promise<Response> {
    const url = new URL(request.url);
    const { pathname } = url;

    if (pathname === '/api/health') {
      if (request.method !== 'GET') return methodNotAllowed('GET');
      return Response.json({ ok: true });
    }

    if (pathname === '/api/rooms') {
      if (request.method !== 'POST') return methodNotAllowed('POST');
      if (!mayCreate(request, url)) return rateLimited();
      let failed = false;
      for (let i = 0; i < CREATE_TRIES; i++) {
        const code = makeCode(secureRandom);
        try {
          if (await env.ROOMS.getByName(code).create(code)) return Response.json({ code }, { status: 201 });
        } catch (error) {
          failed = true;
          console.error('creating a room failed', error);
        }
      }
      return failed ? unavailable() : Response.json({ error: 'no-free-code' }, { status: 503 });
    }

    const match = ROOM_PATH.exec(pathname);
    if (match !== null) {
      if (request.method !== 'GET') return methodNotAllowed('GET');
      const code = codeFrom(match[1]);
      if (code === null) return noSuchRoom();
      const room = env.ROOMS.getByName(code);
      try {
        // The object answers 404 itself when it holds no room, and 426 without an upgrade.
        if (match[2] !== undefined) return await room.fetch(request);
        return (await room.exists()) ? Response.json({ exists: true }) : noSuchRoom();
      } catch (error) {
        console.error('a room did not answer', error);
        return unavailable();
      }
    }

    return new Response(null, { status: 404 });
  },
} satisfies ExportedHandler<Env>;
