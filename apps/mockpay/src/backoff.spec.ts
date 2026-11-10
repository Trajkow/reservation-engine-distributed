import {describe, expect, it} from 'vitest';
import {backoffSeconds} from './backoff.js';

describe('backoff schedule', () => {
  it('is 2, 5, 10, 30, 60, 60, ...', () => {
    expect([1, 2, 3, 4, 5, 6, 7, 20].map(backoffSeconds)).toEqual([2, 5, 10, 30, 60, 60, 60, 60]);
  });
});
