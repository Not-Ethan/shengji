import { describe, expect, it } from 'vitest';
import {
  MAX_HAND,
  MAX_PLAYERS,
  MIN_PLAYERS,
  allowedDecks,
  defaultDecks,
  resolveDecks,
  tableMath,
} from '../../src/engine/table';

const range = (from: number, to: number): number[] => Array.from({ length: to - from + 1 }, (_, i) => from + i);

describe('tableMath (docs/rules.md section 2)', () => {
  it.each([
    [4, 2, 4, 26, 1, 80, 40],
    [5, 2, 8, 20, 1, 80, 40],
    [6, 3, 6, 26, 2, 120, 60],
    [7, 3, 8, 22, 2, 120, 60],
    [8, 4, 8, 26, 3, 160, 80],
    [15, 7, 18, 24, 6, 280, 140],
  ])('N=%i D=%i', (n, d, kitty, hand, friends, threshold, step) => {
    expect(tableMath(n, d)).toMatchObject({ kitty, hand, friends, threshold, step, totalPoints: 100 * d });
  });

  it('returns every field, including players, decks and total cards', () => {
    expect(tableMath(4, 1)).toEqual({
      players: 4,
      decks: 1,
      totalCards: 54,
      kitty: 6,
      hand: 12,
      friends: 1,
      totalPoints: 100,
      threshold: 40,
      step: 20,
    });
    expect(tableMath(16, 8)).toEqual({
      players: 16,
      decks: 8,
      totalCards: 432,
      kitty: 16,
      hand: 26,
      friends: 7,
      totalPoints: 800,
      threshold: 320,
      step: 160,
    });
  });

  it('picks the smallest kitty K >= N that leaves a multiple of N, for every table the app can seat', () => {
    for (let n = MIN_PLAYERS; n <= MAX_PLAYERS; n++) {
      for (let d = 1; d <= 12; d++) {
        const m = tableMath(n, d);
        expect(m.totalCards).toBe(54 * d);
        expect(m.kitty).toBeGreaterThanOrEqual(n);
        expect((m.totalCards - m.kitty) % n).toBe(0);
        for (let k = n; k < m.kitty; k++) expect((m.totalCards - k) % n).not.toBe(0);
        expect(m.hand * n + m.kitty).toBe(m.totalCards);
        expect(m.hand).toBeGreaterThanOrEqual(1);
      }
    }
  });

  it('calls floor(N/2) - 1 friends, so the dealer side has at most floor(N/2) players', () => {
    for (let n = MIN_PLAYERS; n <= MAX_PLAYERS; n++) {
      const m = tableMath(n, defaultDecks(n));
      expect(m.friends).toBe(Math.floor(n / 2) - 1);
      expect(1 + m.friends).toBe(Math.floor(n / 2));
      expect(n - (1 + m.friends)).toBeGreaterThanOrEqual(1 + m.friends);
    }
  });

  it('scales points, threshold and step with the decks (two decks: T 80, S 40)', () => {
    for (let d = 1; d <= 8; d++) {
      expect(tableMath(16, d)).toMatchObject({ totalPoints: 100 * d, threshold: 40 * d, step: 20 * d });
    }
    expect(tableMath(6, 2)).toMatchObject({ threshold: 80, step: 40, friends: 2 });
  });

  it('rejects tables the app cannot seat and impossible deck counts', () => {
    expect(() => tableMath(3, 1)).toThrow();
    expect(() => tableMath(17, 8)).toThrow();
    expect(() => tableMath(4.5, 2)).toThrow();
    expect(() => tableMath(4, 0)).toThrow();
    expect(() => tableMath(4, -1)).toThrow();
    expect(() => tableMath(4, 1.5)).toThrow();
    expect(() => tableMath(Number.NaN, 2)).toThrow();
  });

  it('has the documented limits', () => {
    expect(MIN_PLAYERS).toBe(4);
    expect(MAX_PLAYERS).toBe(16);
    expect(MAX_HAND).toBe(33);
  });
});

describe('deck counts', () => {
  it('offers only deck counts that keep hands at 33 or fewer', () => {
    expect(allowedDecks(4)).toEqual([1, 2]);
    expect(allowedDecks(5)).toEqual([1, 2, 3]);
    expect(allowedDecks(6)).toEqual([1, 2, 3]);
    expect(allowedDecks(8)).toEqual([1, 2, 3, 4, 5]);
    for (let n = 4; n <= 16; n++) expect(allowedDecks(n)).toContain(defaultDecks(n));
  });

  it('allows exactly the D in 1..12 with 1 <= hand <= 33, ascending', () => {
    for (let n = MIN_PLAYERS; n <= MAX_PLAYERS; n++) {
      const expected = range(1, 12).filter((d) => {
        const { hand } = tableMath(n, d);
        return hand >= 1 && hand <= MAX_HAND;
      });
      expect(allowedDecks(n)).toEqual(expected);
    }
    expect(allowedDecks(16)).toEqual(range(1, 10));
    expect(allowedDecks(12)).toEqual(range(1, 7));
  });

  it('defaults to floor(N/2) decks, which always gives hands of 26 or fewer', () => {
    for (let n = MIN_PLAYERS; n <= MAX_PLAYERS; n++) {
      expect(defaultDecks(n)).toBe(Math.floor(n / 2));
      expect(tableMath(n, defaultDecks(n)).hand).toBeLessThanOrEqual(26);
    }
  });

  it('resolves the decks setting', () => {
    expect(resolveDecks('auto', 6)).toBe(3);
    expect(resolveDecks(1, 4)).toBe(1);
    expect(resolveDecks(3, 4)).toBe(2);
  });

  it('keeps every allowed setting and falls back to the default for anything else', () => {
    for (let n = MIN_PLAYERS; n <= MAX_PLAYERS; n++) {
      expect(resolveDecks('auto', n)).toBe(defaultDecks(n));
      for (const d of allowedDecks(n)) expect(resolveDecks(d, n)).toBe(d);
      for (const bad of [0, -1, 1.5, 13, 99, Number.NaN, Math.max(...allowedDecks(n)) + 1]) {
        expect(resolveDecks(bad, n)).toBe(defaultDecks(n));
      }
    }
  });

  it('rejects player counts the app cannot seat', () => {
    for (const n of [3, 17, 4.5]) {
      expect(() => allowedDecks(n)).toThrow();
      expect(() => defaultDecks(n)).toThrow();
      expect(() => resolveDecks('auto', n)).toThrow();
    }
  });
});

