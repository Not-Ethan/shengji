# Technical brief: Vite + React + Worker + SQLite Durable Object on the Workers Free plan

Researched 2026-11-28. Versions come from `npm view` run today. Everything else comes from the current Cloudflare, Vite and Node docs and the workers-sdk changelogs. Anything marked **UNCONFIRMED** is not in a current official source.

---

> **Decision taken after this research (2026-11-28):** the machine already has Node 24.12.0 (Maintenance LTS) under nvm, which Wrangler, Vite 8 and Vitest 5 all support, so the project uses that instead of installing Node 26. Durable Object tests use plain Vitest on the pure room logic plus a scripted client against `vite dev`; `@cloudflare/vitest-plugin` is not used.

## 0. Things that change the plan

1. **Node 25 is end-of-life** (2026-06-01). Wrangler only supports Node versions that are Current, Active LTS or Maintenance LTS, and Vitest 5's `engines` field excludes Node 25. **Switch to Node 26 LTS (26.13.1)** (§6).
2. **The tests use a new package.** `@cloudflare/vitest-plugin` replaces `@cloudflare/vitest-pool-workers`. The old package only supports Vitest 4 (§5).
3. **Durable Object classes can be declared in a new `exports` field**, which replaces the `migrations` array. The legacy `migrations` / `new_sqlite_classes` flow still works. A Worker can use one or the other, and the switch to `exports` is one-way (§3).
4. **The Vite plugin is on v1 (stable).** v2 is a release candidate (`2.0.0-rc.6`). It uses `cloudflare.config.ts` and the new `cf` CLI instead of Wrangler, and `cf` also excludes Node 25. **Use v1 with `wrangler.jsonc` and `wrangler deploy`.** Vite+ (`vp`) and `cf` are optional new tools and are not needed.
5. **`@cloudflare/workers-types` v5 removed the dated entrypoints.** The Vite plugin tutorial still shows `"@cloudflare/workers-types/2023-07-01"`, which no longer exists. I checked the v5 tarball: it contains only `index.d.ts` and `experimental/`. Use `wrangler types` instead.
6. **Compatibility-date behaviour:**
   - On dates ≥ 2026-08-04, `nodejs_compat` is on by default.
   - On dates ≥ 2026-04-07, the runtime replies to WebSocket Close frames itself.
   - On dates ≥ 2026-02-24, `deleteAll()` also deletes the alarm.

---

## 1. Free plan: availability, limits and a game-night estimate

**Availability:**
- Durable Objects are on the Free plan with the SQLite backend only, and SQLite is what we want.
- No doc restricts the Hibernation API or alarms on Free. The pricing page lists "WebSocket messages, and alarm invocations" as Free-plan request types.
- Sources: https://developers.cloudflare.com/durable-objects/platform/pricing/ , https://developers.cloudflare.com/workers/platform/pricing/#durable-objects , https://developers.cloudflare.com/changelog/post/2025-04-07-durable-objects-free-tier/

**Daily Free limits.** All reset at 00:00 UTC. Once you exceed a limit, "further operations of that type will fail with an error".

| Dimension | Free limit |
|---|---|
| Worker requests | 100,000/day. Static asset requests are "free and unlimited". A WebSocket upgrade through a Worker is 1 request, and messages relayed through it are not counted. Worker CPU: 10 ms per invocation. |
| DO requests | 100,000/day. Counts HTTP, RPC sessions, incoming WebSocket messages and alarm invocations. |
| DO duration | 13,000 GB-s/day, billed at 128 MB per object. An object that is idle and eligible to hibernate is not billed. |
| Rows read / written | 5,000,000 / 100,000 per day. KV `get/put/delete/list` count as rows. Each `setAlarm()` is 1 row written, and deletes count as writes. |
| SQLite storage | 5 GB per account |
| DO classes | 100 |
| Key + value size | 8 MB combined |
| WebSocket incoming message | 32 MiB |
| DO CPU | 30 s per request (default), reset on every incoming message |

