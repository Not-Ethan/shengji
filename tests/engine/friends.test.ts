import { describe, expect, it } from 'vitest';
import { BIG_JOKER, SMALL_JOKER, kindOf } from '../../src/engine/cards';
import type { CardId } from '../../src/engine/cards';
import { applyPlay, checkCalls, startCalls } from '../../src/engine/friends';
import type { Call, CallState } from '../../src/engine/friends';
import { tableMath } from '../../src/engine/table';
import { c, k } from '../helpers';

const m2 = tableMath(6, 2); // 2 friends, 2 decks
const call = (text: string, together = 1, occurrence: number | 'last' = 1): Call => ({ kind: k(text), together, occurrence });
const empty = [[], [], [], [], [], []] as CardId[][];
const play = (calls: CallState[], seat: number, text: string, friends: number[] = [], handsAfter = empty) =>
  applyPlay(calls, { seat, played: c(text), dealer: 0, friends, handsAfter });

describe('the plan examples', () => {
  it('validates calls', () => {
    expect(checkCalls([call('AH'), call('AC')], m2)).toEqual({ ok: true });
    expect(checkCalls([call('AH')], m2)).toEqual({ ok: false, error: 'wrong-number' });
    expect(checkCalls([call('AH'), call('AH')], m2)).toEqual({ ok: false, error: 'duplicate' });
    expect(checkCalls([call('AH'), call('AH', 1, 2)], m2)).toEqual({ ok: true });
    expect(checkCalls([call('AH', 3), call('AC')], m2)).toEqual({ ok: false, error: 'bad-together' });
    expect(checkCalls([call('AH', 2, 2), call('AC')], m2)).toEqual({ ok: false, error: 'bad-occurrence' });
    expect(checkCalls([call('AH', 2, 'last'), call('AC')], m2)).toEqual({ ok: false, error: 'bad-occurrence' });
    expect(checkCalls([call('BJ', 1, 'last'), call('AC', 2, 1)], m2)).toEqual({ ok: true });
  });

  it('records whether the dealer holds the card', () => {
    expect(startCalls([call('AH'), call('AC')], c('AH 3D')).map((s) => s.dealerHolds)).toEqual([true, false]);
  });

  it('the first eligible player to play the card becomes the friend', () => {
    const s = startCalls([call('AH'), call('AC')], []);
    expect(play(s, 0, 'AH').answered).toBeNull(); // the dealer's copies never count
    const r = play(s, 2, 'AH 3D');
    expect(r.answered).toBe(0);
    expect(r.calls[0]).toMatchObject({ friend: 2 });
  });

  it('counts occurrences, and a pair played together counts twice for a single-card call', () => {
    let s = startCalls([call('AH', 1, 2), call('AC')], []);
    const a = play(s, 2, 'AH');
    expect(a.answered).toBeNull();
    s = a.calls;
    expect(s[0].count).toBe(1);
    expect(play(s, 3, 'AH').answered).toBe(0);
    expect(play(startCalls([call('AH', 1, 2), call('AC')], []), 4, 'AH AH').answered).toBe(0);
  });

  it('pair calls need both copies from one player in one play', () => {
    let s = startCalls([call('KH', 2), call('AC')], []);
    s = play(s, 1, 'KH 3D').calls;
    s = play(s, 2, 'KH').calls;
    expect(s[0]).toMatchObject({ count: 0, friend: null });
    expect(play(s, 3, 'KH KH 9S').answered).toBe(0);
  });

  it('one player cannot answer two calls, and an answering play adds nothing elsewhere', () => {
    const both = play(startCalls([call('KS'), call('AH')], []), 3, 'KS AH');
    expect(both.answered).toBe(0);
    expect(both.calls[1]).toMatchObject({ count: 0, friend: null });
    let s = play(startCalls([call('KS'), call('AH', 1, 2)], []), 3, 'KS AH').calls;
    expect(s[1].count).toBe(0);
    s = play(s, 3, 'AH', [3]).calls;
    expect(s[1].count).toBe(0); // friends' copies do not count
    s = play(s, 4, 'AH', [3]).calls;
    expect(s[1].count).toBe(1);
    expect(play(s, 5, 'AH', [3]).answered).toBe(1);
  });

  it('"last" needs a copy in the play and none left outside the dealer', () => {
    const s = startCalls([call('3C', 1, 'last'), call('AH')], []);
    const still = [[], [], c('3C'), [], [], []];
    expect(play(s, 1, '3C', [], still).answered).toBeNull();
    expect(play(s, 2, '3C', [], empty).answered).toBe(0);
    expect(play(s, 2, '4C', [], empty).answered).toBeNull(); // no copy in the play
    const dealerOnly = [c('3C'), [], [], [], [], []];
    expect(play(s, 2, '3C', [], dealerOnly).answered).toBe(0); // the dealer's copies are ignored
    expect(play(s, 2, '3C', [2], empty).answered).toBeNull(); // already a friend
  });
});

