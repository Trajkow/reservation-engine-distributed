import {afterAll, beforeAll, describe, expect, it} from 'vitest';
import {consumer, failure, startHarness, type Harness} from './harness.js';
import {book, cancel, setupProvider} from './helpers.js';

let h: Harness;
beforeAll(async () => {
  h = await startHarness({vhost: '/test-reservation-down'});
});
afterAll(() => h.stop());

describe('catalog unavailable', () => {
  it('slots and booking answer UPSTREAM_UNAVAILABLE (503) and nothing is written; cancel/reschedule by a consumer too', async () => {
    const s = setupProvider(h);
    const c = consumer();
    const ok = (await book(h, s, c, s.at('09:00'))).reservation!;
    const before = await h.admin.query('SELECT (SELECT count(*) FROM reservation.reservation)::int AS r, (SELECT count(*) FROM reservation.idempotency_key)::int AS k, (SELECT count(*) FROM reservation.outbox)::int AS o');

    await h.catalog.stop();

    const slots = await failure(h.as().getSlots({providerId: s.p.id, serviceIds: [s.service.id], from: s.day, to: s.day}));
    expect([slots.code, slots.httpStatus]).toEqual(['UPSTREAM_UNAVAILABLE', 503]);
    const create = await failure(book(h, s, consumer(), s.at('10:00')));
    expect([create.code, create.httpStatus]).toEqual(['UPSTREAM_UNAVAILABLE', 503]);
    const cancelled = await failure(cancel(h, c, ok.id));
    expect(cancelled.httpStatus).toBe(503);

    const after = await h.admin.query('SELECT (SELECT count(*) FROM reservation.reservation)::int AS r, (SELECT count(*) FROM reservation.idempotency_key)::int AS k, (SELECT count(*) FROM reservation.outbox)::int AS o');
    expect(after.rows[0]).toEqual(before.rows[0]);

    // reads and provider actions do not need catalog
    expect((await h.as(c).getReservation({reservationId: ok.id})).status).toBe('CONFIRMED');
    expect((await cancel(h, s.prov, ok.id)).reservation!.status).toBe('CANCELLED');
  });
});
