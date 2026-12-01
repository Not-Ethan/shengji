// Numbers that follow from the player count N and the deck count D
// (docs/rules.md section 2), and the deck counts the app offers.

import { KINDS_PER_DECK } from './cards';

export const MIN_PLAYERS = 4;
export const MAX_PLAYERS = 16;
export const MAX_HAND = 33;

// The most decks the lobby ever considers.
const MAX_DECKS = 12;

export interface TableMath {
  players: number;
  decks: number;
  totalCards: number;
  kitty: number;
  hand: number;
  friends: number;
  totalPoints: number;
  threshold: number;
  step: number;
}

function assertPlayers(players: number): void {
  if (!Number.isInteger(players) || players < MIN_PLAYERS || players > MAX_PLAYERS) {
    throw new RangeError(`players must be an integer ${MIN_PLAYERS}..${MAX_PLAYERS}, got ${players}`);
  }
}

export function tableMath(players: number, decks: number): TableMath {
  assertPlayers(players);
  if (!Number.isInteger(decks) || decks < 1) throw new RangeError(`decks must be a positive integer, got ${decks}`);
  const totalCards = KINDS_PER_DECK * decks;
  // The smallest K >= N with (totalCards - K) divisible by N.
  const kitty = players + (totalCards % players);
  return {
    players,
    decks,
    totalCards,
    kitty,
    hand: (totalCards - kitty) / players,
    friends: Math.floor(players / 2) - 1,
    totalPoints: 100 * decks,
    threshold: 40 * decks,
    step: 20 * decks,
  };
}

export function defaultDecks(players: number): number {
  assertPlayers(players);
  return Math.floor(players / 2);
}

export function allowedDecks(players: number): number[] {
  assertPlayers(players);
  const allowed: number[] = [];
  for (let decks = 1; decks <= MAX_DECKS; decks++) {
    const { hand } = tableMath(players, decks);
    if (hand >= 1 && hand <= MAX_HAND) allowed.push(decks);
  }
  return allowed;
}

export function resolveDecks(setting: 'auto' | number, players: number): number {
  if (setting !== 'auto' && allowedDecks(players).includes(setting)) return setting;
  return defaultDecks(players);
}
