import {createServer, type IncomingMessage, type Server} from 'node:http';
import type {AddressInfo} from 'node:net';
import type {INestApplication} from '@nestjs/common';
import {Test} from '@nestjs/testing';
import {toTimestamp} from '@rd/proto';
import {AppError, startFakeGrpcServer, type FakeGrpcServer, type FakeHandler} from '@rd/service-kit';
import supertest from 'supertest';
import {AppModule} from '../src/app.module.js';
import {CONFIG} from '../src/config.js';
import {configureApp} from '../src/configure-app.js';

export const ORIGIN = 'http://localhost:3001';
export const PROVIDER_ID = '11111111-1111-4111-8111-111111111111';
export const CONSUMER_ID = '22222222-2222-4222-8222-222222222222';
export const NEW_USER_ID = '33333333-3333-4333-8333-333333333333';
export const RES_ID = '44444444-4444-4444-8444-444444444444';
export const SERVICE_ID = '55555555-5555-4555-8555-555555555555';

/** Cookies the fake auth service understands: `session_token=<key>`. */
export const COOKIE = {
  provider: 'better-auth.session_token=provider',
  consumer: 'better-auth.session_token=consumer',
  newUser: 'better-auth.session_token=new',
  other: 'better-auth.session_token=other-consumer',
};

const at = toTimestamp('2030-01-10T09:00:00.000Z');
const endAt = toTimestamp('2030-01-10T10:00:00.000Z');

export const reservationMsg = (over: Record<string, unknown> = {}) => ({
  id: RES_ID,
  providerSlug: 'mila',
  status: 'PENDING',
  startAt: at,
  endAt,
  expiresAt: toTimestamp('2030-01-10T08:00:00.000Z'),
  price: '15.00',
  currency: 'EUR',
  services: [{id: SERVICE_ID, title: 'Cut'}],
  providerId: PROVIDER_ID,
  consumerId: CONSUMER_ID,
  paymentMode: 'FREE',
  feeAmount: '0.00',
  ...over,
});

export const serviceMsg = (over: Record<string, unknown> = {}) => ({
  id: SERVICE_ID,
  title: 'Cut',
  price: '15.00',
  currency: 'EUR',
  duration: 60,
  bufferMinutes: 10,
  paymentMode: 'FREE',
  ...over,
});

export const settingsMsg = (over: Record<string, unknown> = {}) => ({
  slug: 'mila',
  bio: 'Hi',
  timeZone: 'Europe/Skopje',
  cancellationCutoffMinutes: 60,
  minNoticeMinutes: 30,
  maxAdvanceDays: 90,
  pendingHoldMinutes: 15,
  autoConfirm: false,
  ...over,
});

const sessions: Record<string, Record<string, unknown>> = {
  provider: {userId: PROVIDER_ID, name: 'Mila', email: 'mila@x.test', role: 'PROVIDER', providerId: PROVIDER_ID},
  consumer: {userId: CONSUMER_ID, name: 'Ana', email: 'ana@x.test', role: 'CONSUMER', consumerId: CONSUMER_ID},
  'other-consumer': {userId: 'other', name: 'Bo', email: 'bo@x.test', role: 'CONSUMER', consumerId: 'other'},
  new: {userId: NEW_USER_ID, name: 'New', email: 'new@x.test'},
};

export type Fakes = {
  auth: FakeGrpcServer;
  catalog: FakeGrpcServer;
  reservation: FakeGrpcServer;
  payment: FakeGrpcServer;
  /** Requests the fake Better Auth HTTP server received. */
  authHttp: {method: string; url: string; headers: IncomingMessage['headers']; body: string}[];
  stop(): Promise<void>;
};

export type Handlers = {
  auth?: Record<string, FakeHandler>;
  catalog?: Record<string, FakeHandler>;
  reservation?: Record<string, FakeHandler>;
  payment?: Record<string, FakeHandler>;
};

