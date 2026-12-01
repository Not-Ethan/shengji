// The five declare buttons (plan Task 19; rules 6.1–6.2; design 5.4): one per
// suit and no-trump, each with the declarations the viewer could make with it
// right now, strongest first, and the cards each one would show.

import { describe, expect, it } from 'vitest';
import en from '../../src/client/i18n/en';
import zh from '../../src/client/i18n/zh';
import { translate } from '../../src/client/i18n/index';
import { suitGlyph } from '../../src/client/lib/cardLabel';
import { declareButtons, declareHint } from '../../src/client/lib/declareButtons';
import { hintText } from '../../src/client/lib/hint';
import type { DeclareButton } from '../../src/client/lib/declareButtons';
import { kindOf } from '../../src/engine/index';
import type { CardId, Declaration } from '../../src/engine/index';
import type { RoundView, View } from '../../src/room/types';
import { c, k } from '../helpers';

// A round view for the viewer in seat 0 of four, at level 7, while the cards are dealt.
function roundOf(hand: CardId[], extra: Partial<RoundView> = {}): RoundView {
  return {
    phase: 'dealing',
    level: 7,
    levels: [7, 7, 7, 7],
    trump: null,
    dealer: null,
    firstRound: true,
    dealt: hand.length,
    handSizes: [hand.length, hand.length, hand.length, hand.length],
    hand,
    kittySize: 8,
    kittyTaken: [],
    buried: [],
    kittyRevealed: [],
    declarations: [],
    passed: [false, false, false, false],
    declareEndsAt: null,
    calls: [],
    friends: [],
    piles: [0, 0, 0, 0],
    caught: 0,
    turn: null,
    trick: null,
    lastTrick: null,
    tricksPlayed: 0,
    result: null,
    ...extra,
  };
}

const HAND = c('7S 7S 7D SJ SJ BJ BJ 3H');

// Each button's choices as text: "×2" for level cards, "small ×2" / "big ×2" for jokers.
function summary(buttons: DeclareButton[]): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  for (const b of buttons) {
    out[b.id] = b.choices.map((ch) => (ch.kind === k('SJ') ? 'small ' : ch.kind === k('BJ') ? 'big ' : '') + `×${ch.count}`);
  }
  return out;
}

describe('declareButtons', () => {
  it('always gives five buttons, in the order S H C D NT', () => {
    for (const round of [roundOf(HAND), roundOf([]), roundOf(HAND, { phase: 'playing' })]) {
      expect(declareButtons(round, 0).map((b) => b.id)).toEqual(['S', 'H', 'C', 'D', 'NT']);
    }
  });

  it('with no standing declaration: every declaration the hand can make, strongest first', () => {
    expect(summary(declareButtons(roundOf(HAND), 0))).toEqual({
      S: ['×2', '×1'],
      H: [],
      C: [],
      D: ['×1'],
      NT: ['big ×2', 'small ×2'],
    });
  });

  it('against another seat\'s single 7♥: only what overrides it', () => {
    const standing: Declaration = { seat: 2, kind: k('7H'), count: 1 };
    expect(summary(declareButtons(roundOf(HAND, { declarations: [standing] }), 0))).toEqual({
      S: ['×2'],
      H: [],
      C: [],
      D: [],
      NT: ['big ×2', 'small ×2'],
    });
  });

  it('the viewer\'s own single 7♠ standing: only reinforcing it', () => {
    const standing: Declaration = { seat: 0, kind: k('7S'), count: 1 };
    expect(summary(declareButtons(roundOf(HAND, { declarations: [standing] }), 0))).toEqual({
      S: ['×2'],
      H: [],
      C: [],
      D: [],
      NT: [],
    });
  });

  it('nothing outside the deal and the declaration window', () => {
    for (const phase of ['burying', 'calling', 'playing', 'done'] as const) {
      const buttons = declareButtons(roundOf(HAND, { phase, trump: 'S', dealer: 0 }), 0);
      expect(buttons.every((b) => b.choices.length === 0), phase).toBe(true);
    }
  });

  it('the declaration window works like the deal', () => {
    expect(summary(declareButtons(roundOf(HAND, { phase: 'declaring', declareEndsAt: 5000 }), 0)).S).toEqual(['×2', '×1']);
  });

  it('each choice names exactly the cards to show: that many distinct ids of its kind from the hand', () => {
    for (const b of declareButtons(roundOf(HAND), 0)) {
      for (const ch of b.choices) {
        expect(ch.cards).toHaveLength(ch.count);
        expect(new Set(ch.cards).size).toBe(ch.count);
        for (const id of ch.cards) {
          expect(HAND).toContain(id);
          expect(kindOf(id)).toBe(ch.kind);
        }
      }
    }
  });

  it('three decks: more cards first, then big jokers before small', () => {
    const hand = c('SJ SJ SJ BJ BJ 4C');
    expect(summary(declareButtons(roundOf(hand), 0)).NT).toEqual(['small ×3', 'big ×2', 'small ×2']);
  });

  it('against big jokers ×2: level cards need three, small jokers cannot', () => {
    const standing: Declaration = { seat: 1, kind: k('BJ'), count: 2 };
    const hand = c('7S 7S 7S 7H 7H SJ SJ');
    expect(summary(declareButtons(roundOf(hand, { declarations: [standing] }), 0))).toEqual({
      S: ['×3'],
      H: [],
      C: [],
      D: [],
      NT: [],
    });
  });

  it('the standing declarer with big jokers may only add more big jokers', () => {
    const standing: Declaration = { seat: 0, kind: k('BJ'), count: 2 };
    const hand = c('BJ BJ BJ SJ SJ SJ 7S 7S 7S 7S');
    expect(summary(declareButtons(roundOf(hand, { declarations: [standing] }), 0))).toEqual({
      S: [],
      H: [],
      C: [],
      D: [],
      NT: ['big ×3'],
    });
  });

  it('the latest declaration is the standing one', () => {
    const declarations: Declaration[] = [
      { seat: 0, kind: k('7S'), count: 1 },
      { seat: 3, kind: k('7C'), count: 2 },
    ];
    expect(summary(declareButtons(roundOf(HAND, { declarations }), 0))).toEqual({ S: [], H: [], C: [], D: [], NT: ['big ×2', 'small ×2'] });
  });

  it('a single joker never lights no-trump', () => {
    expect(summary(declareButtons(roundOf(c('SJ BJ 3H 4H')), 0)).NT).toEqual([]);
  });
});

