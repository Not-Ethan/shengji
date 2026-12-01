// Room timings and limits (design 7.1–7.3). The dealing-speed numbers are the
// builder's call, listed in design section 12.

import type { Speed } from './types';

// Time per card while dealing, and the declaration window after the deal.
export const SPEEDS: Record<Speed, { tickMs: number; windowMs: number }> = {
  fast: { tickMs: 250, windowMs: 6000 },
  normal: { tickMs: 500, windowMs: 10000 },
  slow: { tickMs: 900, windowMs: 15000 },
  verySlow: { tickMs: 1500, windowMs: 20000 },
};

// Clients ping this often; a connection silent for DEAD_AFTER_MS counts as gone.
export const HEARTBEAT_MS = 10_000;
export const DEAD_AFTER_MS = 30_000;

// A room with no activity for this long is deleted.
export const ROOM_TTL_MS = 30 * 24 * 60 * 60 * 1000;

// A room nobody sits in is kept for an hour after its last change.
export const EMPTY_ROOM_TTL_MS = 60 * 60_000;

// Devices remembered per seat: the first, and the newest seven (design 7.1).
export const SEAT_TOKENS_MAX = 8;

// The longest name, in code points.
export const NAME_MAX = 16;

// The longest device token a hello may carry.
export const TOKEN_MAX = 128;

// How many notices the room keeps (the most recent).
export const NOTICES_MAX = 5;
