// The hint line (plan Task 18, design 5.3 and 5.7): what the viewer must do
// now or whom the table waits for, why a selection cannot be played, the play
// button's label, and the text these give in both languages.

import { describe, expect, it } from 'vitest';
import { translate } from '../../src/client/i18n/index';
import { hintText, lineHint, playLabel, selectionProblem, turnHint, viewCtx } from '../../src/client/lib/hint';
import type { Hint } from '../../src/client/lib/hint';
import { asSingleUnit, canonicalSplit, tableMath } from '../../src/engine/index';
import type { CardId, Ctx, Declaration, RoundPhase, Trump } from '../../src/engine/index';
import type { RoundView, View } from '../../src/room/types';
import { c, ctx, k } from '../helpers';

const VS = '︎';
const D = '♦' + VS;
const NAMES = ['Wei', 'Lin', 'You', 'Mei'];
const ME = 2;

// Several card texts parsed together, so that repeats across them get different ids.
function parts(...texts: string[]): CardId[][] {
  const counts = texts.map((t) => (t.trim() === '' ? 0 : t.trim().split(/\s+/).length));
  const ids = c(texts.join(' '));
  const out: CardId[][] = [];
  let i = 0;
  for (const n of counts) {
    out.push(ids.slice(i, i + n));
    i += n;
  }
  return out;
}

interface Opts {
  hand: string;
  lead?: string; // led by Wei (seat 0) unless leadSeat says otherwise
  leadSeat?: number;
  follows?: string[]; // the plays after the lead, seat by seat
  turn?: number | null;
  level?: number;
  trump?: Trump | null;
  declarations?: Declaration[];
  online?: boolean[];
  phase?: RoundPhase;
  dealer?: number;
}

// A view for the player in seat 2 ("You") of a four-player table.
function viewWith(o: Opts): { view: View; hand: CardId[]; x: Ctx } {
  const level = o.level ?? 2;
  const trump = o.trump === undefined ? 'S' : o.trump;
  const [hand, lead, ...follows] = parts(o.hand, o.lead ?? '', ...(o.follows ?? []));
  const x = ctx(level, trump ?? 'NT');
  const leadSeat = o.leadSeat ?? 0;
  const one = lead.length > 0 ? asSingleUnit(lead, x) : null;
  const round: RoundView = {
    phase: o.phase ?? 'playing',
    level,
    levels: [level, level, level, level],
    trump,
    dealer: o.dealer ?? 0,
    firstRound: false,
    dealt: 26,
    handSizes: [26, 26, hand.length, 26],
    hand,
    kittySize: 4,
    kittyTaken: [],
    buried: [],
    kittyRevealed: [],
    declarations: o.declarations ?? [],
    passed: [false, false, false, false],
    declareEndsAt: null,
    calls: [],
    friends: [],
    piles: [0, 0, 0, 0],
    caught: 0,
    turn: o.turn === undefined ? ME : o.turn,
    trick:
      lead.length === 0
        ? null
        : {
            leadSeat,
            units: one ? [one] : canonicalSplit(lead, x),
            plays: [{ seat: leadSeat, cards: lead }, ...follows.map((cards, i) => ({ seat: (leadSeat + 1 + i) % 4, cards }))],
            failedThrow: null,
            winning: leadSeat,
            points: 0,
          },
    lastTrick: null,
    tricksPlayed: 0,
    result: null,
  };
  const view: View = {
    build: 'test',
    seq: 5,
    code: '7KQ4',
    phase: 'round',
    you: { id: 'p2', seat: ME, isHost: false },
    hostId: 'p0',
    players: NAMES.map((name, i) => ({ id: `p${i}`, name, level: 2, online: o.online?.[i] ?? true })),
    settings: { decks: 'auto', speed: 'normal' },
    decks: 2,
    allowedDecks: [1, 2],
    math: tableMath(4, 2),
    canJoin: false,
    claimable: [],
    roundNumber: 1,
    round,
    winners: null,
    notices: [],
  };
  return { view, hand, x };
}

// The hand's cards matching this text, in order (the n-th repeat of a kind is the n-th copy held).
function pick(hand: readonly CardId[], text: string): CardId[] {
  const left = [...hand];
  return text
    .trim()
    .split(/\s+/)
    .map((token) => {
      const i = left.findIndex((id) => id % 54 === k(token));
      if (i < 0) throw new Error(`${token} is not in the hand`);
      return left.splice(i, 1)[0];
    });
}

const en = (h: Hint) => hintText('en', h);
const zh = (h: Hint) => hintText('zh', h);

// Both languages give finished sentences: every placeholder filled.
function expectComplete(h: Hint): void {
  expect(en(h), h.key).not.toMatch(/[{}]/);
  expect(zh(h), h.key).not.toMatch(/[{}]/);
}

