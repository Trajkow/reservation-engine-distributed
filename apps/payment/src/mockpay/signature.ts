import {createHmac, timingSafeEqual} from 'node:crypto';

export const SIGNATURE_HEADER = 'x-mockpay-signature';

/** `hex(hmac_sha256(secret, rawBody))` */
export function signBody(secret: string, rawBody: Buffer | string): string {
  return createHmac('sha256', secret).update(rawBody).digest('hex');
}

/** Constant-time comparison; false for a missing, malformed or wrong-length signature. */
export function verifySignature(secret: string, rawBody: Buffer | string, signature: string | undefined): boolean {
  if (!signature || !/^[0-9a-f]{64}$/i.test(signature)) return false;
  const expected = Buffer.from(signBody(secret, rawBody), 'hex');
  const given = Buffer.from(signature, 'hex');
  return given.length === expected.length && timingSafeEqual(given, expected);
}
