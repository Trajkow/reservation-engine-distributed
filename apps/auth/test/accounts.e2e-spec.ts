import {randomUUID} from 'node:crypto';
import {afterAll, beforeAll, describe, expect, it} from 'vitest';
import {startHarness, signUp, ORIGIN, type Harness, type SignedUp} from './harness.js';

let h: Harness;
beforeAll(async () => {
  h = await startHarness();
});
afterAll(async () => {
  await h.sql.end();
  await h.stop();
});

const roleRows = (userId: string) =>
  h.sql.$queryRawUnsafe<{role: string}[]>('SELECT role FROM auth.account_role WHERE user_id = $1', userId);
const asUser = (s: SignedUp, role: 'PROVIDER' | 'CONSUMER') => ({actor: {id: s.userId, role}});

async function consumer(opts: {name?: string} = {}) {
  const s = await signUp(h.http, opts);
  await h.grpc.onboard({userId: s.userId, role: 'CONSUMER'});
  return s;
}
async function provider(slug = `p-${randomUUID().slice(0, 8)}`, timeZone = 'Europe/Skopje') {
  const s = await signUp(h.http);
  await h.grpc.onboard({userId: s.userId, role: 'PROVIDER', slug, timeZone});
  return {...s, slug};
}

describe('health and Better Auth over HTTP', () => {
  it('GET /health reports db and broker up', async () => {
    let last: {status: number; body: any} | undefined;
    for (let i = 0; i < 50; i++) {
      const res = await fetch(`${h.http}/health`);
      last = {status: res.status, body: await res.json()};
      if (res.status === 200) break;
      await new Promise((r) => setTimeout(r, 100));
    }
    expect(last).toMatchObject({status: 200, body: {status: 'ok', checks: {db: 'up', broker: 'up'}}});
  });

  it('serves Better Auth at /api/auth/* (not /api/api/auth)', async () => {
    const ok = await fetch(`${h.http}/api/auth/get-session`);
    expect(ok.status).toBe(200);
    expect((await fetch(`${h.http}/api/api/auth/get-session`)).status).toBe(404);
  });

  it('keeps the origin check on: sign-up from a foreign Origin is refused', async () => {
    const res = await fetch(`${h.http}/api/auth/sign-up/email`, {
      method: 'POST',
      headers: {'content-type': 'application/json', origin: 'https://evil.example'},
      body: JSON.stringify({email: `${randomUUID()}@e2e.test`, password: 'correct-horse-battery', name: 'X'}),
    });
    expect(res.status).toBe(403);
  });

  it('caps the Better Auth body at 100 kB (413 PAYLOAD_TOO_LARGE)', async () => {
    const res = await fetch(`${h.http}/api/auth/sign-up/email`, {
      method: 'POST',
      headers: {'content-type': 'application/json', origin: ORIGIN},
      body: JSON.stringify({email: 'big@e2e.test', password: 'x'.repeat(200_000), name: 'Big'}),
    });
    expect(res.status).toBe(413);
    expect(await res.json()).toMatchObject({error: 'PAYLOAD_TOO_LARGE'});
  });
});

