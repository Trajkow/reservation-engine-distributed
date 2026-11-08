import {randomUUID} from 'node:crypto';
import {join} from 'node:path';
import {makeEvent, RoutingKey} from '@rd/contracts';
import pg from 'pg';
import {afterAll, beforeAll, describe, expect, it} from 'vitest';
import {
  connectAmqp,
  EVENTS_EXCHANGE,
  mgmt,
  Outbox,
  OutboxRelay,
  outboxSql,
  publishConfirm,
  startConsumer,
  type Amqp,
  type RunningConsumer,
} from '../src/index.js';
import {createPgClient, createTestVhost, resetSchema, type PgClient, type TestVhost} from '../src/testing.js';

// Integration test against the Compose infra (`pnpm infra:up`), using a throwaway vhost and a temporary schema:
//   RabbitMQ vhost /test-kit   (created and deleted here)
//   Postgres   reservation_test, schema kit_test   (dropped at the end)
const OWNER_URL = 'postgresql://reservation_owner:reservation_owner@127.0.0.1:5433/reservation_test';
const APP_URL = 'postgresql://reservation_app:reservation_app@127.0.0.1:5433/reservation_test';
const SCHEMA = 'kit_test';
const DEFINITIONS = join(import.meta.dirname, '../../../infra/rabbitmq/definitions.json');

let vhost: TestVhost;
let amqp: Amqp;
let db: PgClient;
let relay: OutboxRelay;
let consumer: RunningConsumer;
const outbox = new Outbox(SCHEMA);

const handled: {id: string; tenant: string | null}[] = [];
let failuresLeft = 0;
let alwaysFail = false;
let invocations = 0;

const held = (tenantId = 'prov-1') =>
  makeEvent(
    RoutingKey.ReservationHeld,
    {
      reservationId: randomUUID(),
      providerId: tenantId,
      consumerId: 'cons-1',
      amount: '10.00',
      currency: 'EUR',
      feeId: 'fee-1',
      feeAmount: '0.00',
      startAt: '2026-12-12T10:00:00.000Z',
      expiresAt: '2026-12-10T09:15:00.000Z',
    },
    {correlationId: randomUUID(), tenantId},
  );

async function waitFor<T>(fn: () => Promise<T | undefined | false> | T | undefined | false, ms = 15000): Promise<T> {
  const start = Date.now();
  for (;;) {
    const v = await fn();
    if (v) return v as T;
    if (Date.now() - start > ms) throw new Error('waitFor timed out');
    await new Promise((r) => setTimeout(r, 50));
  }
}

async function queueMessages(queue: string): Promise<number> {
  const res = await mgmt('http://127.0.0.1:15672', 'GET', `/queues/${encodeURIComponent(vhost.vhost)}/${queue}`);
  return ((await res.json()) as {messages: number}).messages;
}

const rows = async (sql: string, ...values: unknown[]) => db.$queryRawUnsafe<any[]>(sql, ...values);

beforeAll(async () => {
  vhost = await createTestVhost('/test-kit', {definitionsPath: DEFINITIONS});
  await resetSchema(OWNER_URL, SCHEMA);
  const owner = new pg.Client({connectionString: OWNER_URL});
  await owner.connect();
  await owner.query(outboxSql({schema: SCHEMA, appRole: 'reservation_app'}));
  await owner.query(`CREATE TABLE ${SCHEMA}.handled (event_id uuid, tenant text)`);
  await owner.query(`GRANT USAGE ON SCHEMA ${SCHEMA} TO reservation_app`);
  await owner.query(`GRANT INSERT, SELECT ON ${SCHEMA}.handled TO reservation_app`);
  await owner.end();

  db = createPgClient(APP_URL); // the restricted runtime role: proves the grants in outbox.sql are enough
  amqp = connectAmqp(vhost.amqpUrl, {name: 'kit-test'});
  relay = new OutboxRelay({prisma: db, schema: SCHEMA, publisher: amqp.publisher, pollMs: 100});
  relay.start();
  consumer = startConsumer({
    amqp,
    service: 'payment',
    schema: SCHEMA,
    prisma: db,
    retryDelaysMs: [200, 200, 200],
    handlers: {
      'reservation.held': async (event, tx) => {
        invocations++;
        if (alwaysFail || failuresLeft > 0) {
          failuresLeft--;
          throw new Error('boom');
        }
        const [{tenant}] = await tx.$queryRawUnsafe<{tenant: string | null}[]>(`SELECT current_setting('app.provider_id', true) AS tenant`);
        await tx.$executeRawUnsafe(`INSERT INTO ${SCHEMA}.handled (event_id, tenant) VALUES ($1::uuid, $2)`, event.id, tenant);
        handled.push({id: event.id, tenant});
      },
    },
  });
}, 60000);

