// The server's limits (src/worker/limits.ts): pure functions of the time they
// are given, so they are tested here directly, without the Workers runtime.

import { describe, expect, it } from 'vitest';
import {
  ALARM_SLACK_MS,
  CREATE_KEYS_MAX,
  CREATE_LIMIT,
  CREATE_WINDOW_MS,
  CreateLimiter,
  FRAMES_BEFORE_HELLO,
  MAX_SOCKETS,
  SOCKET_BURST,
  SOCKET_REFILL_PER_S,
  alarmToSet,
  createKey,
  takeToken,
} from '../../src/worker/limits';
import type { Bucket } from '../../src/worker/limits';

const T = 1_000_000;

// Takes tokens one at a time at `now` until refused; the number taken and the bucket.
function drain(bucket: Bucket | undefined, now: number): { taken: number; bucket: Bucket } {
  let b = bucket;
  for (let taken = 0; taken < 10_000; taken++) {
    const r = takeToken(b, now);
    if (!r.ok) return { taken, bucket: r.bucket };
    b = r.bucket;
  }
  throw new Error('the bucket never ran dry');
}

describe('the numbers', () => {
  it('are the ones the plan gives', () => {
    expect(SOCKET_BURST).toBe(30);
    expect(SOCKET_REFILL_PER_S).toBe(10);
    expect(FRAMES_BEFORE_HELLO).toBe(5);
    expect(MAX_SOCKETS).toBe(64);
    expect(CREATE_LIMIT).toBe(6);
    expect(CREATE_WINDOW_MS).toBe(60_000);
    expect(CREATE_KEYS_MAX).toBe(10_000);
    expect(ALARM_SLACK_MS).toBe(24 * 60 * 60_000);
  });
});

describe('takeToken', () => {
  it('a new bucket allows SOCKET_BURST frames at one instant and refuses the next', () => {
    let b: Bucket | undefined;
    for (let i = 0; i < SOCKET_BURST; i++) {
      const r = takeToken(b, T);
      expect(r.ok, `frame ${i + 1}`).toBe(true);
      b = r.bucket;
    }
    const refused = takeToken(b, T);
    expect(refused.ok).toBe(false);
    // Refused again at the same instant: nothing was owed in between.
    expect(takeToken(refused.bucket, T).ok).toBe(false);
  });

  it('one second later it allows SOCKET_REFILL_PER_S more, and then refuses', () => {
    const empty = drain(undefined, T);
    expect(empty.taken).toBe(SOCKET_BURST);
    const later = drain(empty.bucket, T + 1000);
    expect(later.taken).toBe(SOCKET_REFILL_PER_S);
    // A tenth of a second gives one frame.
    expect(drain(later.bucket, T + 1100).taken).toBe(1);
  });

  it('a steady SOCKET_REFILL_PER_S frames a second is never refused, however long it goes on', () => {
    let b: Bucket | undefined;
    const every = 1000 / SOCKET_REFILL_PER_S;
    for (let i = 0; i < 5000; i++) {
      const r = takeToken(b, T + i * every);
      expect(r.ok).toBe(true);
      b = r.bucket;
    }
  });

  it('never holds more than the burst, however long it was left alone', () => {
    const empty = drain(undefined, T);
    const rested = drain(empty.bucket, T + 3_600_000);
    expect(rested.taken).toBe(SOCKET_BURST);
    // A bucket that was never emptied does not pile up either.
    const one = takeToken(undefined, T);
    expect(one.bucket.tokens).toBeLessThanOrEqual(SOCKET_BURST);
    expect(drain(one.bucket, T + 10 * 60_000).taken).toBe(SOCKET_BURST);
  });

  it('time going backwards refills nothing, and the lost time is not counted twice', () => {
    const empty = drain(undefined, T);
    expect(takeToken(empty.bucket, T - 5000).ok).toBe(false);
    const back = takeToken(empty.bucket, T - 5000);
    // Back at T + 1000 the bucket holds what one second gives, no more.
    expect(drain(back.bucket, T + 1000).taken).toBe(SOCKET_REFILL_PER_S);
  });

  it('is plain data that survives a JSON round trip', () => {
    const r = takeToken(undefined, T);
    expect(JSON.parse(JSON.stringify(r.bucket))).toEqual(r.bucket);
    expect(r.bucket).toEqual({ tokens: SOCKET_BURST - 1, at: T });
  });
});