export async function startFakes(h: Handlers = {}): Promise<Fakes & {authHttpUrl: string}> {
  const auth = await startFakeGrpcServer('auth', 'AuthService', {
    validateSession: (req: {cookieHeader: string}) => {
      const token = /session_token=([^;]+)/.exec(req.cookieHeader)?.[1];
      const s = token ? sessions[token] : undefined;
      if (!s) throw new AppError('UNAUTHENTICATED', 'invalid session');
      return s;
    },
    ...h.auth,
  });
  const catalog = await startFakeGrpcServer('catalog', 'CatalogService', {
    getProviderBySlug: (req: {slug: string}) => {
      if (req.slug !== 'mila') throw new AppError('NOT_FOUND', 'Provider not found');
      return {id: PROVIDER_ID, displayName: 'Mila', settings: settingsMsg()};
    },
    ...h.catalog,
  });
  const reservation = await startFakeGrpcServer('reservation', 'ReservationService', {...h.reservation});
  const payment = await startFakeGrpcServer('payment', 'PaymentService', {...h.payment});

  const authHttp: Fakes['authHttp'] = [];
  const server: Server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      authHttp.push({method: req.method!, url: req.url!, headers: req.headers, body: Buffer.concat(chunks).toString()});
      if (req.url!.startsWith('/api/auth/sign-in')) {
        res.setHeader('Set-Cookie', ['better-auth.session_token=consumer; Path=/; HttpOnly; SameSite=Lax', 'other=1; Path=/']);
        res.setHeader('Content-Type', 'application/json');
        res.end('{"ok":true}');
      } else if (req.url!.startsWith('/api/auth/limited')) {
        res.statusCode = 429;
        res.setHeader('X-Retry-After', '30');
        res.setHeader('Content-Type', 'application/json');
        res.end('{"message":"Too many requests"}');
      } else {
        res.setHeader('Content-Type', 'application/json');
        res.end('{"ok":true}');
      }
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const authHttpUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  return {
    auth,
    catalog,
    reservation,
    payment,
    authHttp,
    authHttpUrl,
    stop: async () => {
      await Promise.all([auth.stop(), catalog.stop(), reservation.stop(), payment.stop()]);
      await new Promise<void>((r) => server.close(() => r()));
    },
  };
}

export type TestApp = {
  app: INestApplication;
  http: ReturnType<typeof supertest>;
  server: ReturnType<INestApplication['getHttpServer']>;
  fakes: Fakes & {authHttpUrl: string};
};

/** Boots the real gateway (same wiring as main.ts) against fake services. `env` overrides the config. */
export async function createTestApp(handlers: Handlers = {}, env: Record<string, string> = {}): Promise<TestApp> {
  const fakes = await startFakes(handlers);
  const saved: Record<string, string | undefined> = {};
  const vars: Record<string, string> = {
    NODE_ENV: 'test',
    LOG_LEVEL: 'silent',
    HTTP_PORT: '3000',
    AUTH_GRPC_URL: fakes.auth.url,
    CATALOG_GRPC_URL: fakes.catalog.url,
    RESERVATION_GRPC_URL: fakes.reservation.url,
    PAYMENT_GRPC_URL: fakes.payment.url,
    AUTH_HTTP_URL: fakes.authHttpUrl,
    FRONTEND_ORIGIN: ORIGIN,
    RATE_LIMIT_ENABLED: 'false',
    ...env,
  };
  for (const [k, v] of Object.entries(vars)) {
    saved[k] = process.env[k];
    process.env[k] = v;
  }
  const moduleRef = await Test.createTestingModule({imports: [AppModule]}).compile();
  const app = moduleRef.createNestApplication({bodyParser: false, logger: false});
  configureApp(app, app.get(CONFIG));
  await app.listen(0);
  for (const [k, v] of Object.entries(saved)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  const server = app.getHttpServer();
  return {app, http: supertest(server), server, fakes};
}

export async function closeTestApp(t: TestApp) {
  await t.app.close();
  await t.fakes.stop();
}