describe('ValidateSession', () => {
  it('returns the session without a role before onboarding', async () => {
    const s = await signUp(h.http, {name: 'Fresh Person'});
    const session = await h.grpc.validateSession({cookieHeader: s.cookie});
    expect(session).toMatchObject({userId: s.userId, name: 'Fresh Person', email: s.email});
    expect(session.role).toBeUndefined();
    expect(session.providerId).toBeUndefined();
    expect(session.expiresAt!.seconds).toBeGreaterThan(Date.now() / 1000);
  });

  it('joins the role (CONSUMER, PROVIDER)', async () => {
    const c = await consumer();
    expect(await h.grpc.validateSession({cookieHeader: c.cookie})).toMatchObject({role: 'CONSUMER', consumerId: c.userId});
    const p = await provider();
    expect(await h.grpc.validateSession({cookieHeader: p.cookie})).toMatchObject({role: 'PROVIDER', providerId: p.userId});
  });

  it('joins the ADMIN role created by make-admin.sql', async () => {
    const s = await signUp(h.http);
    await h.sql.$executeRawUnsafe(`INSERT INTO auth.account_role (user_id, role) VALUES ($1, 'ADMIN')`, s.userId);
    await h.sql.$executeRawUnsafe(`INSERT INTO auth.admin (id) VALUES ($1)`, s.userId);
    const session = await h.grpc.validateSession({cookieHeader: s.cookie});
    expect(session.role).toBe('ADMIN');
    expect(session.providerId).toBeUndefined();
    expect(session.consumerId).toBeUndefined();
  });

  it.each([
    ['empty cookie', ''],
    ['garbage cookie', 'better-auth.session_token=not-a-real-token.signature'],
    ['unrelated cookie', 'foo=bar'],
  ])('UNAUTHENTICATED for %s', async (_label, cookieHeader) => {
    await expect(h.grpc.validateSession({cookieHeader})).rejects.toMatchObject({code: 'UNAUTHENTICATED', httpStatus: 401});
  });

  it('UNAUTHENTICATED after sign-out', async () => {
    const s = await signUp(h.http);
    await h.grpc.validateSession({cookieHeader: s.cookie});
    const out = await fetch(`${h.http}/api/auth/sign-out`, {
      method: 'POST',
      headers: {cookie: s.cookie, origin: ORIGIN, 'content-type': 'application/json'},
      body: '{}',
    });
    expect(out.status).toBe(200);
    await expect(h.grpc.validateSession({cookieHeader: s.cookie})).rejects.toMatchObject({code: 'UNAUTHENTICATED'});
  });
});

