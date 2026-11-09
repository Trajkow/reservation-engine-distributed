import {Metadata, status} from '@grpc/grpc-js';
import {z} from 'zod';
import {describe, expect, it} from 'vitest';
import {
  AppError,
  assertActsAsProvider,
  baseEnv,
  callOpts,
  collectCodes,
  contextFromMetadata,
  currentContext,
  dbEnv,
  EnvError,
  fromGrpcError,
  isTransientTxError,
  isUniqueViolation,
  loadEnv,
  mapDbError,
  metadataFromContext,
  newContext,
  quoteIdent,
  requireActor,
  runWithContext,
  TenantTx,
  toAppError,
  toGrpcError,
  tryCurrentContext,
} from './index.js';
import {createLogger} from './index.js';
import {fakeDb} from './testing.js';

describe('loadEnv', () => {
  const schema = z.object({...baseEnv, ...dbEnv, PORT: z.coerce.number().int()});

  it('parses and applies defaults', () => {
    const env = loadEnv(schema, {SERVICE_NAME: 'catalog', DATABASE_URL: 'postgresql://catalog_app:x@h:5433/db', PORT: '3020'});
    expect(env).toMatchObject({NODE_ENV: 'development', LOG_LEVEL: 'info', PORT: 3020, SERVICE_NAME: 'catalog'});
  });

  it('throws ONE error listing every problem', () => {
    try {
      loadEnv(schema, {DATABASE_URL: 'mysql://x', PORT: 'abc', NODE_ENV: 'staging'});
      expect.unreachable();
    } catch (err) {
      expect(err).toBeInstanceOf(EnvError);
      const problems = (err as EnvError).problems.join('\n');
      expect(problems).toMatch(/SERVICE_NAME/);
      expect(problems).toMatch(/DATABASE_URL/);
      expect(problems).toMatch(/PORT/);
      expect(problems).toMatch(/NODE_ENV/);
      expect((err as EnvError).problems).toHaveLength(4);
    }
  });

  it('refuses the owner role and postgres as the runtime user in production only', () => {
    const base = {SERVICE_NAME: 'catalog', PORT: '1'};
    expect(() => loadEnv(schema, {...base, NODE_ENV: 'production', DATABASE_URL: 'postgresql://catalog_owner:x@h/db'})).toThrow(/runtime role/);
    expect(() => loadEnv(schema, {...base, NODE_ENV: 'production', DATABASE_URL: 'postgresql://postgres:x@h/db'})).toThrow(EnvError);
    expect(() => loadEnv(schema, {...base, NODE_ENV: 'production', DATABASE_URL: 'postgresql://catalog_app:x@h/db'})).not.toThrow();
    expect(() => loadEnv(schema, {...base, NODE_ENV: 'development', DATABASE_URL: 'postgresql://catalog_owner:x@h/db'})).not.toThrow();
  });
});

