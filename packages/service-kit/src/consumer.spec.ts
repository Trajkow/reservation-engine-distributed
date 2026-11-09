import { makeEvent, RoutingKey, type DomainEvent } from '@rd/contracts';
import { describe, expect, it, vi } from 'vitest';
import {
  ATTEMPT_HEADER,
  ConsumerStats,
  createMessageHandler,
  currentContext,
  RETRY_EXCHANGE,
  type EventHandlers,
} from './index.js';
import { fakeChannel, fakeDb, fakeMessage } from './testing.js';

const correlationId = '0e2a6a4c-3a43-4f0e-8d57-1d6b4c8a9b10';

const paymentSucceeded = (tenantId = 'prov-1') =>
  makeEvent(
    RoutingKey.PaymentSucceeded,
    {
      paymentId: 'pay-1',
      reservationId: 'res-1',
      amount: '10.00',
      currency: 'EUR',
    },
    { correlationId, tenantId },
  );

function setup(handlers: EventHandlers<any>) {
  const channel = fakeChannel();
  const db = fakeDb();
  const handle = createMessageHandler(
    { service: 'reservation', schema: 'reservation', handlers, prisma: db },
    channel,
  );
  return { channel, db, handle };
}

describe('idempotent consumer', () => {
  it('runs the handler once for the same message delivered twice, acking both', async () => {
    const handler = vi.fn(async () => undefined);
    const { channel, db, handle } = setup({ 'payment.succeeded': handler });
    const event = paymentSucceeded();
    expect(await handle(fakeMessage(event))).toBe('processed');
    expect(await handle(fakeMessage(event, { redelivered: true }))).toBe(
      'duplicate',
    );
    expect(handler).toHaveBeenCalledTimes(1);
    expect(channel.acked).toHaveLength(2);
    expect(channel.nacked).toHaveLength(0);
    expect(db.processed).toEqual(new Set([event.id]));
  });

  it('runs the handler inside TenantTx with the envelope tenantId, with correlation context set', async () => {
    let seen: any;
    const { db, handle } = setup({
      'payment.succeeded': async (event) => {
        seen = {
          tenant: db.statements.find((s) => s.sql.includes('set_config'))
            ?.values,
          ctx: currentContext(),
          event,
        };
      },
    });
    const event = paymentSucceeded('prov-9');
    await handle(fakeMessage(event));
    expect(seen.tenant).toEqual(['prov-9']);
    expect(seen.ctx).toMatchObject({ correlationId, tenantId: 'prov-9' });
    expect((seen.event as DomainEvent).payload).toMatchObject({
      paymentId: 'pay-1',
    });
  });

  it('uses a plain transaction (no set_config) when tenantId is empty (account.onboarded)', async () => {
    const handler = vi.fn(async () => undefined);
    const { db, handle } = setup({ 'account.onboarded': handler });
    const event = makeEvent(
      RoutingKey.AccountOnboarded,
      { userId: 'u1', role: 'CONSUMER', name: 'N', email: 'n@example.com' },
      { correlationId, tenantId: '' },
    );
    expect(await handle(fakeMessage(event))).toBe('processed');
    expect(handler).toHaveBeenCalledTimes(1);
    expect(db.statements.some((s) => s.sql.includes('set_config'))).toBe(false);
    expect(db.statements[0].sql).toMatch(
      /INSERT INTO "reservation"\.processed_message/,
    );
  });

  it('acks and ignores event types without a handler (known and unknown) without recording them', async () => {
    const { channel, db, handle } = setup({
      'payment.succeeded': async () => undefined,
    });
    const known = makeEvent(
      RoutingKey.PaymentRefunded,
      {
        paymentId: 'p',
        reservationId: 'r',
        amount: '1.00',
        currency: 'EUR',
        reason: 'CANCELLED',
      },
      { correlationId, tenantId: 'prov-1' },
    );
    const unknown = {
      ...paymentSucceeded(),
      id: '5b7f3c2e-0d1a-4c55-9a52-0c8a1c3f6a01',
      type: 'payment.exploded',
    };
    expect(await handle(fakeMessage(known))).toBe('ignored');
    expect(await handle(fakeMessage(unknown))).toBe('ignored');
    expect(channel.acked).toHaveLength(2);
    expect(channel.nacked).toHaveLength(0);
    expect(db.processed.size).toBe(0);
  });

  it('does not keep the dedupe row when the handler fails (same transaction)', async () => {
    const { channel, db, handle } = setup({
      'payment.succeeded': async () => {
        throw new Error('db down');
      },
    });
    await handle(fakeMessage(paymentSucceeded()));
    expect(db.processed.size).toBe(0);
    expect(channel.published).toHaveLength(1);
  });
});

