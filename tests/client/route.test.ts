import { describe, expect, it } from 'vitest';
import { codeFromInput, parseRoute, roomPath } from '../../src/client/lib/route';

describe('routes', () => {
  it('parses routes', () => {
    expect(parseRoute('/')).toEqual({ name: 'home' });
    expect(parseRoute('/r/7kq4')).toEqual({ name: 'room', code: '7KQ4' });
    expect(parseRoute('/r/nope!')).toEqual({ name: 'home' });
    expect(roomPath('7KQ4')).toBe('/r/7KQ4');
  });

  it('sends anything that is not a room code home', () => {
    expect(parseRoute('')).toEqual({ name: 'home' });
    expect(parseRoute('/about')).toEqual({ name: 'home' });
    expect(parseRoute('/r/')).toEqual({ name: 'home' });
    expect(parseRoute('/r/7KQ')).toEqual({ name: 'home' }); // too short
    expect(parseRoute('/r/7KQ44')).toEqual({ name: 'home' }); // too long
    expect(parseRoute('/r/7KQO')).toEqual({ name: 'home' }); // O is not in the code alphabet
    expect(parseRoute('/r/7KQ1')).toEqual({ name: 'home' }); // nor is 1
    expect(parseRoute('/r/7KQ4/extra')).toEqual({ name: 'home' });
    expect(parseRoute('/x/r/7KQ4')).toEqual({ name: 'home' });
  });

  it('accepts a trailing slash on a room path', () => {
    expect(parseRoute('/r/7KQ4/')).toEqual({ name: 'room', code: '7KQ4' });
  });

  it('round-trips a room path', () => {
    for (const code of ['ABCD', '2345', 'ZZZZ', 'H7N9']) {
      expect(parseRoute(roomPath(code))).toEqual({ name: 'room', code });
    }
  });
});

describe('review probes', () => {
  it('upper-cases every letter of a lower-case invite link and rejects look-alike characters', () => {
    expect(parseRoute('/r/abcd')).toEqual({ name: 'room', code: 'ABCD' });
    expect(parseRoute('/r/h7n9/')).toEqual({ name: 'room', code: 'H7N9' });
    expect(parseRoute('/r/7kqi')).toEqual({ name: 'home' }); // I is not in the alphabet
    expect(parseRoute('/r/7kq0')).toEqual({ name: 'home' }); // nor is 0
  });

  it('reads a pasted link that carries a query or a hash', () => {
    expect(codeFromInput('https://cards.example/r/7kq4?debug=1')).toBe('7KQ4');
    expect(codeFromInput('https://cards.example/r/7KQ4#x')).toBe('7KQ4');
  });
});

describe('codeFromInput', () => {
  it('reads a typed code in any case, ignoring surrounding spaces', () => {
    expect(codeFromInput('7kq4')).toBe('7KQ4');
    expect(codeFromInput('  7KQ4 ')).toBe('7KQ4');
  });

  it('reads the code out of a pasted invite link', () => {
    expect(codeFromInput('https://cards.example/r/7kq4')).toBe('7KQ4');
    expect(codeFromInput('http://localhost:5173/r/H7N9/')).toBe('H7N9');
    expect(codeFromInput('cards.example/r/ABCD')).toBe('ABCD');
  });

  it('rejects anything else', () => {
    expect(codeFromInput('')).toBeNull();
    expect(codeFromInput('7KQ')).toBeNull();
    expect(codeFromInput('7KQO')).toBeNull();
    expect(codeFromInput('7K Q4')).toBeNull();
    expect(codeFromInput('https://cards.example/')).toBeNull();
    expect(codeFromInput('https://cards.example/r/7KQ44')).toBeNull();
  });
});