describe('checking calls', () => {
  const m3 = tableMath(8, 3); // 3 friends, 3 decks
  const ac = call('AC');
  const as = call('AS');

  it('needs exactly as many calls as the table has friends', () => {
    expect(checkCalls([], m2)).toEqual({ ok: false, error: 'wrong-number' });
    expect(checkCalls([call('AH'), call('AC'), call('AS')], m2)).toEqual({ ok: false, error: 'wrong-number' });
    expect(checkCalls([call('AH')], tableMath(4, 2))).toEqual({ ok: true });
    expect(checkCalls([call('AH'), ac, as], m3)).toEqual({ ok: true });
  });

  it('accepts any card, jokers and trump included, and nothing else', () => {
    expect(checkCalls([{ kind: SMALL_JOKER, together: 1, occurrence: 1 }, ac], m2)).toEqual({ ok: true });
    expect(checkCalls([{ kind: BIG_JOKER, together: 2, occurrence: 1 }, ac], m2)).toEqual({ ok: true });
    expect(checkCalls([{ kind: 0, together: 1, occurrence: 1 }, ac], m2)).toEqual({ ok: true }); // 2S
    for (const kind of [54, -1, 1.5, Number.NaN]) {
      expect(checkCalls([{ kind, together: 1, occurrence: 1 }, ac], m2)).toEqual({ ok: false, error: 'bad-kind' });
    }
  });

  it('allows 1 up to D copies played together', () => {
    expect(checkCalls([call('AH', 3), ac, as], m3)).toEqual({ ok: true });
    for (const together of [0, 4, -1, 1.5]) {
      expect(checkCalls([call('AH', together), ac, as], m3)).toEqual({ ok: false, error: 'bad-together' });
    }
  });

  it('allows occurrences 1 up to floor(D / together)', () => {
    expect(checkCalls([call('AH', 1, 3), ac, as], m3)).toEqual({ ok: true });
    expect(checkCalls([call('AH', 1, 4), ac, as], m3)).toEqual({ ok: false, error: 'bad-occurrence' });
    expect(checkCalls([call('AH', 2, 1), ac, as], m3)).toEqual({ ok: true });
    expect(checkCalls([call('AH', 2, 2), ac, as], m3)).toEqual({ ok: false, error: 'bad-occurrence' }); // floor(3 / 2) = 1
    expect(checkCalls([call('AH', 3, 1), ac, as], m3)).toEqual({ ok: true });
    for (const occurrence of [0, -1, 1.5]) {
      expect(checkCalls([call('AH', 1, occurrence), ac, as], m3)).toEqual({ ok: false, error: 'bad-occurrence' });
    }
    const m8 = tableMath(16, 8);
    const others = [call('AC'), call('AS'), call('AD'), call('KC'), call('KS'), call('KD')];
    expect(checkCalls([call('AH', 2, 4), ...others], m8)).toEqual({ ok: true });
    expect(checkCalls([call('AH', 3, 2), ...others], m8)).toEqual({ ok: true });
    expect(checkCalls([call('AH', 3, 3), ...others], m8)).toEqual({ ok: false, error: 'bad-occurrence' });
  });

  it('offers "last" only for single cards', () => {
    expect(checkCalls([call('AH', 1, 'last'), ac, as], m3)).toEqual({ ok: true });
    expect(checkCalls([call('AH', 3, 'last'), ac, as], m3)).toEqual({ ok: false, error: 'bad-occurrence' });
    expect(checkCalls([call('3C', 1, 'last')], tableMath(4, 1))).toEqual({ ok: true });
  });

  it('rejects only calls that are exactly the same', () => {
    expect(checkCalls([call('AH', 1, 'last'), call('AH', 1, 'last')], m2)).toEqual({ ok: false, error: 'duplicate' });
    expect(checkCalls([call('AH', 1, 'last'), call('AH', 1, 2)], m2)).toEqual({ ok: true });
    expect(checkCalls([call('AH', 1, 1), call('AH', 2, 1)], m2)).toEqual({ ok: true });
    expect(checkCalls([call('AH'), ac, call('AH')], m3)).toEqual({ ok: false, error: 'duplicate' });
  });

  it('reports a malformed call before a duplicate', () => {
    expect(checkCalls([call('AH'), call('AH'), call('AS', 4)], m3)).toEqual({ ok: false, error: 'bad-together' });
  });
});

describe('starting the calls', () => {
  it('starts every call unanswered with a count of zero', () => {
    const s = startCalls([call('AH', 1, 2), call('SJ', 2, 1), call('3C', 1, 'last')], c('SJ 4D'));
    expect(s).toEqual([
      { kind: k('AH'), together: 1, occurrence: 2, count: 0, friend: null, dealerHolds: false },
      { kind: k('SJ'), together: 2, occurrence: 1, count: 0, friend: null, dealerHolds: true },
      { kind: k('3C'), together: 1, occurrence: 'last', count: 0, friend: null, dealerHolds: false },
    ]);
    expect(JSON.parse(JSON.stringify(s))).toEqual(s);
  });

  it('looks at the kind, so any copy of the card counts as held', () => {
    expect(startCalls([call('AH')], c('3D AH AH').slice(2)).map((s) => s.dealerHolds)).toEqual([true]); // the second deck's AH
  });

  it('keeps only the call fields', () => {
    const extra = { ...call('AH'), note: 'x' } as Call;
    expect(Object.keys(startCalls([extra], [])[0]).sort()).toEqual(['count', 'dealerHolds', 'friend', 'kind', 'occurrence', 'together']);
  });
});