// The hint line while the cards are dealt and the window is open.
function viewOf(round: RoundView): View {
  return {
    build: 'test',
    seq: 1,
    code: '7KQ4',
    phase: 'round',
    you: { id: 'p0', seat: 0, isHost: true },
    hostId: 'p0',
    players: ['Jo', 'Lin', 'Wei', 'Mei'].map((name, i) => ({ id: `p${i}`, name, level: 7, online: true })),
    settings: { decks: 'auto', speed: 'normal' },
    decks: 2,
    allowedDecks: [1, 2],
    math: { players: 4, decks: 2, totalCards: 108, kitty: 4, hand: 26, friends: 1, totalPoints: 200, threshold: 80, step: 40 },
    canJoin: false,
    claimable: [],
    roundNumber: 1,
    round,
    winners: null,
    notices: [],
  };
}

describe('declareHint', () => {
  it('offers the strongest declaration the viewer can make first', () => {
    const hint = declareHint(viewOf(roundOf(HAND)));
    expect(hint.key).toBe('hint.canDeclare');
    expect(hint.params).toEqual({ cardKey: 'card.bigJoker', count: 2 });
    expect(hintText('en', hint)).toBe(translate('en', 'hint.canDeclare', { card: en['card.bigJoker'], count: 2 }));
    expect(hintText('zh', hint)).toContain(zh['card.bigJoker']);
  });

  it('says what an override beats, and whose declaration it is', () => {
    const hint = declareHint(viewOf(roundOf(c('7S 7S 3H'), { declarations: [{ seat: 1, kind: k('7H'), count: 1 }] })));
    expect(hint.key).toBe('hint.canOverride');
    expect(hint.params).toEqual({ name: 'Lin', card: '7' + suitGlyph('S'), count: 2, standingCard: '7' + suitGlyph('H'), standingCount: 1 });
  });

  it('a standing declarer holding more copies can reinforce', () => {
    const hint = declareHint(viewOf(roundOf(c('7S 7S 3H'), { declarations: [{ seat: 0, kind: k('7S'), count: 1 }] })));
    expect(hint.key).toBe('hint.canReinforce');
    expect(hint.params).toEqual({ card: '7' + suitGlyph('S'), count: 2 });
  });

  it('otherwise the deal\'s progress, the first round saying who will deal', () => {
    const first = declareHint(viewOf(roundOf(c('3H 4H'), { dealt: 2 })));
    expect(first).toEqual({ key: 'hint.dealingFirst', params: { dealt: 2, hand: 26 } });
    const later = declareHint(viewOf(roundOf(c('3H 4H'), { dealt: 2, firstRound: false, dealer: 1 })));
    expect(later).toEqual({ key: 'hint.dealing', params: { dealt: 2, hand: 26 } });
  });

  it('in the window: closing soon, or that the viewer has passed', () => {
    expect(declareHint(viewOf(roundOf(c('3H 4H'), { phase: 'declaring' }))).key).toBe('hint.declaring');
    const passed = roundOf(HAND, { phase: 'declaring', passed: [true, false, false, false] });
    expect(declareHint(viewOf(passed)).key).toBe('hint.passed');
  });
});

