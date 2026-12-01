// The real server through the real protocol: scripted clients against
// `vite dev` (the Worker and the room Durable Objects in workerd), started by
// tests/integration/server.ts. Every test creates its own room and its own
// device tokens, so nothing left over from earlier runs can matter.

import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { loadConfigFromFile } from 'vite';
import { afterEach, describe, expect, it } from 'vitest';
import { KINDS_PER_DECK, botBury, botCalls, botPlay, kindOf, rankOfKind, suitOfKind } from '../../src/engine/index';
import type { CardId, Kind } from '../../src/engine/index';
import { CODE_ALPHABET } from '../../src/room/codes';
import { DEAD_AFTER_MS } from '../../src/room/presets';
import type { RoomError, ServerMsg, View } from '../../src/room/types';
import { viewCardIds } from '../../src/room/view';
import { CREATE_LIMIT, FRAMES_BEFORE_HELLO, MAX_SOCKETS, SOCKET_BURST } from '../../src/worker/limits';
import { BotClient, botViewFromView } from './bot-client';
import { BASE_URL, restartServer } from './server';

const NAMES = ['Ann', 'Bo', 'Cy', 'Di'];
const WS_BASE = BASE_URL.replace(/^http/, 'ws');
const ROUND_MS = 90_000;

const sleep = (ms: number) => new Promise<void>((done) => setTimeout(done, ms));

const roundOver = (v: View) => v.phase === 'roundEnd' || v.phase === 'gameOver';
// A trick in progress after at least one finished trick: the lead is down and
// someone else is to play.
const midTrick = (v: View) => v.round?.phase === 'playing' && v.round.tricksPlayed >= 1 && v.round.trick !== null;

// ---------------------------------------------------------------------------
// Clients

let nextSeed = 1;
const bots: BotClient[] = [];
const raws: WebSocket[] = [];

afterEach(() => {
  for (const b of bots.splice(0)) {
    b.stopAutoplay();
    b.close();
  }
  for (const ws of raws.splice(0)) ws.close();
});

function newBot(code: string, token = `bot-${randomUUID()}`): BotClient {
  const bot = new BotClient(BASE_URL, code, token, nextSeed++);
  bots.push(bot);
  return bot;
}

// A bare socket that does not say hello by itself.
interface Raw {
  ws: WebSocket;
  opened: Promise<boolean>;
  closed: Promise<number>;
  next(ms?: number): Promise<string>;
  all(): string[];   // every message received so far
}

function openRaw(code: string): Raw {
  const ws = new WebSocket(`${WS_BASE}/api/rooms/${code}/ws`);
  raws.push(ws);
  const messages: string[] = [];
  const listeners: (() => void)[] = [];
  let read = 0;
  ws.addEventListener('message', (event) => {
    messages.push(String(event.data));
    for (const listener of listeners.splice(0)) listener();
  });
  const opened = new Promise<boolean>((done) => {
    ws.addEventListener('open', () => done(true));
    ws.addEventListener('close', () => done(false));
  });
  const closed = new Promise<number>((done) => ws.addEventListener('close', (event) => done(event.code)));
  const next = (ms = 10_000) =>
    new Promise<string>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`no message within ${ms} ms`)), ms);
      const take = () => {
        if (read < messages.length) {
          clearTimeout(timer);
          resolve(messages[read++]);
        } else {
          listeners.push(take);
        }
      };
      take();
    });
  return { ws, opened, closed, next, all: () => messages.slice() };
}

// ---------------------------------------------------------------------------
// Rooms

async function newRoom(): Promise<string> {
  const res = await fetch(`${BASE_URL}/api/rooms`, { method: 'POST' });
  expect(res.status).toBe(201);
  const body = (await res.json()) as { code: string };
  return body.code;
}

// Four bots join in order (the first is host); bot i sits in seat i.
async function seat(code: string, names = NAMES): Promise<BotClient[]> {
  const seated: BotClient[] = [];
  for (const name of names) {
    const bot = newBot(code);
    await bot.connect();
    bot.send({ t: 'join', name });
    await bot.waitFor((v) => v.you !== null);
    seated.push(bot);
  }
  await Promise.all(seated.map((b) => b.waitFor((v) => v.players.length === names.length)));
  seated.forEach((b, i) => expect(b.view!.you!.seat).toBe(i));
  return seated;
}

// The host picks the fast deal and starts.
async function startFast(table: BotClient[]): Promise<void> {
  const host = table[0];
  host.send({ t: 'settings', speed: 'fast' });
  await host.waitFor((v) => v.settings.speed === 'fast');
  host.send({ t: 'start' });
  await Promise.all(table.map((b) => b.waitFor((v) => v.phase === 'round')));
}

// After the deal everyone passes in turn; the room then waits for the dealer to bury.
async function passToBurying(table: BotClient[]): Promise<View> {
  await Promise.all(table.map((b) => b.waitFor((v) => v.round?.phase === 'declaring')));
  for (const [i, b] of table.entries()) {
    b.send({ t: 'pass' });
    await b.waitFor((v) => v.round!.phase !== 'declaring' || v.round!.passed[i]);
  }
  const views = await Promise.all(table.map((b) => b.waitFor((v) => v.round?.phase === 'burying')));
  return views[0];
}

