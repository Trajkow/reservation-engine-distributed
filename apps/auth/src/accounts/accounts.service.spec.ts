import {AppError, Outbox} from '@rd/service-kit';
import {describe, expect, it, vi} from 'vitest';
import type {PrismaService} from '../prisma.js';
import {AccountsService, type CatalogClient} from './accounts.service.js';
import {onboardingSchema, parseOrThrow, updateProfileSchema} from './dto.js';

/** In-memory stand-in for the few Prisma calls the service makes. */
function fakePrisma(opts: {roles?: Record<string, string>} = {}) {
  const roles = new Map(Object.entries(opts.roles ?? {}));
  const consumers = new Set<string>();
  const outbox: unknown[] = [];
  const users: Record<string, {name: string; email: string}> = {u1: {name: 'Ana', email: 'ana@t.com'}};
  const tx = {
    $executeRaw: vi.fn(async () => 1),
    accountRole: {
      findUnique: vi.fn(async ({where}: {where: {userId: string}}) => (roles.has(where.userId) ? {userId: where.userId, role: roles.get(where.userId)} : null)),
      create: vi.fn(async ({data}: {data: {userId: string; role: string}}) => void roles.set(data.userId, data.role)),
    },
    consumer: {create: vi.fn(async ({data}: {data: {id: string}}) => void consumers.add(data.id))},
  };
  const prisma = {
    user: {findUnique: vi.fn(async ({where}: {where: {id: string}}) => users[where.id] ?? null)},
    accountRole: tx.accountRole,
    // like Prisma: all writes of the callback are rolled back if it throws
    $transaction: vi.fn(async (fn: (t: typeof tx) => Promise<void>) => {
      const snapshot = {roles: new Map(roles), consumers: new Set(consumers), outbox: [...outbox]};
      try {
        return await fn(tx);
      } catch (err) {
        roles.clear();
        snapshot.roles.forEach((v, k) => roles.set(k, v));
        consumers.clear();
        snapshot.consumers.forEach((v) => consumers.add(v));
        outbox.length = 0;
        outbox.push(...snapshot.outbox);
        throw err;
      }
    }),
  };
  const fakeOutbox = {add: vi.fn(async (_tx: unknown, event: unknown) => void outbox.push(event))} as unknown as Outbox;
  return {prisma: prisma as unknown as PrismaService, roles, consumers, outbox, fakeOutbox, tx};
}

const catalogOk = (): CatalogClient => ({createProvider: vi.fn(async (r) => ({id: r.providerId, displayName: r.displayName}) as never)});

describe('onboarding DTO', () => {
  it('accepts CONSUMER and a valid PROVIDER', () => {
    expect(parseOrThrow(onboardingSchema, {role: 'CONSUMER'})).toEqual({role: 'CONSUMER'});
    expect(parseOrThrow(onboardingSchema, {role: 'PROVIDER', slug: 'salon-1', timeZone: 'Europe/Skopje'})).toMatchObject({role: 'PROVIDER'});
    expect(() => parseOrThrow(onboardingSchema, {role: 'PROVIDER', slug: 'salon-1', timeZone: 'UTC'})).not.toThrow();
  });

  it.each([
    {role: 'ADMIN'},
    {role: 'PROVIDER'},
    {role: 'PROVIDER', slug: 'ab', timeZone: 'UTC'},
    {role: 'PROVIDER', slug: 'Bad Slug', timeZone: 'UTC'},
    {role: 'PROVIDER', slug: 'good-slug', timeZone: 'Mars/Olympus'},
  ])('rejects %j with VALIDATION_FAILED and issues', (body) => {
    try {
      parseOrThrow(onboardingSchema, body);
      expect.unreachable();
    } catch (err) {
      expect(err).toBeInstanceOf(AppError);
      expect((err as AppError).code).toBe('VALIDATION_FAILED');
      expect((err as AppError).httpStatus).toBe(400);
      expect((err as AppError).toBody().issues).toBeInstanceOf(Array);
    }
  });
});

describe('update profile DTO', () => {
  it('trims the name and allows null date of birth', () => {
    expect(parseOrThrow(updateProfileSchema, {name: '  Ana ', dateOfBirth: null})).toEqual({name: 'Ana', dateOfBirth: null});
    expect(parseOrThrow(updateProfileSchema, {})).toEqual({});
  });
  it.each([{name: ''}, {dateOfBirth: '1899-01-01'}, {dateOfBirth: '2999-01-01'}, {dateOfBirth: '17.05.1990'}])('rejects %j', (body) => {
    expect(() => parseOrThrow(updateProfileSchema, body)).toThrow(AppError);
  });
});