describe('applying plays', () => {
  it('does not mutate its input, and the result survives JSON', () => {
    const s = startCalls([call('AH', 1, 2), call('KS')], []);
    const before = JSON.parse(JSON.stringify(s));
    const handsAfter = [c('AH'), [], [], [], [], []];
    const played = c('AH 3D');
    const r1 = applyPlay(s, { seat: 2, played, dealer: 0, friends: [], handsAfter });
    const r2 = applyPlay(r1.calls, { seat: 3, played: c('KS'), dealer: 0, friends: [], handsAfter });
    expect(s).toEqual(before);
    expect(r1.calls[0].count).toBe(1);
    expect(r2.calls[1].friend).toBe(3);
    expect(r1.calls[1].friend).toBeNull();
    expect(JSON.parse(JSON.stringify(r2))).toEqual(r2);
  });

  it('changes nothing for the dealer, whose copies never count', () => {
    const s = startCalls([call('AH', 1, 2), call('KS')], c('AH AH KS'));
    const r = play(s, 0, 'AH AH KS');
    expect(r).toEqual({ calls: s, answered: null });
  });

  it('counts the dealer by the dealer argument, not by seat 0', () => {
    const s = startCalls([call('AH'), call('KS')], []);
    const asDealer = applyPlay(s, { seat: 3, played: c('AH'), dealer: 3, friends: [], handsAfter: empty });
    expect(asDealer.answered).toBeNull();
    const notDealer = applyPlay(s, { seat: 0, played: c('AH'), dealer: 3, friends: [], handsAfter: empty });
    expect(notDealer.answered).toBe(0);
    expect(notDealer.calls[0].friend).toBe(0);
  });

  it('a player who already answered a call cannot answer another, even if not passed in friends', () => {
    let s = startCalls([call('KS'), call('AH')], []);
    s = play(s, 3, 'KS').calls;
    expect(s[0].friend).toBe(3);
    const r = play(s, 3, 'AH');
    expect(r.answered).toBeNull();
    expect(r.calls[1]).toMatchObject({ count: 0, friend: null });
  });

  it('an answered call stays with its friend', () => {
    let s = startCalls([call('AH'), call('KS')], []);
    s = play(s, 2, 'AH').calls;
    const r = play(s, 4, 'AH', [2]);
    expect(r.answered).toBeNull();
    expect(r.calls[0]).toEqual(s[0]);
    expect(r.calls[0].friend).toBe(2);
  });

  it('a play that answers nothing adds to every unanswered call it holds copies of', () => {
    let s = startCalls([call('AH', 1, 2), call('KS', 1, 2)], []);
    s = play(s, 1, 'AH KS 3D').calls;
    expect(s.map((x) => x.count)).toEqual([1, 1]);
    expect(s.map((x) => x.friend)).toEqual([null, null]);
    const r = play(s, 2, 'KS');
    expect(r.answered).toBe(1);
    expect(r.calls[0]).toMatchObject({ count: 1, friend: null });
  });

  it('a later call can be answered while an earlier one is only added to, and then the earlier one gets nothing', () => {
    const s = startCalls([call('AH', 1, 2), call('KS')], []);
    const r = play(s, 3, 'AH KS');
    expect(r.answered).toBe(1);
    expect(r.calls[0]).toMatchObject({ count: 0, friend: null });
    expect(r.calls[1]).toMatchObject({ friend: 3 });
  });

  it('counts floor(k / together) occurrences for wider calls', () => {
    const m4 = { dealer: 0, friends: [], handsAfter: [[], [], [], [], [], [], [], []] as CardId[][] };
    // three copies of a pair call count once
    let s = startCalls([call('QD', 2, 2), call('AH')], []);
    let r = applyPlay(s, { ...m4, seat: 1, played: c('QD QD QD') });
    expect(r.answered).toBeNull();
    expect(r.calls[0].count).toBe(1);
    r = applyPlay(r.calls, { ...m4, seat: 2, played: c('QD QD') });
    expect(r.answered).toBe(0);
    // four copies of a pair call answer the second pair at once
    s = startCalls([call('QD', 2, 2), call('AH')], []);
    expect(applyPlay(s, { ...m4, seat: 1, played: c('QD QD QD QD') }).answered).toBe(0);
    // a triple call: two copies count for nothing
    s = startCalls([call('QD', 3, 1), call('AH')], []);
    r = applyPlay(s, { ...m4, seat: 1, played: c('QD QD 5D') });
    expect(r.answered).toBeNull();
    expect(r.calls[0].count).toBe(0);
    expect(applyPlay(r.calls, { ...m4, seat: 2, played: c('QD QD QD') }).answered).toBe(0);
  });

  it('counts copies in any shape, including cards thrown off', () => {
    const s = startCalls([call('BJ', 2), call('AH')], []);
    expect(play(s, 4, 'BJ 3H BJ 4C').answered).toBe(0);
  });

  it('a "last" call is never added to and is not answered by a friend playing the last outside copy', () => {
    let s = startCalls([call('3C', 1, 'last'), call('AH', 1, 2)], []);
    const still = [[], [], [], [], c('3C'), []];
    let r = play(s, 2, '3C AH', [], still);
    expect(r.answered).toBeNull();
    expect(r.calls.map((x) => x.count)).toEqual([0, 1]);
    s = r.calls;
    s = play(s, 4, 'AH').calls; // seat 4 answers the AH call and becomes a friend
    expect(s[1].friend).toBe(4);
    r = play(s, 4, '3C', [4], empty); // the last outside copy, played by a friend
    expect(r.answered).toBeNull();
    expect(r.calls[0]).toMatchObject({ count: 0, friend: null });
  });

  it('the player who still holds another copy after playing one has not played the last', () => {
    const s = startCalls([call('3C', 1, 'last'), call('AH')], []);
    const ownCopy = [[], [], c('3C'), [], [], []];
    expect(play(s, 2, '3C', [], ownCopy).answered).toBeNull();
    expect(play(s, 2, '3C 3C', [], empty).answered).toBe(0);
  });

  it('a play answering a "last" call adds nothing to the other calls', () => {
    const s = startCalls([call('3C', 1, 'last'), call('AH', 1, 2)], []);
    const r = play(s, 5, '3C AH', [], empty);
    expect(r.answered).toBe(0);
    expect(r.calls[0].friend).toBe(5);
    expect(r.calls[1]).toMatchObject({ count: 0, friend: null });
  });
});