// Card ids each player was sent that belong to another player's hand (rules
// section 13), checked at every seq that all of them saw. None, ever: cards
// shown but kept in a hand (a declaration, kitty cards turned up under 6.4, a
// failed throw's cards taken back) travel as kinds, because identical copies
// cannot be told apart (rules 3).
function leaks(table: BotClient[]): string[] {
  const found: string[] = [];
  const bySeq = table.map((b) => new Map(b.history.map((v) => [v.seq, v])));
  for (const seq of bySeq[0].keys()) {
    const views = bySeq.map((m) => m.get(seq));
    if (views.some((v) => v === undefined || v.round === null)) continue;
    const all = views as View[];
    all.forEach((view, i) => {
      const visible = new Set(viewCardIds(view));
      all.forEach((other, j) => {
        if (i === j) return;
        for (const id of other.round!.hand) if (visible.has(id)) found.push(`seq ${seq}: seat ${i} was sent card ${id} from seat ${j}'s hand`);
      });
    });
  }
  return found;
}

// ---------------------------------------------------------------------------

it('creates rooms and reports unknown ones', async () => {
  const code = await newRoom();
  expect(code).toHaveLength(4);
  for (const ch of code) expect(CODE_ALPHABET).toContain(ch);
  expect(await newRoom()).not.toBe(code);

  let res = await fetch(`${BASE_URL}/api/rooms/${code}`);
  expect(res.status).toBe(200);
  expect(await res.json()).toEqual({ exists: true });
  // Codes are case-insensitive.
  res = await fetch(`${BASE_URL}/api/rooms/${code.toLowerCase()}`);
  expect(res.status).toBe(200);
  expect(await res.json()).toEqual({ exists: true });

  res = await fetch(`${BASE_URL}/api/rooms/ZZZZ`);
  expect(res.status).toBe(404);
  expect(await res.json()).toEqual({ exists: false });
  // Not a code at all: letters left out of the alphabet, or the wrong length.
  for (const bad of ['IO01', 'ABCDE', 'AB']) {
    res = await fetch(`${BASE_URL}/api/rooms/${bad}`);
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ exists: false });
  }

  // The socket route: unknown rooms are 404 JSON, a known room wants an upgrade.
  res = await fetch(`${BASE_URL}/api/rooms/ZZZZ/ws`);
  expect(res.status).toBe(404);
  expect(await res.json()).toEqual({ exists: false });
  res = await fetch(`${BASE_URL}/api/rooms/${code}/ws`);
  expect(res.status).toBe(426);
  await res.body?.cancel();
  // A socket to an unknown room never opens.
  expect(await openRaw('ZZZZ').opened).toBe(false);

  res = await fetch(`${BASE_URL}/api/rooms`);
  expect(res.status).toBe(405);
  await res.body?.cancel();
  res = await fetch(`${BASE_URL}/api/health`);
  expect(await res.json()).toEqual({ ok: true });
});

it('four scripted players play three rounds', async () => {
  const code = await newRoom();
  const table = await seat(code);
  const host = table[0];
  for (const b of table) b.autoplay();
  await startFast(table);

  let levels = [2, 2, 2, 2];
  let rounds = 0;
  for (let n = 1; n <= 3; n++) {
    const ends = await Promise.all(table.map((b) => b.waitFor((v) => v.roundNumber === n && roundOver(v), ROUND_MS)));
    rounds = n;
    const seen = ends.map((v) => v.players.map((p) => p.level));
    for (const s of seen) expect(s).toEqual(seen[0]);
    const result = ends[0].round!.result!;
    expect(result).not.toBeNull();
    for (const v of ends) expect(v.round!.result).toEqual(result);
    expect(result.kitty).toHaveLength(ends[0].math!.kitty);
    // Each level is the level before the round plus the gain for that round's winners.
    expect(seen[0]).toEqual(levels.map((level, s) => Math.min(14, level + (result.winningSeats.includes(s) ? result.gain : 0))));
    expect(seen[0]).toEqual(result.levelsAfter);
    levels = seen[0];
    if (ends[0].phase === 'gameOver') break;
    if (n < 3) {
      host.send({ t: 'nextRound' });
      const next = await host.waitFor((v) => v.roundNumber === n + 1);
      expect(next.round!.dealer).toBe(result.nextDealer);
      expect(next.round!.level).toBe(levels[result.nextDealer]);
    }
  }
  expect(rounds === 3 || host.view!.phase === 'gameOver').toBe(true);

  for (const b of table) expect(b.errors).toEqual([]);
  // Every view came from the server's build, and nothing sent ever held a
  // device token or a card the player may not know.
  const tokens = table.map((b) => b.token);
  for (const b of table) {
    expect(b.history.every((v) => v.build === __BUILD_ID__)).toBe(true);
    expect(b.received.filter((text) => tokens.some((token) => text.includes(token)))).toEqual([]);
  }
  expect(leaks(table)).toEqual([]);
  // Over the wire too: the dealer alone is sent what it buried, from calling
  // to the end of play (rules 5.3), and everyone the levels the round began at.
  let dealerLooks = 0;
  for (const b of table) {
    for (const v of b.history) {
      const r = v.round;
      if (r === null || v.you === null) continue;
      const mine = r.dealer === v.you.seat && (r.phase === 'calling' || r.phase === 'playing');
      expect(r.buried).toHaveLength(mine ? v.math!.kitty : 0);
      if (mine) dealerLooks++;
      expect(r.levels).toHaveLength(4);
    }
  }
  expect(dealerLooks).toBeGreaterThan(0);
}, 120_000);

