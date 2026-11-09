import {randomUUID} from 'node:crypto';
import {Test} from '@nestjs/testing';
import {makeEvent, NO_TENANT, RoutingKey, type DomainEvent} from '@rd/contracts';
import {createMessageHandler} from '@rd/service-kit';
import {fakeChannel, fakeMessage, type FakeChannel} from '@rd/service-kit/testing';
import pg from 'pg';
import {afterAll, beforeAll, beforeEach, describe, expect, it} from 'vitest';
import {loadConfig} from '../src/config.js';
import {NotificationsService} from '../src/notifications/notifications.service.js';
import {PrismaModule, PrismaService, type Tx} from '../src/prisma.js';
import {CONFIG} from '../src/tokens.js';
import {ADMIN_DB_URL} from './test-env.js';

// Drives the real handlers through the real consumer wrapper (idempotency, ignore rules) on `notification_test`,
// with a fake broker channel: the shared default vhost (and the running service's queue) is never touched.
const P = 'prov-1';
const R = 'res-1';
const C = 'cons-1';
const later = new Date(Date.now() + 600_000).toISOString();
const correlationId = randomUUID();

const events: Record<string, DomainEvent> = {
  held: makeEvent(
    RoutingKey.ReservationHeld,
    {reservationId: R, providerId: P, consumerId: C, amount: '20.00', currency: 'EUR', feeId: randomUUID(), feeAmount: '1.00', startAt: later, expiresAt: later},
    {correlationId, tenantId: P},
  ),
  confirmed: makeEvent(
    RoutingKey.ReservationConfirmed,
    {reservationId: R, providerId: P, consumerId: C, startAt: later, endAt: later, paymentMode: 'PAY_UPFRONT'},
    {correlationId, tenantId: P},
  ),
  expired: makeEvent(RoutingKey.ReservationExpired, {reservationId: R, providerId: P}, {correlationId, tenantId: P}),
  cancelled: makeEvent(
    RoutingKey.ReservationCancelled,
    {reservationId: R, providerId: P, consumerId: C, cancelledBy: 'SYSTEM', paymentMode: 'PAY_UPFRONT'},
    {correlationId, tenantId: P},
  ),
  succeeded: makeEvent(RoutingKey.PaymentSucceeded, {paymentId: 'pay-1', reservationId: R, amount: '20.00', currency: 'EUR'}, {correlationId, tenantId: P}),
  refunded: makeEvent(
    RoutingKey.PaymentRefunded,
    {paymentId: 'pay-1', reservationId: R, amount: '20.00', currency: 'EUR', reason: 'LATE_PAYMENT'},
    {correlationId, tenantId: P},
  ),
  onboarded: makeEvent(RoutingKey.AccountOnboarded, {userId: 'u-1', role: 'PROVIDER', name: 'Ana', email: 'ana@example.com'}, {correlationId, tenantId: NO_TENANT}),
};
const ignored: DomainEvent[] = [
  makeEvent(RoutingKey.PaymentFailed, {paymentId: 'pay-1', reservationId: R, reason: 'DECLINED'}, {correlationId, tenantId: P}),
  makeEvent(RoutingKey.PaymentRefundRequested, {reservationId: R, paymentId: 'pay-1', reason: 'LATE_PAYMENT'}, {correlationId, tenantId: P}),
];

describe('notification consumer', () => {
  let prisma: PrismaService;
  let service: NotificationsService;
  let channel: FakeChannel;
  let handle: ReturnType<typeof createMessageHandler<Tx>>;

  beforeAll(async () => {
    const mod = await Test.createTestingModule({
      imports: [PrismaModule],
      providers: [{provide: CONFIG, useFactory: loadConfig}, NotificationsService],
    }).compile();
    await mod.init();
    prisma = mod.get(PrismaService);
    service = mod.get(NotificationsService);
  });
  afterAll(() => prisma.$disconnect());

  beforeEach(async () => {
    const admin = new pg.Client({connectionString: ADMIN_DB_URL});
    await admin.connect();
    await admin.query('TRUNCATE notification.notification, notification.processed_message');
    await admin.end();
    channel = fakeChannel();
    handle = createMessageHandler<Tx>(
      {service: 'notification', schema: 'notification', prisma, handlers: service.handlers()},
      channel,
    );
  });

  it.each(Object.entries(events))('%s produces exactly one notification row', async (_name, event) => {
    expect(await handle(fakeMessage(event))).toBe('processed');
    const rows = await prisma.notification.findMany();
    expect(rows).toHaveLength(1);
    expect(rows[0]?.type).toBe(event.type);
    expect(rows[0]?.body.length).toBeGreaterThan(10);
    expect(rows[0]?.recipientHint).toMatch(/^(consumer|provider|payment|user):/);
    expect(channel.acked).toHaveLength(1);
  });

  it('keeps ids only: no email or name in any row', async () => {
    await handle(fakeMessage(events['onboarded']));
    const [row] = await prisma.notification.findMany();
    expect(JSON.stringify(row)).not.toMatch(/ana@example\.com|Ana/);
  });

  it('a duplicate delivery of the same event id produces one row', async () => {
    const event = events['succeeded']!;
    expect(await handle(fakeMessage(event))).toBe('processed');
    expect(await handle(fakeMessage(event))).toBe('duplicate');
    expect(await prisma.notification.count()).toBe(1);
    expect(channel.acked).toHaveLength(2);
  });

  it('ignores event types it has no notification for (acked, no row)', async () => {
    for (const event of ignored) await handle(fakeMessage(event));
    expect(await prisma.notification.count()).toBe(0);
    expect(channel.acked).toHaveLength(ignored.length);
  });

  it('an invalid envelope is dead-lettered', async () => {
    await handle(fakeMessage('{"nope":true}'));
    expect(channel.nacked).toHaveLength(1);
    expect(channel.nacked[0]?.requeue).toBe(false);
  });
});
