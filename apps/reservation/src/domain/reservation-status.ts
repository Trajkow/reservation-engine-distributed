export const RESERVATION_STATUSES = ['PENDING', 'CONFIRMED', 'COMPLETED', 'CANCELLED', 'EXPIRED', 'NO_SHOW'] as const;
export type ReservationStatus = (typeof RESERVATION_STATUSES)[number];

export const TERMINAL: ReadonlySet<ReservationStatus> = new Set(['COMPLETED', 'CANCELLED', 'EXPIRED', 'NO_SHOW']);

/** Statuses that hold a slot (see the `no_overlapping_bookings` exclusion constraint). */
export const ACTIVE: readonly ReservationStatus[] = ['PENDING', 'CONFIRMED'];

const ALLOWED: Record<ReservationStatus, readonly ReservationStatus[]> = {
  PENDING: ['CONFIRMED', 'CANCELLED', 'EXPIRED'],
  CONFIRMED: ['COMPLETED', 'NO_SHOW', 'CANCELLED'],
  COMPLETED: [],
  CANCELLED: [],
  EXPIRED: [],
  NO_SHOW: [],
};

export function isTerminal(status: ReservationStatus): boolean {
  return TERMINAL.has(status);
}

/**
 * Mirrors the `guard_reservation_mutation` trigger table. The time conditions (EXPIRED only after expires_at,
 * COMPLETED/NO_SHOW only after the window starts) are enforced by the database and by the use cases.
 */
export function canTransition(from: ReservationStatus, to: ReservationStatus): boolean {
  return ALLOWED[from].includes(to);
}