describe('errors', () => {
  it('AppError defaults the http status from the code table', () => {
    expect(new AppError('SLUG_TAKEN').httpStatus).toBe(409);
    expect(new AppError('NOT_FOUND', 'x').httpStatus).toBe(404);
    expect(new AppError('UPSTREAM_UNAVAILABLE').httpStatus).toBe(503);
    expect(new AppError('PAYMENT_REQUIRED').httpStatus).toBe(409);
    expect(new AppError('WEBHOOK_MISMATCH').httpStatus).toBe(422);
    expect(new AppError('INVALID_STATE', 'trigger', 422).httpStatus).toBe(422);
    expect(new AppError('WHATEVER').httpStatus).toBe(500);
  });

  it('round trip AppError -> gRPC (status + trailers) -> AppError -> HTTP body', () => {
    const original = new AppError('VALIDATION_FAILED', 'Request validation failed', 400, {issues: [{path: ['name'], message: 'Required'}]});
    const grpc = toGrpcError(original);
    expect(grpc.code).toBe(status.INVALID_ARGUMENT);
    expect(grpc.metadata.get('x-error-code')).toEqual(['VALIDATION_FAILED']);
    expect(grpc.metadata.get('x-http-status')).toEqual(['400']);
    const back = fromGrpcError(grpc);
    expect(back).toBeInstanceOf(AppError);
    expect(back.toBody()).toEqual({
      error: 'VALIDATION_FAILED',
      message: 'Request validation failed',
      issues: [{path: ['name'], message: 'Required'}],
    });
    expect(back.httpStatus).toBe(400);
  });

  it.each([
    ['SLUG_TAKEN', 409, status.ABORTED],
    ['NOT_FOUND', 404, status.NOT_FOUND],
    ['FORBIDDEN', 403, status.PERMISSION_DENIED],
    ['UNAUTHENTICATED', 401, status.UNAUTHENTICATED],
    ['MIXED_CURRENCY', 422, status.FAILED_PRECONDITION],
    ['RATE_LIMITED', 429, status.RESOURCE_EXHAUSTED],
    ['UPSTREAM_UNAVAILABLE', 503, status.UNAVAILABLE],
    ['UPSTREAM_TIMEOUT', 504, status.DEADLINE_EXCEEDED],
  ])('%s keeps code and http status through gRPC (grpc status %i)', (code, http, grpcStatus) => {
    const grpc = toGrpcError(new AppError(code));
    expect(grpc.code).toBe(grpcStatus);
    expect(fromGrpcError(grpc)).toMatchObject({code, httpStatus: http});
  });

  it('fromGrpcError without trailers: UNAVAILABLE -> 503, DEADLINE_EXCEEDED -> 504, others by status', () => {
    const bare = (code: number, details = 'x') => ({code, details, message: details, metadata: new Metadata()});
    expect(fromGrpcError(bare(status.UNAVAILABLE))).toMatchObject({code: 'UPSTREAM_UNAVAILABLE', httpStatus: 503});
    expect(fromGrpcError(bare(status.DEADLINE_EXCEEDED))).toMatchObject({code: 'UPSTREAM_TIMEOUT', httpStatus: 504});
    expect(fromGrpcError(bare(status.NOT_FOUND))).toMatchObject({code: 'NOT_FOUND', httpStatus: 404});
    expect(fromGrpcError(bare(status.UNKNOWN))).toMatchObject({code: 'INTERNAL', httpStatus: 500});
    expect(fromGrpcError(new Error('not a grpc error'))).toMatchObject({code: 'INTERNAL', httpStatus: 500});
  });

  it('unknown errors become 500 INTERNAL without leaking the message', () => {
    const grpc = toGrpcError(new Error('connection string postgres://secret'));
    expect(grpc.details).toBe('Internal server error');
    expect(fromGrpcError(grpc)).toMatchObject({code: 'INTERNAL', httpStatus: 500});
  });

  describe('database errors (monolith parity)', () => {
    const wrapped = (code: string) => Object.assign(new Error('wrapped'), {cause: {originalCode: code}});
    const viaMeta = (code: string) => Object.assign(new Error('wrapped'), {meta: {driverAdapterError: {cause: {originalCode: code}}}});
    const prisma = (code: string) => Object.assign(new Error('prisma'), {code});

    it.each([
      ['23P01', 409, 'SLOT_TAKEN'],
      ['23505', 409, 'CONFLICT'],
      ['42501', 403, 'FORBIDDEN'],
      ['23514', 422, 'INVALID_STATE'],
      ['23503', 422, 'INVALID_REFERENCE'],
    ])('maps pg %s', (code, httpStatus, error) => {
      for (const err of [wrapped(code), viaMeta(code), prisma(code)]) {
        expect(mapDbError(err)).toMatchObject({httpStatus, code: error});
      }
    });

    it('maps Prisma P2002 / P2025 and the transient errors', () => {
      expect(mapDbError(prisma('P2002'))).toMatchObject({httpStatus: 409, code: 'CONFLICT'});
      expect(mapDbError(prisma('P2025'))).toMatchObject({httpStatus: 404, code: 'NOT_FOUND'});
      for (const code of ['40P01', '40001', 'P2034']) {
        expect(mapDbError(wrapped(code))).toMatchObject({httpStatus: 409, code: 'CONCURRENT_MODIFICATION'});
        expect(isTransientTxError(viaMeta(code))).toBe(true);
      }
      expect(mapDbError(new Error('boom'))).toBeNull();
      expect(mapDbError(prisma('P9999'))).toBeNull();
      expect(toAppError(prisma('P9999')).code).toBe('INTERNAL');
    });

    it('isUniqueViolation sees through wrapping; collectCodes is bounded', () => {
      expect(isUniqueViolation(prisma('P2002'))).toBe(true);
      expect(isUniqueViolation(wrapped('23505'))).toBe(true);
      expect(isUniqueViolation(prisma('P2025'))).toBe(false);
      const loop: any = {code: 'X'};
      loop.cause = loop;
      expect(collectCodes(loop).length).toBeLessThan(20);
    });
  });
});

