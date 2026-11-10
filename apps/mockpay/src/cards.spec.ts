import {describe, expect, it} from 'vitest';
import {cardOutcome, expiryInFuture} from './cards.js';

describe('test cards', () => {
  it('maps every documented card', () => {
    expect(cardOutcome('4242 4242 4242 4242')).toEqual({kind: 'succeeded', slow: false});
    expect(cardOutcome('4000000000000077')).toEqual({kind: 'succeeded', slow: true});
    expect(cardOutcome('4000-0000-0000-0002')).toEqual({kind: 'failed', failureCode: 'card_declined'});
    expect(cardOutcome('4000 0000 0000 9995')).toEqual({kind: 'failed', failureCode: 'insufficient_funds'});
  });

  it('treats anything else as unknown', () => {
    expect(cardOutcome('1234 5678 9012 3456').kind).toBe('unknown');
    expect(cardOutcome('').kind).toBe('unknown');
  });

  it('accepts only future expiry dates', () => {
    const now = new Date('2026-06-15T00:00:00Z');
    expect(expiryInFuture('06/26', now)).toBe(true);
    expect(expiryInFuture('05/26', now)).toBe(false);
    expect(expiryInFuture('01/2030', now)).toBe(true);
    expect(expiryInFuture('13/30', now)).toBe(false);
    expect(expiryInFuture('nope', now)).toBe(false);
  });
});
