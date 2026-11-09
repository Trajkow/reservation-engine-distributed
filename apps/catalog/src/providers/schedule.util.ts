export type ScheduleInterval = {dayOfWeek: number; start: string; end: string};

/** Zero-padded 'HH:mm' strings compare correctly as text. Touching intervals (end == next start) are fine. */
export function hasOverlap(intervals: ScheduleInterval[]): boolean {
  const sorted = [...intervals].sort((a, b) => a.dayOfWeek - b.dayOfWeek || a.start.localeCompare(b.start));
  for (let i = 1; i < sorted.length; i++) {
    const prev = sorted[i - 1];
    const cur = sorted[i];
    if (prev.dayOfWeek === cur.dayOfWeek && cur.start < prev.end) return true;
  }
  return false;
}

export function sortIntervals<T extends ScheduleInterval>(intervals: T[]): T[] {
  return [...intervals].sort((a, b) => a.dayOfWeek - b.dayOfWeek || a.start.localeCompare(b.start));
}
