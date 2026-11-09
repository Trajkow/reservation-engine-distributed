import 'reflect-metadata';
import {randomUUID} from 'node:crypto';
import type {INestApplication} from '@nestjs/common';
import {NestFactory} from '@nestjs/core';
import {grpcServerOptions, type catalog} from '@rd/proto';
import {AppError, createGrpcClient, startFakeGrpcServer, type GrpcClient} from '@rd/service-kit';
import {AppModule} from '../src/app.module.js';

export type CatalogClient = GrpcClient<catalog.CatalogServiceClient>;

export type TestApp = {
  app: INestApplication;
  client: CatalogClient;
  /** Call as this provider (x-actor-id / x-actor-role / x-tenant-id). */
  as: (providerId: string) => {actor: {id: string; role: 'PROVIDER'}; tenantId: string};
  close: () => Promise<void>;
};

/** Boots the real hybrid app (HTTP + gRPC) against `catalog_test` and the shared RabbitMQ, on free ports. */
export async function createTestApp(): Promise<TestApp> {
  const probe = await startFakeGrpcServer('catalog', 'CatalogService', {}); // grab a free port
  const grpcUrl = probe.url;
  await probe.stop();
  const app = await NestFactory.create(AppModule, {logger: false, abortOnError: false});
  app.connectMicroservice(grpcServerOptions('catalog', grpcUrl), {inheritAppConfig: true});
  await app.startAllMicroservices();
  await app.listen(0, '127.0.0.1');
  const client = createGrpcClient<catalog.CatalogServiceClient>('catalog', grpcUrl);
  return {
    app,
    client,
    as: (providerId) => ({actor: {id: providerId, role: 'PROVIDER'}, tenantId: providerId}),
    close: async () => {
      client.close();
      await app.close();
    },
  };
}

export type NewProvider = {id: string; slug: string};

export async function newProvider(client: CatalogClient, over: Partial<{slug: string; timeZone: string; displayName: string}> = {}): Promise<NewProvider> {
  const id = `u-${randomUUID()}`;
  const slug = over.slug ?? `p-${randomUUID().slice(0, 12)}`;
  await client.createProvider({providerId: id, slug, timeZone: over.timeZone ?? 'UTC', displayName: over.displayName ?? 'Test Provider'});
  return {id, slug};
}

/** Resolves with the thrown AppError (fails the test when the call succeeds). */
export async function failure(p: Promise<unknown>): Promise<AppError> {
  try {
    await p;
  } catch (err) {
    if (err instanceof AppError) return err;
    throw err;
  }
  throw new Error('expected the call to fail');
}
