// A room to try the table by hand: it creates a room on a running dev server,
// seats scripted players (tests/integration/bot-client.ts) and leaves one seat
// for you to take in a browser. Once you have joined it moves you to the seat
// you asked for, starts the game and lets the bots play (declare, pass, bury,
// call, play) whenever it is their move; the host bot starts each next round.
//
//   npm run dev        (or: npx vite dev --port 5188 --strictPort --bypass-lock)
//   node tests/integration/seed-room.ts [options]
//
//   --base URL        the dev server (default http://localhost:5173)
//   --players N       players including you, 4–16 (default 4)
//   --decks N|auto    decks (default auto)
//   --speed S         fast | normal | slow | verySlow (default fast)
//   --seat N          your seat, 1-based (default the last; seat 1 with --dealer you)
//   --host you        you join first and are the host: you press Start
//   --dealer you      you deal the first round: you sit in seat 1 and the bots
//                     neither declare nor pass until the trump is fixed, so the
//                     window closes on its timer (or when you declare) and the
//                     first round's dealer is you (rules 5.1)
//   --no-next         do not start the next round automatically
//
// Node runs this TypeScript file directly (type stripping); the hook below
// lets it import the project's extensionless module paths. Stop with Ctrl-C.
//
// Without --dealer you, a bot that declares in the first round deals.

import { registerHooks } from 'node:module';
import { randomUUID } from 'node:crypto';
import { parseArgs } from 'node:util';
import type { Intent, Speed, View } from '../../src/room/types';

registerHooks({
  resolve(specifier, context, nextResolve) {
    try {
      return nextResolve(specifier, context);
    } catch (error) {
      if (specifier.startsWith('.') && !/\.[cm]?[jt]sx?$/.test(specifier)) return nextResolve(`${specifier}.ts`, context);
      throw error;
    }
  },
});
// The bots say hello with the build id `vite dev` gives the Worker.
(globalThis as Record<string, unknown>).__BUILD_ID__ = 'dev';

const { BotClient } = await import('./bot-client.ts');
type Bot = InstanceType<typeof BotClient>;

const NAMES = ['Ann', 'Bo', 'Cy', 'Di', 'Ed', 'Flo', 'Gus', 'Hal', 'Ivy', 'Jo', 'Kai', 'Lu', 'Max', 'Ned', 'Oz'];
const SPEEDS: readonly Speed[] = ['fast', 'normal', 'slow', 'verySlow'];
const NEXT_ROUND_MS = 4000;

const { values } = parseArgs({
  options: {
    base: { type: 'string', default: 'http://localhost:5173' },
    players: { type: 'string', default: '4' },
    decks: { type: 'string', default: 'auto' },
    speed: { type: 'string', default: 'fast' },
    seat: { type: 'string' },
    host: { type: 'string', default: 'bot' },
    dealer: { type: 'string', default: 'any' },
    'no-next': { type: 'boolean', default: false },
  },
});

function fail(message: string): never {
  console.error(message);
  process.exit(1);
}

const base = values.base.replace(/\/+$/, '');
const players = Number(values.players);
if (!Number.isInteger(players) || players < 4 || players > 16) fail('--players must be 4 to 16');
const decks: 'auto' | number = values.decks === 'auto' ? 'auto' : Number(values.decks);
if (decks !== 'auto' && !Number.isInteger(decks)) fail('--decks must be a number or auto');
const speed = values.speed as Speed;
if (!SPEEDS.includes(speed)) fail(`--speed must be one of ${SPEEDS.join(', ')}`);
const youDeal = values.dealer === 'you';
const seat = values.seat === undefined ? (youDeal ? 0 : players - 1) : Number(values.seat) - 1;
if (!Number.isInteger(seat) || seat < 0 || seat >= players) fail(`--seat must be 1 to ${players}`);
if (youDeal && seat !== 0) fail('--dealer you needs seat 1');
const humanHost = values.host === 'you';

const res = await fetch(`${base}/api/rooms`, { method: 'POST' }).catch(() => fail(`no server at ${base}`));
if (res.status !== 201) fail(`creating a room failed: HTTP ${res.status}`);
const { code } = (await res.json()) as { code: string };
const link = `${base}/r/${code}`;

const bots: Bot[] = [];
function shutdown(): void {
  for (const b of bots) {
    b.stopAutoplay();
    b.close();
  }
  process.exit(0);
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

async function seatBot(name: string, index: number): Promise<Bot> {
  const bot = new BotClient(base, code, `seed-${randomUUID()}`, 1000 + index);
  bots.push(bot);
  await bot.connect();
  bot.send({ t: 'join', name });
  await bot.waitFor((v) => v.you !== null);
  return bot;
}

const youJoined = (v: View) => v.players.some((p) => !NAMES.includes(p.name));

if (humanHost) {
  console.log(`Room ${code}: join first (you will be the host): ${link}`);
  const watcher = new BotClient(base, code, `seed-${randomUUID()}`, 999);
  await watcher.connect();
  await watcher.waitFor(youJoined, 10 * 60_000);
  watcher.close();
}
for (let i = 0; i < players - 1; i++) await seatBot(NAMES[i], i);
const host = bots[0];

if (!humanHost) {
  console.log(`Room ${code}: ${players - 1} bots are seated. Join the last seat here: ${link}`);
  const joined = await host.waitFor(youJoined, 10 * 60_000);
  const you = joined.players.find((p) => !NAMES.includes(p.name))!;
  const order = joined.players.map((p) => p.id).filter((id) => id !== you.id);
  order.splice(seat, 0, you.id);
  host.send({ t: 'reorder', order });
  host.send({ t: 'settings', speed, decks });
  await host.waitFor((v) => v.players[seat]?.id === you.id && v.settings.speed === speed);
  host.send({ t: 'start' });
  console.log(`${you.name} sits in seat ${seat + 1}. The game starts.`);
} else {
  console.log(`Everyone is seated. Arrange the seats${youDeal ? ' (put yourself first)' : ''} and press Start game.`);
}

if (youDeal) {
  console.log('The bots wait until the trump is fixed: declare, or pass and let the window close. You deal.');
  void host
    .waitFor((v) => v.round !== null && v.round.phase !== 'dealing' && v.round.phase !== 'declaring', 60 * 60_000)
    .then(() => {
      for (const bot of bots) bot.autoplay();
    });
} else {
  for (const bot of bots) bot.autoplay();
}

// Tell what happens, and start each next round when the host is a bot.
let lastLine = '';
const nextFor = new Set<number>();
setInterval(() => {
  const v = host.view;
  if (v === null) return;
  const r = v.round;
  const line = `round ${v.roundNumber} · ${v.phase}${r ? ` · ${r.phase} · tricks ${r.tricksPlayed}` : ''}`;
  if (line !== lastLine) {
    console.log(line);
    lastLine = line;
  }
  const errors = bots.flatMap((b) => b.errors.splice(0));
  if (errors.length > 0) console.log(`bot errors: ${errors.join(', ')}`);
  if (!humanHost && !values['no-next'] && v.phase === 'roundEnd' && !nextFor.has(v.roundNumber)) {
    nextFor.add(v.roundNumber);
    setTimeout(() => host.send({ t: 'nextRound' } satisfies Intent), NEXT_ROUND_MS);
  }
}, 500);
