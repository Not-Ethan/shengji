// The rows of the levels sheet (design 5.3: "a way to open a levels table for
// all players"): every player with their level, highest first (ties in seat
// order), and in a round their side and, for attackers, their point pile.

import type { View } from '../../room/types';

export interface LevelRow {
  id: string;
  name: string;
  seat: number;
  level: number;
  online: boolean;
  you: boolean;
  dealer: boolean;
  friend: boolean;
  points: number | null; // an attacker's pile; null for the dealer's side or outside a round
}

export function levelRows(view: View): LevelRow[] {
  const r = view.round;
  const rows = view.players.map((p, seat): LevelRow => {
    const dealer = r !== null && r.dealer === seat;
    const friend = r !== null && r.friends.includes(seat);
    return {
      id: p.id,
      name: p.name,
      seat,
      level: p.level,
      online: p.online,
      you: view.you?.seat === seat,
      dealer,
      friend,
      points: r !== null && r.dealer !== null && !dealer && !friend ? (r.piles[seat] ?? 0) : null,
    };
  });
  return rows.sort((a, b) => b.level - a.level || a.seat - b.seat);
}
