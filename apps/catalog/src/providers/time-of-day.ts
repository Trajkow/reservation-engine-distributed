const HH_MM = /^([01]\d|2[0-3]):([0-5]\d)$/;

export const hhmmPattern = HH_MM;

/** '09:30' -> Date(1970-01-01T09:30Z), the shape Prisma uses for `@db.Time` columns. */
export function toTimeOfDay(hhmm: string): Date {
  if (!HH_MM.test(hhmm)) throw new Error(`Invalid time of day: ${hhmm}`);
  return new Date(`1970-01-01T${hhmm}:00.000Z`);
}

/** Date(1970-01-01T09:30Z) -> '09:30'. */
export function fromTimeOfDay(date: Date): string {
  const h = String(date.getUTCHours()).padStart(2, '0');
  const m = String(date.getUTCMinutes()).padStart(2, '0');
  return `${h}:${m}`;
}
