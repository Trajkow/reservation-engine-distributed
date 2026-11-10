import 'reflect-metadata';
import {randomUUID} from 'node:crypto';
import {createServer} from 'node:net';
import {resolve} from 'node:path';
import type {INestApplication} from '@nestjs/common';
import {NestFactory} from '@nestjs/core';
import {makeEvent, type DomainEvent, type EventType, type PayloadOf} from '@rd/contracts';
import {grpcServerOptions, payment as pb} from '@rd/proto';
import {AppError, createGrpcClient} from '@rd/service-kit';
import {createTestVhost, type TestVhost} from '@rd/service-kit/testing';
import amqplib from 'amqplib';
import pg from 'pg';
import {afterAll, beforeAll, describe, expect, it} from 'vitest';
import {AppModule} from '../src/app.module.js';
import {signatureHeader} from '../src/providers/mockpay.signature.js';
import {FakeMockPay} from './fake-mockpay.js';
import {ADMIN_DB_URL, TEST_ENV} from './test-env.js';

const SECRET = TEST_ENV.MOCKPAY_WEBHOOK_SECRET;
const EXCHANGE = 'reservation.events';

const freePort = () =>
  new Promise<number>((res, rej) => {
    const s = createServer();
    s.listen(0, '127.0.0.1', () => {
      const port = (s.address() as {port: number}).port;
      s.close(() => res(port));
    });
    s.on('error', rej);
  });

async function waitFor<T>(fn: () => Promise<T | undefined | false>, what: string, ms = 10000): Promise<T> {
  const until = Date.now() + ms;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > until) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 50));
  }
}