describe('viewCtx', () => {
  it('uses the fixed trump, else the standing declaration, else no-trump', () => {
    const fixed = viewWith({ hand: '', level: 7, trump: 'D' }).view.round!;
    expect(viewCtx(fixed)).toEqual({ level: 7, trump: 'D' });
    const declared = viewWith({
      hand: '',
      level: 7,
      trump: null,
      declarations: [
        { seat: 1, kind: k('7H'), count: 1 },
        { seat: 3, kind: k('7C'), count: 2 },
      ],
    }).view.round!;
    expect(viewCtx(declared)).toEqual({ level: 7, trump: 'C' });
    const jokers = viewWith({ hand: '', level: 7, trump: null, declarations: [{ seat: 1, kind: k('SJ'), count: 2 }] }).view.round!;
    expect(viewCtx(jokers).trump).toBe('NT');
    expect(viewCtx(viewWith({ hand: '', level: 7, trump: null }).view.round!)).toEqual({ level: 7, trump: 'NT' });
  });
});

describe('turnHint', () => {
  it('following a led pair with a pair in hand: the owe family, in the mockup\'s words', () => {
    const { view } = viewWith({ hand: '5D 5D 3D QH 4C AS', lead: 'JD JD', follows: ['10D 6D'] });
    const h = turnHint(view);
    expect(h.key.startsWith('hint.owe')).toBe(true);
    expect(h.key).toBe('hint.owe.pair');
    expect(h.params?.name).toBe('Wei');
    expect(en(h)).toBe(`Wei led a pair of ${D}. You have a ${D} pair, so you must play a pair.`);
    expectComplete(h);
  });

  it('void in the led suit: anything will do', () => {
    const h = turnHint(viewWith({ hand: 'QH 4C AS 9S', lead: 'JD JD' }).view);
    expect(h.key).toBe('hint.any');
    expect(h.params?.count).toBe(2);
    expect(en(h)).toBe(`Wei led a pair of ${D}. You have no ${D}: play any 2.`);
    expectComplete(h);
  });

  it('not the viewer\'s turn: whom the table waits for', () => {
    const h = turnHint(viewWith({ hand: '5D', lead: 'JD JD', turn: 3 }).view);
    expect(h).toEqual({ key: 'hint.waiting', params: { name: 'Mei' } });
    const off = turnHint(viewWith({ hand: '5D', lead: 'JD JD', turn: 3, online: [true, true, true, false] }).view);
    expect(off).toEqual({ key: 'hint.waitingOffline', params: { name: 'Mei' } });
    expectComplete(off);
  });

  it('short in the led suit: all of it, and how many more', () => {
    const short = turnHint(viewWith({ hand: '5D QH 4C AS', lead: 'JD JD' }).view);
    expect(short.key).toBe('hint.short');
    expect(short.params).toMatchObject({ have: 1, extra: 1 });
    expectComplete(short);
    const exact = turnHint(viewWith({ hand: '5D 3D QH 4C', lead: 'JD JD' }).view);
    expect(exact.key).toBe('hint.exact');
    expectComplete(exact);
  });

  it('nothing owed beyond the count: any cards of the suit', () => {
    const h = turnHint(viewWith({ hand: '5D 4D 3D QH', lead: 'JD JD' }).view);
    expect(h.key).toBe('hint.free');
    expectComplete(h);
    // Protected cards (rules 9.4): a triple is never forced out by a pair.
    expect(turnHint(viewWith({ hand: '5D 5D 5D 9D 8D', lead: 'AD AD' }).view).key).toBe('hint.free');
  });

  it('names tractors, several pairs, wider sets and narrower sets owed', () => {
    const tractor = turnHint(viewWith({ hand: '5D 5D 4D 4D 9D QH', lead: 'JD JD 10D 10D' }).view);
    expect(tractor.key).toBe('hint.owe.tractor');
    expect(en(tractor)).toBe(`Wei led a ${D} tractor. You have a ${D} tractor, so you must play a tractor.`);
    const pairs = turnHint(viewWith({ hand: '8D 8D 5D 5D 3D', lead: 'JD JD 10D 10D' }).view);
    expect(pairs).toMatchObject({ key: 'hint.owe.pairs', params: { n: 2 } });
    const set = turnHint(viewWith({ hand: '7D 7D 7D 3D', lead: 'AD AD AD' }).view);
    expect(set).toMatchObject({ key: 'hint.owe.set', params: { width: 3 } });
    expect(en(set)).toBe(`Wei led 3 identical ${D}. You must play 3 identical ${D}.`);
    const narrower = turnHint(viewWith({ hand: '9D 9D 8D 6D', lead: 'AD AD AD' }).view); // rules 9.4 example
    expect(narrower.key).toBe('hint.owe.pair');
    for (const h of [tractor, pairs, set, narrower]) expectComplete(h);
  });

  it('a throw against a hand that owes a tractor and a pair', () => {
    const h = turnHint(viewWith({ hand: '6D 6D 5D 5D JD JD 3D', lead: 'AD AD KD KD 9D 9D' }).view);
    expect(h.key).toBe('hint.owe.mixed');
    expect(en(h)).toContain('a throw of 6');
    expect(en(h)).toContain('tractor');
    expectComplete(h);
  });

  // Only the shapes actually owed are named: owing triples is not owing pairs or tractors.
  it('a throw that owes two triples, or a triple and a pair, names sets only', () => {
    const triples = turnHint(viewWith({ hand: '7D 7D 7D 4D 4D 4D 9D 3D', lead: 'AD AD AD JD JD JD' }).view);
    expect(triples).toMatchObject({ key: 'hint.owe.sets', params: { n: 2, owed: 6 } });
    const mixed = turnHint(viewWith({ hand: '7D 7D 7D 4D 4D 9D 3D', lead: 'AD AD AD JD JD' }).view);
    expect(mixed).toMatchObject({ key: 'hint.owe.sets', params: { n: 2, owed: 5 } });
    for (const h of [triples, mixed]) {
      expect(en(h)).not.toMatch(/pair|tractor/);
      expect(zh(h)).not.toMatch(/对子|拖拉机/);
      expectComplete(h);
    }
    expect(en(triples)).toBe(`Wei led a throw of 6 ${D}. You must play 2 sets of identical ${D} (6 cards).`);
  });

  it('a throw that owes two tractors says so', () => {
    const h = turnHint(viewWith({ hand: '3D 3D 4D 4D 7D 7D 8D 8D QD', lead: 'AD AD KD KD JD JD 10D 10D' }).view);
    expect(h).toMatchObject({ key: 'hint.owe.tractors', params: { n: 2 } });
    expect(en(h)).toBe(`Wei led a throw of 8 ${D}. You must play 2 ${D} tractors.`);
    expect(en(h)).not.toMatch(/pair|set/);
    expectComplete(h);
  });

  it('says "trump" for a trump lead', () => {
    const h = turnHint(viewWith({ hand: '3S 3S 4S 4H 5C', lead: 'AS AS' }).view);
    expect(h.key).toBe('hint.owe.pair');
    expect(en(h)).toBe('Wei led a pair of trump. You have a trump pair, so you must play a pair.');
    expect(zh(h)).toContain(translate('zh', 'group.trump'));
  });

  it('the viewer leads', () => {
    expect(turnHint(viewWith({ hand: '5D 4C' }).view)).toEqual({ key: 'hint.lead' });
  });

  it('outside the playing phase: the deal, the window, burying and calling', () => {
    expect(turnHint(viewWith({ hand: '5D', phase: 'dealing', turn: null }).view).key).toBe('hint.dealing');
    expect(turnHint(viewWith({ hand: '5D', phase: 'declaring', turn: null }).view).key).toBe('hint.declaring');
    expect(turnHint(viewWith({ hand: '5D', phase: 'burying', turn: null, dealer: ME }).view)).toEqual({ key: 'hint.bury', params: { n: 4 } });
    expect(turnHint(viewWith({ hand: '5D', phase: 'burying', turn: null, dealer: 0 }).view)).toEqual({ key: 'hint.burying', params: { name: 'Wei' } });
    expect(turnHint(viewWith({ hand: '5D', phase: 'calling', turn: null, dealer: ME }).view).key).toBe('hint.call');
    expect(turnHint(viewWith({ hand: '5D', phase: 'calling', turn: null, dealer: 3 }).view)).toEqual({ key: 'hint.calling', params: { name: 'Mei' } });
    expect(turnHint(viewWith({ hand: '', phase: 'done', turn: null }).view).key).toBe('hint.roundOver');
  });
});

