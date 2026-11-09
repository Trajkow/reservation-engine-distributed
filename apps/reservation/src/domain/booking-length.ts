export type BookableService = {duration: number; bufferMinutes: number};

/**
 * Length of a booking for a set of services: durations add up, while the cleanup buffer is
 * counted once (the largest one) after the whole booking.
 */
export function bookingLength(services: BookableService[]): {durationMin: number; bufferMin: number} {
  return {
    durationMin: services.reduce((sum, s) => sum + s.duration, 0),
    bufferMin: services.reduce((max, s) => Math.max(max, s.bufferMinutes), 0),
  };
}
