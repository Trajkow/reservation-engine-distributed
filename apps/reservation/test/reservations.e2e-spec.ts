import {randomUUID} from 'node:crypto';
import {fromTimestamp, toTimestamp} from '@rd/proto';
import {afterAll, beforeAll, describe, expect, it} from 'vitest';
import {consumer, failure, startHarness, type Harness} from './harness.js';
import {activeCount, book, cancel, dbRow, outboxFor, seedReservation, setupProvider} from './helpers.js';
import {NO_FEE_ID} from '../src/reservations.service.js';

let h: Harness;
beforeAll(async () => {
  h = await startHarness();
});
afterAll(() => h.stop());

describe('create reservation', () => {
  it('FREE + auto confirm: CONFIRMED, contract shape, snapshots, reservation.confirmed in the outbox', async () => {
    const s = setupProvider(h);
    const c = consumer();
    const res = await book(h, s, c, s.at('09:00'));
    expect(res.httpStatus).toBe(201);
    const r = res.reservation!;
    expect(r).toMatchObject({
      providerSlug: s.p.slug,
      status: 'CONFIRMED',
      price: '20.50',
      currency: 'EUR',
      providerId: s.p.id,
      consumerId: c.id,
      paymentMode: 'FREE',
      feeAmount: '0.00',
      services: [{id: s.service.id, title: 'Cut'}],
    });
    expect(fromTimestamp(r.startAt!)).toEqual(s.at('09:00'));
    expect(fromTimestamp(r.endAt!)).toEqual(s.at('10:00'));
    expect(r.expiresAt).toBeUndefined();

    const row = await dbRow(h, r.id);
    expect(row).toMatchObject({status: 'CONFIRMED', provider_slug: s.p.slug, provider_name: s.p.name, payment_mode: 'FREE', fee_amount: '0.00'});
    const events = await outboxFor(h, r.id);
    expect(events.map((e) => e.type)).toEqual(['reservation.confirmed']);
    expect(events[0].event).toMatchObject({tenantId: s.p.id, payload: {consumerId: c.id, paymentMode: 'FREE', providerId: s.p.id}});
  });

  it('FREE + auto confirm off: PENDING hold with expires_at, no event', async () => {
    const s = setupProvider(h, {autoConfirm: false, holdMinutes: 20});
    const before = Date.now();
    const res = await book(h, s, consumer(), s.at('09:00'));
    const r = res.reservation!;
    expect(r.status).toBe('PENDING');
    const exp = fromTimestamp(r.expiresAt!).getTime();
    expect(exp).toBeGreaterThanOrEqual(before + 20 * 60_000 - 1000);
    expect(exp).toBeLessThanOrEqual(Date.now() + 20 * 60_000 + 1000);
    expect(await outboxFor(h, r.id)).toEqual([]);
  });

  it('PAY_ON_SITE: follows auto_confirm, snapshots the mode, publishes reservation.confirmed when confirmed', async () => {
    const auto = setupProvider(h, {paymentMode: 'PAY_ON_SITE'});
    const a = (await book(h, auto, consumer(), auto.at('09:00'))).reservation!;
    expect(a).toMatchObject({status: 'CONFIRMED', paymentMode: 'PAY_ON_SITE'});
    expect((await outboxFor(h, a.id)).map((e) => e.type)).toEqual(['reservation.confirmed']);
    expect((await outboxFor(h, a.id))[0].event.payload.paymentMode).toBe('PAY_ON_SITE');

    const manual = setupProvider(h, {paymentMode: 'PAY_ON_SITE', autoConfirm: false});
    const m = (await book(h, manual, consumer(), manual.at('09:00'))).reservation!;
    expect(m).toMatchObject({status: 'PENDING', paymentMode: 'PAY_ON_SITE'});
    expect(await outboxFor(h, m.id)).toEqual([]);
  });

  it('PAY_UPFRONT: always PENDING with a hold (even with auto confirm), snapshots the fee, publishes reservation.held', async () => {
    const s = setupProvider(h, {paymentMode: 'PAY_UPFRONT', autoConfirm: true, feeAmount: '2.50', holdMinutes: 10});
    const c = consumer();
    const r = (await book(h, s, c, s.at('09:00'))).reservation!;
    expect(r).toMatchObject({status: 'PENDING', paymentMode: 'PAY_UPFRONT', feeAmount: '2.50', price: '20.50'});
    expect(r.expiresAt).toBeDefined();

    const row = await dbRow(h, r.id);
    expect(row).toMatchObject({status: 'PENDING', payment_mode: 'PAY_UPFRONT', fee_amount: '2.50', fee_id: s.p.fee!.id});

    const events = await outboxFor(h, r.id);
    expect(events.map((e) => e.type)).toEqual(['reservation.held']);
    expect(events[0].event.tenantId).toBe(s.p.id);
    expect(events[0].event.payload).toEqual({
      reservationId: r.id,
      providerId: s.p.id,
      consumerId: c.id,
      amount: '20.50',
      currency: 'EUR',
      feeId: s.p.fee!.id,
      feeAmount: '2.50',
      startAt: s.at('09:00').toISOString(),
      expiresAt: fromTimestamp(r.expiresAt!).toISOString(),
    });
  });

  it('PAY_UPFRONT with no fee row in catalog: fee is 0 and the hold is still created', async () => {
    const s = setupProvider(h, {paymentMode: 'PAY_UPFRONT', noFee: true});
    const r = (await book(h, s, consumer(), s.at('09:00'))).reservation!;
    expect(r).toMatchObject({status: 'PENDING', paymentMode: 'PAY_UPFRONT', feeAmount: '0.00'});
    const events = await outboxFor(h, r.id);
    expect(events.map((e) => e.type)).toEqual(['reservation.held']);
    expect(events[0].event.payload).toMatchObject({feeId: NO_FEE_ID, feeAmount: '0.00'});
  });

  it('a booking with any PAY_UPFRONT service is PAY_UPFRONT; with PAY_ON_SITE and FREE it is PAY_ON_SITE', async () => {
    const s = setupProvider(h, {duration: 30});
    const up = h.catalog.addService(s.p, {title: 'Paid', paymentMode: 'PAY_UPFRONT', duration: 30});
    const site = h.catalog.addService(s.p, {title: 'Site', paymentMode: 'PAY_ON_SITE', duration: 30});
    const a = (await book(h, s, consumer(), s.at('09:00'), {serviceIds: [s.service.id, up.id]})).reservation!;
    expect(a.paymentMode).toBe('PAY_UPFRONT');
    const b = (await book(h, s, consumer(), s.at('10:00'), {serviceIds: [s.service.id, site.id]})).reservation!;
    expect(b.paymentMode).toBe('PAY_ON_SITE');
  });

  it('window includes the buffer, endAt excludes it, prices of several services add up, services are snapshotted', async () => {
    const s = setupProvider(h, {duration: 30, bufferMinutes: 10, price: '20.50'});
    const other = h.catalog.addService(s.p, {title: 'B', price: '5.05', duration: 30, bufferMinutes: 20});
    const res = await book(h, s, consumer(), s.at('09:00'), {serviceIds: [s.service.id, other.id]});
    const r = res.reservation!;
    expect(r.price).toBe('25.55');
    expect(fromTimestamp(r.endAt!)).toEqual(s.at('10:00')); // 30 + 30 minutes, no buffer
    expect(r.services.map((x) => x.title)).toEqual(['B', 'Cut']);
    const row = await dbRow(h, r.id);
    expect(row.buffer_minutes).toBe(20);
    expect(new Date(row.end)).toEqual(s.at('10:20'));
    const snap = await h.admin.query(`SELECT title, duration, buffer_minutes, price::text, currency::text FROM reservation.reservation_service WHERE reservation_id = $1 ORDER BY title`, [r.id]);
    expect(snap.rows).toEqual([
      {title: 'B', duration: 30, buffer_minutes: 20, price: '5.05', currency: 'EUR'},
      {title: 'Cut', duration: 30, buffer_minutes: 10, price: '20.50', currency: 'EUR'},
    ]);
  });

  it('catalog errors pass through: MIXED_CURRENCY, SERVICE_NOT_BOOKABLE, NOT_FOUND; nothing is written', async () => {
    const s = setupProvider(h);
    const c = consumer();
    const mkd = h.catalog.addService(s.p, {title: 'Denar', currency: 'MKD', price: '500.00', duration: 30});
    expect((await failure(book(h, s, c, s.at('09:00'), {serviceIds: [s.service.id, mkd.id]}))).code).toBe('MIXED_CURRENCY');
    const ok = (await book(h, s, c, s.at('09:00'), {serviceIds: [mkd.id]})).reservation!;
    expect(ok).toMatchObject({price: '500.00', currency: 'MKD'});

    s.p.services.get(s.service.id)!.archived = true;
    for (const id of [s.service.id, randomUUID()]) {
      const err = await failure(book(h, s, c, s.at('11:00'), {serviceIds: [id]}));
      expect([err.code, err.httpStatus]).toEqual(['SERVICE_NOT_BOOKABLE', 422]);
    }
    expect((await failure(book(h, s, c, s.at('11:00'), {providerId: 'prov_unknown'}))).httpStatus).toBe(404);
    expect(await activeCount(h, s.p.id)).toBe(1);
  });

  it('409 SLOT_UNAVAILABLE outside the schedule, off the step grid, or in the past; touching bookings are fine', async () => {
    const s = setupProvider(h);
    const c = consumer();
    for (const startAt of [s.at('08:00'), s.at('09:07'), s.at('11:30'), new Date('2020-01-06T09:00:00Z')]) {
      const err = await failure(book(h, s, c, startAt));
      expect([err.code, err.httpStatus], startAt.toISOString()).toEqual(['SLOT_UNAVAILABLE', 409]);
    }
    await book(h, s, c, s.at('10:00'));
    expect((await failure(book(h, s, consumer(), s.at('10:30')))).code).toBe('SLOT_UNAVAILABLE');
    await book(h, s, consumer(), s.at('09:00'));
    await book(h, s, consumer(), s.at('11:00'));
  });

  it('auth: a provider cannot book (ROLE_REQUIRED), anonymous is UNAUTHENTICATED, acting for another consumer is FORBIDDEN', async () => {
    const s = setupProvider(h);
    const c = consumer();
    const req = { providerId: s.p.id, consumerId: c.id, serviceIds: [s.service.id], startAt: toTimestamp(s.at('09:00')), idempotencyKey: 'k' };
    expect((await failure(h.as(s.prov).createReservation(req))).code).toBe('ROLE_REQUIRED');
    expect((await failure(h.as(undefined).createReservation(req))).code).toBe('UNAUTHENTICATED');
    expect((await failure(h.as(consumer()).createReservation(req))).code).toBe('FORBIDDEN');
  });

  it('400 IDEMPOTENCY_KEY_REQUIRED for a missing or over-long key; VALIDATION_FAILED for 0 or 6 services', async () => {
    const s = setupProvider(h);
    const c = consumer();
    for (const key of ['', 'x'.repeat(101)]) {
      expect((await failure(book(h, s, c, s.at('09:00'), {idempotencyKey: key}))).code).toBe('IDEMPOTENCY_KEY_REQUIRED');
    }
    for (const serviceIds of [[], Array.from({length: 6}, () => randomUUID())]) {
      expect((await failure(book(h, s, c, s.at('09:00'), {serviceIds}))).code).toBe('VALIDATION_FAILED');
    }
  });
});