describe('selectionProblem', () => {
  it('only on the viewer\'s turn, and only with cards chosen', () => {
    const waiting = viewWith({ hand: '5D 5D', lead: 'JD JD', turn: 3 });
    expect(selectionProblem(waiting.view, waiting.hand)).toEqual({ key: 'problem.notYourTurn' });
    const mine = viewWith({ hand: '5D 5D', lead: 'JD JD' });
    expect(selectionProblem(mine.view, [])).toEqual({ key: 'problem.empty' });
  });

  it('a lead must be one group: a unit or a throw', () => {
    const { view, hand } = viewWith({ hand: 'AH KH AS 3C BJ' });
    expect(selectionProblem(view, pick(hand, 'AH AS'))).toEqual({ key: 'problem.mixed' });
    expect(selectionProblem(view, pick(hand, 'AS BJ'))).toBeNull(); // both trump
    expect(selectionProblem(view, pick(hand, 'AH'))).toBeNull();
    expect(selectionProblem(view, pick(hand, 'AH KH'))).toBeNull(); // a throw may be led
  });

  it('a follow is checked with the engine (rules 9.3–9.4)', () => {
    const { view, hand } = viewWith({ hand: '5D 5D 3D QH 4C AS', lead: 'JD JD' });
    expect(selectionProblem(view, pick(hand, '5D'))).toEqual({ key: 'problem.tooFew', params: { n: 1, count: 2 } });
    expect(selectionProblem(view, pick(hand, '5D 5D 3D'))).toEqual({ key: 'problem.tooMany', params: { n: 1, count: 2 } });
    expect(selectionProblem(view, pick(hand, '5D QH'))).toEqual({ key: 'problem.follow', params: { group: D } });
    expect(selectionProblem(view, pick(hand, '5D 3D'))?.key).toBe('hint.owe.pair');
    expect(selectionProblem(view, pick(hand, '5D 5D'))).toBeNull();
  });

  it('a short suit must all be played', () => {
    const { view, hand } = viewWith({ hand: '5D QH 4C', lead: 'JD JD' });
    expect(selectionProblem(view, pick(hand, 'QH 4C'))).toEqual({ key: 'problem.playAll', params: { group: D } });
    expect(selectionProblem(view, pick(hand, '5D 4C'))).toBeNull();
  });

  it('trump group names in problems', () => {
    const { view, hand } = viewWith({ hand: '3S 4S 5S 4H', lead: 'AS AS' });
    const p = selectionProblem(view, pick(hand, '3S 4H'));
    expect(p).toEqual({ key: 'problem.follow', params: { groupKey: 'group.trump' } });
    expect(en(p!)).toContain('trump');
  });

  it('cards no longer in the hand', () => {
    const { view } = viewWith({ hand: '5D 5D', lead: 'JD JD' });
    expect(selectionProblem(view, c('AH AH'))).toEqual({ key: 'problem.notInHand' });
  });
});

