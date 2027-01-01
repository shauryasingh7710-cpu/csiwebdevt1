// A compact 20-per-row map of the 100-seat hall. It is a read-only view of the
// live counts: booked seats fill first, then seats on hold, then free seats.
export default function SeatMap({
  confirmedSeats,
  heldSeats,
  capacity,
}: {
  confirmedSeats: number;
  heldSeats: number;
  capacity: number;
}) {
  const booked = Math.max(0, Math.min(capacity, confirmedSeats));
  const held = Math.max(0, Math.min(capacity - booked, heldSeats));
  const seats = Array.from({ length: capacity }, (_, i) =>
    i < booked ? 'booked' : i < booked + held ? 'held' : 'free',
  );
  return (
    <div
      className="seat-map"
      role="img"
      aria-label={`Hall map: ${booked} booked, ${held} on hold, ${capacity - booked - held} free out of ${capacity} seats`}
    >
      {seats.map((state, i) => (
        <span key={i} className={`seat-cell seat-${state}`} />
      ))}
    </div>
  );
}