describe('idempotency', () => {
  it('replays the stored response (same status, same id), writes one reservation and one event', async () => {
    const s = setupProvider(h);
    const c = consumer();
    const key = randomUUID();
    const first = await book(h, s, c, s.at('09:00'), {idempotencyKey: key});
    const second = await book(h, s, c, s.at('09:00'), {idempotencyKey: key});
    expect(second.httpStatus).toBe(201);
    expect(second.reservation).toEqual(first.reservation);
    expect(await activeCount(h, s.p.id)).toBe(1);
    expect(await outboxFor(h, first.reservation!.id)).toHaveLength(1);
  });

  it('422 IDEMPOTENCY_KEY_REUSED when the same key is used with a different request', async () => {
    const s = setupProvider(h);
    const c = consumer();
    const key = randomUUID();
    await book(h, s, c, s.at('09:00'), {idempotencyKey: key});
    const err = await failure(book(h, s, c, s.at('11:00'), {idempotencyKey: key}));
    expect([err.code, err.httpStatus]).toEqual(['IDEMPOTENCY_KEY_REUSED', 422]);
    expect(await activeCount(h, s.p.id)).toBe(1);
  });

  it('a failed create rolls the key back, so a retry with the same key runs again', async () => {
    const s = setupProvider(h);
    const c = consumer();
    const key = randomUUID();
    expect((await failure(book(h, s, c, s.at('08:00'), {idempotencyKey: key}))).code).toBe('SLOT_UNAVAILABLE');
    const keys = await h.admin.query('SELECT count(*)::int AS n FROM reservation.idempotency_key WHERE provider_id = $1', [s.p.id]);
    expect(keys.rows[0].n).toBe(0);
  });
});

