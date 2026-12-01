# 升级 (找朋友) Web App Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A browser game where friends create a room, share a code, and play complete games of their house variant of 升级 (找朋友), in English or Mandarin, on a sideways phone or a laptop.

**Architecture:** A pure TypeScript rules engine (`src/engine`) implements `docs/rules.md`. A pure room state machine (`src/room`) wraps it with players, settings, timers-as-data and per-player views. A Cloudflare Worker with one SQLite-backed Durable Object per room (`src/worker`) is a thin shell for WebSockets, storage and alarms. A React app (`src/client`) renders views and sends intents; it imports the engine for instant legality feedback.

**Tech Stack:** TypeScript, React 19, Vite 8 with `@cloudflare/vite-plugin` v1, Wrangler 4, Cloudflare Workers + Durable Objects (free plan), Vitest, Playwright. Node 24.12.0.

**Spec:** `docs/superpowers/specs/2026-11-28-shengji-design.md` (design) and `docs/rules.md` (rules; the source of truth for everything in `src/engine`). Tooling facts: `docs/superpowers/research/2026-11-28-cloudflare-setup.md`. Mockups: `docs/superpowers/specs/mockups/` (the two `.html` files hold exact sizes and colours).

## Global Constraints

- Every shell command starts with `export PATH="$HOME/.nvm/versions/node/v24.12.0/bin:$PATH" &&`. System Node is v25 and unsupported.
- Package versions: `vite@^8.4.0`, `@vitejs/plugin-react@^6.3.0`, `@cloudflare/vite-plugin@^1.70.2` (never 2.x), `wrangler@^4.169.0`, `react@^19.3.1`, `react-dom@^19.3.1`, `typescript@~7.0.2`, `vitest@^5.1.2`, `@playwright/test@^1.65.1`. `@cloudflare/vitest-plugin` is not used.
- `docs/rules.md` is never edited to make code pass. A conflict between this plan and `docs/rules.md` is resolved in favour of `docs/rules.md`, and reported.
- `src/engine` and `src/room` are pure: no `Date.now()`, `Math.random()`, timers, I/O, DOM, and no imports from outside those two folders. All state survives `JSON.parse(JSON.stringify(state))`: no `Map`, `Set`, class instances or `undefined`-valued fields in state.
- Seats are 0-based indices. Levels are numbers 2–14 (J=11, Q=12, K=13, A=14).
- Card id = `deck * 54 + kind`; kind = `suitIndex * 13 + (rank − 2)` for suits `S, H, C, D`; small joker kind 52; big joker kind 53.
- Players: minimum 4, maximum 16. Largest hand the lobby allows: 33 cards.
- The server never sends a player a card id they may not know (`docs/rules.md` §13).
- Every interface string comes from the i18n dictionaries; `en` and `zh` have identical key sets. The engine, room and server never produce display text.
- Layout is landscape-first: target 740 × 340 CSS px, usable at 667 × 320, no scrolling during play.
- Tests are Vitest files under `tests/`, mirroring `src/`. TDD: test first, see it fail, then implement.
- TypeScript settings already in the repo that every file must satisfy: `verbatimModuleSyntax` (type-only imports use `import type`), `erasableSyntaxOnly` (no `enum`, no `namespace`, no constructor parameter properties), `noUnusedLocals` and `noUnusedParameters` (prefix an unused parameter with `_`). There are three TypeScript projects: `tsconfig.app.json` (src/client), `tsconfig.worker.json` (src/worker, src/room, src/engine — no DOM, no Node types), `tsconfig.node.json` (config files and tests). A global declared for one must be declared for all that use it.
- One commit per task. Commit messages end with:
  `Co-Authored-By: Claude Fable 5.2 <noreply@anthropic.com>` and
  `Claude-Session: https://claude.ai/code/session_01RejV9WLG5TjPMmYGZj1BHB`.

## Review Focus

Things the spec implies but that are easy to leave untested, most likely first. Each has a test in the task named.

1. **A player's phone sleeps and wakes mid-round.** They must see everything public that happened (declarations, calls, a failed throw, the current trick's units) from the view alone. → Task 14, test "a fresh view is complete".
2. **The same intent arrives twice or late** (double tap on Play, a play sent as the trick ended, the alarm firing twice). State must not change the second time and nobody's turn may be skipped. → Task 13, tests "duplicate play is rejected" and "tick is idempotent".
3. **Big tables and wide hands.** 13–16 players with 6–8 decks: throw checking and follow checking must stay fast, and four-of-a-kind and wider sets must work. → Task 5 and Task 6 performance tests; Task 12 simulates `(N, D)` up to `(16, 8)`.
4. **Names.** Empty, 40 characters, Chinese, emoji, `<b>x</b>`, duplicates differing only in case or spaces. → Task 13, test "names are cleaned and unique"; Task 17 renders them as text.
5. **One player, two connections.** Two tabs, or phone then laptop: both get views, closing one does not mark the seat offline, and a claim from a new device does not lock out the old one. → Task 13 "claim adds a token", Task 15 integration "two sockets, one seat".

## File Structure

```
package.json  .nvmrc  tsconfig*.json  vite.config.ts  vitest.config.ts  wrangler.jsonc  index.html
src/engine/cards.ts        card ids, kinds, points, deck, shuffle
src/engine/notation.ts     parseCards / formatCards (tests, logs)
src/engine/table.ts        N,D → kitty, hand, friends, threshold, step; allowed decks
src/engine/order.ts        groups, positions, hand sorting
src/engine/units.ts        sets, tractors, unit order, canonical split, candidates, outlines
src/engine/throw.ts        beaten check, standing split, failed throw
src/engine/follow.ts       what a follower owes; legality of a follow
src/engine/trick.ts        matching and trick winner
src/engine/declare.ts      declarations and the kitty flip
src/engine/friends.ts      calls and their resolution
src/engine/scoring.ts      round result, levels, next dealer
src/engine/round.ts        the round state machine tying the above together
src/engine/bot.ts          a random legal player (simulations, integration bots, e2e helper)
src/engine/index.ts        re-exports
src/room/types.ts          room state, settings, intents, views, events (wire types)
src/room/presets.ts        dealing-speed presets, limits
src/room/names.ts          name cleaning
src/room/room.ts           createRoom, applyIntent, tick, nextWake
src/room/view.ts           buildView
src/worker/index.ts        Worker: create room, route WebSocket to the room object
src/worker/room-do.ts      Durable Object shell
src/client/main.tsx  App.tsx
src/client/net/connection.ts     reconnecting socket + store + useRoom
src/client/i18n/{index.ts,en.ts,zh.ts}
src/client/lib/…                 small pure helpers (labels, layout maths)
src/client/components/…          Card, Hand, Seat, TrickArea, TopBar, HintLine, …
src/client/screens/…             Home, Lobby, Table, RoundEnd, GameOver
src/client/styles/…              tokens.css, base.css, one css per screen/component group
tests/helpers.ts                 c(), ctx(), unit(), round builders
tests/engine/*.test.ts  tests/room/*.test.ts  tests/sim/*.test.ts
tests/integration/*.ts           scripted clients against `vite dev`
tests/e2e/*.spec.ts              Playwright
```

---

### Task 1: Project scaffold

**Files:**
- Create: `package.json`, `.nvmrc`, `index.html`, `vite.config.ts`, `vitest.config.ts`, `wrangler.jsonc`, `tsconfig.json`, `tsconfig.app.json`, `tsconfig.worker.json`, `tsconfig.node.json`, `src/client/main.tsx`, `src/client/App.tsx`, `src/worker/index.ts`, `src/worker/room-do.ts`, `tests/smoke.test.ts`
- Modify: `.gitignore`

**Interfaces:**
- Produces: npm scripts `dev`, `build`, `preview`, `deploy`, `typecheck`, `test`, `test:integration`, `test:e2e`, `cf-typegen`. Dev server at `http://localhost:5173` (`strictPort`). Worker route `GET /api/health` → `{"ok":true}`. Durable Object class `RoomDO` bound as `ROOMS`.

Follow `docs/superpowers/research/2026-11-28-cloudflare-setup.md` §3–§4 exactly for `wrangler.jsonc`, `vite.config.ts` and the Worker entry shape. Differences from the brief's snippets: `"name": "shengji"`, `"main": "./src/worker/index.ts"`, binding `{ "name": "ROOMS", "class_name": "RoomDO" }`, and use the legacy `"migrations": [{ "tag": "v1", "new_sqlite_classes": ["RoomDO"] }]` form (not `exports`). The client lives in `src/client`; `index.html` at the repo root loads `/src/client/main.tsx`.

- [ ] **Step 1: Write the failing smoke test** in `tests/smoke.test.ts`:

```ts
import { describe, expect, it } from 'vitest';
describe('toolchain', () => {
  it('runs TypeScript tests on a supported Node', () => {
    expect(Number(process.versions.node.split('.')[0])).toBe(24);
  });
});
```

- [ ] **Step 2: Run it.** `npx vitest run tests/smoke.test.ts` → fails (no package.json / vitest yet).
- [ ] **Step 3: Create the project.** `.nvmrc` contains `24.12.0`. `package.json`: `"type": "module"`, `"engines": {"node": ">=24 <25"}`, the scripts above (`"typecheck": "tsc -b --noEmit"` or the equivalent that covers client, worker and tests; `"test": "vitest run"`; `"test:integration": "vitest run --config vitest.integration.config.ts"` (that config is created in Task 15); `"test:e2e": "playwright test"`), and the pinned dependencies from Global Constraints. `vitest.config.ts` is separate from `vite.config.ts`, uses the `node` environment, includes `tests/**/*.test.ts`, and excludes `tests/e2e` and `tests/integration`. TypeScript is `strict` with `noUncheckedIndexedAccess` off. Run `npx wrangler types` to generate `worker-configuration.d.ts` and include it from `tsconfig.worker.json`. `src/worker/index.ts` answers `/api/health` and exports `RoomDO` from `./room-do`; `room-do.ts` is an empty `DurableObject` subclass for now. `App.tsx` renders the text `升级`. `worker-configuration.d.ts` is committed; `.wrangler/`, `dist/`, `test-results/` and `playwright-report/` stay ignored.
- [ ] **Step 4: Verify.** All of these succeed:
  - `npx vitest run tests/smoke.test.ts` → 1 passed
  - `npm run typecheck` → no errors
  - `npm run build` → succeeds
  - start `npm run dev` in the background, then `curl -s http://localhost:5173/api/health` → `{"ok":true}` and `curl -s http://localhost:5173/` contains `<div id="root">`; stop the server.
- [ ] **Step 5: Commit** `chore: scaffold Vite + React + Cloudflare Worker project`.

---

### Task 2: Cards, notation and table maths

**Files:**
- Create: `src/engine/cards.ts`, `src/engine/notation.ts`, `src/engine/table.ts`, `tests/helpers.ts`
- Test: `tests/engine/cards.test.ts`, `tests/engine/table.test.ts`

**Interfaces — Produces:**

```ts
// src/engine/cards.ts
export type Suit = 'S' | 'H' | 'C' | 'D';
export const SUITS: readonly Suit[];              // ['S','H','C','D']
export type CardId = number;
export type Kind = number;                        // 0..53
export const KINDS_PER_DECK = 54;
export const SMALL_JOKER: Kind;                   // 52
export const BIG_JOKER: Kind;                     // 53
export function makeKind(suit: Suit, rank: number): Kind;   // rank 2..14
export function cardId(kind: Kind, deck: number): CardId;
export function kindOf(id: CardId): Kind;
export function suitOfKind(kind: Kind): Suit | null;        // null for jokers
export function rankOfKind(kind: Kind): number | null;      // 2..14; null for jokers
export function isJokerKind(kind: Kind): boolean;
export function pointsOfKind(kind: Kind): number;           // 5→5, 10→10, K(13)→10, else 0
export function pointsOf(cards: readonly CardId[]): number;
export function buildDeck(decks: number): CardId[];         // ids 0 .. 54*decks-1 in order
export function shuffle<T>(items: readonly T[], rng: () => number): T[];  // Fisher–Yates; does not mutate; rng() in [0,1)
export function countByKind(cards: readonly CardId[]): Record<number, CardId[]>;  // kind → ids, ids ascending
export function removeCards(from: readonly CardId[], remove: readonly CardId[]): CardId[];  // throws if an id is missing

// src/engine/notation.ts — tokens: rank then suit ("AS", "10H", "JS"), "SJ" small joker, "BJ" big joker
export function parseKind(token: string): Kind;
export function parseCards(text: string): CardId[];         // the n-th repeat of a kind gets deck n-1
export function formatCards(cards: readonly CardId[]): string;

// src/engine/table.ts
export const MIN_PLAYERS = 4;
export const MAX_PLAYERS = 16;
export const MAX_HAND = 33;
export interface TableMath {
  players: number; decks: number; totalCards: number;
  kitty: number; hand: number; friends: number;
  totalPoints: number; threshold: number; step: number;
}
export function tableMath(players: number, decks: number): TableMath;   // docs/rules.md §2
export function defaultDecks(players: number): number;                  // floor(players / 2)
export function allowedDecks(players: number): number[];                // ascending D in 1..12 with 1 <= hand <= MAX_HAND
export function resolveDecks(setting: 'auto' | number, players: number): number; // 'auto' or a value not allowed → defaultDecks

// tests/helpers.ts
export const c: (text: string) => CardId[];                 // parseCards
export const ctx: (level: number, trump: Trump) => Ctx;     // added in Task 3
```

- [ ] **Step 1: Write the failing tests.**

```ts
// tests/engine/cards.test.ts
it('encodes kinds and ids', () => {
  expect(makeKind('S', 2)).toBe(0);
  expect(makeKind('D', 14)).toBe(51);
  expect(kindOf(cardId(SMALL_JOKER, 2))).toBe(52);
  expect(suitOfKind(makeKind('C', 10))).toBe('C');
  expect(rankOfKind(BIG_JOKER)).toBeNull();
});
it('parses and formats', () => {
  expect(parseCards('AS AS 10H SJ BJ')).toEqual([12, 66, 21, 52, 53]);
  expect(formatCards([12, 66, 21, 52, 53])).toBe('AS AS 10H SJ BJ');
  expect(() => parseCards('1S')).toThrow();
  expect(parseCards('')).toEqual([]);
  expect(parseCards('  ')).toEqual([]);
});
it('counts points', () => {
  expect(pointsOf(parseCards('5S 10H KD AS 9C SJ'))).toBe(25);
  expect(pointsOf(buildDeck(3))).toBe(300);
});
it('shuffles without mutating, deterministically for a given rng', () => {
  const deck = buildDeck(2);
  let s = 1; const rng = () => (s = (s * 16807) % 2147483647) / 2147483647;
  const a = shuffle(deck, rng);
  expect(deck).toEqual(buildDeck(2));
  expect([...a].sort((x, y) => x - y)).toEqual(deck);
  expect(a).not.toEqual(deck);
});

// tests/engine/table.test.ts
it.each([
  [4, 2, 4, 26, 1, 80, 40], [5, 2, 8, 20, 1, 80, 40], [6, 3, 6, 26, 2, 120, 60],
  [7, 3, 8, 22, 2, 120, 60], [8, 4, 8, 26, 3, 160, 80], [15, 7, 18, 24, 6, 280, 140],
])('N=%i D=%i', (n, d, kitty, hand, friends, threshold, step) => {
  expect(tableMath(n, d)).toMatchObject({ kitty, hand, friends, threshold, step, totalPoints: 100 * d });
});
it('offers only deck counts that keep hands at 33 or fewer', () => {
  expect(allowedDecks(4)).toEqual([1, 2]);
  expect(allowedDecks(5)).toEqual([1, 2, 3]);
  expect(allowedDecks(6)).toEqual([1, 2, 3]);
  expect(allowedDecks(8)).toEqual([1, 2, 3, 4, 5]);
  for (let n = 4; n <= 16; n++) expect(allowedDecks(n)).toContain(defaultDecks(n));
});
it('resolves the decks setting', () => {
  expect(resolveDecks('auto', 6)).toBe(3);
  expect(resolveDecks(1, 4)).toBe(1);
  expect(resolveDecks(3, 4)).toBe(2);
});
```

- [ ] **Step 2: Run** `npx vitest run tests/engine/cards.test.ts tests/engine/table.test.ts` → fails (modules missing).
- [ ] **Step 3: Implement** the three modules to the signatures above. `tests/helpers.ts` exports `c = parseCards` now; `ctx` is added in Task 3.
- [ ] **Step 4: Run** the same command → all pass. `npm run typecheck` → clean.
- [ ] **Step 5: Commit** `feat(engine): cards, notation and table maths`.

---

### Task 3: Groups, positions and hand order

**Files:**
- Create: `src/engine/order.ts`
- Modify: `tests/helpers.ts` (add `ctx`)
- Test: `tests/engine/order.test.ts`

**Interfaces:**
- Consumes: Task 2 `Kind`, `CardId`, `Suit`, `kindOf`, `suitOfKind`, `rankOfKind`.
- Produces:

```ts
// src/engine/order.ts
export type Trump = Suit | 'NT';
export type Group = Suit | 'T';
export interface Ctx { level: number; trump: Trump }
export function groupOf(kind: Kind, ctx: Ctx): Group;       // docs/rules.md §7.1
export function positionOf(kind: Kind, ctx: Ctx): number;   // §7.2; consecutive integers within a group, low → high
export function cardsInGroup(cards: readonly CardId[], group: Group, ctx: Ctx): CardId[];
export function plainSuitOrder(trump: Trump): Suit[];       // display order of the plain suits
export function sortHand(cards: readonly CardId[], ctx: Ctx): CardId[];   // design §6.4
// tests/helpers.ts
export const ctx = (level: number, trump: Trump): Ctx => ({ level, trump });
export const k = parseKind;
```

Positions (this is the algorithm; the tests pin it):

```
plainPos(rank) = rank − 2 − (rank > level ? 1 : 0)            // 0..11, the level rank has no plain position
TRUMP group, trump is a suit X:   X non-level cards → plainPos(rank)   (0..11)
                                  level cards of other suits → 12
                                  level card of X → 13,  small joker → 14,  big joker → 15
TRUMP group, no-trump:            all level cards → 0,  small joker → 1,  big joker → 2
```

`plainSuitOrder`: `S → [H, C, D]`, `H → [S, D, C]`, `C → [H, S, D]`, `D → [S, H, C]`, `NT → [S, H, C, D]`.

`sortHand`: TRUMP group first, highest position first; at the shared off-suit level position order by suit `S, H, C, D`; then each plain suit in `plainSuitOrder`, highest position first. Identical cards are adjacent, ordered by id.

- [ ] **Step 1: Write the failing tests.**

```ts
const L7S = ctx(7, 'S');
it('puts jokers, level cards and the trump suit in TRUMP', () => {
  for (const t of ['7H', 'AS', 'SJ', 'BJ', '7S']) expect(groupOf(k(t), L7S)).toBe('T');
  expect(groupOf(k('AH'), L7S)).toBe('H');
  expect(groupOf(k('AS'), ctx(7, 'NT'))).toBe('S');
  expect(groupOf(k('7S'), ctx(7, 'NT'))).toBe('T');
});
it('orders the trump group (level 7, trump spades)', () => {
  const pos = (t: string) => positionOf(k(t), L7S);
  expect([pos('2S'), pos('6S'), pos('8S'), pos('AS')]).toEqual([0, 4, 5, 11]);
  expect([pos('7H'), pos('7C'), pos('7D')]).toEqual([12, 12, 12]);
  expect([pos('7S'), pos('SJ'), pos('BJ')]).toEqual([13, 14, 15]);
});
it('skips only the level rank in plain suits', () => {
  expect(positionOf(k('3C'), ctx(4, 'S'))).toBe(1);
  expect(positionOf(k('5C'), ctx(4, 'S'))).toBe(2);
  expect(positionOf(k('3H'), ctx(2, 'S'))).toBe(0);
  expect(positionOf(k('KH'), ctx(14, 'S'))).toBe(11);
});
it('orders no-trump', () => {
  const nt = ctx(7, 'NT');
  expect([positionOf(k('7H'), nt), positionOf(k('7S'), nt), positionOf(k('SJ'), nt), positionOf(k('BJ'), nt)]).toEqual([0, 0, 1, 2]);
  expect(positionOf(k('AS'), nt)).toBe(11);
});
it('sorts a hand for display', () => {
  expect(formatCards(sortHand(c('3H AS 7H BJ 7S SJ KS 7D AH 2C 7H'), L7S)))
    .toBe('BJ SJ 7S 7H 7H 7D AS KS AH 3H 2C');
  expect(plainSuitOrder('H')).toEqual(['S', 'D', 'C']);
});
```

