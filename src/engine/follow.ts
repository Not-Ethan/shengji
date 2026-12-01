// Following (docs/rules.md sections 9.3 and 9.4): how many cards a follower
// plays, what structure they owe, and whether a play is legal.
//
// What is owed is a list of shapes: tractors (width, length) and sets (width
// >= 2). A play meets it when its cards can be arranged to contain every owed
// shape; any cards of the right shape will do, protected ones included.
//
// The owed shapes come from the steps of rules 9.4, applied to each led unit
// in turn (largest first). A "forceable set of size s" is a kind the follower
// holds exactly s times in the led group and has not yet counted. Every step
// counts whole kinds, so a kind is either untouched or used up.
//
// Steps 1, 2 and 3 can leave choices (which run, which part of a longer run,
// which kind at the shared level position, which of several equal sets).
// Against a throw a choice for one led unit can change what the next one
// owes, so every choice is explored, and only the ways owing the most tractor
// cards, then the most set cards, count. The search memoises on the shape of
// what is left (see `structureKey`), which keeps it fast for 33-card hands.

import { countByKind, kindOf } from './cards';
import type { CardId, Kind } from './cards';
import { cardsInGroup, groupOf, positionOf } from './order';
import type { Ctx, Group } from './order';
import { unitSize } from './units';
import type { Shape, Unit } from './units';

export interface Owed {
  tractors: Shape[]; // largest first
  sets: number[]; // widths >= 2, descending
  example: CardId[]; // one concrete choice of cards from the hand that forms everything owed
}

export interface FollowReq {
  group: Group;
  count: number; // cards to play
  inGroup: CardId[]; // the follower's cards of the led group, in hand order
  playAll: boolean; // inGroup.length <= count: all of them must be played
  options: Owed[]; // when !playAll: every distinct way of owing the most (at least one; may owe nothing). Empty when playAll.
}

export type FollowError = 'wrong-count' | 'not-in-hand' | 'must-follow' | 'must-play-all' | 'owes-structure';

// ---------------------------------------------------------------------------
// Shapes owed

interface Bag {
  tractors: Shape[];
  sets: number[];
}

function compareShapes(a: Shape, b: Shape): number {
  return unitSize(b) - unitSize(a) || b.width - a.width;
}

function makeBag(tractors: readonly Shape[], sets: readonly number[]): Bag {
  return {
    tractors: tractors.map((t) => ({ width: t.width, length: t.length })).sort(compareShapes),
    sets: [...sets].sort((a, b) => b - a),
  };
}

function bagKey(bag: Bag): string {
  return bag.tractors.map((t) => `${t.width}x${t.length}`).join(',') + '/' + bag.sets.join(',');
}

function tractorCards(tractors: readonly Shape[]): number {
  return tractors.reduce((sum, t) => sum + unitSize(t), 0);
}

function setCards(sets: readonly number[]): number {
  return sets.reduce((sum, w) => sum + w, 0);
}

// `whole` without the shapes of `part`, or null when `part` is not inside it.
function bagMinus(whole: Bag, part: Bag): Bag | null {
  const tractors = whole.tractors.slice();
  for (const t of part.tractors) {
    const i = tractors.findIndex((u) => u.width === t.width && u.length === t.length);
    if (i < 0) return null;
    tractors.splice(i, 1);
  }
  const sets = whole.sets.slice();
  for (const w of part.sets) {
    const i = sets.indexOf(w);
    if (i < 0) return null;
    sets.splice(i, 1);
  }
  return makeBag(tractors, sets);
}

// One kind the follower holds in the led group.
interface Pile {
  kind: Kind;
  pos: number;
  ids: CardId[];
}

// The owed units for one led unit, chosen one way.
interface UnitWay {
  used: number; // bit i set: piles[i] is counted
  bag: Bag; // what this led unit owes
  cards: CardId[];
}

// The best that the led units from some index on can owe.
interface Best {
  tractorCards: number;
  setCards: number;
  bags: Map<string, Bag>; // every distinct way of owing that much
}