describe('cancel', () => {
  it('a consumer cancels: CANCELLED, 200, reservation.cancelled {cancelledBy: CONSUMER, paymentMode}; replay returns the same body', async () => {
    const s = setupProvider(h, {paymentMode: 'PAY_ON_SITE'});
    const c = consumer();
    const id = (await book(h, s, c, s.at('09:00'))).reservation!.id;
    const key = randomUUID();
    const res = await cancel(h, c, id, key);
    expect(res.httpStatus).toBe(200);
    expect(res.reservation!.status).toBe('CANCELLED');
    const events = await outboxFor(h, id);
    expect(events.map((e) => e.type)).toEqual(['reservation.confirmed', 'reservation.cancelled']);
    expect(events[1].event.payload).toMatchObject({cancelledBy: 'CONSUMER', paymentMode: 'PAY_ON_SITE', consumerId: c.id});
    expect(await cancel(h, c, id, key)).toEqual(res);
    expect(await outboxFor(h, id)).toHaveLength(2);
  });

  it('409 INVALID_STATE for an already cancelled reservation; 404 for another consumer', async () => {
    const s = setupProvider(h);
    const c = consumer();
    const id = (await book(h, s, c, s.at('09:00'))).reservation!.id;
    expect((await failure(cancel(h, consumer(), id))).code).toBe('NOT_FOUND');
    await cancel(h, c, id);
    const err = await failure(cancel(h, c, id));
    expect([err.code, err.httpStatus]).toEqual(['INVALID_STATE', 409]);
  });

  it('the consumer is bound by the cancellation cutoff, the provider is not (cancelledBy PROVIDER)', async () => {
    const s = setupProvider(h, {cutoffMinutes: 60 * 24 * 365});
    const c = consumer();
    const id = (await book(h, s, c, s.at('09:00'))).reservation!.id;
    const err = await failure(cancel(h, c, id));
    expect([err.code, err.httpStatus]).toEqual(['CANCELLATION_CUTOFF_PASSED', 409]);
    expect((await dbRow(h, id)).status).toBe('CONFIRMED');
    const res = await cancel(h, s.prov, id);
    expect(res.reservation!.status).toBe('CANCELLED');
    expect((await outboxFor(h, id)).at(-1)!.event.payload.cancelledBy).toBe('PROVIDER');
  });

  it('cancelling frees the slot', async () => {
    const s = setupProvider(h);
    const c = consumer();
    const id = (await book(h, s, c, s.at('09:00'))).reservation!.id;
    await cancel(h, c, id);
    await book(h, s, consumer(), s.at('09:00'));
  });

  it('a provider cannot cancel another provider\'s reservation (404)', async () => {
    const s = setupProvider(h);
    const other = setupProvider(h);
    const id = (await book(h, s, consumer(), s.at('09:00'))).reservation!.id;
    expect((await failure(cancel(h, other.prov, id))).code).toBe('NOT_FOUND');
  });
});

