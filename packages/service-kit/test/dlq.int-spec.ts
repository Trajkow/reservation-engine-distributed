import {execFile} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {join} from 'node:path';
import {promisify} from 'node:util';
import {makeEvent, RoutingKey} from '@rd/contracts';
import pg from 'pg';
import {afterAll, beforeAll, describe, expect, it} from 'vitest';
import {
  connectAmqp,
  mgmt,
  Outbox,
  OutboxRelay,
  outboxSql,
  startConsumer,
  type Amqp,
  type KitLogger,
  type RunningConsumer,
} from '../src/index.js';
import {createPgClient, createTestVhost, resetSchema, type PgClient, type TestVhost} from '../src/testing.js';

// Poison message end to end on the real topology (default backoff 1 s, 5 s, 25 s): the handler throws for a crafted
// payload until a "feature flag" (env var) is set, the message lands in payment.events.dlq after 4 deliveries, and
// `scripts/dlq.sh replay` brings it back so it succeeds exactly once. Needs `pnpm infra:up`; takes about 35 s.
const OWNER_URL = 'postgresql://reservation_owner:reservation_owner@127.0.0.1:5433/reservation_test';
const APP_URL = 'postgresql://reservation_app:reservation_app@127.0.0.1:5433/reservation_test';
const SCHEMA = 'dlq_test';
const DEFINITIONS = join(import.meta.dirname, '../../../infra/rabbitmq/definitions.json');
const DLQ_SH = join(import.meta.dirname, '../../../scripts/dlq.sh');
const run = promisify(execFile);

let vhost: TestVhost;
let amqp: Amqp;
let db: PgClient;
let relay: OutboxRelay;
let consumer: RunningConsumer;
const outbox = new Outbox(SCHEMA);
const logs: {level: string; obj: Record<string, unknown>; msg?: string}[] = [];
const logger: KitLogger = {
  debug() {},
  info: (obj, msg) => logs.push({level: 'info', obj: obj as Record<string, unknown>, msg}),
  warn: (obj, msg) => logs.push({level: 'warn', obj: obj as Record<string, unknown>, msg}),
  error: (obj, msg) => logs.push({level: 'error', obj: obj as Record<string, unknown>, msg}),
};

const deliveries: number[] = [];
const handled: string[] = [];
let fixed = false; // the "feature flag env"

const POISON_FEE = 'poison';

async function waitFor<T>(fn: () => Promise<T | undefined | false> | T | undefined | false, ms = 15000): Promise<T> {
  const start = Date.now();
  for (;;) {
    const v = await fn();
    if (v) return v as T;
    if (Date.now() - start > ms) throw new Error('waitFor timed out');
    await new Promise((r) => setTimeout(r, 100));
  }
}

async function dlqDepth(): Promise<number> {
  const res = await mgmt('http://127.0.0.1:15672', 'GET', `/queues/${encodeURIComponent(vhost.vhost)}/payment.events.dlq`);
  return ((await res.json()) as {messages: number}).messages;
}

const dlq = (...args: string[]) =>
  run(DLQ_SH, args, {env: {...process.env, RABBITMQ_VHOST: vhost.vhost}}).then((r) => r.stdout);

