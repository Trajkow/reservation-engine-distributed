import 'reflect-metadata';
import {randomUUID} from 'node:crypto';
import {resolve} from 'node:path';
import type {INestApplication} from '@nestjs/common';
import {NestFactory} from '@nestjs/core';
import {auth, grpcServerOptions} from '@rd/proto';
import {AppError, createGrpcClient, startFakeGrpcServer, type FakeGrpcServer, type GrpcClient} from '@rd/service-kit';
import {createPgClient, createTestVhost, type TestVhost} from '@rd/service-kit/testing';
import {TEST_ENV} from './test-env.js';

export const ORIGIN = TEST_ENV.FRONTEND_ORIGIN;

export type Harness = {
  app: INestApplication;
  http: string;
  grpc: GrpcClient<auth.AuthServiceClient>;
  catalog: FakeGrpcServer;
  /** createProvider slug -> provider id, as the fake catalog knows it. */
  slugs: Map<string, string>;
  vhost: TestVhost;
  /** Superuser-free SQL access as the owner role (reads past nothing: auth has no RLS). */
  sql: ReturnType<typeof createPgClient>;
  stop(): Promise<void>;
};

/** Boots the real hybrid app (HTTP + gRPC) against `auth_test`, a throwaway RabbitMQ vhost and a fake catalog. */
export async function startHarness(vhostName = '/test-auth'): Promise<Harness> {
  const slugs = new Map<string, string>();
  const catalog = await startFakeGrpcServer('catalog', 'CatalogService', {
    createProvider: (req: {providerId: string; slug: string; displayName: string}) => {
      const owner = slugs.get(req.slug);
      if (owner && owner !== req.providerId) throw new AppError('SLUG_TAKEN', 'This slug is already in use');
      slugs.set(req.slug, req.providerId);
      return {id: req.providerId, displayName: req.displayName};
    },
  });
  process.env.CATALOG_GRPC_URL = catalog.url;

  const vhost = await createTestVhost(vhostName, {definitionsPath: resolve(import.meta.dirname, '../../../infra/rabbitmq/definitions.json')});
  process.env.RABBITMQ_URL = vhost.amqpUrl;

  // Imported late: config is read from process.env when the module graph is created.
  const {AppModule} = await import('../src/app.module.js');
  const {mountBetterAuth} = await import('../src/auth/http.js');

  const probe = await startFakeGrpcServer('catalog', 'CatalogService', {});
  const grpcUrl = probe.url;
  await probe.stop();

  const app = await NestFactory.create(AppModule, {logger: false, abortOnError: false, bodyParser: false});
  mountBetterAuth(app);
  app.connectMicroservice(grpcServerOptions('auth', grpcUrl), {inheritAppConfig: true});
  await app.startAllMicroservices();
  await app.listen(0, '127.0.0.1');
  const http = `http://127.0.0.1:${(app.getHttpServer().address() as {port: number}).port}`;

  const grpc = createGrpcClient<auth.AuthServiceClient>('auth', grpcUrl);
  const sql = createPgClient(TEST_ENV.MIGRATE_DATABASE_URL);

  return {
    app,
    http,
    grpc,
    catalog,
    slugs,
    vhost,
    sql,
    async stop() {
      grpc.close();
      await app.close();
      await catalog.stop().catch(() => undefined);
      await vhost.drop();
    },
  };
}

export type SignedUp = {userId: string; email: string; name: string; cookie: string};

/** Sign up through Better Auth over HTTP; the returned `cookie` is what the gateway would forward to ValidateSession. */
export async function signUp(http: string, opts: {name?: string; email?: string; password?: string} = {}): Promise<SignedUp> {
  const email = opts.email ?? `${randomUUID()}@e2e.test`;
  const name = opts.name ?? 'E2E User';
  const res = await fetch(`${http}/api/auth/sign-up/email`, {
    method: 'POST',
    headers: {'content-type': 'application/json', origin: ORIGIN},
    body: JSON.stringify({email, password: opts.password ?? 'correct-horse-battery', name}),
  });
  if (res.status !== 200) throw new Error(`sign-up failed: ${res.status} ${await res.text()}`);
  const cookie = res.headers
    .getSetCookie()
    .map((c) => c.split(';')[0])
    .join('; ');
  const body = (await res.json()) as {user: {id: string}};
  return {userId: body.user.id, email, name, cookie};
}