Sources: https://developers.cloudflare.com/durable-objects/platform/limits/ , https://developers.cloudflare.com/workers/platform/limits/ , https://developers.cloudflare.com/workers/platform/pricing/

**How messages and alarms are counted:**
- Outgoing messages and protocol pings are free.
- Incoming messages are billed at 20:1, so 100 messages count as 5 requests. **UNCONFIRMED** whether 20:1 also applies to the Free 100k/day cap. The docs say it applies "for billing purposes", so the estimate below assumes 1:1.
- Auto-responses set with `setWebSocketAutoResponse` cost nothing.
- Each alarm invocation is 1 request, and each `setAlarm` is 1 row written.

**Estimate.** Assumptions: 8 players, 4 hours, 5,000 incoming messages, 500 alarms, 50 connects or reconnects, one KV write per message and per alarm.

| Dimension | Estimate | Share of Free limit |
|---|---|---|
| DO requests | about 5,550 | 5.5% |
| Worker requests | about 150 | under 1% |
| Duration (worst case, never hibernates) | 14,400 s × 0.125 GB = 1,800 GB-s | 14% |
| Rows written | about 6,000 | 6% |
| Rows read and storage | negligible | – |

**A game night cannot plausibly hit any limit.**
- **Rows written is the limit to watch.** Store room state as one KV value per write, or a few, rather than many rows or indexed SQL rows. Each index update counts as an extra row written.
- One room awake for a full 24 hours uses about 10,800 GB-s, which still fits.
- 00:00 UTC is mid-evening in the US, so a game night spans two quota days.

**UNCONFIRMED:**
- The per-object storage cap on Free: the limits table says 10 GB and the FAQ says 1 GB. It doesn't matter here.
- Whether the Workers Free 10 ms CPU limit applies inside DO handlers. The DO table says 30 s. Card-game handlers use well under 1 ms either way.

## 2. Alarms as timers

Sources: https://developers.cloudflare.com/durable-objects/api/alarms/ and https://developers.cloudflare.com/durable-objects/api/sqlite-storage-api/#alarms

**Timing:**
- Alarms have "millisecond granularity and will usually execute within a few milliseconds after the set time, but can be delayed by up to a minute due to maintenance or failures while failover takes place."
- `setAlarm(Date.now() + 250)` is fine. A time ≤ `Date.now()` runs "in the immediate future".
- **No minimum interval is documented.** Treat about 250 ms as practical but **UNCONFIRMED**.

**One alarm per object:**
- Each object has one alarm, and `setAlarm` overrides the existing one.
- Keep the deadlines in storage (for example `nextDealTickAt` and `countdownEndsAt`) and always set the alarm to the earliest one.
- `getAlarm()` inside `alarm()` returns `null` unless `setAlarm` was called after the handler started.
- `deleteAlarm()` does not cancel a handler that is already running.
- Only one `alarm()` runs at a time.

**Retries:**
- Delivery is at-least-once.
- An uncaught exception causes up to 6 retries with exponential backoff starting at 2 s, and only for the latest `setAlarm`.
- So: wrap the handler in try/catch, reschedule on error, and make each tick idempotent. For example, store a `tickSeq` and the deadline, and do nothing if `Date.now() < deadline` or the tick was already applied.
- `alarmInfo.retryCount` and `alarmInfo.isRetry` tell you when a run is a retry.

**Wake-up:**
- When the object wakes, the constructor runs before `alarm()`. Don't call `setAlarm` in the constructor without checking `getAlarm()` first.
- Alarms and other events keep the object out of hibernation while ticks are running, which is fine.

**Clock:**
- In deployed Workers, `Date.now()` only advances after I/O (a Spectre mitigation), so read it at the start of each event and don't busy-wait.
- Send clients an absolute `deadline` epoch and let them render the countdown.
- Source: https://developers.cloudflare.com/workers/runtime-apis/performance/