function combinations<T>(items: readonly T[], k: number): T[][] {
  if (k === 0) return [[]];
  const out: T[][] = [];
  for (let i = 0; i + k <= items.length; i++) {
    for (const rest of combinations(items.slice(i + 1), k - 1)) out.push([items[i], ...rest]);
  }
  return out;
}

function owedOptions(units: readonly Unit[], piles: readonly Pile[]): Owed[] {
  // A group has at most 18 kinds (the trump group with a trump suit), so a bit mask fits.
  if (piles.length > 30) throw new Error('owedOptions: too many kinds in one group');
  const maxPos = piles.reduce((m, p) => Math.max(m, p.pos), -1);
  const byPos: number[][] = Array.from({ length: maxPos + 1 }, () => []);
  piles.forEach((p, i) => byPos[p.pos].push(i));
  const size = (i: number) => piles[i].ids.length;
  const isFree = (used: number, i: number) => (used & (1 << i)) === 0;
  const maskOf = (chosen: readonly number[]) => chosen.reduce((m, i) => m | (1 << i), 0);
  const idsOf = (chosen: readonly number[]) => chosen.flatMap((i) => piles[i].ids);
  const freeOfSize = (used: number, s: number) => piles.map((_, i) => i).filter((i) => isFree(used, i) && size(i) === s);
  const freeAt = (used: number, pos: number, s: number) =>
    pos < 0 || pos > maxPos ? [] : byPos[pos].filter((i) => isFree(used, i) && size(i) === s);

  // tractorWidthsFrom[u]: the widths of the tractors among units[u..], ascending.
  const tractorWidthsFrom: number[][] = [];
  tractorWidthsFrom[units.length] = [];
  for (let u = units.length - 1; u >= 0; u--) {
    const later = tractorWidthsFrom[u + 1];
    const { width, length } = units[u];
    tractorWidthsFrom[u] = length >= 2 && !later.includes(width) ? [...later, width].sort((a, b) => a - b) : later;
  }

  // What the steps for led units from some index on can see of the unused
  // piles: how many there are of each size, and, for each width a later
  // tractor has, the runs that piles of exactly that size make, as the number
  // of such piles at each position (more than one only at the shared level
  // position), read in the direction that sorts first. Two states with the
  // same key owe the same shapes from there on.
  function structureKey(used: number, widths: readonly number[]): string {
    const tally: number[] = [];
    for (let i = 0; i < piles.length; i++) if (isFree(used, i) && size(i) >= 2) tally[size(i)] = (tally[size(i)] ?? 0) + 1;
    let key = tally.join(',');
    for (const w of widths) {
      const runs: string[] = [];
      let run = '';
      for (let pos = 0; pos <= maxPos + 1; pos++) {
        const here = freeAt(used, pos, w).length;
        if (here > 0) {
          run += String(here);
        } else {
          if (run.length >= 2) {
            const reversed = [...run].reverse().join('');
            runs.push(reversed < run ? reversed : run);
          }
          run = '';
        }
      }
      key += `|${w}:` + runs.sort().join(';');
    }
    return key;
  }

  // A pile can still be part of a tractor of its own width.
  const hasNeighbour = (used: number, i: number) =>
    freeAt(used, piles[i].pos - 1, size(i)).length > 0 || freeAt(used, piles[i].pos + 1, size(i)).length > 0;

  // The ways of choosing `count` of the piles `avail` (all of size `width`).
  // When no later led unit has a tractor of that width only the number taken
  // matters, so one way is enough; otherwise piles with no neighbour of the
  // same size are interchangeable, and the rest are tried in every combination.
  function choosePiles(avail: readonly number[], count: number, width: number, used: number, later: readonly number[]): number[][] {
    if (count === avail.length || !later.includes(width)) return [avail.slice(0, count)];
    const linked = avail.filter((i) => hasNeighbour(used, i));
    const lone = avail.filter((i) => !hasNeighbour(used, i));
    const out: number[][] = [];
    for (let j = Math.max(0, count - linked.length); j <= Math.min(count, lone.length); j++) {
      for (const combo of combinations(linked, count - j)) out.push([...lone.slice(0, j), ...combo]);
    }
    return out;
  }

  // Step 1's candidates: every tractor of forceable sets of size `width`, as
  // long as possible up to `owedSets`, as pile indices (one per position).
  function longestTractors(used: number, width: number, owedSets: number): number[][] {
    const runs: [number, number][] = [];
    let start = -1;
    for (let pos = 0; pos <= maxPos + 1; pos++) {
      if (freeAt(used, pos, width).length > 0) {
        if (start < 0) start = pos;
      } else {
        if (start >= 0 && pos - start >= 2) runs.push([start, pos - 1]);
        start = -1;
      }
    }
    if (runs.length === 0) return [];
    const length = Math.min(owedSets, Math.max(...runs.map(([lo, hi]) => hi - lo + 1)));
    const out: number[][] = [];
    for (const [lo, hi] of runs) {
      for (let bottom = lo; bottom + length - 1 <= hi; bottom++) {
        let choices: number[][] = [[]];
        for (let pos = bottom; pos < bottom + length; pos++) {
          const here = freeAt(used, pos, width);
          choices = choices.flatMap((prefix) => here.map((i) => [...prefix, i]));
        }
        out.push(...choices);
      }
    }
    return out;
  }

  // Every way (up to what matters later) of working out what units[u] owes.
  function unitWays(u: number, used0: number): UnitWay[] {
    const { width: n, length } = units[u];
    if (n < 2) return [{ used: used0, bag: makeBag([], []), cards: [] }];
    const later = tractorWidthsFrom[u + 1];
    const out: UnitWay[] = [];
    const seen = new Set<string>();

    const finish = (used: number, tractors: Shape[], sets: number[], cards: CardId[]) => {
      const bag = makeBag(tractors, sets);
      const key = bagKey(bag) + '#' + structureKey(used, later);
      if (seen.has(key)) return;
      seen.add(key);
      out.push({ used, bag, cards });
    };

    // 3. Narrower sets: repeatedly the largest forceable size s (2 <= s < n) that fits.
    const step3 = (used: number, owedCards: number, tractors: Shape[], sets: number[], cards: CardId[]) => {
      for (let s = Math.min(n - 1, owedCards); s >= 2; s--) {
        const avail = freeOfSize(used, s);
        if (avail.length === 0) continue;
        const count = Math.min(Math.floor(owedCards / s), avail.length);
        for (const chosen of choosePiles(avail, count, s, used, later)) {
          step3(used | maskOf(chosen), owedCards - count * s, tractors, [...sets, ...chosen.map(() => s)], [...cards, ...idsOf(chosen)]);
        }
        return;
      }
      finish(used, tractors, sets, cards);
    };

    // 2. Sets: one forceable set of size n for each set still owed, while there are any.
    const step2 = (used: number, owedSets: number, tractors: Shape[], cards: CardId[]) => {
      const avail = freeOfSize(used, n);
      const count = Math.min(owedSets, avail.length);
      if (count === 0) {
        step3(used, owedSets * n, tractors, [], cards);
        return;
      }
      for (const chosen of choosePiles(avail, count, n, used, later)) {
        step3(used | maskOf(chosen), (owedSets - count) * n, tractors, chosen.map(() => n), [...cards, ...idsOf(chosen)]);
      }
    };

    // 1. Tractors: while two or more sets are owed, the longest tractor of forceable sets.
    // Which one is taken changes nothing for this led unit (the lengths that
    // follow are the same) and only matters to a later tractor of the same width.
    const step1 = (used: number, owedSets: number, tractors: Shape[], cards: CardId[]) => {
      if (owedSets >= 2) {
        const candidates = longestTractors(used, n, owedSets);
        if (candidates.length > 0) {
          const len = candidates[0].length;
          const tried = later.includes(n) ? candidates : candidates.slice(0, 1);
          for (const chosen of tried) {
            step1(used | maskOf(chosen), owedSets - len, [...tractors, { width: n, length: len }], [...cards, ...idsOf(chosen)]);
          }
          return;
        }
      }
      step2(used, owedSets, tractors, cards);
    };

    step1(used0, length, [], []);
    return out;
  }

  const memo = new Map<string, Best>();
  const nothing = makeBag([], []);
  const done: Best = { tractorCards: 0, setCards: 0, bags: new Map([[bagKey(nothing), nothing]]) };

  function solve(u: number, used: number): Best {
    if (u === units.length) return done;
    const key = `${u}@${structureKey(used, tractorWidthsFrom[u])}`;
    const hit = memo.get(key);
    if (hit) return hit;
    let best: Best = { tractorCards: -1, setCards: -1, bags: new Map() };
    for (const way of unitWays(u, used)) {
      const rest = solve(u + 1, way.used);
      const t = rest.tractorCards + tractorCards(way.bag.tractors);
      const s = rest.setCards + setCards(way.bag.sets);
      if (t > best.tractorCards || (t === best.tractorCards && s > best.setCards)) best = { tractorCards: t, setCards: s, bags: new Map() };
      if (t === best.tractorCards && s === best.setCards) {
        for (const bag of rest.bags.values()) {
          const whole = makeBag([...way.bag.tractors, ...bag.tractors], [...way.bag.sets, ...bag.sets]);
          best.bags.set(bagKey(whole), whole);
        }
      }
    }
    memo.set(key, best);
    return best;
  }

  // Cards from the hand that owe exactly `target` from units[u..] on.
  function example(u: number, used: number, target: Bag): CardId[] {
    if (u === units.length) return [];
    const here = solve(u, used);
    for (const way of unitWays(u, used)) {
      const rest = solve(u + 1, way.used);
      if (rest.tractorCards + tractorCards(way.bag.tractors) !== here.tractorCards) continue;
      if (rest.setCards + setCards(way.bag.sets) !== here.setCards) continue;
      const remainder = bagMinus(target, way.bag);
      if (remainder && rest.bags.has(bagKey(remainder))) return [...way.cards, ...example(u + 1, way.used, remainder)];
    }
    throw new Error('owedOptions: no cards found for an owed option');
  }

  return [...solve(0, 0).bags.values()].map((bag) => ({
    tractors: bag.tractors,
    sets: bag.sets,
    example: example(0, 0, bag),
  }));
}

