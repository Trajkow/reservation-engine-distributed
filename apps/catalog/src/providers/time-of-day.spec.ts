import {hasOverlap} from './schedule.util.js';
import {fromTimeOfDay, toTimeOfDay} from './time-of-day.js';

describe('time of day helpers', () => {
  it('round-trips HH:mm through a Date', () => {
    for (const t of ['00:00', '09:30', '12:05', '23:59']) {
      expect(fromTimeOfDay(toTimeOfDay(t))).toBe(t);
    }
    expect(toTimeOfDay('09:30').toISOString()).toBe('1970-01-01T09:30:00.000Z');
  });

  it('rejects malformed times', () => {
    for (const t of ['9:30', '24:00', '12:60', 'noon', '']) {
      expect(() => toTimeOfDay(t)).toThrow();
    }
  });
});

describe('hasOverlap', () => {
  const i = (dayOfWeek: number, start: string, end: string) => ({dayOfWeek, start, end});

  it('is false for disjoint and touching intervals', () => {
    expect(hasOverlap([i(1, '09:00', '12:00'), i(1, '12:00', '17:00'), i(1, '18:00', '20:00')])).toBe(false);
  });

  it('ignores the same hours on different days', () => {
    expect(hasOverlap([i(1, '09:00', '17:00'), i(2, '09:00', '17:00')])).toBe(false);
  });

  it('detects partial overlap, containment and duplicates (any input order)', () => {
    expect(hasOverlap([i(1, '10:00', '14:00'), i(1, '09:00', '11:00')])).toBe(true);
    expect(hasOverlap([i(3, '09:00', '17:00'), i(3, '10:00', '11:00')])).toBe(true);
    expect(hasOverlap([i(0, '09:00', '10:00'), i(0, '09:00', '10:00')])).toBe(true);
  });

  it('is false for empty and single', () => {
    expect(hasOverlap([])).toBe(false);
    expect(hasOverlap([i(1, '09:00', '10:00')])).toBe(false);
  });
});
