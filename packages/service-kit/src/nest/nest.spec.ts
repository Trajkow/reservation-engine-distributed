import 'reflect-metadata';
import {Module, type INestApplication} from '@nestjs/common';
import {NestFactory} from '@nestjs/core';
import {GrpcMethod} from '@nestjs/microservices';
import {catalog, grpcServerOptions, health} from '@rd/proto';
import {afterAll, beforeAll, describe, expect, it} from 'vitest';
import {requireActor} from '../authz.js';
import {currentContext} from '../context.js';
import {AppError} from '../errors.js';
import {createGrpcClient, startFakeGrpcServer, type FakeGrpcServer} from '../grpc.js';
import {GrpcController, HealthModule} from './index.js';

let seenContext: ReturnType<typeof currentContext> | undefined;

@GrpcController()
class CatalogGrpc {
  @GrpcMethod('CatalogService', 'getFee')
  getFee(request: catalog.GetFeeRequest): catalog.Fee {
    seenContext = currentContext();
    if (request.providerId === 'missing') throw new AppError('NOT_FOUND', 'Provider not found');
    if (request.providerId === 'boom') throw new Error('secret internal detail');
    if (request.providerId === 'slow') return new Promise(() => undefined) as never;
    if (request.providerId === 'role') {
      requireActor('PROVIDER');
    }
    return {id: 'fee-1', providerId: request.providerId, amount: '0.00', description: 'Platform fee'};
  }
  @GrpcMethod('CatalogService', 'getProvider')
  async getProvider(request: catalog.GetProviderRequest): Promise<catalog.Provider> {
    return {
      id: request.providerId,
      displayName: 'Ana',
      settings: {
        slug: 'ana',
        timeZone: 'Europe/Skopje',
        cancellationCutoffMinutes: 60,
        minNoticeMinutes: 0,
        maxAdvanceDays: 30,
        pendingHoldMinutes: 15,
        autoConfirm: true,
      },
    };
  }
}

@Module({
  imports: [
    HealthModule.forRootAsync({useFactory: () => ({service: 'catalog', checks: [{name: 'db', check: () => undefined}]})}),
  ],
  controllers: [CatalogGrpc as never],
})
class TestModule {}

describe('nest hybrid app: gRPC controller + service-kit client', () => {
  let app: INestApplication;
  let url: string;

  beforeAll(async () => {
    // pick a free port by binding a fake server first
    const probe = await startFakeGrpcServer('catalog', 'CatalogService', {});
    url = probe.url;
    await probe.stop();
    app = await NestFactory.create(TestModule, {logger: false});
    app.connectMicroservice(grpcServerOptions('catalog', url), {inheritAppConfig: true});
    await app.startAllMicroservices();
    await app.listen(0, '127.0.0.1');
  });
  afterAll(async () => {
    await app.close();
  });

  it('serves a unary call and forwards the context metadata', async () => {
    const client = createGrpcClient<catalog.CatalogServiceClient>('catalog', url);
    const fee = await client.getFee(
      {providerId: 'p1'},
      {correlationId: '11111111-1111-4111-8111-111111111111', requestId: '22222222-2222-4222-8222-222222222222', actor: {id: 'p1', role: 'PROVIDER'}, tenantId: 'p1'},
    );
    expect(fee).toMatchObject({id: 'fee-1', amount: '0.00', description: 'Platform fee'});
    expect(seenContext).toMatchObject({
      correlationId: '11111111-1111-4111-8111-111111111111',
      requestId: '22222222-2222-4222-8222-222222222222',
      actor: {id: 'p1', role: 'PROVIDER'},
      tenantId: 'p1',
    });
    client.close();
  });

  it('returns nested messages with defaults (settings, enums)', async () => {
    const client = createGrpcClient<catalog.CatalogServiceClient>('catalog', url);
    const p = await client.getProvider({providerId: 'p1'});
    expect(p.settings).toMatchObject({slug: 'ana', autoConfirm: true, pendingHoldMinutes: 15});
    client.close();
  });

  it('maps AppError to gRPC status + trailers and back', async () => {
    const client = createGrpcClient<catalog.CatalogServiceClient>('catalog', url);
    await expect(client.getFee({providerId: 'missing'})).rejects.toMatchObject({
      code: 'NOT_FOUND',
      httpStatus: 404,
      message: 'Provider not found',
    });
    await client.getFee({providerId: 'role'}).then(
      () => expect.unreachable(),
      (e: AppError) => {
        expect(e.code).toBe('UNAUTHENTICATED');
        expect(e.httpStatus).toBe(401);
      },
    );
    client.close();
  });

  it('hides unknown errors behind 500 INTERNAL', async () => {
    const client = createGrpcClient<catalog.CatalogServiceClient>('catalog', url);
    await expect(client.getFee({providerId: 'boom'})).rejects.toMatchObject({
      code: 'INTERNAL',
      httpStatus: 500,
      message: 'Internal server error',
    });
    client.close();
  });

  it('enforces the 2 s deadline -> 504 UPSTREAM_TIMEOUT', async () => {
    const client = createGrpcClient<catalog.CatalogServiceClient>('catalog', url);
    await expect(client.getFee({providerId: 'slow'}, {timeoutMs: 200})).rejects.toMatchObject({
      code: 'UPSTREAM_TIMEOUT',
      httpStatus: 504,
    });
    client.close();
  });

  it('answers grpc.health.v1.Health.Check and HTTP /health', async () => {
    const healthClient = createGrpcClient<health.HealthClient>('health', url);
    expect(await healthClient.check({service: ''})).toEqual({status: 'SERVING'});
    healthClient.close();
    const address = app.getHttpServer().address();
    const res = await fetch(`http://127.0.0.1:${address.port}/health`);
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({status: 'ok', service: 'catalog', checks: {db: 'up'}});
  });
});

