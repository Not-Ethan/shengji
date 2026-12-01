// The other players around the felt, in play order, the viewer at the bottom
// (design 5.3); positions from lib/seatLayout.

import type { RoundView, View } from '../../room/types';
import type { SeatSpot } from '../lib/seatLayout';
import { Seat } from './Seat';

export function Seats(props: { view: View; round: RoundView; spots: readonly SeatSpot[] }): React.JSX.Element {
  const { view, round, spots } = props;
  return (
    <>
      {spots.map((spot) => {
        const player = view.players[spot.seat];
        return player ? <Seat key={player.id} player={player} spot={spot} round={round} /> : null;
      })}
    </>
  );
}