- [ ] **Step 2: Run** `npx vitest run tests/engine/order.test.ts` → fails.
- [ ] **Step 3: Implement** `src/engine/order.ts`.
- [ ] **Step 4: Run** → passes; `npm run typecheck` clean.
- [ ] **Step 5: Commit** `feat(engine): groups, positions and hand order`.

---

### Task 4: Units — sets, tractors, splits, outlines

**Files:**
- Create: `src/engine/units.ts`
- Modify: `tests/helpers.ts` (add `unit`, `split`)
- Test: `tests/engine/units.test.ts`

**Interfaces:**
- Consumes: Tasks 2–3.
- Produces:

```ts
// src/engine/units.ts
export interface Shape { width: number; length: number }
export interface Unit extends Shape {
  group: Group;
  top: number;          // highest position in the unit
  kinds: Kind[];        // one kind per position, highest position first (length entries)
  cards: CardId[];      // width * length ids
}
export function unitSize(s: Shape): number;                       // width * length
export function sameShape(a: Shape, b: Shape): boolean;
export function compareUnits(a: Unit, b: Unit): number;           // < 0 when a is LARGER (sorts first)
export function singleGroup(cards: readonly CardId[], ctx: Ctx): Group | null;   // null when empty or mixed
export function candidateUnits(cards: readonly CardId[], ctx: Ctx): Unit[];      // every unit formable from these cards, largest first
export function asSingleUnit(cards: readonly CardId[], ctx: Ctx): Unit | null;   // the unit, when the cards are exactly one unit
export function canonicalSplit(cards: readonly CardId[], ctx: Ctx): Unit[];      // one group required; largest first
export function maximalTractors(cards: readonly CardId[], ctx: Ctx): Unit[];     // design §6.3; largest first
// tests/helpers.ts
export const unit = (text: string, x: Ctx): Unit => { const u = asSingleUnit(c(text), x); if (!u) throw new Error('not a unit: ' + text); return u; };
export const split = (text: string, x: Ctx): Unit[] => canonicalSplit(c(text), x);
```

Decisions the tests do not fully determine:

- **Unit order** (`compareUnits`, `docs/rules.md` §8.1): more cards first; then wider; then higher `top`; then compare `kinds` from the top down and the lower `Kind` number first (that is suit order ♠ ♥ ♣ ♦ at the shared level position).
- **`candidateUnits`**: for every kind held `n` times, a set of each width `1..n`; for every width `w ≥ 2`, every tractor of length `≥ 2` over consecutive positions where some kind is held at least `w` times (at the shared off-suit level position each qualifying kind gives its own tractor). A unit's `cards` are the lowest ids of each kind. Cards of all groups may be passed in; units never mix groups.
- **`canonicalSplit`**: repeat { take `candidateUnits(remaining)[0]`; remove its cards }.
- **`maximalTractors`**: for each width `w ≥ 2`, each maximal run (cannot be extended at either end at that width); the unit uses exactly `w` copies per position; drop a tractor whose card set equals one already listed.

- [ ] **Step 1: Write the failing tests.**

```ts
it('recognises sets and tractors', () => {
  expect(unit('5H 5H 6H 6H', ctx(2, 'S'))).toMatchObject({ width: 2, length: 2, group: 'H', top: 3 });
  expect(unit('3C 3C 5C 5C', ctx(4, 'S'))).toMatchObject({ width: 2, length: 2 });   // level rank skipped
  expect(unit('3D 3D 3D 4D 4D 4D', ctx(2, 'S'))).toMatchObject({ width: 3, length: 2 });
  expect(unit('9H 9H 9H', ctx(2, 'S'))).toMatchObject({ width: 3, length: 1 });
  expect(asSingleUnit(c('3D 3D 3D 4D 4D'), ctx(2, 'S'))).toBeNull();
  expect(asSingleUnit(c('3C 3C 5C 5C'), ctx(2, 'S'))).toBeNull();                   // 4 is not skipped at level 2
  expect(asSingleUnit(c('AS KH'), ctx(2, 'D'))).toBeNull();                         // mixed groups
});
it('handles the top of the trump group', () => {
  const x = ctx(7, 'S');
  expect(unit('AS AS 7H 7H 7S 7S', x)).toMatchObject({ width: 2, length: 3, top: 13 });
  expect(unit('7S 7S SJ SJ BJ BJ', x)).toMatchObject({ width: 2, length: 3, top: 15 });
  expect(asSingleUnit(c('7H 7H 7D 7D'), x)).toBeNull();     // same position
  expect(asSingleUnit(c('7H 7D'), x)).toBeNull();           // not a pair
  expect(unit('7H 7H SJ SJ', ctx(7, 'NT'))).toMatchObject({ width: 2, length: 2 });
});
it('splits canonically, largest unit first', () => {
  const s = split('3D 3D 3D 2D 2D', ctx(7, 'S'));
  expect(s.map(u => [u.width, u.length])).toEqual([[2, 2], [1, 1]]);
  expect(split('AH AH QH QH', ctx(7, 'S')).map(u => [u.width, u.length, u.top])).toEqual([[2, 1, 11], [2, 1, 9]]);
  expect(split('KH KH KH QH QH JH JH', ctx(2, 'S')).map(u => [u.width, u.length])).toEqual([[2, 3], [1, 1]]);
  expect(formatCards(split('AH AH QH QH', ctx(7, 'S')).flatMap(u => u.cards))).toBe('AH AH QH QH');
});
it('orders units: cards, then width, then top, then suit', () => {
  const x = ctx(7, 'S');
  expect(compareUnits(unit('3H 3H 4H 4H', x), unit('AH AH AH', x))).toBeLessThan(0);
  expect(compareUnits(unit('AD AD AD AD', ctx(7, 'S')), unit('3H 3H 4H 4H', x))).toBeLessThan(0);
  expect(compareUnits(unit('KH KH', x), unit('QH QH', x))).toBeLessThan(0);
  expect(compareUnits(unit('7H', x), unit('7D', x))).toBeLessThan(0);
});
it('finds the tractors to outline', () => {
  const x = ctx(7, 'S');
  expect(maximalTractors(c('10C 10C 10C 9C 9C 2C KS KS QS QS 4S 5H 5H 9H 9H'), x)
    .map(u => [u.group, u.width, u.length])).toEqual([['T', 2, 2], ['C', 2, 2]]);
  expect(maximalTractors(c('3D 3D 3D 4D 4D 4D 5D 5D'), x).map(u => [u.width, u.length])).toEqual([[3, 2], [2, 3]]);
  const nt = maximalTractors(c('2H 2H 2S 2S SJ SJ'), ctx(2, 'NT'));
  expect(nt.map(u => u.cards.length)).toEqual([4, 4]);       // two tractors, never one of six cards
  expect(maximalTractors(c('8H 8H 6H 6H'), x).map(u => u.length)).toEqual([2]);   // 7 is the level rank
});
```

- [ ] **Step 2: Run** `npx vitest run tests/engine/units.test.ts` → fails.
- [ ] **Step 3: Implement** `src/engine/units.ts`.
- [ ] **Step 4: Run** → passes; typecheck clean.
- [ ] **Step 5: Commit** `feat(engine): sets, tractors, canonical split and outlines`.

---

### Task 5: Throws

**Files:**
- Create: `src/engine/throw.ts`
- Test: `tests/engine/throw.test.ts`

**Interfaces:**
- Consumes: Task 4 `Unit`, `candidateUnits`, `canonicalSplit`, `asSingleUnit`, `singleGroup`, `compareUnits`; Task 3 `Ctx`, `cardsInGroup`, `positionOf`.
- Produces:

```ts
// src/engine/throw.ts
export function holdsBeater(unit: Unit, hand: readonly CardId[], ctx: Ctx): boolean;   // docs/rules.md §9.2 "beaten"
export interface ThrowResult {
  stands: boolean;
  units: Unit[];            // stands: the chosen split, largest first. fails: the canonical split
  forced: Unit | null;      // fails: the unit that must be led instead
  beatenBy: number | null;  // fails: seat of the one named player
}
export function checkThrow(cards: readonly CardId[], leader: number, hands: readonly (readonly CardId[])[], ctx: Ctx): ThrowResult;
export interface FailedThrow { seat: number; attempted: CardId[]; forced: CardId[]; beatenBy: number }
export type LeadResult =
  | { ok: true; units: Unit[]; played: CardId[]; failedThrow: FailedThrow | null }
  | { ok: false; error: 'empty' | 'mixed-groups' };
export function resolveLead(cards: readonly CardId[], leader: number, hands: readonly (readonly CardId[])[], ctx: Ctx): LeadResult;
```

`hands` is indexed by seat and includes the leader's own hand (ignored for beating).

Algorithms:

- **`holdsBeater`**: look only at the hand's cards in `unit.group`. For each position take the largest number of identical copies held there. The hand beats the unit if some run of `unit.length` consecutive positions, each with at least `unit.width` copies, has its highest position above `unit.top`.
- **Standing split** (§9.2, split order §8.1): depth-first, memoised on the remaining multiset of kinds:

```
search(remaining, bound):                       // bound = previous unit, or none
  if remaining is empty: return []
  for u of candidateUnits(remaining), largest first, skipping any u larger than bound:
    if some other hand holdsBeater(u): continue
    rest = search(remaining − u.cards, u)
    if rest !== null: return [u, ...rest]
  return null                                   // memoise failures by remaining kinds
```

  The first result found is the first standing split in split order.
- **Failure**: `units = canonicalSplit(cards)`; `forced` = among its beaten units the one with the fewest cards, then the lowest `top`, then suit order ♠ ♥ ♣ ♦ as `docs/rules.md` §9.2 says: compare the two units' `kinds` from the top down and take the one whose first differing kind has the lower `Kind` number. Width plays no part in this tie-break, so it is not the same as `compareUnits`. `beatenBy` = the first seat after `leader` in seat order (wrapping) whose hand `holdsBeater(forced)`.
- **`resolveLead`**: empty → `'empty'`; more than one group → `'mixed-groups'`; exactly one unit → that unit, `played = cards`, no failed throw; otherwise `checkThrow`: stands → its units and all the cards; fails → `units = [forced]`, `played = forced.cards`, `failedThrow` filled in.

- [ ] **Step 1: Write the failing tests.**

```ts
const x = ctx(2, 'S');                         // hearts, clubs, diamonds are plain; level 2
const hands = (...h: string[]) => h.map(c);
it('knows what beats a unit', () => {
  expect(holdsBeater(unit('QH QH', x), c('KH KH 3D'), x)).toBe(true);
  expect(holdsBeater(unit('QH QH', x), c('KH 3H AH'), x)).toBe(false);
  expect(holdsBeater(unit('QH QH', x), c('KH KH KH'), x)).toBe(true);        // a triple contains a pair
  expect(holdsBeater(unit('QH QH JH JH', x), c('AH AH KH KH'), x)).toBe(true);
  expect(holdsBeater(unit('QH QH JH JH', x), c('AH AH 10H 10H'), x)).toBe(false);
  expect(holdsBeater(unit('KH', x), c('AS BJ'), x)).toBe(false);              // other group
  expect(holdsBeater(unit('KH', x), c('AH'), x)).toBe(true);
  expect(holdsBeater(unit('AH', x), c('AH'), x)).toBe(false);                 // equal is not higher
});
it('fails the rules example and forces the beaten pair', () => {
  const r = checkThrow(c('AH AH QH QH'), 0, hands('AH AH QH QH', '3H 4H', 'KH KH 5H', '6H'), x);
  expect(r.stands).toBe(false);
  expect(formatCards(r.forced!.cards)).toBe('QH QH');
  expect(r.beatenBy).toBe(2);
});
it('does not care that a throw can be trumped', () => {
  const r = checkThrow(c('AH AH QH QH'), 0, hands('AH AH QH QH', '3S 3S 4S 4S', '5H 6H', '7H'), x);
  expect(r.stands).toBe(true);
  expect(r.units.map(u => [u.width, u.length])).toEqual([[2, 1], [2, 1]]);
});
it('checks a trump throw against other trump', () => {
  const t = ctx(7, 'S');
  const r = checkThrow(c('BJ AS'), 0, hands('BJ AS', '7H 3D', '4D', '5D'), t);
  expect(r.stands).toBe(false);
  expect(formatCards(r.forced!.cards)).toBe('AS');
  expect(r.beatenBy).toBe(1);
});
it('uses another split when the canonical one is beaten', () => {
  // three decks: canonical is tractor KKQQJJ + single K; the single K is beaten by the ace
  const r = checkThrow(c('KH KH KH QH QH JH JH'), 0, hands('KH KH KH QH QH JH JH', 'AH 3H', '4H', '5H'), x);
  expect(r.stands).toBe(true);
  expect(r.units.map(u => [u.width, u.length])).toEqual([[2, 2], [3, 1]]);   // QQJJ + KKK, not KKK + QQ + JJ
});
it('forces the fewest cards, then the lowest', () => {
  const r = checkThrow(c('KH 3H 3H'), 0, hands('KH 3H 3H', 'AH 5H 5H', '4H', '6H'), x);
  expect(formatCards(r.forced!.cards)).toBe('KH');
  const r2 = checkThrow(c('KH 9H'), 0, hands('KH 9H', '4H', 'AH', '6H'), x);
  expect(formatCards(r2.forced!.cards)).toBe('9H');
  expect(r2.beatenBy).toBe(2);
});
it('resolves leads', () => {
  expect(resolveLead([], 0, hands('', '', '', ''), x)).toEqual({ ok: false, error: 'empty' });
  expect(resolveLead(c('AH AS'), 0, hands('AH AS', '', '', ''), x)).toEqual({ ok: false, error: 'mixed-groups' });
  const one = resolveLead(c('5H 5H 6H 6H'), 0, hands('5H 5H 6H 6H', 'AH AH KH KH', '', ''), x);
  expect(one).toMatchObject({ ok: true, failedThrow: null });                 // a single unit is never a throw
  const bad = resolveLead(c('AH AH QH QH'), 0, hands('AH AH QH QH', '3H', 'KH KH', '6H'), x);
  expect(bad).toMatchObject({ ok: true, failedThrow: { seat: 0, beatenBy: 2 } });
  if (bad.ok) expect(formatCards(bad.played)).toBe('QH QH');
});
it('stays fast on a large failing throw', () => {
  const big = c('AH AH KH KH QH QH JH JH 10H 10H 9H 9H 8H 7H 6H 5H');
  const t0 = performance.now();
  checkThrow(big, 0, hands(formatCards(big), 'AH', '4H', '3H'), x);
  expect(performance.now() - t0).toBeLessThan(300);
});
```

- [ ] **Step 2: Run** `npx vitest run tests/engine/throw.test.ts` → fails.
- [ ] **Step 3: Implement** `src/engine/throw.ts`.
- [ ] **Step 4: Run** → passes; typecheck clean.
- [ ] **Step 5: Commit** `feat(engine): throws`.

---

### Task 6: Following

**Files:**
- Create: `src/engine/follow.ts`
- Test: `tests/engine/follow.test.ts`

**Interfaces:**
- Consumes: Tasks 2–4.
- Produces:

```ts
// src/engine/follow.ts
export interface Owed {
  tractors: Shape[];        // largest first
  sets: number[];           // widths >= 2, descending
  example: CardId[];        // one concrete choice of cards from the hand that forms everything owed
}
export interface FollowReq {
  group: Group;
  count: number;            // cards to play
  inGroup: CardId[];        // the follower's cards of the led group
  playAll: boolean;         // inGroup.length <= count: all of them must be played
  options: Owed[];          // when !playAll: every distinct way of owing the most (at least one; it may owe nothing). When playAll it is [] — check playAll first
}
export function followRequirement(leadUnits: readonly Unit[], hand: readonly CardId[], ctx: Ctx): FollowReq;
export function containsOwed(play: readonly CardId[], owed: Owed, ctx: Ctx): boolean;
export type FollowError = 'wrong-count' | 'not-in-hand' | 'must-follow' | 'must-play-all' | 'owes-structure';
export function checkFollow(leadUnits: readonly Unit[], hand: readonly CardId[], play: readonly CardId[], ctx: Ctx):
  { ok: true } | { ok: false; error: FollowError };
export function someLegalFollow(leadUnits: readonly Unit[], hand: readonly CardId[], ctx: Ctx): CardId[];
```

Implement `docs/rules.md` §9.3–§9.4 exactly. The points the text leaves to this plan:

- Led units are processed in the order given (`leadUnits` is already largest first).
- "Forceable set of size `s`" = a kind held **exactly** `s` times among the in-group cards not yet used for an earlier step or earlier led unit.
- Step 1 takes the longest available run first; where several runs or sub-runs qualify, each is a branch. Step 3 picks the largest fitting size; where several kinds have that size, each is a branch. Explore all branches (memoise on the remaining kind counts and the led-unit index); keep the branches with the most owed tractor cards, then the most owed set cards; `options` is those, with duplicates (same `tractors` and `sets`) removed.
- `containsOwed`: true when the play contains disjoint cards forming every owed tractor (same width, same length, consecutive positions, at least `width` copies at each) and every owed set (at least `width` identical copies). Search largest requirement first with backtracking.
- `checkFollow` order of checks: `wrong-count` (`play.length !== count`) → `not-in-hand` (an id not in the hand, or repeated) → if `playAll`: `must-play-all` when any in-group card is missing from the play → else `must-follow` when any played card is outside the group → `owes-structure` when no option is contained.
- `someLegalFollow`: `playAll` → all in-group cards plus the lowest-id other cards; otherwise `options[0].example` plus other in-group cards, lowest position first, up to `count`.

- [ ] **Step 1: Write the failing tests.** Hearts are plain (`ctx(2, 'S')`) unless stated.

```ts
const x = ctx(2, 'S');
const lead = (t: string) => [unit(t, x)];
const ok = (l: Unit[], hand: string, play: string) => checkFollow(l, c(hand), c(play), x);
it('follows a pair (rules 9.4 examples)', () => {
  expect(ok(lead('AH AH'), '5H 5H 5H 9H 8H 3D', '9H 8H')).toEqual({ ok: true });
  expect(ok(lead('AH AH'), '5H 5H 5H 9H 8H 3D', '5H 5H')).toEqual({ ok: true });
  expect(ok(lead('AH AH'), '5H 5H 5H 9H 9H', '9H 9H')).toEqual({ ok: true });
  expect(ok(lead('AH AH'), '5H 5H 5H 9H 9H', '5H 5H')).toEqual({ ok: true });
  expect(ok(lead('AH AH'), '5H 5H 5H 9H 9H', '9H 5H')).toEqual({ ok: false, error: 'owes-structure' });
});
it('a led triple forces out a pair', () => {
  expect(ok(lead('AH AH AH'), '9H 9H 8H 6H', '9H 9H 8H')).toEqual({ ok: true });
  expect(ok(lead('AH AH AH'), '9H 9H 8H 6H', '9H 8H 6H')).toEqual({ ok: false, error: 'owes-structure' });
});
it('a pair tractor never breaks triples', () => {
  expect(ok(lead('AH AH KH KH'), '3H 3H 3H 4H 4H 4H 9H 8H 7H 6H', '9H 8H 7H 6H')).toEqual({ ok: true });
  expect(ok(lead('AH AH KH KH'), '3H 3H 3H 4H 4H 4H 9H', '9H 3H 4H 4H')).toEqual({ ok: true });
});
it('owes the longest tractor, then pairs', () => {
  const y = ctx(2, 'H');                                   // spades plain here
  const l = [unit('3S 3S 4S 4S 5S 5S', y)];
  expect(checkFollow(l, c('AS AS KS KS 9S 9S 7S'), c('AS AS KS KS 9S 9S'), y)).toEqual({ ok: true });
  expect(checkFollow(l, c('AS AS KS KS 9S 9S 7S'), c('AS AS KS KS 9S 7S'), y)).toEqual({ ok: false, error: 'owes-structure' });
  const l2 = [unit('AS AS KS KS', y)];
  expect(checkFollow(l2, c('3S 3S 4S 4S 5S 5S'), c('3S 3S 4S 4S'), y)).toEqual({ ok: true });
  expect(checkFollow(l2, c('3S 3S 4S 4S 5S 5S'), c('4S 4S 5S 5S'), y)).toEqual({ ok: true });
  expect(checkFollow(l2, c('3S 3S 4S 4S 5S 5S'), c('3S 3S 5S 5S'), y)).toEqual({ ok: false, error: 'owes-structure' });
});
it('never splits a set to fill a smaller owed amount', () => {
  const five = [unit('AH AH AH AH AH', x)];
  expect(checkFollow(five, c('7H 7H 7H 8H 8H 8H JH 4H'), c('7H 7H 7H JH 4H'), x)).toEqual({ ok: true });
  expect(checkFollow(five, c('7H 7H 7H 8H 8H 8H JH 4H'), c('7H 7H 8H 8H JH'), x)).toEqual({ ok: false, error: 'owes-structure' });
});
it('against a throw, only the choices that owe the most count', () => {
  const l = split('AH AH KH KH 9H 9H 8H 8H', x);
  const hand = '3H 3H 4H 4H 5H 5H 6H 6H QH QH';
  expect(checkFollow(l, c(hand), c('3H 3H 4H 4H 5H 5H 6H 6H'), x)).toEqual({ ok: true });
  expect(checkFollow(l, c(hand), c('4H 4H 5H 5H 3H 3H QH QH'), x)).toEqual({ ok: false, error: 'owes-structure' });
});
it('handles short suits and voids', () => {
  expect(ok(lead('AH AH'), 'KH 3D 4D', 'KH 3D')).toEqual({ ok: true });
  expect(ok(lead('AH AH'), 'KH 3D 4D', '3D 4D')).toEqual({ ok: false, error: 'must-play-all' });
  expect(ok(lead('AH AH'), '3D 4D 5C', '3D 5C')).toEqual({ ok: true });
  expect(ok(lead('AH AH'), 'KH QH 9H 3D', 'KH 3D')).toEqual({ ok: false, error: 'must-follow' });
  expect(ok(lead('AH AH'), 'KH QH 9H', 'KH')).toEqual({ ok: false, error: 'wrong-count' });
  expect(ok(lead('AH AH'), 'KH QH 9H', 'KH 8H')).toEqual({ ok: false, error: 'not-in-hand' });
});
it('treats level cards as trump when following', () => {
  const t = ctx(7, 'S');
  expect(checkFollow([unit('AH', t)], c('7H 3D'), c('3D'), t)).toEqual({ ok: true });      // 7H is trump, so void in hearts
  expect(checkFollow([unit('AS', t)], c('7H 3D'), c('3D'), t)).toEqual({ ok: false, error: 'must-play-all' });
});
it('reports the requirement', () => {
  const r = followRequirement(lead('AH AH'), c('5H 5H 5H 9H 9H 3D'), x);
  expect(r).toMatchObject({ group: 'H', count: 2, playAll: false });
  expect(r.options.map(o => [o.tractors, o.sets])).toEqual([[[], [2]]]);
  expect(followRequirement(lead('AH AH'), c('KH 3D 4D'), x).playAll).toBe(true);
});
it('always produces a legal follow, quickly', () => {
  let s = 7; const rng = () => (s = (s * 16807) % 2147483647) / 2147483647;
  for (let i = 0; i < 300; i++) {
    const deck = shuffle(buildDeck(4), rng);
    const hand = deck.slice(0, 26);
    const leads = [lead('AH AH'), lead('AH AH AH'), lead('AH AH KH KH'), lead('KH'), split('AH AH KH KH 9H 9H 8H 8H', x)];
    for (const l of leads) expect(checkFollow(l, hand, someLegalFollow(l, hand, x), x)).toEqual({ ok: true });
  }
}, 5000);
```