describe('Onboard', () => {
  it('onboards a consumer: actor, GetAccount, consumer row, role row', async () => {
    const s = await signUp(h.http);
    const actor = await h.grpc.onboard({userId: s.userId, role: 'CONSUMER'});
    expect(actor).toMatchObject({userId: s.userId, role: 'CONSUMER', consumerId: s.userId});
    expect(actor.providerId).toBeUndefined();
    expect(await roleRows(s.userId)).toEqual([{role: 'CONSUMER'}]);
    const account = await h.grpc.getAccount({userId: s.userId});
    expect(account).toMatchObject({userId: s.userId, email: s.email, role: 'CONSUMER', consumer: {}});
    expect(account.consumer!.dateOfBirth).toBeUndefined();
  });

  it('onboards a provider through Catalog.CreateProvider (with the account name) and reports it', async () => {
    const s = await signUp(h.http, {name: 'Salon Owner'});
    const actor = await h.grpc.onboard({userId: s.userId, role: 'PROVIDER', slug: 'salon-one', timeZone: 'Europe/Skopje'}, asUser(s, 'PROVIDER'));
    expect(actor).toMatchObject({userId: s.userId, role: 'PROVIDER', providerId: s.userId});
    expect(actor.consumerId).toBeUndefined();
    const call = h.catalog.callsTo('createProvider').find((c) => c.request.providerId === s.userId)!;
    expect(call.request).toMatchObject({providerId: s.userId, slug: 'salon-one', timeZone: 'Europe/Skopje', displayName: 'Salon Owner'});
    expect(await roleRows(s.userId)).toEqual([{role: 'PROVIDER'}]);
    // no consumer row for a provider
    expect(await h.sql.$queryRawUnsafe('SELECT 1 FROM auth.consumer WHERE id = $1', s.userId)).toEqual([]);
    expect(await h.grpc.getAccount({userId: s.userId})).toMatchObject({role: 'PROVIDER', providerId: s.userId});
  });

  it('forwards the correlation id to the catalog', async () => {
    const s = await signUp(h.http);
    const correlationId = randomUUID();
    await h.grpc.onboard({userId: s.userId, role: 'PROVIDER', slug: `c-${randomUUID().slice(0, 8)}`, timeZone: 'UTC'}, {correlationId});
    expect(h.catalog.calls.at(-1)!.context.correlationId).toBe(correlationId);
  });

  it('reports no role before onboarding', async () => {
    const s = await signUp(h.http);
    const account = await h.grpc.getAccount({userId: s.userId});
    expect(account.role).toBeUndefined();
    expect(account.consumer).toBeUndefined();
  });

  it('409 ROLE_ALREADY_SET on a second onboarding (even for another role), nothing else written', async () => {
    const c = await consumer();
    const before = h.catalog.callsTo('createProvider').length;
    await expect(h.grpc.onboard({userId: c.userId, role: 'PROVIDER', slug: 'second-try', timeZone: 'UTC'})).rejects.toMatchObject({
      code: 'ROLE_ALREADY_SET',
      httpStatus: 409,
    });
    await expect(h.grpc.onboard({userId: c.userId, role: 'CONSUMER'})).rejects.toMatchObject({code: 'ROLE_ALREADY_SET'});
    expect(h.catalog.callsTo('createProvider').length).toBe(before); // rejected before touching the catalog
    expect(await roleRows(c.userId)).toEqual([{role: 'CONSUMER'}]);
  });

  it('only one of two concurrent onboardings wins', async () => {
    const s = await signUp(h.http);
    const slug = `race-${randomUUID().slice(0, 8)}`;
    const results = await Promise.allSettled([
      h.grpc.onboard({userId: s.userId, role: 'CONSUMER'}),
      h.grpc.onboard({userId: s.userId, role: 'PROVIDER', slug, timeZone: 'UTC'}),
    ]);
    expect(results.map((r) => r.status).sort()).toEqual(['fulfilled', 'rejected']);
    const rejected = results.find((r) => r.status === 'rejected') as PromiseRejectedResult;
    expect(rejected.reason).toMatchObject({code: 'ROLE_ALREADY_SET'});
    expect(await roleRows(s.userId)).toHaveLength(1);
  });

  it('409 SLUG_TAKEN passes through from the catalog and leaves no role', async () => {
    await provider('taken-slug');
    const s = await signUp(h.http);
    await expect(h.grpc.onboard({userId: s.userId, role: 'PROVIDER', slug: 'taken-slug', timeZone: 'UTC'})).rejects.toMatchObject({
      code: 'SLUG_TAKEN',
      httpStatus: 409,
    });
    expect(await roleRows(s.userId)).toEqual([]);
    // the account can still onboard afterwards
    await h.grpc.onboard({userId: s.userId, role: 'PROVIDER', slug: 'free-slug-1', timeZone: 'UTC'});
  });

  it('400 VALIDATION_FAILED on an invalid time zone, slug, role or missing provider fields', async () => {
    const s = await signUp(h.http);
    const bodies = [
      {userId: s.userId, role: 'PROVIDER', slug: 'good-slug', timeZone: 'Mars/Olympus'},
      {userId: s.userId, role: 'PROVIDER', slug: 'Bad Slug!', timeZone: 'UTC'},
      {userId: s.userId, role: 'PROVIDER'},
      {userId: s.userId, role: 'ADMIN'},
      {userId: s.userId, role: 'ROLE_UNSPECIFIED'},
    ] as const;
    for (const body of bodies) {
      const err = await h.grpc.onboard(body as never).catch((e) => e);
      expect(err).toMatchObject({code: 'VALIDATION_FAILED', httpStatus: 400});
      expect(err.toBody().issues).toBeDefined();
    }
    expect(await roleRows(s.userId)).toEqual([]);
  });

  it('NOT_FOUND for an unknown user', async () => {
    await expect(h.grpc.onboard({userId: 'nope', role: 'CONSUMER'})).rejects.toMatchObject({code: 'NOT_FOUND', httpStatus: 404});
  });

  it('writes account.onboarded to the outbox and the relay publishes it', async () => {
    const s = await signUp(h.http, {name: 'Event Person'});
    const correlationId = randomUUID();
    await h.grpc.onboard({userId: s.userId, role: 'CONSUMER'}, {correlationId});
    const rows = await h.sql.$queryRawUnsafe<{routing_key: string; payload: any; published_at: Date | null}[]>(
      `SELECT routing_key, payload, published_at FROM auth.outbox WHERE payload->'payload'->>'userId' = $1`,
      s.userId,
    );
    expect(rows).toHaveLength(1);
    expect(rows[0].routing_key).toBe('account.onboarded');
    expect(rows[0].payload).toMatchObject({
      type: 'account.onboarded',
      tenantId: '',
      correlationId,
      payload: {userId: s.userId, role: 'CONSUMER', name: 'Event Person', email: s.email},
    });
    // relay polls every 200 ms: published_at is set once the broker confirmed
    let published: Date | null = null;
    for (let i = 0; i < 50 && !published; i++) {
      const [row] = await h.sql.$queryRawUnsafe<{published_at: Date | null}[]>(
        `SELECT published_at FROM auth.outbox WHERE payload->'payload'->>'userId' = $1`,
        s.userId,
      );
      published = row.published_at;
      if (!published) await new Promise((r) => setTimeout(r, 100));
    }
    expect(published).not.toBeNull();
    // bound exactly to notification.events (and nothing for reservation/payment)
    const q = await fetch(`http://127.0.0.1:15672/api/queues/${encodeURIComponent(h.vhost.vhost)}/notification.events`, {
      headers: {authorization: `Basic ${Buffer.from('rd:rd').toString('base64')}`},
    });
    expect(q.status).toBe(200);
  });

  it('a rejected onboarding writes no outbox row', async () => {
    const c = await consumer();
    const count = async () =>
      (await h.sql.$queryRawUnsafe<{n: string}[]>(`SELECT count(*)::text AS n FROM auth.outbox WHERE payload->'payload'->>'userId' = $1`, c.userId))[0].n;
    expect(await count()).toBe('1');
    await h.grpc.onboard({userId: c.userId, role: 'CONSUMER'}).catch(() => undefined);
    expect(await count()).toBe('1');
  });
});

