export type CardOutcome =
  | {kind: 'succeeded'; slow: boolean}
  | {kind: 'failed'; failureCode: 'card_declined' | 'insufficient_funds'}
  | {kind: 'unknown'};

export const TEST_CARDS = [
  {number: '4242 4242 4242 4242', result: 'Succeeds, webhook at once'},
  {number: '4000 0000 0000 0077', result: 'Succeeds, webhook after a delay ("slow bank")'},
  {number: '4000 0000 0000 0002', result: 'Declined (card_declined)'},
  {number: '4000 0000 0000 9995', result: 'Declined (insufficient_funds)'},
] as const;

export const normalizeCard = (raw: string) => raw.replace(/[\s-]/g, '');

export function cardOutcome(raw: string): CardOutcome {
  switch (normalizeCard(raw)) {
    case '4242424242424242':
      return {kind: 'succeeded', slow: false};
    case '4000000000000077':
      return {kind: 'succeeded', slow: true};
    case '4000000000000002':
      return {kind: 'failed', failureCode: 'card_declined'};
    case '4000000000009995':
      return {kind: 'failed', failureCode: 'insufficient_funds'};
    default:
      return {kind: 'unknown'};
  }
}

/** "MM/YY" or "MM/YYYY", not before the current month. */
export function expiryInFuture(raw: string, now = new Date()): boolean {
  const m = /^(\d{1,2})\s*\/\s*(\d{2}|\d{4})$/.exec(raw.trim());
  if (!m) return false;
  const month = Number(m[1]);
  let year = Number(m[2]);
  if (month < 1 || month > 12) return false;
  if (m[2]!.length === 2) year += 2000;
  return year > now.getUTCFullYear() || (year === now.getUTCFullYear() && month >= now.getUTCMonth() + 1);
}
