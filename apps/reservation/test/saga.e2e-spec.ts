import {randomUUID} from 'node:crypto';
import {makeEvent, RoutingKey, type DomainEvent} from '@rd/contracts';
import {createMessageHandler, connectAmqp, publishConfirm, EVENTS_EXCHANGE, type Amqp} from '@rd/service-kit';
import {fakeChannel, fakeMessage} from '@rd/service-kit/testing';
import {afterAll, beforeAll, describe, expect, it} from 'vitest';
import {PaymentSaga} from '../src/saga.js';
import {ReservationSweeper} from '../src/sweeper.js';
import {consumer, eventually, startHarness, type Harness} from './harness.js';
import {book, cancel, dbRow, outboxFor, seedReservation, setupProvider, type Setup} from './helpers.js';

let h: Harness;
beforeAll(async () => {
  h = await startHarness({vhost: '/test-reservation-saga'});
});
afterAll(() => h.stop());

/** Drives the real handler (idempotent consumer, tenant tx, dedupe table) with a fake broker channel. */
function consume() {
  const channel = fakeChannel();
  const handle = createMessageHandler(
    {service: 'reservation', schema: 'reservation', prisma: h.prisma as any, handlers: h.app.get(PaymentSaga).handlers()},
    channel,
  );
  return {channel, send: (e: DomainEvent) => handle(fakeMessage(e))};
}

const succeeded = (s: Setup, reservationId: string, paymentId = randomUUID()) =>
  makeEvent(RoutingKey.PaymentSucceeded, {paymentId, reservationId, amount: '20.50', currency: 'EUR'}, {correlationId: randomUUID(), tenantId: s.p.id});
const failed = (s: Setup, reservationId: string) =>
  makeEvent(RoutingKey.PaymentFailed, {paymentId: randomUUID(), reservationId, reason: 'DECLINED'}, {correlationId: randomUUID(), tenantId: s.p.id});

const upfront = async (opts: {autoConfirm?: boolean} = {}) => {
  const s = setupProvider(h, {paymentMode: 'PAY_UPFRONT', feeAmount: '1.00', ...opts});
  const c = consumer();
  const r = (await book(h, s, c, s.at('09:00'))).reservation!;
  return {s, c, r};
};

describe('payment.succeeded', () => {
  it('PENDING -> CONFIRMED and publishes reservation.confirmed with the event correlation id', async () => {
    const {s, r} = await upfront();
    const c = consume();
    const ev = succeeded(s, r.id);
    expect(await c.send(ev)).toBe('processed');
    expect((await dbRow(h, r.id)).status).toBe('CONFIRMED');
    const events = await outboxFor(h, r.id);
    expect(events.map((e) => e.type)).toEqual(['reservation.held', 'reservation.confirmed']);
    expect(events[1].event).toMatchObject({correlationId: ev.correlationId, tenantId: s.p.id, payload: {paymentMode: 'PAY_UPFRONT', providerId: s.p.id}});
    expect(c.channel.acked).toHaveLength(1);
  });

  it('a duplicate message has one effect (processed_message)', async () => {
    const {s, r} = await upfront();
    const c = consume();
    const ev = succeeded(s, r.id);
    expect(await c.send(ev)).toBe('processed');
    expect(await c.send(ev)).toBe('duplicate');
    expect((await outboxFor(h, r.id)).map((e) => e.type)).toEqual(['reservation.held', 'reservation.confirmed']);
    expect(c.channel.acked).toHaveLength(2);
  });

  it('a second payment.succeeded (new message id) for a CONFIRMED reservation is a no-op', async () => {
    const {s, r} = await upfront();
    const c = consume();
    await c.send(succeeded(s, r.id));
    await c.send(succeeded(s, r.id));
    expect((await outboxFor(h, r.id)).map((e) => e.type)).toEqual(['reservation.held', 'reservation.confirmed']);
  });

  it('after the hold expired: no state change, payment.refund_requested {LATE_PAYMENT}', async () => {
    const {s, r} = await upfront();
    await h.admin.query(`UPDATE reservation.reservation SET expires_at = now() - interval '1 minute' WHERE id = $1`, [r.id]);
    await h.app.get(ReservationSweeper).sweep();
    expect((await dbRow(h, r.id)).status).toBe('EXPIRED');

    const c = consume();
    const paymentId = randomUUID();
    const ev = succeeded(s, r.id, paymentId);
    await c.send(ev);
    expect((await dbRow(h, r.id)).status).toBe('EXPIRED');
    const events = await outboxFor(h, r.id);
    expect(events.map((e) => e.type)).toEqual(['reservation.held', 'reservation.expired', 'payment.refund_requested']);
    expect(events[2].event).toMatchObject({
      correlationId: ev.correlationId,
      tenantId: s.p.id,
      payload: {reservationId: r.id, paymentId, reason: 'LATE_PAYMENT'},
    });
  });

  it('after the consumer cancelled: no state change, refund requested', async () => {
    const {s, c: cons, r} = await upfront();
    await cancel(h, cons, r.id);
    const c = consume();
    await c.send(succeeded(s, r.id));
    expect((await dbRow(h, r.id)).status).toBe('CANCELLED');
    expect((await outboxFor(h, r.id)).map((e) => e.type)).toEqual(['reservation.held', 'reservation.cancelled', 'payment.refund_requested']);
  });

  it('an unknown reservation is retried (handler throws), not silently acked', async () => {
    const s = setupProvider(h, {paymentMode: 'PAY_UPFRONT'});
    const c = consume();
    expect(await c.send(succeeded(s, randomUUID()))).toBe('retried');
    expect(c.channel.published).toHaveLength(1);
    expect(c.channel.published[0].routingKey).toBe('reservation.retry');
  });

  it('a reservation of another tenant is invisible to the handler (RLS) and treated as unknown', async () => {
    const {r} = await upfront();
    const other = setupProvider(h);
    const c = consume();
    expect(await c.send(succeeded(other, r.id))).toBe('retried');
    expect((await dbRow(h, r.id)).status).toBe('PENDING');
  });
});

