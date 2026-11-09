export type PaymentStatusName = 'PENDING' | 'SUCCEEDED' | 'FAILED' | 'CANCELLED' | 'REFUNDED';

/** Mirrors the DB trigger `payment.guard_payment_status` (the trigger stays the last line of defence). */
const ALLOWED: Record<PaymentStatusName, readonly PaymentStatusName[]> = {
  PENDING: ['SUCCEEDED', 'FAILED', 'CANCELLED'],
  SUCCEEDED: ['REFUNDED'],
  FAILED: [],
  CANCELLED: [],
  REFUNDED: [],
};

export function canTransition(from: PaymentStatusName, to: PaymentStatusName): boolean {
  return ALLOWED[from].includes(to);
}

export const isTerminal = (status: PaymentStatusName): boolean => ALLOWED[status].length === 0;