// Plan Task 22c (final review copy-1, copy-11): the problems read correctly
// whatever the count, and say why a level card is not of its printed suit.
describe('the wording of the problems', () => {
  it('a single led with two cards chosen: "1 too many: play 1, as many as were led."', () => {
    const { view, hand } = viewWith({ hand: '3D 4D 9D QH', lead: 'AD' });
    const p = selectionProblem(view, pick(hand, '3D 4D'))!;
    expect(p).toEqual({ key: 'problem.tooMany', params: { n: 1, count: 1 } });
    expect(en(p)).toBe('1 too many: play 1, as many as were led.');
    expect(en(lineHint(view, pick(hand, '3D 4D'), null).hint)).toBe('1 too many: play 1, as many as were led.');
    expect(zh(p)).toBe('多选了 1 张：首家出了 1 张。');
    // Two too many against a pair.
    const pair = viewWith({ hand: '3D 4D 9D 8D QH', lead: 'AD AD' });
    expect(en(selectionProblem(pair.view, pick(pair.hand, '3D 4D 9D 8D'))!)).toBe('2 too many: play 2, as many as were led.');
  });

  it('too few: "Choose 1 more: play 2, as many as were led."', () => {
    const { view, hand } = viewWith({ hand: '5D 5D 3D QH 4C AS', lead: 'JD JD' });
    const p = selectionProblem(view, pick(hand, '5D'))!;
    expect(en(p)).toBe('Choose 1 more: play 2, as many as were led.');
    expect(zh(p)).toBe('还要选 1 张：首家出了 2 张。');
    const throwLead = viewWith({ hand: '5D 5D 3D 9D QH', lead: 'AD AD KD' });
    expect(en(selectionProblem(throwLead.view, pick(throwLead.hand, '5D'))!)).toBe('Choose 2 more: play 3, as many as were led.');
  });

  it('a level card of the led suit is trump: following with it says why it does not count as the suit', () => {
    // Level 7, trump ♠: the 7♦ is trump, so it does not follow a ♦ lead.
    const { view, hand } = viewWith({ hand: '7D 3D 4D 9H', lead: 'AD', level: 7, trump: 'S' });
    const p = selectionProblem(view, pick(hand, '7D'))!;
    expect(p).toEqual({ key: 'problem.follow', params: { group: D } });
    expect(en(p)).toBe(`You still have ${D}, so you must play ${D}. Level cards and jokers are trump.`);
    expect(zh(p)).toBe(`你还有${D}，必须出${D}。级牌和王都是主牌。`);
    expect(en({ key: 'problem.follow', params: { groupKey: 'group.trump' } })).toBe('You still have trump, so you must play trump. Level cards and jokers are trump.');
  });

  it('a lead of a level card with its printed suit is two groups, and says so', () => {
    const { view, hand } = viewWith({ hand: '7D AD 9H', level: 7, trump: 'S' });
    const p = selectionProblem(view, pick(hand, '7D AD'))!;
    expect(p).toEqual({ key: 'problem.mixed' });
    expect(en(p)).toBe('A lead must be all one suit, or all trump. Level cards and jokers are trump.');
    expect(zh(p)).toBe('先出的牌必须全是同一门，或者全是主牌。级牌和王都是主牌。');
  });

  it('the viewer\'s lead, in Chinese', () => {
    expect(zh(turnHint(viewWith({ hand: '5D 4C' }).view))).toBe('轮到你先出牌。出一手牌；同一门（或全是主牌）的几手一起出就是甩牌。');
  });
});