describe('review probes', () => {
  const six = (): CardId[][] => [[], [], [], [], [], []];

  it('only identical cards count: off-suit level cards of other suits, and the other joker, are not copies', () => {
    // rules 3: identical = same suit and rank, or both small / both big jokers; 8: 7H 7D share a position but are not a pair
    let s = startCalls([call('7H', 1, 2), call('BJ')], []);
    let r = play(s, 2, '7D 7C 7S SJ SJ');
    expect(r.answered).toBeNull();
    expect(r.calls.map((x) => x.count)).toEqual([0, 0]);
    s = r.calls;
    r = play(s, 3, '7H 7D');
    expect(r.answered).toBeNull();
    expect(r.calls[0].count).toBe(1);
    expect(play(r.calls, 4, 'BJ').answered).toBe(1);
  });

  it('a level-2 or ace call is matched by kind only', () => {
    const s = startCalls([call('2S'), call('AD')], []);
    expect(play(s, 1, '2H 2C 2D AS AH AC').answered).toBeNull();
    expect(play(s, 1, '2S').answered).toBe(0);
    expect(play(s, 1, 'AD').answered).toBe(1);
  });

  it('the dealer at the last seat: seat 0 is eligible and the dealer is skipped for "last"', () => {
    const s = startCalls([call('3C', 1, 'last'), call('AH')], c('3C'));
    const dealerHolds = six();
    dealerHolds[5] = c('3C');
    const r0 = applyPlay(s, { seat: 0, played: c('3C'), dealer: 5, friends: [], handsAfter: dealerHolds });
    expect(r0.answered).toBe(0);
    expect(r0.calls[0].friend).toBe(0);
    // with the dealer at seat 5, a copy held at seat 0 blocks the call
    const seat0Holds = six();
    seat0Holds[0] = c('3C');
    expect(applyPlay(s, { seat: 1, played: c('3C'), dealer: 5, friends: [], handsAfter: seat0Holds }).answered).toBeNull();
    // the dealer's own play never answers
    expect(applyPlay(s, { seat: 5, played: c('3C AH'), dealer: 5, friends: [], handsAfter: six() }).answered).toBeNull();
  });

  it('"last": a copy still held by a friend blocks the call', () => {
    // rules 10.2: answered only when no player other than the dealer holds a copy
    const s = startCalls([call('AH'), call('3C', 1, 'last')], []);
    const friendHolds = six();
    friendHolds[3] = c('3C');
    const r = play(s, 2, '3C', [3], friendHolds);
    expect(r.answered).toBeNull();
    expect(r.calls[1]).toMatchObject({ count: 0, friend: null });
  });

  it('"last" with three decks: only the play after which no outside copy remains answers', () => {
    let s = startCalls([call('3C', 1, 'last'), call('AH')], []);
    const h1 = six();
    h1[4] = c('3C');
    let r = play(s, 1, '3C', [], h1);
    expect(r.answered).toBeNull();
    s = r.calls;
    r = play(s, 4, '3C', [], six());
    expect(r.answered).toBe(0);
    expect(r.calls[0].friend).toBe(4);
  });

  it('a later "last" call answered while an earlier numbered call would only be added to: the earlier gets nothing', () => {
    const s = startCalls([call('AH', 1, 2), call('3C', 1, 'last')], []);
    const r = play(s, 2, 'AH 3C', [], six());
    expect(r.answered).toBe(1);
    expect(r.calls[0]).toMatchObject({ count: 0, friend: null });
    expect(r.calls[1]).toMatchObject({ friend: 2 });
  });

  it('two calls on one card, "last" first: the last copy answers "last", and the numbered call still counts it', () => {
    // rules 10.2: a call on the same card with the same number together counts up to the answering copy
    let s = startCalls([call('3C', 1, 'last'), call('3C', 1, 2)], []);
    const stillOut = six();
    stillOut[2] = c('3C');
    let r = play(s, 1, '3C', [], stillOut);
    expect(r.answered).toBeNull();
    expect(r.calls.map((x) => x.count)).toEqual([0, 1]);
    s = r.calls;
    r = play(s, 2, '3C', [], six());
    expect(r.answered).toBe(0);
    expect(r.calls[0]).toMatchObject({ count: 0, friend: 2 });
    expect(r.calls[1]).toMatchObject({ count: 2, friend: null }); // passed, but no outside copy is left to answer it
  });

  it('an earlier numbered call takes the play that holds the last outside copy; the "last" call is then never answered', () => {
    let s = startCalls([call('AH'), call('3C', 1, 'last')], []);
    let r = play(s, 2, 'AH 3C', [], six());
    expect(r.answered).toBe(0);
    expect(r.calls[1]).toMatchObject({ friend: null });
    s = r.calls;
    // only the dealer holds copies now; the dealer's play never answers
    const dealerOnly = six();
    r = play(s, 0, '3C', [2], dealerOnly);
    expect(r.answered).toBeNull();
    expect(r.calls[1].friend).toBeNull();
  });

  it('a four-of-a-kind call with four decks needs four copies in one play', () => {
    let s = startCalls([call('QD', 4, 1), call('AH')], []);
    let r = play(s, 1, 'QD QD QD 5D');
    expect(r.answered).toBeNull();
    expect(r.calls[0].count).toBe(0);
    s = r.calls;
    r = play(s, 2, 'QD QD QD QD');
    expect(r.answered).toBe(0);
    expect(r.calls[0].friend).toBe(2);
  });

  it('eight decks, 4th pair: occurrences add up across players and plays', () => {
    let s = startCalls([call('QD', 2, 4), call('AH')], []);
    let r = play(s, 1, 'QD QD QD'); // 1
    expect(r.answered).toBeNull();
    s = r.calls;
    r = play(s, 2, 'QD QD QD QD'); // 2 more → 3
    expect(r.answered).toBeNull();
    expect(r.calls[0].count).toBe(3);
    s = r.calls;
    r = play(s, 3, 'QD'); // 0
    expect(r.answered).toBeNull();
    expect(r.calls[0].count).toBe(3);
    s = r.calls;
    r = play(s, 4, 'QD QD');
    expect(r.answered).toBe(0);
    expect(r.calls[0].friend).toBe(4);
  });

  it('an empty play and a play with no called card change nothing', () => {
    const s = startCalls([call('AH', 1, 2), call('3C', 1, 'last')], []);
    expect(play(s, 1, '', [], six())).toEqual({ calls: s, answered: null });
    expect(play(s, 1, '4D 5D', [], six())).toEqual({ calls: s, answered: null });
  });

  it('once every call is answered, nothing changes', () => {
    let s = startCalls([call('AH'), call('KS')], []);
    s = play(s, 1, 'AH').calls;
    s = play(s, 2, 'KS', [1]).calls;
    expect(play(s, 3, 'AH KS', [1, 2])).toEqual({ calls: s, answered: null });
  });

  it('an answering play gives nothing to a call on another card, which stays below its occurrence', () => {
    let s = startCalls([call('AH', 1, 3), call('KS', 1, 2)], []);
    s = play(s, 1, 'AH KS').calls; // [1, 1]
    s = play(s, 2, 'AH AH KS').calls; // answers AH (1 + 2 >= 3); KS gets nothing
    expect(s[0].friend).toBe(2);
    expect(s[1]).toMatchObject({ count: 1, friend: null });
    for (const x of s) if (x.friend === null && x.occurrence !== 'last') expect(x.count).toBeLessThan(x.occurrence as number);
  });

  it('startCalls and applyPlay do not mutate their inputs and return fresh objects', () => {
    const calls = [call('AH', 1, 2), call('KS')];
    const callsBefore = JSON.parse(JSON.stringify(calls));
    const hand = c('AH 3D');
    const s = startCalls(calls, hand);
    expect(calls).toEqual(callsBefore);
    expect(hand).toEqual(c('AH 3D'));
    expect(startCalls([], hand)).toEqual([]);
    const r = applyPlay(s, { seat: 2, played: c('AH'), dealer: 0, friends: [], handsAfter: six() });
    r.calls[0].count = 99;
    expect(s[0].count).toBe(0);
    const ineligible = applyPlay(s, { seat: 0, played: c('AH'), dealer: 0, friends: [], handsAfter: six() });
    ineligible.calls[0].count = 99;
    expect(s[0].count).toBe(0);
  });

  it('checkCalls: a numbered call and a "last" call on the same card with one deck are not duplicates', () => {
    const m1 = tableMath(6, 1); // 2 friends, 1 deck
    expect(checkCalls([call('3C', 1, 1), call('3C', 1, 'last')], m1)).toEqual({ ok: true });
    expect(checkCalls([call('3C', 1, 2), call('AH')], m1)).toEqual({ ok: false, error: 'bad-occurrence' });
    expect(checkCalls([call('3C', 2, 1), call('AH')], m1)).toEqual({ ok: false, error: 'bad-together' });
  });

  it('checkCalls rejects occurrence values that are neither an integer nor exactly "last"', () => {
    for (const occurrence of ['LAST', 'Last', '1', null, undefined, Number.POSITIVE_INFINITY]) {
      const bad = { kind: k('AH'), together: 1, occurrence } as unknown as Call;
      expect(checkCalls([bad, call('AC')], m2)).toEqual({ ok: false, error: 'bad-occurrence' });
    }
    const badTogether = { kind: k('AH'), together: '1', occurrence: 1 } as unknown as Call;
    expect(checkCalls([badTogether, call('AC')], m2)).toEqual({ ok: false, error: 'bad-together' });
    const badKind = { kind: '3', together: 1, occurrence: 1 } as unknown as Call;
    expect(checkCalls([badKind, call('AC')], m2)).toEqual({ ok: false, error: 'bad-kind' });
  });
});

