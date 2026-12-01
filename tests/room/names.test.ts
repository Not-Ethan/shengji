import { describe, expect, it } from 'vitest';
import { cleanName, sameName } from '../../src/room/names';
import { CODE_ALPHABET, makeCode, normalizeCode } from '../../src/room/codes';
import { NAME_MAX } from '../../src/room/presets';
import { seeded } from './helpers';

describe('cleanName', () => {
  it('trims and collapses whitespace of every kind into single spaces', () => {
    expect(cleanName('  Wei  ')).toBe('Wei');
    expect(cleanName('Wei   Li')).toBe('Wei Li');
    expect(cleanName('\tWei\nLi\r\n')).toBe('Wei Li');
    expect(cleanName('梅　梅')).toBe('梅 梅'); // ideographic space
    expect(cleanName('a b')).toBe('a b'); // no-break space
  });

  it('removes control characters', () => {
    expect(cleanName('W\u0000e\u0007i\u007f')).toBe('Wei');
    expect(cleanName('a\u0085b\u009fc')).toBe('abc'); // C1 controls
    expect(cleanName('a \u0000 b')).toBe('a b'); // no double space left behind
  });

  it('removes invisible formatting characters that could disguise a name', () => {
    expect(cleanName('Dan‮evil')).toBe('Danevil'); // right-to-left override
    expect(cleanName('​Wei⁠')).toBe('Wei'); // zero-width space, word joiner
    expect(cleanName('W­ei')).toBe('Wei'); // soft hyphen
  });

  it('keeps emoji, including joined and flag sequences, and Chinese, as typed', () => {
    expect(cleanName('🙂Dan')).toBe('🙂Dan');
    expect(cleanName('梅梅')).toBe('梅梅');
    expect(cleanName('👩‍👩‍👧')).toBe('👩‍👩‍👧');
    expect(cleanName('🏳️‍🌈')).toBe('🏳️‍🌈');
    const england = '🏴\u{E0067}\u{E0062}\u{E0065}\u{E006E}\u{E0067}\u{E007F}';
    expect(cleanName(england)).toBe(england);
  });

  it('keeps markup literally (escaping is the client\'s job)', () => {
    expect(cleanName('<b>x</b>')).toBe('<b>x</b>');
    expect(cleanName('a & "b"')).toBe('a & "b"');
  });

  it(`cuts to ${NAME_MAX} code points, never leaving a space at the end`, () => {
    expect(NAME_MAX).toBe(16);
    expect(cleanName('x'.repeat(40))).toBe('x'.repeat(16));
    expect(cleanName('梅'.repeat(20))).toBe('梅'.repeat(16));
    // An emoji outside the BMP is one code point (two UTF-16 units) and is never split.
    expect(cleanName('🙂'.repeat(20))).toBe('🙂'.repeat(16));
    expect(Array.from(cleanName('🙂'.repeat(20)))).toHaveLength(16);
    expect(cleanName('a'.repeat(15) + ' bcd')).toBe('a'.repeat(15));
    expect(cleanName('  ' + 'y'.repeat(16) + 'z')).toBe('y'.repeat(16)); // trimmed before cutting
  });

  it('is empty when nothing visible is left', () => {
    expect(cleanName('')).toBe('');
    expect(cleanName('   ')).toBe('');
    expect(cleanName('\u0000\u0001\t\n')).toBe('');
    expect(cleanName('​​')).toBe('');
    expect(cleanName('‍')).toBe(''); // a lone joiner shows nothing
    expect(cleanName('️ ‍')).toBe('');
  });

  it('is idempotent', () => {
    for (const raw of ['  Wei  ', 'x'.repeat(40), '🙂Dan', 'a \u0000 b', 'a'.repeat(15) + ' bcd', '<b>x</b>']) {
      expect(cleanName(cleanName(raw))).toBe(cleanName(raw));
    }
  });
});

describe('sameName', () => {
  it('ignores case and full-width forms; spaces are already cleaned', () => {
    expect(sameName('Wei', 'wei')).toBe(true);
    expect(sameName('Wei', 'WEI')).toBe(true);
    expect(sameName('Wei', 'Ｗｅｉ')).toBe(true);
    expect(sameName(cleanName(' Wei  Li '), cleanName('wei li'))).toBe(true);
    expect(sameName('Wei', 'Wei2')).toBe(false);
    expect(sameName('梅梅', '梅')).toBe(false);
  });

  it('treats composed and decomposed accents as the same', () => {
    expect(sameName('René', 'René')).toBe(true);
  });
});

describe('room codes', () => {
  it('uses 32 characters without look-alikes', () => {
    expect(CODE_ALPHABET).toBe('ABCDEFGHJKLMNPQRSTUVWXYZ23456789');
    expect(new Set(CODE_ALPHABET).size).toBe(32);
    for (const lookAlike of ['I', 'O', '0', '1']) expect(CODE_ALPHABET).not.toContain(lookAlike);
  });

  it('makes 4-character codes from the alphabet with the rng it is given', () => {
    expect(makeCode(() => 0)).toBe('AAAA');
    expect(makeCode(() => 0.999999)).toBe('9999');
    const rng = seeded(42);
    const codes = Array.from({ length: 500 }, () => makeCode(rng));
    for (const code of codes) {
      expect(code).toMatch(/^[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{4}$/);
      expect(normalizeCode(code)).toBe(code);
    }
    expect(new Set(codes).size).toBeGreaterThan(450);
  });

  it('refuses an rng outside [0, 1)', () => {
    expect(() => makeCode(() => 1)).toThrow(RangeError);
    expect(() => makeCode(() => -0.1)).toThrow(RangeError);
    expect(() => makeCode(() => Number.NaN)).toThrow(RangeError);
  });

  it('normalizes what people type and refuses anything else', () => {
    expect(normalizeCode('7KQ4')).toBe('7KQ4');
    expect(normalizeCode('7kq4')).toBe('7KQ4');
    expect(normalizeCode(' 7kq4\n')).toBe('7KQ4');
    expect(normalizeCode('')).toBeNull();
    expect(normalizeCode('7KQ')).toBeNull();
    expect(normalizeCode('7KQ45')).toBeNull();
    expect(normalizeCode('7K Q4')).toBeNull();
    expect(normalizeCode('7K-4')).toBeNull();
    expect(normalizeCode('O0I1')).toBeNull(); // look-alikes are not in the alphabet
    expect(normalizeCode('７ＫＱ４')).toBeNull(); // full-width
  });
});
