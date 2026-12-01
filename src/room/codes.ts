// Room codes: 4 characters from an alphabet without look-alikes (no I, O, 0
// or 1), design 7.1. The invite link carries the code.

export const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const CODE_LENGTH = 4;

// rng() must return a number in [0, 1).
export function makeCode(rng: () => number): string {
  let code = '';
  for (let i = 0; i < CODE_LENGTH; i++) {
    const r = rng();
    if (!(r >= 0 && r < 1)) throw new RangeError(`rng() must return a number in [0, 1), got ${r}`);
    code += CODE_ALPHABET[Math.floor(r * CODE_ALPHABET.length)];
  }
  return code;
}

// What someone typed or pasted, as a code: surrounding whitespace dropped and
// upper-cased; null unless that is exactly 4 characters of the alphabet.
export function normalizeCode(raw: string): string | null {
  const code = raw.trim().toUpperCase();
  if (code.length !== CODE_LENGTH) return null;
  for (const ch of code) if (!CODE_ALPHABET.includes(ch)) return null;
  return code;
}