describe('CreateLimiter', () => {
  it('the seventh creation in a minute is refused; the first of the next window is allowed', () => {
    const limiter = new CreateLimiter();
    for (let i = 0; i < CREATE_LIMIT; i++) expect(limiter.allow('198.51.100.7', T + i * 1000), `creation ${i + 1}`).toBe(true);
    expect(limiter.allow('198.51.100.7', T + 10_000)).toBe(false);
    expect(limiter.allow('198.51.100.7', T + CREATE_WINDOW_MS - 1)).toBe(false);
    expect(limiter.allow('198.51.100.7', T + CREATE_WINDOW_MS)).toBe(true);
    // The new window counts afresh.
    for (let i = 1; i < CREATE_LIMIT; i++) expect(limiter.allow('198.51.100.7', T + CREATE_WINDOW_MS + i)).toBe(true);
    expect(limiter.allow('198.51.100.7', T + CREATE_WINDOW_MS + 100)).toBe(false);
  });

  it('a refused creation does not count, so steady creation at the limit is never locked out', () => {
    const limiter = new CreateLimiter();
    for (let window = 0; window < 5; window++) {
      const start = T + window * CREATE_WINDOW_MS;
      for (let i = 0; i < CREATE_LIMIT; i++) expect(limiter.allow('k', start + i)).toBe(true);
      for (let i = 0; i < 20; i++) expect(limiter.allow('k', start + 100 + i)).toBe(false);
    }
  });

  it('keys are counted apart', () => {
    const limiter = new CreateLimiter();
    for (let i = 0; i < CREATE_LIMIT; i++) expect(limiter.allow('a', T)).toBe(true);
    expect(limiter.allow('a', T)).toBe(false);
    for (let i = 0; i < CREATE_LIMIT; i++) expect(limiter.allow('b', T)).toBe(true);
    expect(limiter.allow('b', T)).toBe(false);
    expect(limiter.allow('c', T)).toBe(true);
  });

  it('forgets keys whose window has passed', () => {
    const limiter = new CreateLimiter();
    for (let i = 0; i < 100; i++) limiter.allow(`old-${i}`, T + i);
    expect(limiter.size).toBe(100);
    limiter.allow('new', T + CREATE_WINDOW_MS + 100);
    expect(limiter.size).toBe(1);
  });

  it(`never holds more than its cap of keys (${CREATE_KEYS_MAX}), even when every key is new and inside the window`, () => {
    const limiter = new CreateLimiter();
    let biggest = 0;
    for (let i = 0; i < CREATE_KEYS_MAX * 2 + 7; i++) {
      expect(limiter.allow(`key-${i}`, T + (i % 1000))).toBe(true);
      biggest = Math.max(biggest, limiter.size);
    }
    expect(biggest).toBe(CREATE_KEYS_MAX);
    expect(limiter.size).toBe(CREATE_KEYS_MAX);
    // A key still remembered is still counted.
    const last = `key-${CREATE_KEYS_MAX * 2 + 6}`;
    for (let i = 1; i < CREATE_LIMIT; i++) expect(limiter.allow(last, T + 2000)).toBe(true);
    expect(limiter.allow(last, T + 2000)).toBe(false);
  });

  it('time going backwards does not open a new window', () => {
    const limiter = new CreateLimiter();
    for (let i = 0; i < CREATE_LIMIT; i++) expect(limiter.allow('k', T)).toBe(true);
    expect(limiter.allow('k', T - CREATE_WINDOW_MS * 5)).toBe(false);
  });
});

describe('createKey', () => {
  it('is the address, or "unknown" without one', () => {
    expect(createKey('203.0.113.9')).toBe('203.0.113.9');
    expect(createKey(null)).toBe('unknown');
    expect(createKey('')).toBe('unknown');
    expect(createKey('  198.51.100.1  ')).toBe('198.51.100.1');
  });

  it('counts an IPv6 address by its /64 network, which one household or one attacker holds whole', () => {
    expect(createKey('2001:db8:1:2:aaaa:bbbb:cccc:dddd')).toBe('2001:db8:1:2::/64');
    expect(createKey('2001:DB8:1:2::1')).toBe('2001:db8:1:2::/64');
    expect(createKey('2001:db8:0001:0002:0:0:0:9')).toBe('2001:db8:1:2::/64');
    // Zeros compressed inside the network part.
    expect(createKey('2001:db8::1')).toBe('2001:db8:0:0::/64');
    expect(createKey('::1')).toBe('0:0:0:0::/64');
    expect(createKey('fe80::1:2:3:4')).toBe('fe80:0:0:0::/64');
    // IPv4 written as IPv6 is the IPv4 address.
    expect(createKey('::ffff:203.0.113.9')).toBe('203.0.113.9');
    // Two addresses of one /64 share a count; another /64 does not.
    const limiter = new CreateLimiter();
    for (let i = 0; i < CREATE_LIMIT; i++) expect(limiter.allow(createKey(`2001:db8:1:2::${i + 1}`), T)).toBe(true);
    expect(limiter.allow(createKey('2001:db8:1:2:ffff::'), T)).toBe(false);
    expect(limiter.allow(createKey('2001:db8:1:3::1'), T)).toBe(true);
  });

  it('a malformed address is kept as given, never thrown on', () => {
    expect(createKey('not an address')).toBe('not an address');
    expect(createKey('1:2:3')).toBe('1:2:3');
    expect(createKey('1::2::3')).toBe('1::2::3');
  });
});

