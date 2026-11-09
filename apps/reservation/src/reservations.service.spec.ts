import {describe, expect, it} from 'vitest';
import {parseIdempotencyKey} from './infrastructure/idempotency.repository.js';
import {requestHash} from './infrastructure/request-hash.js';
import {reservationPaymentMode} from './reservations.service.js';

describe('reservationPaymentMode', () => {
  it('PAY_UPFRONT wins, then PAY_ON_SITE, else FREE', () => {
    expect(reservationPaymentMode(['FREE', 'PAY_ON_SITE', 'PAY_UPFRONT'])).toBe('PAY_UPFRONT');
    expect(reservationPaymentMode(['FREE', 'PAY_ON_SITE'])).toBe('PAY_ON_SITE');
    expect(reservationPaymentMode(['FREE', 'FREE'])).toBe('FREE');
  });
});

describe('parseIdempotencyKey', () => {
  it('accepts 1-100 characters, rejects the rest with IDEMPOTENCY_KEY_REQUIRED', () => {
    expect(parseIdempotencyKey('k')).toBe('k');
    expect(parseIdempotencyKey('x'.repeat(100))).toHaveLength(100);
    for (const bad of [undefined, '', 'x'.repeat(101)]) {
      expect(() => parseIdempotencyKey(bad)).toThrow(expect.objectContaining({code: 'IDEMPOTENCY_KEY_REQUIRED', httpStatus: 400}));
    }
  });
});

describe('requestHash', () => {
  it('is independent of key order and ignores undefined fields', () => {
    expect(requestHash({params: {a: 1, b: 2}, body: {x: 1, y: undefined}})).toBe(requestHash({params: {b: 2, a: 1}, body: {x: 1}}));
    expect(requestHash({params: {}, body: {x: 1}})).not.toBe(requestHash({params: {}, body: {x: 2}}));
  });
});