it('the deal does not wait for an offline player', async () => {
  const code = await newRoom();
  const table = await seat(code);
  await startFast(table);
  const away = table[2];
  away.close();
  const dealt = await table[0].waitFor((v) => v.round?.phase === 'declaring');
  expect(dealt.players[2].online).toBe(false);

  await away.connect();
  const r = away.view!.round!;
  expect(r.dealt).toBe(away.view!.math!.hand);
  expect(r.hand).toHaveLength(r.handSizes[2]);
  expect(r.hand.length).toBeGreaterThanOrEqual(away.view!.math!.hand);
});

it('a player who drops and returns mid-trick gets their hand back', async () => {
  const code = await newRoom();
  const table = await seat(code);
  for (const b of table) b.autoplay(midTrick);
  await startFast(table);
  const paused = await Promise.all(table.map((b) => b.waitFor(midTrick, ROUND_MS)));
  const seq = paused[0].seq;
  for (const v of paused) expect(v.seq).toBe(seq);
  const turn = paused[0].round!.turn!;
  const trick = paused[0].round!.trick;
  const away = table[turn];
  const others = table.filter((b) => b !== away);
  const left = away.view!;
  const hand = left.round!.hand.slice();
  expect(hand.length).toBeGreaterThan(0);

  away.close();
  await Promise.all(others.map((b) => b.waitFor((v) => !v.players[turn].online)));
  // The game waits for them: nobody plays in their place and the turn stays theirs.
  const pushy = others[0];
  pushy.send({ t: 'play', cards: [pushy.view!.round!.hand[0]] });
  await pushy.waitForError('not-your-turn');
  await sleep(1000);
  for (const b of others) {
    expect(b.view!.seq).toBe(seq);
    expect(b.view!.round!.turn).toBe(turn);
    expect(b.view!.round!.trick).toEqual(trick);
  }

  await away.connect();
  expect(away.view!.you!.seat).toBe(turn);
  expect(away.view!.seq).toBe(seq);
  expect(away.view!.round!.hand).toEqual(hand);
  expect(away.view!.round!.trick).toEqual(trick);
  // Nothing public was lost: the fresh view of the round is the one they left with.
  expect(away.view!.round).toEqual(left.round);
  await Promise.all(others.map((b) => b.waitFor((v) => v.players[turn].online)));

  for (const b of table) b.autoplay();
  await Promise.all(table.map((b) => b.waitFor(roundOver, ROUND_MS)));
  for (const b of table) expect(b.errors).toEqual(b === pushy ? ['not-your-turn'] : []);
}, 120_000);

it('two sockets, one seat', async () => {
  const code = await newRoom();
  const table = await seat(code);
  await startFast(table);
  const burying = await passToBurying(table);
  const dealer = burying.round!.dealer!;
  const main = table[dealer];
  const watcher = table[(dealer + 1) % 4];

  // A second tab with the same token gets the same view of the seat.
  const twin = newBot(code, main.token);
  await twin.connect();
  expect(twin.view!.you).toEqual(main.view!.you);
  expect(twin.view!.seq).toBe(main.view!.seq);
  expect(twin.view!.round!.hand).toEqual(main.view!.round!.hand);
  expect(twin.view!.round!.kittyTaken).toEqual(main.view!.round!.kittyTaken);
  expect(twin.view!.round!.kittyTaken).toHaveLength(twin.view!.math!.kitty);

  // Either socket acts for the seat, and both see the result.
  twin.send({ t: 'bury', cards: botBury(botViewFromView(twin.view!)!, Math.random) });
  const [a, b] = await Promise.all([main, twin].map((x) => x.waitFor((v) => v.round!.phase === 'calling')));
  expect(a.seq).toBe(b.seq);
  expect(a.round!.hand).toEqual(b.round!.hand);
  expect(a.round!.hand).toHaveLength(a.math!.hand);

  // Closing one leaves the seat online for the others.
  twin.close();
  await sleep(500);
  expect((await watcher.refresh()).players[dealer].online).toBe(true);

  // The other socket still plays for the seat.
  main.send({ t: 'call', calls: botCalls(botViewFromView(main.view!)!, Math.random) });
  const [mine, theirs] = await Promise.all([main, watcher].map((x) => x.waitFor((v) => v.round!.phase === 'playing')));
  expect(mine.seq).toBe(theirs.seq);
  expect(mine.round!.calls).toEqual(theirs.round!.calls);

  // Closing the last one marks the seat offline.
  main.close();
  await watcher.waitFor((v) => !v.players[dealer].online);
  for (const x of [...table, twin]) expect(x.errors).toEqual([]);
});

