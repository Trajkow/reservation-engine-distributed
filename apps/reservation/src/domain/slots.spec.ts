import {DateTime} from 'luxon';
import {bookingLength} from './booking-length.js';
import {computeSlots, isSlotAvailable, type SlotQuery} from './slots.js';

const TZ = 'Europe/Skopje';
const iso = (d: Date) => d.toISOString();
const utc = (s: string) => new Date(s);
const localDay = (date: string, zone: string) => {
  const from = DateTime.fromISO(date, {zone}).startOf('day');
  return {from: from.toJSDate(), to: from.plus({days: 1}).toJSDate()};
};

/** 2026-06-01 is a Monday (UTC+2 in Skopje). */
const MONDAY = '2026-06-01';
const base = (over: Partial<SlotQuery> = {}): SlotQuery => ({
  providerTz: TZ,
  schedule: [{dayOfWeek: 1, start: '09:00', end: '12:00'}],
  exceptions: [],
  busy: [],
  durationMin: 60,
  bufferMin: 0,
  minNoticeMin: 0,
  maxAdvanceDays: 400,
  now: utc('2026-01-01T00:00:00Z'),
  ...localDay(MONDAY, TZ),
  ...over,
});
/** Local Monday HH:mm in Skopje (UTC+2) as an instant. */
const at = (hhmm: string) => DateTime.fromISO(`${MONDAY}T${hhmm}`, {zone: TZ}).toJSDate();
const times = (slots: Date[], zone = TZ) => slots.map((d) => DateTime.fromJSDate(d, {zone}).toFormat('HH:mm'));

describe('bookingLength', () => {
  it('sums durations and counts the largest buffer once', () => {
    expect(bookingLength([{duration: 30, bufferMinutes: 5}, {duration: 45, bufferMinutes: 15}])).toEqual({
      durationMin: 75,
      bufferMin: 15,
    });
    expect(bookingLength([{duration: 30, bufferMinutes: 0}])).toEqual({durationMin: 30, bufferMin: 0});
  });
});

