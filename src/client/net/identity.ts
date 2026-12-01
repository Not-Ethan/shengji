// What this device remembers: its secret token (which maps it back to its seat
// in any room it joined, design 7.1), the last name typed, and the language.
// Storage can be missing or throw (private browsing, blocked cookies), so every
// access is guarded and the token falls back to one kept for this page.

import { TOKEN_MAX } from '../../room/presets';

const TOKEN_KEY = 'shengji.token';
const NAME_KEY = 'shengji.name';

// A saved token the server will accept; anything else is replaced.
const TOKEN_SHAPE = new RegExp(`^[A-Za-z0-9_-]{16,${TOKEN_MAX}}$`);

let pageToken: string | null = null;

export function readLocal(key: string): string | null {
  try {
    return globalThis.localStorage?.getItem(key) ?? null;
  } catch {
    return null;
  }
}

export function writeLocal(key: string, value: string): void {
  try {
    globalThis.localStorage?.setItem(key, value);
  } catch {
    // Not saved; the value still works for this page.
  }
}

// 128 random bits as 32 hex digits. crypto.getRandomValues works on plain-http
// pages too (randomUUID needs a secure context), e.g. a phone on the LAN in dev.
function newToken(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

export function getToken(): string {
  const saved = readLocal(TOKEN_KEY);
  if (saved !== null && TOKEN_SHAPE.test(saved)) {
    pageToken = saved;
    return saved;
  }
  const token = pageToken ?? newToken();
  pageToken = token;
  writeLocal(TOKEN_KEY, token);
  return token;
}

export function getSavedName(): string {
  return readLocal(NAME_KEY) ?? '';
}

export function saveName(name: string): void {
  writeLocal(NAME_KEY, name);
}