describe('lineHint', () => {
  it('a refused move says why, first', () => {
    const { view } = viewWith({ hand: '5D 5D', lead: 'JD JD' });
    expect(lineHint(view, [], 'not-your-turn')).toEqual({ hint: { key: 'error.not-your-turn' }, tone: 'problem' });
  });

  it('with nothing chosen, or off turn, the turn hint', () => {
    const { view, hand } = viewWith({ hand: '5D 5D', lead: 'JD JD' });
    expect(lineHint(view, [], null)).toEqual({ hint: turnHint(view), tone: 'info' });
    const waiting = viewWith({ hand: '5D 5D', lead: 'JD JD', turn: 3 }).view;
    expect(lineHint(waiting, hand, null)).toEqual({ hint: turnHint(waiting), tone: 'info' });
  });

  it('a selection that cannot be played says why; one card short is only guidance', () => {
    const { view, hand } = viewWith({ hand: '5D 5D 3D QH', lead: 'JD JD' });
    expect(lineHint(view, pick(hand, '5D 3D'), null)).toMatchObject({ hint: { key: 'hint.owe.pair' }, tone: 'problem' });
    expect(lineHint(view, pick(hand, '5D'), null)).toMatchObject({ hint: { key: 'problem.tooFew' }, tone: 'info' });
    expect(lineHint(view, pick(hand, '5D 5D'), null)).toEqual({ hint: turnHint(view), tone: 'info' });
  });

  it('warns that a throw is forced down to its smallest beaten part', () => {
    const { view, hand } = viewWith({ hand: 'AH KH 3C' });
    const line = lineHint(view, pick(hand, 'AH KH'), null);
    expect(line).toEqual({ hint: { key: 'hint.throw' }, tone: 'warn' });
    expect(en(line.hint)).toContain('smallest');
    expect(lineHint(view, pick(hand, 'AH'), null)).toEqual({ hint: { key: 'hint.lead' }, tone: 'info' });
  });
});

describe('playLabel', () => {
  it('names a lead', () => {
    const { view, hand } = viewWith({ hand: '5H 5H 5H 5H 6H 6H AH KH 9C' });
    expect(playLabel(view, pick(hand, '9C'))).toEqual({ key: 'play.single' });
    expect(playLabel(view, pick(hand, '6H 6H'))).toEqual({ key: 'play.pair' });
    expect(playLabel(view, pick(hand, '5H 5H 5H'))).toEqual({ key: 'play.three' });
    expect(playLabel(view, pick(hand, '5H 5H 5H 5H'))).toEqual({ key: 'play.set', params: { n: 4 } });
    expect(playLabel(view, pick(hand, '6H 6H 5H 5H'))).toEqual({ key: 'play.tractor' });
    expect(playLabel(view, pick(hand, 'AH KH'))).toEqual({ key: 'play.throw' });
    expect(playLabel(view, [])).toEqual({ key: 'play.play' });
  });

  it('a follow that is not one unit is just cards, never a throw', () => {
    const { view, hand } = viewWith({ hand: '8D 8D 5D 5D 3D', lead: 'JD JD 10D 10D' });
    expect(playLabel(view, pick(hand, '8D 8D 5D 5D'))).toEqual({ key: 'play.cards', params: { n: 4 } });
    const pair = viewWith({ hand: '8D 8D 5D', lead: 'JD JD' });
    expect(playLabel(pair.view, pick(pair.hand, '8D 8D'))).toEqual({ key: 'play.pair' });
    expect(playLabel(pair.view, pick(pair.hand, '8D 5D'))).toEqual({ key: 'play.cards', params: { n: 2 } });
  });

  it('reads as a button in both languages', () => {
    expect(en({ key: 'play.pair' })).toBe('Play pair');
    expect(en({ key: 'play.throw' })).toBe('Throw');
    expectComplete({ key: 'play.set', params: { n: 4 } });
  });
});

describe('hintText', () => {
  it('fills nested messages (params named …Key) before the message itself', () => {
    expect(en({ key: 'problem.follow', params: { groupKey: 'group.trump' } })).toBe(
      translate('en', 'problem.follow', { group: translate('en', 'group.trump') }),
    );
  });

  it('never reads a player\'s name as a message or a placeholder', () => {
    const { view } = viewWith({ hand: '5D 5D', lead: 'JD JD' });
    const named = { ...view, players: view.players.map((p, i) => (i === 0 ? { ...p, name: '{lead} group.trump' } : p)) };
    const text = en(turnHint(named));
    expect(text.startsWith('{lead} group.trump led a pair of')).toBe(true);
  });
});

