// A scripted player for the integration tests. It speaks the real protocol
// over one WebSocket (text frames of JSON: an Intent up, a ServerMsg down,
// and the literal `ping` / `pong` heartbeat) and keeps the latest view. With
// autoplay on it plays by itself with the engine's random bot, deciding only
// from the views the server sends it, as a real player would.
//
// Autoplay takes turns where the rules leave everyone free to act at once, so
// that two bots never act on the same view against each other: while the
// cards are dealt, only the seat matching the card count may declare (now and
// then), and while the window is open only the first seat that has not passed
// declares or passes. Burying and calling are the dealer's, playing is the
// turn's.

import { botBury, botCalls, botDeclare, botPlay, declarationTrump } from '../../src/engine/index';
import type { BotView } from '../../src/engine/index';
import { HEARTBEAT_MS } from '../../src/room/presets';
import type { GameEvent, Intent, RoomError, ServerMsg, View } from '../../src/room/types';

const DEAL_DECLARE_CHANCE = 0.1;
const CONNECT_TIMEOUT_MS = 15_000;
const WAIT_MS = 30_000;

// The simulations' generator: numbers in (0, 1), the same for the same seed.
function seeded(seed: number): () => number {
  let s = (Math.abs(Math.floor(seed)) % 2147483646) + 1;
  return () => (s = (s * 48271) % 2147483647) / 2147483647;
}

// What the engine's bot needs, from a player's view; null when it is not this
// player's move (no seat, no round, the window already passed, burying or
// calling for someone else, someone else's turn, or the round is over).
export function botViewFromView(view: View): BotView | null {
  const r = view.round;
  const you = view.you;
  if (you === null || r === null || view.math === null || view.phase !== 'round') return null;
  const seat = you.seat;
  switch (r.phase) {
    case 'dealing':
      break;
    case 'declaring':
      if (r.passed[seat]) return null;
      break;
    case 'burying':
    case 'calling':
      if (r.dealer !== seat) return null;
      break;
    case 'playing':
      if (r.turn !== seat) return null;
      break;
    case 'done':
      return null;
  }
  const standing = r.declarations.length > 0 ? r.declarations[r.declarations.length - 1] : null;
  return {
    seat,
    hand: r.hand,
    ctx: { level: r.level, trump: r.trump ?? (standing !== null ? declarationTrump(standing) : 'NT') },
    math: view.math,
    phase: r.phase,
    dealer: r.dealer,
    standing,
    level: r.level,
    leadUnits: r.phase === 'playing' && r.trick !== null ? r.trick.units : null,
  };
}

interface Waiter {
  ready: () => boolean;
  done: () => void;
  timer: ReturnType<typeof setTimeout>;
}

export class BotClient {
  readonly baseUrl: string;
  readonly code: string;
  readonly token: string;
  view: View | null = null;
  errors: RoomError[] = [];
  events: GameEvent[] = [];
  history: View[] = [];         // every view received, in order
  received: string[] = [];      // every text frame received, as sent
  reloads = 0;
  closeCodes: number[] = [];    // close codes of this client's sockets, in order

  private ws: WebSocket | null = null;
  private pinger: ReturnType<typeof setInterval> | null = null;
  private readonly rng: () => number;
  private auto = false;
  private until: ((v: View) => boolean) | null = null;
  private actedSeq = -1;
  private waiters: Waiter[] = [];
  private viewCount = 0;

  constructor(baseUrl: string, code: string, token: string, seed: number) {
    this.baseUrl = baseUrl;
    this.code = code;
    this.token = token;
    this.rng = seeded(seed);
  }

  get connected(): boolean {
    return this.ws !== null && this.ws.readyState === WebSocket.OPEN;
  }

