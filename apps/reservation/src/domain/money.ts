/** Sums 2-decimal price strings exactly (in cents), returning a 2-decimal string. */
export function sumPrices(prices: string[]): string {
  const cents = prices.reduce((sum, p) => {
    const [whole, frac = ''] = p.split('.');
    return sum + BigInt(whole) * 100n + BigInt(frac.padEnd(2, '0').slice(0, 2));
  }, 0n);
  return `${cents / 100n}.${String(cents % 100n).padStart(2, '0')}`;
}
