import {createHmac} from 'node:crypto';
import {describe, expect, it} from 'vitest';
import {signPayload, verifySignature} from './signature.js';

const SECRET = 'test-secret-123';
const BODY = '{"id":"evt_1","type":"checkout.succeeded"}';

describe('MockPay-Signature', () => {
  it('has the format t=<unix>,v1=<hex hmac of "t.body">', () => {
    const now = 1_700_000_000_500;
    const header = signPayload(SECRET, BODY, now);
    const expected = createHmac('sha256', SECRET).update(`1700000000.${BODY}`).digest('hex');
    expect(header).toBe(`t=1700000000,v1=${expected}`);
    expect(header).toMatch(/^t=\d+,v1=[0-9a-f]{64}$/);
  });

  it('verifies with the right secret and body', () => {
    expect(verifySignature(SECRET, BODY, signPayload(SECRET, BODY))).toBe(true);
  });

  it('rejects a wrong secret, a changed body and a missing or malformed header', () => {
    const header = signPayload(SECRET, BODY);
    expect(verifySignature('other-secret-123', BODY, header)).toBe(false);
    expect(verifySignature(SECRET, BODY + ' ', header)).toBe(false);
    expect(verifySignature(SECRET, BODY, undefined)).toBe(false);
    expect(verifySignature(SECRET, BODY, 'v1=abc')).toBe(false);
    expect(verifySignature(SECRET, BODY, 't=1,v1=zz')).toBe(false);
  });

  it('enforces the 300 s tolerance', () => {
    const now = 1_700_000_000_000;
    const header = signPayload(SECRET, BODY, now);
    expect(verifySignature(SECRET, BODY, header, now + 299_000)).toBe(true);
    expect(verifySignature(SECRET, BODY, header, now + 301_000)).toBe(false);
    expect(verifySignature(SECRET, BODY, header, now - 301_000)).toBe(false);
  });
});