beforeAll(async () => {
  vhost = await createTestVhost('/test-dlq', {definitionsPath: DEFINITIONS});
  await resetSchema(OWNER_URL, SCHEMA);
  const owner = new pg.Client({connectionString: OWNER_URL});
  await owner.connect();
  await owner.query(outboxSql({schema: SCHEMA, appRole: 'reservation_app'}));
  await owner.query(`GRANT USAGE ON SCHEMA ${SCHEMA} TO reservation_app`);
  await owner.end();
  db = createPgClient(APP_URL);
  amqp = connectAmqp(vhost.amqpUrl, {name: 'dlq-test'});
  relay = new OutboxRelay({prisma: db, schema: SCHEMA, publisher: amqp.publisher, pollMs: 100});
  relay.start();
  consumer = startConsumer({
    amqp,
    service: 'payment',
    schema: SCHEMA,
    prisma: db,
    logger,
    handlers: {
      'reservation.held': async (event) => {
        if (event.payload.feeId === POISON_FEE) {
          deliveries.push(Date.now());
          if (!fixed) throw new Error('cannot handle this payload');
        }
        handled.push(event.id);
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

describe('poison message -> retries with backoff -> DLQ -> replay', () => {
  const poison = makeEvent(
    RoutingKey.ReservationHeld,
    {
      reservationId: randomUUID(),
      providerId: 'prov-1',
      consumerId: 'cons-1',
      amount: '10.00',
      currency: 'EUR',
      feeId: POISON_FEE,
      feeAmount: '0.00',
      startAt: '2026-12-12T10:00:00.000Z',
      expiresAt: '2026-12-10T09:15:00.000Z',
    },
    {correlationId: randomUUID(), tenantId: 'prov-1'},
  );

  it('is delivered 4 times (1 s, 5 s, 25 s backoff), then sits in payment.events.dlq with a log line carrying the correlation id', async () => {
    await db.$transaction((tx) => outbox.add(tx, poison));
    await waitFor(async () => (await dlqDepth()) === 1, 45000);

    expect(deliveries).toHaveLength(4);
    const gaps = deliveries.slice(1).map((t, i) => t - deliveries[i]);
    expect(gaps[0]).toBeGreaterThanOrEqual(900);
    expect(gaps[0]).toBeLessThan(4000);
    expect(gaps[1]).toBeGreaterThanOrEqual(4900);
    expect(gaps[1]).toBeLessThan(9000);
    expect(gaps[2]).toBeGreaterThanOrEqual(24_900);
    expect(gaps[2]).toBeLessThan(30_000);

    const retries = logs.filter((l) => l.msg === 'handler failed, retrying');
    expect(retries.map((l) => l.obj.attempt)).toEqual([1, 2, 3]);
    const dead = logs.find((l) => l.level === 'error' && /dead-lettering/.test(l.msg ?? ''));
    expect(dead?.obj).toMatchObject({correlationId: poison.correlationId, messageId: expect.any(String)});
    expect(consumer.stats()).toMatchObject({retried: 3, dead: 1, handled: 0});

    const listing = await dlq('list', 'payment');
    expect(listing).toContain('1 message(s)');
    expect(listing).toContain(poison.id);
    expect(listing).toContain(poison.correlationId);
    expect(listing).toContain('reservation.held');
  }, 60000);

  it('replay after the fix succeeds once and empties the DLQ; a second replay does nothing', async () => {
    fixed = true; // "the feature flag is switched on"
    const out = await dlq('replay', 'payment', poison.id);
    expect(out).toContain(`replayed ${poison.id}`);
    await waitFor(() => handled.includes(poison.id));
    await waitFor(async () => (await dlqDepth()) === 0);
    expect(handled.filter((id) => id === poison.id)).toHaveLength(1);
    expect(deliveries).toHaveLength(5); // x-attempt was reset: it ran the handler once more, no retries
    expect(await dlq('replay', 'payment', '--all')).toContain('is empty');
    expect(await dlq('purge', 'payment')).toContain('purged');
  }, 30000);

  it('replay of an unknown id fails and leaves other messages in the DLQ; purge empties it', async () => {
    fixed = false;
    const other = makeEvent(
      RoutingKey.ReservationHeld,
      {...(poison.payload as object), reservationId: randomUUID(), feeId: POISON_FEE} as typeof poison.payload,
      {correlationId: randomUUID(), tenantId: 'prov-1'},
    );
    // a crafted envelope straight into the DLQ
    await db.$transaction((tx) => outbox.add(tx, other));
    await waitFor(async () => (await dlqDepth()) === 1, 45000);
    await expect(dlq('replay', 'payment', randomUUID())).rejects.toThrow();
    expect(await dlqDepth()).toBe(1);
    await dlq('purge', 'payment');
    await waitFor(async () => (await dlqDepth()) === 0);
  }, 60000);
});