describe('AccountsService.onboard', () => {
  it('consumer: writes role + consumer + one account.onboarded event, never calls the catalog', async () => {
    const f = fakePrisma();
    const catalog = catalogOk();
    const svc = new AccountsService(f.prisma, f.fakeOutbox, catalog);
    const actor = await svc.onboard('u1', {role: 'CONSUMER'});
    expect(actor).toEqual({userId: 'u1', role: 'CONSUMER', consumerId: 'u1'});
    expect(f.roles.get('u1')).toBe('CONSUMER');
    expect(f.consumers.has('u1')).toBe(true);
    expect(catalog.createProvider).not.toHaveBeenCalled();
    expect(f.outbox).toHaveLength(1);
    expect(f.outbox[0]).toMatchObject({type: 'account.onboarded', tenantId: '', payload: {userId: 'u1', role: 'CONSUMER', name: 'Ana', email: 'ana@t.com'}});
  });

  it('provider: calls the catalog BEFORE writing the role, with the account name', async () => {
    const f = fakePrisma();
    const order: string[] = [];
    const catalog: CatalogClient = {
      createProvider: vi.fn(async (r) => {
        order.push(`catalog(roles=${f.roles.size})`);
        return {id: r.providerId} as never;
      }),
    };
    const svc = new AccountsService(f.prisma, f.fakeOutbox, catalog);
    const actor = await svc.onboard('u1', {role: 'PROVIDER', slug: 'salon-1', timeZone: 'UTC'});
    expect(order).toEqual(['catalog(roles=0)']);
    expect(catalog.createProvider).toHaveBeenCalledWith({providerId: 'u1', slug: 'salon-1', timeZone: 'UTC', displayName: 'Ana'});
    expect(actor).toEqual({userId: 'u1', role: 'PROVIDER', providerId: 'u1'});
    expect(f.roles.get('u1')).toBe('PROVIDER');
    expect(f.consumers.size).toBe(0);
  });

  it('role already set: ROLE_ALREADY_SET, catalog not called, nothing written', async () => {
    const f = fakePrisma({roles: {u1: 'CONSUMER'}});
    const catalog = catalogOk();
    const svc = new AccountsService(f.prisma, f.fakeOutbox, catalog);
    await expect(svc.onboard('u1', {role: 'PROVIDER', slug: 'salon-1', timeZone: 'UTC'})).rejects.toMatchObject({code: 'ROLE_ALREADY_SET', httpStatus: 409});
    expect(catalog.createProvider).not.toHaveBeenCalled();
    expect(f.outbox).toHaveLength(0);
  });

  it('SLUG_TAKEN from the catalog passes through; no role, no event', async () => {
    const f = fakePrisma();
    const catalog: CatalogClient = {createProvider: vi.fn(async () => Promise.reject(new AppError('SLUG_TAKEN', 'This slug is already in use')))};
    const svc = new AccountsService(f.prisma, f.fakeOutbox, catalog);
    await expect(svc.onboard('u1', {role: 'PROVIDER', slug: 'taken', timeZone: 'UTC'})).rejects.toMatchObject({code: 'SLUG_TAKEN', httpStatus: 409});
    expect(f.roles.size).toBe(0);
    expect(f.outbox).toHaveLength(0);
  });

  it('catalog down: 503 UPSTREAM_UNAVAILABLE, no role row, no event', async () => {
    const f = fakePrisma();
    const catalog: CatalogClient = {createProvider: vi.fn(async () => Promise.reject(new AppError('UPSTREAM_UNAVAILABLE', 'catalog unavailable')))};
    const svc = new AccountsService(f.prisma, f.fakeOutbox, catalog);
    await expect(svc.onboard('u1', {role: 'PROVIDER', slug: 'salon-1', timeZone: 'UTC'})).rejects.toMatchObject({code: 'UPSTREAM_UNAVAILABLE', httpStatus: 503});
    expect(f.roles.size).toBe(0);
    expect(f.prisma.$transaction).not.toHaveBeenCalled();
    expect(f.outbox).toHaveLength(0);
  });

  it('lost race: the role appears between the first check and the locked re-check', async () => {
    const f = fakePrisma();
    const catalog: CatalogClient = {
      createProvider: vi.fn(async (r) => {
        f.roles.set('u1', 'CONSUMER'); // a concurrent onboarding committed meanwhile
        return {id: r.providerId} as never;
      }),
    };
    const svc = new AccountsService(f.prisma, f.fakeOutbox, catalog);
    await expect(svc.onboard('u1', {role: 'PROVIDER', slug: 'salon-1', timeZone: 'UTC'})).rejects.toMatchObject({code: 'ROLE_ALREADY_SET'});
    expect(f.roles.get('u1')).toBe('CONSUMER');
    expect(f.outbox).toHaveLength(0);
  });

  it('a failing outbox write rolls the whole transaction back (no role without event)', async () => {
    const f = fakePrisma();
    const failing = {add: vi.fn(async () => Promise.reject(new Error('disk full')))} as unknown as Outbox;
    const svc = new AccountsService(f.prisma, failing, catalogOk());
    await expect(svc.onboard('u1', {role: 'CONSUMER'})).rejects.toThrow('disk full');
    expect(f.roles.size).toBe(0);
    expect(f.consumers.size).toBe(0);
  });

  it('unknown user: NOT_FOUND', async () => {
    const f = fakePrisma();
    const svc = new AccountsService(f.prisma, f.fakeOutbox, catalogOk());
    await expect(svc.onboard('ghost', {role: 'CONSUMER'})).rejects.toMatchObject({code: 'NOT_FOUND'});
  });
});