describe('computeSlots', () => {
  it('lists a basic day: 09:00-12:00, 60 min, step 15 -> 09:00..11:00 (9 slots)', () => {
    const slots = times(computeSlots(base()));
    expect(slots).toHaveLength(9);
    expect(slots[0]).toBe('09:00');
    expect(slots[8]).toBe('11:00');
  });

  it('returns nothing on days without a schedule, or for an empty/inverted range', () => {
    expect(computeSlots(base({schedule: [{dayOfWeek: 2, start: '09:00', end: '12:00'}]}))).toEqual([]);
    expect(computeSlots(base({from: at('10:00'), to: at('10:00')}))).toEqual([]);
  });

  it('supports two intervals on one day', () => {
    const slots = times(
      computeSlots(
        base({
          schedule: [
            {dayOfWeek: 1, start: '13:00', end: '14:30'},
            {dayOfWeek: 1, start: '09:00', end: '10:30'},
          ],
          durationMin: 60,
          stepMin: 30,
        }),
      ),
    );
    expect(slots).toEqual(['09:00', '09:30', '13:00', '13:30']);
  });

  it('never lets a booking cross the end of its interval', () => {
    const slots = times(computeSlots(base({durationMin: 90, stepMin: 30})));
    expect(slots).toEqual(['09:00', '09:30', '10:00', '10:30']);
  });

  it('allows a busy window that only touches the slot', () => {
    const slots = times(computeSlots(base({busy: [{startAt: at('10:00'), endAt: at('11:00')}], stepMin: 60})));
    // 09:00-10:00 touches the busy start, 11:00-12:00 touches its end
    expect(slots).toEqual(['09:00', '11:00']);
  });

  it('removes slots overlapping a busy window', () => {
    const slots = times(computeSlots(base({busy: [{startAt: at('10:00'), endAt: at('10:30')}], durationMin: 30})));
    expect(slots).not.toContain('09:45');
    expect(slots).not.toContain('10:00');
    expect(slots).not.toContain('10:15');
    expect(slots).toContain('09:30');
    expect(slots).toContain('10:30');
  });

  it('applies the buffer after the booking: busy at 10:00 blocks a 09:30 start (30 min + 15 buffer)', () => {
    const q = base({durationMin: 30, bufferMin: 15, busy: [{startAt: at('10:00'), endAt: at('10:30')}]});
    const slots = times(computeSlots(q));
    expect(slots).toContain('09:15'); // ends 09:45 + 15 = 10:00, touches
    expect(slots).not.toContain('09:30');
    // the buffer is not applied before the booking
    expect(slots).toContain('10:30');
  });

  it('lets the buffer run past the interval end', () => {
    const slots = times(computeSlots(base({durationMin: 60, bufferMin: 30})));
    expect(slots).toContain('11:00');
    expect(slots).toHaveLength(9);
  });

  it('blocks slots overlapping an exception but allows ones touching its edges', () => {
    const q = base({exceptions: [{startAt: at('10:00'), endAt: at('11:00')}], stepMin: 30, durationMin: 60});
    expect(times(computeSlots(q))).toEqual(['09:00', '11:00']);
  });

  it('does not apply the buffer against exceptions', () => {
    const q = base({exceptions: [{startAt: at('10:00'), endAt: at('11:00')}], stepMin: 60, durationMin: 60, bufferMin: 30});
    expect(times(computeSlots(q))).toContain('09:00');
  });

  it('handles an exception covering only part of a day (and a multi-day one)', () => {
    const part = times(computeSlots(base({exceptions: [{startAt: at('09:30'), endAt: at('10:30')}], durationMin: 30})));
    expect(part).toEqual(['09:00', '10:30', '10:45', '11:00', '11:15', '11:30']);
    const all = computeSlots(base({exceptions: [{startAt: utc('2026-05-30T00:00:00Z'), endAt: utc('2026-06-05T00:00:00Z')}]}));
    expect(all).toEqual([]);
  });

  it('enforces minimum notice (inclusive boundary)', () => {
    const now = at('08:00');
    expect(times(computeSlots(base({now, minNoticeMin: 90, durationMin: 30})))[0]).toBe('09:30');
    expect(times(computeSlots(base({now, minNoticeMin: 91, durationMin: 30})))[0]).toBe('09:45');
  });

  it('enforces the maximum advance horizon (inclusive boundary)', () => {
    const daysBefore = (n: number) => DateTime.fromJSDate(at('09:00')).minus({days: n}).toJSDate();
    // 09:00 is exactly 5 days out: allowed, but 10:00 (beyond the horizon) is not
    expect(times(computeSlots(base({now: daysBefore(5), maxAdvanceDays: 5, stepMin: 60})))).toEqual(['09:00']);
    expect(computeSlots(base({now: daysBefore(5), maxAdvanceDays: 4}))).toEqual([]);
    expect(times(computeSlots(base({now: daysBefore(5), maxAdvanceDays: 6, stepMin: 60})))).toEqual(['09:00', '10:00', '11:00']);
  });

  it('respects from (inclusive) and to (exclusive)', () => {
    const slots = computeSlots(base({from: at('10:00'), to: at('11:00'), durationMin: 30}));
    expect(times(slots)).toEqual(['10:00', '10:15', '10:30', '10:45']);
  });

  it('works across several local days', () => {
    const from = DateTime.fromISO('2026-06-01', {zone: TZ}).startOf('day');
    const slots = computeSlots(
      base({
        schedule: [
          {dayOfWeek: 1, start: '09:00', end: '10:00'},
          {dayOfWeek: 3, start: '09:00', end: '10:00'},
        ],
        from: from.toJSDate(),
        to: from.plus({days: 8}).toJSDate(),
        stepMin: 60,
      }),
    );
    expect(slots.map((d) => DateTime.fromJSDate(d, {zone: TZ}).toFormat('yyyy-MM-dd HH:mm'))).toEqual([
      '2026-06-01 09:00',
      '2026-06-03 09:00',
      '2026-06-08 09:00',
    ]);
  });

  describe('DST in Europe/Skopje', () => {
    const sunday = {dayOfWeek: 0, start: '01:00', end: '05:00'};

    it('spring forward (2026-03-29, 02:00 -> 03:00): only real hours, no 02:xx local', () => {
      const slots = computeSlots(base({schedule: [sunday], stepMin: 60, ...localDay('2026-03-29', TZ)}));
      expect(slots.map(iso)).toEqual(['2026-03-29T00:00:00.000Z', '2026-03-29T01:00:00.000Z', '2026-03-29T02:00:00.000Z']);
      expect(times(slots)).toEqual(['01:00', '03:00', '04:00']);
    });

    it('fall back (2026-10-25, 03:00 -> 02:00): the repeated hour appears once per real hour, sorted and unique', () => {
      const slots = computeSlots(base({schedule: [sunday], stepMin: 60, ...localDay('2026-10-25', TZ)}));
      expect(slots.map(iso)).toEqual([
        '2026-10-24T23:00:00.000Z',
        '2026-10-25T00:00:00.000Z',
        '2026-10-25T01:00:00.000Z',
        '2026-10-25T02:00:00.000Z',
        '2026-10-25T03:00:00.000Z',
      ]);
      expect(new Set(slots.map(iso)).size).toBe(slots.length);
    });

    // Which offset luxon picks for an ambiguous local time depends on the Node/ICU build (earlier on the monolith's
    // original Node, later on Node 24.14); both are valid, so the test accepts either and checks no duplicates.
    it('an ambiguous interval start resolves to one of its two offsets', () => {
      const slots = computeSlots(
        base({schedule: [{dayOfWeek: 0, start: '02:30', end: '03:30'}], stepMin: 60, ...localDay('2026-10-25', TZ)}),
      );
      const all = ['2026-10-25T00:30:00.000Z', '2026-10-25T01:30:00.000Z'];
      expect(slots.length).toBeGreaterThanOrEqual(1);
      expect(slots.map(iso)).toEqual(all.slice(-slots.length));
    });

    it('a start inside the spring-forward gap shifts forward', () => {
      const slots = computeSlots(
        base({schedule: [{dayOfWeek: 0, start: '02:30', end: '04:30'}], stepMin: 30, durationMin: 30, ...localDay('2026-03-29', TZ)}),
      );
      expect(slots[0].toISOString()).toBe('2026-03-29T01:30:00.000Z'); // 03:30 local
    });
  });

  it('maps day of week by the provider zone even when the UTC date differs (Pacific/Auckland)', () => {
    const zone = 'Pacific/Auckland';
    const q = base({
      providerTz: zone,
      schedule: [{dayOfWeek: 1, start: '09:00', end: '10:00'}],
      durationMin: 30,
      ...localDay('2026-06-01', zone),
    });
    const slots = computeSlots(q);
    // 09:00 NZST (+12) on Monday is Sunday 21:00 UTC
    expect(slots.map(iso)).toEqual(['2026-05-31T21:00:00.000Z', '2026-05-31T21:15:00.000Z', '2026-05-31T21:30:00.000Z']);
    // The UTC Sunday must not produce Sunday schedule slots, and UTC Monday must not leak into Monday's.
    expect(computeSlots({...q, schedule: [{dayOfWeek: 0, start: '09:00', end: '10:00'}]})).toEqual([]);
  });
});