describe('retry and dead-letter policy', () => {
  const failing: EventHandlers<any> = {
    'payment.succeeded': async () => {
      throw new Error('handler failed');
    },
  };

  it('republishes to the per-service retry queue with TTL 1 s / 5 s / 25 s and x-attempt + 1, acking the original', async () => {
    const { channel, handle } = setup(failing);
    const event = paymentSucceeded();
    const expirations = ['1000', '5000', '25000'];
    for (let attempt = 0; attempt < 3; attempt++) {
      const msg = fakeMessage(event, {
        headers:
          attempt === 0
            ? {}
            : { [ATTEMPT_HEADER]: attempt, 'x-correlation-id': correlationId },
      });
      expect(await handle(msg)).toBe('retried');
      const published = channel.published[attempt];
      expect(published.exchange).toBe(RETRY_EXCHANGE);
      expect(published.routingKey).toBe('reservation.retry');
      expect(published.options.expiration).toBe(expirations[attempt]);
      expect(published.options.headers?.[ATTEMPT_HEADER]).toBe(attempt + 1);
      expect(published.options.messageId).toBe(event.id);
      expect(published.options.persistent).toBe(true);
      expect(channel.publishedJson(attempt)).toEqual(event);
      expect(channel.acked.at(-1)).toBe(msg);
    }
    expect(channel.nacked).toHaveLength(0);
  });

  it('dead-letters (nack requeue=false) on the 4th failed delivery', async () => {
    const { channel, handle } = setup(failing);
    const msg = fakeMessage(paymentSucceeded(), {
      headers: { [ATTEMPT_HEADER]: 3 },
    });
    expect(await handle(msg)).toBe('dead-lettered');
    expect(channel.nacked).toEqual([{ msg, requeue: false }]);
    expect(channel.acked).toHaveLength(0);
    expect(channel.published).toHaveLength(0);
  });

  it('walks the whole life: 3 retries, then the DLQ', async () => {
    const { channel, handle } = setup(failing);
    const event = paymentSucceeded();
    let headers: Record<string, unknown> = {};
    const outcomes: unknown[] = [];
    for (let delivery = 0; delivery < 4; delivery++) {
      outcomes.push(await handle(fakeMessage(event, { headers })));
      headers = channel.published.at(-1)?.options.headers ?? headers;
    }
    expect(outcomes).toEqual([
      'retried',
      'retried',
      'retried',
      'dead-lettered',
    ]);
  });

  it('requeues if the retry publish itself fails (never loses the message)', async () => {
    const { channel, handle } = setup(failing);
    channel.failNextPublish();
    const msg = fakeMessage(paymentSucceeded());
    await handle(msg);
    expect(channel.nacked).toEqual([{ msg, requeue: true }]);
  });

  it('sends an invalid envelope straight to the DLQ, without retries', async () => {
    const { channel, handle } = setup(failing);
    for (const body of [
      '{not json',
      { id: 'x', type: 'payment.succeeded' },
      Buffer.from(''),
    ]) {
      const msg = fakeMessage(body);
      expect(await handle(msg)).toBe('dead-lettered');
      expect(channel.nacked.at(-1)).toEqual({ msg, requeue: false });
    }
    expect(channel.published).toHaveLength(0);
  });

  it('sends a valid envelope with an invalid payload of a handled type straight to the DLQ', async () => {
    const handler = vi.fn();
    const { channel, handle } = setup({ 'payment.succeeded': handler });
    const bad = { ...paymentSucceeded(), payload: { paymentId: 'p' } };
    const msg = fakeMessage(bad);
    expect(await handle(msg)).toBe('dead-lettered');
    expect(handler).not.toHaveBeenCalled();
    expect(channel.nacked).toEqual([{ msg, requeue: false }]);
  });

  it('ignores a null delivery (consumer cancelled)', async () => {
    const { channel, handle } = setup(failing);
    expect(await handle(null)).toBeUndefined();
    expect(channel.acked).toHaveLength(0);
  });
});

describe('consumer stats', () => {
  it('counts handled, duplicate, retried and dead outcomes and drains per interval', async () => {
    const stats = new ConsumerStats();
    const channel = fakeChannel();
    const handle = createMessageHandler(
      {
        service: 'reservation',
        schema: 'reservation',
        prisma: fakeDb(),
        stats,
        handlers: {
          'payment.succeeded': async () => undefined,
          'payment.failed': async () => {
            throw new Error('x');
          },
        },
      },
      channel,
    );
    const ok = paymentSucceeded();
    await handle(fakeMessage(ok));
    await handle(fakeMessage(ok));
    const bad = makeEvent(
      RoutingKey.PaymentFailed,
      { paymentId: 'p', reservationId: 'r', reason: 'DECLINED' },
      { correlationId, tenantId: 'prov-1' },
    );
    await handle(fakeMessage(bad));
    await handle(fakeMessage(bad, { headers: { [ATTEMPT_HEADER]: 3 } }));
    expect(stats.drain()).toEqual({
      handled: 1,
      duplicate: 1,
      ignored: 0,
      retried: 1,
      dead: 1,
    });
    expect(stats.drain()).toEqual({
      handled: 0,
      duplicate: 0,
      ignored: 0,
      retried: 0,
      dead: 0,
    });
    expect(stats.totals()).toMatchObject({ handled: 1, dead: 1 });
  });
});