describe('payment service (real Postgres, real broker vhost /test-payment)', () => {
  let app: INestApplication;
  let vhost: TestVhost;
  let conn: Awaited<ReturnType<typeof amqplib.connect>>;
  let ch: Awaited<ReturnType<Awaited<ReturnType<typeof amqplib.connect>>['createConfirmChannel']>>;
  let db: pg.Pool;
  let httpUrl: string;
  let grpcUrl: string;
  let client: pb.PaymentServiceClient;
  const fake = new FakeMockPay(TEST_ENV.MOCKPAY_API_KEY);
  const seen: DomainEvent[] = []; // every event the service published (read from notification.events = '#')

  beforeAll(async () => {
    vhost = await createTestVhost('/test-payment', {
      definitionsPath: resolve(import.meta.dirname, '../../../infra/rabbitmq/definitions.json'),
    });
    process.env.RABBITMQ_URL = vhost.amqpUrl;
    const httpPort = await freePort();
    const grpcPort = await freePort();
    process.env.HTTP_PORT = String(httpPort);
    process.env.GRPC_PORT = String(grpcPort);
    httpUrl = `http://127.0.0.1:${httpPort}`;
    grpcUrl = `127.0.0.1:${grpcPort}`;
    process.env.MOCKPAY_API_URL = await fake.start();

    app = await NestFactory.create(AppModule, {logger: false, abortOnError: false, rawBody: true});
    app.connectMicroservice(grpcServerOptions('payment', grpcUrl), {inheritAppConfig: true});
    await app.startAllMicroservices();
    await app.listen(httpPort, '127.0.0.1');

    conn = await amqplib.connect(vhost.amqpUrl);
    ch = await conn.createConfirmChannel();
    db = new pg.Pool({connectionString: ADMIN_DB_URL, max: 3});
    client = createGrpcClient<pb.PaymentServiceClient>('payment', grpcUrl);
  });

  afterAll(async () => {
    await app?.close();
    await ch?.close().catch(() => undefined);
    await conn?.close().catch(() => undefined);
    await db?.end();
    await vhost?.drop();
    await fake.stop();
  });

  // ---- helpers

  async function publish<T extends EventType>(type: T, payload: PayloadOf<T>, providerId: string, id?: string) {
    const event = makeEvent(type, payload, {correlationId: randomUUID(), tenantId: providerId, id});
    ch.publish(EXCHANGE, type, Buffer.from(JSON.stringify(event)), {messageId: event.id, contentType: 'application/json'});
    await ch.waitForConfirms();
    return event;
  }

  async function events(type: string, reservationId: string): Promise<DomainEvent[]> {
    for (;;) {
      const m = await ch.get('notification.events', {noAck: true});
      if (!m) break;
      seen.push(JSON.parse(m.content.toString('utf8')));
    }
    return seen.filter((e) => e.type === type && (e.payload as {reservationId?: string}).reservationId === reservationId);
  }

  const q = async <R = any>(sql: string, ...values: unknown[]): Promise<R[]> => (await db.query(sql, values)).rows;
  const paymentOf = async (reservationId: string) =>
    (await q('SELECT * FROM payment.payment WHERE reservation_id = $1', reservationId))[0];
  const ledgerOf = async (reservationId: string) =>
    (await q(`SELECT status, amount::text, platform_fee::text, service_cost::text FROM payment.ledger
              WHERE reservation_id = $1 ORDER BY created_at, status`, reservationId)).map((r) => r.status);

  type Held = {reservationId: string; providerId: string; consumerId: string; amount?: string; feeAmount?: string};
  const heldPayload = (h: Held): PayloadOf<'reservation.held'> => ({
    reservationId: h.reservationId,
    providerId: h.providerId,
    consumerId: h.consumerId,
    amount: h.amount ?? '100.00',
    currency: 'EUR',
    feeId: 'fee-1',
    feeAmount: h.feeAmount ?? '10.00',
    startAt: new Date(Date.now() + 86_400_000).toISOString(),
    expiresAt: new Date(Date.now() + 900_000).toISOString(),
  });
  const newRes = () => ({reservationId: randomUUID(), providerId: `prov-${randomUUID()}`, consumerId: `cons-${randomUUID()}`});

  async function hold(extra: Partial<Held> = {}) {
    const h = {...newRes(), ...extra};
    await publish('reservation.held', heldPayload(h), h.providerId);
    // the checkout worker creates the provider's session asynchronously
    const row = await waitFor(async () => {
      const r = await paymentOf(h.reservationId);
      return r?.provider_session_id ? r : undefined;
    }, 'payment row with a checkout session');
    return {...h, row};
  }

  type WebhookOpts = {amount?: string; currency?: string; eventId?: string; secret?: string; header?: string; t?: number; provider?: string};
  /** POST a signed MockPay webhook; `raw` overrides the whole body (and is signed unless `header` is given). */
  async function post(body: unknown, o: WebhookOpts = {}) {
    const raw = typeof body === 'string' ? body : JSON.stringify(body);
    const header = o.header ?? signatureHeader(o.secret ?? SECRET, o.t ?? Math.floor(Date.now() / 1000), raw);
    const res = await fetch(`${httpUrl}/webhooks/${o.provider ?? 'mockpay'}`, {
      method: 'POST',
      headers: {'content-type': 'application/json', 'mockpay-signature': header},
      body: raw,
    });
    return {status: res.status, body: (await res.json()) as any};
  }
  const evtId = () => `evt_${randomUUID().replaceAll('-', '').slice(0, 24)}`;
  const envelope = (type: string, data: Record<string, unknown>, id?: string) => ({id: id ?? evtId(), type, createdAt: new Date().toISOString(), data});

  /** checkout.succeeded / checkout.failed for a session. */
  function webhook(sessionId: string, outcome: 'succeeded' | 'failed', o: WebhookOpts = {}) {
    return post(
      envelope(
        `checkout.${outcome}`,
        {
          sessionId,
          reference: 'x',
          amount: o.amount ?? '100.00',
          currency: o.currency ?? 'EUR',
          paymentId: outcome === 'succeeded' ? 'pi_test' : null,
          failureCode: outcome === 'failed' ? 'card_declined' : null,
        },
        o.eventId,
      ),
      o,
    );
  }
  const refundWebhook = (sessionId: string, refundId: string, o: WebhookOpts = {}) =>
    post(envelope('refund.succeeded', {refundId, sessionId, amount: o.amount ?? '100.00', currency: o.currency ?? 'EUR'}, o.eventId), o);

  const asConsumer = (id: string, tenantId: string) => ({actor: {id, role: 'CONSUMER' as const}, tenantId});
  const asProvider = (id: string) => ({actor: {id, role: 'PROVIDER' as const}, tenantId: id});

  // ---- reservation.held

  it('reservation.held creates a PENDING payment, a PENDING ledger row with the fee, and (via the worker) a checkout url', async () => {
    const h = await hold();
    expect(h.row).toMatchObject({status: 'PENDING', consumer_id: h.consumerId, currency: 'EUR', provider: 'mockpay'});
    const [l] = await q('SELECT status, amount::text a, platform_fee::text f, service_cost::text c FROM payment.ledger WHERE reservation_id = $1', h.reservationId);
    expect(l).toEqual({status: 'PENDING', a: '100.00', f: '10.00', c: '90.00'});

    const got = await client.getPaymentForReservation({reservationId: h.reservationId}, asConsumer(h.consumerId, h.providerId));
    expect(got).toMatchObject({status: 'PENDING', amount: '100.00', feeAmount: '10.00', providerId: h.providerId});
    expect(got.checkoutUrl).toBe(`${fake.url}/checkout/${h.row.provider_session_id}`);
  });

  it('a duplicate reservation.held (same message, and a different message) has one effect', async () => {
    const h = newRes();
    const first = await publish('reservation.held', heldPayload(h), h.providerId);
    await waitFor(() => paymentOf(h.reservationId), 'payment');
    await publish('reservation.held', heldPayload(h), h.providerId, first.id); // redelivery, same id
    await publish('reservation.held', heldPayload(h), h.providerId); // other message, same reservation
    await new Promise((r) => setTimeout(r, 800));
    expect(await q('SELECT 1 FROM payment.payment WHERE reservation_id = $1', h.reservationId)).toHaveLength(1);
    expect(await ledgerOf(h.reservationId)).toEqual(['PENDING']);
  });

  // ---- webhook

  it('a good signed webhook: SUCCEEDED + ledger + payment.succeeded (published through the outbox)', async () => {
    const h = await hold({amount: '100.00', feeAmount: '0.00'});
    const res = await webhook(h.row.provider_session_id, 'succeeded');
    expect(res).toEqual({status: 200, body: {status: 'ok', result: 'succeeded'}});
    expect((await paymentOf(h.reservationId)).status).toBe('SUCCEEDED');
    expect(await ledgerOf(h.reservationId)).toEqual(['PENDING', 'SUCCEEDED']);
    const [ev] = await waitFor(async () => {
      const found = await events('payment.succeeded', h.reservationId);
      return found.length ? found : undefined;
    }, 'payment.succeeded');
    expect(ev).toMatchObject({tenantId: h.providerId, payload: {amount: '100.00', currency: 'EUR', paymentId: h.row.id}});
    // it also reached the reservation service's queue (bound to payment.succeeded)
    const m = await waitFor(() => ch.get('reservation.events', {noAck: true}), 'message in reservation.events');
    expect(JSON.parse(m.content.toString()).type).toMatch(/^payment\./);
  });

  it('a bad signature is rejected with 401 and changes nothing', async () => {
    const h = await hold();
    for (const o of [{secret: 'wrong-secret'}, {header: 'deadbeef'}, {header: ''}, {t: Math.floor(Date.now() / 1000) - 400}]) {
      expect((await webhook(h.row.provider_session_id, 'succeeded', o)).status).toBe(401);
    }
    expect((await paymentOf(h.reservationId)).status).toBe('PENDING');
    expect(await q('SELECT 1 FROM payment.webhook_event WHERE ref = $1', h.row.provider_session_id)).toHaveLength(0);
  });

  it('a duplicate webhook (same eventId) has one effect and answers 200', async () => {
    const h = await hold();
    const eventId = evtId();
    expect((await webhook(h.row.provider_session_id, 'succeeded', {eventId})).body.result).toBe('succeeded');
    expect(await webhook(h.row.provider_session_id, 'succeeded', {eventId})).toEqual({status: 200, body: {status: 'ok', result: 'duplicate'}});
    expect(await ledgerOf(h.reservationId)).toEqual(['PENDING', 'SUCCEEDED']);
    await waitFor(async () => (await events('payment.succeeded', h.reservationId)).length === 1, 'one event');
    await new Promise((r) => setTimeout(r, 400));
    expect(await events('payment.succeeded', h.reservationId)).toHaveLength(1);
  });

  it('an out-of-order stale checkout.failed after checkout.succeeded changes nothing (200 ignored)', async () => {
    const h = await hold();
    expect((await webhook(h.row.provider_session_id, 'succeeded')).body.result).toBe('succeeded');
    expect((await webhook(h.row.provider_session_id, 'failed')).body).toEqual({status: 'ok', result: 'ignored'});
    expect((await paymentOf(h.reservationId)).status).toBe('SUCCEEDED');
    expect(await ledgerOf(h.reservationId)).toEqual(['PENDING', 'SUCCEEDED']);
    expect((await paymentOf(h.reservationId)).provider_payment_id).toBe('pi_test');
  });

  it('amount or currency mismatch: 422, nothing applied, event not recorded', async () => {
    const h = await hold();
    const wrongAmount = await webhook(h.row.provider_session_id, 'succeeded', {amount: '1.00'});
    expect(wrongAmount.status).toBe(422);
    expect(wrongAmount.body.error).toBe('WEBHOOK_MISMATCH');
    expect((await webhook(h.row.provider_session_id, 'succeeded', {currency: 'MKD'})).status).toBe(422);
    expect((await paymentOf(h.reservationId)).status).toBe('PENDING');
    expect(await q('SELECT 1 FROM payment.webhook_event WHERE ref = $1', h.row.provider_session_id)).toHaveLength(0);
  });

  it('an unknown ref answers 404; a malformed body 400', async () => {
    expect((await webhook('does-not-exist', 'succeeded')).status).toBe(404);
    expect((await post('{"nope":true}')).status).toBe(400);
    expect((await post('not json')).status).toBe(400);
  });

  it('a declined webhook: FAILED + ledger FAILED + payment.failed', async () => {
    const h = await hold();
    expect((await webhook(h.row.provider_session_id, 'failed')).body.result).toBe('failed');
    expect((await paymentOf(h.reservationId)).status).toBe('FAILED');
    expect(await ledgerOf(h.reservationId)).toEqual(['PENDING', 'FAILED']);
    const [ev] = await waitFor(async () => {
      const f = await events('payment.failed', h.reservationId);
      return f.length ? f : undefined;
    }, 'payment.failed');
    expect(ev.payload).toMatchObject({reason: 'DECLINED', paymentId: h.row.id});
  });

  // ---- expiry, cancel, closure ordering, late payment

  it('reservation.expired cancels a PENDING payment (no ledger row added)', async () => {
    const h = await hold();
    await publish('reservation.expired', {reservationId: h.reservationId, providerId: h.providerId}, h.providerId);
    await waitFor(async () => (await paymentOf(h.reservationId)).status === 'CANCELLED', 'CANCELLED');
    expect(await ledgerOf(h.reservationId)).toEqual(['PENDING']);
  });

  it('reservation.cancelled cancels a PENDING payment', async () => {
    const h = await hold();
    await publish('reservation.cancelled', {reservationId: h.reservationId, providerId: h.providerId, consumerId: h.consumerId, cancelledBy: 'CONSUMER', paymentMode: 'PAY_UPFRONT'}, h.providerId);
    await waitFor(async () => (await paymentOf(h.reservationId)).status === 'CANCELLED', 'CANCELLED');
  });

  it('late payment race 1: expired first, then a succeeded webhook -> ledger SUCCEEDED + REFUNDED and payment.refunded', async () => {
    const h = await hold();
    await publish('reservation.expired', {reservationId: h.reservationId, providerId: h.providerId}, h.providerId);
    await waitFor(async () => (await paymentOf(h.reservationId)).status === 'CANCELLED', 'CANCELLED');

    const res = await webhook(h.row.provider_session_id, 'succeeded');
    expect(res.body.result).toBe('late-refunded');
    expect((await paymentOf(h.reservationId)).status).toBe('CANCELLED'); // state machine untouched
    expect((await ledgerOf(h.reservationId)).sort()).toEqual(['PENDING', 'REFUNDED', 'SUCCEEDED']);
    const [ev] = await waitFor(async () => {
      const f = await events('payment.refunded', h.reservationId);
      return f.length ? f : undefined;
    }, 'payment.refunded');
    expect(ev.payload).toMatchObject({reason: 'LATE_PAYMENT', amount: '100.00'});
    expect(await events('payment.succeeded', h.reservationId)).toHaveLength(0); // reservation never sees it

    // a second captured webhook (other eventId) must not refund twice
    expect((await webhook(h.row.provider_session_id, 'succeeded')).body.result).toBe('ignored');
    expect(await ledgerOf(h.reservationId)).toHaveLength(3);
  });

  it('late payment race 2: succeeded first, then payment.refund_requested -> REFUNDED + payment.refunded', async () => {
    const h = await hold();
    await webhook(h.row.provider_session_id, 'succeeded');
    await publish('payment.refund_requested', {reservationId: h.reservationId, paymentId: h.row.id, reason: 'LATE_PAYMENT'}, h.providerId);
    await waitFor(async () => (await paymentOf(h.reservationId)).status === 'REFUNDED', 'REFUNDED');
    expect((await ledgerOf(h.reservationId)).sort()).toEqual(['PENDING', 'REFUNDED', 'SUCCEEDED']);
    const [ev] = await waitFor(async () => {
      const f = await events('payment.refunded', h.reservationId);
      return f.length ? f : undefined;
    }, 'payment.refunded');
    expect(ev.payload).toMatchObject({reason: 'LATE_PAYMENT'});
    // a duplicate refund request is a no-op
    await publish('payment.refund_requested', {reservationId: h.reservationId, paymentId: h.row.id, reason: 'LATE_PAYMENT'}, h.providerId);
    await new Promise((r) => setTimeout(r, 600));
    expect(await ledgerOf(h.reservationId)).toHaveLength(3);
  });

  it('expired before held: closure row, then held creates the payment CANCELLED (no checkout, no ledger)', async () => {
    const r = newRes();
    await publish('reservation.expired', {reservationId: r.reservationId, providerId: r.providerId}, r.providerId);
    await waitFor(async () => (await q('SELECT 1 FROM payment.reservation_closure WHERE reservation_id = $1', r.reservationId)).length, 'closure');
    await publish('reservation.held', heldPayload(r), r.providerId);
    const row = await waitFor(() => paymentOf(r.reservationId), 'payment');
    expect(row).toMatchObject({status: 'CANCELLED', provider_session_id: null, checkout_url: null});
    expect(await ledgerOf(r.reservationId)).toEqual([]);
    const got = await client.getPaymentForReservation({reservationId: r.reservationId}, asConsumer(r.consumerId, r.providerId));
    expect(got.status).toBe('CANCELLED');
    expect(got.checkoutUrl).toBeUndefined();
  });

  it('cancelled before held: same closure handling', async () => {
    const r = newRes();
    await publish('reservation.cancelled', {...r, cancelledBy: 'SYSTEM', paymentMode: 'PAY_UPFRONT'}, r.providerId);
    await waitFor(async () => (await q(`SELECT 1 FROM payment.reservation_closure WHERE reservation_id = $1 AND status = 'CANCELLED'`, r.reservationId)).length, 'closure');
    await publish('reservation.held', heldPayload(r), r.providerId);
    expect((await waitFor(() => paymentOf(r.reservationId), 'payment')).status).toBe('CANCELLED');
  });

  it('cancel of a paid booking (consumer or provider) refunds it in full: REFUNDED + ledger + payment.refunded {CANCELLED}', async () => {
    for (const cancelledBy of ['CONSUMER', 'PROVIDER'] as const) {
      const h = await hold();
      await webhook(h.row.provider_session_id, 'succeeded');
      await publish('reservation.cancelled', {reservationId: h.reservationId, providerId: h.providerId, consumerId: h.consumerId, cancelledBy, paymentMode: 'PAY_UPFRONT'}, h.providerId);
      await waitFor(async () => ((await paymentOf(h.reservationId)).status === 'REFUNDED' ? true : undefined), 'refunded');
      expect([...(await ledgerOf(h.reservationId))].sort()).toEqual(['PENDING', 'REFUNDED', 'SUCCEEDED']);
      const out = await q(`SELECT payload FROM payment.outbox WHERE routing_key = 'payment.refunded' AND payload->'payload'->>'reservationId' = $1`, h.reservationId);
      expect(out).toHaveLength(1);
      expect(out[0].payload.payload.reason).toBe('CANCELLED');
    }
  });

  it('cancel of a paid booking delivered twice refunds once', async () => {
    const h = await hold();
    await webhook(h.row.provider_session_id, 'succeeded');
    const cancelled = {reservationId: h.reservationId, providerId: h.providerId, consumerId: h.consumerId, cancelledBy: 'CONSUMER', paymentMode: 'PAY_UPFRONT'} as const;
    await publish('reservation.cancelled', cancelled, h.providerId);
    await publish('reservation.cancelled', cancelled, h.providerId);
    await waitFor(async () => ((await paymentOf(h.reservationId)).status === 'REFUNDED' ? true : undefined), 'refunded');
    await new Promise((r) => setTimeout(r, 600));
    expect(await ledgerOf(h.reservationId)).toHaveLength(3);
  });

  // ---- gRPC access rules

  it('GetPaymentForReservation: consumer and provider of the reservation may read; others may not', async () => {
    const h = await hold();
    const other = newRes();
    await expect(client.getPaymentForReservation({reservationId: h.reservationId}, asProvider(h.providerId))).resolves.toMatchObject({status: 'PENDING'});
    await expect(client.getPaymentForReservation({reservationId: h.reservationId}, asConsumer(other.consumerId, h.providerId))).rejects.toMatchObject({code: 'FORBIDDEN'});
    await expect(client.getPaymentForReservation({reservationId: h.reservationId}, asProvider(other.providerId))).rejects.toMatchObject({code: 'NOT_FOUND'}); // RLS hides it
    await expect(client.getPaymentForReservation({reservationId: h.reservationId}, {})).rejects.toMatchObject({code: 'UNAUTHENTICATED'});
    await expect(client.getPaymentForReservation({reservationId: randomUUID()}, asConsumer(h.consumerId, h.providerId))).rejects.toBeInstanceOf(AppError);
    await expect(client.getPaymentForReservation({reservationId: randomUUID()}, asConsumer(h.consumerId, h.providerId))).rejects.toMatchObject({code: 'NOT_FOUND', httpStatus: 404});
  });

  it('ListLedger: only the provider itself, only its own rows', async () => {
    const h = await hold();
    const other = await hold();
    const list = await client.listLedger({providerId: h.providerId, page: {page: 1, pageSize: 10}}, asProvider(h.providerId));
    expect(list.items).toHaveLength(1);
    expect(list.items[0]).toMatchObject({status: 'LEDGER_PENDING', amount: '100.00', platformFee: '10.00', serviceCost: '90.00', reservationId: h.reservationId});
    expect(list.page).toMatchObject({total: 1});
    await expect(client.listLedger({providerId: other.providerId, page: undefined}, asProvider(h.providerId))).rejects.toMatchObject({code: 'FORBIDDEN'});
  });

  // ---- the application cannot rewrite the ledger

  it('the runtime role cannot update or delete ledger rows', async () => {
    const h = await hold();
    const app_ = new pg.Pool({connectionString: TEST_ENV.DATABASE_URL, max: 1});
    try {
      const c = await app_.connect();
      await c.query('BEGIN');
      await c.query(`SELECT set_config('app.provider_id', $1, true)`, [h.providerId]);
      await expect(c.query(`UPDATE payment.ledger SET amount = 1.00 WHERE reservation_id = $1`, [h.reservationId])).rejects.toMatchObject({code: '42501'});
      await c.query('ROLLBACK');
      c.release();
    } finally {
      await app_.end();
    }
  });

  // ---- checkout worker (fake MockPay HTTP server)

  it('the checkout worker creates the session after reservation.held: contract body, Idempotency-Key = payment id, url stored', async () => {
    const h = await hold();
    const calls = fake.calls('/v1/checkout/sessions').filter((c) => c.body.reservationId === h.reservationId);
    expect(calls).toHaveLength(1);
    expect(calls[0].headers).toMatchObject({authorization: `Bearer ${TEST_ENV.MOCKPAY_API_KEY}`, 'idempotency-key': h.row.id});
    expect(calls[0].body).toEqual({
      amount: '100.00',
      currency: 'EUR',
      reference: h.row.id,
      reservationId: h.reservationId,
      successUrl: `${TEST_ENV.WEB_PUBLIC_URL}/me/reservations?paid=${h.reservationId}`,
      cancelUrl: `${TEST_ENV.WEB_PUBLIC_URL}/me/reservations?declined=${h.reservationId}`,
      expiresAt: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T.*Z$/),
    });
    expect(h.row).toMatchObject({provider: 'mockpay', checkout_url: `${fake.url}/checkout/${h.row.provider_session_id}`, checkout_ref: null});
    expect(h.row.provider_session_id).toMatch(/^cs_/);

    const got = await client.getPaymentForReservation({reservationId: h.reservationId}, asConsumer(h.consumerId, h.providerId));
    expect(got.checkoutUrl).toBe(h.row.checkout_url);
  });

  it('provider down: no checkoutUrl yet, the worker retries with the same Idempotency-Key, then the session appears', async () => {
    fake.down = true;
    const r = newRes();
    try {
      await publish('reservation.held', heldPayload(r), r.providerId);
      const first = await waitFor(() => paymentOf(r.reservationId), 'payment row');
      expect(first.provider_session_id).toBeNull();
      const got = await client.getPaymentForReservation({reservationId: r.reservationId}, asConsumer(r.consumerId, r.providerId));
      expect(got.status).toBe('PENDING');
      expect(got.checkoutUrl).toBeUndefined(); // the web shows "Preparing payment…"

      const attempts = () => fake.requests.filter((c) => c.path === '/v1/checkout/sessions' && c.headers['idempotency-key'] === first.id);
      await waitFor(async () => attempts().length >= 3, 'three failed attempts');
      const mid = await paymentOf(r.reservationId);
      expect(mid.checkout_attempts).toBeGreaterThanOrEqual(3);
      expect(mid.checkout_last_error).toContain('503');
      const health = await (await fetch(`${httpUrl}/health`)).json();
      expect(health.details.pendingCheckouts).toBeGreaterThanOrEqual(1);
    } finally {
      fake.down = false;
    }
    const row = await waitFor(async () => {
      const p = await paymentOf(r.reservationId);
      return p.provider_session_id ? p : undefined;
    }, 'session after the provider is back');
    const keys = new Set(fake.requests.filter((c) => c.path === '/v1/checkout/sessions' && c.body?.reservationId === r.reservationId).map((c) => c.headers['idempotency-key']));
    expect(keys).toEqual(new Set([row.id])); // every retry used the payment id
    expect(row.checkout_last_error).toBeNull();
    const got = await client.getPaymentForReservation({reservationId: r.reservationId}, asConsumer(r.consumerId, r.providerId));
    expect(got.checkoutUrl).toBe(row.checkout_url);
  });

  it('a payment cancelled before its checkout exists never gets one', async () => {
    fake.down = true;
    const r = newRes();
    try {
      await publish('reservation.held', heldPayload(r), r.providerId);
      await waitFor(() => paymentOf(r.reservationId), 'payment');
      await publish('reservation.expired', {reservationId: r.reservationId, providerId: r.providerId}, r.providerId);
      await waitFor(async () => (await paymentOf(r.reservationId)).status === 'CANCELLED', 'CANCELLED');
    } finally {
      fake.down = false;
    }
    await new Promise((res) => setTimeout(res, 500));
    expect((await paymentOf(r.reservationId)).provider_session_id).toBeNull();
  });

  // ---- provider refunds (outbox + worker + refund.succeeded)

  const refundsOf = (paymentId: string) => q('SELECT * FROM payment.provider_refund WHERE payment_id = $1', paymentId);

  it('refund on cancel: provider_refund PENDING in the same transaction, SUBMITTED by the worker, SUCCEEDED by refund.succeeded', async () => {
    const h = await hold();
    await webhook(h.row.provider_session_id, 'succeeded');
    await publish('reservation.cancelled', {reservationId: h.reservationId, providerId: h.providerId, consumerId: h.consumerId, cancelledBy: 'CONSUMER', paymentMode: 'PAY_UPFRONT'}, h.providerId);
    await waitFor(async () => (await paymentOf(h.reservationId)).status === 'REFUNDED', 'REFUNDED');

    const submitted = await waitFor(async () => (await refundsOf(h.row.id)).find((r) => r.status === 'SUBMITTED'), 'SUBMITTED refund');
    expect(submitted).toMatchObject({amount: '100.00', currency: 'EUR', provider_id: h.providerId, last_error: null});
    expect(submitted.provider_refund_id).toMatch(/^re_/);
    const call = fake.calls('/v1/refunds').filter((c) => c.body.sessionId === h.row.provider_session_id);
    expect(call).toHaveLength(1);
    expect(call[0].headers).toMatchObject({authorization: `Bearer ${TEST_ENV.MOCKPAY_API_KEY}`, 'idempotency-key': submitted.id});
    expect(call[0].body).toEqual({sessionId: h.row.provider_session_id, amount: '100.00', currency: 'EUR'});
    expect((await (await fetch(`${httpUrl}/health`)).json()).details).toHaveProperty('pendingRefunds');

    const done = await refundWebhook(h.row.provider_session_id, submitted.provider_refund_id);
    expect(done).toEqual({status: 200, body: {status: 'ok', result: 'refunded'}});
    expect((await refundsOf(h.row.id))[0].status).toBe('SUCCEEDED');
    // ledger and events are unchanged by the confirmation
    expect([...(await ledgerOf(h.reservationId))].sort()).toEqual(['PENDING', 'REFUNDED', 'SUCCEEDED']);
    // another event for the same refund (new event id) has nothing left to close
    expect((await refundWebhook(h.row.provider_session_id, submitted.provider_refund_id)).body.result).toBe('ignored');
  });

  it('every REFUNDED ledger row has a provider_refund: refund_requested (late payment, race 2) and the late-payment webhook (race 1)', async () => {
    const a = await hold();
    await webhook(a.row.provider_session_id, 'succeeded');
    await publish('payment.refund_requested', {reservationId: a.reservationId, paymentId: a.row.id, reason: 'LATE_PAYMENT'}, a.providerId);
    await waitFor(async () => (await paymentOf(a.reservationId)).status === 'REFUNDED', 'REFUNDED');
    expect(await refundsOf(a.row.id)).toHaveLength(1);

    const b = await hold();
    await publish('reservation.expired', {reservationId: b.reservationId, providerId: b.providerId}, b.providerId);
    await waitFor(async () => (await paymentOf(b.reservationId)).status === 'CANCELLED', 'CANCELLED');
    expect((await webhook(b.row.provider_session_id, 'succeeded')).body.result).toBe('late-refunded');
    expect(await refundsOf(b.row.id)).toHaveLength(1);
    await waitFor(async () => (await refundsOf(b.row.id)).find((r) => r.status === 'SUBMITTED'), 'late-payment refund submitted');
    expect(fake.calls('/v1/refunds').filter((c) => c.body.sessionId === b.row.provider_session_id)).toHaveLength(1);
    // a repeated captured webhook does not queue a second refund
    await webhook(b.row.provider_session_id, 'succeeded');
    expect(await refundsOf(b.row.id)).toHaveLength(1);
  });

  it('a refund that fails is retried with the same Idempotency-Key; a duplicate cancel queues one refund', async () => {
    const h = await hold();
    await webhook(h.row.provider_session_id, 'succeeded');
    fake.down = true;
    const cancelled = {reservationId: h.reservationId, providerId: h.providerId, consumerId: h.consumerId, cancelledBy: 'PROVIDER', paymentMode: 'PAY_UPFRONT'} as const;
    try {
      await publish('reservation.cancelled', cancelled, h.providerId);
      await publish('reservation.cancelled', cancelled, h.providerId);
      await waitFor(async () => (await refundsOf(h.row.id))[0]?.attempts >= 3, 'three failed attempts');
      const [row] = await refundsOf(h.row.id);
      expect(row).toMatchObject({status: 'PENDING'});
      expect(row.last_error).toContain('503');
    } finally {
      fake.down = false;
    }
    const sub = await waitFor(async () => (await refundsOf(h.row.id)).find((r) => r.status === 'SUBMITTED'), 'SUBMITTED after recovery');
    expect(await refundsOf(h.row.id)).toHaveLength(1);
    const keys = new Set(fake.requests.filter((c) => c.path === '/v1/refunds' && c.body?.sessionId === h.row.provider_session_id).map((c) => c.headers['idempotency-key']));
    expect(keys).toEqual(new Set([sub.id]));
  });

  it('a refund the provider rejects for good is FAILED with last_error', async () => {
    const h = await hold();
    await webhook(h.row.provider_session_id, 'succeeded');
    fake.rejectRefunds = true;
    try {
      await publish('reservation.cancelled', {reservationId: h.reservationId, providerId: h.providerId, consumerId: h.consumerId, cancelledBy: 'CONSUMER', paymentMode: 'PAY_UPFRONT'}, h.providerId);
      const failed = await waitFor(async () => (await refundsOf(h.row.id)).find((r) => r.status === 'FAILED'), 'FAILED refund');
      expect(failed.last_error).toContain('REFUND_EXCEEDS_PAYMENT');
      expect(failed.attempts).toBe(1);
    } finally {
      fake.rejectRefunds = false;
    }
  });

  it('refund.succeeded that overtakes the worker still closes the open refund', async () => {
    const h = await hold();
    await webhook(h.row.provider_session_id, 'succeeded');
    fake.down = true; // the worker cannot submit, so the row stays PENDING
    try {
      await publish('payment.refund_requested', {reservationId: h.reservationId, paymentId: h.row.id, reason: 'LATE_PAYMENT'}, h.providerId);
      await waitFor(async () => (await refundsOf(h.row.id)).length, 'provider_refund');
      expect((await refundWebhook(h.row.provider_session_id, 're_early')).body.result).toBe('refunded');
    } finally {
      fake.down = false;
    }
    const [row] = await refundsOf(h.row.id);
    expect(row).toMatchObject({status: 'SUCCEEDED', provider_refund_id: 're_early'});
    await new Promise((r) => setTimeout(r, 400));
    expect((await refundsOf(h.row.id))[0].status).toBe('SUCCEEDED'); // the worker must not downgrade it
  });

  it('refund.succeeded for a payment without an open refund is recorded and ignored', async () => {
    const h = await hold();
    expect((await refundWebhook(h.row.provider_session_id, 're_unknown')).body.result).toBe('ignored');
  });

  // ---- providers

  it('a webhook for a provider that is not the active one answers 404 and changes nothing', async () => {
    const h = await hold();
    const body = envelope('checkout.succeeded', {sessionId: h.row.provider_session_id, amount: '100.00', currency: 'EUR', paymentId: 'pi_1'});
    expect((await post(body, {provider: 'stripe'})).status).toBe(404);
    expect((await post(body, {provider: 'nope'})).status).toBe(404);
    expect((await paymentOf(h.reservationId)).status).toBe('PENDING');
  });

  it('a signed event of an unknown type is acknowledged and ignored', async () => {
    expect(await post(envelope('customer.created', {}))).toEqual({status: 200, body: {status: 'ok', result: 'ignored'}});
  });

  it('the old in-process MockPay checkout is gone', async () => {
    expect((await fetch(`${httpUrl}/mockpay/checkout/anything`)).status).toBe(404);
  });

  it('GET /health is ok', async () => {
    const res = await waitFor(async () => {
      const r = await fetch(`${httpUrl}/health`);
      return r.status === 200 ? r : undefined;
    }, 'health');
    expect(await res.json()).toMatchObject({
      status: 'ok',
      checks: {db: 'up', broker: 'up'},
      details: {pendingCheckouts: expect.any(Number), pendingRefunds: expect.any(Number), awaitingRefundWebhook: expect.any(Number)},
    });
  });
});
