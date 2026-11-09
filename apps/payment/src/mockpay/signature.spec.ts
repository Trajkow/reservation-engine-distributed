import {describe, expect, it} from 'vitest';
import {signBody, verifySignature} from './signature.js';

describe('webhook signature', () => {
  const body = Buffer.from('{"eventId":"e1"}');
  const sig = signBody('secret-1234', body);

  it('is hex(hmac_sha256(secret, rawBody))', () => {
    expect(sig).toMatch(/^[0-9a-f]{64}$/);
    expect(verifySignature('secret-1234', body, sig)).toBe(true);
  });
  it('rejects a wrong secret, a changed body, and missing or malformed signatures', () => {
    expect(verifySignature('other-secret', body, sig)).toBe(false);
    expect(verifySignature('secret-1234', Buffer.from('{"eventId":"e2"}'), sig)).toBe(false);
    expect(verifySignature('secret-1234', body, undefined)).toBe(false);
    expect(verifySignature('secret-1234', body, '')).toBe(false);
    expect(verifySignature('secret-1234', body, 'abcd')).toBe(false);
    expect(verifySignature('secret-1234', body, sig.slice(0, 62) + 'zz')).toBe(false);
  });
});