it('a new device can claim an offline seat without locking out the old one', async () => {
  const code = await newRoom();
  const table = await seat(code);
  await startFast(table);
  await passToBurying(table);
  const host = table[0];
  const old = table[3];
  const id = old.view!.you!.id;
  const hand = old.view!.round!.hand.slice();
  old.close();
  await host.waitFor((v) => !v.players[3].online);

  const phone = newBot(code);
  await phone.connect();
  expect(phone.view!.you).toBeNull();
  expect(phone.view!.round!.hand).toEqual([]);
  expect(phone.view!.canJoin).toBe(false);
  expect(phone.view!.claimable).toEqual([id]);
  // After the start nobody new can take a seat.
  phone.send({ t: 'join', name: 'Eve' });
  await phone.waitForError('game-started');

  phone.send({ t: 'claim', playerId: id });
  const claimed = await phone.waitFor((v) => v.you !== null);
  expect(claimed.you).toEqual({ id, seat: 3, isHost: false });
  expect(claimed.round!.hand).toEqual(hand);
  // The table is told.
  await host.waitFor((v) => v.players[3].online && v.notices.some((x) => x.type === 'claimed' && x.playerId === id));
  expect(host.events).toContainEqual({ type: 'claimed', playerId: id });

  // The old device comes back with its own token and still holds the seat.
  await old.connect();
  expect(old.view!.you).toEqual({ id, seat: 3, isHost: false });
  expect(old.view!.round!.hand).toEqual(hand);

  // A seat that is online cannot be claimed.
  const third = newBot(code);
  await third.connect();
  third.send({ t: 'claim', playerId: id });
  await third.waitForError('seat-online');
  expect((await third.refresh()).you).toBeNull();

  expect(phone.errors).toEqual(['game-started']);
  expect(third.errors).toEqual(['seat-online']);
  for (const b of table) expect(b.errors).toEqual([]);
});

it('rejects stale and malformed messages without changing state', async () => {
  const code = await newRoom();
  const table = await seat(code);
  const atLead = (v: View) => v.round?.phase === 'playing';
  for (const b of table) b.autoplay(atLead);
  await startFast(table);
  const paused = await Promise.all(table.map((b) => b.waitFor(atLead, ROUND_MS)));
  const seq = paused[0].seq;
  const turn = paused[0].round!.turn!;
  const leader = table[turn];
  const other = table[(turn + 1) % 4];
  const hand = other.view!.round!.hand.slice();

  // A play out of turn.
  other.send({ t: 'play', cards: [hand[0]] });
  await other.waitForError('not-your-turn');

  // Frames that are not intents.
  const garbage = [
    'this is not json',
    '{"t":5}',
    '[1,2,3]',
    '"play"',
    'null',
    '{"t":"teleport"}',
    '{"t":"play","cards":"AS"}',
    `{"t":"join","name":"${'x'.repeat(17 * 1024)}"}`,
  ];
  for (const [i, text] of garbage.entries()) {
    other.sendRaw(text);
    await other.waitUntil(() => other.errors.length === i + 2);
  }
  expect(other.errors).toEqual(['not-your-turn', ...garbage.map((): RoomError => 'bad-message')]);
  const fresh = await other.refresh();
  expect(fresh.seq).toBe(seq);
  expect(fresh.round!.turn).toBe(turn);
  expect(fresh.round!.hand).toEqual(hand);

  // A double tap: the same play sent twice is played once.
  const cards = botPlay(botViewFromView(leader.view!)!, Math.random);
  leader.send({ t: 'play', cards });
  leader.send({ t: 'play', cards });
  await leader.waitUntil(() => leader.errors.length === 1);
  expect(leader.errors).toEqual(['not-your-turn']);
  const after = await leader.refresh();
  expect(after.seq).toBe(seq + 1);
  expect(after.round!.trick!.plays).toHaveLength(1);
  expect(after.round!.turn).toBe((turn + 1) % 4);

  // Anything before hello is refused, and so is a hello without a token.
  const raw = openRaw(code);
  expect(await raw.opened).toBe(true);
  for (const frame of [{ t: 'join', name: 'Eve' }, { t: 'play', cards: hand.slice(0, 1) }, { t: 'hello', token: '', build: __BUILD_ID__ }]) {
    raw.ws.send(JSON.stringify(frame));
    expect(JSON.parse(await raw.next()) as ServerMsg).toEqual({ t: 'error', error: 'bad-message' });
  }
  const last = await other.refresh();
  expect(last.seq).toBe(seq + 1);
  expect(last.players.map((p) => p.name)).toEqual(NAMES);
  for (const b of table) if (b !== other && b !== leader) expect(b.errors).toEqual([]);
}, 120_000);