describe('review probes', () => {
  it('rules 9.4 example: led a pair, holding 5 5 5 and 9 9 — owes a pair; 9 9 and 5 5 are legal, 9 5 is not', () => {
    const { view, hand } = viewWith({ hand: '5D 5D 5D 9D 9D 3C', lead: 'JD JD' });
    expect(turnHint(view).key).toBe('hint.owe.pair');
    expect(selectionProblem(view, pick(hand, '9D 9D'))).toBeNull();
    expect(selectionProblem(view, pick(hand, '5D 5D'))).toBeNull();
    expect(selectionProblem(view, pick(hand, '9D 5D'))?.key).toBe('hint.owe.pair');
  });

  it('rules 9.4 example: led A A K K against two protected triples — nothing owed beyond four of the suit', () => {
    const { view, hand } = viewWith({ hand: '3D 3D 3D 4D 4D 4D 9D 8D 7D 6D', lead: 'AD AD KD KD' });
    expect(turnHint(view).key).toBe('hint.free');
    expect(selectionProblem(view, pick(hand, '9D 8D 7D 6D'))).toBeNull();
  });

  it('rules 9.4 example: following the standing throw AAKK + 9988 with 3344 5566 QQ', () => {
    const { view, hand } = viewWith({ hand: '3D 3D 4D 4D 5D 5D 6D 6D QD QD', lead: 'AD AD KD KD 9D 9D 8D 8D' });
    expect(view.round!.trick!.units).toHaveLength(2);
    expect(turnHint(view)).toMatchObject({ key: 'hint.owe.tractors', params: { n: 2 } }); // 3344 and 5566
    expect(selectionProblem(view, pick(hand, '3D 3D 4D 4D 5D 5D 6D 6D'))).toBeNull();
    expect(selectionProblem(view, pick(hand, '4D 4D 5D 5D 3D 3D QD QD'))).not.toBeNull();
  });

  it('off-suit level cards of different suits are trump singles, not a pair (level 7, trump spades)', () => {
    const { view, hand } = viewWith({ hand: '7D 7C 3S 4S 5H', lead: '7H 7H', level: 7, trump: 'S' });
    const h = turnHint(view);
    expect(h.key).toBe('hint.free');
    expect(en(h)).toContain('trump');
    expect(selectionProblem(view, pick(hand, '7D 7C'))).toBeNull();
    expect(selectionProblem(view, pick(hand, '7D 5H'))).toEqual({ key: 'problem.follow', params: { groupKey: 'group.trump' } });
  });

  it('no-trump: level cards are trump and a pair of them is owed against a led joker pair', () => {
    const { view, hand } = viewWith({ hand: '2S 2S 2H BJ 5C', lead: 'SJ SJ', level: 2, trump: 'NT' });
    expect(turnHint(view).key).toBe('hint.owe.pair');
    expect(selectionProblem(view, pick(hand, '2S 2S'))).toBeNull();
    expect(selectionProblem(view, pick(hand, '2S 2H'))?.key).toBe('hint.owe.pair');
    expect(selectionProblem(view, pick(hand, '2S 5C'))).toEqual({ key: 'problem.follow', params: { groupKey: 'group.trump' } });
  });

  it('level A: the ace is trump, K and Q of a plain suit still make a tractor that is owed', () => {
    const { view, hand } = viewWith({ hand: 'JD JD 10D 10D 3D AD', lead: 'KD KD QD QD', level: 14, trump: 'H' });
    expect(turnHint(view).key).toBe('hint.owe.tractor');
    expect(selectionProblem(view, pick(hand, 'JD JD 10D 10D'))).toBeNull();
    expect(selectionProblem(view, pick(hand, 'JD JD 10D 3D'))?.key).toBe('hint.owe.tractor');
  });

  it('the level rank is skipped: 4 4 2 2 is a tractor at level 3 and is owed', () => {
    const { view, hand } = viewWith({ hand: '4D 4D 2D 2D 9D', lead: 'AD AD KD KD', level: 3, trump: 'S' });
    expect(turnHint(view).key).toBe('hint.owe.tractor');
    expect(selectionProblem(view, pick(hand, '4D 4D 2D 2D'))).toBeNull();
    expect(selectionProblem(view, pick(hand, '4D 4D 2D 9D'))).not.toBeNull();
  });

  it('four decks: a led four of a kind owes a triple, and the other triple is never split (rules 9.4 step 3)', () => {
    const { view, hand } = viewWith({ hand: '7D 7D 7D 8D 8D 8D JD 4D', lead: 'AD AD AD AD' });
    const h = turnHint(view);
    expect(h).toMatchObject({ key: 'hint.owe.set', params: { width: 3 } });
    expect(en(h)).toBe(`Wei led 4 identical ${D}. You must play 3 identical ${D}.`);
    expectComplete(h);
    expect(selectionProblem(view, pick(hand, '7D 7D 7D JD'))).toBeNull();
    expect(selectionProblem(view, pick(hand, '8D 8D 8D 4D'))).toBeNull();
    expect(selectionProblem(view, pick(hand, '7D 7D 8D 8D'))?.key).toBe('hint.owe.set');
    expect(playLabel(view, pick(hand, '7D 7D 7D JD'))).toEqual({ key: 'play.cards', params: { n: 4 } });
  });

  it('a card chosen twice is refused', () => {
    const { view, hand } = viewWith({ hand: '5D 5D 3D', lead: 'JD JD' });
    expect(selectionProblem(view, [hand[0], hand[0]])).toEqual({ key: 'problem.notInHand' });
  });

  it('leading jokers with level cards of several suits is one group (no-trump): a throw, allowed and warned', () => {
    const { view, hand } = viewWith({ hand: 'BJ 2H 2D 5C', level: 2, trump: 'NT' });
    expect(selectionProblem(view, pick(hand, 'BJ 2H 2D'))).toBeNull();
    expect(playLabel(view, pick(hand, 'BJ 2H 2D'))).toEqual({ key: 'play.throw' });
    expect(lineHint(view, pick(hand, 'BJ 2H 2D'), null).hint.key).toBe('hint.throw');
    expect(selectionProblem(view, pick(hand, 'BJ 5C'))).toEqual({ key: 'problem.mixed' });
  });

  it('waits for the right player across the seat wrap-around', () => {
    expect(turnHint(viewWith({ hand: '5D', lead: 'JD JD', leadSeat: 3, turn: 0 }).view)).toEqual({ key: 'hint.waiting', params: { name: 'Wei' } });
  });
});