describe('provider confirm and no-show', () => {
  it('confirms a PENDING reservation and publishes reservation.confirmed', async () => {
    const s = setupProvider(h, {autoConfirm: false});
    const id = (await book(h, s, consumer(), s.at('09:00'))).reservation!.id;
    const res = await h.as(s.prov).confirmReservation({providerId: s.p.id, reservationId: id});
    expect(res.status).toBe('CONFIRMED');
    expect((await outboxFor(h, id)).map((e) => e.type)).toEqual(['reservation.confirmed']);
    const again = await failure(h.as(s.prov).confirmReservation({providerId: s.p.id, reservationId: id}));
    expect([again.code, again.httpStatus]).toEqual(['INVALID_STATE', 409]);
  });

  it('409 PAYMENT_REQUIRED when confirming a PENDING PAY_UPFRONT reservation', async () => {
    const s = setupProvider(h, {paymentMode: 'PAY_UPFRONT'});
    const id = (await book(h, s, consumer(), s.at('09:00'))).reservation!.id;
    const err = await failure(h.as(s.prov).confirmReservation({providerId: s.p.id, reservationId: id}));
    expect([err.code, err.httpStatus]).toEqual(['PAYMENT_REQUIRED', 409]);
    expect((await dbRow(h, id)).status).toBe('PENDING');
  });

  it('INVALID_STATE for an expired hold; NOT_FOUND for another provider; FORBIDDEN when acting for someone else', async () => {
    const s = setupProvider(h, {autoConfirm: false});
    const c = consumer();
    const due = await seedReservation(h, s, c, {status: 'PENDING', start: s.at('09:00'), end: s.at('10:00'), expiresAt: new Date(Date.now() - 60_000)});
    expect((await failure(h.as(s.prov).confirmReservation({providerId: s.p.id, reservationId: due}))).code).toBe('INVALID_STATE');
    const live = (await book(h, s, c, s.at('11:00'))).reservation!.id;
    const other = setupProvider(h);
    expect((await failure(h.as(other.prov).confirmReservation({providerId: other.p.id, reservationId: live}))).code).toBe('NOT_FOUND');
    expect((await failure(h.as(other.prov).confirmReservation({providerId: s.p.id, reservationId: live}))).code).toBe('FORBIDDEN');
  });

  it('no-show: rejected before the window starts (INVALID_STATE), allowed once it has started', async () => {
    const s = setupProvider(h);
    const c = consumer();
    const future = (await book(h, s, c, s.at('09:00'))).reservation!.id;
    const err = await failure(h.as(s.prov).markNoShow({providerId: s.p.id, reservationId: future}));
    expect(err.code).toBe('INVALID_STATE');
    const started = await seedReservation(h, s, c, {status: 'CONFIRMED', start: new Date(Date.now() - 600_000), end: new Date(Date.now() + 3_000_000)});
    const res = await h.as(s.prov).markNoShow({providerId: s.p.id, reservationId: started});
    expect(res.status).toBe('NO_SHOW');
  });
});