describe('review probes', () => {
  // Every expectation below was worked out by hand from docs/rules.md section 2,
  // not from the implementation's formula.
  it('offers these deck counts for every table size (worked by hand)', () => {
    const expected: Record<number, number[]> = {
      4: [1, 2],
      5: [1, 2, 3],
      6: [1, 2, 3],
      7: range(1, 4),
      8: range(1, 5),
      9: range(1, 5),
      10: range(1, 6),
      11: range(1, 7),
      12: range(1, 7),
      13: range(1, 8),
      14: range(1, 9),
      15: range(1, 9),
      16: range(1, 10),
    };
    for (let n = MIN_PLAYERS; n <= MAX_PLAYERS; n++) expect(allowedDecks(n), `N=${n}`).toEqual(expected[n]);
  });

  it('allows a hand of exactly 33 and nothing larger', () => {
    // 11 players, 7 decks: 378 cards, K = 11 + 378 mod 11 = 15, H = 363 / 11 = 33.
    expect(tableMath(11, 7)).toMatchObject({ kitty: 15, hand: 33 });
    expect(allowedDecks(11)).toContain(7);
    expect(resolveDecks(7, 11)).toBe(7);
    // 14 players, 9 decks: 486 cards, K = 14 + 10 = 24, H = 462 / 14 = 33.
    expect(tableMath(14, 9)).toMatchObject({ kitty: 24, hand: 33 });
    expect(resolveDecks(9, 14)).toBe(9);
    // One more deck pushes both past 33, so the setting falls back to floor(N/2).
    expect(tableMath(11, 8).hand).toBe(38);
    expect(resolveDecks(8, 11)).toBe(5);
    expect(tableMath(14, 10).hand).toBe(37);
    expect(resolveDecks(10, 14)).toBe(7);
  });

  it('never uses an empty kitty: when N divides 54D the kitty is N cards', () => {
    expect(tableMath(6, 1)).toMatchObject({ totalCards: 54, kitty: 6, hand: 8 });
    expect(tableMath(9, 1)).toMatchObject({ kitty: 9, hand: 5 });
    expect(tableMath(4, 4)).toMatchObject({ kitty: 4, hand: 53 });
    expect(tableMath(16, 8)).toMatchObject({ kitty: 16, hand: 26 });
  });

  it('gives these kitty and hand sizes at the default deck count (worked by hand)', () => {
    // [N, D, K, H]
    const rows: [number, number, number, number][] = [
      [4, 2, 4, 26], [5, 2, 8, 20], [6, 3, 6, 26], [7, 3, 8, 22], [8, 4, 8, 26],
      [9, 4, 9, 23], [10, 5, 10, 26], [11, 5, 17, 23], [12, 6, 12, 26], [13, 6, 25, 23],
      [14, 7, 14, 26], [15, 7, 18, 24], [16, 8, 16, 26],
    ];
    for (const [n, d, kitty, hand] of rows) {
      expect(defaultDecks(n), `N=${n}`).toBe(d);
      expect(tableMath(n, d), `N=${n}`).toMatchObject({ kitty, hand });
    }
  });

  it('handles the smallest and largest tables (16 players, 1 deck: kitty 22, 2 cards each)', () => {
    expect(tableMath(16, 1)).toMatchObject({ kitty: 22, hand: 2, friends: 7 });
    expect(tableMath(16, 10)).toMatchObject({ kitty: 28, hand: 32 });
    expect(tableMath(13, 1)).toMatchObject({ kitty: 15, hand: 3 });
    expect(tableMath(5, 3)).toMatchObject({ kitty: 7, hand: 31 });
  });

  it('gives the odd player to the attackers', () => {
    expect(tableMath(5, 2).friends).toBe(1); // dealer side 2, attackers 3
    expect(tableMath(7, 3).friends).toBe(2); // dealer side 3, attackers 4
    expect(tableMath(15, 7).friends).toBe(6); // dealer side 7, attackers 8
    expect(tableMath(4, 2).friends).toBe(1); // 2 v 2
  });

  it('returns plain JSON that survives a round trip', () => {
    const m = tableMath(15, 7);
    expect(JSON.parse(JSON.stringify(m))).toEqual(m);
    expect(Object.values(m).every((v) => Number.isInteger(v))).toBe(true);
  });

  it('returns a fresh allowedDecks array each call', () => {
    const a = allowedDecks(8);
    a.push(99);
    expect(allowedDecks(8)).toEqual(range(1, 5));
  });
});