**`setTimeout` as an alternative:**
- It works, but "Events such as alarms, incoming requests, and scheduled callbacks prevent hibernation. This includes `setTimeout` and `setInterval`." A pending timer also prevents eviction.
- That keeps the object billed for duration. For one room this is within the free budget (above).
- **Timers are not durable.** They are lost if the object restarts after a crash, an eviction, or a forced code update. A forced update also disconnects the sockets.
- Sources: https://developers.cloudflare.com/durable-objects/concepts/durable-object-lifecycle/ , https://developers.cloudflare.com/durable-objects/best-practices/websockets/
- **Recommendation:** use alarms as the source of truth, with the deadline persisted. Optionally, a `setTimeout` chain can drive sub-second deal ticks while sockets are connected, with an alarm as backstop.
- **UNCONFIRMED:** `setTimeout` precision inside a DO is not documented.
- A cheaper design to consider: broadcast the whole deal schedule with timestamps once and let clients animate it, so the server needs no ticks.

## 3. Project setup: one project, Vite + React + Worker + DO

**Recommended path:** `@cloudflare/vite-plugin` v1 is the stable plugin, and the React framework guide and tutorial both use it.
- Sources: https://developers.cloudflare.com/workers/vite-plugin/ , https://developers.cloudflare.com/workers/vite-plugin/tutorial/ , https://developers.cloudflare.com/workers/framework-guides/web-apps/react/
- The v2 rc changes are listed at https://developers.cloudflare.com/workers/vite-plugin/v2-beta/

**Versions** (npm `latest` tags, 2026-11-28):

| Package | Version | Notes |
|---|---|---|
| vite | 8.4.0 | engines `^20.19.0 \|\| >=22.12.0` |
| @vitejs/plugin-react | 6.3.0 | peer `vite ^8` |
| @cloudflare/vite-plugin | **1.70.2** | peer `vite ^6.1 \|\| ^7 \|\| ^8`, `wrangler ^4.168.0`. Do not use 2.0.0-rc.6. |
| wrangler | 4.169.0 | engines `node >=22.12.0` |
| @cloudflare/workers-types | 5.20261128.1 | Optional. The docs recommend `wrangler types`. |
| react, react-dom | 19.3.1 | – |
| @types/react, @types/react-dom | 19.3.3, 19.3.0 | – |
| typescript | 7.0.2 | The create-vite 9.4.0 `react-ts` template pins `~7.0.2` with `tsc -b`. The previous line is 6.0.3. |
| vitest | 5.1.2 | The V4 line is 4.1.12. |
| @cloudflare/vitest-plugin | 1.10.0 | peer `vitest ^4.1.0 \|\| ^5.0.0` |
| @playwright/test | 1.65.1 | – |

**Install:**
```sh
npm create vite@latest -- card-game --template react-ts
npm i -D @cloudflare/vite-plugin wrangler vitest @cloudflare/vitest-plugin @playwright/test
npx wrangler types        # generates worker-configuration.d.ts (Env + runtime types)
```
Alternative: `npm create cloudflare@latest -- my-app --framework=react` (create-cloudflare 2.75.2). **UNCONFIRMED** whether it now produces a v1 or a v2 layout, so check the output if you use it.

**`wrangler.jsonc`:**
```jsonc
{
  "$schema": "./node_modules/wrangler/config-schema.json",
  "name": "card-game",
  "main": "./worker/index.ts",
  // Docs say "today's date". Keep it at or below the bundled workerd date
  // (plugin 1.70.2 ships miniflare 5.20261123.x) to avoid the local fallback warning.
  "compatibility_date": "2026-11-20",
  "upload_source_maps": true,
  "observability": { "enabled": true },
  "assets": {
    // "directory" is not used with the Vite plugin; build output fills it in
    "not_found_handling": "single-page-application",
    "run_worker_first": ["/api/*"]          // "!"-prefixed patterns are exceptions; max 100
  },
  "durable_objects": {
    "bindings": [{ "name": "GAME_ROOM", "class_name": "GameRoom" }]
  },
  // Preferred (Wrangler >= 4.107.0; vite dev, vitest and wrangler types read it):
  "exports": {
    "GameRoom": { "type": "durable-object", "storage": "sqlite" }
  }
  // OR the legacy form (mutually exclusive with exports; you can move to exports later, never back):
  // "migrations": [{ "tag": "v1", "new_sqlite_classes": ["GameRoom"] }]
}
```