describe('reschedule', () => {
  it('cancels the old reservation and creates the new one in one transaction (may overlap itself)', async () => {
    const s = setupProvider(h);
    const c = consumer();
    const old = (await book(h, s, c, s.at('09:00'))).reservation!;
    const key = randomUUID();
    const res = await h.as(c).rescheduleReservation({reservationId: old.id, serviceIds: [], startAt: toTimestamp(s.at('09:30')), idempotencyKey: key});
    expect(res.httpStatus).toBe(201);
    expect(res.cancelled!.status).toBe('CANCELLED');
    expect(res.created!).toMatchObject({status: 'CONFIRMED', services: [{id: s.service.id, title: 'Cut'}]});
    expect(fromTimestamp(res.created!.startAt!)).toEqual(s.at('09:30'));
    expect(await activeCount(h, s.p.id)).toBe(1);
    expect((await outboxFor(h, old.id)).map((e) => e.type)).toEqual(['reservation.confirmed', 'reservation.cancelled']);
    expect((await outboxFor(h, res.created!.id)).map((e) => e.type)).toEqual(['reservation.confirmed']);
    // replay
    const again = await h.as(c).rescheduleReservation({reservationId: old.id, serviceIds: [], startAt: toTimestamp(s.at('09:30')), idempotencyKey: key});
    expect(again.created!.id).toBe(res.created!.id);
    expect(await activeCount(h, s.p.id)).toBe(1);
  });

  it('a failing reschedule (slot taken) rolls back the cancellation of the old reservation', async () => {
    const s = setupProvider(h);
    const c = consumer();
    const old = (await book(h, s, c, s.at('09:00'))).reservation!;
    await book(h, s, consumer(), s.at('11:00'));
    const err = await failure(h.as(c).rescheduleReservation({reservationId: old.id, serviceIds: [], startAt: toTimestamp(s.at('11:00')), idempotencyKey: randomUUID()}));
    expect(err.code).toBe('SLOT_UNAVAILABLE');
    expect((await dbRow(h, old.id)).status).toBe('CONFIRMED');
    expect(await outboxFor(h, old.id).then((e) => e.map((x) => x.type))).toEqual(['reservation.confirmed']);
  });

  it('404 for another consumer\'s reservation; 409 for a terminal one', async () => {
    const s = setupProvider(h);
    const c = consumer();
    const old = (await book(h, s, c, s.at('09:00'))).reservation!;
    const req = {reservationId: old.id, serviceIds: [], startAt: toTimestamp(s.at('10:00')), idempotencyKey: randomUUID()};
    expect((await failure(h.as(consumer()).rescheduleReservation(req))).code).toBe('NOT_FOUND');
    await cancel(h, c, old.id);
    expect((await failure(h.as(c).rescheduleReservation({...req, idempotencyKey: randomUUID()}))).code).toBe('INVALID_STATE');
  });
});

