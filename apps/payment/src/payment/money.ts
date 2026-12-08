/** Decimal strings with exactly 2 decimals ("1500.00") <-> integer cents, so money math never touches floats. */

const MONEY = /^\d+\.\d{2}$/;

export function toCents(amount: string): bigint {
  if (!MONEY.test(amount)) throw new RangeError(`Not a money string with 2 decimals: ${amount}`);
  const [whole, frac] = amount.split('.');
  return BigInt(whole) * 100n + BigInt(frac);
}

export function fromCents(cents: bigint): string {
  if (cents < 0n) throw new RangeError('Negative amounts are not used');
  return `${cents / 100n}.${(cents % 100n).toString().padStart(2, '0')}`;
}

/** `service_cost = amount - platform_fee` (docs/architecture/arhitektura.md sections 5.3 and 7.3). The fee can never exceed the amount. */
export function serviceCost(amount: string, platformFee: string): string {
  const cost = toCents(amount) - toCents(platformFee);
  if (cost < 0n) throw new RangeError('platform fee exceeds the amount');
  return fromCents(cost);
}

/** A Prisma Decimal in the wire format (2 decimals). */
export const money = (value: {toFixed(digits: number): string}): string => value.toFixed(2);
