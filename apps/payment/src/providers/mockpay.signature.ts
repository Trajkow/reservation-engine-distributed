import {createHmac, timingSafeEqual} from 'node:crypto';

export const MOCKPAY_SIGNATURE_HEADER = 'mockpay-signature';
export const SIGNATURE_TOLERANCE_S = 300;

/** `hex(hmac_sha256(secret, "<t>.<rawBody>"))` */
export function signPayload(secret: string, timestamp: number, rawBody: Buffer | string): string {
  return createHmac('sha256', secret).update(`${timestamp}.`).update(rawBody).digest('hex');
}

/** The full `MockPay-Signature` header value. */
export const signatureHeader = (secret: string, timestamp: number, rawBody: Buffer | string): string =>
  `t=${timestamp},v1=${signPayload(secret, timestamp, rawBody)}`;

export type SignatureCheck = 'ok' | 'missing' | 'malformed' | 'expired' | 'mismatch';

/**
 * Verifies `t=<unix>,v1=<hex>[,v1=<hex>]`: the timestamp must be within `toleranceS` seconds of now (replay window),
 * and one `v1` must equal the HMAC, compared in constant time.
 */
export function checkSignature(
  secret: string,
  rawBody: Buffer | string,
  header: string | undefined,
  nowMs: number = Date.now(),
  toleranceS: number = SIGNATURE_TOLERANCE_S,
): SignatureCheck {
  if (!header) return 'missing';
  let timestamp: number | undefined;
  const candidates: string[] = [];
  for (const part of header.split(',')) {
    const eq = part.indexOf('=');
    if (eq < 0) continue;
    const key = part.slice(0, eq).trim();
    const value = part.slice(eq + 1).trim();
    if (key === 't' && /^\d{1,12}$/.test(value)) timestamp = Number(value);
    else if (key === 'v1' && /^[0-9a-f]{64}$/i.test(value)) candidates.push(value);
  }
  if (timestamp === undefined || candidates.length === 0) return 'malformed';
  if (Math.abs(nowMs / 1000 - timestamp) > toleranceS) return 'expired';
  const expected = Buffer.from(signPayload(secret, timestamp, rawBody), 'hex');
  const ok = candidates.some((c) => {
    const given = Buffer.from(c, 'hex');
    return given.length === expected.length && timingSafeEqual(given, expected);
  });
  return ok ? 'ok' : 'mismatch';
}