describe('calls on the same card share occurrences', () => {
  // rules 10.2: when a play answers a call, another call on the same card with the same number played together
  // counts the occurrences in that play up to and including the answering one; any other call gains nothing.
  const six = (): CardId[][] => [[], [], [], [], [], []];

  it('1st and 2nd of the same card go to the first two players who play it', () => {
    let s = startCalls([call('AH', 1, 1), call('AH', 1, 2)], []);
    const a = play(s, 2, 'AH');
    expect(a.answered).toBe(0);
    s = a.calls;
    expect(s[1]).toMatchObject({ count: 1, friend: null }); // the first AH was still "the first AH"
    expect(play(s, 3, 'AH', [2]).answered).toBe(1);
  });

  it('a pair played at once answers the 1st call; the 2nd passes to the next player', () => {
    let s = play(startCalls([call('AH', 1, 1), call('AH', 1, 2)], []), 2, 'AH AH').calls;
    expect(s[0]).toMatchObject({ friend: 2 });
    expect(s[1]).toMatchObject({ count: 1, friend: null }); // only up to the answering copy
    s = play(s, 2, 'AH', [2]).calls;
    expect(s[1].count).toBe(1); // a friend's later copies never count
    expect(play(s, 4, 'AH', [2]).answered).toBe(1);
  });

  it('list order does not matter for same-card calls', () => {
    let s = startCalls([call('AH', 1, 2), call('AH', 1, 1)], []);
    const a = play(s, 2, 'AH');
    expect(a.answered).toBe(1);
    s = a.calls;
    expect(s[0].count).toBe(1);
    expect(play(s, 3, 'AH', [2]).answered).toBe(0);
  });

  it('a pair that answers the 2nd call leaves the 1st to the next player', () => {
    const s = play(startCalls([call('AH', 1, 2), call('AH', 1, 1)], []), 2, 'AH AH').calls;
    expect(s[0]).toMatchObject({ friend: 2 }); // earlier call in the list wins
    expect(s[1]).toMatchObject({ count: 2, friend: null }); // passed its occurrence without being answered
    expect(play(s, 3, '4D', [2])).toEqual({ calls: s, answered: null }); // a play without the card answers nothing
    expect(play(s, 3, 'AH', [2]).answered).toBe(1);
  });

  it('calls on other cards, or with a different number together, gain nothing from an answering play', () => {
    const other = play(startCalls([call('KS'), call('AH', 1, 2)], []), 3, 'KS AH').calls;
    expect(other[1]).toMatchObject({ count: 0, friend: null });
    const m3 = play(startCalls([call('AH', 1, 1), call('AH', 2, 1)], []), 3, 'AH AH').calls;
    expect(m3[1]).toMatchObject({ count: 0, friend: null });
  });

  it('a single-card call gains nothing when a pair call on the same card is answered', () => {
    const r = play(startCalls([call('AH', 2, 1), call('AH', 1, 2)], []), 3, 'AH AH');
    expect(r.answered).toBe(0);
    expect(r.calls[1]).toMatchObject({ count: 0, friend: null });
  });

  it('every call on another card is left exactly as it was', () => {
    // three decks: calls for the 1st and 2nd AH and the 2nd KS
    const s = startCalls([call('AH', 1, 1), call('AH', 1, 2), call('KS', 1, 2)], []);
    const r = play(s, 1, 'AH KS');
    expect(r.answered).toBe(0);
    expect(r.calls[1]).toMatchObject({ count: 1, friend: null });
    expect(r.calls[2]).toEqual(s[2]);
  });

  it("the dealer's copies never count toward same-card calls", () => {
    let s = startCalls([call('AH', 1, 1), call('AH', 1, 2)], c('AH'));
    s = play(s, 0, 'AH').calls;
    expect(s.map((x) => x.count)).toEqual([0, 0]);
    const r = play(s, 3, 'AH');
    expect(r.answered).toBe(0);
    expect(r.calls[1]).toMatchObject({ count: 1, friend: null });
  });

  it('three calls on one card go to the first three players to play it, whatever the list order', () => {
    // three decks: calls for the 3rd, 1st and 2nd AH
    let s = startCalls([call('AH', 1, 3), call('AH', 1, 1), call('AH', 1, 2)], []);
    let r = play(s, 1, 'AH');
    expect(r.answered).toBe(1);
    expect(r.calls.map((x) => x.count)).toEqual([1, 0, 1]);
    s = r.calls;
    r = play(s, 2, 'AH', [1]);
    expect(r.answered).toBe(2);
    expect(r.calls[0]).toMatchObject({ count: 2, friend: null });
    s = r.calls;
    r = play(s, 3, 'AH', [1, 2]);
    expect(r.answered).toBe(0);
    expect(r.calls.map((x) => x.friend)).toEqual([3, 1, 2]);
  });

  it('four decks: a pair answers the 1st call, and the 2nd and 3rd go to the next two players', () => {
    let s = startCalls([call('AH', 1, 1), call('AH', 1, 2), call('AH', 1, 3)], []);
    let r = play(s, 1, 'AH AH');
    expect(r.answered).toBe(0);
    expect(r.calls.map((x) => x.count)).toEqual([0, 1, 1]);
    s = r.calls;
    r = play(s, 2, 'AH', [1]);
    expect(r.answered).toBe(1);
    expect(r.calls[2]).toMatchObject({ count: 2, friend: null });
    s = r.calls;
    r = play(s, 3, 'AH', [1, 2]);
    expect(r.answered).toBe(2);
    expect(r.calls.map((x) => x.friend)).toEqual([1, 2, 3]);
  });

  it('a call pushed past its occurrence takes the first copy of the next eligible play, and only that copy counts on', () => {
    // Four decks: calls for the 2nd, 1st and 3rd AH. Seat 1's pair is the 1st and 2nd AH and answers the 2nd-AH
    // call (earlier in the list), so the 1st-AH call passes to seat 2's AH, the 3rd overall. That play would answer
    // the 3rd-AH call too, but one player answers one call, so the 3rd-AH call passes to the 4th AH.
    let s = startCalls([call('AH', 1, 2), call('AH', 1, 1), call('AH', 1, 3)], []);
    let r = play(s, 1, 'AH AH');
    expect(r.answered).toBe(0);
    expect(r.calls.map((x) => x.count)).toEqual([0, 2, 2]);
    s = r.calls;
    r = play(s, 2, 'AH', [1]);
    expect(r.answered).toBe(1);
    expect(r.calls[2]).toMatchObject({ count: 3, friend: null }); // the answering copy counts; counts never go down
    expect(play(r.calls, 3, 'AH', [1, 2]).answered).toBe(2);
    // seat 2 plays the last two AH as a pair: only the first of them counts toward the 3rd-AH call
    r = play(s, 2, 'AH AH', [1]);
    expect(r.answered).toBe(1);
    expect(r.calls[2]).toMatchObject({ count: 3, friend: null });
  });

  it('pair calls on one card share occurrences the same way', () => {
    // eight decks: calls for the 1st and 2nd pair of QD
    let s = startCalls([call('QD', 2, 1), call('QD', 2, 2)], []);
    let r = play(s, 1, 'QD QD QD QD');
    expect(r.answered).toBe(0);
    expect(r.calls[1]).toMatchObject({ count: 1, friend: null }); // only up to the answering pair
    s = r.calls;
    r = play(s, 2, 'QD 3D', [1]);
    expect(r.answered).toBeNull(); // a single is not a pair
    expect(r.calls[1].count).toBe(1);
    s = r.calls;
    expect(play(s, 3, 'QD QD', [1]).answered).toBe(1);
  });

  it('answering a numbered call adds nothing to a "last" call on the same card, which can still be answered', () => {
    const s = startCalls([call('AH', 1, 1), call('AH', 1, 'last')], []);
    const stillOut = six();
    stillOut[3] = c('AH');
    let r = play(s, 1, 'AH', [], stillOut);
    expect(r.answered).toBe(0);
    expect(r.calls[1]).toMatchObject({ count: 0, friend: null });
    r = play(r.calls, 3, 'AH', [1], six());
    expect(r.answered).toBe(1);
    expect(r.calls[1].friend).toBe(3);
    // a play that answers the numbered call and empties the outside copies leaves "last" unanswered for good
    r = play(s, 1, 'AH AH', [], six());
    expect(r.answered).toBe(0);
    expect(r.calls[1]).toMatchObject({ count: 0, friend: null });
  });

  it('answering a "last" call counts every copy in the play toward a single-card call on the same card', () => {
    // three decks; the dealer holds the third copy
    const s = startCalls([call('3C', 1, 'last'), call('3C', 1, 3), call('3C', 2, 1)], c('3C'));
    const dealerOnly = six();
    dealerOnly[0] = c('3C');
    const r = play(s, 2, '3C 3C', [], dealerOnly);
    expect(r.answered).toBe(0);
    expect(r.calls[1]).toMatchObject({ count: 2, friend: null });
    expect(r.calls[2]).toMatchObject({ count: 0, friend: null }); // a pair call on the same card gains nothing
  });

  it('over random plays: counts never go down, same-card calls keep one count, and a player answers at most one call', () => {
    let seed = 20261128;
    const rand = (n: number): number => {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      return Math.floor((seed / 2147483648) * n);
    };
    const group = (x: CallState) => `${x.kind}/${x.together}`;
    for (let game = 0; game < 300; game++) {
      let s = startCalls(
        [call('AH', 1, 3), call('AH', 1, 1), call('AH', 2, 1), call('AH', 1, 2), call('KS', 1, 2), call('AH', 2, 2), call('KS', 1, 1)],
        [],
      );
      for (let turn = 0; turn < 14; turn++) {
        const seat = rand(6);
        const text = [...Array<string>(rand(4)).fill('AH'), ...Array<string>(rand(3)).fill('KS'), '4D'].join(' ');
        const friends = s.flatMap((x) => (x.friend === null ? [] : [x.friend]));
        const r = play(s, seat, text, friends, six());
        const eligible = seat !== 0 && !friends.includes(seat);
        const occ = s.map((x) => Math.floor(c(text).filter((id) => kindOf(id) === x.kind).length / x.together));
        const due = s.findIndex((x, i) => x.friend === null && occ[i] > 0 && x.count + occ[i] >= (x.occurrence as number));
        expect(r.answered).toBe(eligible && due >= 0 ? due : null);
        r.calls.forEach((x, i) => {
          if (s[i].friend !== null) expect(x).toEqual(s[i]);
          else if (i === r.answered) expect(x).toEqual({ ...s[i], friend: seat });
          else {
            expect(x.friend).toBeNull();
            expect(x.count).toBeGreaterThanOrEqual(s[i].count);
            if (!eligible) expect(x.count).toBe(s[i].count);
            if (eligible && r.answered === null) expect(x.count).toBe(s[i].count + occ[i]);
            if (r.answered !== null && group(x) !== group(s[r.answered])) expect(x.count).toBe(s[i].count);
          }
        });
        const counts = new Map<string, number>();
        for (const x of r.calls) {
          if (x.friend !== null) continue;
          const seen = counts.get(group(x));
          if (seen === undefined) counts.set(group(x), x.count);
          else expect(x.count).toBe(seen);
        }
        const newFriends = r.calls.flatMap((x) => (x.friend === null ? [] : [x.friend]));
        expect(new Set(newFriends).size).toBe(newFriends.length);
        s = r.calls;
      }
    }
  });
});

