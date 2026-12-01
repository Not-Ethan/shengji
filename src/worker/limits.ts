// The server's limits: what keeps a runaway client, or a stranger who knows
// only the public address, from flooding a room or growing it without bound.
// None of them is ever reached in play. They bound one connection and one
// address, not a determined visitor: frames kept just under the budget, on
// socket after socket, can still use up a free plan's daily allowance (the
// README's "Strangers" says what happens then and what to switch on).
//
// Pure: nothing from cloudflare:workers and no Date.now(); the time is passed
// in, so the tests import this file directly.

export const SOCKET_BURST = 30;            // frames a socket may send at once
export const SOCKET_REFILL_PER_S = 10;     // and per second after that
export const FRAMES_BEFORE_HELLO = 5;      // frames a socket may send before an accepted hello
export const MAX_SOCKETS = 64;             // open sockets per room
export const CREATE_LIMIT = 6;             // rooms one address may create per CREATE_WINDOW_MS
export const CREATE_WINDOW_MS = 60_000;
export const CREATE_KEYS_MAX = 10_000;     // addresses the creation limiter remembers at most
export const ALARM_SLACK_MS = 24 * 60 * 60_000;

// ---------------------------------------------------------------------------
// Frames per socket: a token bucket.

export interface Bucket { tokens: number; at: number }

// Takes one token from the bucket after refilling it for the time since
// `bucket.at` (never above SOCKET_BURST). A missing bucket starts full. `ok` is
// false when it was empty. Time going backwards refills nothing, and the
// bucket keeps the later time so that no stretch of time is counted twice.
export function takeToken(bucket: Bucket | undefined, now: number): { ok: boolean; bucket: Bucket } {
  const from = bucket ?? { tokens: SOCKET_BURST, at: now };
  const at = Math.max(from.at, now);
  const tokens = Math.min(SOCKET_BURST, from.tokens + ((at - from.at) * SOCKET_REFILL_PER_S) / 1000);
  if (tokens < 1) return { ok: false, bucket: { tokens, at } };
  return { ok: true, bucket: { tokens: tokens - 1, at } };
}

// ---------------------------------------------------------------------------
// Rooms created per address.

// Rooms created per key (an address) in this isolate's memory. Approximate by
// nature: another isolate counts on its own. Each key has a fixed window that
// starts with its first creation; a refused creation is not counted. It
// forgets keys whose window has passed, and never holds more than
// CREATE_KEYS_MAX keys (past that the oldest window is forgotten first).
export class CreateLimiter {
  // A Map keeps insertion order, and a key is inserted afresh whenever its
  // window starts, so the oldest windows come first.
  private readonly windows = new Map<string, { start: number; count: number }>();

  // How many keys it remembers now.
  get size(): number {
    return this.windows.size;
  }

  allow(key: string, now: number): boolean {
    this.forget(now);
    const current = this.windows.get(key);
    if (current !== undefined && now - current.start < CREATE_WINDOW_MS) {
      if (current.count >= CREATE_LIMIT) return false;
      current.count++;
      return true;
    }
    this.windows.delete(key);
    if (this.windows.size >= CREATE_KEYS_MAX) {
      const oldest = this.windows.keys().next();
      if (!oldest.done) this.windows.delete(oldest.value);
    }
    this.windows.set(key, { start: now, count: 1 });
    return true;
  }

  private forget(now: number): void {
    for (const [key, window] of this.windows) {
      if (now - window.start < CREATE_WINDOW_MS) break;
      this.windows.delete(key);
    }
  }
}

// The key an address is counted under: the address itself, or "unknown"
// without one. An IPv6 address counts by its /64 network: one household (or
// one attacker) holds a whole /64 and could otherwise use a new address for
// every room. An IPv4 address written as IPv6 is the IPv4 address. Anything
// that does not parse is used as given.
export function createKey(address: string | null): string {
  const text = (address ?? '').trim();
  if (text === '') return 'unknown';
  if (!text.includes(':')) return text;
  const groups = ipv6Groups(text);
  if (groups === null) return text;
  if (groups.slice(0, 5).every((g) => g === 0) && groups[5] === 0xffff) {
    return [groups[6] >> 8, groups[6] & 0xff, groups[7] >> 8, groups[7] & 0xff].join('.');
  }
  return `${groups.slice(0, 4).map((g) => g.toString(16)).join(':')}::/64`;
}

const HEX_GROUP = /^[0-9a-f]{1,4}$/;

// The eight 16-bit groups of an IPv6 address, or null when it is not one.
function ipv6Groups(address: string): number[] | null {
  const zone = address.indexOf('%');
  const text = (zone >= 0 ? address.slice(0, zone) : address).toLowerCase();
  const halves = text.split('::');
  if (halves.length > 2) return null;
  const split = (half: string): string[] => (half === '' ? [] : half.split(':'));
  const head = split(halves[0]);
  const tail = halves.length === 2 ? split(halves[1]) : [];
  // An IPv4 address may end it, in place of the last two groups.
  const last = halves.length === 2 ? tail : head;
  if (last.length > 0 && last[last.length - 1].includes('.')) {
    const v4 = ipv4Bytes(last[last.length - 1]);
    if (v4 === null) return null;
    last.splice(-1, 1, ((v4[0] << 8) | v4[1]).toString(16), ((v4[2] << 8) | v4[3]).toString(16));
  }
  const given = head.length + tail.length;
  if (halves.length === 2 ? given > 7 : given !== 8) return null;
  const all = [...head, ...new Array<string>(8 - given).fill('0'), ...tail];
  if (!all.every((g) => HEX_GROUP.test(g))) return null;
  return all.map((g) => parseInt(g, 16));
}

function ipv4Bytes(text: string): number[] | null {
  const parts = text.split('.');
  if (parts.length !== 4 || !parts.every((p) => /^\d{1,3}$/.test(p))) return null;
  const bytes = parts.map(Number);
  return bytes.every((b) => b <= 255) ? bytes : null;
}

// ---------------------------------------------------------------------------
// The alarm.

// The time to set the alarm to, or null to leave it as it is.
// `wake` (a deal tick or the window's deadline) always wins: set it unless the
// alarm is already there. Otherwise the alarm only has to fire by `expiry`:
// leave an alarm that is set at or before `expiry` and no more than
// ALARM_SLACK_MS before it (it fires a little early and is set again then).
export function alarmToSet(current: number | null, wake: number | null, expiry: number): number | null {
  if (wake !== null) return current === wake ? null : wake;
  if (current !== null && current <= expiry && expiry - current <= ALARM_SLACK_MS) return null;
  return expiry;
}