function pilesOf(cards: readonly CardId[], ctx: Ctx): Pile[] {
  const byKind = countByKind(cards);
  return Object.keys(byKind)
    .map((key) => ({ kind: Number(key), pos: positionOf(Number(key), ctx), ids: byKind[Number(key)] }))
    .sort((a, b) => a.pos - b.pos || a.kind - b.kind);
}

function leadGroupAndCount(leadUnits: readonly Unit[]): { group: Group; count: number } {
  if (leadUnits.length === 0) throw new Error('follow: the lead has no units');
  return { group: leadUnits[0].group, count: leadUnits.reduce((n, u) => n + unitSize(u), 0) };
}

export function followRequirement(leadUnits: readonly Unit[], hand: readonly CardId[], ctx: Ctx): FollowReq {
  const { group, count } = leadGroupAndCount(leadUnits);
  const inGroup = cardsInGroup(hand, group, ctx);
  const playAll = inGroup.length <= count;
  const options = playAll ? [] : owedOptions(leadUnits, pilesOf(inGroup, ctx));
  return { group, count, inGroup, playAll, options };
}

// ---------------------------------------------------------------------------
// Checking a play

// True when the play holds disjoint cards forming every owed tractor (one
// kind at each of `length` consecutive positions of one group, at least
// `width` copies of each) and every owed set (at least `width` identical
// copies). Largest requirement first, with backtracking.
export function containsOwed(play: readonly CardId[], owed: Owed, ctx: Ctx): boolean {
  const byKind = countByKind(play);
  const kinds = Object.keys(byKind).map(Number);
  const have = kinds.map((k) => byKind[k].length);
  const groups = kinds.map((k) => groupOf(k, ctx));
  const positions = kinds.map((k) => positionOf(k, ctx));
  const reqs: Shape[] = [...owed.tractors.slice().sort(compareShapes), ...owed.sets.slice().sort((a, b) => b - a).map((w) => ({ width: w, length: 1 }))];
  const failed = new Set<string>();

  // The kinds (by index) one position below kind i in its group with at least w copies left.
  const below = (i: number, w: number) =>
    kinds.map((_, j) => j).filter((j) => have[j] >= w && groups[j] === groups[i] && positions[j] === positions[i] - 1);

  const search = (r: number, from: number): boolean => {
    if (r === reqs.length) return true;
    const key = `${r}:${from}:${have.join(',')}`;
    if (failed.has(key)) return false;
    const { width: w, length } = reqs[r];
    // Equal requirements in a row take kinds in index order, so no arrangement is tried twice.
    const next = reqs[r + 1];
    const sameNext = next !== undefined && next.width === w && next.length === length;
    const chains = (chain: number[]): boolean => {
      if (chain.length === length) {
        for (const j of chain) have[j] -= w;
        const found = search(r + 1, sameNext ? chain[0] : 0);
        for (const j of chain) have[j] += w;
        return found;
      }
      for (const j of below(chain[chain.length - 1], w)) if (chains([...chain, j])) return true;
      return false;
    };
    for (let i = from; i < kinds.length; i++) {
      if (have[i] >= w && chains([i])) return true;
    }
    failed.add(key);
    return false;
  };
  return search(0, 0);
}