Notes on routing and deploy:
- `run_worker_first` arrays need Wrangler 4.20+ and plugin 1.7+.
- Without `run_worker_first`, browser navigations (`Sec-Fetch-Mode: navigate`) to unknown paths get `index.html` and never reach the Worker. Non-navigation requests, including WebSocket upgrades, that match no asset do reach the Worker.
- `vite build` writes `dist/client/` and a generated `wrangler.json`. `wrangler deploy` uses that generated file.
- `wrangler versions upload` cannot apply DO class changes. Use `wrangler deploy`.

Sources: https://developers.cloudflare.com/workers/static-assets/routing/single-page-application/ , https://developers.cloudflare.com/workers/static-assets/routing/worker-script/ , https://developers.cloudflare.com/durable-objects/reference/durable-objects-migrations/ , https://developers.cloudflare.com/workers/wrangler/configuration/ ; Wrangler changelog 4.107.0 ("Add support for declarative Durable Object exports").

**`vite.config.ts`:**
```ts
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { cloudflare } from "@cloudflare/vite-plugin";

export default defineConfig({
  plugins: [react(), cloudflare({ viteEnvironment: { name: "worker" } })],
  environments: { worker: { build: { sourcemap: true } } },
  server: { port: 5173, strictPort: true },
});
```
Optional plugin settings:
- `persistState`: defaults to `.wrangler/state`.
- `inspectorPort`: defaults to 9229.
- `tunnel`: shares the dev server over a Cloudflare Tunnel, useful for testing on phones.

Source: https://developers.cloudflare.com/workers/vite-plugin/reference/api/

**`package.json` scripts** (from the get-started guide, plus the Vite template build):
```json
"dev": "vite dev",
"build": "tsc -b && vite build",
"preview": "npm run build && vite preview",
"deploy": "npm run build && wrangler deploy",
"cf-typegen": "wrangler types",
"test": "vitest"
```

**TypeScript setup:**
- Add a `tsconfig.worker.json` with `"include": ["worker", "worker-configuration.d.ts"]` and reference it from the root `tsconfig.json`.
- The docs show `compilerOptions.types: ["./worker-configuration.d.ts"]`. **UNCONFIRMED** whether a relative path in `types` behaves the same under TS 7, so `include` is the safer choice.
- Re-run `wrangler types` after every config change.
- With compat date ≥ 2026-08-04, `nodejs_compat` is on by default. `wrangler types` may suggest installing `@types/node`.
- Source: https://developers.cloudflare.com/workers/languages/typescript/

**WebSocket upgrades through the Vite dev server:**
- The plugin sends upgrade requests directly to the Worker in dev (fixed in plugin 1.37.2). Vite's own HMR socket uses the `vite-hmr` subprotocol on the same port.
- Do **not** add `server.proxy` for `/api`.
- WebSockets to Workers are **not** supported in Vite middleware mode.
- Headers on the 101 response are forwarded in `vite dev`.
- The `assets` routing config is applied in dev exactly as in production.
- Source: workers-sdk `packages/vite-plugin-cloudflare/CHANGELOG.md`.

## 4. Durable Object API with code

Sources:
- https://developers.cloudflare.com/durable-objects/api/base/
- https://developers.cloudflare.com/durable-objects/api/state/
- https://developers.cloudflare.com/durable-objects/best-practices/websockets/
- https://developers.cloudflare.com/durable-objects/api/sqlite-storage-api/
- https://developers.cloudflare.com/durable-objects/api/namespace/