// Rules 6.1–6.2 edge cases the plan's examples do not reach.
describe('review probes', () => {
  it('an overridden player may override back, with level cards or with jokers of the same count (6.2)', () => {
    const declarations: Declaration[] = [
      { seat: 0, kind: k('7S'), count: 1 },
      { seat: 1, kind: k('7H'), count: 2 },
    ];
    const hand = c('7S 7S 7S SJ SJ 3D');
    expect(summary(declareButtons(roundOf(hand, { declarations }), 0))).toEqual({
      S: ['×3'],
      H: [],
      C: [],
      D: [],
      NT: ['small ×2'],
    });
  });

  it('another player may override in the same suit with more copies, never with as many', () => {
    const single: Declaration = { seat: 1, kind: k('7H'), count: 1 };
    expect(summary(declareButtons(roundOf(c('7H 7H 3S'), { declarations: [single] }), 0)).H).toEqual(['×2']);
    const pair: Declaration = { seat: 1, kind: k('7H'), count: 2 };
    expect(summary(declareButtons(roundOf(c('7H 7H 3S'), { declarations: [pair] }), 0)).H).toEqual([]);
  });

  it('level A and level 2: the level cards are the aces, or the twos', () => {
    expect(summary(declareButtons(roundOf(c('AS AS AH KS 7S'), { level: 14 }), 0))).toEqual({
      S: ['×2', '×1'],
      H: ['×1'],
      C: [],
      D: [],
      NT: [],
    });
    expect(summary(declareButtons(roundOf(c('2D 2D 2D AD'), { level: 2 }), 0)).D).toEqual(['×3', '×2', '×1']);
  });

  it('four decks: the standing declarer with a pair may reinforce with three or four', () => {
    const standing: Declaration = { seat: 0, kind: k('7S'), count: 2 };
    const hand = c('7S 7S 7S 7S 7H 7H 7H BJ BJ BJ');
    expect(summary(declareButtons(roundOf(hand, { declarations: [standing] }), 0))).toEqual({
      S: ['×4', '×3'],
      H: [],
      C: [],
      D: [],
      NT: [],
    });
    for (const ch of declareButtons(roundOf(hand, { declarations: [standing] }), 0)[0].choices) {
      expect(new Set(ch.cards).size).toBe(ch.count);
    }
  });

  it('against small jokers: big jokers of the same count, or more level cards; never as many level cards', () => {
    const standing: Declaration = { seat: 2, kind: k('SJ'), count: 3 };
    const hand = c('7S 7S 7S BJ BJ BJ SJ SJ SJ 7D 7D 7D 7D');
    expect(summary(declareButtons(roundOf(hand, { declarations: [standing] }), 0))).toEqual({
      S: [],
      H: [],
      C: [],
      D: ['×4'],
      NT: ['big ×3'],
    });
  });

  it('a player who has passed may still declare: the buttons stay lit (6.3; the engine accepts it)', () => {
    const r = roundOf(HAND, { phase: 'declaring', passed: [true, false, false, false], declareEndsAt: 5000 });
    expect(summary(declareButtons(r, 0)).S).toEqual(['×2', '×1']);
  });

  it('a viewer without a seat has nothing to declare', () => {
    expect(declareButtons(roundOf(HAND), -1).every((b) => b.choices.length === 0)).toBe(true);
  });

  it('each button holds only its own cards: a suit button its level card, no-trump only jokers', () => {
    const hand = c('7S 7H 7H 7C 7C 7C 7D SJ SJ BJ BJ BJ');
    for (const b of declareButtons(roundOf(hand), 0)) {
      for (const ch of b.choices) {
        if (b.id === 'NT') expect([k('SJ'), k('BJ')]).toContain(ch.kind);
        else expect(ch.kind).toBe(k(`7${b.id}`));
      }
    }
  });
});