describe('request context and gRPC metadata', () => {
  it('runWithContext scopes the context; metadata round-trips it', () => {
    const ctx = newContext({
      correlationId: 'c0000000-0000-4000-8000-000000000001',
      requestId: 'r0000000-0000-4000-8000-000000000002',
      actor: {id: 'u1', role: 'PROVIDER'},
      tenantId: 'u1',
    });
    expect(tryCurrentContext()).toBeUndefined();
    runWithContext(ctx, () => {
      expect(currentContext()).toBe(ctx);
      const md = metadataFromContext();
      expect(md.get('x-correlation-id')).toEqual([ctx.correlationId]);
      expect(md.get('x-actor-role')).toEqual(['PROVIDER']);
      expect(contextFromMetadata(md)).toEqual(ctx);
    });
  });

  it('generates ids when metadata is empty and ignores bad roles', () => {
    const md = new Metadata();
    md.set('x-actor-id', 'u1');
    md.set('x-actor-role', 'HACKER');
    const ctx = contextFromMetadata(md);
    expect(ctx.correlationId).toMatch(/^[0-9a-f-]{36}$/);
    expect(ctx.requestId).toMatch(/^[0-9a-f-]{36}$/);
    expect(ctx.actor).toBeUndefined();
  });

  it('callOpts sets a 2 s deadline by default and forwards overrides', () => {
    const before = Date.now();
    const {metadata, options} = callOpts({tenantId: 't1'});
    expect(metadata.get('x-tenant-id')).toEqual(['t1']);
    const deadline = options.deadline as number;
    expect(deadline - before).toBeGreaterThanOrEqual(1990);
    expect(deadline - before).toBeLessThan(2200);
    expect((callOpts({timeoutMs: 500}).options.deadline as number) - Date.now()).toBeLessThanOrEqual(500);
  });

  it('requireActor / assertActsAsProvider read the actor from the context', () => {
    expect(() => requireActor()).toThrow(expect.objectContaining({code: 'UNAUTHENTICATED'}));
    runWithContext(newContext({actor: {id: 'c1', role: 'CONSUMER'}}), () => {
      expect(requireActor()).toEqual({id: 'c1', role: 'CONSUMER'});
      expect(() => requireActor('PROVIDER')).toThrow(expect.objectContaining({code: 'ROLE_REQUIRED', httpStatus: 403}));
    });
    runWithContext(newContext({actor: {id: 'p1', role: 'PROVIDER'}}), () => {
      expect(assertActsAsProvider('p1').id).toBe('p1');
      expect(() => assertActsAsProvider('p2')).toThrow(expect.objectContaining({code: 'FORBIDDEN'}));
    });
  });
});

describe('TenantTx', () => {
  it('sets app.provider_id transaction-locally before running fn', async () => {
    const db = fakeDb();
    const result = await new TenantTx(db).run('prov-1', async (tx) => {
      await tx.$executeRawUnsafe('SELECT 1');
      return 42;
    });
    expect(result).toBe(42);
    expect(db.statements[0].sql).toContain(`set_config('app.provider_id', $1, true)`);
    expect(db.statements[0].values).toEqual(['prov-1']);
  });

  it('refuses an empty provider id', async () => {
    await expect(new TenantTx(fakeDb()).run('', async () => 1)).rejects.toThrow(/requires a providerId/);
  });

  it('retries transient aborts (deadlock) and then succeeds; gives up after `retries`', async () => {
    const deadlock = Object.assign(new Error('deadlock'), {code: '40P01'});
    let calls = 0;
    const flaky = {
      ...fakeDb(),
      async $transaction(fn: any) {
        calls++;
        if (calls < 3) throw deadlock;
        return fn({$executeRawUnsafe: async () => 1, $queryRawUnsafe: async () => []});
      },
    };
    expect(await new TenantTx(flaky as never).run('p', async () => 'ok')).toBe('ok');
    expect(calls).toBe(3);
    calls = -10;
    await expect(new TenantTx(flaky as never).run('p', async () => 'ok', {retries: 1})).rejects.toBe(deadlock);
  });

  it('does not retry non-transient errors', async () => {
    let calls = 0;
    const failing = {
      async $transaction() {
        calls++;
        throw new Error('nope');
      },
    };
    await expect(new TenantTx(failing as never).run('p', async () => 1)).rejects.toThrow('nope');
    expect(calls).toBe(1);
  });
});

describe('misc', () => {
  it('quoteIdent rejects anything but identifiers', () => {
    expect(quoteIdent('kit_test')).toBe('"kit_test"');
    expect(() => quoteIdent('x"; DROP SCHEMA y; --')).toThrow(/Invalid SQL identifier/);
  });

  it('logger puts service + correlation ids on every line and redacts secrets', () => {
    const lines: string[] = [];
    const logger = createLogger({service: 'catalog', destination: {write: (s: string) => void lines.push(s)} as never});
    runWithContext(newContext({correlationId: 'c0000000-0000-4000-8000-000000000001', requestId: 'r0000000-0000-4000-8000-000000000002'}), () => {
      logger.info({cookie: 'session=abc', headers: {authorization: 'Bearer x'}, password: 'pw', ok: 1}, 'hello');
    });
    logger.info('outside');
    const [inside, outside] = lines.map((l) => JSON.parse(l));
    expect(inside).toMatchObject({
      service: 'catalog',
      msg: 'hello',
      correlationId: 'c0000000-0000-4000-8000-000000000001',
      requestId: 'r0000000-0000-4000-8000-000000000002',
      cookie: '[Redacted]',
      password: '[Redacted]',
      headers: {authorization: '[Redacted]'},
      ok: 1,
    });
    expect(outside).toMatchObject({service: 'catalog', msg: 'outside'});
    expect(outside.correlationId).toBeUndefined();
  });
});
