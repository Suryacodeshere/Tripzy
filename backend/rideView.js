// Shapes ride objects for the person who will receive them.
// The ride-start PIN is shown only to the passenger who booked the ride;
// everyone else (drivers, other users) sees requiresPin instead.

function toPlain(ride) {
  if (!ride) return ride;
  const obj = typeof ride.toObject === 'function' ? ride.toObject() : ride;
  // JSON round-trip removes Mongoose internals and any password hashes
  return JSON.parse(JSON.stringify(obj, (key, value) => (key === 'passwordHash' ? undefined : value)));
}

export function idOf(ref) {
  if (!ref) return '';
  return (ref._id || ref).toString();
}

export function isRidePassenger(ride, userId) {
  return !!userId && idOf(ride.passengerId) === userId.toString();
}

export function isRideDriver(ride, userId) {
  return !!userId && !!ride.driverId && idOf(ride.driverId) === userId.toString();
}

export function withoutPin(ride) {
  const plain = toPlain(ride);
  if (!plain) return plain;
  const requiresPin = !!plain.startOtp;
  delete plain.startOtp;
  return { ...plain, requiresPin };
}

export function rideForViewer(ride, userId) {
  if (!ride) return ride;
  if (isRidePassenger(ride, userId)) return toPlain(ride);
  return withoutPin(ride);
}

export function sanitizeRide(ride) {
  return toPlain(ride);
}