describe('client against an unreachable service', () => {
  it('UNAVAILABLE -> 503 UPSTREAM_UNAVAILABLE', async () => {
    const probe = await startFakeGrpcServer('catalog', 'CatalogService', {});
    const deadUrl = probe.url;
    await probe.stop();
    const client = createGrpcClient<catalog.CatalogServiceClient>('catalog', deadUrl);
    await expect(client.getFee({providerId: 'p1'}, {timeoutMs: 1000})).rejects.toMatchObject({
      code: 'UPSTREAM_UNAVAILABLE',
      httpStatus: 503,
    });
    client.close();
  });
});

describe('startFakeGrpcServer', () => {
  let fake: FakeGrpcServer;
  beforeAll(async () => {
    fake = await startFakeGrpcServer('catalog', 'CatalogService', {
      getBookingContext: (req) => ({
        provider: {
          id: req.providerId,
          slug: 'ana',
          name: 'Ana',
          timeZone: 'UTC',
          cancellationCutoffMinutes: 0,
          minNoticeMinutes: 0,
          maxAdvanceDays: 30,
          pendingHoldMinutes: 15,
          autoConfirm: true,
        },
        services: [],
        schedule: [],
        exceptions: [],
        fee: {id: 'f1', amount: '0.00'},
      }),
      GetFee: () => {
        throw new AppError('NOT_FOUND', 'no fee');
      },
    });
  });
  afterAll(() => fake.stop());

  it('answers, records calls with metadata, and maps errors like a real service', async () => {
    const client = createGrpcClient<catalog.CatalogServiceClient>('catalog', fake.url);
    const ctx = await client.getBookingContext({providerId: 'p1', serviceIds: ['s1']}, {actor: {id: 'c1', role: 'CONSUMER'}});
    expect(ctx.fee).toEqual({id: 'f1', amount: '0.00'});
    expect(fake.callsTo('getBookingContext')).toHaveLength(1);
    expect(fake.calls[0].request).toMatchObject({providerId: 'p1', serviceIds: ['s1']});
    expect(fake.calls[0].context.actor).toEqual({id: 'c1', role: 'CONSUMER'});
    await expect(client.getFee({providerId: 'p1'})).rejects.toMatchObject({code: 'NOT_FOUND'});
    await expect(client.listProviders({page: undefined})).rejects.toMatchObject({httpStatus: 500});
    client.close();
  });
});

describe('client side load balancing (replicas)', () => {
  it('round_robin spreads calls over every address of the target', async () => {
    const hits = [0, 0];
    const servers = await Promise.all(
      [0, 1].map((i) =>
        startFakeGrpcServer('catalog', 'CatalogService', {
          getFee: () => {
            hits[i]++;
            return {id: 'f', providerId: 'p1', amount: '1.00', currency: 'EUR'};
          },
        }),
      ),
    );
    // grpc-js accepts several addresses in one target, like a DNS name that resolves to two containers
    const client = createGrpcClient<catalog.CatalogServiceClient>('catalog', `ipv4:${servers.map((s) => s.url).join(',')}`);
    await client.getFee({providerId: 'p1'}, {timeoutMs: 3000}); // warm-up: connects the subchannels
    await new Promise((r) => setTimeout(r, 300));
    hits.fill(0);
    for (let i = 0; i < 20; i++) await client.getFee({providerId: 'p1'}, {timeoutMs: 3000});
    client.close();
    await Promise.all(servers.map((s) => s.stop()));
    expect(hits[0] + hits[1]).toBe(20);
    expect(hits[0]).toBeGreaterThan(3);
    expect(hits[1]).toBeGreaterThan(3);
  });
});
