import type { ScheduleInterval } from "@/lib/schemas/provider";

/** Mirrors backend/src/modules/providers/schedule.util.ts. Zero-padded 'HH:mm' compare correctly as text. */
export function hasOverlap(intervals: ScheduleInterval[]): boolean {
  return findOverlapDay(intervals) !== null;
}

/** The first day (0 = Sunday) that has two overlapping intervals, or null. Touching intervals are fine. */
export function findOverlapDay(intervals: ScheduleInterval[]): number | null {
  const sorted = [...intervals].sort((a, b) => a.dayOfWeek - b.dayOfWeek || a.start.localeCompare(b.start));
  for (let i = 1; i < sorted.length; i++) {
    if (sorted[i - 1].dayOfWeek === sorted[i].dayOfWeek && sorted[i].start < sorted[i - 1].end) return sorted[i].dayOfWeek;
  }
  return null;
}

export function sortIntervals(intervals: ScheduleInterval[]): ScheduleInterval[] {
  return [...intervals].sort((a, b) => a.dayOfWeek - b.dayOfWeek || a.start.localeCompare(b.start));
}