```ts
// worker/index.ts
import { DurableObject } from "cloudflare:workers";

type Attachment = { playerId: string; seat: number };   // <= 16 KiB serialized
type GameState = { phase: string; deadline?: number; tickSeq: number /* ... */ };

export class GameRoom extends DurableObject<Env> {
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);                     // runs again after every hibernation wake-up; keep it light
    // Optional: answer client heartbeats without waking the object (no duration billed)
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair("ping", "pong"));
  }

  async fetch(request: Request): Promise<Response> {
    if (request.headers.get("Upgrade")?.toLowerCase() !== "websocket")
      return new Response("Expected WebSocket", { status: 426 });
    const playerId = new URL(request.url).searchParams.get("player") ?? crypto.randomUUID();
    const [client, server] = Object.values(new WebSocketPair());
    this.ctx.acceptWebSocket(server, [`player:${playerId}`]);   // hibernatable; do NOT call server.accept()
    server.serializeAttachment({ playerId, seat: -1 } satisfies Attachment);
    return new Response(null, { status: 101, webSocket: client });
  }

  async webSocketMessage(ws: WebSocket, message: string | ArrayBuffer) {
    const me = ws.deserializeAttachment() as Attachment;
    const state = (this.ctx.storage.kv.get("state") as GameState | undefined) ?? { phase: "lobby", tickSeq: 0 };
    // ...apply the action...
    this.ctx.storage.kv.put("state", state);                    // synchronous KV (SQLite-backed only)
    await this.ctx.storage.setAlarm(Date.now() + 500);          // 1 row written
    const msg = JSON.stringify({ type: "state", state });
    for (const peer of this.ctx.getWebSockets()) peer.send(msg); // or getWebSockets("player:<id>")
  }

  async webSocketClose(ws: WebSocket, code: number, reason: string, wasClean: boolean) {
    // compat date >= 2026-04-07: the runtime already completed the close handshake.
    // On older dates you MUST call ws.close(code, reason) here or clients see 1006.
  }

  async webSocketError(ws: WebSocket, error: unknown) {
    console.error(error instanceof Error ? error.message : String(error));
  }

  async alarm(info?: AlarmInvocationInfo) {
    try {
      const state = this.ctx.storage.kv.get("state") as GameState | undefined;
      if (!state?.deadline || Date.now() < state.deadline) return;   // idempotency guard
      // ...advance one tick, persist, broadcast, setAlarm(next deadline)...
    } catch (e) {
      console.error("alarm failed", info?.retryCount, e);
      await this.ctx.storage.setAlarm(Date.now() + 1000);           // don't rely on the 6 retries
    }
  }

  async resetRoom() {
    await this.ctx.storage.deleteAll();   // atomic; also deletes the alarm on compat >= 2026-02-24
  }
}

export default {
  async fetch(request, env): Promise<Response> {
    const url = new URL(request.url);
    const m = url.pathname.match(/^\/api\/rooms\/([A-Z0-9]{4,8})\/ws$/);
    if (m) {
      if (request.headers.get("Upgrade")?.toLowerCase() !== "websocket")
        return new Response("Expected WebSocket", { status: 426 });
      return env.GAME_ROOM.getByName(m[1]).fetch(request);   // forward the upgrade with stub.fetch
    }
    if (url.pathname.startsWith("/api/")) return Response.json({ ok: true });
    return new Response(null, { status: 404 });
  },
} satisfies ExportedHandler<Env>;
```

**WebSocket API facts:**
- `acceptWebSocket`: up to 32,768 sockets per object, up to 10 tags per socket, each tag up to 256 characters.
- `getWebSockets(tag?)` can still return sockets in the CLOSING state.
- `getTags(ws)` returns a socket's tags.
- Ping frames never reach `webSocketMessage`.
- Attachments survive hibernation, are capped at 16,384 bytes, are lost when the socket closes, and must be re-serialized after every change.

