import { describe, expect, it } from 'vitest';
import en from '../../src/client/i18n/en';
import zh from '../../src/client/i18n/zh';
import { detectLang, errorKey, translate } from '../../src/client/i18n/index';
import type { MsgKey } from '../../src/client/i18n/index';
import type { RoomError } from '../../src/room/types';

// The {placeholder} names in a template, sorted, with repeats kept.
function placeholders(template: string): string[] {
  return [...template.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();
}

const keys = Object.keys(en) as MsgKey[];

// Every RoomError literal, listed by hand. Typed as a Record so that a new
// error code without an entry here (or an entry that is not an error code) is a
// type error.
const ROOM_ERRORS: Record<RoomError, true> = {
  // room
  'bad-message': true,
  'no-room': true,
  'not-seated': true,
  'already-seated': true,
  'not-host': true,
  'wrong-phase': true,
  'name-empty': true,
  'name-taken': true,
  'room-full': true,
  'game-started': true,
  'seat-online': true,
  'no-such-player': true,
  'too-few-players': true,
  'bad-order': true,
  'bad-setting': true,
  // round
  'not-your-turn': true,
  'not-dealer': true,
  'bad-seat': true,
  'wrong-count': true,
  'not-in-hand': true,
  empty: true,
  'mixed-groups': true,
  // declarations
  'not-identical': true,
  'not-level-or-joker': true,
  'too-few-jokers': true,
  'not-stronger': true,
  'cannot-switch': true,
  // friend calls
  'wrong-number': true,
  'bad-kind': true,
  'bad-together': true,
  'bad-occurrence': true,
  duplicate: true,
  // following
  'must-follow': true,
  'must-play-all': true,
  'owes-structure': true,
};

describe('dictionaries', () => {
  it('has the same keys and placeholders in both languages', () => {
    expect(Object.keys(zh).sort()).toEqual(Object.keys(en).sort());
    for (const key of keys) {
      expect(placeholders(zh[key]), key).toEqual(placeholders(en[key]));
    }
  });

  it('has a non-empty text for every key, with no stray braces', () => {
    for (const dict of [en, zh]) {
      for (const key of keys) {
        const text = dict[key];
        expect(typeof text, key).toBe('string');
        expect(text.trim().length, key).toBeGreaterThan(0);
        expect(text.replace(/\{\w+\}/g, ''), key).not.toMatch(/[{}]/);
      }
    }
  });

  it('has a message for every room error', () => {
    for (const error of Object.keys(ROOM_ERRORS) as RoomError[]) {
      expect(errorKey(error)).toBe(`error.${error}`);
      expect(en, error).toHaveProperty([`error.${error}`]);
      expect(zh, error).toHaveProperty([`error.${error}`]);
      expect(translate('en', errorKey(error))).toBe(en[errorKey(error)]);
      expect(translate('zh', errorKey(error))).toBe(zh[errorKey(error)]);
    }
  });

  it('gives each room error its own message', () => {
    for (const dict of [en, zh]) {
      const texts = (Object.keys(ROOM_ERRORS) as RoomError[]).map((error) => dict[errorKey(error)]);
      expect(new Set(texts).size).toBe(texts.length);
    }
  });
});

// Plan Task 22c: the wording the final review settled (copy-1, 2, 3, 4, 5, 7, 11).
describe('the reviewed wording', () => {
  it('names which pair or which set of a call; in English the ordinals stay as they are', () => {
    const pairs = { first: ['1st', '第1对'], second: ['2nd', '第2对'], third: ['3rd', '第3对'], nth: ['{n}th', '第{n}对'], last: ['Last', '最后一对'] };
    const sets = { first: ['1st', '第1组'], second: ['2nd', '第2组'], third: ['3rd', '第3组'], nth: ['{n}th', '第{n}组'], last: ['Last', '最后一组'] };
    for (const [which, [enText, zhText]] of Object.entries(pairs)) {
      const key = `call.${which}Pair` as MsgKey;
      expect([en[key], zh[key]], key).toEqual([enText, zhText]);
    }
    for (const [which, [enText, zhText]] of Object.entries(sets)) {
      const key = `call.${which}Set` as MsgKey;
      expect([en[key], zh[key]], key).toEqual([enText, zhText]);
    }
    // Single cards are unchanged.
    expect([zh['call.first'], zh['call.second'], zh['call.nth'], zh['call.last']]).toEqual(['第1张', '第2张', '第{n}张', '最后一张']);
  });

  it('the friend-call picker, in Chinese', () => {
    expect(zh['call.which']).toBe('第几个');
    expect(zh['call.confirm']).toBe('确认叫朋友');
    expect(zh['call.hint.together']).toBe('你自己的牌不算。谁在一手牌里一起出了{ordinal}{card}（{count} 张），谁就成为你的朋友。');
    expect(en['call.which']).toBe('Which copy');
    expect(en['call.confirm']).toBe('Confirm calls');
  });

  it('the problems with a chosen play', () => {
    expect(translate('en', 'problem.tooMany', { n: 1, count: 1 })).toBe('1 too many: play 1, as many as were led.');
    expect(translate('en', 'problem.tooFew', { n: 2, count: 3 })).toBe('Choose 2 more: play 3, as many as were led.');
    expect(en['problem.follow']).toBe('You still have {group}, so you must play {group}. Level cards and jokers are trump.');
    expect(zh['problem.follow']).toBe('你还有{group}，必须出{group}。级牌和王都是主牌。');
    expect(en['problem.mixed']).toBe('A lead must be all one suit, or all trump. Level cards and jokers are trump.');
    expect(zh['problem.mixed']).toBe('先出的牌必须全是同一门，或者全是主牌。级牌和王都是主牌。');
    // The same reminder where a level card looks like the suit led but is not
    // (rules 7.1): at level 7 with 7♦ and 3♦ in hand, only the 3♦ is a diamond.
    expect(en['problem.playAll']).toBe('You must play all your {group}. Level cards and jokers are trump.');
    expect(zh['problem.playAll']).toBe('你的{group}必须全部出。级牌和王都是主牌。');
  });

  it('the trump before and after the deal', () => {
    expect(en['declare.none']).toBe('Nobody has declared yet');
    expect(translate('en', 'toast.trumpFlipped', { trump: 'no trump', name: 'Wei' })).toBe('Nobody declared, so the bottom cards set the trump: no trump. Wei deals.');
    expect(translate('en', 'toast.trumpFlippedYou', { trump: '♦' })).toBe('Nobody declared, so the bottom cards set the trump: ♦. You deal.');
    expect(translate('en', 'levels.trumpFlipped', { trump: '♦', cards: '3♠ 2♦' })).toBe('Trump from the bottom cards: ♦ (3♠ 2♦)');
  });

  // The organiser's choice: 底牌 is "bottom cards" on screen. ("Kitty" stays the
  // word in docs/rules.md and in the code.)
  it('底牌 is "bottom cards" in English, never "kitty"', () => {
    for (const key of keys) expect(en[key], key).not.toMatch(/kitty/i);
    expect(en['hint.burying']).toBe('{name} is burying the bottom cards.');
    expect(en['phase.revealed']).toBe('turned up from the bottom cards: {cards}');
    expect(en['bury.hintMarks']).toBe('Gold dots mark the {n} bottom cards. Tap cards to bury them.');
    expect(en['kitty.revealed']).toBe('Turned up from the bottom cards');
    expect(translate('en', 'end.kitty', { points: 30, multiplier: 2, bonus: 60 })).toBe('Bottom cards: 30 points × 2 = 60');
    expect(translate('en', 'end.kittyNone', { points: 30 })).toBe('Bottom cards: 30 points, not counted');
    expect(en['end.kittyCards']).toBe('Bottom cards');
    // Chinese is unchanged.
    expect([zh['end.kittyCards'], zh['hint.burying']]).toEqual(['底牌', '{name} 正在扣底。']);
  });

  it('the winners, the trick and the lead', () => {
    expect(translate('en', 'over.youShare', { names: 'Bo and Cy' })).toBe('You share the win with Bo and Cy!');
    expect(translate('zh', 'over.youShare', { names: 'Bo和Cy' })).toBe('你赢了！一起赢的还有Bo和Cy。');
    expect(zh['trick.led']).toBe('首家');
    expect(zh['trick.ledWinning']).toBe('首家 · 最大');
    expect(zh['hint.lead']).toBe('轮到你先出牌。出一手牌；同一门（或全是主牌）的几手一起出就是甩牌。');
  });
});

describe('translate', () => {
  it('fills placeholders', () => {
    expect(translate('en', 'join.title', { code: '7KQ4' })).toContain('7KQ4');
    expect(translate('zh', 'join.title', { code: '7KQ4' })).toContain('7KQ4');
    expect(translate('en', 'join.title', { code: '7KQ4' })).not.toContain('{code}');
  });

  it('fills numbers and leaves a placeholder without a value visible', () => {
    expect(translate('en', 'phase.round', { n: 3 })).toContain('3');
    expect(translate('en', 'phase.round')).toContain('{n}');
    expect(translate('en', 'phase.round', {})).toContain('{n}');
  });

  it('inserts values as given, without expanding braces inside them', () => {
    // One pass: a value that looks like a placeholder is not filled again.
    expect(translate('en', 'join.title', { code: '{code}' })).toBe(en['join.title']);
    // A function replacer: '$&' and friends are not replacement patterns.
    expect(translate('en', 'join.title', { code: '$&' })).toContain('$&');
    expect(translate('en', 'join.title', { code: '$&' })).not.toContain('{code}');
  });

  it('picks the dictionary by language', () => {
    expect(translate('en', 'home.create')).toBe(en['home.create']);
    expect(translate('zh', 'home.create')).toBe(zh['home.create']);
  });
});

describe('detectLang', () => {
  it('uses the saved choice first', () => {
    expect(detectLang('zh', 'en-US')).toBe('zh');
    expect(detectLang('en', 'zh-CN')).toBe('en');
  });

  it('ignores a saved value that is not a language', () => {
    expect(detectLang('fr', 'en-US')).toBe('en');
    expect(detectLang('', 'zh-CN')).toBe('zh');
  });

  it('defaults to Chinese for any Chinese browser language, else English', () => {
    expect(detectLang(null, 'zh')).toBe('zh');
    expect(detectLang(null, 'zh-CN')).toBe('zh');
    expect(detectLang(null, 'zh-TW')).toBe('zh');
    expect(detectLang(null, 'zh-Hans-CN')).toBe('zh');
    expect(detectLang(null, 'ZH-cn')).toBe('zh');
    expect(detectLang(null, 'en-GB')).toBe('en');
    expect(detectLang(null, 'fr')).toBe('en');
    expect(detectLang(null, '')).toBe('en');
    expect(detectLang(null, undefined)).toBe('en');
  });
});