  // Opens a socket (closing any earlier one), says hello with this client's
  // token and build, and resolves on the first view. Rejects when the server
  // answers otherwise or the socket closes first.
  connect(): Promise<void> {
    this.close();
    const ws = new WebSocket(`${this.baseUrl.replace(/^http/, 'ws')}/api/rooms/${this.code}/ws`);
    this.ws = ws;
    this.actedSeq = -1;
    return new Promise<void>((resolve, reject) => {
      let settled = false;
      const settle = (error: Error | null) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (error === null) resolve();
        else reject(error);
      };
      const timer = setTimeout(() => settle(new Error(`no view within ${CONNECT_TIMEOUT_MS} ms of connecting`)), CONNECT_TIMEOUT_MS);
      ws.addEventListener('open', () => {
        ws.send(JSON.stringify({ t: 'hello', token: this.token, build: __BUILD_ID__ } satisfies Intent));
        this.startPings(ws);
      });
      ws.addEventListener('message', (event) => {
        if (this.ws !== ws || typeof event.data !== 'string') return;
        const msg = this.receive(event.data);
        if (msg === null) return;
        if (msg.t === 'view') settle(null);
        else if (msg.t === 'reload') settle(new Error('the server asked this client to reload'));
        else settle(new Error(`the server answered hello with error ${msg.error}`));
      });
      ws.addEventListener('close', (event) => {
        this.closeCodes.push(event.code);
        if (this.ws === ws) {
          this.stopPings();
          this.ws = null;
        }
        settle(new Error(`the socket closed before the first view (code ${event.code})`));
        this.wake();
      });
      ws.addEventListener('error', () => settle(new Error('the socket failed before the first view')));
    });
  }

  send(intent: Intent): void {
    this.sendRaw(JSON.stringify(intent));
  }

  // Any text frame, for tests of malformed messages.
  sendRaw(text: string): void {
    if (this.ws === null || this.ws.readyState !== WebSocket.OPEN) throw new Error('not connected');
    this.ws.send(text);
  }

  close(): void {
    this.stopPings();
    const ws = this.ws;
    this.ws = null;
    if (ws !== null && ws.readyState !== WebSocket.CLOSED) ws.close();
  }

  // Resolves with the current view if it already satisfies `pred`, otherwise
  // with the first later view that does.
  waitFor(pred: (v: View) => boolean, ms = WAIT_MS): Promise<View> {
    const what = () => `a view (last seq ${this.view?.seq}, phase ${this.view?.phase}, round ${this.view?.round?.phase})`;
    return this.waitUntil(() => this.view !== null && pred(this.view), ms, what).then(() => this.view!);
  }

  // Resolves when the server has sent this error (now or earlier).
  waitForError(error: RoomError, ms = WAIT_MS): Promise<void> {
    return this.waitUntil(() => this.errors.includes(error), ms, () => `error ${error} (errors so far: ${this.errors.join(', ') || 'none'})`);
  }

  // Says hello again on the open socket and resolves with the fresh view the
  // server answers with.
  refresh(ms = WAIT_MS): Promise<View> {
    const count = this.viewCount;
    this.send({ t: 'hello', token: this.token, build: __BUILD_ID__ });
    return this.waitUntil(() => this.viewCount > count, ms, () => 'a fresh view').then(() => this.view!);
  }

  // From now on, act whenever it is this player's move. With `until`, stop
  // (without acting) at the first view that satisfies it.
  autoplay(until?: (v: View) => boolean): void {
    this.auto = true;
    this.until = until ?? null;
    this.act();
  }

  stopAutoplay(): void {
    this.auto = false;
    this.until = null;
  }

  // Resolves once `ready()` holds, checked now and after every message or close.
  waitUntil(ready: () => boolean, ms = WAIT_MS, what: () => string = () => 'a condition'): Promise<void> {
    if (ready()) return Promise.resolve();
    return new Promise<void>((resolve, reject) => {
      const waiter: Waiter = {
        ready,
        done: resolve,
        timer: setTimeout(() => {
          this.waiters = this.waiters.filter((w) => w !== waiter);
          reject(new Error(`${this.token}: timed out after ${ms} ms waiting for ${what()}`));
        }, ms),
      };
      this.waiters.push(waiter);
    });
  }

  // -------------------------------------------------------------------------

  private wake(): void {
    for (const w of this.waiters.slice()) {
      if (!w.ready()) continue;
      clearTimeout(w.timer);
      this.waiters = this.waiters.filter((x) => x !== w);
      w.done();
    }
  }

  private receive(text: string): ServerMsg | null {
    this.received.push(text);
    if (text === 'pong') return null;
    const msg = JSON.parse(text) as ServerMsg;
    switch (msg.t) {
      case 'view':
        this.view = msg.view;
        this.viewCount++;
        this.history.push(msg.view);
        this.events.push(...msg.events);
        this.act();
        break;
      case 'error':
        this.errors.push(msg.error);
        break;
      case 'reload':
        this.reloads++;
        break;
    }
    this.wake();
    return msg;
  }

  private startPings(ws: WebSocket): void {
    this.stopPings();
    this.pinger = setInterval(() => {
      if (ws.readyState === WebSocket.OPEN) ws.send('ping');
    }, HEARTBEAT_MS);
  }

  private stopPings(): void {
    if (this.pinger !== null) clearInterval(this.pinger);
    this.pinger = null;
  }

  private act(): void {
    const view = this.view;
    if (!this.auto || view === null || !this.connected) return;
    if (this.until !== null && this.until(view)) {
      this.stopAutoplay();
      return;
    }
    if (view.seq === this.actedSeq) return;
    const bv = botViewFromView(view);
    if (bv === null) return;
    const intent = this.decide(view, bv);
    if (intent === null) return;
    this.actedSeq = view.seq;
    this.send(intent);
  }

  private decide(view: View, bv: BotView): Intent | null {
    const r = view.round!;
    switch (bv.phase) {
      case 'dealing': {
        // Not on the last card, so the declaration lands before the window opens.
        if (r.dealt % bv.math.players !== bv.seat || r.dealt >= bv.math.hand - 1) return null;
        if (this.rng() >= DEAL_DECLARE_CHANCE) return null;
        const cards = botDeclare(bv, this.rng);
        return cards === null ? null : { t: 'declare', cards };
      }
      case 'declaring': {
        if (r.passed.indexOf(false) !== bv.seat) return null;
        const cards = botDeclare(bv, this.rng);
        return cards === null ? { t: 'pass' } : { t: 'declare', cards };
      }
      case 'burying':
        return { t: 'bury', cards: botBury(bv, this.rng) };
      case 'calling':
        return { t: 'call', calls: botCalls(bv, this.rng) };
      case 'playing':
        return { t: 'play', cards: botPlay(bv, this.rng) };
      case 'done':
        return null;
    }
  }
}