**Storage facts:**
- Sync KV: `ctx.storage.kv.get / put / delete / list`, SQLite-backed objects only. Data lives in a hidden `__cf_kv` table.
- Async KV: `ctx.storage.get / put / delete / list`, up to 128 keys per call.
- Size limit for SQLite-backed objects: key + value ≤ 8 MB. The 128 KiB limit applies only to KV-backed objects.
- Writes with no `await` between them are combined and committed atomically.
- `transactionSync(cb)` runs a synchronous callback as a transaction.
- `ctx.storage.sql.exec(query, ...bindings)` cannot run `BEGIN`.
- Alarm methods: `setAlarm(Date | number)`, `getAlarm()` returning `number | null`, `deleteAlarm()`.

**Stubs:**
- `env.NS.getByName(name)` returns a stub immediately.
- The older form is `env.NS.get(env.NS.idFromName(name))`.
- `ctx.id.name` is available inside the object when the stub came from `getByName` or `idFromName`.

## 5. Testing and local servers

**Vitest plugin:**
- Use `@cloudflare/vitest-plugin` 1.10.0. It supports Vitest `^4.1.0 || ^5.0.0`, and Vitest 5 needs plugin ≥ 1.4.0.
- It replaces `@cloudflare/vitest-pool-workers` (0.23.0, peer `vitest ^4.1.0` only, last released 2026-10-07).
- Codemod for existing projects: `npx @cloudflare/codemods vitest:pool-workers-to-vitest-plugin`.
- Sources: https://developers.cloudflare.com/workers/testing/vitest-integration/write-your-first-test/ , https://developers.cloudflare.com/workers/testing/vitest-integration/migration-guides/migrate-to-vitest-plugin/

```ts
// vitest.config.ts (Vitest prefers this over vite.config.ts, so the cloudflare() dev plugin isn't loaded)
import { cloudflareTest } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";
export default defineConfig({
  plugins: [cloudflareTest({ wrangler: { configPath: "./wrangler.jsonc" } })],
});
```
For test types, add `"@cloudflare/vitest-plugin/types"` to the test tsconfig `types`.