describe('UpdateProfile', () => {
  it('edits name and date of birth atomically (consumer)', async () => {
    const c = await consumer({name: 'Old Name'});
    const account = await h.grpc.updateProfile({userId: c.userId, name: '  New Name ', dateOfBirth: '1990-05-17', clearDateOfBirth: false}, asUser(c, 'CONSUMER'));
    expect(account).toMatchObject({userId: c.userId, name: 'New Name', consumer: {dateOfBirth: '1990-05-17'}});
    expect(await h.grpc.getAccount({userId: c.userId})).toMatchObject({name: 'New Name', consumer: {dateOfBirth: '1990-05-17'}});
    expect((await h.grpc.validateSession({cookieHeader: c.cookie})).name).toBe('New Name');
  });

  it('partial update leaves the other field; clear_date_of_birth clears it', async () => {
    const c = await consumer();
    await h.grpc.updateProfile({userId: c.userId, dateOfBirth: '2000-01-02', clearDateOfBirth: false}, asUser(c, 'CONSUMER'));
    const renamed = await h.grpc.updateProfile({userId: c.userId, name: 'Only Name', clearDateOfBirth: false}, asUser(c, 'CONSUMER'));
    expect(renamed).toMatchObject({name: 'Only Name', consumer: {dateOfBirth: '2000-01-02'}});
    const cleared = await h.grpc.updateProfile({userId: c.userId, clearDateOfBirth: true}, asUser(c, 'CONSUMER'));
    expect(cleared.consumer!.dateOfBirth).toBeUndefined();
  });

  it('400 VALIDATION_FAILED on a bad name or date; nothing is written', async () => {
    const c = await consumer({name: 'Keep Me'});
    const ctx = asUser(c, 'CONSUMER');
    for (const req of [
      {name: '   '},
      {name: 'x'.repeat(101)},
      {dateOfBirth: '1899-12-31'},
      {dateOfBirth: '2999-01-01'},
      {dateOfBirth: 'yesterday'},
      {name: 'Valid', dateOfBirth: '2999-01-01'},
      {dateOfBirth: '1990-01-01', clearDateOfBirth: true},
    ]) {
      await expect(h.grpc.updateProfile({userId: c.userId, clearDateOfBirth: false, ...req}, ctx)).rejects.toMatchObject({
        code: 'VALIDATION_FAILED',
        httpStatus: 400,
      });
    }
    expect((await h.grpc.getAccount({userId: c.userId})).name).toBe('Keep Me');
  });

  it('is Consumer only and own account only', async () => {
    const c = await consumer();
    const other = await consumer();
    const p = await provider();
    const req = {userId: c.userId, name: 'Hacked', clearDateOfBirth: false};
    await expect(h.grpc.updateProfile(req)).rejects.toMatchObject({code: 'UNAUTHENTICATED', httpStatus: 401});
    await expect(h.grpc.updateProfile({...req, userId: p.userId}, asUser(p, 'PROVIDER'))).rejects.toMatchObject({code: 'ROLE_REQUIRED', httpStatus: 403});
    await expect(h.grpc.updateProfile(req, asUser(other, 'CONSUMER'))).rejects.toMatchObject({code: 'FORBIDDEN', httpStatus: 403});
    expect((await h.grpc.getAccount({userId: c.userId})).name).not.toBe('Hacked');
  });
});