it('a room survives a server restart mid-round', async () => {
  const code = await newRoom();
  const table = await seat(code);
  for (const b of table) b.autoplay(midTrick);
  await startFast(table);
  const before = await Promise.all(table.map((b) => b.waitFor(midTrick, ROUND_MS)));

  await restartServer();
  await Promise.all(table.map((b) => b.waitUntil(() => !b.connected)));
  for (const b of table) await b.connect();
  table.forEach((b, i) => {
    expect(b.view!.seq).toBe(before[i].seq);
    expect(b.view!.you).toEqual(before[i].you);
    expect(b.view!.round).toEqual(before[i].round);
  });

  for (const b of table) b.autoplay();
  const ends = await Promise.all(table.map((b) => b.waitFor(roundOver, ROUND_MS)));
  expect(ends[0].round!.result).not.toBeNull();
  for (const b of table) expect(b.errors).toEqual([]);
}, 120_000);

it('asks an old client to reload', async () => {
  const code = await newRoom();
  const raw = openRaw(code);
  expect(await raw.opened).toBe(true);
  raw.ws.send(JSON.stringify({ t: 'hello', token: `old-${randomUUID()}`, build: 'old' }));
  expect(JSON.parse(await raw.next()) as ServerMsg).toEqual({ t: 'reload' });
  // That hello did not identify the socket.
  raw.ws.send(JSON.stringify({ t: 'join', name: 'Old' }));
  expect(JSON.parse(await raw.next()) as ServerMsg).toEqual({ t: 'error', error: 'bad-message' });

  // The current build is welcome, and its views carry the server's build id.
  const bot = newBot(code);
  await bot.connect();
  expect(bot.view!.build).toBe(__BUILD_ID__);
  expect(bot.reloads).toBe(0);
  expect(bot.view!.players).toEqual([]);
});

it('builds the client and the Worker with one build id', async () => {
  // `vite build` loads vite.config.ts afresh for each environment it builds
  // (the client and the Worker), so every load in one process must give the
  // same id, or every client of a deployed build would be told to reload.
  const root = fileURLToPath(new URL('../..', import.meta.url));
  const load = async (command: 'build' | 'serve') => {
    const loaded = await loadConfigFromFile({ command, mode: command === 'build' ? 'production' : 'development' }, 'vite.config.ts', root, 'silent');
    return JSON.parse(String(loaded!.config.define!.__BUILD_ID__)) as string;
  };
  const ids: string[] = [];
  for (let i = 0; i < 3; i++) {
    ids.push(await load('build'));
    await sleep(5);
  }
  expect(ids[0]).toMatch(/^b\d+$/);
  expect(ids).toEqual([ids[0], ids[0], ids[0]]);
  // `vite dev` (this server) uses 'dev', which is what the bots say hello with.
  expect(await load('serve')).toBe('dev');
  expect(__BUILD_ID__).toBe('dev');
});

it('answers heartbeats and drops a connection that has gone silent', async () => {
  const code = await newRoom();
  const table = await seat(code);
  const quiet = openRaw(code);
  expect(await quiet.opened).toBe(true);
  quiet.ws.send('ping');
  expect(await quiet.next()).toBe('pong');

  // A second connection for seat 3 that says hello and then nothing, not even pings.
  quiet.ws.send(JSON.stringify({ t: 'hello', token: table[3].token, build: __BUILD_ID__ }));
  const hello = JSON.parse(await quiet.next()) as ServerMsg;
  expect(hello.t === 'view' && hello.view.you?.seat).toBe(3);
  table[3].close();
  await sleep(1000);
  expect((await table[0].refresh()).players[3].online).toBe(true);

  // Past DEAD_AFTER_MS the silent connection no longer counts, and the room
  // closes it the next time it does anything. The bots, who ping, stay online.
  await sleep(DEAD_AFTER_MS);
  const seen = await table[0].refresh();
  expect(seen.players.map((p) => p.online)).toEqual([true, true, true, false]);
  expect(await quiet.closed).toBe(4000);
  await table[1].waitFor((v) => !v.players[3].online);
}, 120_000);

// ---------------------------------------------------------------------------