describe('review probes', () => {
  // Task 9b review, round 1. rules 10.2: same card + same number together counts up to and including the answering
  // occurrence; another card (or another number together) gains nothing; one play answers at most one call, the
  // earlier one in the dealer's list.
  const none = (): CardId[][] => [[], [], [], [], [], []];

  it('list order decides between a call reached exactly and a call already pushed past, in the same play', () => {
    // four decks, eight players: calls for the 3rd, 2nd and 1st AH
    let s = startCalls([call('AH', 1, 3), call('AH', 1, 2), call('AH', 1, 1)], []);
    let r = play(s, 1, 'AH AH'); // AH #1 and #2: reaches the 2nd and the 1st; the 2nd is earlier in the list
    expect(r.answered).toBe(1);
    expect(r.calls.map((x) => x.count)).toEqual([2, 0, 2]);
    s = r.calls;
    r = play(s, 2, 'AH', [1]); // AH #3: reaches the 3rd exactly and the pushed-past 1st; the 3rd is earlier
    expect(r.answered).toBe(0);
    expect(r.calls[2]).toMatchObject({ count: 3, friend: null });
    s = r.calls;
    r = play(s, 3, 'AH', [1, 2]); // AH #4
    expect(r.answered).toBe(2);
    expect(r.calls.map((x) => x.friend)).toEqual([2, 1, 3]);
  });

  it('a pair call pushed past is answered by the next eligible play holding a pair, in any shape', () => {
    // eight decks: calls for the 2nd and 1st pair of QD
    let s = startCalls([call('QD', 2, 2), call('QD', 2, 1)], []);
    let r = play(s, 1, 'QD QD QD QD'); // two pairs: the 2nd call is earlier in the list
    expect(r.answered).toBe(0);
    expect(r.calls[1]).toMatchObject({ count: 2, friend: null });
    s = r.calls;
    r = play(s, 2, 'QD 5D', [1]); // one copy is not a pair
    expect(r).toEqual({ calls: s, answered: null });
    r = play(s, 2, 'QD 5D QD', [1]); // two copies thrown off together still make one pair
    expect(r.answered).toBe(1);
    expect(r.calls[1].friend).toBe(2);
  });

  it('a play that answers a call on another card gives a pushed-past call nothing, and that call waits for the next copy', () => {
    // calls for the 1st KS, the 2nd AH and the 1st AH
    let s = startCalls([call('KS'), call('AH', 1, 2), call('AH', 1, 1)], []);
    let r = play(s, 1, 'AH AH');
    expect(r.answered).toBe(1);
    expect(r.calls.map((x) => x.count)).toEqual([0, 0, 2]);
    s = r.calls;
    r = play(s, 2, 'KS AH', [1]); // would answer the KS call and the pushed-past 1st-AH call: KS is earlier
    expect(r.answered).toBe(0);
    expect(r.calls[2]).toEqual(s[2]);
    s = r.calls;
    r = play(s, 3, 'AH', [1, 2]);
    expect(r.answered).toBe(2);
    expect(r.calls.map((x) => x.friend)).toEqual([2, 1, 3]);
  });

  it('same-card calls with the dealer at the last seat: seat 0 plays first and the dealer never counts', () => {
    const s0 = startCalls([call('AH', 1, 1), call('AH', 1, 2)], c('AH AH'));
    const at = (calls: CallState[], seat: number, text: string, friends: number[] = []) =>
      applyPlay(calls, { seat, played: c(text), dealer: 5, friends, handsAfter: none() });
    let r = at(s0, 5, 'AH AH');
    expect(r).toEqual({ calls: s0, answered: null });
    r = at(r.calls, 0, 'AH');
    expect(r.answered).toBe(0);
    expect(r.calls[1]).toMatchObject({ count: 1, friend: null });
    const s1 = r.calls;
    r = at(s1, 5, 'AH', [0]);
    expect(r).toEqual({ calls: s1, answered: null });
    r = at(s1, 1, 'AH', [0]);
    expect(r.answered).toBe(1);
    expect(r.calls.map((x) => x.friend)).toEqual([0, 1]);
  });

  it('"last" before a numbered call on the same card: a copy still outside leaves "last" open for a later player', () => {
    const s = startCalls([call('AH', 1, 'last'), call('AH', 1, 1)], []);
    const stillOut = none();
    stillOut[3] = c('AH');
    let r = play(s, 1, 'AH', [], stillOut);
    expect(r.answered).toBe(1);
    expect(r.calls[0]).toEqual(s[0]);
    r = play(r.calls, 3, 'AH', [1], none());
    expect(r.answered).toBe(0);
    expect(r.calls.map((x) => x.friend)).toEqual([3, 1]);
  });

  it('triple calls on one card share occurrences: only the answering triple counts on', () => {
    // eight decks: calls for the 1st and 2nd triple of AH
    let s = startCalls([call('AH', 3, 1), call('AH', 3, 2)], []);
    let r = play(s, 1, 'AH AH AH AH'); // one triple and a spare copy
    expect(r.answered).toBe(0);
    expect(r.calls[1]).toMatchObject({ count: 1, friend: null });
    s = r.calls;
    r = play(s, 2, 'AH AH', [1]); // two copies are not a triple
    expect(r).toEqual({ calls: s, answered: null });
    r = play(s, 3, 'AH AH AH', [1]);
    expect(r.answered).toBe(1);
  });

  it('a "last" answer counts toward a numbered same-card call that is later in the list, which then has no copy left', () => {
    // three decks; the dealer holds one copy: calls for the last 3C and the 3rd 3C
    let s = startCalls([call('3C', 1, 'last'), call('3C', 1, 3)], c('3C'));
    const dealerAndSeat2 = none();
    dealerAndSeat2[0] = c('3C');
    dealerAndSeat2[2] = c('3C');
    let r = play(s, 1, '3C', [], dealerAndSeat2);
    expect(r.answered).toBeNull();
    expect(r.calls[1].count).toBe(1);
    s = r.calls;
    const dealerOnly = none();
    dealerOnly[0] = c('3C');
    r = play(s, 2, '3C', [], dealerOnly);
    expect(r.answered).toBe(0);
    expect(r.calls[1]).toMatchObject({ count: 2, friend: null });
    // the remaining copy is the dealer's and never counts
    expect(play(r.calls, 0, '3C', [2], none())).toEqual({ calls: r.calls, answered: null });
  });

  it('the same-card update does not mutate its input and returns fresh objects', () => {
    const s = startCalls([call('AH', 1, 1), call('AH', 1, 2), call('KS')], []);
    const before = JSON.parse(JSON.stringify(s));
    const played = c('AH AH KS');
    const playedBefore = [...played];
    const friends = [4];
    const r = applyPlay(s, { seat: 2, played, dealer: 0, friends, handsAfter: none() });
    expect(r.answered).toBe(0);
    expect(r.calls[1].count).toBe(1);
    expect(s).toEqual(before);
    expect(played).toEqual(playedBefore);
    expect(friends).toEqual([4]);
    r.calls.forEach((x, i) => expect(x).not.toBe(s[i]));
    expect(JSON.parse(JSON.stringify(r))).toEqual(r);
  });
});