describe('ratings', () => {
  it('only COMPLETED reservations can be rated, once; the public list averages scores', async () => {
    const s = setupProvider(h);
    const c = consumer();
    const live = (await book(h, s, c, s.at('09:00'))).reservation!.id;
    expect((await failure(h.as(c).rateReservation({reservationId: live, consumerId: c.id, score: 5}))).code).toBe('NOT_RATEABLE');

    const mk = async (hours: number) => {
      const id = await seedReservation(h, s, c, {status: 'CONFIRMED', start: new Date(Date.now() - hours * 3_600_000), end: new Date(Date.now() - (hours - 1) * 3_600_000)});
      await h.admin.query(`UPDATE reservation.reservation SET status = 'COMPLETED' WHERE id = $1`, [id]);
      return id;
    };
    const a = await mk(5);
    const b = await mk(8);
    const rated = await h.as(c).rateReservation({reservationId: a, consumerId: c.id, score: 4, comment: 'nice'});
    expect(rated).toMatchObject({reservationId: a, score: 4, comment: 'nice'});
    expect((await failure(h.as(c).rateReservation({reservationId: a, consumerId: c.id, score: 5}))).code).toBe('ALREADY_RATED');
    expect((await failure(h.as(c).rateReservation({reservationId: b, consumerId: c.id, score: 6}))).code).toBe('VALIDATION_FAILED');
    expect((await failure(h.as(consumer()).rateReservation({reservationId: b, consumerId: c.id, score: 5}))).code).toBe('FORBIDDEN');
    await h.as(c).rateReservation({reservationId: b, consumerId: c.id, score: 1});

    const list = await h.as(undefined).listRatings({providerId: s.p.id, page: {page: 1, pageSize: 1}});
    expect(list).toMatchObject({average: 2.5, count: 2});
    expect(list.items).toHaveLength(1);
    expect(list.items[0]).not.toHaveProperty('consumerId');
    const empty = await h.as(undefined).listRatings({providerId: setupProvider(h).p.id});
    expect(empty.average).toBeUndefined();
    expect(empty.count).toBe(0);
  });
});