afterAll(async () => {
  await relay?.stop();
  await consumer?.stop();
  await amqp?.close();
  await db?.end();
  const owner = new pg.Client({connectionString: OWNER_URL});
  await owner.connect();
  await owner.query(`DROP SCHEMA IF EXISTS ${SCHEMA} CASCADE`);
  await owner.end();
  await vhost?.drop();
});

describe('outbox relay + idempotent consumer against real Postgres and RabbitMQ', () => {
  it('delivers an outbox event end to end exactly once and marks it published', async () => {
    const event = held('prov-42');
    await db.$transaction((tx) => outbox.add(tx, event));
    await waitFor(() => handled.find((h) => h.id === event.id));
    expect(handled.filter((h) => h.id === event.id)).toEqual([{id: event.id, tenant: 'prov-42'}]);
    const [row] = await waitFor(async () => {
      const r = await rows(`SELECT published_at, attempts, last_error FROM ${SCHEMA}.outbox WHERE id = $1::uuid`, event.id);
      return r[0]?.published_at ? r : undefined;
    });
    expect(row.attempts).toBe(0);
    expect((await rows(`SELECT 1 FROM ${SCHEMA}.processed_message WHERE message_id = $1::uuid`, event.id)).length).toBe(1);
  });

  it('does not publish rows of a rolled-back transaction', async () => {
    const event = held();
    await expect(
      db.$transaction(async (tx) => {
        await outbox.add(tx, event);
        throw new Error('rollback');
      }),
    ).rejects.toThrow('rollback');
    await new Promise((r) => setTimeout(r, 400));
    expect(handled.find((h) => h.id === event.id)).toBeUndefined();
    expect((await rows(`SELECT 1 FROM ${SCHEMA}.outbox WHERE id = $1::uuid`, event.id)).length).toBe(0);
  });

  it('absorbs a duplicate delivery of the same message (handler once)', async () => {
    const event = held();
    const body = JSON.stringify(event);
    for (let i = 0; i < 3; i++) {
      await publishConfirm(amqp.publisher, EVENTS_EXCHANGE, event.type, body, {messageId: event.id});
    }
    await waitFor(() => handled.find((h) => h.id === event.id));
    await new Promise((r) => setTimeout(r, 500));
    expect(handled.filter((h) => h.id === event.id)).toHaveLength(1);
    expect((await rows(`SELECT count(*)::int AS n FROM ${SCHEMA}.handled WHERE event_id = $1::uuid`, event.id))[0].n).toBe(1);
  });

  it('retries a failing handler with the retry queue and then succeeds', async () => {
    const event = held();
    invocations = 0;
    failuresLeft = 2;
    await publishConfirm(amqp.publisher, EVENTS_EXCHANGE, event.type, JSON.stringify(event), {messageId: event.id});
    await waitFor(() => handled.find((h) => h.id === event.id), 20000);
    expect(invocations).toBe(3); // 2 failures + the successful 3rd delivery
    expect(handled.filter((h) => h.id === event.id)).toHaveLength(1);
  });

  it('dead-letters after 3 retries (4 deliveries) into payment.events.dlq', async () => {
    const event = held();
    invocations = 0;
    alwaysFail = true;
    await publishConfirm(amqp.publisher, EVENTS_EXCHANGE, event.type, JSON.stringify(event), {messageId: event.id});
    await waitFor(async () => (await queueMessages('payment.events.dlq')) >= 1, 20000);
    alwaysFail = false;
    expect(invocations).toBe(4);
    expect(handled.find((h) => h.id === event.id)).toBeUndefined();
    expect((await rows(`SELECT 1 FROM ${SCHEMA}.processed_message WHERE message_id = $1::uuid`, event.id)).length).toBe(0);
  });

  it('sends an invalid envelope straight to the DLQ without calling the handler', async () => {
    const before = await queueMessages('payment.events.dlq');
    invocations = 0;
    await publishConfirm(amqp.publisher, EVENTS_EXCHANGE, 'reservation.held', '{"not":"an envelope"}');
    await waitFor(async () => (await queueMessages('payment.events.dlq')) > before, 10000);
    expect(invocations).toBe(0);
  });

  it('keeps publishing after a broker hiccup: unpublished rows are picked up later', async () => {
    const event = held();
    await relay.stop();
    await db.$transaction((tx) => outbox.add(tx, event));
    expect((await rows(`SELECT published_at FROM ${SCHEMA}.outbox WHERE id = $1::uuid`, event.id))[0].published_at).toBeNull();
    relay.start();
    await waitFor(() => handled.find((h) => h.id === event.id));
  });
});
