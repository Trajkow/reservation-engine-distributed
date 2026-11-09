import 'reflect-metadata';
import {randomUUID} from 'node:crypto';
import {resolve} from 'node:path';
import type {INestApplication} from '@nestjs/common';
import {NestFactory} from '@nestjs/core';
import {grpcServerOptions, toTimestamp, type reservation} from '@rd/proto';
import {
  AppError,
  createGrpcClient,
  startFakeGrpcServer,
  type FakeGrpcServer,
  type GrpcClient,
} from '@rd/service-kit';
import {createTestVhost, type TestVhost} from '@rd/service-kit/testing';
import {DateTime} from 'luxon';
import pg from 'pg';
import {AppModule} from '../src/app.module.js';
import {PrismaService} from '../src/prisma.js';
import {TEST_ENV} from './test-env.js';

// ---- fake catalog (the only service reservation calls)

export type FakeService = {
  id: string;
  title: string;
  price: string;
  currency: 'EUR' | 'MKD';
  duration: number;
  bufferMinutes: number;
  paymentMode: 'FREE' | 'PAY_ON_SITE' | 'PAY_UPFRONT';
  archived?: boolean;
};

export type FakeProvider = {
  id: string;
  slug: string;
  name: string;
  timeZone: string;
  cancellationCutoffMinutes: number;
  minNoticeMinutes: number;
  maxAdvanceDays: number;
  pendingHoldMinutes: number;
  autoConfirm: boolean;
  schedule: {dayOfWeek: number; start: string; end: string}[];
  exceptions: {startAt: Date; endAt: Date}[];
  fee: {id: string; amount: string} | null;
  services: Map<string, FakeService>;
};

export class FakeCatalog {
  readonly providers = new Map<string, FakeProvider>();
  server!: FakeGrpcServer;

  async start() {
    this.server = await startFakeGrpcServer('catalog', 'CatalogService', {
      getBookingContext: (req: {providerId: string; serviceIds: string[]}) => {
        const p = this.providers.get(req.providerId);
        if (!p) throw new AppError('NOT_FOUND', 'Provider not found');
        const ids = [...new Set(req.serviceIds)];
        if (ids.length < 1 || ids.length > 5) throw new AppError('SERVICE_NOT_BOOKABLE', 'A reservation needs between 1 and 5 distinct services');
        const services = ids.map((id) => p.services.get(id));
        if (services.some((s) => !s || s.archived)) {
          throw new AppError('SERVICE_NOT_BOOKABLE', 'One or more services are unknown, archived or not bookable');
        }
        if (new Set(services.map((s) => s!.currency)).size > 1) {
          throw new AppError('MIXED_CURRENCY', 'All services in a reservation must use the same currency');
        }
        return {
          provider: {
            id: p.id,
            slug: p.slug,
            name: p.name,
            timeZone: p.timeZone,
            cancellationCutoffMinutes: p.cancellationCutoffMinutes,
            minNoticeMinutes: p.minNoticeMinutes,
            maxAdvanceDays: p.maxAdvanceDays,
            pendingHoldMinutes: p.pendingHoldMinutes,
            autoConfirm: p.autoConfirm,
          },
          services: services.map((s) => ({
            id: s!.id,
            title: s!.title,
            price: s!.price,
            currency: s!.currency,
            duration: s!.duration,
            bufferMinutes: s!.bufferMinutes,
            paymentMode: s!.paymentMode,
          })),
          schedule: p.schedule,
          exceptions: p.exceptions
            .filter((e) => e.endAt.getTime() > Date.now())
            .map((e) => ({startAt: toTimestamp(e.startAt), endAt: toTimestamp(e.endAt)})),
          fee: p.fee ?? undefined,
        };
      },
      getProvider: (req: {providerId: string}) => {
        const p = this.providers.get(req.providerId);
        if (!p) throw new AppError('NOT_FOUND', 'Provider not found');
        return {
          id: p.id,
          displayName: p.name,
          settings: {
            slug: p.slug,
            timeZone: p.timeZone,
            cancellationCutoffMinutes: p.cancellationCutoffMinutes,
            minNoticeMinutes: p.minNoticeMinutes,
            maxAdvanceDays: p.maxAdvanceDays,
            pendingHoldMinutes: p.pendingHoldMinutes,
            autoConfirm: p.autoConfirm,
          },
        };
      },
    });
    return this;
  }

