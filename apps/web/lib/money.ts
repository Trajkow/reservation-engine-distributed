/** Sums 2-decimal price strings exactly (in cents). Mirrors backend/src/modules/reservations/domain/money.ts. */
export function sumPrices(prices: string[]): string {
  const cents = prices.reduce((sum, p) => {
    const [whole, frac = ""] = p.split(".");
    return sum + BigInt(whole) * BigInt(100) + BigInt(frac.padEnd(2, "0").slice(0, 2));
  }, BigInt(0));
  return `${cents / BigInt(100)}.${String(cents % BigInt(100)).padStart(2, "0")}`;
}

const formatters: Partial<Record<"EUR" | "MKD", Intl.NumberFormat>> = {};

/** "25.00" + EUR -> "€25.00"; MKD renders as "MKD 1,500.00". Amounts are 2-decimal strings from the backend. */
export function formatMoney(amount: string, currency: "EUR" | "MKD"): string {
  const nf = (formatters[currency] ??= new Intl.NumberFormat("en-US", {
    style: "currency",
    currency,
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }));
  return nf.format(Number(amount));
}
