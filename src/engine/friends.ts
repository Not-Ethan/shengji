// Friend calls and how plays answer them (docs/rules.md section 10).

import { KINDS_PER_DECK, kindOf } from './cards';
import type { CardId, Kind } from './cards';
import type { TableMath } from './table';

// A call names a card (any kind, jokers and trump included), how many copies
// must be played together, and which occurrence answers it: 1st, 2nd, … up to
// floor(decks / together), or 'last' for a single-card call.
export interface Call {
  kind: Kind;
  together: number;
  occurrence: number | 'last';
}

// A call during the round. `count` is how many occurrences eligible players
// have played so far (numbered calls only); `friend` is the seat that answered
// it; `dealerHolds` is whether the dealer held a copy after burying.
export interface CallState extends Call {
  count: number;
  friend: number | null;
  dealerHolds: boolean;
}

export type CallError = 'wrong-number' | 'bad-kind' | 'bad-together' | 'bad-occurrence' | 'duplicate';

function isIntegerIn(value: unknown, low: number, high: number): boolean {
  return typeof value === 'number' && Number.isInteger(value) && value >= low && value <= high;
}

function callError(call: Call, decks: number): CallError | null {
  if (!isIntegerIn(call.kind, 0, KINDS_PER_DECK - 1)) return 'bad-kind';
  if (!isIntegerIn(call.together, 1, decks)) return 'bad-together';
  if (call.occurrence === 'last') return call.together === 1 ? null : 'bad-occurrence';
  if (!isIntegerIn(call.occurrence, 1, Math.floor(decks / call.together))) return 'bad-occurrence';
  return null;
}

// The dealer makes exactly math.friends calls, each well formed, no two alike.
// A malformed call is reported before a duplicate.
export function checkCalls(calls: readonly Call[], math: TableMath): { ok: true } | { ok: false; error: CallError } {
  if (calls.length !== math.friends) return { ok: false, error: 'wrong-number' };
  for (const call of calls) {
    const error = callError(call, math.decks);
    if (error) return { ok: false, error };
  }
  for (let i = 0; i < calls.length; i++) {
    for (let j = 0; j < i; j++) {
      const a = calls[i];
      const b = calls[j];
      if (a.kind === b.kind && a.together === b.together && a.occurrence === b.occurrence) {
        return { ok: false, error: 'duplicate' };
      }
    }
  }
  return { ok: true };
}

// The calls as the round begins, from the dealer's hand after burying.
export function startCalls(calls: readonly Call[], dealerHand: readonly CardId[]): CallState[] {
  return calls.map((call) => ({
    kind: call.kind,
    together: call.together,
    occurrence: call.occurrence,
    count: 0,
    friend: null,
    dealerHolds: dealerHand.some((id) => kindOf(id) === call.kind),
  }));
}

function copiesOf(kind: Kind, cards: readonly CardId[]): number {
  let n = 0;
  for (const id of cards) if (kindOf(id) === kind) n++;
  return n;
}

// One player's play to a trick (lead or follow, the cards actually played).
// Only an eligible player's play counts: not the dealer, not already a friend.
// The first call, in the dealer's order, that the play answers gets this seat
// as its friend. Every other unanswered numbered call on the same card with the
// same number played together counts the play's occurrences up to and
// including the answering one (all of them when a "last" call was answered);
// every other call is left as it was. When the play answers nothing, every
// unanswered numbered call adds the occurrences the play holds.
//
// So all unanswered numbered calls on one card and number together share one
// count. A call whose count reached its occurrence while the play holding that
// occurrence answered an earlier call goes to the next eligible play that holds
// an occurrence, and only that play's first occurrence counts on.
export function applyPlay(
  calls: readonly CallState[],
  input: {
    seat: number;
    played: readonly CardId[];
    dealer: number;
    friends: readonly number[];
    handsAfter: readonly (readonly CardId[])[];
  },
): { calls: CallState[]; answered: number | null } {
  const { seat, played, dealer, friends, handsAfter } = input;
  const next = calls.map((call) => ({ ...call }));
  const eligible = seat !== dealer && !friends.includes(seat) && !calls.some((call) => call.friend === seat);
  if (!eligible) return { calls: next, answered: null };

  const occurrences = calls.map((call) => Math.floor(copiesOf(call.kind, played) / call.together));
  const answered = calls.findIndex((call, i) => {
    if (call.friend !== null) return false;
    if (call.occurrence === 'last') {
      if (copiesOf(call.kind, played) === 0) return false;
      return handsAfter.every((hand, s) => s === dealer || copiesOf(call.kind, hand) === 0);
    }
    return occurrences[i] > 0 && call.count + occurrences[i] >= call.occurrence;
  });

  if (answered >= 0) {
    const a = calls[answered];
    next[answered].friend = seat;
    // Occurrences in this play up to and including the answering one. A call
    // already at or past its occurrence is answered by the play's first one.
    const upTo = a.occurrence === 'last' ? occurrences[answered] : Math.max(1, a.occurrence - a.count);
    next.forEach((call, j) => {
      if (j === answered || call.friend !== null || call.occurrence === 'last') return;
      if (call.kind !== a.kind || call.together !== a.together) return;
      call.count += Math.min(occurrences[j], upTo);
    });
    return { calls: next, answered };
  }
  next.forEach((call, i) => {
    if (call.friend === null && call.occurrence !== 'last') call.count += occurrences[i];
  });
  return { calls: next, answered: null };
}