describe('review probes', () => {
  // Round 2: the remaining rules 9.4 examples, trumping, and short trump holdings.
  it('rules 9.4 step 1 example: led 3344 55, holding AAKK 99 — owes the tractor, then the pair', () => {
    const { view, hand } = viewWith({ hand: 'AD AD KD KD 9D 9D 7D 3C', lead: '3D 3D 4D 4D 5D 5D' });
    const h = turnHint(view);
    expect(h).toMatchObject({ key: 'hint.owe.mixed', params: { owed: 6 } });
    expectComplete(h);
    expect(selectionProblem(view, pick(hand, 'AD AD KD KD 9D 9D'))).toBeNull();
    expect(selectionProblem(view, pick(hand, 'AD AD KD KD 9D 7D'))?.key).toBe('hint.owe.mixed');
    expect(selectionProblem(view, pick(hand, 'AD AD 9D 9D KD 7D'))?.key).toBe('hint.owe.mixed');
  });

  it('rules 9.4 step 1 example: led AAKK, holding 334455 — 3344 or 4455, never 3355', () => {
    const { view, hand } = viewWith({ hand: '3D 3D 4D 4D 5D 5D 9C', lead: 'AD AD KD KD' });
    expect(turnHint(view).key).toBe('hint.owe.tractor');
    expect(selectionProblem(view, pick(hand, '3D 3D 4D 4D'))).toBeNull();
    expect(selectionProblem(view, pick(hand, '4D 4D 5D 5D'))).toBeNull();
    expect(selectionProblem(view, pick(hand, '3D 3D 5D 5D'))?.key).toBe('hint.owe.tractor');
  });

  it('rules 9.4 example: led AAKK, holding 333 444 and one other — any four of those seven', () => {
    const { view, hand } = viewWith({ hand: '3D 3D 3D 4D 4D 4D 9D 5C', lead: 'AD AD KD KD' });
    expect(turnHint(view).key).toBe('hint.free');
    expect(selectionProblem(view, pick(hand, '3D 4D 9D 3D'))).toBeNull();
    expect(selectionProblem(view, pick(hand, '3D 3D 3D 4D'))).toBeNull();
    expect(selectionProblem(view, pick(hand, '3D 3D 3D 5C'))).toEqual({ key: 'problem.follow', params: { group: D } });
  });

  it('rules 9.4 example: led a triple, holding 9 9, 8, 6 — 9 9 8 is legal, 9 8 6 is not', () => {
    const { view, hand } = viewWith({ hand: '9D 9D 8D 6D 3C', lead: 'AD AD AD' });
    expect(selectionProblem(view, pick(hand, '9D 9D 8D'))).toBeNull();
    expect(selectionProblem(view, pick(hand, '9D 8D 6D'))?.key).toBe('hint.owe.pair');
  });

  it('rules 9.4 example: led a pair, holding 5 5 5, 9, 8 — nothing owed; 9 8 and 5 5 are both legal', () => {
    const { view, hand } = viewWith({ hand: '5D 5D 5D 9D 8D 3C', lead: 'JD JD' });
    expect(turnHint(view).key).toBe('hint.free');
    expect(selectionProblem(view, pick(hand, '9D 8D'))).toBeNull();
    expect(selectionProblem(view, pick(hand, '5D 5D'))).toBeNull();
  });

  it('rules 9.4 example, five decks: led five of a kind, holding 777 888 J 4 — owes one triple, the rest is free', () => {
    const { view, hand } = viewWith({ hand: '7D 7D 7D 8D 8D 8D JD 4D 3C', lead: 'AD AD AD AD AD' });
    const h = turnHint(view);
    expect(h).toMatchObject({ key: 'hint.owe.set', params: { width: 3 } });
    expectComplete(h);
    expect(selectionProblem(view, pick(hand, '7D 7D 7D JD 4D'))).toBeNull();
    expect(selectionProblem(view, pick(hand, '7D 7D 8D 8D JD'))?.key).toBe('hint.owe.set');
    expect(playLabel(view, pick(hand, '7D 7D 7D JD 4D'))).toEqual({ key: 'play.cards', params: { n: 5 } });
  });

  it('trumping (rules 9.5): void in the led suit, any cards will do and a trump pair is called a pair', () => {
    const { view, hand } = viewWith({ hand: 'QS QS 3C 4H', lead: 'JD JD' });
    expect(turnHint(view).key).toBe('hint.any');
    expect(selectionProblem(view, pick(hand, 'QS QS'))).toBeNull();
    expect(selectionProblem(view, pick(hand, 'QS 3C'))).toBeNull();
    expect(playLabel(view, pick(hand, 'QS QS'))).toEqual({ key: 'play.pair' });
    expect(playLabel(view, pick(hand, 'QS 3C'))).toEqual({ key: 'play.cards', params: { n: 2 } });
  });

  it('a trump lead with exactly as many trump in hand: play them all, level cards and jokers included', () => {
    const { view, hand } = viewWith({ hand: '3S 7H SJ 5H 6C', lead: 'AS AS KS', level: 7, trump: 'S' });
    const h = turnHint(view);
    expect(h).toMatchObject({ key: 'hint.exact', params: { count: 3 } });
    expect(en(h)).toContain('trump');
    expect(selectionProblem(view, pick(hand, '3S 7H SJ'))).toBeNull();
    expect(selectionProblem(view, pick(hand, '3S 7H 5H'))).toEqual({ key: 'problem.playAll', params: { groupKey: 'group.trump' } });
  });

  it('no-trump: identical level cards are a pair, level cards of two suits are not', () => {
    const pair = viewWith({ hand: '2S 2S 2D 5C', level: 2, trump: 'NT' });
    expect(playLabel(pair.view, pick(pair.hand, '2S 2S'))).toEqual({ key: 'play.pair' });
    expect(playLabel(pair.view, pick(pair.hand, '2S 2D'))).toEqual({ key: 'play.throw' });
    const follow = viewWith({ hand: '2S 2D BJ 5C', lead: '2H 2H', level: 2, trump: 'NT' });
    expect(turnHint(follow.view).key).toBe('hint.free');
    expect(selectionProblem(follow.view, pick(follow.hand, '2S 2D'))).toBeNull();
    expect(selectionProblem(follow.view, pick(follow.hand, 'BJ 2D'))).toBeNull();
  });

  it('level A: an ace is trump, so A and K of hearts are two groups when led', () => {
    const { view, hand } = viewWith({ hand: 'AH KH QH 3C', level: 14, trump: 'S' });
    expect(selectionProblem(view, pick(hand, 'AH KH'))).toEqual({ key: 'problem.mixed' });
    expect(selectionProblem(view, pick(hand, 'KH QH'))).toBeNull();
    expect(playLabel(view, pick(hand, 'KH QH'))).toEqual({ key: 'play.throw' });
  });

  it('a led pair of the trump-suit level card is a pair, and a follower owes a trump pair', () => {
    const { view, hand } = viewWith({ hand: '7H 7H 3S 4S 5C', lead: '7S 7S', level: 7, trump: 'S' });
    expect(turnHint(view).key).toBe('hint.owe.pair');
    expect(selectionProblem(view, pick(hand, '7H 7H'))).toBeNull();
    expect(selectionProblem(view, pick(hand, '7H 3S'))?.key).toBe('hint.owe.pair');
  });
});

