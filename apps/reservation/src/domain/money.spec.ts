import {sumPrices} from './money.js';

describe('sumPrices', () => {
  it('adds exactly, without float error', () => {
    expect(sumPrices(['0.10', '0.20'])).toBe('0.30');
    expect(sumPrices(['19.99', '0.01'])).toBe('20.00');
    expect(sumPrices(['20.50', '5.00', '0.05'])).toBe('25.55');
  });

  it('handles single, zero and large values', () => {
    expect(sumPrices(['0.00'])).toBe('0.00');
    expect(sumPrices(['7'])).toBe('7.00');
    expect(sumPrices(['9999999999.99', '9999999999.99'])).toBe('19999999999.98');
  });
});