describe('payment.failed', () => {
  it('PENDING -> CANCELLED by SYSTEM, slot freed, reservation.cancelled published', async () => {
    const {s, r} = await upfront();
    const c = consume();
    await c.send(failed(s, r.id));
    expect((await dbRow(h, r.id)).status).toBe('CANCELLED');
    const events = await outboxFor(h, r.id);
    expect(events.map((e) => e.type)).toEqual(['reservation.held', 'reservation.cancelled']);
    expect(events[1].event.payload).toMatchObject({cancelledBy: 'SYSTEM', paymentMode: 'PAY_UPFRONT'});
    await book(h, s, consumer(), s.at('09:00')); // the slot is free again
  });

  it('is a no-op for a CONFIRMED reservation (paid) and for a duplicate', async () => {
    const {s, r} = await upfront();
    const c = consume();
    await c.send(succeeded(s, r.id));
    const ev = failed(s, r.id);
    await c.send(ev);
    await c.send(ev);
    expect((await dbRow(h, r.id)).status).toBe('CONFIRMED');
    expect((await outboxFor(h, r.id)).map((e) => e.type)).toEqual(['reservation.held', 'reservation.confirmed']);
  });
});

describe('any arrival order', () => {
  it('payment.failed after payment.succeeded, and the other way round, never corrupts the state', async () => {
    const a = await upfront();
    const ca = consume();
    await ca.send(failed(a.s, a.r.id));
    await ca.send(succeeded(a.s, a.r.id)); // late success after the failure cancelled it
    expect((await dbRow(h, a.r.id)).status).toBe('CANCELLED');
    expect((await outboxFor(h, a.r.id)).map((e) => e.type)).toEqual(['reservation.held', 'reservation.cancelled', 'payment.refund_requested']);

    const b = await upfront();
    const cb = consume();
    await cb.send(succeeded(b.s, b.r.id));
    await cb.send(failed(b.s, b.r.id));
    expect((await dbRow(h, b.r.id)).status).toBe('CONFIRMED');
  });
});