// Review round 1 of plan Task 22c: the reworded problems in no-trump, at level
// A and level 2, and against a throw (rules 7.1, 9.1, 9.3).
describe('review probes', () => {
  it('no-trump, a joker led: a level card of any suit is trump, so a plain card does not follow', () => {
    const { view, hand } = viewWith({ hand: '2H 2D 3D 9C', lead: 'SJ', level: 2, trump: 'NT' });
    const p = selectionProblem(view, pick(hand, '3D'))!;
    expect(p).toEqual({ key: 'problem.follow', params: { groupKey: 'group.trump' } });
    expect(en(p)).toBe('You still have trump, so you must play trump. Level cards and jokers are trump.');
    expect(selectionProblem(view, pick(hand, '2D'))).toBeNull();
  });

  it('level A: an ace of the led suit is trump, and the problem says why', () => {
    const { view, hand } = viewWith({ hand: 'AD 3D 4D 9H', lead: 'KD', level: 14, trump: 'S' });
    const p = selectionProblem(view, pick(hand, 'AD'))!;
    expect(p).toEqual({ key: 'problem.follow', params: { group: D } });
    expect(en(p)).toBe(`You still have ${D}, so you must play ${D}. Level cards and jokers are trump.`);
  });

  it('level 2: a two of the led suit is trump', () => {
    const { view, hand } = viewWith({ hand: '2D 3D 4D 9H', lead: 'KD', level: 2, trump: 'S' });
    expect(selectionProblem(view, pick(hand, '2D'))).toEqual({ key: 'problem.follow', params: { group: D } });
  });

  it('a level card led with a card of the trump suit is one group: no problem', () => {
    const { view, hand } = viewWith({ hand: '7D AS 9H', level: 7, trump: 'S' });
    expect(selectionProblem(view, pick(hand, '7D AS'))).toBeNull();
    const nt = viewWith({ hand: '2C SJ 9H', level: 2, trump: 'NT' });
    expect(selectionProblem(nt.view, pick(nt.hand, '2C SJ'))).toBeNull();
    expect(en(selectionProblem(nt.view, pick(nt.hand, 'SJ 9H'))!)).toBe('A lead must be all one suit, or all trump. Level cards and jokers are trump.');
  });

  it('too many against a throw of three: "1 too many: play 3, as many as were led."', () => {
    const { view, hand } = viewWith({ hand: '3D 4D 5D 6D 9H', lead: 'AD AD KD' });
    expect(en(selectionProblem(view, pick(hand, '3D 4D 5D 6D'))!)).toBe('1 too many: play 3, as many as were led.');
  });
});