describe('alarmToSet', () => {
  const EXPIRY = T + 30 * 24 * 60 * 60_000;

  it('a wake time is set unless the alarm is already there', () => {
    expect(alarmToSet(null, T + 250, EXPIRY)).toBe(T + 250);
    expect(alarmToSet(T + 250, T + 250, EXPIRY)).toBeNull();
    expect(alarmToSet(T + 500, T + 250, EXPIRY)).toBe(T + 250);
    expect(alarmToSet(EXPIRY, T + 250, EXPIRY)).toBe(T + 250);
    expect(alarmToSet(T + 100, T + 250, EXPIRY)).toBe(T + 250);
  });

  it('with no wake and no alarm: the expiry', () => {
    expect(alarmToSet(null, null, EXPIRY)).toBe(EXPIRY);
  });

  it('with no wake and an alarm later than the expiry: the expiry', () => {
    expect(alarmToSet(EXPIRY + 1, null, EXPIRY)).toBe(EXPIRY);
    expect(alarmToSet(EXPIRY + 30 * 24 * 60 * 60_000, null, EXPIRY)).toBe(EXPIRY);
  });

  it('with no wake and an alarm at or up to a day before the expiry: leave it', () => {
    expect(alarmToSet(EXPIRY, null, EXPIRY)).toBeNull();
    expect(alarmToSet(EXPIRY - 1, null, EXPIRY)).toBeNull();
    expect(alarmToSet(EXPIRY - ALARM_SLACK_MS, null, EXPIRY)).toBeNull();
  });

  it('with no wake and an alarm more than a day before the expiry: the expiry', () => {
    expect(alarmToSet(EXPIRY - ALARM_SLACK_MS - 1, null, EXPIRY)).toBe(EXPIRY);
    // A deal tick or a window deadline left over from earlier.
    expect(alarmToSet(T + 250, null, EXPIRY)).toBe(EXPIRY);
  });

  it('moves after moves a second apart leave the alarm alone once it is set', () => {
    let alarm: number | null = null;
    let writes = 0;
    for (let move = 0; move < 1000; move++) {
      const at = alarmToSet(alarm, null, T + move * 1000 + 30 * 24 * 60 * 60_000);
      if (at !== null) {
        alarm = at;
        writes++;
      }
    }
    expect(writes).toBe(1);
  });
});

describe('review probes', () => {
  it('takeToken refills by fractions: an empty bucket gives nothing after 50 ms and one frame after 100 ms', () => {
    const empty = drain(undefined, T);
    expect(takeToken(empty.bucket, T + 50).ok).toBe(false);
    const half = takeToken(empty.bucket, T + 50).bucket;
    // The half token from the first 50 ms is kept, so 50 ms more completes it.
    expect(takeToken(half, T + 100).ok).toBe(true);
    expect(drain(empty.bucket, T + 100).taken).toBe(1);
  });

  it('takeToken never takes from a bucket it was not given: the input bucket is left as it was', () => {
    const b: Bucket = { tokens: 3, at: T };
    const copy = { ...b };
    takeToken(b, T + 500);
    expect(b).toEqual(copy);
  });

  it('CreateLimiter forgets an old key without forgetting a later key still inside its window', () => {
    const limiter = new CreateLimiter();
    expect(limiter.allow('old', T)).toBe(true);
    for (let i = 0; i < CREATE_LIMIT; i++) expect(limiter.allow('busy', T + 30_000)).toBe(true);
    // A minute after `old` began, `busy` is still inside its own window.
    expect(limiter.allow('busy', T + CREATE_WINDOW_MS + 1)).toBe(false);
    expect(limiter.size).toBe(1);
    expect(limiter.allow('busy', T + 30_000 + CREATE_WINDOW_MS)).toBe(true);
  });

  it('createKey: IPv4-mapped IPv6 in hex or capitals is the IPv4 address; a zone id is dropped; malformed text is kept', () => {
    expect(createKey('::ffff:cb00:7109')).toBe('203.0.113.9');
    expect(createKey('::FFFF:203.0.113.9')).toBe('203.0.113.9');
    expect(createKey('0:0:0:0:0:ffff:203.0.113.9')).toBe('203.0.113.9');
    expect(createKey('fe80::1%eth0')).toBe('fe80:0:0:0::/64');
    expect(createKey('1:2:3:4:5:6:7:8:9')).toBe('1:2:3:4:5:6:7:8:9');
    expect(createKey('::ffff:999.1.1.1')).toBe('::ffff:999.1.1.1');
    expect(createKey('12345::1')).toBe('12345::1');
  });

  it('alarmToSet: a room that just became empty (expiry an hour away) moves a thirty-day alarm in to the hour', () => {
    const now = T + 5 * 24 * 60 * 60_000;
    const oldExpiry = T + 30 * 24 * 60 * 60_000;
    expect(alarmToSet(oldExpiry, null, now + 60 * 60_000)).toBe(now + 60 * 60_000);
    // And an alarm set at the hour is left there by later checks.
    expect(alarmToSet(now + 60 * 60_000, null, now + 60 * 60_000)).toBeNull();
  });

  it('alarmToSet: inside the alarm handler (no alarm set) there is always an answer, never null', () => {
    expect(alarmToSet(null, null, T)).toBe(T);
    expect(alarmToSet(null, T + 1, T + ALARM_SLACK_MS)).toBe(T + 1);
  });
});
