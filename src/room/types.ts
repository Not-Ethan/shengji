// The room's state and the messages that cross the wire: intents from clients,
// views and events to them. Everything here is plain data that survives
// JSON.parse(JSON.stringify(x)). Tokens live only in RoomState, never in a
// view or an event (design 7.1); a view holds only what its player may know
// (docs/rules.md section 13), and never the id of a card that is still in
// another player's hand or in the hidden kitty (rules 3: identical copies
// cannot be told apart).

import type {
  Call,
  CardId,
  Declaration,
  Kind,
  Play,
  RoundError,
  RoundEvent,
  RoundPhase,
  RoundResult,
  RoundState,
  TableMath,
  Trump,
  Unit,
} from '../engine/index';

export type Speed = 'fast' | 'normal' | 'slow' | 'verySlow';
export interface Settings { decks: 'auto' | number; speed: Speed }
export interface PlayerRec { id: string; name: string; tokens: string[]; level: number }
export type RoomPhase = 'lobby' | 'round' | 'roundEnd' | 'gameOver';
export interface Notice { seq: number; type: 'claimed'; playerId: string }
export interface RoomState {
  schema: 1;
  code: string;
  createdAt: number;
  lastActiveAt: number;
  seq: number;                    // +1 on every accepted change
  hostId: string | null;
  settings: Settings;
  players: PlayerRec[];           // seat order
  phase: RoomPhase;
  decks: number | null;           // fixed when the game starts; null in the lobby
  roundNumber: number;            // 0 in the lobby
  round: RoundState | null;       // kept through roundEnd and gameOver so the result stays visible
  winners: number[] | null;       // seats, at gameOver
  dealTickAt: number | null;
  declareEndsAt: number | null;
  notices: Notice[];              // most recent last, at most 5
}
export type Intent =
  | { t: 'hello'; token: string; build: string }
  | { t: 'join'; name: string }
  | { t: 'claim'; playerId: string }
  | { t: 'leave' }
  | { t: 'settings'; decks?: 'auto' | number; speed?: Speed }
  | { t: 'reorder'; order: string[] }
  | { t: 'remove'; playerId: string }
  | { t: 'start' }
  | { t: 'declare'; cards: CardId[] }
  | { t: 'pass' }
  | { t: 'bury'; cards: CardId[] }
  | { t: 'call'; calls: Call[] }
  | { t: 'play'; cards: CardId[] }
  | { t: 'nextRound' }
  | { t: 'newGame' };
export type RoomError = 'bad-message' | 'no-room' | 'not-seated' | 'already-seated' | 'not-host' | 'wrong-phase'
  | 'name-empty' | 'name-taken' | 'room-full' | 'game-started' | 'seat-online' | 'no-such-player'
  | 'too-few-players' | 'bad-order' | 'bad-setting' | RoundError;
export type GameEvent = RoundEvent
  | { type: 'joined'; playerId: string } | { type: 'left'; playerId: string } | { type: 'claimed'; playerId: string }
  | { type: 'started' } | { type: 'dealt' } | { type: 'gameOver'; winners: number[] };

export interface PlayerView { id: string; name: string; level: number; online: boolean }
export interface CallView { kind: Kind; together: number; occurrence: number | 'last'; dealerHolds: boolean; friend: number | null }
// A failed throw as everyone sees it (rules 9.2). Identical copies cannot be
// told apart (rules 3), so a card that is shown but stays in a hand travels as
// its kind, never as its id.
export interface FailedThrowView {
  seat: number;
  attempted: Kind[];              // the kinds of every card of the attempt, in sortHand order (the cards taken back are still in the leader's hand)
  forced: CardId[];               // the forced play's ids (those cards were played: they are also the trick's first play)
  beatenBy: number;
}
export interface TrickView {
  leadSeat: number; units: Unit[]; plays: Play[]; failedThrow: FailedThrowView | null;
  winning: number;                // seat currently winning (the winner, for a finished trick)
  points: number;                 // points among the cards played so far
}
export interface RoundView {
  phase: RoundPhase;
  level: number;
  levels: number[];               // every player's level when the round began, in seat order
  trump: Trump | null;
  dealer: number | null;
  firstRound: boolean;
  dealt: number;
  handSizes: number[];
  hand: CardId[];                 // the viewer's own cards ([] without a seat)
  kittySize: number;
  kittyTaken: CardId[];           // the dealer's own view while burying; [] for everyone else and at other times
  buried: CardId[];               // the dealer's own view while calling and playing: the cards it buried (rules 5.3); [] for everyone else and at other times (at the end, result.kitty shows them to everyone)
  kittyRevealed: Kind[];          // the kinds turned up under rules 6.4, in the order turned (never ids: those cards go into the dealer's hand)
  declarations: Declaration[];
  passed: boolean[];
  declareEndsAt: number | null;
  calls: CallView[];
  friends: number[];
  piles: number[];
  caught: number;
  turn: number | null;
  trick: TrickView | null;
  lastTrick: TrickView | null;
  tricksPlayed: number;
  result: (RoundResult & { kitty: CardId[] }) | null;
}
export interface View {
  build: string;
  seq: number;
  code: string;
  phase: RoomPhase;
  you: { id: string; seat: number; isHost: boolean } | null;
  hostId: string | null;
  players: PlayerView[];          // seat order
  settings: Settings;
  decks: number;                  // resolved deck count for the current table
  allowedDecks: number[];
  math: TableMath | null;         // null with fewer than 4 players
  canJoin: boolean;               // the viewer has no seat, the room is in the lobby and not full
  claimable: string[];            // the viewer has no seat: ids of offline seats
  roundNumber: number;
  round: RoundView | null;
  winners: number[] | null;
  notices: Notice[];
}
export type ServerMsg = { t: 'view'; view: View; events: GameEvent[] } | { t: 'error'; error: RoomError } | { t: 'reload' };