describe('sweeper', () => {
  it('expires a due hold -> EXPIRED + reservation.expired; leaves live holds and confirmed ones; second sweep is empty', async () => {
    const s = setupProvider(h, {autoConfirm: false});
    const c = consumer();
    const due = await seedReservation(h, s, c, {status: 'PENDING', start: s.at('09:00'), end: s.at('10:00'), expiresAt: new Date(Date.now() - 60_000)});
    const live = (await book(h, s, c, s.at('10:00'))).reservation!.id;
    const conf = await seedReservation(h, s, c, {status: 'CONFIRMED', start: s.at('11:00'), end: s.at('12:00'), expiresAt: new Date(Date.now() - 60_000)});

    const sweeper = h.app.get(ReservationSweeper);
    const first = await sweeper.sweep();
    expect(first.expired).toBeGreaterThanOrEqual(1);
    expect((await dbRow(h, due)).status).toBe('EXPIRED');
    expect((await dbRow(h, live)).status).toBe('PENDING');
    expect((await dbRow(h, conf)).status).toBe('CONFIRMED');
    const events = await outboxFor(h, due);
    expect(events.map((e) => e.type)).toEqual(['reservation.expired']);
    expect(events[0].event).toMatchObject({tenantId: s.p.id, payload: {reservationId: due, providerId: s.p.id}});
    expect(await outboxFor(h, live)).toEqual([]);
    await sweeper.sweep();
    expect(await outboxFor(h, due)).toHaveLength(1);
    // an expired hold frees the slot
    await book(h, s, consumer(), s.at('09:00'));
  });

  it('completes finished CONFIRMED reservations and purges old idempotency keys', async () => {
    const s = setupProvider(h);
    const c = consumer();
    const ended = await seedReservation(h, s, c, {status: 'CONFIRMED', start: new Date(Date.now() - 3 * 3_600_000), end: new Date(Date.now() - 2 * 3_600_000)});
    await h.app.get(ReservationSweeper).sweep();
    expect((await dbRow(h, ended)).status).toBe('COMPLETED');

    await h.admin.query(
      `INSERT INTO reservation.idempotency_key (id, provider_id, actor_user_id, operation, key, request_hash, created_at)
       VALUES ('old1', $1, 'a', 'CREATE_RESERVATION', 'k', 'h', now() - interval '30 days')`,
      [s.p.id],
    );
    expect(await h.app.get(ReservationSweeper).purgeIdempotencyKeys(7)).toBeGreaterThanOrEqual(1);
    const left = await h.admin.query(`SELECT count(*)::int AS n FROM reservation.idempotency_key WHERE id = 'old1'`);
    expect(left.rows[0].n).toBe(0);
  });
});

describe('real broker (vhost /test-reservation-saga)', () => {
  let amqp: Amqp;
  beforeAll(() => {
    amqp = connectAmqp(h.vhost.amqpUrl, {name: 'test-publisher'});
  });
  afterAll(() => amqp.close());

  const channelGet = async (queue: string) => {
    const res = await fetch(`http://127.0.0.1:15672/api/queues/${encodeURIComponent(h.vhost.vhost)}/${queue}/get`, {
      method: 'POST',
      headers: {authorization: `Basic ${Buffer.from('rd:rd').toString('base64')}`, 'content-type': 'application/json'},
      body: JSON.stringify({count: 50, ackmode: 'ack_requeue_true', encoding: 'auto'}),
    });
    return ((await res.json()) as {routing_key: string; payload: string}[]).map((m) => ({key: m.routing_key, event: JSON.parse(m.payload)}));
  };

  it('the outbox relay publishes reservation.held to payment.events; payment.succeeded consumed from reservation.events confirms the booking', async () => {
    const {s, r} = await upfront();
    const held = await eventually(async () => (await channelGet('payment.events')).find((m) => m.event.payload.reservationId === r.id));
    expect(held.key).toBe('reservation.held');
    expect(held.event).toMatchObject({type: 'reservation.held', tenantId: s.p.id, payload: {amount: '20.50', feeAmount: '1.00'}});

    await publishConfirm(amqp.publisher, EVENTS_EXCHANGE, 'payment.succeeded', JSON.stringify(succeeded(s, r.id)), {});
    await eventually(async () => (await dbRow(h, r.id)).status === 'CONFIRMED');
    const confirmed = await eventually(async () => (await channelGet('notification.events')).find((m) => m.key === 'reservation.confirmed' && m.event.payload.reservationId === r.id));
    expect(confirmed.event.payload.paymentMode).toBe('PAY_UPFRONT');
  });
});
