import {describe, expect, it} from 'vitest';
import {canTransition, isTerminal, type PaymentStatusName} from './transitions.js';

describe('payment transitions', () => {
  const allowed: [PaymentStatusName, PaymentStatusName][] = [
    ['PENDING', 'SUCCEEDED'],
    ['PENDING', 'FAILED'],
    ['PENDING', 'CANCELLED'],
    ['SUCCEEDED', 'REFUNDED'],
  ];
  const all: PaymentStatusName[] = ['PENDING', 'SUCCEEDED', 'FAILED', 'CANCELLED', 'REFUNDED'];

  it('allows exactly the four documented transitions', () => {
    for (const from of all) {
      for (const to of all) {
        const expected = allowed.some(([f, t]) => f === from && t === to);
        expect(canTransition(from, to), `${from} -> ${to}`).toBe(expected);
      }
    }
  });
  it('CANCELLED -> SUCCEEDED is not allowed (late payment is handled in the ledger instead)', () => {
    expect(canTransition('CANCELLED', 'SUCCEEDED')).toBe(false);
    expect(isTerminal('CANCELLED')).toBe(true);
    expect(isTerminal('SUCCEEDED')).toBe(false);
  });
});
