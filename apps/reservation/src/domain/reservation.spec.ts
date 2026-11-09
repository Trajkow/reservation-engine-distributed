import {canConsumerCancel, canProviderCancel} from './cancellation.js';
import {canTransition, isTerminal, RESERVATION_STATUSES, type ReservationStatus} from './reservation-status.js';

describe('reservation status transitions', () => {
  const allowed: [ReservationStatus, ReservationStatus][] = [
    ['PENDING', 'CONFIRMED'],
    ['PENDING', 'CANCELLED'],
    ['PENDING', 'EXPIRED'],
    ['CONFIRMED', 'COMPLETED'],
    ['CONFIRMED', 'NO_SHOW'],
    ['CONFIRMED', 'CANCELLED'],
  ];

  it('matches the full 6x6 matrix', () => {
    for (const from of RESERVATION_STATUSES) {
      for (const to of RESERVATION_STATUSES) {
        const expected = allowed.some(([f, t]) => f === from && t === to);
        expect(canTransition(from, to), `${from} -> ${to}`).toBe(expected);
      }
    }
  });

  it('has exactly six allowed transitions', () => {
    const count = RESERVATION_STATUSES.flatMap((f) => RESERVATION_STATUSES.filter((t) => canTransition(f, t))).length;
    expect(count).toBe(6);
  });

  it('treats COMPLETED, CANCELLED, EXPIRED and NO_SHOW as terminal with no way out', () => {
    for (const s of ['COMPLETED', 'CANCELLED', 'EXPIRED', 'NO_SHOW'] as const) {
      expect(isTerminal(s)).toBe(true);
      expect(RESERVATION_STATUSES.some((t) => canTransition(s, t))).toBe(false);
    }
    expect(isTerminal('PENDING')).toBe(false);
    expect(isTerminal('CONFIRMED')).toBe(false);
  });
});

describe('cancellation rules', () => {
  const now = new Date('2026-06-01T10:00:00Z');
  const startIn = (min: number) => new Date(now.getTime() + min * 60_000);

  it('allows a consumer to cancel only strictly before the cutoff', () => {
    expect(canConsumerCancel({startAt: startIn(121), now, cutoffMinutes: 120})).toBe(true);
    expect(canConsumerCancel({startAt: startIn(120), now, cutoffMinutes: 120})).toBe(false); // exactly at cutoff
    expect(canConsumerCancel({startAt: startIn(119), now, cutoffMinutes: 120})).toBe(false);
  });

  it('with a zero cutoff, allows until the start instant', () => {
    expect(canConsumerCancel({startAt: startIn(1), now, cutoffMinutes: 0})).toBe(true);
    expect(canConsumerCancel({startAt: startIn(0), now, cutoffMinutes: 0})).toBe(false);
    expect(canConsumerCancel({startAt: startIn(-5), now, cutoffMinutes: 0})).toBe(false);
  });

  it('lets providers cancel any non-terminal reservation', () => {
    expect(canProviderCancel(false)).toBe(true);
    expect(canProviderCancel(true)).toBe(false);
  });
});