describe('reads', () => {
  it('consumer list reads the snapshots across providers, flags rated, filters by status', async () => {
    const s1 = setupProvider(h);
    const s2 = setupProvider(h, {paymentMode: 'PAY_UPFRONT'});
    const c = consumer();
    const r1 = (await book(h, s1, c, s1.at('09:00'))).reservation!;
    const r2 = (await book(h, s2, c, s2.at('10:00'))).reservation!;
    await book(h, s1, consumer(), s1.at('11:00')); // someone else's

    const mine = await h.as(c).listConsumerReservations({consumerId: c.id, statuses: []});
    expect(mine.items.map((i) => i.id).sort()).toEqual([r1.id, r2.id].sort());
    const item = mine.items.find((i) => i.id === r2.id)!;
    expect(item).toMatchObject({provider: {slug: s2.p.slug, name: s2.p.name}, status: 'PENDING', paymentMode: 'PAY_UPFRONT', providerId: s2.p.id, rated: false, price: '20.50', currency: 'EUR'});
    expect(item.services).toEqual([{id: s2.service.id, title: 'Cut'}]);
    expect(fromTimestamp(item.endAt!)).toEqual(s2.at('11:00'));
    const pending = await h.as(c).listConsumerReservations({consumerId: c.id, statuses: ['PENDING' as any]});
    expect(pending.items.map((i) => i.id)).toEqual([r2.id]);
    expect((await failure(h.as(consumer()).listConsumerReservations({consumerId: c.id, statuses: []}))).code).toBe('FORBIDDEN');
    const far = await failure(h.as(c).listConsumerReservations({consumerId: c.id, statuses: [], from: toTimestamp(new Date()), to: toTimestamp(new Date(Date.now() + 401 * 86_400_000))}));
    expect(far.code).toBe('VALIDATION_FAILED');
  });

  it('provider list is tenant scoped, filters by status and carries consumer id + payment mode', async () => {
    const s = setupProvider(h, {autoConfirm: false});
    const other = setupProvider(h);
    const c = consumer();
    const a = (await book(h, s, c, s.at('09:00'))).reservation!;
    const b = (await book(h, s, consumer(), s.at('10:00'))).reservation!;
    await book(h, other, consumer(), other.at('09:00'));
    await h.as(s.prov).confirmReservation({providerId: s.p.id, reservationId: b.id});

    const all = await h.as(s.prov).listProviderReservations({providerId: s.p.id, statuses: [], from: toTimestamp(s.at('00:00')), to: toTimestamp(s.at('23:59'))});
    expect(all.items.map((i) => i.id)).toEqual([a.id, b.id]);
    expect(all.items[0]).toMatchObject({consumerId: c.id, paymentMode: 'FREE', status: 'PENDING'});
    const confirmed = await h.as(s.prov).listProviderReservations({providerId: s.p.id, statuses: ['CONFIRMED' as any], from: toTimestamp(s.at('00:00')), to: toTimestamp(s.at('23:59'))});
    expect(confirmed.items.map((i) => i.id)).toEqual([b.id]);
    expect((await failure(h.as(s.prov).listProviderReservations({providerId: s.p.id, statuses: [], from: toTimestamp(s.at('00:00')), to: toTimestamp(new Date(s.at('00:00').getTime() + 94 * 86_400_000))}))).code).toBe('VALIDATION_FAILED');
  });

  it('getReservation: its consumer, its provider and ADMIN (with x-tenant-id) see it; everyone else gets NOT_FOUND', async () => {
    const s = setupProvider(h, {paymentMode: 'PAY_UPFRONT', feeAmount: '1.00'});
    const c = consumer();
    const id = (await book(h, s, c, s.at('09:00'))).reservation!.id;
    expect(await h.as(c).getReservation({reservationId: id})).toMatchObject({id, providerId: s.p.id, consumerId: c.id, paymentMode: 'PAY_UPFRONT', feeAmount: '1.00', price: '20.50', status: 'PENDING'});
    expect((await h.as(s.prov).getReservation({reservationId: id})).id).toBe(id);
    expect((await h.as({id: 'admin1', role: 'ADMIN'}, s.p.id).getReservation({reservationId: id})).id).toBe(id);
    expect((await failure(h.as({id: 'admin1', role: 'ADMIN'}).getReservation({reservationId: id}))).code).toBe('NOT_FOUND');
    expect((await failure(h.as(consumer()).getReservation({reservationId: id}))).code).toBe('NOT_FOUND');
    expect((await failure(h.as(setupProvider(h).prov).getReservation({reservationId: id}))).code).toBe('NOT_FOUND');
    expect((await failure(h.as(c).getReservation({reservationId: randomUUID()}))).code).toBe('NOT_FOUND');
  });
});
