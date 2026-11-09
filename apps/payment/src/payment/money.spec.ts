import {describe, expect, it} from 'vitest';
import {fromCents, serviceCost, toCents} from './money.js';

describe('money', () => {
  it('round-trips cents', () => {
    expect(toCents('1500.00')).toBe(150000n);
    expect(fromCents(5n)).toBe('0.05');
    expect(fromCents(toCents('12.34'))).toBe('12.34');
  });
  it('service_cost = amount - platform_fee', () => {
    expect(serviceCost('100.00', '10.00')).toBe('90.00');
    expect(serviceCost('100.00', '0.00')).toBe('100.00'); // default fee 0
    expect(serviceCost('0.10', '0.03')).toBe('0.07'); // no float drift
  });
  it('rejects a fee above the amount and malformed strings', () => {
    expect(() => serviceCost('5.00', '6.00')).toThrow();
    expect(() => toCents('5')).toThrow();
    expect(() => toCents('-5.00')).toThrow();
  });
});