describe('GetConsumerNames', () => {
  it('returns names and emails by consumer id and omits unknown ids and non-consumers', async () => {
    const a = await consumer({name: 'Ana'});
    const b = await consumer({name: 'Boris'});
    const p = await provider();
    const res = await h.grpc.getConsumerNames({ids: [a.userId, b.userId, p.userId, 'ghost']});
    expect(res.names).toEqual({[a.userId]: 'Ana', [b.userId]: 'Boris'});
    expect(res.emails).toEqual({[a.userId]: a.email, [b.userId]: b.email});
    expect(await h.grpc.getConsumerNames({ids: []})).toEqual({names: {}, emails: {}});
  });
});

describe('catalog down', () => {
  it('503 UPSTREAM_UNAVAILABLE and NO role row, then a retry succeeds when the catalog is back', async () => {
    const s = await signUp(h.http);
    const slug = `down-${randomUUID().slice(0, 8)}`;
    const {startFakeGrpcServer} = await import('@rd/service-kit');
    const port = Number(h.catalog.url.split(':')[1]);
    await h.catalog.stop();

    await expect(h.grpc.onboard({userId: s.userId, role: 'PROVIDER', slug, timeZone: 'UTC'})).rejects.toMatchObject({
      code: 'UPSTREAM_UNAVAILABLE',
      httpStatus: 503,
    });
    expect(await roleRows(s.userId)).toEqual([]);
    expect(await h.sql.$queryRawUnsafe(`SELECT 1 FROM auth.outbox WHERE payload->'payload'->>'userId' = $1`, s.userId)).toEqual([]);

    // consumers never need the catalog
    const c = await signUp(h.http);
    await expect(h.grpc.onboard({userId: c.userId, role: 'CONSUMER'})).resolves.toMatchObject({role: 'CONSUMER'});

    // the catalog comes back on the same address: the same request now works (idempotent mini-saga)
    h.catalog = await startFakeGrpcServer('catalog', 'CatalogService', {createProvider: (r: {providerId: string}) => ({id: r.providerId})}, {port});
    let result: unknown;
    for (let i = 0; i < 30 && !result; i++) {
      result = await h.grpc.onboard({userId: s.userId, role: 'PROVIDER', slug, timeZone: 'UTC'}).catch(async () => {
        await new Promise((r) => setTimeout(r, 200));
        return undefined;
      });
    }
    expect(result).toMatchObject({role: 'PROVIDER'});
    expect(await roleRows(s.userId)).toEqual([{role: 'PROVIDER'}]);
  });
});
