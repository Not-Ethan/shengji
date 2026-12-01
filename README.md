# Shengji · finding friends

A real-time multiplayer card game for 4–16 players, with private hands, reconnects, and English / Simplified Chinese interfaces.

![Application preview](demo/app.png)

[Watch the short demo](demo/demo.mp4) · [Demo walkthrough](demo/README.md)

A browser game of 升级 (Shengji) in its 找朋友 (finding friends) form, for a
group of friends playing their own house rules. One player creates a room and
sends the code or the link; everyone else opens it and picks a name. There are
no accounts. The interface is in English and Simplified Chinese, and is made
for a phone held sideways or a laptop. Four to sixteen players, with as many
decks as the table needs.

The rules the game follows are in [`docs/rules.md`](docs/rules.md). That file
is the source of truth: the code follows it, and it is never edited to suit
the code.

## Run it on your computer

You need Node 24. The repository pins it in `.nvmrc`. Node 25 is not
supported by the toolchain.

```sh
nvm use          # picks up .nvmrc (24.12.0); `nvm install` first if it is missing
npm install
npm run dev      # http://localhost:5173
```

`npm run dev` runs everything in one process: the React app, the Worker and
the room Durable Objects (in workerd, through the Cloudflare Vite plugin).
Rooms are stored under `.wrangler/state`, so they survive a restart.

To play from phones on the same Wi-Fi, run `npm run dev -- --host` and open
the network address it prints.

### Trying the table on your own

With `npm run dev` running, `tests/integration/seed-room.ts` creates a room,
seats scripted players in it and prints a link with one seat left for you:

```sh
node tests/integration/seed-room.ts                       # 4 players, you in the last seat
node tests/integration/seed-room.ts --players 13 --dealer you   # you deal the first round
```

The header of that file lists the options (players, decks, speed, your seat,
host, dealer). Stop it with Ctrl-C.

In development, or with `?debug=1` in the address, the page has a
`window.__shengji` hook: `view()` is the latest view and `suggest()` a legal
move for you right now.

## Tests

```sh
npm test                   # Vitest: the rules engine, the room, the client's helpers, simulations
npm run typecheck          # TypeScript over the client, the Worker and the tests
npm run build              # production build
npm run test:integration   # scripted players against a real local server (its own, on port 5199)
npm run test:e2e           # Playwright: real browsers through the real interface (its own server, on port 5198)
```

The browser tests need Playwright's Chromium once:
`npx playwright install chromium`. They play a full round with four browser
windows, check that nothing scrolls at the phone size, that a reload or a new
device puts a player back in their seat, and that big tables (up to 16
players, 33-card hands, 48 cards to bury) stay tappable. They save a
screenshot of every phase, in both languages, to `test-results/screens/`.

Neither the integration tests nor the browser tests use port 5173, so they can
run while `npm run dev` is up.

## Deploy to Cloudflare

The game runs on Cloudflare Workers with one Durable Object per room, on the
free plan. A game night stays well within the daily free limits.

1. Make a free Cloudflare account.
2. Log Wrangler in to it, once per computer:

   ```sh
   npx wrangler login
   ```

3. Build and deploy:

   ```sh
   npm run deploy
   ```

   The first deploy on a new account may ask you to choose a workers.dev
   subdomain; any free name will do, and it becomes part of the address. The
   game is then live at `https://shengji.<your-subdomain>.workers.dev`. Run
   `npm run deploy` again for every new version; a browser tab left open
   across a deploy reloads itself.

### Your own domain

1. Move the domain's DNS to Cloudflare. The registration can stay where it
   is, but on the free plan Cloudflare has to run the domain's DNS:
   1. In the Cloudflare dashboard, add the domain and choose the Free plan.
   2. Cloudflare scans the domain's existing DNS records. Compare them with
      the records at your registrar and add any that are missing, above all
      the email records (MX, and the TXT records for SPF, DKIM and DMARC).
      The scan does not always find every record, and one it misses stops
      working when the nameservers change.
   3. If DNSSEC is on at your registrar, turn it off there first, or the
      domain can stop resolving. It can be turned on again in Cloudflare once
      the domain is active.
   4. At the registrar, replace the nameservers with the two Cloudflare shows.
   5. Wait until the dashboard shows the domain as Active (Cloudflare also
      sends an email). This can take up to a day, and the steps below need it.
2. The hostname you want (for example `cards.example.com`) must not already
   have a CNAME record.
3. Either add the route to `wrangler.jsonc` and deploy again:

   ```jsonc
   "routes": [{ "pattern": "cards.example.com", "custom_domain": true }],
   "workers_dev": true   // keeps the workers.dev address, which is turned off once routes exist
   ```

   ```sh
   npm run deploy
   ```

   or, in the Cloudflare dashboard: Workers & Pages → shengji → Settings →
   Domains & Routes → Add → Custom Domain.
4. Cloudflare creates the DNS record and the certificate by itself.
5. If the game loads but never connects on the custom domain, check that
   WebSockets are on for the zone (the zone's Network settings; believed to be
   on by default).

### Strangers

There are no accounts: the room code is the only secret, and the address is
public. The server limits what one connection can do (messages per socket,
sockets per room, rooms created per address, devices per seat), and a room
nobody sits in is dropped after an hour. That stops one careless script, not a
determined one: anybody can still use up a free plan's daily allowance by
sending enough ordinary requests, and the game then stops saving moves until
00:00 UTC. It costs nothing, and it is unlikely for a private game. If it ever
happens, the free plan allows one rate-limiting rule (Security → WAF → Rate
limiting rules): limit requests to paths starting with `/api/rooms`, per IP,
over 10 seconds; and set `"workers_dev": false` so the workers.dev address
cannot be used to go round it.

## Where things are

| Path | What |
|---|---|
| `docs/rules.md` | the house rules: the source of truth |
| `docs/superpowers/specs/2026-11-28-shengji-design.md` | the app's design, with mockups in `docs/superpowers/specs/mockups/` |
| `docs/superpowers/plans/2026-11-28-shengji-web-app.md` | the build plan |
| `docs/superpowers/research/2026-11-28-cloudflare-setup.md` | the Cloudflare and Vite setup, checked against the current docs |
| `src/engine/` | the rules, pure TypeScript |
| `src/room/` | the room state machine and each player's view, pure TypeScript |
| `src/worker/` | the Worker and the room Durable Object |
| `src/client/` | the React app; all its text is in `src/client/i18n/` (English and Chinese) |
| `tests/` | mirrors `src/`; `tests/integration/` and `tests/e2e/` run against a local server |