  addProvider(over: Partial<Omit<FakeProvider, 'services'>> = {}): FakeProvider {
    const id = over.id ?? `prov_${randomUUID()}`;
    const p: FakeProvider = {
      id,
      slug: `slug-${id.slice(5, 13)}`,
      name: `Provider ${id.slice(5, 9)}`,
      timeZone: 'UTC',
      cancellationCutoffMinutes: 0,
      minNoticeMinutes: 0,
      maxAdvanceDays: 90,
      pendingHoldMinutes: 15,
      autoConfirm: true,
      schedule: [{dayOfWeek: 1, start: '09:00', end: '12:00'}], // Mondays 09:00-12:00
      exceptions: [],
      fee: {id: `fee_${randomUUID()}`, amount: '0.00'},
      ...over,
      services: new Map(),
    };
    this.providers.set(id, p);
    return p;
  }

  addService(p: FakeProvider, over: Partial<FakeService> = {}): FakeService {
    const s: FakeService = {
      id: randomUUID(),
      title: 'Cut',
      price: '20.50',
      currency: 'EUR',
      duration: 60,
      bufferMinutes: 0,
      paymentMode: 'FREE',
      ...over,
    };
    p.services.set(s.id, s);
    return s;
  }

  stop() {
    return this.server.stop();
  }
}

// ---- harness: real app (HTTP + gRPC) on free ports, fake catalog, throwaway RabbitMQ vhost, real reservation_test DB

export type Api = Omit<GrpcClient<reservation.ReservationServiceClient>, 'close'>;
export type Actor = {id: string; role: 'PROVIDER' | 'CONSUMER' | 'ADMIN'};

export type Harness = {
  app: INestApplication;
  prisma: PrismaService;
  catalog: FakeCatalog;
  vhost: TestVhost;
  /** Owner connection: sees every tenant (owner policy), for seeding and inspecting rows. */
  admin: pg.Client;
  grpcUrl: string;
  /** gRPC client acting as `actor` (metadata x-actor-*), optionally with `x-tenant-id`. */
  as(actor?: Actor, tenantId?: string): Api;
  stop(): Promise<void>;
};

export const consumer = (): Actor => ({id: `cons_${randomUUID()}`, role: 'CONSUMER'});
export const providerActor = (p: {id: string}): Actor => ({id: p.id, role: 'PROVIDER'});

export async function startHarness(opts: {vhost?: string} = {}): Promise<Harness> {
  const catalog = await new FakeCatalog().start();
  process.env.CATALOG_GRPC_URL = catalog.server.url;
  const vhost = await createTestVhost(opts.vhost ?? '/test-reservation', {
    definitionsPath: resolve(import.meta.dirname, '../../../infra/rabbitmq/definitions.json'),
  });
  process.env.RABBITMQ_URL = vhost.amqpUrl;

  const probe = await startFakeGrpcServer('catalog', 'CatalogService', {}); // grab a free port
  const grpcUrl = probe.url;
  await probe.stop();

  // abortOnError: false -> a boot error fails the test instead of aborting the vitest worker
  const app = await NestFactory.create(AppModule, {logger: false, abortOnError: false});
  app.connectMicroservice(grpcServerOptions('reservation', grpcUrl), {inheritAppConfig: true});
  await app.startAllMicroservices();
  await app.listen(0, '127.0.0.1');

  const admin = new pg.Client({connectionString: TEST_ENV.MIGRATE_DATABASE_URL});
  await admin.connect();
  const client = createGrpcClient<reservation.ReservationServiceClient>('reservation', grpcUrl);

  return {
    app,
    prisma: app.get(PrismaService),
    catalog,
    vhost,
    admin,
    grpcUrl,
    as(actor, tenantId) {
      return new Proxy({} as Api, {
        get:
          (_t, method: string) =>
          (req: unknown, extra: Record<string, unknown> = {}) =>
            (client as any)[method](req, {actor, tenantId, timeoutMs: 10_000, ...extra}),
      });
    },
    async stop() {
      client.close();
      await app.close();
      await admin.end();
      await catalog.stop();
      await vhost.drop();
    },
  };
}

// ---- time helpers

/** The next Monday at least 3 days away, as a local date in `zone`. */
export function nextMonday(zone = 'UTC'): string {
  let d = DateTime.now().setZone(zone).plus({days: 3}).startOf('day');
  while (d.weekday !== 1) d = d.plus({days: 1});
  return d.toISODate()!;
}

export const dayAt = (day: string, hhmm: string) => new Date(`${day}T${hhmm}:00Z`);

/** Catches a rejected promise and returns the AppError (to assert code / status). */
export async function failure(p: Promise<unknown>): Promise<AppError> {
  try {
    await p;
  } catch (err) {
    if (err instanceof AppError) return err;
    throw err;
  }
  throw new Error('expected the call to fail');
}

/** Wait until `fn` returns a truthy value (broker round trips). */
export async function eventually<T>(fn: () => Promise<T | undefined | false>, ms = 8000): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > end) throw new Error('eventually: timed out');
    await new Promise((r) => setTimeout(r, 100));
  }
}