**Helpers** (https://developers.cloudflare.com/workers/testing/vitest-integration/test-apis/):
- From `cloudflare:workers`: `env` and `exports` (`exports.default.fetch`). `exports` does not serve assets.
- From `cloudflare:test`:
  - `runInDurableObject(stub, (instance, state) => …)`
  - `runDurableObjectAlarm(stub)`, which runs the pending alarm immediately and returns a boolean
  - `listDurableObjectIds`
  - `evictDurableObject(stub, { webSockets: "hibernate" | "close" })`, useful for testing hibernation round-trips
  - `abortAllDurableObjects`

**Alarms and WebSockets in tests:**
- Both are supported. The official fixture `fixtures/vitest-plugin-examples/durable-objects/` has `alarm.test.ts` and `websockets.test.ts`. The WebSocket test opens a socket with `stub.fetch(url, { headers: { Upgrade: "websocket" } })`, then `response.webSocket.accept()`.
- **Known issue:** "Using WebSockets with Durable Objects is not supported with per-file storage isolation." Run those tests with `--max-workers=1 --no-isolate`, or put them in a separate Vitest project.
- Other known issues: no native V8 coverage (use Istanbul), and fake timers don't affect the simulators.
- The plugin injects `nodejs_compat` into tests.
- Sources: https://developers.cloudflare.com/workers/testing/vitest-integration/known-issues/ , https://developers.cloudflare.com/workers/testing/vitest-integration/isolation-and-concurrency/

**Suggested split:** pure game-rules modules tested with plain Vitest in Node (fast and deterministic), plus a `cloudflareTest` project for the DO.

**Local server for scripted clients and Playwright:**
- Use **`vite dev` at http://localhost:5173**, with WebSockets at `ws://localhost:5173/api/rooms/ABCD/ws`. The Vite default port moves up if 5173 is busy, so use `strictPort`.
- Use **`vite preview` at http://localhost:4173** to run the built Worker in workerd, which is closest to production.
- Vite binds `localhost` by default. Use `--host` for LAN access.
- **Don't use plain `wrangler dev`** (port 8787) for this setup. The docs drive Vite-plugin projects through `vite dev` and `vite preview`, and the input config has no `assets.directory`. **UNCONFIRMED** whether `wrangler dev -c dist/<name>/wrangler.json` works.
- Node 22+ has a global `WebSocket` client (unflagged in 22.0, no longer experimental in 22.4), so scripted bots need no `ws` package.
- Sources: https://vite.dev/config/server-options , https://vite.dev/config/preview-options , https://nodejs.org/api/globals.html

**UNCONFIRMED:** how closely alarm timing in local Miniflare matches production.

## 6. Node version

- **Node 25 is EOL.** The Node release schedule gives end-of-life on 2026-06-01. The last 25.x release is 25.9.0 from 2026-03-31; you have 25.3.0.
- Node 26 "Lithium" has been Active LTS since 2026-10-28 (latest 26.13.1). Node 24 is in Maintenance LTS (24.22.3). Node 27 is in alpha.
- Sources: https://nodejs.org/en/about/previous-releases , https://github.com/nodejs/Release (schedule.json)

**Tool support:**
- Wrangler: "We support running the Wrangler CLI with the Current, Active, and Maintenance versions of Node.js" (https://developers.cloudflare.com/workers/wrangler/install-and-update/), so Node 25 is outside policy. Its `engines` field (`>=22.12.0`) still accepts 25.
- vite 8.4.0 accepts 25.
- vitest 5.1.2 declares `^22.12.0 || ^24.0.0 || >=26.0.0`, which excludes 25 and gives an EBADENGINE warning. vitest 4.1.12 allows 25.
- The `cf` CLI (v2 tooling) declares `^22.23.0 || ^24.22.0 || ^26.12.0`.
- Known fixes: Wrangler fixed a Node 25 FileHandle issue in `d1 execute`, and a silent exit on Node 26 in 4.107.0. Current 4.169.0 includes both.

**Recommendation:** install Node 26.13.1 LTS and pin it with `.nvmrc` and `"engines": { "node": ">=26" }`. Cloudflare suggests `vp env` for managing Node versions; nvm, fnm or Volta also work.

## 7. Custom domain on the Free plan (deploy time)

Source: https://developers.cloudflare.com/workers/configuration/routing/custom-domains/

1. The domain must be an **active zone in the same Cloudflare account**. A Free zone is fine, but Free and Pro only allow a full setup, so change the nameservers at the registrar. A partial (CNAME) setup needs Business or higher. Source: https://developers.cloudflare.com/dns/zone-setups/
2. The hostname must **not already have a CNAME record**. Custom domains don't support wildcards.
3. Either add the route to `wrangler.jsonc` and run `npm run deploy`:
   ```jsonc
   "routes": [{ "pattern": "cards.example.com", "custom_domain": true }],
   "workers_dev": true   // otherwise workers_dev becomes false once routes exist
   ```
   Or use the dashboard: Workers & Pages → the Worker → Settings → Domains & Routes → Add → Custom Domain.
4. Cloudflare creates the DNS record and certificate automatically.
5. The first deploy needs `npx wrangler login`. A free `<worker>.<subdomain>.workers.dev` URL is always available and "intended for personal or hobby projects". Source: https://developers.cloudflare.com/workers/configuration/routing/workers-dev/
6. **UNCONFIRMED:** I did not check the zone-level "WebSockets" network setting. It is believed to be on by default; check it if upgrades fail on the custom domain.

---

Raw doc snapshots are saved next to this file in `cloudflare-doc-snapshots/` (the two large changelogs were left out).