describe('review probes', () => {
  // Cards a viewer without a seat was sent that sat in a player's hand at the
  // same seq (rules section 13; none, ever: see leaks above).
  function spectatorLeaks(watcher: BotClient, table: BotClient[]): string[] {
    const found: string[] = [];
    const bySeq = table.map((b) => new Map(b.history.map((v) => [v.seq, v])));
    for (const view of watcher.history) {
      const r = view.round;
      if (r === null) continue;
      if (r.hand.length > 0 || r.kittyTaken.length > 0 || r.buried.length > 0) found.push(`seq ${view.seq}: the spectator was sent a hand, the kitty or the buried cards`);
      const visible = viewCardIds(view);
      bySeq.forEach((m, seat) => {
        const own = m.get(view.seq)?.round?.hand ?? [];
        for (const id of visible) if (own.includes(id)) found.push(`seq ${view.seq}: the spectator was sent card ${id} from seat ${seat}'s hand`);
      });
    }
    return found;
  }

  it('with no player connected, the alarm alone deals every card and closes the window on its deadline (5.1, 6.3, 6.4, 13)', async () => {
    const code = await newRoom();
    const table = await seat(code);
    // A viewer without a seat that says hello once and then only pings (which
    // the runtime answers without waking the room): every later view it gets
    // was sent on the room's own initiative.
    const watcher = newBot(code);
    await watcher.connect();
    await startFast(table);
    for (const b of table) b.close();
    await watcher.waitFor((v) => v.players.every((p) => !p.online));
    expect(watcher.view!.round!.phase).toBe('dealing');

    const declaring = await watcher.waitFor((v) => v.round?.phase === 'declaring');
    const math = declaring.math!;
    expect(declaring.round!.dealt).toBe(math.hand);
    expect(declaring.round!.handSizes).toEqual([math.hand, math.hand, math.hand, math.hand]);
    const endsAt = declaring.round!.declareEndsAt!;
    expect(typeof endsAt).toBe('number');

    const burying = await watcher.waitFor((v) => v.round?.phase === 'burying');
    const seenAt = Date.now();
    expect(seenAt).toBeGreaterThanOrEqual(endsAt);
    expect(seenAt - endsAt).toBeLessThan(5000);

    // 5.1: nobody declared in a first round, so the player in seat 1 deals.
    const r = burying.round!;
    expect(r.declarations).toEqual([]);
    expect(r.dealer).toBe(0);
    expect(r.level).toBe(2);
    // 6.4: the kitty is turned up in order until the first level card. The
    // cards turned up go into the dealer's hand, so they are sent as kinds.
    const revealed = r.kittyRevealed;
    expect(revealed.length).toBeGreaterThan(0);
    for (const kind of revealed) expect(kind).toBeLessThan(KINDS_PER_DECK);
    const firstLevel = revealed.findIndex((kind) => rankOfKind(kind) === r.level);
    if (firstLevel >= 0) {
      expect(firstLevel).toBe(revealed.length - 1);
      expect(r.trump).toBe(suitOfKind(revealed[firstLevel]));
    } else {
      expect(revealed).toHaveLength(math.kitty);
      let best: Kind | null = null;
      for (const kind of revealed) if (rankOfKind(kind) !== null && (best === null || rankOfKind(kind)! > rankOfKind(best)!)) best = kind;
      expect(r.trump).toBe(best === null ? 'NT' : suitOfKind(best));
    }

    // Everyone back: the turned-up cards are public, the rest of the kitty is the dealer's alone.
    for (const b of table) await b.connect();
    const views = table.map((b) => b.view!);
    for (const v of views) {
      expect(v.round!.phase).toBe('burying');
      expect(v.round!.kittyRevealed).toEqual(revealed);
      expect(v.round!.trump).toBe(r.trump);
    }
    const dealerRound = views[0].round!;
    expect(dealerRound.kittyTaken).toHaveLength(math.kitty);
    expect(dealerRound.kittyTaken.slice(0, revealed.length).map(kindOf)).toEqual(revealed);
    expect(dealerRound.hand).toHaveLength(math.hand + math.kitty);
    for (const id of dealerRound.kittyTaken) expect(dealerRound.hand).toContain(id);
    // No other view holds the id of any kitty card, turned up or not.
    for (const v of [...views.slice(1), watcher.view!]) {
      expect(v.round!.kittyTaken).toEqual([]);
      const seen = viewCardIds(v);
      for (const id of dealerRound.kittyTaken) expect(seen).not.toContain(id);
    }

    // The round plays out with the spectator watching; it never sees a card from a hand.
    for (const b of table) b.autoplay();
    await Promise.all([...table, watcher].map((b) => b.waitFor(roundOver, ROUND_MS)));
    expect(watcher.view!.round!.result).toEqual(table[0].view!.round!.result);
    expect(spectatorLeaks(watcher, table)).toEqual([]);
    for (const b of [...table, watcher]) expect(b.errors).toEqual([]);
  }, 120_000);

  it('a declaration in the window clears the passes and restarts it, and the alarm follows the new deadline (6.3)', async () => {
    const code = await newRoom();
    const table = await seat(code);
    await startFast(table);
    const views = await Promise.all(table.map((b) => b.waitFor((v) => v.round?.phase === 'declaring')));
    const firstEndsAt = views[0].round!.declareEndsAt!;
    // At most four of the eight 2s are in the kitty, so somebody holds a level card.
    const isLevel = (id: CardId) => rankOfKind(kindOf(id)) === 2;
    const who = views.findIndex((v) => v.round!.hand.some(isLevel));
    expect(who).toBeGreaterThanOrEqual(0);
    const card = views[who].round!.hand.find(isLevel)!;
    for (const [i, b] of table.entries()) {
      if (i === who) continue;
      b.send({ t: 'pass' });
      await b.waitFor((v) => v.round!.passed[i]);
    }
    await sleep(2500);
    table[who].send({ t: 'declare', cards: [card] });
    const declared = await table[0].waitFor((v) => v.round!.declarations.length === 1);
    expect(declared.round!.declarations[0]).toEqual({ seat: who, kind: kindOf(card), count: 1 });
    expect(declared.round!.passed).toEqual([false, false, false, false]);
    const endsAt = declared.round!.declareEndsAt!;
    expect(endsAt).toBeGreaterThan(firstEndsAt + 2000);

    // Nobody sends anything more. Past the first deadline the window is still open...
    await sleep(Math.max(0, firstEndsAt + 500 - Date.now()));
    for (const b of table) expect(b.view!.round!.phase).toBe('declaring');
    // ...and the room's alarm closes it at the new one.
    const burying = await table[0].waitFor((v) => v.round?.phase === 'burying');
    const seenAt = Date.now();
    expect(seenAt).toBeGreaterThanOrEqual(endsAt);
    expect(seenAt - endsAt).toBeLessThan(5000);
    expect(burying.round!.trump).toBe(suitOfKind(kindOf(card)));
    // In a first round the standing declarer deals; nothing of the kitty was turned up.
    expect(burying.round!.dealer).toBe(who);
    expect(burying.round!.kittyRevealed).toEqual([]);
    for (const b of table) expect(b.errors).toEqual([]);
  }, 120_000);

  it('a second tab that said hello before the player joined gets the seat as soon as they join', async () => {
    const code = await newRoom();
    const token = `bot-${randomUUID()}`;
    const first = newBot(code, token);
    await first.connect();
    // The second tab typed the code in lower case.
    const second = newBot(code.toLowerCase(), token);
    await second.connect();
    expect(second.view!.code).toBe(code);
    expect(second.view!.you).toBeNull();

    first.send({ t: 'join', name: 'Ann' });
    const mine = await first.waitFor((v) => v.you !== null);
    const theirs = await second.waitFor((v) => v.you !== null);
    expect(theirs.you).toEqual(mine.you);
    expect(theirs.you!.isHost).toBe(true);

    // Either tab acts for the seat.
    second.send({ t: 'settings', speed: 'slow' });
    await first.waitFor((v) => v.settings.speed === 'slow');

    // Closing the tab that joined leaves the player online.
    first.close();
    await sleep(500);
    const other = newBot(code);
    await other.connect();
    expect(other.view!.players.map((p) => p.online)).toEqual([true]);
    expect(other.view!.claimable).toEqual([]);
    for (const b of [first, second, other]) expect(b.errors).toEqual([]);
  });

  it('a socket that has not said hello is sent nothing but pong', async () => {
    const code = await newRoom();
    const quiet = openRaw(code);
    expect(await quiet.opened).toBe(true);
    await seat(code);
    await sleep(500);
    quiet.ws.send('ping');
    expect(await quiet.next()).toBe('pong');
  });

  it('reads a frame of exactly 16 KiB and refuses one byte more, counting bytes, not characters', async () => {
    const code = await newRoom();
    const join = (name: string) => JSON.stringify({ t: 'join', name });
    const overhead = join('').length;
    const hello = (raw: Raw) => {
      raw.ws.send(JSON.stringify({ t: 'hello', token: `raw-${randomUUID()}`, build: __BUILD_ID__ }));
      return raw.next();
    };

    const a = openRaw(code);
    expect(await a.opened).toBe(true);
    expect((JSON.parse(await hello(a)) as ServerMsg).t).toBe('view');
    const exact = join('x'.repeat(16 * 1024 - overhead));
    expect(new TextEncoder().encode(exact).byteLength).toBe(16 * 1024);
    a.ws.send(exact);
    const joined = JSON.parse(await a.next()) as ServerMsg;
    expect(joined.t === 'view' && joined.view.players.map((p) => p.name)).toEqual(['x'.repeat(16)]);

    const b = openRaw(code);
    expect(await b.opened).toBe(true);
    expect((JSON.parse(await hello(b)) as ServerMsg).t).toBe('view');
    // One byte over: refused before the room reads it (it would otherwise be 'name-taken').
    b.ws.send(join('x'.repeat(16 * 1024 + 1 - overhead)));
    expect(JSON.parse(await b.next()) as ServerMsg).toEqual({ t: 'error', error: 'bad-message' });
    // 5,500 Chinese characters are 16,500 bytes in UTF-8.
    b.ws.send(join('梅'.repeat(5500)));
    expect(JSON.parse(await b.next()) as ServerMsg).toEqual({ t: 'error', error: 'bad-message' });
    b.ws.send(join('梅'.repeat(16)));
    const second = JSON.parse(await b.next()) as ServerMsg;
    expect(second.t === 'view' && second.view.players.map((p) => p.name)).toEqual(['x'.repeat(16), '梅'.repeat(16)]);
  });

  it('the host is a seat: a device that claims the host\'s offline seat has the host\'s powers', async () => {
    const code = await newRoom();
    const table = await seat(code);
    const host = table[0];
    const id = host.view!.you!.id;
    host.close();
    await table[1].waitFor((v) => !v.players[0].online);

    const phone = newBot(code);
    await phone.connect();
    phone.send({ t: 'claim', playerId: id });
    const claimed = await phone.waitFor((v) => v.you !== null);
    expect(claimed.you).toEqual({ id, seat: 0, isHost: true });
    phone.send({ t: 'settings', speed: 'fast' });
    phone.send({ t: 'start' });
    await Promise.all([phone, ...table.slice(1)].map((b) => b.waitFor((v) => v.phase === 'round')));
    for (const b of [phone, ...table.slice(1)]) expect(b.errors).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// Plan Task 22a: what one stranger's connection can do. How long rooms are
// kept and how often the alarm is written need a clock the test can move:
// tests/worker/room-do.test.ts covers them in a fake runtime.

describe('server limits', () => {
  it(`rooms created in a burst from localhost are never refused (the limit of ${CREATE_LIMIT} a minute is for the public address)`, async () => {
    const codes = await Promise.all(Array.from({ length: CREATE_LIMIT * 4 }, () => newRoom()));
    expect(new Set(codes).size).toBe(CREATE_LIMIT * 4);
  });

  it('sixty frames sent at once on one socket end with close code 1008; the room carries on', async () => {
    const code = await newRoom();
    const raw = openRaw(code);
    expect(await raw.opened).toBe(true);
    raw.ws.send(JSON.stringify({ t: 'hello', token: `flood-${randomUUID()}`, build: __BUILD_ID__ }));
    expect((JSON.parse(await raw.next()) as ServerMsg).t).toBe('view');
    for (let i = 0; i < 60; i++) raw.ws.send(JSON.stringify({ t: 'leave' }));
    expect(await raw.closed).toBe(1008);
    // Every frame within the budget was answered (not seated), the rest were not read.
    const answers = raw.all().slice(1).map((text) => JSON.parse(text) as ServerMsg);
    expect(answers.every((m) => m.t === 'error' && m.error === 'not-seated')).toBe(true);
    expect(answers.length).toBeGreaterThanOrEqual(SOCKET_BURST - 1);
    expect(answers.length).toBeLessThan(40);

    const table = await seat(code);
    for (const b of table) expect(b.errors).toEqual([]);
  });

  it('a seated player\'s socket closed for flooding shows them offline; they come back on a new socket', async () => {
    const code = await newRoom();
    const table = await seat(code);
    const flooder = table[3];
    for (let i = 0; i < 60; i++) flooder.sendRaw('not json');
    await flooder.waitUntil(() => flooder.closeCodes.includes(1008));
    await table[0].waitFor((v) => !v.players[3].online);
    await flooder.connect();
    expect(flooder.view!.you!.seat).toBe(3);
    await table[0].waitFor((v) => v.players[3].online);
    for (const b of table.slice(0, 3)) expect(b.errors).toEqual([]);
  });

  it(`${FRAMES_BEFORE_HELLO + 1} frames before any hello end with 1008, after ${FRAMES_BEFORE_HELLO} answers`, async () => {
    const code = await newRoom();
    const raw = openRaw(code);
    expect(await raw.opened).toBe(true);
    for (let i = 0; i <= FRAMES_BEFORE_HELLO; i++) raw.ws.send(i % 2 === 0 ? 'garbage' : JSON.stringify({ t: 'join', name: 'Eve' }));
    for (let i = 0; i < FRAMES_BEFORE_HELLO; i++) expect(JSON.parse(await raw.next()) as ServerMsg).toEqual({ t: 'error', error: 'bad-message' });
    expect(await raw.closed).toBe(1008);
    expect(raw.all()).toHaveLength(FRAMES_BEFORE_HELLO);
  });

  it(`the socket after ${MAX_SOCKETS} to one room is refused while they are open; when one closes there is room again`, async () => {
    const code = await newRoom();
    const open = Array.from({ length: MAX_SOCKETS }, () => openRaw(code));
    expect(await Promise.all(open.map((r) => r.opened))).toEqual(open.map(() => true));

    expect(await openRaw(code).opened).toBe(false);
    // A refused upgrade is dropped by the dev server, so the status shows on a plain GET.
    const res = await fetch(`${BASE_URL}/api/rooms/${code}/ws`);
    expect(res.status).toBe(429);
    expect(await res.json()).toEqual({ error: 'too-many-sockets' });
    // Other rooms are not affected.
    const elsewhere = openRaw(await newRoom());
    expect(await elsewhere.opened).toBe(true);

    open[0].ws.close();
    await open[0].closed;
    // The room hears of the close a moment later.
    let reopened = false;
    for (let attempt = 0; attempt < 25 && !reopened; attempt++) {
      if (attempt > 0) await sleep(200);
      reopened = await openRaw(code).opened;
    }
    expect(reopened).toBe(true);
    expect(await openRaw(code).opened).toBe(false);
  });
});
