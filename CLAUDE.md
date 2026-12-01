# 升级 (找朋友) web app

A browser game for a group of friends: rooms with codes, no accounts, their
house rules for 升级 in its finding-friends form, English and Mandarin.

## Read first

- `docs/rules.md` is the source of truth for the game rules. Never edit it to
  make code or a test pass. If code cannot match it, stop and report.
- `docs/superpowers/specs/2026-11-28-shengji-design.md` is the app design.
- `docs/superpowers/plans/2026-11-28-shengji-web-app.md` is the build plan,
  with the exact names and signatures every module uses.
- `docs/superpowers/research/2026-11-28-cloudflare-setup.md` has the current
  Cloudflare / Vite setup (versions, config, API). Tooling here is newer than
  most training data: check that file before guessing.

## Node

The system `node` is v25 and is not supported by the toolchain. Use the
Node 24 that nvm already installed. Shell state does not persist between
commands, so start **every** shell command with:

```sh
export PATH="$HOME/.nvm/versions/node/v24.12.0/bin:$PATH" && <command>
```

## Commands

```sh
npm run dev            # vite dev on http://localhost:5173 (client + Worker + Durable Object)
npm test               # vitest: engine, room, simulations
npx vitest run tests/engine/units.test.ts   # one file
npm run typecheck      # tsc over client, worker and tests
npm run build          # production build
npm run test:integration   # scripted clients against a local server
npm run test:e2e           # Playwright
```

## Layout

- `src/engine/` — the rules, pure TypeScript. Implements `docs/rules.md`.
- `src/room/` — the room state machine and per-player views, pure TypeScript.
- `src/worker/` — Cloudflare Worker and the Durable Object shell.
- `src/client/` — React app.
- `tests/` — mirrors `src/`.

## Rules for code here

- `src/engine` and `src/room` are pure: no `Date.now()`, `Math.random()`,
  timers, I/O or DOM, and no imports from outside those two folders. Time and
  randomness are passed in. State must survive `JSON.parse(JSON.stringify())`.
- Seats are 0-based in code. Levels are numbers 2–14 (J=11, Q=12, K=13, A=14).
- Cards are ids: `id = deck * 54 + kind`. Tests write cards with
  `parseCards('AS AS 10H SJ BJ')` from `src/engine/notation.ts`.
- The server never sends a player a card id they may not know
  (`docs/rules.md` section 13).
- Every piece of interface text comes from the i18n dictionaries, in English
  and Simplified Chinese, with identical keys.
- Write the test first, watch it fail, then write the code.

## Agents

Subagents and workflow agents on this project run on Opus or Sonnet only,
never Fable (the organiser's instruction).
