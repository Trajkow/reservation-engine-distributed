import type {INestApplication} from '@nestjs/common';
import {NestFactory} from '@nestjs/core';
import {mgmt} from '@rd/service-kit';
import {afterAll, beforeAll, describe, expect, it} from 'vitest';
import {AppModule} from '../src/app.module.js';
import {ReservationSweeper, SWEEP_LOCK_KEY} from '../src/sweeper.js';
import {consumer, eventually, startHarness, type Harness} from './harness.js';
import {dbRow, outboxFor, seedReservation, setupProvider} from './helpers.js';

// Two reservation replicas (two Nest apps, same database and broker vhost) next to the harness app (a third relay).
// Both replicas have the sweeper ON; the harness app does not sweep.
let h: Harness;
const replicas: INestApplication[] = [];

beforeAll(async () => {
  h = await startHarness({vhost: '/test-reservation-replicas'});
  process.env.SWEEPER_ENABLED = 'true';
  try {
    for (let i = 0; i < 2; i++) {
      const app = await NestFactory.create(AppModule, {logger: false, abortOnError: false});
      await app.listen(0, '127.0.0.1');
      replicas.push(app);
    }
  } finally {
    process.env.SWEEPER_ENABLED = 'false';
  }
});

afterAll(async () => {
  for (const app of replicas) await app.close();
  await h.stop();
});

const sweepers = () => replicas.map((a) => a.get(ReservationSweeper));
/** How many messages in `queue` are reservation.expired events of `ids` (peek through the management API, requeued). */
async function messagesFor(queue: string, ids: string[]): Promise<number> {
  const res = await mgmt('http://127.0.0.1:15672', 'POST', `/queues/${encodeURIComponent(h.vhost.vhost)}/${queue}/get`, {
    count: 1000,
    ackmode: 'ack_requeue_true',
    encoding: 'auto',
  });
  const msgs = (await res.json()) as {payload: string}[];
  return msgs.filter((m) => ids.includes(JSON.parse(m.payload).payload?.reservationId)).length;
}

async function seedDueHolds(n: number) {
  const s = setupProvider(h, {autoConfirm: false});
  const c = consumer();
  const base = s.at('00:00').getTime();
  const ids: string[] = [];
  for (let i = 0; i < n; i++) {
    const start = new Date(base + i * 3_600_000);
    ids.push(await seedReservation(h, s, c, {status: 'PENDING', start, end: new Date(start.getTime() + 3_600_000), expiresAt: new Date(Date.now() - 60_000)}));
  }
  return ids;
}

describe('two reservation replicas', () => {
  it('many due holds, both replicas tick at once: each reservation expires exactly once, one reservation.expired each, each event reaches the broker once', async () => {
    const ids = await seedDueHolds(40);

    const results = await Promise.all([...sweepers().map((s) => s.scheduledSweep()), ...sweepers().map((s) => s.scheduledSweep())]);
    const swept = results.filter((r) => r !== 'skipped') as {expired: number}[];
    expect(swept.length).toBeGreaterThanOrEqual(1);

    for (const id of ids) {
      expect((await dbRow(h, id)).status).toBe('EXPIRED');
      expect((await outboxFor(h, id)).map((e) => e.type)).toEqual(['reservation.expired']);
    }
    // three outbox relays (two replicas + the harness app) compete for the rows: SKIP LOCKED publishes each once
    const unpublished = await eventually(async () => {
      const r = await h.admin.query(
        `SELECT count(*)::int AS n FROM reservation.outbox WHERE routing_key = 'reservation.expired' AND published_at IS NULL AND payload->'payload'->>'reservationId' = ANY($1)`,
        [ids],
      );
      return r.rows[0].n === 0 ? true : undefined;
    });
    expect(unpublished).toBe(true);
    const delivered = await eventually(async () => {
      const n = await messagesFor('payment.events', ids);
      return n >= ids.length ? n : undefined;
    }, 20_000);
    await new Promise((r) => setTimeout(r, 1500)); // a duplicate publish would show up by now
    expect(await messagesFor('payment.events', ids)).toBe(delivered);
    expect(delivered).toBe(ids.length); // exactly once per event, not once per relay
  });

  it('a replica that cannot get the advisory lock skips the tick; after release exactly one pass does the work', async () => {
    const ids = await seedDueHolds(3);
    await h.admin.query('SELECT pg_advisory_lock($1)', [SWEEP_LOCK_KEY]); // "another replica is sweeping"
    try {
      expect(await Promise.all(sweepers().map((s) => s.scheduledSweep()))).toEqual(['skipped', 'skipped']);
      for (const id of ids) expect((await dbRow(h, id)).status).toBe('PENDING');
    } finally {
      await h.admin.query('SELECT pg_advisory_unlock($1)', [SWEEP_LOCK_KEY]);
    }
    await Promise.all(sweepers().map((s) => s.scheduledSweep()));
    for (const id of ids) {
      expect((await dbRow(h, id)).status).toBe('EXPIRED');
      expect(await outboxFor(h, id)).toHaveLength(1);
    }
  });

  it('/health reports outbox lag and count', async () => {
    const url = (await replicas[0].getUrl()).replace('[::1]', '127.0.0.1');
    const body = (await (await fetch(`${url}/health`)).json()) as {status: string; details: {outbox: {pending: number; oldestAgeSeconds: number; status: string}}};
    expect(body.status).toBe('ok');
    expect(body.details.outbox).toMatchObject({pending: expect.any(Number), oldestAgeSeconds: expect.any(Number), status: expect.stringMatching(/^(ok|lagging)$/)});
  });

  it('the lock is transaction scoped: it is free again after a pass (no leaked locks)', async () => {
    await sweepers()[0].scheduledSweep();
    const r = await h.admin.query('SELECT pg_try_advisory_lock($1) AS ok', [SWEEP_LOCK_KEY]);
    expect(r.rows[0].ok).toBe(true);
    await h.admin.query('SELECT pg_advisory_unlock($1)', [SWEEP_LOCK_KEY]);
  });
});
