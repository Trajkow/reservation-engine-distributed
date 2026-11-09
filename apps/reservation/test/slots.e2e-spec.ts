import {randomUUID} from 'node:crypto';
import {DateTime} from 'luxon';
import {afterAll, beforeAll, describe, expect, it} from 'vitest';
import {failure, nextMonday, startHarness, type Harness} from './harness.js';
import {book, seedReservation, setupProvider} from './helpers.js';
import {consumer} from './harness.js';

let h: Harness;
beforeAll(async () => {
  h = await startHarness();
});
afterAll(() => h.stop());

const slots = (s: {p: {id: string}; service: {id: string}}, q: {from: string; to: string; tz?: string; serviceIds?: string[]}) =>
  h.as().getSlots({providerId: s.p.id, serviceIds: q.serviceIds ?? [s.service.id], from: q.from, to: q.to, tz: q.tz});

describe('GetSlots', () => {
  it('lists slots anonymously for a day with a schedule', async () => {
    const s = setupProvider(h);
    const res = await slots(s, {from: s.day, to: s.day});
    expect(res).toMatchObject({providerTz: 'UTC', tz: 'UTC', durationMin: 60, bufferMin: 0});
    expect(res.slots).toHaveLength(9);
    expect(res.slots[0]).toEqual({startAt: `${s.day}T09:00:00Z`, endAt: `${s.day}T10:00:00Z`});
    expect(res.slots[8].startAt).toBe(`${s.day}T11:00:00Z`);
  });

  it('returns no slots on days without schedule', async () => {
    const s = setupProvider(h);
    const tuesday = DateTime.fromISO(s.day).plus({days: 1}).toISODate()!;
    expect((await slots(s, {from: tuesday, to: tuesday})).slots).toEqual([]);
  });

  it('treats PENDING/CONFIRMED reservations as busy, but not a cancelled one', async () => {
    const s = setupProvider(h);
    const c = consumer();
    await seedReservation(h, s, c, {status: 'CONFIRMED', start: s.at('10:00'), end: s.at('11:00')});
    await seedReservation(h, s, c, {status: 'CANCELLED', start: s.at('09:00'), end: s.at('10:00')});
    const starts = (await slots(s, {from: s.day, to: s.day})).slots.map((x) => x.startAt.slice(11, 16));
    // 60 min slots must not overlap 10:00-11:00; 09:00 and 11:00 only touch it
    expect(starts).toEqual(['09:00', '11:00']);
  });

  it('applies the service buffer against later bookings', async () => {
    const s = setupProvider(h, {duration: 30, bufferMinutes: 15});
    await seedReservation(h, s, consumer(), {status: 'PENDING', start: s.at('10:00'), end: s.at('10:30'), expiresAt: new Date(Date.now() + 600_000)});
    const res = await slots(s, {from: s.day, to: s.day});
    const starts = res.slots.map((x) => x.startAt.slice(11, 16));
    expect(starts).toContain('09:15');
    expect(starts).not.toContain('09:30');
    expect(res.bufferMin).toBe(15);
  });

  it('a booking made through the API removes its slots', async () => {
    const s = setupProvider(h);
    await book(h, s, consumer(), s.at('09:00'));
    const starts = (await slots(s, {from: s.day, to: s.day})).slots.map((x) => x.startAt.slice(11, 16));
    expect(starts).not.toContain('09:00');
    expect(starts).not.toContain('09:30');
    expect(starts).toContain('10:00');
  });

  it('removes slots covered by an exception', async () => {
    const s = setupProvider(h);
    s.p.exceptions.push({startAt: s.at('09:00'), endAt: s.at('11:00')});
    expect((await slots(s, {from: s.day, to: s.day})).slots.map((x) => x.startAt.slice(11, 16))).toEqual(['11:00']);
  });

  it('sums several services into one booking length', async () => {
    const s = setupProvider(h, {duration: 30});
    const other = h.catalog.addService(s.p, {title: 'B', price: '5.00', duration: 60, bufferMinutes: 20});
    const res = await slots(s, {from: s.day, to: s.day, serviceIds: [s.service.id, other.id]});
    expect(res).toMatchObject({durationMin: 90, bufferMin: 20});
    expect(res.slots[0].endAt).toBe(`${s.day}T10:30:00Z`);
  });

  it('honours min notice and max advance settings', async () => {
    const a = setupProvider(h);
    a.p.maxAdvanceDays = 1;
    expect((await slots(a, {from: a.day, to: a.day})).slots).toEqual([]);
    const b = setupProvider(h);
    b.p.minNoticeMinutes = 60 * 24 * 365;
    expect((await slots(b, {from: b.day, to: b.day})).slots).toEqual([]);
  });

  it('tz changes the offsets but not the instants', async () => {
    const day = nextMonday('Europe/Skopje');
    const s = setupProvider(h);
    s.p.timeZone = 'Europe/Skopje';
    const own = await slots(s, {from: day, to: day});
    expect(own).toMatchObject({providerTz: 'Europe/Skopje', tz: 'Europe/Skopje'});
    expect(own.slots).toHaveLength(9);

    const wide = await slots(s, {from: DateTime.fromISO(day).minus({days: 1}).toISODate()!, to: day, tz: 'America/New_York'});
    expect(wide.tz).toBe('America/New_York');
    const wideByInstant = new Map(wide.slots.map((x) => [new Date(x.startAt).getTime(), x.startAt]));
    const shared = own.slots.filter((x) => wideByInstant.has(new Date(x.startAt).getTime()));
    expect(shared.length).toBeGreaterThan(0);
    for (const x of shared) {
      const b = wideByInstant.get(new Date(x.startAt).getTime())!;
      expect(x.startAt).not.toBe(b); // different offset text
      expect(x.startAt).toMatch(/\+0[12]:00$/);
      expect(b).toMatch(/-0[45]:00$/);
    }
  });

  it('SERVICE_NOT_BOOKABLE (422) for an archived or foreign service; NOT_FOUND for an unknown provider', async () => {
    const s = setupProvider(h);
    const other = setupProvider(h);
    s.p.services.get(s.service.id)!.archived = true;
    for (const id of [s.service.id, other.service.id, randomUUID()]) {
      const err = await failure(slots(s, {from: s.day, to: s.day, serviceIds: [id]}));
      expect([err.code, err.httpStatus]).toEqual(['SERVICE_NOT_BOOKABLE', 422]);
    }
    expect((await failure(h.as().getSlots({providerId: 'prov_nobody', serviceIds: [randomUUID()], from: s.day, to: s.day}))).httpStatus).toBe(404);
  });

  it('400 RANGE_TOO_LARGE above 31 days, and VALIDATION_FAILED on bad input', async () => {
    const s = setupProvider(h);
    const from = s.day;
    const big = await failure(slots(s, {from, to: DateTime.fromISO(from).plus({days: 32}).toISODate()!}));
    expect([big.code, big.httpStatus]).toEqual(['RANGE_TOO_LARGE', 400]);
    await slots(s, {from, to: DateTime.fromISO(from).plus({days: 31}).toISODate()!});

    for (const q of [
      {from, to: DateTime.fromISO(from).minus({days: 1}).toISODate()!},
      {from: 'tomorrow', to: from},
      {from, to: from, tz: 'Mars/Olympus'},
      {from, to: from, serviceIds: []},
      {from, to: from, serviceIds: Array.from({length: 6}, () => randomUUID())},
    ]) {
      const err = await failure(slots(s, q));
      expect([err.code, err.httpStatus], JSON.stringify(q)).toEqual(['VALIDATION_FAILED', 400]);
    }
  });
});