export function checkFollow(
  leadUnits: readonly Unit[],
  hand: readonly CardId[],
  play: readonly CardId[],
  ctx: Ctx,
): { ok: true } | { ok: false; error: FollowError } {
  const { group, count } = leadGroupAndCount(leadUnits);
  if (play.length !== count) return { ok: false, error: 'wrong-count' };
  const held = new Set(hand);
  const played = new Set<CardId>();
  for (const id of play) {
    if (!held.has(id) || played.has(id)) return { ok: false, error: 'not-in-hand' };
    played.add(id);
  }
  const inGroup = cardsInGroup(hand, group, ctx);
  if (inGroup.length <= count) {
    return inGroup.every((id) => played.has(id)) ? { ok: true } : { ok: false, error: 'must-play-all' };
  }
  if (play.some((id) => groupOf(kindOf(id), ctx) !== group)) return { ok: false, error: 'must-follow' };
  const { options } = followRequirement(leadUnits, hand, ctx);
  return options.some((owed) => containsOwed(play, owed, ctx)) ? { ok: true } : { ok: false, error: 'owes-structure' };
}

// A legal follow: when every card of the group must be played, those plus the
// lowest-id other cards; otherwise the first option's example plus the
// group's other cards, lowest position first.
export function someLegalFollow(leadUnits: readonly Unit[], hand: readonly CardId[], ctx: Ctx): CardId[] {
  const req = followRequirement(leadUnits, hand, ctx);
  if (req.playAll) {
    const inGroup = new Set(req.inGroup);
    const others = hand.filter((id) => !inGroup.has(id)).sort((a, b) => a - b);
    return [...req.inGroup, ...others.slice(0, req.count - req.inGroup.length)];
  }
  const example = req.options[0].example;
  const taken = new Set(example);
  const rest = req.inGroup
    .filter((id) => !taken.has(id))
    .sort((a, b) => positionOf(kindOf(a), ctx) - positionOf(kindOf(b), ctx) || a - b);
  return [...example, ...rest.slice(0, req.count - example.length)];
}