- [ ] **Step 2: Run** `npx vitest run tests/engine/follow.test.ts` → fails.
- [ ] **Step 3: Implement** `src/engine/follow.ts`.
- [ ] **Step 4: Run** → passes; typecheck clean.
- [ ] **Step 5: Commit** `feat(engine): following and owed structure`.

---

### Task 7: Trick winner

**Files:**
- Create: `src/engine/trick.ts`
- Test: `tests/engine/trick.test.ts`

**Interfaces:**
- Consumes: Tasks 2–4.
- Produces:

```ts
// src/engine/trick.ts
export interface Play { seat: number; cards: CardId[] }
export function bestMatch(cards: readonly CardId[], leadUnits: readonly Unit[], ctx: Ctx): { key: number } | null;
export function trickWinner(leadUnits: readonly Unit[], plays: readonly Play[], ctx: Ctx): number;   // plays[0] is the lead; works on a partial trick
```

`docs/rules.md` §9.5:

- `bestMatch`: `null` unless all the cards are in one group and can be partitioned into units with exactly the lead's shapes (using every card). `key` = over all such partitions, the highest `top` among the units whose shape equals `leadUnits[0]`'s shape. Backtrack over `candidateUnits`, largest shape first.
- `trickWinner`: start with the lead as best. For each later play in order: a play all in the led group beats the current best only when the lead is a single unit, the current best is not a trumping play, and `bestMatch` gives a key strictly above the best's key. A play all in TRUMP, when the led group is plain, with a non-null `bestMatch` beats any non-trumping best, and beats a trumping best only with a strictly higher key. Everything else loses. Returns the best play's seat.

- [ ] **Step 1: Write the failing tests.**

```ts
const x = ctx(2, 'S');
const win = (leadText: string, ...rest: string[]) =>
  trickWinner(split(leadText, x), [leadText, ...rest].map((t, seat) => ({ seat, cards: c(t) })), x);
it('singles', () => {
  expect(win('KH', 'AH', '3H', 'QH')).toBe(1);
  expect(win('AH', 'AH', '3H', '4H')).toBe(0);            // equal: first played wins
  expect(win('AH', '3S', '4S', '3D')).toBe(2);            // trumped, then over-trumped
  expect(win('AS', 'BJ', 'SJ', '3S')).toBe(1);            // trump led
});
it('pairs', () => {
  expect(win('9H 9H', 'KH QH', 'JH JH', '3H 4H')).toBe(2);
  expect(win('9H 9H', '3S 4S', '3S 3S', '5S 5S')).toBe(3);   // two loose trumps do not win; pairs do
  expect(win('9H 9H', '3S 3S', '3S 3S', 'AH KH')).toBe(1);
});
it('tractors', () => {
  expect(win('3H 3H 4H 4H 5H 5H', 'AH AH KH KH 9H 9H')).toBe(0);
  expect(win('AH AH KH KH', '4H 4H 5H 5H')).toBe(0);
  expect(win('4H 4H 5H 5H', 'AH AH KH KH')).toBe(1);
  expect(win('4H 4H 5H 5H', '3S 3S 5S 5S', '6S 6S 7S 7S')).toBe(2);   // 3S 3S 5S 5S is two pairs, not a tractor: 4 lies between
});
it('off-suit level cards tie, the trump-suit one wins', () => {
  const t = ctx(7, 'S');
  const w = (...p: string[]) => trickWinner([unit(p[0]!, t)], p.map((s, seat) => ({ seat, cards: c(s) })), t);
  expect(w('7H', '7D', '3S')).toBe(0);
  expect(w('7H', '7D', '7S')).toBe(2);
});
it('throws can only be trumped, and the largest unit decides between trumpers', () => {
  expect(win('AH AH QH', 'KH KH JH', '3S 3S 4S', '5S 5S 3S')).toBe(3);
  expect(win('AH AH QH 10H', '9S 9S 3S 3S', '8S 8S 4S 5S')).toBe(1);      // read as pair 99 + singles
  expect(win('AH AH QH', '3S 4S 5S', 'KH JH 9H')).toBe(0);                // no pair: does not match
});
it('largest shape of a mixed throw', () => {
  const lead = split('AD AD AD 9D 9D 10D 10D', x);                        // tractor first, then the triple
  expect(lead.map(u => [u.width, u.length])).toEqual([[2, 2], [3, 1]]);
  const plays = ['AD AD AD 9D 9D 10D 10D', '3S 3S 3S JS JS QS QS', 'KS KS KS 4S 4S 5S 5S']
    .map((t, seat) => ({ seat, cards: c(t) }));
  expect(trickWinner(lead, plays, x)).toBe(1);                            // the tractor decides: Q beats 5
});
it('a play mixing groups never wins', () => {
  expect(win('9H 9H', 'AH AS', '3D 4D')).toBe(0);
});
```

- [ ] **Step 2: Run** `npx vitest run tests/engine/trick.test.ts` → fails.
- [ ] **Step 3: Implement** `src/engine/trick.ts`.
- [ ] **Step 4: Run** → passes; typecheck clean.
- [ ] **Step 5: Commit** `feat(engine): trick winner`.

---

### Task 8: Declarations and the kitty flip

**Files:**
- Create: `src/engine/declare.ts`
- Test: `tests/engine/declare.test.ts`

**Interfaces:**
- Consumes: Task 2, Task 3 `Trump`.
- Produces:

```ts
// src/engine/declare.ts
export interface Declaration { seat: number; kind: Kind; count: number }
export function declarationTrump(d: { kind: Kind }): Trump;        // a level card's suit, or 'NT' for jokers
export function isStronger(a: { kind: Kind; count: number }, b: { kind: Kind; count: number }): boolean;
export type DeclareError = 'not-identical' | 'not-in-hand' | 'not-level-or-joker' | 'too-few-jokers' | 'not-stronger' | 'cannot-switch';
export function checkDeclare(standing: Declaration | null, seat: number, cards: readonly CardId[], hand: readonly CardId[], level: number):
  { ok: true; declaration: Declaration } | { ok: false; error: DeclareError };
export function declareOptions(standing: Declaration | null, seat: number, hand: readonly CardId[], level: number): { kind: Kind; count: number }[];
export function flipKitty(kitty: readonly CardId[], level: number): { trump: Trump; revealed: CardId[] };
```

`docs/rules.md` §6. `isStronger(a, b)`: more cards; or the same count with a higher class, where level cards are class 0, small jokers 1, big jokers 2. `checkDeclare` checks in this order: cards non-empty and all one kind (`not-identical`), all in the hand (`not-in-hand`), kind is a level card or joker (`not-level-or-joker`), jokers need 2 or more (`too-few-jokers`), then: no standing declaration → ok; standing is this seat's → same kind and more cards, else `cannot-switch` (different kind) or `not-stronger`; standing is another seat's → `isStronger`, else `not-stronger`. `declareOptions` returns every `(kind, count)` that `checkDeclare` would accept for this hand, grouped by kind in `Kind` order, strongest count first.

- [ ] **Step 1: Write the failing tests.**

```ts
const L = 7;
const d = (seat: number, text: string): Declaration => ({ seat, kind: kindOf(c(text)[0]!), count: c(text).length });
const chk = (standing: Declaration | null, seat: number, cards: string, hand = cards) => checkDeclare(standing, seat, c(cards), c(hand), L);
it('accepts first declarations', () => {
  expect(chk(null, 1, '7H')).toEqual({ ok: true, declaration: d(1, '7H') });
  expect(chk(null, 1, 'SJ SJ')).toMatchObject({ ok: true });
  expect(declarationTrump(d(1, '7H'))).toBe('H');
  expect(declarationTrump(d(1, 'SJ SJ'))).toBe('NT');
});
it('rejects malformed declarations', () => {
  expect(chk(null, 1, 'SJ')).toEqual({ ok: false, error: 'too-few-jokers' });
  expect(chk(null, 1, '7H 7D')).toEqual({ ok: false, error: 'not-identical' });
  expect(chk(null, 1, '8H 8H')).toEqual({ ok: false, error: 'not-level-or-joker' });
  expect(chk(null, 1, '7H 7H', '7H 3D')).toEqual({ ok: false, error: 'not-in-hand' });
  expect(chk(null, 1, 'SJ BJ')).toEqual({ ok: false, error: 'not-identical' });
});
it('overrides only with something stronger', () => {
  expect(chk(d(1, '7H'), 2, '7S')).toEqual({ ok: false, error: 'not-stronger' });
  expect(chk(d(1, '7H'), 2, '7S 7S')).toMatchObject({ ok: true });
  expect(chk(d(1, '7H'), 2, 'SJ SJ')).toMatchObject({ ok: true });
  expect(chk(d(1, '7H 7H'), 2, '7S 7S')).toEqual({ ok: false, error: 'not-stronger' });
  expect(chk(d(1, '7H 7H'), 2, 'SJ SJ')).toMatchObject({ ok: true });
  expect(chk(d(1, 'SJ SJ'), 2, 'BJ BJ')).toMatchObject({ ok: true });
  expect(chk(d(1, 'BJ BJ'), 2, 'SJ SJ')).toEqual({ ok: false, error: 'not-stronger' });
  expect(chk(d(1, 'SJ SJ'), 2, '7S 7S 7S')).toMatchObject({ ok: true });
});
it('lets the declarer reinforce but not switch', () => {
  expect(chk(d(1, '7H'), 1, '7H 7H')).toMatchObject({ ok: true });
  expect(chk(d(1, '7H'), 1, '7H')).toEqual({ ok: false, error: 'not-stronger' });
  expect(chk(d(1, '7H'), 1, '7S 7S')).toEqual({ ok: false, error: 'cannot-switch' });
  expect(chk(d(1, '7H'), 1, 'SJ SJ')).toEqual({ ok: false, error: 'cannot-switch' });
});
it('lists what a hand can declare right now', () => {
  const hand = c('7S 7S 7D SJ SJ BJ 3H');
  expect(declareOptions(null, 0, hand, L)).toEqual([
    { kind: k('7S'), count: 2 }, { kind: k('7S'), count: 1 }, { kind: k('7D'), count: 1 }, { kind: k('SJ'), count: 2 },
  ]);
  expect(declareOptions(d(1, '7H'), 0, hand, L)).toEqual([{ kind: k('7S'), count: 2 }, { kind: k('SJ'), count: 2 }]);
  expect(declareOptions(d(0, '7S'), 0, hand, L)).toEqual([{ kind: k('7S'), count: 2 }]);
});
it('flips the kitty when nobody declared', () => {
  expect(flipKitty(c('3D SJ 7C 9H'), L)).toEqual({ trump: 'C', revealed: c('3D SJ 7C') });
  expect(flipKitty(c('3D KH KS 9H'), L)).toEqual({ trump: 'H', revealed: c('3D KH KS 9H') });
  expect(flipKitty(c('SJ BJ SJ BJ'), L).trump).toBe('NT');
});
```

- [ ] **Step 2: Run** `npx vitest run tests/engine/declare.test.ts` → fails.
- [ ] **Step 3: Implement** `src/engine/declare.ts`.
- [ ] **Step 4: Run** → passes; typecheck clean.
- [ ] **Step 5: Commit** `feat(engine): declarations and kitty flip`.

---

### Task 9: Friend calls

**Files:**
- Create: `src/engine/friends.ts`
- Test: `tests/engine/friends.test.ts`

**Interfaces:**
- Consumes: Task 2 (`TableMath`, `Kind`, `CardId`, `kindOf`).
- Produces:

```ts
// src/engine/friends.ts
export interface Call { kind: Kind; together: number; occurrence: number | 'last' }
export interface CallState extends Call { count: number; friend: number | null; dealerHolds: boolean }
export type CallError = 'wrong-number' | 'bad-kind' | 'bad-together' | 'bad-occurrence' | 'duplicate';
export function checkCalls(calls: readonly Call[], math: TableMath): { ok: true } | { ok: false; error: CallError };
export function startCalls(calls: readonly Call[], dealerHand: readonly CardId[]): CallState[];
export function applyPlay(calls: readonly CallState[], input: {
  seat: number; played: readonly CardId[]; dealer: number; friends: readonly number[];
  handsAfter: readonly (readonly CardId[])[];        // every hand after this play, by seat
}): { calls: CallState[]; answered: number | null };  // index of the call this play answered
```

`docs/rules.md` §10. `checkCalls`: exactly `math.friends` calls (`wrong-number`); `kind` an integer 0..53 (`bad-kind`); `together` 1..`decks` (`bad-together`); `occurrence` is `'last'` only with `together === 1`, otherwise an integer 1..`floor(decks / together)` (`bad-occurrence`); no two calls with the same kind, together and occurrence (`duplicate`). `applyPlay`: if `seat` is the dealer or in `friends`, nothing changes. Otherwise, going through unanswered calls in order with `k` = copies of the call's kind in `played`: a numbered call is answered when `floor(k / together) > 0` and `count + floor(k / together) >= occurrence`; a `'last'` call is answered when `k > 0` and no seat other than the dealer holds that kind in `handsAfter`. The first call answered gets `friend = seat` and no other call's `count` changes. If none is answered, every unanswered numbered call's `count` grows by its `floor(k / together)`.

- [ ] **Step 1: Write the failing tests.**

```ts
const m2 = tableMath(6, 2);                 // 2 friends, 2 decks
const call = (text: string, together = 1, occurrence: number | 'last' = 1): Call => ({ kind: k(text), together, occurrence });
const empty = [[], [], [], [], [], []] as CardId[][];
const play = (calls: CallState[], seat: number, text: string, friends: number[] = [], handsAfter = empty) =>
  applyPlay(calls, { seat, played: c(text), dealer: 0, friends, handsAfter });
it('validates calls', () => {
  expect(checkCalls([call('AH'), call('AC')], m2)).toEqual({ ok: true });
  expect(checkCalls([call('AH')], m2)).toEqual({ ok: false, error: 'wrong-number' });
  expect(checkCalls([call('AH'), call('AH')], m2)).toEqual({ ok: false, error: 'duplicate' });
  expect(checkCalls([call('AH'), call('AH', 1, 2)], m2)).toEqual({ ok: true });
  expect(checkCalls([call('AH', 3), call('AC')], m2)).toEqual({ ok: false, error: 'bad-together' });
  expect(checkCalls([call('AH', 2, 2), call('AC')], m2)).toEqual({ ok: false, error: 'bad-occurrence' });
  expect(checkCalls([call('AH', 2, 'last'), call('AC')], m2)).toEqual({ ok: false, error: 'bad-occurrence' });
  expect(checkCalls([call('BJ', 1, 'last'), call('AC', 2, 1)], m2)).toEqual({ ok: true });
});
it('records whether the dealer holds the card', () => {
  expect(startCalls([call('AH'), call('AC')], c('AH 3D')).map(s => s.dealerHolds)).toEqual([true, false]);
});
it('the first eligible player to play the card becomes the friend', () => {
  const s = startCalls([call('AH'), call('AC')], []);
  expect(play(s, 0, 'AH').answered).toBeNull();                      // the dealer's copies never count
  const r = play(s, 2, 'AH 3D');
  expect(r.answered).toBe(0);
  expect(r.calls[0]).toMatchObject({ friend: 2 });
});
it('counts occurrences, and a pair played together counts twice for a single-card call', () => {
  let s = startCalls([call('AH', 1, 2), call('AC')], []);
  const a = play(s, 2, 'AH'); expect(a.answered).toBeNull(); s = a.calls;
  expect(s[0]!.count).toBe(1);
  expect(play(s, 3, 'AH').answered).toBe(0);
  expect(play(startCalls([call('AH', 1, 2), call('AC')], []), 4, 'AH AH').answered).toBe(0);
});
it('pair calls need both copies from one player in one play', () => {
  let s = startCalls([call('KH', 2), call('AC')], []);
  s = play(s, 1, 'KH 3D').calls; s = play(s, 2, 'KH').calls;
  expect(s[0]).toMatchObject({ count: 0, friend: null });
  expect(play(s, 3, 'KH KH 9S').answered).toBe(0);
});
it('one player cannot answer two calls, and an answering play adds nothing elsewhere', () => {
  const both = play(startCalls([call('KS'), call('AH')], []), 3, 'KS AH');
  expect(both.answered).toBe(0);
  expect(both.calls[1]).toMatchObject({ count: 0, friend: null });
  let s = play(startCalls([call('KS'), call('AH', 1, 2)], []), 3, 'KS AH').calls;
  expect(s[1]!.count).toBe(0);
  s = play(s, 3, 'AH', [3]).calls; expect(s[1]!.count).toBe(0);      // friends' copies do not count
  s = play(s, 4, 'AH', [3]).calls; expect(s[1]!.count).toBe(1);
  expect(play(s, 5, 'AH', [3]).answered).toBe(1);
});
it('"last" needs a copy in the play and none left outside the dealer', () => {
  const s = startCalls([call('3C', 1, 'last'), call('AH')], []);
  const still = [[], [], c('3C'), [], [], []];
  expect(play(s, 1, '3C', [], still).answered).toBeNull();
  expect(play(s, 2, '3C', [], empty).answered).toBe(0);
  expect(play(s, 2, '4C', [], empty).answered).toBeNull();           // no copy in the play
  const dealerOnly = [c('3C'), [], [], [], [], []];
  expect(play(s, 2, '3C', [], dealerOnly).answered).toBe(0);         // the dealer's copies are ignored
  expect(play(s, 2, '3C', [2], empty).answered).toBeNull();          // already a friend
});
```

- [ ] **Step 2: Run** `npx vitest run tests/engine/friends.test.ts` → fails.
- [ ] **Step 3: Implement** `src/engine/friends.ts`.
- [ ] **Step 4: Run** → passes; typecheck clean.
- [ ] **Step 5: Commit** `feat(engine): friend calls`.

---

### Task 9b: Friend calls — occurrences shared between calls on the same card

**Files:**
- Modify: `src/engine/friends.ts`, `tests/engine/friends.test.ts`

