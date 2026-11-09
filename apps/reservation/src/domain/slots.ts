import {DateTime} from 'luxon';

export interface SlotQuery {
  /** IANA zone of the provider; the schedule is wall-clock time in this zone. */
  providerTz: string;
  /** dayOfWeek: 0 = Sunday. Times are local 'HH:mm', intervals are half-open [start, end). */
  schedule: {dayOfWeek: number; start: string; end: string}[];
  exceptions: {startAt: Date; endAt: Date}[];
  /** Windows of PENDING/CONFIRMED reservations; they already include their own buffer. */
  busy: {startAt: Date; endAt: Date}[];
  durationMin: number;
  bufferMin: number;
  minNoticeMin: number;
  maxAdvanceDays: number;
  now: Date;
  /** Inclusive instant. */
  from: Date;
  /** Exclusive instant. */
  to: Date;
  stepMin?: number;
}

const MIN_MS = 60_000;
const DAY_MS = 24 * 60 * MIN_MS;
const DEFAULT_STEP_MIN = 15;

type Range = {startAt: Date; endAt: Date};

/** Half-open overlap: touching ranges do not overlap. */
function overlaps(aStart: number, aEnd: number, r: Range): boolean {
  return aStart < r.endAt.getTime() && r.startAt.getTime() < aEnd;
}

function localInstant(date: DateTime, hhmm: string, zone: string): number {
  const [hour, minute] = hhmm.split(':').map(Number);
  // luxon shifts non-existent local times forward and picks the earlier offset for ambiguous ones.
  return DateTime.fromObject({year: date.year, month: date.month, day: date.day, hour, minute}, {zone}).toMillis();
}

/** Sorted, de-duplicated UTC start instants of all bookable slots in [from, to). */
export function computeSlots(q: SlotQuery): Date[] {
  const step = (q.stepMin ?? DEFAULT_STEP_MIN) * MIN_MS;
  const fromMs = q.from.getTime();
  const toMs = q.to.getTime();
  if (!(fromMs < toMs) || q.durationMin <= 0 || step <= 0) return [];

  const durationMs = q.durationMin * MIN_MS;
  const bufferMs = q.bufferMin * MIN_MS;
  const earliest = q.now.getTime() + q.minNoticeMin * MIN_MS;
  const latest = q.now.getTime() + q.maxAdvanceDays * DAY_MS;

  const firstDay = DateTime.fromMillis(fromMs, {zone: q.providerTz}).startOf('day');
  const lastDay = DateTime.fromMillis(toMs - 1, {zone: q.providerTz}).startOf('day');

  const starts = new Set<number>();
  for (let day = firstDay; day <= lastDay; day = day.plus({days: 1}).startOf('day')) {
    const dayOfWeek = day.weekday % 7; // luxon: 1 = Monday ... 7 = Sunday -> 0 = Sunday
    for (const interval of q.schedule) {
      if (interval.dayOfWeek !== dayOfWeek) continue;
      const intervalStart = localInstant(day, interval.start, q.providerTz);
      const intervalEnd = localInstant(day, interval.end, q.providerTz);

      // Iterate in absolute time so DST changes can never produce duplicate or backwards instants.
      for (let s = intervalStart; s + durationMs <= intervalEnd; s += step) {
        if (s < fromMs || s >= toMs) continue;
        if (s < earliest || s > latest) continue;
        if (q.exceptions.some((e) => overlaps(s, s + durationMs, e))) continue;
        if (q.busy.some((b) => overlaps(s, s + durationMs + bufferMs, b))) continue;
        starts.add(s);
      }
    }
  }
  return [...starts].sort((a, b) => a - b).map((ms) => new Date(ms));
}

/** Same rules as computeSlots, for one candidate start (used to re-validate inside the booking transaction). */
export function isSlotAvailable(q: Omit<SlotQuery, 'from' | 'to'>, start: Date): boolean {
  const from = start;
  const to = new Date(start.getTime() + 1);
  return computeSlots({...q, from, to}).some((s) => s.getTime() === start.getTime());
}