describe('isSlotAvailable', () => {
  const variants: [string, Partial<SlotQuery>][] = [
    ['plain', {}],
    ['busy+buffer', {busy: [{startAt: at('10:00'), endAt: at('10:30')}], durationMin: 30, bufferMin: 15}],
    ['exception', {exceptions: [{startAt: at('10:00'), endAt: at('11:00')}]}],
    ['notice', {now: at('08:00'), minNoticeMin: 100}],
  ];

  it.each(variants)('agrees with computeSlots (%s)', (_name, over) => {
    const q = base(over);
    const {from: _f, to: _t, ...rest} = q;
    const slots = computeSlots(q);
    for (const s of slots) expect(isSlotAvailable(rest, s)).toBe(true);
    // every 5-minute start in the window that is not a slot is rejected
    const set = new Set(slots.map((s) => s.getTime()));
    for (let ms = at('08:00').getTime(); ms < at('13:00').getTime(); ms += 5 * 60_000) {
      expect(isSlotAvailable(rest, new Date(ms)), new Date(ms).toISOString()).toBe(set.has(ms));
    }
  });

  it('rejects starts off the step grid, outside the schedule and in the past', () => {
    const {from: _f, to: _t, ...rest} = base();
    expect(isSlotAvailable(rest, new Date(at('09:07')))).toBe(false);
    expect(isSlotAvailable(rest, new Date(at('11:15')))).toBe(false);
    expect(isSlotAvailable({...rest, now: at('12:00')}, at('09:00'))).toBe(false);
  });
});
