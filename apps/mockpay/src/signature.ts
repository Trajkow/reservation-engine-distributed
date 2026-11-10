import {createHmac, timingSafeEqual} from 'node:crypto';

export const SIGNATURE_HEADER = 'MockPay-Signature';
export const TOLERANCE_S = 300;

const hmac = (secret: string, t: number, rawBody: string) =>
  createHmac('sha256', secret).update(`${t}.${rawBody}`).digest('hex');

/** `t=<unix seconds>,v1=<hex hmac-sha256 of "<t>.<rawBody>">` (Stripe's scheme). */
export function signPayload(secret: string, rawBody: string, nowMs = Date.now()): string {
  const t = Math.floor(nowMs / 1000);
  return `t=${t},v1=${hmac(secret, t, rawBody)}`;
}

/** Reference verifier (what payment implements): tolerance 300 s, timing-safe compare. */
export function verifySignature(secret: string, rawBody: string, header: string | undefined, nowMs = Date.now()): boolean {
  if (!header) return false;
  const parts = Object.fromEntries(header.split(',').map((p) => p.trim().split('=') as [string, string]));
  const t = Number(parts.t);
  const v1 = parts.v1;
  if (!Number.isInteger(t) || !v1 || !/^[0-9a-f]{64}$/i.test(v1)) return false;
  if (Math.abs(Math.floor(nowMs / 1000) - t) > TOLERANCE_S) return false;
  const expected = Buffer.from(hmac(secret, t, rawBody), 'hex');
  const given = Buffer.from(v1, 'hex');
  return given.length === expected.length && timingSafeEqual(given, expected);
}