**Interfaces:**
- Consumes / Produces: unchanged from Task 9. Only the behaviour of `applyPlay` changes.

`docs/rules.md` §10.2 was amended after Task 9 was built (the bullet beginning "When a play answers a call"). New behaviour of `applyPlay` for an eligible seat:

1. For each unanswered call `i`, in list order: `occ_i = floor(k_i / together_i)`, where `k_i` is the number of copies of that call's kind in `played`. Find the first call this play answers, exactly as before (numbered: `occ_i > 0 && count_i + occ_i >= occurrence_i`; `'last'`: a copy in the play and no copy left in any hand but the dealer's).
2. If no call is answered: every unanswered numbered call gets `count += occ_i` (unchanged).
3. If call `a` is answered: `a.friend = seat`. Then for every other unanswered **numbered** call `j` with the same `kind` and the same `together` as `a`: `count_j += min(occ_j, need)`, where `need = max(1, occurrence_a − count_a)` (its count before this play; the `max` covers a call already pushed to or past its occurrence, whose answering copy is the play's first) when `a` is numbered, and `need = occ_j` when `a` is a `'last'` call. Every other call is left exactly as it was.

A call whose `count` has reached or passed its `occurrence` without being answered is answered by the next eligible play containing an occurrence (the existing `>=` test already does this).

- [ ] **Step 1: Write the failing tests** (replace any existing test that asserts the old behaviour for two calls on the same card):

```ts
it('1st and 2nd of the same card go to the first two players who play it', () => {
  let s = startCalls([call('AH', 1, 1), call('AH', 1, 2)], []);
  const a = play(s, 2, 'AH'); expect(a.answered).toBe(0); s = a.calls;
  expect(s[1]).toMatchObject({ count: 1, friend: null });          // the first AH was still "the first AH"
  expect(play(s, 3, 'AH', [2]).answered).toBe(1);
});
it('a pair played at once answers the 1st call; the 2nd passes to the next player', () => {
  let s = play(startCalls([call('AH', 1, 1), call('AH', 1, 2)], []), 2, 'AH AH').calls;
  expect(s[0]).toMatchObject({ friend: 2 });
  expect(s[1]).toMatchObject({ count: 1, friend: null });          // only up to the answering copy
  s = play(s, 2, 'AH', [2]).calls; expect(s[1]!.count).toBe(1);    // a friend's later copies never count
  expect(play(s, 4, 'AH', [2]).answered).toBe(1);
});
it('list order does not matter for same-card calls', () => {
  let s = startCalls([call('AH', 1, 2), call('AH', 1, 1)], []);
  const a = play(s, 2, 'AH'); expect(a.answered).toBe(1); s = a.calls;
  expect(s[0]!.count).toBe(1);
  expect(play(s, 3, 'AH', [2]).answered).toBe(0);
});
it('a pair that answers the 2nd call leaves the 1st to the next player', () => {
  let s = play(startCalls([call('AH', 1, 2), call('AH', 1, 1)], []), 2, 'AH AH').calls;
  expect(s[0]).toMatchObject({ friend: 2 });                       // earlier call in the list wins
  expect(s[1]).toMatchObject({ friend: null });
  expect(play(s, 3, 'AH', [2]).answered).toBe(1);
});
it('calls on other cards, or with a different number together, gain nothing from an answering play', () => {
  const other = play(startCalls([call('KS'), call('AH', 1, 2)], []), 3, 'KS AH').calls;
  expect(other[1]).toMatchObject({ count: 0, friend: null });
  const m3 = play(startCalls([call('AH', 1, 1), call('AH', 2, 1)], []), 3, 'AH AH').calls;
  expect(m3[1]).toMatchObject({ count: 0, friend: null });
});
```

- [ ] **Step 2: Run** `npx vitest run tests/engine/friends.test.ts` → the new tests fail.
- [ ] **Step 3: Change `applyPlay`** as described.
- [ ] **Step 4: Run** → passes; `npm test` and typecheck clean.
- [ ] **Step 5: Commit** `fix(engine): same-card friend calls share occurrences`.

---

### Task 10: Scoring

**Files:**
- Create: `src/engine/scoring.ts`
- Test: `tests/engine/scoring.test.ts`

**Interfaces:**
- Consumes: Task 2 (`TableMath`, `pointsOf`).
- Produces:

```ts
// src/engine/scoring.ts
export interface RoundResult {
  trickPoints: number;        // the attackers' piles added up
  kittyPoints: number;        // points among the buried cards
  multiplier: number;         // cards led to the last trick
  kittyBonus: number;         // kittyPoints * multiplier when an attacker won the last trick, else 0
  attackerPoints: number;     // P
  dealerSideWins: boolean;
  gain: number;               // levels gained by each player on the winning side
  winningSeats: number[];     // ascending
  levelsAfter: number[];      // by seat, capped at 14
  passedA: number[];          // seats whose gain took them past A, ascending
  nextDealer: number;
}
export function scoreRound(input: {
  math: TableMath; levels: readonly number[]; dealer: number; friends: readonly number[];
  piles: readonly number[]; kitty: readonly CardId[]; lastTrickWinner: number; lastLeadCount: number;
}): RoundResult;
```

`docs/rules.md` §11–§12. Attackers are every seat that is not the dealer and not in `friends`. `nextDealer` is the first seat after `dealer` in seat order (wrapping, and reaching `dealer` itself last) that is in `winningSeats`.

- [ ] **Step 1: Write the failing tests.**

```ts
const m = tableMath(4, 2);                                  // T = 80, S = 40
const base = { math: m, levels: [2, 2, 2, 2], dealer: 0, friends: [2], kitty: c('3D 4D 6D 8D'), lastTrickWinner: 0, lastLeadCount: 1 };
const run = (p1: number, p3: number, over: Partial<typeof base> = {}) => scoreRound({ ...base, ...over, piles: [0, p1, 0, p3] });
it.each([[0, true, 3], [5, true, 2], [35, true, 2], [40, true, 1], [75, true, 1], [80, false, 0], [115, false, 0], [120, false, 1], [160, false, 2], [200, false, 3]])
  ('P=%i', (p, dealerSideWins, gain) => {
    expect(run(p, 0)).toMatchObject({ attackerPoints: p, dealerSideWins, gain });
  });
it('adds the kitty only when an attacker wins the last trick', () => {
  const kitty = c('KD 5D 3D 4D');                           // 15 points
  expect(run(40, 0, { kitty, lastTrickWinner: 1, lastLeadCount: 2 })).toMatchObject({ kittyPoints: 15, multiplier: 2, kittyBonus: 30, attackerPoints: 70 });
  expect(run(40, 0, { kitty, lastTrickWinner: 2, lastLeadCount: 2 })).toMatchObject({ kittyBonus: 0, attackerPoints: 40 });
  expect(run(40, 30, { kitty, lastTrickWinner: 3, lastLeadCount: 4 })).toMatchObject({ kittyBonus: 60, attackerPoints: 130, dealerSideWins: false, gain: 1 });
});
it('moves the right players up and picks the next dealer', () => {
  expect(run(40, 0)).toMatchObject({ winningSeats: [0, 2], levelsAfter: [3, 2, 3, 2], nextDealer: 2 });
  expect(run(120, 0)).toMatchObject({ winningSeats: [1, 3], levelsAfter: [2, 3, 2, 3], nextDealer: 1 });
  expect(run(0, 0, { friends: [] })).toMatchObject({ winningSeats: [0], nextDealer: 0, levelsAfter: [5, 2, 2, 2] });
  expect(run(80, 0, { dealer: 3, friends: [0] })).toMatchObject({ winningSeats: [1, 2], nextDealer: 1 });
  expect(run(0, 0, { dealer: 2, friends: [0] })).toMatchObject({ winningSeats: [0, 2], nextDealer: 0 });
});
it('reports players who pass A', () => {
  expect(run(0, 0, { levels: [13, 2, 14, 2] })).toMatchObject({ passedA: [0, 2], levelsAfter: [14, 2, 14, 2] });
  expect(run(40, 0, { levels: [13, 2, 14, 2] })).toMatchObject({ passedA: [2], levelsAfter: [14, 2, 14, 2] });
  expect(run(40, 0, { levels: [12, 2, 12, 2] })).toMatchObject({ passedA: [] });
});
```

- [ ] **Step 2: Run** `npx vitest run tests/engine/scoring.test.ts` → fails.
- [ ] **Step 3: Implement** `src/engine/scoring.ts`.
- [ ] **Step 4: Run** → passes; typecheck clean.
- [ ] **Step 5: Commit** `feat(engine): scoring, levels and next dealer`.

---

### Task 11: The round state machine

**Files:**
- Create: `src/engine/round.ts`, `src/engine/index.ts`
- Modify: `tests/helpers.ts` (add `stackedDeck`, `dealAll`)
- Test: `tests/engine/round.test.ts`

**Interfaces:**
- Consumes: Tasks 2–10 (all signatures above).
- Produces:

```ts
// src/engine/round.ts
export type RoundPhase = 'dealing' | 'declaring' | 'burying' | 'calling' | 'playing' | 'done';
export interface TrickState { leadSeat: number; units: Unit[]; plays: Play[]; failedThrow: FailedThrow | null }
export interface FinishedTrick extends TrickState { winner: number; points: number }
export interface RoundState {
  math: TableMath;
  levels: number[];               // every seat's level when the round began
  firstRound: boolean;            // true when the round began without a dealer
  dealer: number | null;
  level: number;                  // the level rank
  phase: RoundPhase;
  stock: CardId[];                // the N*H cards being dealt, in deal order: tick t gives stock[t*N + seat] to seat
  dealt: number;                  // ticks dealt so far (cards each player holds during the deal)
  hands: CardId[][];
  kitty: CardId[];                // before the dealer takes it: the K set-aside cards. after burying: the buried cards
  kittyRevealed: CardId[];        // cards turned up under rules §6.4
  kittyTaken: CardId[];           // ids the dealer received from the kitty (to mark them while burying)
  declarations: Declaration[];    // history; the last one stands
  passed: boolean[];
  trump: Trump | null;            // null until fixed
  calls: CallState[];
  friends: number[];
  piles: number[];
  turn: number | null;
  trick: TrickState | null;       // the trick in progress
  lastTrick: FinishedTrick | null;
  tricksPlayed: number;
  result: RoundResult | null;
}
export type RoundEvent =
  | { type: 'declared'; seat: number; kind: Kind; count: number }
  | { type: 'trumpFixed'; trump: Trump; dealer: number; flipped: boolean }
  | { type: 'buried'; seat: number }
  | { type: 'called' }
  | { type: 'played'; seat: number }
  | { type: 'throwFailed'; seat: number; beatenBy: number }
  | { type: 'friend'; seat: number; call: number }
  | { type: 'trickWon'; seat: number; points: number }
  | { type: 'roundEnd' };
export type RoundError = 'wrong-phase' | 'not-your-turn' | 'not-dealer' | 'bad-seat' | 'wrong-count' | 'not-in-hand'
  | 'empty' | 'mixed-groups' | DeclareError | CallError | FollowError;
export type Step = { ok: true; state: RoundState; events: RoundEvent[] } | { ok: false; error: RoundError };

export function startRound(input: { math: TableMath; levels: readonly number[]; dealer: number | null; deck: readonly CardId[] }): RoundState;
export function dealOne(state: RoundState): RoundState;
export function declare(state: RoundState, seat: number, cards: readonly CardId[]): Step;
export function pass(state: RoundState, seat: number): Step;
export function closeDeclarations(state: RoundState): Step;
export function bury(state: RoundState, seat: number, cards: readonly CardId[]): Step;
export function call(state: RoundState, seat: number, calls: readonly Call[]): Step;
export function play(state: RoundState, seat: number, cards: readonly CardId[]): Step;
export function ctxOf(state: RoundState): Ctx;                    // level + (trump ?? the standing declaration's trump ?? 'NT')
export function isDealerSide(state: RoundState, seat: number): boolean;
export function caught(state: RoundState): number;                // the piles of the current attackers added up
// tests/helpers.ts
export function stackedDeck(hands: string[], kitty: string): CardId[];   // a deck that deals exactly these hands (equal sizes) and this kitty
export function dealAll(state: RoundState): RoundState;                   // dealOne until phase is 'declaring'
```

`src/engine/index.ts` re-exports everything from every engine module.

Behaviour (all functions return a new state and never mutate the input):

- `startRound`: `deck` is the full shuffled deck (`54 * decks` ids). `stock = deck.slice(0, N*H)`, `kitty = deck.slice(N*H)`. `level` is `levels[dealer]`, or `levels[0]` when `dealer` is null (all levels are equal in a first round). `firstRound = dealer === null`. Phase `dealing`, empty hands, `piles` and `passed` filled with zeros / false.
- `dealOne`: gives each seat its next card; when `dealt === math.hand` the phase becomes `declaring`. A call in any other phase returns the state unchanged.
- `declare`: allowed in `dealing` and `declaring`. Uses `checkDeclare` with the standing declaration, the seat's current hand and `level`. Appends to `declarations`, clears every `passed` flag, emits `declared`.
- `pass`: `declaring` only (`wrong-phase` otherwise). Sets the flag. When every flag is set it does what `closeDeclarations` does.
- `closeDeclarations`: `declaring` only. With a standing declaration: `trump = declarationTrump(it)`, and in a first round `dealer = its seat`. With none: `flipKitty`, store `kittyRevealed`, and in a first round `dealer = 0`. Then `level` stays as it was, the kitty moves into the dealer's hand (`kittyTaken` = those ids, `kitty = []`), phase `burying`, emit `trumpFixed`.
- `bury`: `burying`, dealer only (`not-dealer`), exactly `math.kitty` distinct cards from the dealer's hand (`wrong-count`, `not-in-hand`). `kitty` = those cards, phase `calling`, emit `buried`.
- `call`: `calling`, dealer only, `checkCalls`, then `calls = startCalls(calls, dealerHand)`, phase `playing`, `turn = dealer`, emit `called`.
- `play`: `playing`, `seat === turn` (`not-your-turn`), ids distinct and in the hand (`not-in-hand`).
  - With no trick in progress this is a lead: `resolveLead` against all hands. The cards actually played leave the hand. A failed throw is stored on the trick and emits `throwFailed`.
  - Otherwise `checkFollow` against `trick.units`.
  - After any play: emit `played`; run `applyPlay` for the cards actually played with the hands as they now are; a new friend is appended to `friends`, their pile becomes 0, emit `friend`.
  - When every seat has played: `winner = trickWinner`, `points = pointsOf(all cards in the trick)`; if the winner is not on the dealer's side their pile grows by `points`; `lastTrick` is set, `trick = null`, `tricksPlayed++`, emit `trickWon`. If hands are empty: `result = scoreRound(...)` with `lastLeadCount` = the number of cards the leader actually played, phase `done`, `turn = null`, emit `roundEnd`. Otherwise `turn = winner`.
  - Otherwise `turn` moves to the next seat.

- [ ] **Step 1: Write the failing tests.** Use `tableMath(4, 1)` (12 cards each, kitty 6) so whole hands fit in a test. Build decks with `stackedDeck`.

```ts
const m = tableMath(4, 1);
const H = ['AS KS QS JS 10S 9S 8S 7S 6S 5S 4S 3S',          // seat 0
           'AH KH QH JH 10H 9H 8H 7H 6H 5H 4H 3H',          // seat 1
           'AC KC QC JC 10C 9C 8C 7C 6C 5C 4C 3C',          // seat 2
           'AD KD QD JD 10D 9D 8D 7D 6D 5D 4D 3D'];         // seat 3
const KITTY = '2S 2H 2C 2D SJ BJ';
const fresh = (dealer: number | null = null) =>
  startRound({ math: m, levels: [2, 2, 2, 2], dealer, deck: stackedDeck(H, KITTY) });
const must = (s: Step): RoundState => { if (!s.ok) throw new Error(s.error); return s.state; };

it('deals one card per seat per tick and then opens the window', () => {
  let s = fresh();
  s = dealOne(s);
  expect(s.hands.map(h => h.length)).toEqual([1, 1, 1, 1]);
  expect(s.phase).toBe('dealing');
  s = dealAll(s);
  expect(s.phase).toBe('declaring');
  expect(s.hands.map(h => formatCards(sortHand(h, ctx(2, 'NT'))))).toEqual(H);
  expect(formatCards(s.kitty)).toBe(KITTY);
});
it('lets a player declare with cards dealt so far, during the deal', () => {
  let s = startRound({ math: m, levels: [2, 2, 2, 2], dealer: null,
    deck: stackedDeck(['2S KS QS JS 10S 9S 8S 7S 6S 5S 4S 3S', H[1]!, H[2]!, H[3]!], 'AS 2H 2C 2D SJ BJ') });
  expect(declare(s, 0, c('2S'))).toEqual({ ok: false, error: 'not-in-hand' });   // not dealt yet
  s = dealAll(s);
  const d = declare(s, 0, c('2S'));
  expect(d.ok && d.events).toEqual([{ type: 'declared', seat: 0, kind: k('2S'), count: 1 }]);
});
it('first round: the standing declarer deals; nobody declaring means seat 0 and a kitty flip', () => {
  let s = dealAll(fresh());
  const closed = must(closeDeclarations(s));
  expect(closed).toMatchObject({ dealer: 0, trump: 'S', phase: 'burying' });       // 2S is the first level card turned
  expect(formatCards(closed.kittyRevealed)).toBe('2S');
  expect(closed.hands[0]).toHaveLength(18);
  expect(closed.kittyTaken).toHaveLength(6);
});
it('everyone passing closes the window', () => {
  let s = dealAll(fresh());
  for (const seat of [0, 1, 2]) s = must(pass(s, seat));
  expect(s.phase).toBe('declaring');
  expect(must(pass(s, 3)).phase).toBe('burying');
});
it('a declaration clears passes', () => {
  let s = dealAll(startRound({ math: m, levels: [2, 2, 2, 2], dealer: null,
    deck: stackedDeck([H[0]!, '2H KH QH JH 10H 9H 8H 7H 6H 5H 4H 3H', H[2]!, H[3]!], '2S AH 2C 2D SJ BJ') }));
  s = must(pass(s, 0)); s = must(pass(s, 2));
  s = must(declare(s, 1, c('2H')));
  expect(s.passed).toEqual([false, false, false, false]);
  const closed = must(closeDeclarations(s));
  expect(closed).toMatchObject({ dealer: 1, trump: 'H' });
});
it('later rounds keep the given dealer whoever declares', () => {
  let s = dealAll(startRound({ math: m, levels: [5, 2, 2, 2], dealer: 0, deck: stackedDeck(H, KITTY) }));
  expect(s.level).toBe(5);
  s = must(declare(s, 3, c('5D')));
  expect(must(closeDeclarations(s))).toMatchObject({ dealer: 0, trump: 'D' });
});
it('burying and calling are the dealer\'s alone', () => {
  let s = must(closeDeclarations(dealAll(fresh())));                                // dealer 0, trump S
  expect(bury(s, 1, c('3H 4H 5H 6H 7H 8H'))).toEqual({ ok: false, error: 'not-dealer' });
  expect(bury(s, 0, c('3S 4S'))).toEqual({ ok: false, error: 'wrong-count' });
  s = must(bury(s, 0, c('2H 2C 2D 3S 4S 5S')));
  expect(s.phase).toBe('calling');
  expect(s.hands[0]).toHaveLength(12);
  expect(call(s, 0, [])).toEqual({ ok: false, error: 'wrong-number' });
  s = must(call(s, 0, [{ kind: k('AH'), together: 1, occurrence: 1 }]));
  expect(s).toMatchObject({ phase: 'playing', turn: 0 });
  expect(s.calls[0]).toMatchObject({ dealerHolds: false, friend: null });
});
it('plays a trick, reveals the friend, and scores nothing for the dealer\'s side', () => {
  let s = must(closeDeclarations(dealAll(fresh())));
  s = must(bury(s, 0, c('2H 2C 2D 3S 4S 5S')));
  s = must(call(s, 0, [{ kind: k('AH'), together: 1, occurrence: 1 }]));
  expect(play(s, 1, c('AH'))).toEqual({ ok: false, error: 'not-your-turn' });
  s = must(play(s, 0, c('KS')));                       // trump led (spades)
  const p1 = play(s, 1, c('AH'));                      // void in trump, throws off the called ace
  expect(p1.ok && p1.events).toEqual([{ type: 'played', seat: 1 }, { type: 'friend', seat: 1, call: 0 }]);
  s = must(p1); s = must(play(s, 2, c('KC')));
  const last = play(s, 3, c('KD'));
  expect(last.ok && last.events.at(-1)).toEqual({ type: 'trickWon', seat: 0, points: 30 });
  s = must(last);
  expect(s).toMatchObject({ turn: 0, tricksPlayed: 1, friends: [1], piles: [0, 0, 0, 0] });
  expect(s.lastTrick).toMatchObject({ winner: 0, points: 30 });
});
it('throws out a friend\'s earlier points', () => {
  // seat 1 wins a trick with points, then later plays the called card
  // build: dealer 0 leads a low heart-free plain card that seat 1 wins; assert piles[1] > 0; then seat 1 plays AH; assert piles[1] === 0
});
it('a failed throw is forced down and recorded on the trick', () => {
  // dealer leads "AC KC" style throw in a plain suit where another seat holds a higher single; assert trick.failedThrow and the forced card
});
it('finishes the round: last-trick multiplier, result, phase done', () => {
  // play all 12 tricks with someLegalFollow for followers and single-card leads; assert phase 'done', result !== null,
  // result.multiplier === 1, hands all empty, and piles + (points taken by the dealer's side) + kitty points === 100
});
it('never mutates its input', () => {
  const s = dealAll(fresh()); const snap = JSON.stringify(s);
  closeDeclarations(s); pass(s, 0); declare(s, 0, c('3S'));
  expect(JSON.stringify(s)).toBe(snap);
});
```

  The three tests left as comments are written out in full by the implementer, with decks built by `stackedDeck` so the described situation occurs.

- [ ] **Step 2: Run** `npx vitest run tests/engine/round.test.ts` → fails.
- [ ] **Step 3: Implement** `src/engine/round.ts`, `src/engine/index.ts`, and the two helpers.
- [ ] **Step 4: Run** `npx vitest run tests/engine` → everything passes; typecheck clean.
- [ ] **Step 5: Commit** `feat(engine): round state machine`.

---

### Task 12: A random legal player and whole-game simulations

**Files:**
- Create: `src/engine/bot.ts`
- Modify: `src/engine/index.ts`
- Test: `tests/sim/simulate.test.ts`, `tests/sim/invariants.ts`

**Interfaces:**
- Consumes: Task 11.
- Produces:

```ts
// src/engine/bot.ts — a player that makes random legal moves from what a real player can see
export interface BotView {
  seat: number; hand: readonly CardId[]; ctx: Ctx; math: TableMath; phase: RoundPhase;
  dealer: number | null; standing: Declaration | null; level: number;
  leadUnits: readonly Unit[] | null;        // null when this seat is to lead
}
export function botViewOf(state: RoundState, seat: number): BotView;
export function botDeclare(view: BotView, rng: () => number): CardId[] | null;     // sometimes declares or overrides when it can
export function botBury(view: BotView, rng: () => number): CardId[];               // math.kitty cards from the hand
export function botCalls(view: BotView, rng: () => number): Call[];                // math.friends valid, distinct calls
export function botPlay(view: BotView, rng: () => number): CardId[];               // a lead (single unit usually, a throw sometimes) or a legal follow
```

- [ ] **Step 1: Write the failing simulation test.** `tests/sim/invariants.ts` exports `playRound(math, levels, dealer, rng): { state: RoundState; steps: number }` (drives a round with the bot functions, asserting after every step) and `playGame(players, decks, rng)` (rounds until someone passes A, applying `result.levelsAfter` and `result.nextDealer`). Invariants asserted inside `playRound`:

  1. Card conservation: at every step, hands + kitty + cards in the current trick + cards in finished tricks are exactly the deck, with no id twice.
  2. Every bot move is accepted (`ok: true`). In particular `botPlay` when following always passes `checkFollow`.
  3. While playing, all hands have the same size at the start of each trick.
  4. A failed throw leaves the leader holding the cards they took back.
  5. At the end: `sum(piles of attackers) + points won by the dealer's side + pointsOf(kitty) === 100 * decks`; `result.attackerPoints === trickPoints + kittyBonus`; `friends.length <= math.friends`; no seat is both dealer and friend; no friend has a non-zero pile.
  6. The state survives `JSON.parse(JSON.stringify(state))` unchanged at every step.

```ts
// tests/sim/simulate.test.ts
const seeded = (seed: number) => { let s = seed; return () => (s = (s * 48271) % 2147483647) / 2147483647; };
describe.each([[4, 1], [4, 2], [5, 2], [5, 3], [6, 3], [7, 3], [8, 4], [9, 4], [10, 5], [13, 6], [16, 8]])('N=%i D=%i', (n, d) => {
  it('plays 40 random rounds with every invariant holding', () => {
    for (let seed = 1; seed <= 40; seed++) playRound(tableMath(n, d), Array(n).fill(2 + (seed % 13)), seed % 3 === 0 ? null : seed % n, seeded(seed * 7919 + n * 31 + d));
  }, 60_000);
});
it.each([[4, 2], [6, 3], [8, 4]])('plays whole games to a winner (N=%i D=%i)', (n, d) => {
  for (let seed = 1; seed <= 3; seed++) {
    const g = playGame(n, d, seeded(seed * 104729));
    expect(g.winners.length).toBeGreaterThan(0);
    expect(g.rounds).toBeLessThan(400);
  }
}, 120_000);
it('the bot actually exercises throws, trumping, friends and failed throws', () => {
  // run 200 rounds at N=6 D=3 and assert each of: a standing throw, a failed throw, a trumping win,
  // a revealed friend, an unanswered call, a kitty bonus > 0, a first-round kitty flip — happened at least once
});
```

- [ ] **Step 2: Run** `npx vitest run tests/sim` → fails (no bot).
- [ ] **Step 3: Implement** `src/engine/bot.ts` and the invariant driver. The bot must use only its `BotView`. To reach the coverage test: lead a throw about one time in six when the hand allows a multi-unit lead in one group; declare about half the time it can; call a mix of aces, kings, a pair call and a `'last'` call.
- [ ] **Step 4: Run** `npx vitest run tests/sim`. Every failure here is a bug in Tasks 2–11 or in the bot: find the cause, add a focused unit test to the module at fault, fix it there. Repeat until green. Then `npm test` and typecheck.
- [ ] **Step 5: Commit** `test(engine): random legal player and whole-game simulations`.

---

### Task 13: Room state machine

**Files:**
- Create: `src/room/types.ts`, `src/room/presets.ts`, `src/room/names.ts`, `src/room/codes.ts`, `src/room/room.ts`
- Test: `tests/room/room.test.ts`, `tests/room/names.test.ts`, `tests/room/helpers.ts`

**Interfaces:**
- Consumes: everything exported by `src/engine` (Tasks 2–12).
- Produces: the wire types below (used by Tasks 14–21 exactly as written) and the room functions.

```ts
// src/room/types.ts
export type Speed = 'fast' | 'normal' | 'slow' | 'verySlow';
export interface Settings { decks: 'auto' | number; speed: Speed }
export interface PlayerRec { id: string; name: string; tokens: string[]; level: number }
export type RoomPhase = 'lobby' | 'round' | 'roundEnd' | 'gameOver';
export interface Notice { seq: number; type: 'claimed'; playerId: string }
export interface RoomState {
  schema: 1;
  code: string;
  createdAt: number;
  lastActiveAt: number;
  seq: number;                    // +1 on every accepted change
  hostId: string | null;
  settings: Settings;
  players: PlayerRec[];           // seat order
  phase: RoomPhase;
  decks: number | null;           // fixed when the game starts; null in the lobby
  roundNumber: number;            // 0 in the lobby
  round: RoundState | null;       // kept through roundEnd and gameOver so the result stays visible
  winners: number[] | null;       // seats, at gameOver
  dealTickAt: number | null;
  declareEndsAt: number | null;
  notices: Notice[];              // most recent last, at most 5
}
export type Intent =
  | { t: 'hello'; token: string; build: string }
  | { t: 'join'; name: string }
  | { t: 'claim'; playerId: string }
  | { t: 'leave' }
  | { t: 'settings'; decks?: 'auto' | number; speed?: Speed }
  | { t: 'reorder'; order: string[] }
  | { t: 'remove'; playerId: string }
  | { t: 'start' }
  | { t: 'declare'; cards: CardId[] }
  | { t: 'pass' }
  | { t: 'bury'; cards: CardId[] }
  | { t: 'call'; calls: Call[] }
  | { t: 'play'; cards: CardId[] }
  | { t: 'nextRound' }
  | { t: 'newGame' };
export type RoomError = 'bad-message' | 'no-room' | 'not-seated' | 'already-seated' | 'not-host' | 'wrong-phase'
  | 'name-empty' | 'name-taken' | 'room-full' | 'game-started' | 'seat-online' | 'no-such-player'
  | 'too-few-players' | 'bad-order' | 'bad-setting' | RoundError;
export type GameEvent = RoundEvent
  | { type: 'joined'; playerId: string } | { type: 'left'; playerId: string } | { type: 'claimed'; playerId: string }
  | { type: 'started' } | { type: 'dealt' } | { type: 'gameOver'; winners: number[] };

export interface PlayerView { id: string; name: string; level: number; online: boolean }
export interface CallView { kind: Kind; together: number; occurrence: number | 'last'; dealerHolds: boolean; friend: number | null }
export interface TrickView {
  leadSeat: number; units: Unit[]; plays: Play[]; failedThrow: FailedThrow | null;
  winning: number;                // seat currently winning (the winner, for a finished trick)
  points: number;                 // points among the cards played so far
}
export interface RoundView {
  phase: RoundPhase;
  level: number;
  trump: Trump | null;
  dealer: number | null;
  firstRound: boolean;
  dealt: number;
  handSizes: number[];
  hand: CardId[];                 // the viewer's own cards ([] without a seat)
  kittySize: number;
  kittyTaken: CardId[];           // the dealer's own view while burying; [] for everyone else and at other times
  kittyRevealed: CardId[];
  declarations: Declaration[];
  passed: boolean[];
  declareEndsAt: number | null;
  calls: CallView[];
  friends: number[];
  piles: number[];
  caught: number;
  turn: number | null;
  trick: TrickView | null;
  lastTrick: TrickView | null;
  tricksPlayed: number;
  result: (RoundResult & { kitty: CardId[] }) | null;
}
export interface View {
  build: string;
  seq: number;
  code: string;
  phase: RoomPhase;
  you: { id: string; seat: number; isHost: boolean } | null;
  hostId: string | null;
  players: PlayerView[];          // seat order
  settings: Settings;
  decks: number;                  // resolved deck count for the current table
  allowedDecks: number[];
  math: TableMath | null;         // null with fewer than 4 players
  canJoin: boolean;               // the viewer has no seat, the room is in the lobby and not full
  claimable: string[];            // the viewer has no seat: ids of offline seats
  roundNumber: number;
  round: RoundView | null;
  winners: number[] | null;
  notices: Notice[];
}
export type ServerMsg = { t: 'view'; view: View; events: GameEvent[] } | { t: 'error'; error: RoomError } | { t: 'reload' };

// src/room/presets.ts
export const SPEEDS: Record<Speed, { tickMs: number; windowMs: number }>;   // fast 250/6000, normal 500/10000, slow 900/15000, verySlow 1500/20000
export const HEARTBEAT_MS = 10_000;
export const DEAD_AFTER_MS = 30_000;
export const ROOM_TTL_MS = 30 * 24 * 60 * 60 * 1000;
export const NAME_MAX = 16;
// src/room/names.ts
export function cleanName(raw: string): string;     // remove control characters, collapse whitespace, trim, cut to NAME_MAX code points
// src/room/codes.ts
export const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
export function makeCode(rng: () => number): string;      // 4 characters
export function normalizeCode(raw: string): string | null; // upper-cases; null unless 4 characters of the alphabet
// src/room/room.ts
export interface Conn { token: string | null; playerId: string | null }
export interface Env { now: number; rng: () => number; newId: () => string; online: ReadonlySet<string> }
export interface Outcome { state: RoomState; conn: Conn; events: GameEvent[]; error: RoomError | null; changed: boolean }
export function createRoom(code: string, now: number): RoomState;      // lobby, settings { decks: 'auto', speed: 'normal' }
export function applyIntent(state: RoomState, conn: Conn, intent: Intent, env: Env): Outcome;
export function tick(state: RoomState, env: { now: number; rng: () => number }): { state: RoomState; events: GameEvent[]; changed: boolean };
export function nextWake(state: RoomState): number | null;
export function seatOf(state: RoomState, playerId: string | null): number;   // -1 when absent
```

Behaviour of `applyIntent` (a rejected intent returns the same `state` object, `changed: false`, and `error`):

| Intent | Preconditions (error) | Effect |
|---|---|---|
| `hello` | — | `conn.token = token`; `conn.playerId` = the player holding that token, or null. `changed: false`. |
| `join` | token set (`bad-message`), no seat yet (`already-seated`), lobby (`game-started`), fewer than 16 players (`room-full`), cleaned name non-empty (`name-empty`), not equal to another name ignoring case (`name-taken`) | Adds `{ id: newId(), name, tokens: [token], level: 2 }`. The first player becomes host. Event `joined`. |
| `claim` | token set, no seat yet, player exists (`no-such-player`), that player not in `env.online` (`seat-online`) | Adds the token to that player; `conn.playerId` set; a `claimed` notice and event. Any phase. |
| `leave` | seated (`not-seated`), lobby (`wrong-phase`) | Removes the player; if they were host the first remaining player becomes host (or null). Event `left`. |
| `remove` | host (`not-host`), lobby, player exists | As `leave` for that player. |
| `settings` | host; `decks` only in the lobby and only `'auto'` or a member of `allowedDecks(max(4, N))` (`bad-setting`); `speed` only in lobby or roundEnd (`wrong-phase`) | Stores them. |
| `reorder` | host, lobby, `order` is a permutation of the player ids (`bad-order`) | Reorders seats. |
| `start` | host, lobby, at least 4 players (`too-few-players`) | `decks = resolveDecks(settings.decks, N)`; `roundNumber = 1`; `round = startRound({ math, levels: all 2, dealer: null, deck: shuffle(buildDeck(decks), rng) })`; phase `round`; `dealTickAt = now + tickMs`. Event `started`. |
| `declare` `pass` `bury` `call` `play` | seated, phase `round` (`wrong-phase`) | Calls the engine function with the viewer's seat; engine errors pass through; engine events are returned. |
| `nextRound` | host, phase `roundEnd` | `roundNumber++`; new round with the players' current levels and `dealer = previous result.nextDealer`; phase `round`; `dealTickAt = now + tickMs`. |
| `newGame` | host, phase `gameOver` | Levels back to 2, phase `lobby`, `round`, `winners`, `decks` cleared, `roundNumber = 0`. |

Rules that apply across intents:

- After any roster change in the lobby, a numeric `settings.decks` that is no longer in `allowedDecks(max(4, N))` becomes `'auto'`.
- After an accepted `declare` while the round is in `declaring`: `declareEndsAt = now + windowMs`.
- When an engine step leaves the round in `burying`: `declareEndsAt = null`.
- When an engine step leaves the round `done`: each player's `level = result.levelsAfter[seat]`; if `result.passedA` is non-empty then `winners = result.passedA`, phase `gameOver`, event `gameOver`; otherwise phase `roundEnd`.
- Every accepted change sets `lastActiveAt = now` and increments `seq`.

`tick(state, { now, rng })`: only acts in phase `round`. While the round is `dealing` and `now >= dealTickAt`: `dealOne`, event `dealt`, `dealTickAt += tickMs`; when the deal finishes: `dealTickAt = null`, `declareEndsAt = now + windowMs`. If the round is `declaring` and `now >= declareEndsAt`: `closeDeclarations`, `declareEndsAt = null`. Calling it again with the same `now` changes nothing.

`nextWake`: `dealTickAt` while dealing, `declareEndsAt` while declaring, otherwise null.

- [ ] **Step 1: Write the failing tests.** `tests/room/helpers.ts` provides `env(now, online?)` (a seeded `rng`, `newId` returning `p1`, `p2`, …), `seat(state, name, token)` (hello + join, returning `{ state, conn }`), and `lobbyOf(names)`. Tests, each a few lines with these helpers:

```ts
it('the first to join is host; names are cleaned and unique', () => {
  // join '  Wei  ' → name 'Wei', host; join 'wei' → error 'name-taken'; join '' and '   ' → 'name-empty'
  // join 'x'.repeat(40) → stored name has 16 characters; join '梅梅' and '🙂Dan' are kept as typed
  // join '<b>x</b>' is stored literally (escaping is the client's job)
  // join after 16 players → 'room-full'
});
it('only the host changes settings, order and roster, and only in the lobby', () => { /* not-host, bad-order, remove, leave → host moves on */ });
it('decks setting must be allowed and falls back to auto when the table changes', () => {
  // 5 players: settings decks 3 accepted; a player leaves (4 players) → settings.decks === 'auto'; decks 3 with 4 players → 'bad-setting'
});
it('start needs four players and deals on the clock', () => {
  // 3 players → 'too-few-players'; 4 players at now=1000, speed 'fast' → phase 'round', dealTickAt 1250, nextWake 1250
  // tick(now=1249) → unchanged; tick(now=1250) → one card each, dealTickAt 1500; tick(now=2000) → 4 cards each in total
});
it('tick is idempotent', () => { /* tick twice at the same now → second returns changed:false and an identical state */ });
it('the declaration window opens after the deal, restarts on a declaration, and closes on its deadline', () => {
  // tick far enough to finish the deal at time T → round.phase 'declaring', declareEndsAt = T + 6000 (fast)
  // a declare at T+1000 → declareEndsAt = T + 7000; tick(T+6999) → still declaring; tick(T+7000) → 'burying', declareEndsAt null
});
it('everyone passing closes the window early', () => { /* four pass intents → burying */ });
it('maps intents to seats and passes engine errors through', () => { /* play out of turn → 'not-your-turn'; unseated conn → 'not-seated' */ });
it('duplicate play is rejected', () => {
  // the same play intent twice in a row: the first is accepted, the second returns an error and the very same state object
});
it('ends a round: levels applied, roundEnd, then nextRound deals again with the next dealer', () => {
  // drive a whole round with the engine bot through applyIntent; assert players[i].level === result.levelsAfter[i], phase 'roundEnd';
  // nextRound by a non-host → 'not-host'; by the host → roundNumber 2, round.dealer === previous result.nextDealer
});
it('game over when someone passes A, and newGame resets', () => { /* start from levels near A by editing state; assert winners, phase, then newGame */ });
it('claim adds a token', () => {
  // seat p2 offline: a new token claims p2 → accepted, players[1].tokens has both tokens, a 'claimed' notice exists
  // hello with the OLD token still maps to p2; claiming a seat that is online → 'seat-online'
});
it('state is plain JSON at every step', () => { /* JSON round-trip equality after each intent in a short game */ });
```

- [ ] **Step 2: Run** `npx vitest run tests/room` → fails.
- [ ] **Step 3: Implement** the five source files.
- [ ] **Step 4: Run** → passes; `npm test` and typecheck clean.
- [ ] **Step 5: Commit** `feat(room): room state machine, settings, timers`.

---

### Task 14: Per-player views

**Files:**
- Create: `src/room/view.ts`, `src/room/index.ts`
- Test: `tests/room/view.test.ts`

**Interfaces:**
- Consumes: Task 13 types; engine `trickWinner`, `pointsOf`, `caught`, `ctxOf`, `tableMath`, `allowedDecks`, `resolveDecks`.
- Produces:

```ts
// src/room/view.ts
export function buildView(state: RoomState, playerId: string | null, online: ReadonlySet<string>, build: string): View;
export function viewCardIds(view: View): CardId[];    // every card id anywhere in the view (for tests and assertions)
```

`src/room/index.ts` re-exports everything from `src/room`.

Rules (`docs/rules.md` §13): `hand` is the viewer's hand only. `kittyTaken` is filled only for the dealer while the round is `burying`. `result` is present only when the round is `done`, and then includes the buried `kitty`. `trick.winning` comes from `trickWinner` on the plays so far. No token ever appears. `math`, `decks`, `allowedDecks` use `max(4, N)` players in the lobby and the locked `decks` after the start.

- [ ] **Step 1: Write the failing tests.**

```ts
it('shows a player their own hand and nobody else\'s', () => {
  // mid-deal, mid-play and at round end, for every seat p and an unseated viewer:
  // every id in viewCardIds(view) is in own hand ∪ kittyRevealed ∪ cards played in the current and previous trick
  //   ∪ a failed throw's attempted cards ∪ (round done ? buried kitty : nothing) ∪ (dealer while burying ? own kittyTaken : nothing)
  // run this over 30 random simulated rounds (bot-driven through applyIntent), checking after every step
});
it('hides the kitty from everyone but the dealer until the round ends', () => {
  // during burying: dealer's view has kittyTaken.length === math.kitty; other views have [] and none of those ids anywhere
  // after burying and before the end: no view contains a buried id (unless it was turned up under 6.4 or is in the dealer's own hand)
});
it('never contains a token', () => { /* JSON.stringify(view) includes none of the tokens used */ });
it('a fresh view is complete', () => {
  // after two declarations, calls made, and a failed throw in the current trick: a newly built view for another seat contains
  // both declarations in order, the calls with dealerHolds, trick.units, and trick.failedThrow { seat, attempted, forced, beatenBy }
});
it('describes the table for the lobby', () => {
  // 2 players: math null, decks 2, allowedDecks [1, 2], canJoin true for an unseated viewer, claimable lists offline seats only
  // 6 players: math.hand 26, math.kitty 6, math.friends 2, math.threshold 120
});
it('marks who is online and who is host', () => {});
```

- [ ] **Step 2: Run** `npx vitest run tests/room/view.test.ts` → fails.
- [ ] **Step 3: Implement** `src/room/view.ts` and `src/room/index.ts`.
- [ ] **Step 4: Run** → passes; `npm test` and typecheck clean.
- [ ] **Step 5: Commit** `feat(room): per-player views`.

---

### Task 15: Worker, Durable Object and protocol-level integration tests

**Files:**
- Modify: `src/worker/index.ts`, `src/worker/room-do.ts`, `vite.config.ts` (build id), `package.json` (script)
- Create: `vitest.integration.config.ts`, `tests/integration/server.ts`, `tests/integration/bot-client.ts`, `tests/integration/game.test.ts`

**Interfaces:**
- Consumes: `src/room` (Tasks 13–14), engine bot (Task 12).
- Produces:

```
POST /api/rooms            → 201 { "code": "7KQ4" }
GET  /api/rooms/:code      → 200 { "exists": true }  |  404 { "exists": false }
GET  /api/rooms/:code/ws   → WebSocket (404 JSON when the room does not exist)
GET  /api/health           → 200 { "ok": true }
```

WebSocket protocol: text frames of JSON. Client → server: an `Intent`. Server → client: a `ServerMsg`. The literal text `ping` is answered `pong` by the Durable Object's auto-response and is not JSON. The first message on a socket must be `hello`. The build id is the global `__BUILD_ID__` (a `define` in `vite.config.ts`: `'dev'` when serving, a timestamp string when building), available to both client and Worker. This is already in place: `src/build-id.d.ts` declares it for all three TypeScript projects, `vite.config.ts` defines it, and `vitest.config.ts` defines it as `'test'`. `vitest.integration.config.ts` must define it too. Verify that the Worker bundle and the client bundle really receive the same value (the integration test "asks an old client to reload" plus a normal `hello` with `'dev'` being accepted under `vite dev`); a `hello` whose `build` differs gets `{ "t": "reload" }`.

**As built (Task 15):** `vite build` loads the config once per environment, so the build id is kept in `process.env.SHENGJI_BUILD_ID` (set on first load) to give the client and the Worker the same value. A second Vite dev server for this project needs `--bypass-lock` (Vite 8's command lock); the integration server uses port 5199 with that flag. A socket counts as alive when `now − max(autoResponseTimestamp, since)` is under the limit, where `since` is updated on every message as well as at connect. Who is online and whose view a socket gets are worked out from the socket's token against the current state. Under `vite dev` an upgrade that the Worker answers without a socket is destroyed, so the 404 for an unknown room is only visible on a plain GET locally.

`RoomDO` (see the research note §4 for the exact API):

- State lives under one storage key, `room`, read and written with the synchronous `ctx.storage.kv` API, and is also kept in a field while the object is awake.
- RPC methods `create(code: string): Promise<boolean>` (false when a room already exists there) and `exists(): Promise<boolean>`. The Worker creates a room by drawing codes with `makeCode` until `create` returns true (at most 8 tries).
- `fetch`: WebSocket upgrade only; `ctx.acceptWebSocket(server)`; attachment `{ token: null, playerId: null, since: now }`.
- Constructor: `ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('ping', 'pong'))`.
- A socket is **live** when `now − (ctx.getWebSocketAutoResponseTimestamp(ws) ?? since) < DEAD_AFTER_MS`. Dead sockets are closed with code 4000 whenever the room handles a message or an alarm. `online` = the player ids of live sockets.
- `webSocketMessage`: ignore frames over 16 KiB or not JSON objects with a string `t` (`bad-message`). Run `tick` first (so a missed alarm cannot stall the room), then `applyIntent` with the socket's `Conn`; store the returned `conn` in the attachment; on error send `{ t: 'error' }` to that socket only; when anything changed, save, and send every live socket its own `buildView` together with the events. A successful `hello` always gets a view back.
- `webSocketClose` / `webSocketError`: send fresh views to the others (the online mark changed).
- `alarm`: inside try/catch: if the room is past `lastActiveAt + ROOM_TTL_MS`, close all sockets and `deleteAll()`; otherwise `tick`, save, broadcast. On an exception, log and set the alarm one second out.
- After every handler: `setAlarm(nextWake(state) ?? lastActiveAt + ROOM_TTL_MS)`.
- A stored state whose `schema` is not 1 is not loaded: the room reports that it does not exist, so `GET /api/rooms/:code` and the WebSocket route both answer 404 before any socket is accepted. (As built: no socket ever receives `no-room` for this; the client asks `GET /api/rooms/:code` after a socket fails to open and treats a 404 as a missing room.)
- `rng` for shuffling draws from `crypto.getRandomValues`; `newId` is `crypto.randomUUID()`.

Integration tests run under their own Vitest config (`"test:integration": "vitest run --config vitest.integration.config.ts"`, node environment, `fileParallelism: false`, 120 s timeout). `tests/integration/server.ts` exports `startServer()` / `stopServer()` / `restartServer()` which run `vite dev --port 5199 --strictPort` as a child process and wait for `/api/health`; `globalSetup` uses them. `tests/integration/bot-client.ts` exports:

```ts
export class BotClient {
  constructor(baseUrl: string, code: string, token: string, seed: number);
  view: View | null; errors: RoomError[];
  connect(): Promise<void>;                 // opens the socket, sends hello, resolves on the first view
  send(intent: Intent): void;
  close(): void;
  waitFor(pred: (v: View) => boolean, ms?: number): Promise<View>;
  autoplay(): void;                         // from now on, act whenever it is this player's move, using src/engine/bot.ts on its own view
  stopAutoplay(): void;
}
export function botViewFromView(view: View): BotView | null;   // null when it is not this player's move
```

- [ ] **Step 1: Write the failing integration tests** in `tests/integration/game.test.ts`:

```ts
it('creates rooms and reports unknown ones', async () => { /* POST → 201 with a 4-character code; GET exists; GET /api/rooms/ZZZZ → 404 */ });
it('four scripted players play three rounds', async () => {
  // create, four BotClients join, host sets speed 'fast' and starts, everyone autoplays (declare / pass / bury / call / play), host sends nextRound;
  // after round 3 ends: every bot's view agrees on levels; each level equals the previous level plus that round's result.gain for winners; no bot recorded an error
}, 120_000);
it('a player who drops and returns mid-trick gets their hand back', async () => {
  // stop autoplay mid-round, close one socket when it is that player's turn, check the others see them offline and the turn does not advance,
  // reconnect with the same token → view.you.seat unchanged, view.round.hand intact, play continues
});
it('two sockets, one seat', async () => {
  // a second socket with the same token receives views with the same hand; closing one leaves the seat online for the others
});
it('a new device can claim an offline seat without locking out the old one', async () => { /* claim → view.you set; old token reconnects fine */ });
it('rejects stale and malformed messages without changing state', async () => {
  // play when not your turn → error 'not-your-turn', seq unchanged; garbage text → error 'bad-message'; an intent before hello → 'bad-message'
});
it('a room survives a server restart mid-round', async () => {
  // restartServer() during the play phase; bots reconnect; seq, hands and trick are as before; the round can be finished
});
it('asks an old client to reload', async () => { /* hello with build 'old' → { t: 'reload' } */ });
```

- [ ] **Step 2: Run** `npm run test:integration` → fails.
- [ ] **Step 3: Implement** the Worker, the Durable Object, the build id, the server helper and the bot client.
- [ ] **Step 4: Run** `npm run test:integration` → all pass, twice in a row (no leftover-state flakiness; each test creates its own room). `npm test`, `npm run typecheck`, `npm run build` clean.
- [ ] **Step 5: Commit** `feat(worker): room Durable Object, WebSocket protocol and integration tests`.

---

### Task 16: Client foundation — connection, language, home and join

**Files:**
- Create: `src/client/net/connection.ts`, `src/client/net/identity.ts`, `src/client/i18n/index.ts`, `src/client/i18n/en.ts`, `src/client/i18n/zh.ts`, `src/client/lib/route.ts`, `src/client/screens/Home.tsx`, `src/client/screens/Room.tsx`, `src/client/screens/JoinGate.tsx`, `src/client/components/LangSwitch.tsx`, `src/client/components/RotatePrompt.tsx`, `src/client/components/Stage.tsx`, `src/client/styles/tokens.css`, `src/client/styles/base.css`
- Modify: `src/client/App.tsx`, `src/client/main.tsx`, `index.html`
- Test: `tests/client/i18n.test.ts`, `tests/client/route.test.ts`, `tests/client/connection.test.ts`

**Interfaces:**
- Consumes: wire types from `src/room/types.ts` (Task 13).
- Produces:

```ts
// src/client/net/identity.ts
export function getToken(): string;                 // a random token kept in localStorage under 'shengji.token'; created on first use
export function getSavedName(): string; export function saveName(name: string): void;   // 'shengji.name'
// src/client/net/connection.ts
export type ConnStatus = 'connecting' | 'open' | 'reconnecting' | 'missing';     // 'missing': the room does not exist
export interface RoomConn {
  status: ConnStatus; view: View | null; lastError: RoomError | null;
  events: { seq: number; event: GameEvent }[];       // the events that arrived with the latest view
  send(intent: Intent): void; clearError(): void;
}
export function useRoom(code: string): RoomConn;     // opens the socket, says hello, reconnects with backoff (0.5 s doubling to 5 s), pings every HEARTBEAT_MS, reloads the page on { t: 'reload' }
export function createRoomConnection(code: string, deps?: { WebSocketImpl?: typeof WebSocket; token?: string; build?: string }): { subscribe(fn: () => void): () => void; get(): RoomConn; close(): void };
// src/client/i18n/index.ts
export type Lang = 'en' | 'zh';
export type MsgKey = keyof typeof import('./en').default;
export function I18nProvider(props: { children: React.ReactNode }): JSX.Element;
export function useI18n(): { lang: Lang; setLang(l: Lang): void; t(key: MsgKey, params?: Record<string, string | number>): string };
export function translate(lang: Lang, key: MsgKey, params?: Record<string, string | number>): string;   // "{name}" placeholders
// src/client/lib/route.ts
export type Route = { name: 'home' } | { name: 'room'; code: string };
export function parseRoute(pathname: string): Route;   // '/' → home; '/r/7kq4' → room '7KQ4'; anything else → home
export function roomPath(code: string): string;        // '/r/7KQ4'
// src/client/components/Stage.tsx
export function Stage(props: { children: React.ReactNode }): JSX.Element;
```

Decisions:

- **Language:** stored in localStorage `shengji.lang`; default `zh` when `navigator.language` starts with `zh`, else `en`. Dictionaries are flat objects of string templates. The tests require identical key sets and identical placeholder names in both. The error codes (`RoomError`) each have a message under the key `error.<code>`.
- **Stage:** every screen renders inside `Stage`, a container that keeps a logical canvas at least 667 × 320 and scales it to the viewport: `scale = clamp(min(vw / 667, vh / 320), 1, 1.6)`; the logical size is `vw / scale` × `vh / scale`. Screens lay out against the logical size with ordinary flex CSS. `RotatePrompt` covers the screen when the viewport is portrait and narrower than 600 px.
- **Design tokens** (`tokens.css`, taken from the mockups): `--bg:#0f1728; --panel:#17233a; --felt-a:#24385f; --felt-b:#182743; --text:#e9edf5; --muted:#93a0b8; --line:rgba(255,255,255,.14); --gold:#e7b84b; --gold-ink:#231a05; --gold-soft:#f0cf7c; --blue:#7fb4ff; --red-suit:#c8372d; --card:#fbf8f1; --card-trump:#fff3d1; --tractor:#2fc296; --up:#6fdc9f`. System font stack with `"PingFang SC"` for Chinese. Fonts are `rem`-free pixel sizes inside the scaled stage.
- **Home:** title 升级, language switch, name field (prefilled from `getSavedName`), **Create room** (POST `/api/rooms`, then go to `/r/CODE`), and a code field with **Join** (GET `/api/rooms/CODE` first; unknown code shows `error.no-room`).
- **Room:** uses `useRoom(code)`. `status 'missing'` → a "no such room" message with a link home. `view.you === null` → `JoinGate`: in the lobby a name field and **Join**; when `claimable` is non-empty, "Take your seat back" with one button per offline seat (`claim`); when neither applies, "This game has already started." Otherwise it renders the screen for `view.phase` (placeholders in this task; Tasks 17–20 fill them in).
- Every interactive element carries a stable `data-action` or `data-testid` attribute: `create-room`, `join-code`, `join-room`, `name-input`, `claim-<playerId>`, `lang-en`, `lang-zh`.
- Names and all other player-supplied text are rendered as React text nodes, never as HTML.

- [ ] **Step 1: Write the failing tests.**

```ts
// tests/client/i18n.test.ts
it('has the same keys and placeholders in both languages', () => { /* compare Object.keys(en) with Object.keys(zh); for each key compare the sorted {placeholder} names */ });
it('fills placeholders', () => { expect(translate('en', 'join.title', { code: '7KQ4' })).toContain('7KQ4'); });
it('has a message for every room error', () => { /* a hand-listed array of every RoomError literal; each has error.<code> in both dictionaries */ });
// tests/client/route.test.ts
it('parses routes', () => {
  expect(parseRoute('/')).toEqual({ name: 'home' });
  expect(parseRoute('/r/7kq4')).toEqual({ name: 'room', code: '7KQ4' });
  expect(parseRoute('/r/nope!')).toEqual({ name: 'home' });
  expect(roomPath('7KQ4')).toBe('/r/7KQ4');
});
// tests/client/connection.test.ts — with a fake WebSocket class passed through deps
it('says hello on open and exposes the view it is sent', () => {});
it('reconnects after a close and says hello again with the same token', () => {});   // use vi.useFakeTimers()
it('keeps the last view while reconnecting, and surfaces errors', () => {});
it('pings on the heartbeat interval', () => {});
```

- [ ] **Step 2: Run** `npx vitest run tests/client` → fails.
- [ ] **Step 3: Implement** the files above.
- [ ] **Step 4: Verify.** Tests pass; typecheck and build clean; with `npm run dev` running, opening `/` shows the home screen, **Create room** lands on `/r/CODE` with the join step, and the language switch changes every visible string.
- [ ] **Step 5: Commit** `feat(client): connection, language, home and join`.

---

### Task 17: Lobby

**Files:**
- Create: `src/client/screens/Lobby.tsx`, `src/client/styles/lobby.css`, `src/client/lib/reorder.ts`
- Modify: `src/client/screens/Room.tsx`, `src/client/i18n/en.ts`, `src/client/i18n/zh.ts`
- Test: `tests/client/reorder.test.ts`

**Interfaces:**
- Consumes: `View`, `useRoom`, `useI18n`, `Stage`.
- Produces: `Lobby(props: { conn: RoomConn })`; `moveItem<T>(list: readonly T[], from: number, to: number): T[]`.

Content (design §5.2, laid out sideways in two columns): left column — room code in large type, **Copy invite link** (copies `location.origin + roomPath(code)`, confirms briefly), the settings panel; right column — the seating list and **Start game**.

- Settings panel: **Decks** as a segmented control with `Auto` and each of `view.allowedDecks`; **Dealing speed** with the four presets; then live numbers from `view.math`: players, cards each, cards buried, friends called, points to take over. With fewer than 4 players the numbers are replaced by "Need at least 4 players". Only the host's controls are enabled; others see the same panel read-only.
- Seating list: seat number, name, a host badge, an offline mark, "(you)". For the host each row has up / down buttons and can be dragged (pointer events; no drag library) — both send `reorder` — and a remove button (`remove`). Non-hosts get a **Leave** button for themselves.
- **Start game** (`data-action="start"`) enabled for the host with 4 or more players; others see "Waiting for the host to start".
- `data-testid="lobby"`, `data-action="decks-auto"`, `decks-<n>`, `speed-<preset>`, `seat-up-<id>`, `seat-down-<id>`, `remove-<id>`, `leave`, `copy-link`.

- [ ] **Step 1: Write the failing test** for `moveItem` (moving first to last, last to first, same index, out-of-range indexes clamp).
- [ ] **Step 2: Run** → fails.
- [ ] **Step 3: Implement** the lobby.
- [ ] **Step 4: Verify.** Tests, typecheck, build pass. With `npm run dev` and two browser windows: both see each other join, the host reorders and the other window follows, settings change live, a name of 16 wide characters and a name containing `<b>` render as plain text without breaking the layout at 740 × 340.
- [ ] **Step 5: Commit** `feat(client): lobby`.

---

### Task 18: The table — seats, trick, hand, playing

**Files:**
- Create: `src/client/screens/Table.tsx`, `src/client/components/{TopBar,Seat,Seats,TrickArea,Hand,PlayingCard,HintLine,ActionRow,LevelsSheet,LastTrickSheet}.tsx`, `src/client/lib/{cardLabel,seatLayout,fanLayout,describePlay,hint,levels}.ts`, `src/client/styles/{table.css,cards.css}`, `src/client/debug.ts`
- Modify: `src/client/screens/Room.tsx`, i18n dictionaries
- Test: `tests/client/{seatLayout,fanLayout,describePlay,hint,cardLabel}.test.ts`

**Interfaces:**
- Consumes: `View`, `RoundView`, engine (`sortHand`, `maximalTractors`, `asSingleUnit`, `canonicalSplit`, `singleGroup`, `followRequirement`, `checkFollow`, `ctxOf`-equivalent built from the view, `botPlay`).
- Produces:

```ts
// src/client/lib/cardLabel.ts
export function rankLabel(rank: number): string;                       // 2..10, 'J', 'Q', 'K', 'A'
export function levelLabel(level: number): string;                     // same mapping, for levels
export function suitGlyph(suit: Suit): string;                         // ♠ ♥ ♣ ♦ each followed by U+FE0E
export function cardFace(kind: Kind): { rank: string; suit: Suit | null; joker: 'small' | 'big' | null; red: boolean };
// src/client/lib/seatLayout.ts
export interface SeatSpot { seat: number; x: number; y: number; side: 'top' | 'left' | 'right'; compact: boolean }
export function seatLayout(players: number, viewerSeat: number, width: number, height: number): SeatSpot[];   // the other seats, in play order starting after the viewer
// src/client/lib/fanLayout.ts
export function fanLayout(groupSizes: readonly number[], width: number, cardWidth: number): { step: number; gap: number; xs: number[] };
// src/client/lib/describePlay.ts
export type PlayKind = 'none' | 'single' | 'pair' | 'set' | 'tractor' | 'throw' | 'mixed';
export function describePlay(cards: readonly CardId[], ctx: Ctx): { kind: PlayKind; width: number; length: number };
// src/client/lib/hint.ts
export type Hint = { key: MsgKey; params?: Record<string, string | number> };
export function turnHint(view: View): Hint;                                         // what the viewer must do now (or whom everyone is waiting for)
export function selectionProblem(view: View, selected: readonly CardId[]): Hint | null;   // why the current selection cannot be played, or null when it can
export function viewCtx(round: RoundView): Ctx;                                     // level + (trump ?? standing declaration's trump ?? 'NT')
// src/client/debug.ts
export function installDebug(getConn: () => RoomConn): void;   // window.__shengji = { view(), suggest() }; suggest() returns { action, cards?, calls? } from the engine bot for the viewer's current move
```

Layout (copy sizes and colours from `docs/superpowers/specs/mockups/hand-ideas.html`, option C, and `round-flow.html`):

- `Table` is a column: `TopBar` (32 px), table area (flex), `ActionRow` (36 px: hint line + buttons), `Hand` (84 px).
- **TopBar:** room code; trump badge (`level` + suit glyph, "no trump", or the level alone before trump is fixed); the calls as pills (ordinal + card, then "waiting" or the friend's name; a pair call shows ×2); "Caught {caught} / {threshold}" with a bar; a button opening `LevelsSheet` (all players' levels); the language switch.
- **Seats:** `seatLayout` places the other players around the felt in play order with the viewer at the bottom. Up to 7 others: full chips as in the mockup (name, level, cards left, own points, 庄 badge, friend badge, turn outline, offline mark). 8 or more others: `compact` chips (name, level, a dot for dealer / friend / turn) in rows along the top and down the sides, with nothing overlapping at 740 × 340 for 15 others.
- **TrickArea:** each play next to its seat for full chips; for compact tables a labelled grid in the centre. Marks "led" and "winning". Shows "{points} pts in this trick". After the last play of a trick it shows `lastTrick` until the next lead arrives or 2.5 s pass. A failed throw shows a banner naming who tried, the cards, and who could beat it. A button opens `LastTrickSheet`.
- **Hand:** `sortHand` order; `fanLayout` positions (one row, 50 × 72 px cards, at most 26 px per card, shrinking as needed, a 7 px gap between groups). Trump cards use the trump tint. Tapping toggles selection (selected cards lift 10 px with a gold ring). `maximalTractors` gives the outlines: one box per tractor around its cards, in `--tractor`; when other cards sit between a tractor's sets the box is drawn per contiguous segment. Each card has `data-card-id`.
- **HintLine / ActionRow:** on the viewer's turn `turnHint`; with a selection that cannot be played, `selectionProblem`. The play button (`data-action="play"`) is enabled only when `selectionProblem` is null and it is the viewer's turn; its label comes from `describePlay` ("Play single / pair / three / tractor", "Throw"). When the selection is a throw the hint warns that a failed throw is forced down to its smallest beaten part. **Clear** empties the selection.
- Legality: leading → the selection must be non-empty and one group; following → `checkFollow(trick.units, hand, selected, ctx)`.
- Announcements driven by `conn.events`: friend revealed (toast with the name), throw failed, trick won. They never carry information the view lacks.
- `installDebug` is called when `import.meta.env.DEV` is true or the URL has `?debug=1`.

- [ ] **Step 1: Write the failing tests** for the pure helpers:

```ts
// seatLayout: for players 4..16 and width 740, height 180: returns players-1 spots, in play order after the viewer, all inside the box,
//             no two closer than 60 px (compact) / 92 px (full) horizontally when on the same row; compact === (players - 1 >= 8)
// fanLayout: fanLayout([9, 6, 6, 5], 736, 50) → step 26, last card's right edge <= 736; fanLayout([11, 7, 7, 8], 736, 50) (33 cards) → step < 26 and still fits;
//            xs are strictly increasing; consecutive groups are separated by step + gap
// describePlay (ctx level 7 trump S): '5H' single; '5H 5H' pair; '5H 5H 5H' set width 3; '8H 8H 6H 6H' tractor (2,2); 'AH KH' throw; 'AH AS' mixed; '' none
// hint: following a led pair with a pair in hand → key 'hint.owe' family; void → 'hint.any'; not the viewer's turn → 'hint.waiting' with the name
// cardLabel: rankLabel(11) 'J', levelLabel(14) 'A', cardFace(k('10H')) → { rank: '10', suit: 'H', red: true }
```

- [ ] **Step 2: Run** `npx vitest run tests/client` → fails.
- [ ] **Step 3: Implement** the helpers, components and screen.
- [ ] **Step 4: Verify.** Tests, typecheck, build pass. With `npm run dev`, four browser windows at 740 × 340 can reach the play phase only after Task 19, so for this task verify the playing layout through `window.__shengji` plus the integration bots: start `npm run dev`, run a small script (kept in `tests/integration/seed-room.ts`) that creates a room with three autoplaying bots and one free seat, join the free seat in a browser, and play several tricks by hand, including one illegal selection and one throw.
- [ ] **Step 5: Commit** `feat(client): table, hand and playing`.

---

### Task 19: Dealing, declaring, burying and calling

**Files:**
- Create: `src/client/components/{DeclareBar,DealCenter,BuryCenter,CallPanel,Countdown}.tsx`, `src/client/lib/{declareButtons,callOptions}.ts`, `src/client/styles/phases.css`
- Modify: `src/client/screens/Table.tsx`, i18n dictionaries
- Test: `tests/client/{declareButtons,callOptions}.test.ts`

**Interfaces:**
- Consumes: engine `declareOptions`, `checkCalls`, `pointsOf`, `tableMath`; Task 18 components.
- Produces:

```ts
// src/client/lib/declareButtons.ts
export interface DeclareButton { id: 'S' | 'H' | 'C' | 'D' | 'NT'; choices: { kind: Kind; count: number; cards: CardId[] }[] }   // choices strongest first; empty = disabled
export function declareButtons(round: RoundView, viewerSeat: number): DeclareButton[];   // always five, in the order S H C D NT
// src/client/lib/callOptions.ts
export function occurrenceOptions(together: number, decks: number): (number | 'last')[];   // 1..floor(decks/together), plus 'last' when together === 1
export function togetherOptions(decks: number): number[];                                   // 1..decks
export function callLabel(call: Call): { ordinalKey: MsgKey; ordinalParams?: Record<string, number> };
```

Behaviour (design §5.4–§5.6; mockups `dealing.png`, `burying.png`, `calling.png`):

- `declareOptions` returns kinds in `Kind` order (small jokers before big). `declareButtons` re-sorts each button's choices strongest first.
- **Dealing / declaring:** the hand grows as `round.hand` grows. `DealCenter` shows "Dealing {dealt} / {hand}". The top bar shows the standing declaration and who made it, or "no trump set yet". `DeclareBar` replaces the play buttons: five buttons from `declareButtons`. A button with one choice declares on tap (`declare` with that choice's `cards`); with several choices it opens a small popover listing them, strongest first ("×2", "×3", "small ×2", "big ×2"). A button is lit when it has any choice; that includes reinforcing the viewer's own standing declaration. In the `declaring` phase a `Countdown` to `declareEndsAt` and a **Pass** button (`data-action="pass"`) appear; a passed player sees "passed" until a new declaration clears it. Other players' seats show who has passed. Kitty cards turned up under rules §6.4 are shown in the centre.
- **Burying:** the dealer sees `round.hand` (which now includes the kitty) with the `kittyTaken` cards marked by a gold dot; the fan tightens or wraps to a second row so that 48 cards stay tappable. Tapping moves a card into one of `kittySize` slots in the centre (tap again to return it). Under the slots: "{n} of {K} chosen · {points} points buried" — computed locally, shown only to the dealer. **Bury** (`data-action="bury"`) is enabled at exactly `K`. Everyone else sees "{name} is burying".
- **Calling:** the dealer sees `CallPanel`: one card per call on the left, and on the right the picker for the selected call — rank row, suit row with the two jokers, "which copy" (`occurrenceOptions`), "played together" (`togetherOptions`), and a line "Everyone will see: …" including "dealer holds at least one / none" computed from the viewer's hand. Defaults: the aces of the plain suits, first copy, one card. **Confirm calls** (`data-action="call"`) is enabled when `checkCalls` passes. Everyone else sees "{name} is calling friends".

- [ ] **Step 1: Write the failing tests.**

```ts
// declareButtons, level 7, hand '7S 7S 7D SJ SJ BJ BJ 3H':
//   no standing declaration → S has choices [×2, ×1], D has [×1], H and C have none, NT has [big ×2, small ×2]
//   standing 7H ×1 by another seat → S [×2], D [], NT [big ×2, small ×2]
//   standing 7S ×1 by the viewer → S [×2] (reinforce), everything else []
//   round.phase 'playing' → all five empty
// occurrenceOptions(1, 3) → [1, 2, 3, 'last']; occurrenceOptions(2, 3) → [1]; togetherOptions(3) → [1, 2, 3]
```

- [ ] **Step 2: Run** → fails.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Verify.** Tests, typecheck, build pass. Using the seed-room script from Task 18 with the free seat made host and dealer in turn: declare during the deal, override, pass, bury (including trying to bury too few), call two friends in a 6-player room, all at 740 × 340 in both languages.
- [ ] **Step 5: Commit** `feat(client): dealing, declaring, burying and calling`.

---

### Task 20: Round end, game over and the finishing touches

**Files:**
- Create: `src/client/screens/{RoundEnd,GameOver}.tsx`, `src/client/components/{Toasts,OfflineBanner}.tsx`, `src/client/styles/summary.css`
- Modify: `src/client/screens/{Room,Table}.tsx`, i18n dictionaries

**Interfaces:**
- Consumes: `View.round.result`, `View.winners`, `View.notices`, `conn.events`.
- Produces: `RoundEnd(props: { conn: RoomConn })`, `GameOver(props: { conn: RoomConn })`.

- **RoundEnd** (mockup `round-end.png`; phase `roundEnd`): headline (the viewer's side holds / takes over, or loses, worded from the viewer's side); the arithmetic "caught in tricks {trickPoints}", "kitty {kittyPoints} × {multiplier} = {kittyBonus}" with a line saying who won the last trick, "total {attackerPoints} of {threshold}"; the buried cards face up; a table of every player with side (dealer 庄 / friend / other side), points, and level before → after (green when it rose); "Next round: {name} deals, playing level {level}". The host has **Next round** (`data-action="next-round"`) and the dealing-speed control; others see "Waiting for the host".
- **GameOver** (phase `gameOver`): the winner or winners by name, everyone's final levels, the last round's summary available below, and for the host **New game** (`data-action="new-game"`).
- **Toasts:** friend revealed, a seat claimed from a new device (from `view.notices`, shown once per `seq`), errors from `conn.lastError` (translated, auto-dismissed).
- **OfflineBanner:** shown while `conn.status` is `reconnecting`.
- While it is an offline player's move, the hint line says the table is waiting for them.

- [ ] **Step 1:** Add the i18n keys; the dictionary test from Task 16 must still pass.
- [ ] **Step 2: Implement.**
- [ ] **Step 3: Verify.** Tests, typecheck, build pass. Run a seed-room game to the end of a round and check the summary numbers against the view, in both languages, at 740 × 340.
- [ ] **Step 4: Commit** `feat(client): round end, game over, toasts`.

---

### Task 20b: Copies cannot be told apart, the dealer's buried cards, and review follow-ups

Added after an independent audit of the engine and views against `docs/rules.md` (no rule defects in the engine; one hidden-information leak in the views) and after the reviews of Tasks 18–20.

**Files:**
- Modify: `src/room/types.ts`, `src/room/view.ts`, `src/room/room.ts`, `src/client/components/{TrickArea,LastTrickSheet,LevelsSheet,BuryCenter,DealCenter,CallPanel,Toasts,ActionRow,TopBar}.tsx`, `src/client/screens/{Table,RoundEnd,GameOver}.tsx`, `src/client/lib/*.ts` as needed, i18n dictionaries, styles
- Create: `src/client/components/BuriedSheet.tsx`
- Test: `tests/room/view.test.ts`, `tests/room/room.test.ts`, `tests/client/*.test.ts` (the hand-built views in the client tests need the new fields)

**Interfaces (wire changes):**

```ts
// src/room/types.ts
export interface FailedThrowView { seat: number; attempted: Kind[]; forced: CardId[]; beatenBy: number }
//   attempted: the KINDS of every card of the attempt, in sortHand order. Never ids: the cards taken back are still in the leader's hand.
//   forced: the ids of the forced play (those cards were played; they are also the trick's first play).
export interface TrickView { /* as before, but */ failedThrow: FailedThrowView | null }
export interface RoundView {
  // as before, but:
  kittyRevealed: Kind[];   // the kinds turned up under rules 6.4, in the order turned. Never ids: those cards go into the dealer's hand.
  buried: CardId[];        // the dealer's own view from the moment they bury until the round ends: the cards they buried. [] for everyone else. (At the end, result.kitty shows them to everyone.)
  levels: number[];        // every player's level when the round began, in seat order
}
```

`viewCardIds(view)` returns every card id in the view: the hand, `kittyTaken`, `buried`, the plays and units of the current and previous trick, a failed throw's `forced`, and `result.kitty`.

**A. Copies cannot be told apart (rules §3 last paragraph, §13 last paragraph).** Card ids are stable for a whole round, so an id that everyone has seen on a card that is still in a hand lets everyone tell, later, whether that very copy was played. Two cases existed: the cards taken back after a failed throw, and kitty cards turned up under 6.4. Both now travel as kinds. (Declarations already do.)

The rule the views must satisfy, and the test must check, for every seat and for a viewer without a seat, at every step of whole bot-played rounds (4, 5, 6 and 8 players; several seeds; make sure the runs include at least one failed throw and one round where the kitty is turned up):

> every id in `viewCardIds(view)` is (a) in the viewer's own hand, or (b) in the dealer's own `kittyTaken` / `buried`, or (c) a card played to the current or the previous trick, or (d) in `result.kitty` once the round is done. No id of a card that is in another player's hand, or in the kitty before the end, ever appears.

Also port the two scenarios the audit wrote (`audit-tmp/visibility/visibility.test.ts`, the two "copy" tests: a failed throw `AH QH QH` whose `AH` is taken back and a later `AH` played from the same hand; a turned-up `3S` and a later `3S` led by the dealer): in each, two histories that differ only in hidden hands and in which copy is played must give every other seat views that are identical once each played id is replaced by its kind, and whose `failedThrow.attempted` / `kittyRevealed` are identical as sent.

**B. The dealer can look at what they buried (rules §5.3, §13).** `RoundView.buried` as above. In the client the dealer gets a small **Buried** button (`data-action="buried"`) during calling and play that opens `BuriedSheet`: the buried cards in hand order with their point total. Nobody else has the button. It must fit at 667 × 320 next to what is already there.

**C. Levels at the start of the round.** `RoundView.levels` lets `RoundEnd` and `GameOver` show every player's exact level before → after, including a player who passed A (their row shows the level they held and "passed A").

**D. Room hardening.**
- `applyIntent` refuses `declare` and `pass` with `'wrong-phase'` when `state.declareEndsAt !== null && env.now >= state.declareEndsAt` (the Durable Object already runs `tick` first; this makes the pure function safe on its own). Test: a declaration and a pass sent at and after the deadline, with no tick first, change nothing.
- Tests that `start` and `nextRound` deal from `env.rng`: the same rng sequence gives the same deal, two different sequences give different deals, and two consecutive rounds of one game do not deal the same hands.

**E. Follow-ups from the reviews of Tasks 18–20.**
1. Every declaration of the round stays visible (rules §13): `LevelsSheet` lists them all in order (who, which card, how many), the standing one marked, plus the turned-up kitty cards when 6.4 applied.
2. The dealer's calling hint describes the call that is selected: a first single ("the first other player to play it"), an nth single, "last", and copies played together (only when played together in one play). The current text is only right for the first case.
3. The call picker's suit buttons take their accessible names from the dictionaries, not from the letters `S H C D`.
4. Claim notices: a device with no stored notice seq for the room announces nothing the first time (it starts from the newest seq), so the claiming device is not told "your seat was taken" and a new player is not shown claims from before they arrived. A device that was in the room before still learns of a claim made while it was away.
5. Announcements say "You" for the viewer in every kind (friend revealed, throw failed, trick won), as the declaration ones already do.
6. `LastTrickSheet` tints trump cards like the hand and the trick area do.

- [ ] **Step 1: Write the failing tests** for A (the invariant and the two ported scenarios), B (`buried` is the dealer's alone, present from calling to the end, never in another seat's view), C, D and the pure parts of E (hint wording, toasts for a first-time device).
- [ ] **Step 2: Run** → they fail.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Verify.** `npm test`, `npm run typecheck`, `npm run build`, `npm run test:integration` pass. In the browser at 740 × 340 (dev server on port 5188 with `--bypass-lock`, seed-room bots): a failed throw's banner and the last-trick sheet still read correctly; the kitty turn-up shows; the dealer opens the Buried sheet during play; the round-end table shows before → after.
- [ ] **Step 5: Commit** `fix(room): copies cannot be told apart; feat: dealer can review buried cards`.

---

### Task 20c: Keep the audit's probe tests

The audit left about 900 probe tests under `audit-tmp/` (untracked, run with `vitest.audit.config.ts`), one folder per slice of the rules: `table-cards-levels`, `round-flow`, `declarations`, `order-shapes`, `throws`, `follow-single-lead`, `follow-throw-lead`, `trick-winner`, `friends`, `scoring-end`, `visibility`, `house-rules` (the organiser's own examples, one test each), `gap-0`, and `critic/probes`. They are worth keeping.

**Files:**
- Create: `tests/audit/<slice>.test.ts` for each slice (moved from `audit-tmp/<slice>/<slice>.test.ts`), `tests/audit/README.md` (three lines: what these are, that each test is named with the rules section it checks, and that `house-rules.test.ts` holds the organiser's examples)
- Delete when done: `audit-tmp/`, `vitest.audit.config.ts`

Rules for the move:
- Every moved file passes under `npm test` and `npm run typecheck` (the tests project has `noUnusedLocals`, `noUnusedParameters`, `verbatimModuleSyntax`, `erasableSyntaxOnly`). Fix imports and types; do not weaken an assertion to get there.
- Drop anything that patches or mutates source files (the gap probes ran "mutants" through an environment variable): keep only tests that check the real code. Drop the `audit-tmp/verify-*` folders.
- The audit left a few tests failing on purpose. Settle each one by `docs/rules.md` as it now reads (it was clarified after the audit):
  - `house-rules`: "everyone in the winning side goes up (attackers win with exactly 40 points per deck)" → rules 11.3 and section 14 item 17: the attackers take over the deal and gain no level. Rewrite the test to assert that.
  - `throws` and `visibility`: a failed throw "still on record two tricks later" → rules 9.2 / 13: it is shown with its trick (current or previous) and then goes. Rewrite to assert that.
  - `visibility`: the two copy-identity tests and "the dealer's fresh view during play still shows what it buried" → Task 20b changed the views (`failedThrow.attempted` and `kittyRevealed` are kinds; `RoundView.buried` is the dealer's). Rewrite against the new wire types so they assert the rule in Task 20b part A and part B; if Task 20b already ported the same scenario into `tests/room/view.test.ts`, keep one copy.
- Keep the total run time of `npm test` reasonable: if one moved file takes more than about 20 s, trim repeated random loops rather than assertions.

- [ ] **Step 1:** Move, fix, settle. **Step 2:** `npm test` and `npm run typecheck` pass; report the test count before and after. **Step 3: Commit** `test: keep the rules audit's probes`.

---

### Task 20d: Simulations that throw

The whole-game simulations (Task 12) rarely reach a throw that stands at a big table, so following and trumping a standing throw, and splits other than the canonical one, get little end-to-end coverage.

**Files:**
- Create: `tests/sim/throw-bot.ts`, `tests/sim/throws.test.ts`
- Modify: `tests/sim/invariants.ts` (only to add checks)

- `throw-bot.ts`: a player for simulations that, when leading, prefers a multi-unit lead whenever it holds two or more units in one group: sometimes one that must stand (every unit unbeaten, checked against the other hands, which a simulation may read), sometimes a risky one. Following and everything else as the engine bot. It takes its randomness as a parameter.
- `throws.test.ts`: whole rounds with every seat played by the throw bot, for `(N, D)` in `(4,2) (5,3) (6,3) (8,4) (10,5) (12,6) (16,8)`, several seeds each, all Task 12 invariants on. The test counts, across its runs, and asserts each is greater than zero: throws that stood; throws that failed; standing throws followed by a player who owed structure (a pair or more); standing throws trumped by a matching trump play that won; standing throws whose split is not the canonical one; tricks won by a later equal-or-higher trump over an earlier trump. If a counter stays at zero, steer the bot or the dealt hands (stacked decks are fine) until it is exercised; do not delete the counter.
- `invariants.ts` additions: (1) when a throw fails, the forced unit equals an independently computed reference: among the canonical split's beaten units, fewest cards, then lowest top, then suit order ♠ ♥ ♣ ♦ decided from the highest position down (rules 8.1, 9.2); (2) the no-mutation check also snapshots the `cards` and `calls` arrays passed to `play`, `bury`, `declare` and `call`; (3) record the slowest `followRequirement` and `resolveLead` call of each run and fail the run if one exceeds 1 s.
- A finding in `src/engine` is not fixed here: leave the failing test, and report it with the seed and the hands.

- [ ] **Step 1:** Write the bot and tests. **Step 2:** `npx vitest run tests/sim` passes (or reports an engine defect). **Step 3:** `npm test`, `npm run typecheck`. **Step 4: Commit** `test(sim): simulations that throw`.

---

### Task 21: Browser test, README and final checks

**Files:**
- Create: `playwright.config.ts`, `tests/e2e/round.spec.ts`, `tests/e2e/helpers.ts`, `README.md`
- Modify: `package.json`

**Interfaces:**
- Consumes: the `data-action`, `data-testid` and `data-card-id` attributes from Tasks 16–20; `window.__shengji` from Task 18.

- `playwright.config.ts`: Chromium only, viewport 740 × 340, one worker. `webServer` runs its own dev server on port 5198 (`npx vite dev --port 5198 --strictPort --bypass-lock`; the flag is needed because Vite 8 refuses a second dev server for the same project), so the browser tests never depend on, or disturb, a developer's `npm run dev` on 5173 or the integration tests on 5199.
- Known console noise: opening an unknown room logs two errors no page code can suppress (the failed WebSocket handshake and the 404 room check). The "no console error" assertion applies to the full-round test, which never visits an unknown room.
- In the lobby, removing a player takes two clicks on the same `remove-<id>` button (the first arms it).
- `tests/e2e/helpers.ts`: `act(page)` reads `window.__shengji.suggest()` and performs it **through the interface**: clicks the `data-card-id` elements and then the matching `data-action` button (declare, pass, bury, call, play). It never sends intents directly.

- [ ] **Step 1: Write the browser tests.**

```ts
test('four players play a full round through the interface', async ({ browser }) => {
  // four contexts; the first creates a room and reads the code; the others open /r/CODE and join; all four reach the lobby
  // the host picks the fast speed and starts; loop: for each page, if it is that page's move, act(page); until all four show the round-end screen
  // assert: the four pages show the same total, the same level changes, and the same next dealer; no page logged a console error
});
test('the interface works in Chinese', async ({ page }) => { /* switch language on the home page; create a room; assert Chinese lobby text; reload keeps the language */ });
test('nothing scrolls at the phone size during play', async ({ browser }) => { /* at each phase: document.scrollingElement.scrollHeight <= innerHeight, same for width */ });
test('a player who reloads mid-trick is back in their seat', async ({ browser }) => {});
```

  Each test saves screenshots of every phase to `test-results/screens/` (`lobby`, `dealing`, `declaring`, `burying`, `calling`, `playing`, `round-end`, in `en` and `zh`).

- [ ] **Step 2: Add `tests/e2e/big-tables.spec.ts`.** Using the seed-room script from Task 18 it sets up (a) a 5-player, 3-deck room (hands of 31) and (b) a 13-player, 6-deck room with the browser's seat as dealer (a 48-card burying hand). For each: screenshot the dealing, burying and playing phases; assert nothing scrolls, every `data-card-id` element has at least 12 px of its width visible and not covered by the next card, and no two seat chips overlap.
- [ ] **Step 3: Run** `npm run test:e2e` → fix whatever fails, in the task that owns the code.
- [ ] **Step 4: Write `README.md`:** what this is; `nvm use` and `npm install`; `npm run dev`; the test commands; how to deploy (`npx wrangler login`, `npm run deploy`, then the custom-domain steps from the research note §7); where the rules live.
- [ ] **Step 5: Full check.** `npm test`, `npm run typecheck`, `npm run build`, `npm run test:integration`, `npm run test:e2e` all pass.
- [ ] **Step 6: Commit** `test: browser tests; docs: README`.

---

## After the final review

Six reviewers went over the finished product (server, room, client, wording, deployment, tests and documents), and a skeptic re-checked each finding. Nothing was a blocker. The confirmed findings are fixed by Tasks 22a–22c; the documents (rules clarifications, README, design) are corrected by the orchestrator.

### Task 22a: Server limits

A stranger who knows only the public address must not be able to use up the free plan's daily quotas, or grow a room without bound, through one connection (final review: server-1, deploy-1, room-1). Nothing here changes how the game plays.

**Files:**
- Create: `src/worker/limits.ts`, `tests/worker/limits.test.ts`
- Modify: `src/room/presets.ts`, `src/room/room.ts`, `src/room/index.ts`, `src/worker/room-do.ts`, `src/worker/index.ts`
- Test: `tests/room/room.test.ts`, `tests/worker/index.test.ts`, `tests/integration/game.test.ts`

**Interfaces:**
- Consumes: `applyIntent`, `tick`, `nextWake`, `ROOM_TTL_MS` (Task 13); the Durable Object shell and the Worker routes (Task 15); `tests/worker/index.test.ts` (the fake ROOMS namespace) and `tests/audit/gap-0.test.ts` (a fake runtime around `room-do.ts`).
- Produces:

```ts
// src/room/presets.ts
export const SEAT_TOKENS_MAX = 8;               // devices remembered per seat: the first, and the newest seven
export const EMPTY_ROOM_TTL_MS = 60 * 60_000;   // a room nobody sits in is kept for an hour

// src/room/room.ts (also exported from src/room/index.ts)
// When the room may be deleted: lastActiveAt + ROOM_TTL_MS, or lastActiveAt + EMPTY_ROOM_TTL_MS while it has no players.
export function expiresAt(state: RoomState): number;

// src/worker/limits.ts — pure: no imports from cloudflare:workers, no Date.now(); time is passed in.
export const SOCKET_BURST = 30;            // frames a socket may send at once
export const SOCKET_REFILL_PER_S = 10;     // and per second after that
export const FRAMES_BEFORE_HELLO = 5;      // frames a socket may send before an accepted hello
export const MAX_SOCKETS = 64;             // open sockets per room
export const CREATE_LIMIT = 6;             // rooms one address may create per CREATE_WINDOW_MS
export const CREATE_WINDOW_MS = 60_000;
export const ALARM_SLACK_MS = 24 * 60 * 60_000;

export interface Bucket { tokens: number; at: number }
// Takes one token from the bucket after refilling it for the time since `bucket.at`
// (never above SOCKET_BURST). A missing bucket starts full. `ok` is false when it was empty.
export function takeToken(bucket: Bucket | undefined, now: number): { ok: boolean; bucket: Bucket };

// Rooms created per key (an address) in this isolate's memory. Approximate by nature:
// another isolate counts on its own. It forgets keys whose window has passed, and never
// holds more than CREATE_KEYS_MAX (10_000) keys.
export class CreateLimiter { allow(key: string, now: number): boolean }

// The time to set the alarm to, or null to leave it as it is.
// `wake` (a deal tick or the window's deadline) always wins: set it unless the alarm is already there.
// Otherwise the alarm only has to fire by `expiry`: leave an alarm that is set at or before `expiry`
// and no more than ALARM_SLACK_MS before it (it fires a little early and is set again then).
export function alarmToSet(current: number | null, wake: number | null, expiry: number): number | null;
```

Behaviour:
- **Claims** (`src/room/room.ts`, `claim`): a seat keeps at most `SEAT_TOKENS_MAX` tokens. When a claim would add one more, the seat's first token stays (the original device can always come back, design 7.1) with the newest `SEAT_TOKENS_MAX − 1`; the ones in between are dropped. A dropped device is simply unseated and can claim again.
- **Empty rooms**: a room with no players expires `EMPTY_ROOM_TTL_MS` after its last change; `room-do.ts` uses `expiresAt(state)` wherever it used `lastActiveAt + ROOM_TTL_MS` for a loaded room.
- **The alarm** (`room-do.ts` `schedule()`): `alarmToSet(current, nextWake(state), expiresAt(state))`. During play this stops the expiry alarm being rewritten on every move (one storage row per move instead of two). `alarm()` already re-arms through `schedule()` when it fires before the expiry.
- **Per-socket budget** (`room-do.ts` `webSocketMessage`), before the room is loaded: a `WeakMap<WebSocket, Bucket>` in memory (losing it when the object hibernates is harmless: a hibernating room's sockets were quiet). When `takeToken` says no, `ws.close(1008, 'too many messages')` and return. A socket that has not had a hello accepted (its attachment's token is null) may send `FRAMES_BEFORE_HELLO` frames, counted in memory the same way; the next one closes it with 1008.
- **Sockets per room** (`room-do.ts` `fetch`): close dead sockets first, then refuse the upgrade with 429 when `MAX_SOCKETS` sockets are already open.
- **Room creation** (`src/worker/index.ts`): one module-level `CreateLimiter`, keyed by the `CF-Connecting-IP` header (`'unknown'` without one). Over the limit: `429 { "error": "rate-limited" }` with `Retry-After: 60`, and no room object is asked. Requests whose URL hostname is `localhost`, `127.0.0.1` or `[::1]` are never limited (local development and the test servers create rooms in bursts; in production the hostname is the owner's domain).

- [ ] **Step 1: Tests first.** `tests/worker/limits.test.ts`: `takeToken` (a new bucket allows `SOCKET_BURST` frames at one instant and refuses the next; one second later it allows `SOCKET_REFILL_PER_S` more; it never holds more than the burst; time going backwards refills nothing); `CreateLimiter` (the seventh creation in a minute is refused, the first of the next window is allowed, keys are counted apart, it never holds more than its cap of keys); `alarmToSet` (a wake time is set unless already there; with no wake: no alarm → expiry; alarm later than expiry → expiry; alarm at or up to a day before expiry → null; alarm more than a day before → expiry). `tests/room/room.test.ts`: twenty rounds of `hello` with a fresh token then `claim` of the same offline seat leave exactly `SEAT_TOKENS_MAX` tokens, the first of them the seat's original token and the last the newest; the original token still maps to the seat; the state is no longer after claim 20 than after claim 8; `expiresAt` for an empty room, a lobby with a player, a started game. `tests/worker/index.test.ts`: the seventh `POST /api/rooms` in a minute from one `CF-Connecting-IP` is 429 and asks no room object; another address is still served; `http://localhost:5199/api/rooms` is never limited. `tests/integration/game.test.ts`: sixty frames sent at once on one socket end with close code 1008; six frames before any hello end with 1008 (three still get their `bad-message` answers first, as the existing test expects); the sixty-fifth socket to one room is refused while sixty-four are open; a room nobody joined answers 404 after its hour only if the test can move the clock (otherwise cover this in `tests/audit/gap-0.test.ts`'s fake runtime or a new `tests/worker/room-do.test.ts` built the same way); two moves a second apart in the playing phase set the alarm once.
- [ ] **Step 2: Run them and watch them fail for the right reason.**
- [ ] **Step 3: Implement.** Existing tests that assert the old rule exactly (the alarm equal to `lastActiveAt + ROOM_TTL_MS` after every change) are corrected to the new rule; say which under "concerns".
- [ ] **Step 4:** `npm test`, `npm run typecheck`, `npm run build`, `npm run test:integration` pass.

### Task 22b: Client robustness

Small faults a group would meet in normal play (final review: server-2, server-3, client-1, client-2, client-3, client-5).

**Files:**
- Modify: `src/client/net/connection.ts`, `src/client/screens/JoinGate.tsx`, `src/client/components/LevelsSheet.tsx` (`SheetFrame`), `src/client/styles/base.css`
- Test: `tests/client/connection.test.ts`, `tests/client/screens.test.ts` (or the file that already tests JoinGate), `tests/e2e/round.spec.ts`

**Interfaces:**
- Consumes: `createRoomConnection` and its fake-socket tests (Task 16); `SheetFrame` (Task 18; it also frames the last-trick and Buried sheets); the Lobby's send-once guard (`sentAt === view.seq && lastError === null`, reset when the connection is not open).
- Produces: no new exports other than the two constants below.

```ts
// src/client/net/connection.ts
export const CONNECT_TIMEOUT_MS = 10_000;   // a socket that has not opened by then is given up
export const CONNECTING_STALE_MS = 3_000;   // on waking, a socket still connecting after this is replaced
```

Behaviour:
1. **A view from another build reloads the page.** In `receive()`, a view whose `build` differs from this client's build calls `reload()` (the existing 10-second guard applies) and is not applied. A room that picks up new code keeps its hibernating sockets, so the hello check alone never fires for them.
2. **A visitor without a seat keeps asking.** In `heartbeat()`, when the latest view has `you === null`, send a `hello` (the same JSON as on open) instead of `ping`. A hello makes the room work out again who is online, so a seat whose device went silent is offered to this device once it counts as offline, without anyone else having to act.
3. **An error belongs to the moment it refused.** Key a view by `phase : roundNumber : round phase : seated or not`. `send()` remembers the key of the view it was sent under. An error that arrives when the current view's key already differs from that is dropped. Otherwise it is kept with its key, and a later view with another key clears it. Views with the same key keep it (the existing rule: a new view does not hide an error nobody has seen).
4. **A socket stuck in its handshake is given up.** A socket not open `CONNECT_TIMEOUT_MS` after `connect()` is discarded and goes the way of a dropped one (backoff, the room check). `wake()` also replaces a socket that has been connecting for more than `CONNECTING_STALE_MS`.
5. **Join and claim send once.** `JoinGate`'s Join button, its name field's Enter, and each claim button are off from the tap until an answer comes (a new view or an error), like the Lobby's Start.
6. **A long press selects nothing.** `.stage` gets `-webkit-user-select: none; user-select: none; -webkit-touch-callout: none;`; inputs and textareas inside it, and the lobby's room code, stay selectable.
7. **Sheets keep and return keyboard focus.** `SheetFrame` remembers the element that had focus when it opened and focuses it again when it closes; Tab and Shift+Tab stay inside the sheet. Do not use `<dialog>.showModal()`: the top layer escapes the stage's scale transform.

- [ ] **Step 1: Tests first.** `tests/client/connection.test.ts` (fake socket, fake timers): a view from build `b43` on a `b42` client reloads the page and is not applied; after a view with `you: null` the heartbeat sends a hello, with a seat it sends `ping`; declaring view → send pass → burying view → error `wrong-phase`: `lastError` stays null; declaring view → send pass → error → burying view: cleared; unseated view → two joins → seated view → error `already-seated`: null; an error followed by a view of the same phase is kept; a socket that never opens is closed after `CONNECT_TIMEOUT_MS` and another is tried; waking with a socket connecting for longer than `CONNECTING_STALE_MS` replaces it, a younger one is left alone. JoinGate: a second tap on Join before any answer sends nothing; after an error the button works again. `tests/e2e/round.spec.ts`: opening the levels sheet from the keyboard, Tab and Shift+Tab stay inside the dialog and Close returns focus to the levels button; computed `user-select` is `none` on a seat name, the hint line and the top bar and not `none` on the name field, and the name field still takes typing.
- [ ] **Step 2: Run them and watch them fail for the right reason.**
- [ ] **Step 3: Implement.**
- [ ] **Step 4:** `npm test`, `npm run typecheck`, `npm run build`, `npm run test:e2e` pass.

### Task 22c: Wording

Text that reads wrongly or could mislead (final review: copy-1, 2, 3, 4, 5, 7, 11). Every key stays in both dictionaries with identical placeholders.

**Files:**
- Modify: `src/client/i18n/en.ts`, `src/client/i18n/zh.ts`, `src/client/lib/cardLabel.ts`, `src/client/lib/callOptions.ts`, `src/client/components/TopBar.tsx`, `src/client/components/Toasts.tsx`, `src/client/components/CallPanel.tsx`
- Test: `tests/client/cardLabel.test.ts`, `tests/client/callOptions.test.ts`, `tests/client/hint.test.ts`, `tests/client/summary.test.ts`, `tests/client/toasts.test.ts`, `tests/client/phases.test.ts`, `tests/client/i18n.test.ts`

**Interfaces:**
- Produces:

```ts
// src/client/lib/cardLabel.ts
// Which one of a call's card is meant, in the unit the call counts (rules 10.1–10.2):
// single cards for together = 1, pairs for 2, sets for 3 or more.
export function callOrdinal(occurrence: number | 'last', together?: number): { key: MsgKey; params?: Record<string, number> };
```

  `together` defaults to 1 and keeps today's keys. With 2: `call.firstPair`, `call.secondPair`, `call.thirdPair`, `call.nthPair`, `call.lastPair`. With 3 or more: `call.firstSet`, `call.secondSet`, `call.thirdSet`, `call.nthSet`, `call.lastSet`. Every caller that names a call passes the call's `together`: the top bar's pill and the levels sheet (`TopBar.tsx`), the friend toast (`Toasts.tsx`), the call list, its small chips and the "everyone will see" line (`CallPanel.tsx`), and `callLabel` and `callHint` (`callOptions.ts`). The picker's "which copy" buttons (`copyLabel`, the `pick.*` keys) are unchanged.

New and changed text:

| Key | English | Chinese |
|---|---|---|
| `call.firstPair` / `secondPair` / `thirdPair` / `nthPair` / `lastPair` | `1st` / `2nd` / `3rd` / `{n}th` / `Last` | `第1对` / `第2对` / `第3对` / `第{n}对` / `最后一对` |
| `call.firstSet` / `secondSet` / `thirdSet` / `nthSet` / `lastSet` | `1st` / `2nd` / `3rd` / `{n}th` / `Last` | `第1组` / `第2组` / `第3组` / `第{n}组` / `最后一组` |
| `call.which` | unchanged | `第几个` |
| `call.hint.together` | unchanged | `你自己的牌不算。谁在一手牌里一起出了{ordinal}{card}（{count} 张），谁就成为你的朋友。` |
| `call.confirm` | unchanged | `确认叫朋友` |
| `problem.tooMany` | `{n} too many: play {count}, as many as were led.` | unchanged |
| `problem.tooFew` | `Choose {n} more: play {count}, as many as were led.` | unchanged |
| `problem.follow` | `You still have {group}, so you must play {group}. Level cards and jokers are trump.` | `你还有{group}，必须出{group}。级牌和王都是主牌。` |
| `problem.mixed` | `A lead must be all one suit, or all trump. Level cards and jokers are trump.` | `先出的牌必须全是同一门，或者全是主牌。级牌和王都是主牌。` |
| `declare.none` | `Nobody has declared yet` | unchanged |
| `toast.trumpFlipped` | `Nobody declared, so the kitty sets the trump: {trump}. {name} deals.` | unchanged |
| `toast.trumpFlippedYou` | `Nobody declared, so the kitty sets the trump: {trump}. You deal.` | unchanged |
| `levels.trumpFlipped` | `Trump from the kitty: {trump} ({cards})` | unchanged |
| `over.youShare` | `You share the win with {names}!` | `你赢了！一起赢的还有{names}。` |
| `trick.led` | unchanged | `首家` |
| `trick.ledWinning` | unchanged | `首家 · 最大` |
| `hint.lead` | unchanged | `轮到你先出牌。出一手牌；同一门（或全是主牌）的几手一起出就是甩牌。` |

  Where the English column says "unchanged" but the current English of `problem.follow`, `problem.mixed` or the trump lines differs in its placeholders from what is written here, keep the placeholders the code fills and say so under "concerns".

- [ ] **Step 1: Tests first.** `callOrdinal(1, 2)` is `call.firstPair`, `callOrdinal('last', 3)` is `call.lastSet`, `callOrdinal(4, 2)` is `call.nthPair` with `n: 4`, `callOrdinal(2)` is still `call.second`; in Chinese a second-pair call of A♥ reads `第2对` on the pill, in the friend toast, on its chip and in the dealer's hint, and nowhere `第2张`; a single led with two cards chosen reads `1 too many: play 1, as many as were led.`; the viewer and two others winning reads `You share the win with Bo and Cy!` / `你赢了！一起赢的还有Bo和Cy。`; the dictionaries keep identical keys and placeholders.
- [ ] **Step 2: Run them and watch them fail for the right reason.**
- [ ] **Step 3: Implement.**
- [ ] **Step 4:** `npm test` and `npm run typecheck` pass. Do not start a server: other tasks are using the test ports.

### What Tasks 22a–22c left as built

Where the code differs from the text above, the code is right:

- **A visitor without a seat asks for five minutes, not for ever** (22b,
  behaviour 2). A hello wakes the room's object and a ping does not, so a tab
  left open at the join step would have kept a room awake around the clock.
  The heartbeat is a hello for `UNSEATED_HELLO_MS` (5 minutes) after the
  socket opens, the page wakes or the seat is lost, and a ping after that.
- **`problem.playAll` carries the same reminder** as `problem.follow`:
  "Level cards and jokers are trump." / 「级牌和王都是主牌。」
- **The frame budget keeps the numbers above.** At ten frames a second one
  socket can still write more rows in a day than a free plan allows. A lower
  rate would start to cut off a host tapping quickly or a scripted player, and
  a new socket starts with a full budget anyway, so the budget stops accidents
  and careless floods, not a determined visitor. The README's "Strangers" says
  what happens then.
- **Sockets that never say hello count toward the 64 a room holds.** Somebody
  who has the room code can fill a room. The code is the room's only secret by
  design (the same person could take an offline seat), so this is left alone.
- Extra tests: the levels sheet at sixteen players and seven calls scrolls at
  667 × 320, and `tests/e2e/big-tables.spec.ts` takes the Tab round across
  Close and its body there.

### After the build: 底牌 in English

The organiser chose "bottom cards" for 底牌 on screen. Every English string
that said "kitty" now says "bottom cards" (so `toast.trumpFlipped` reads
"Nobody declared, so the bottom cards set the trump: …"), and
`tests/client/i18n.test.ts` fails if any English text says "kitty" again. The
message keys, the code and `docs/rules.md` keep the word "kitty".

The longer phrase did not fit a toast's 420 px, so over the top bar a toast
may now be as wide as its row (`.toast-layer.on-bar .toast`). The phone-size
browser test checks that the longest announcements, with sixteen-letter
names, show whole; the failed-throw one was already being cut before this.
