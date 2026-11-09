import {createServer} from 'node:http';
import type {AddressInfo} from 'node:net';
import supertest from 'supertest';
import {AppError} from '@rd/service-kit';
import {afterAll, beforeAll, describe, expect, it} from 'vitest';
import {closeTestApp, COOKIE, CONSUMER_ID, createTestApp, ORIGIN, settingsMsg, type TestApp} from './harness.js';

let failWith: (() => never) | undefined;
let t: TestApp;
beforeAll(async () => {
  t = await createTestApp({
    auth: {
      getAccount: () => ({userId: CONSUMER_ID, name: 'Ana', email: 'a@x.test', role: 'CONSUMER', consumer: {}}),
    },
    catalog: {
      getPublicProvider: () => { throw new AppError('NOT_FOUND', 'Provider not found'); },
      getProviderBySlug: () => { throw new AppError('NOT_FOUND', 'Provider not found'); },
      listProviders: () => ({items: [], page: {page: 1, pageSize: 20, total: 0}}),
      deleteException: () => { throw new AppError('NOT_FOUND', 'Exception not found'); },
      getSettings: () => {
        if (failWith) failWith();
        return settingsMsg();
      },
    },
  });
});
afterAll(() => closeTestApp(t));

const settings = () => t.http.get('/api/provider/settings').set('Cookie', COOKIE.provider);

describe('error mapping (gRPC -> HTTP)', () => {
  const cases: [string, () => never, number, Record<string, unknown>][] = [
    ['NOT_FOUND', () => { throw new AppError('NOT_FOUND', 'Gone'); }, 404, {error: 'NOT_FOUND', message: 'Gone'}],
    ['CONFLICT', () => { throw new AppError('SLUG_TAKEN', 'This slug is already in use'); }, 409, {error: 'SLUG_TAKEN', message: 'This slug is already in use'}],
    ['422', () => { throw new AppError('MIXED_CURRENCY', 'mixed'); }, 422, {error: 'MIXED_CURRENCY', message: 'mixed'}],
    ['explicit status kept', () => { throw new AppError('INVALID_STATE', 'trigger', 422); }, 422, {error: 'INVALID_STATE', message: 'trigger'}],
    ['validation with issues', () => { throw new AppError('VALIDATION_FAILED', 'bad', 400, {issues: [{path: ['a'], message: 'x'}]}); }, 400, {error: 'VALIDATION_FAILED', message: 'bad', issues: [{path: ['a'], message: 'x'}]}],
    ['forbidden', () => { throw new AppError('FORBIDDEN', 'no'); }, 403, {error: 'FORBIDDEN', message: 'no'}],
  ];
  for (const [name, thrower, status, body] of cases) {
    it(name, async () => {
      failWith = thrower;
      const res = await settings();
      failWith = undefined;
      expect(res.status).toBe(status);
      expect(res.body).toEqual(body);
    });
  }

  it('unknown service error -> 500 INTERNAL with requestId, nothing leaked', async () => {
    failWith = () => { throw new Error('SELECT * FROM secret at node_modules/x'); };
    const res = await settings();
    failWith = undefined;
    expect(res.status).toBe(500);
    expect(res.body).toEqual({error: 'INTERNAL', message: 'Internal server error', requestId: res.headers['x-request-id']});
  });

  it('service down -> 503 UPSTREAM_UNAVAILABLE', async () => {
    const t2 = await createTestApp();
    await t2.fakes.catalog.stop();
    const res = await t2.http.get('/api/provider/settings').set('Cookie', COOKIE.provider);
    expect(res.status).toBe(503);
    expect(res.body.error).toBe('UPSTREAM_UNAVAILABLE');
    await t2.app.close();
    await Promise.all([t2.fakes.auth.stop(), t2.fakes.reservation.stop(), t2.fakes.payment.stop()]);
  });

  it('service too slow -> 504 UPSTREAM_TIMEOUT', async () => {
    failWith = undefined;
    const t2 = await createTestApp({
      catalog: {getSettings: () => new Promise((resolve) => setTimeout(() => resolve(settingsMsg()), 2600))},
    });
    const res = await t2.http.get('/api/provider/settings').set('Cookie', COOKIE.provider);
    expect(res.status).toBe(504);
    expect(res.body.error).toBe('UPSTREAM_TIMEOUT');
    await closeTestApp(t2);
  });

  it('unknown routes keep the HTTP_404 shape', async () => {
    const res = await t.http.get('/api/nope');
    expect(res.status).toBe(404);
    expect(res.body).toMatchObject({error: 'HTTP_404'});
  });
});

describe('session guard', () => {
  it('no cookie / unknown session -> 401 (Auth is not even asked without a cookie)', async () => {
    const before = t.fakes.auth.callsTo('validateSession').length;
    const none = await t.http.get('/api/accounts/me');
    expect(none.status).toBe(401);
    expect(none.body).toEqual({error: 'HTTP_401', message: 'Unauthorized'});
    expect(t.fakes.auth.callsTo('validateSession').length).toBe(before);
    const bad = await t.http.get('/api/accounts/me').set('Cookie', 'better-auth.session_token=bogus');
    expect(bad.status).toBe(401);
  });

  it('wrong role -> 403 ROLE_REQUIRED', async () => {
    const res = await t.http.get('/api/me/reservations').set('Cookie', COOKIE.provider);
    expect(res.status).toBe(403);
    expect(res.body.error).toBe('ROLE_REQUIRED');
  });

  it('positive results are cached, negatives are not', async () => {
    const cookie = 'better-auth.session_token=consumer; theme=dark';
    const count = () => t.fakes.auth.callsTo('validateSession').length;
    const start = count();
    await t.http.get('/api/accounts/me').set('Cookie', cookie);
    await t.http.get('/api/accounts/me').set('Cookie', 'better-auth.session_token=consumer; theme=light');
    expect(count() - start).toBe(1);
    const bogus = 'better-auth.session_token=bogus2';
    await t.http.get('/api/accounts/me').set('Cookie', bogus);
    await t.http.get('/api/accounts/me').set('Cookie', bogus);
    expect(count() - start).toBe(3);
  });

  it('a session without a role (not onboarded yet) is not cached', async () => {
    const count = () => t.fakes.auth.callsTo('validateSession').length;
    const start = count();
    await t.http.get('/api/accounts/me').set('Cookie', COOKIE.newUser);
    await t.http.get('/api/accounts/me').set('Cookie', COOKIE.newUser);
    expect(count() - start).toBe(2);
  });

  it('sign-out through the proxy drops the cached session', async () => {
    const cookie = 'better-auth.session_token=provider';
    const count = () => t.fakes.auth.callsTo('validateSession').length;
    await t.http.get('/api/provider/settings').set('Cookie', cookie);
    const afterFirst = count();
    await t.http.get('/api/provider/settings').set('Cookie', cookie);
    expect(count()).toBe(afterFirst);
    await t.http.post('/api/auth/sign-out').set('Origin', ORIGIN).set('Cookie', cookie).send({});
    await t.http.get('/api/provider/settings').set('Cookie', cookie);
    expect(count()).toBe(afterFirst + 1);
  });

  it('the cache expires (SESSION_CACHE_TTL_MS)', async () => {
    const t2 = await createTestApp({}, {SESSION_CACHE_TTL_MS: '50'});
    await t2.http.get('/api/provider/settings').set('Cookie', COOKIE.provider);
    await new Promise((r) => setTimeout(r, 120));
    await t2.http.get('/api/provider/settings').set('Cookie', COOKIE.provider);
    expect(t2.fakes.auth.callsTo('validateSession')).toHaveLength(2);
    await closeTestApp(t2);
  });
});

describe('auth proxy', () => {
  it('forwards the request to AUTH_HTTP_URL with the path, body and cookie, adds X-Forwarded-*', async () => {
    const res = await t.http
      .post('/api/auth/sign-in/email')
      .set('Origin', ORIGIN)
      .set('Cookie', 'a=b')
      .set('X-Forwarded-For', '9.9.9.9')
      .send({email: 'x@y.test', password: 'pw'});
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ok: true});
    const seen = t.fakes.authHttp.at(-1)!;
    expect(seen.method).toBe('POST');
    expect(seen.url).toBe('/api/auth/sign-in/email');
    expect(JSON.parse(seen.body)).toEqual({email: 'x@y.test', password: 'pw'});
    expect(seen.headers.cookie).toBe('a=b');
    expect(seen.headers.origin).toBe(ORIGIN);
    expect(String(seen.headers['x-forwarded-for'])).toMatch(/^9\.9\.9\.9,/);
    expect(seen.headers['x-forwarded-proto']).toBe('http');
    expect(seen.headers['x-forwarded-host']).toBeTruthy();
  });

  it('keeps every Set-Cookie header (with HttpOnly / SameSite)', async () => {
    const res = await t.http.post('/api/auth/sign-in/email').set('Origin', ORIGIN).send({});
    const cookies = res.headers['set-cookie'] as unknown as string[];
    expect(cookies).toHaveLength(2);
    expect(cookies[0]).toMatch(/session_token=consumer.*HttpOnly.*SameSite=Lax/i);
  });

  it('rewrites a Better Auth 429 to the standard body with Retry-After', async () => {
    const res = await t.http.post('/api/auth/limited').set('Origin', ORIGIN).send({});
    expect(res.status).toBe(429);
    expect(res.body).toEqual({error: 'RATE_LIMITED', message: 'Too many attempts, try again in a minute'});
    expect(Number(res.headers['retry-after'])).toBeGreaterThan(0);
  });

  it('caps the body at 100kb (413 PAYLOAD_TOO_LARGE)', async () => {
    const big = await t.http.post('/api/auth/sign-in/email').set('Origin', ORIGIN).send({password: 'x'.repeat(300_000)});
    expect(big.status).toBe(413);
    expect(big.body).toEqual({error: 'PAYLOAD_TOO_LARGE', message: expect.any(String)});
  });

  it('auth service down -> 503 UPSTREAM_UNAVAILABLE', async () => {
    const probe = createServer();
    await new Promise<void>((r) => probe.listen(0, '127.0.0.1', r));
    const closedPort = (probe.address() as AddressInfo).port;
    await new Promise<void>((r) => probe.close(() => r()));
    const t2 = await createTestApp({}, {AUTH_HTTP_URL: `http://127.0.0.1:${closedPort}`});
    const down = await t2.http.get('/api/auth/get-session');
    expect(down.status).toBe(503);
    expect(down.body.error).toBe('UPSTREAM_UNAVAILABLE');
    await closeTestApp(t2);
  });
});

describe('http hardening (ported from the monolith security e2e)', () => {
  it('oversized JSON on an app route -> 413 in the standard shape', async () => {
    const res = await t.http.post('/api/accounts/onboarding').set('Cookie', COOKIE.newUser).send({role: 'CONSUMER', pad: 'x'.repeat(300_000)});
    expect(res.status).toBe(413);
    expect(res.body).toEqual({error: 'PAYLOAD_TOO_LARGE', message: expect.any(String)});
  });

  it('malformed JSON -> 400 without leaking internals; text/plain bodies are never parsed', async () => {
    const res = await t.http.post('/api/accounts/onboarding').set('Cookie', COOKIE.newUser).set('Content-Type', 'application/json').send('{"role": ');
    expect(res.status).toBe(400);
    expect(res.body).toEqual({error: expect.stringMatching(/^(HTTP_400|INVALID_JSON)$/), message: expect.any(String)});
    expect(JSON.stringify(res.body)).not.toMatch(/at \w+|node_modules|SELECT |stack/i);
    const form = await t.http.post('/api/accounts/onboarding').set('Cookie', COOKIE.newUser).set('Origin', 'https://evil.example').set('Content-Type', 'text/plain').send('{"role":"CONSUMER"}');
    expect(form.status).toBe(400);
  });

  it('no x-powered-by; security headers set', async () => {
    const res = await t.http.get('/api/health');
    expect(res.headers['x-powered-by']).toBeUndefined();
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(res.headers['x-frame-options']).toBe('DENY');
  });

  it('CORS allows only FRONTEND_ORIGIN', async () => {
    const ok = await supertest(t.server).options('/api/health').set('Origin', ORIGIN).set('Access-Control-Request-Method', 'GET');
    expect(ok.headers['access-control-allow-origin']).toBe(ORIGIN);
    expect(ok.headers['access-control-allow-credentials']).toBe('true');
    const evil = await supertest(t.server).options('/api/health').set('Origin', 'https://evil.example').set('Access-Control-Request-Method', 'GET');
    expect(evil.headers['access-control-allow-origin']).toBeUndefined();
    const evilGet = await t.http.get('/api/health').set('Origin', 'https://evil.example');
    expect(evilGet.headers['access-control-allow-origin']).toBeUndefined();
  });

  it('hostile path params and query values never produce a 500', async () => {
    const hostile = ["' OR 1=1 --", 'x'.repeat(5000), '%00', '../../etc/passwd', 'null'];
    for (const v of hostile) {
      const enc = encodeURIComponent(v);
      for (const res of [
        await t.http.get(`/api/providers/${enc}`),
        await t.http.get(`/api/providers/${enc}/ratings`),
        await t.http.get(`/api/providers?query=${enc}&page=${enc}`),
        await t.http.delete(`/api/provider/exceptions/${enc}`).set('Cookie', COOKIE.provider),
      ]) {
        expect(res.status, v.slice(0, 20)).toBeLessThan(500);
        expect(JSON.stringify(res.body)).not.toMatch(/node_modules|SELECT |prisma|stack/i);
      }
    }
  });
});

describe('health', () => {
  it('GET /api/health is cheap and anonymous', async () => {
    const res = await t.http.get('/api/health');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({status: 'ok'});
  });

  it('GET /api/health/ready checks all four services; 503 when one is down', async () => {
    const ok = await t.http.get('/api/health/ready');
    expect(ok.status).toBe(200);
    expect(ok.body).toEqual({status: 'ok', checks: {auth: 'up', catalog: 'up', reservation: 'up', payment: 'up'}});
    const t2 = await createTestApp();
    await t2.fakes.payment.stop();
    const down = await t2.http.get('/api/health/ready');
    expect(down.status).toBe(503);
    expect(down.body.status).toBe('error');
    expect(down.body.checks.payment).toMatch(/^down/);
    expect(down.body.checks.auth).toBe('up');
    await t2.app.close();
    await Promise.all([t2.fakes.auth.stop(), t2.fakes.catalog.stop(), t2.fakes.reservation.stop()]);
  });
});

describe('rate limiting', () => {
  it('429 RATE_LIMITED with Retry-After per account; counters are per account; slots per IP; health exempt', async () => {
    const t2 = await createTestApp(
      {reservation: {getSlots: () => ({providerTz: 'UTC', tz: 'UTC', durationMin: 1, bufferMin: 0, slots: []})}},
      {RATE_LIMIT_ENABLED: 'true', RATE_LIMIT_SENSITIVE_PER_MIN: '2', RATE_LIMIT_SLOTS_PER_MIN: '2'},
    );
    try {
      const rate = (cookie: string) =>
        t2.http.post('/api/reservations/00000000-0000-4000-8000-000000000000/rating').set('Cookie', cookie).send({score: 5});
      expect((await rate(COOKIE.consumer)).status).not.toBe(429);
      expect((await rate(COOKIE.consumer)).status).not.toBe(429);
      const blocked = await rate(COOKIE.consumer);
      expect(blocked.status).toBe(429);
      expect(blocked.body).toEqual({error: 'RATE_LIMITED', message: expect.any(String)});
      expect(Number(blocked.headers['retry-after'])).toBeGreaterThan(0);
      expect((await rate(COOKIE.other)).status).not.toBe(429);

      const q = '/api/providers/mila/slots?serviceIds=55555555-5555-4555-8555-555555555555&from=2030-01-10&to=2030-01-10';
      const slot = (ip: string) => t2.http.get(q).set('X-Forwarded-For', ip);
      expect((await slot('1.1.1.1')).status).toBe(200);
      expect((await slot('1.1.1.1')).status).toBe(200);
      // X-Forwarded-For is only honoured with TRUST_PROXY, so every test request shares the loopback address
      expect((await slot('2.2.2.2')).status).toBe(429);

      for (let i = 0; i < 5; i++) expect((await t2.http.get('/api/health')).status).toBe(200);
    } finally {
      await closeTestApp(t2);
    }
  });

  it('with TRUST_PROXY the slot limiter keys on the forwarded client address', async () => {
    const t2 = await createTestApp(
      {reservation: {getSlots: () => ({providerTz: 'UTC', tz: 'UTC', durationMin: 1, bufferMin: 0, slots: []})}},
      {RATE_LIMIT_ENABLED: 'true', RATE_LIMIT_SLOTS_PER_MIN: '1', TRUST_PROXY: '1'},
    );
    try {
      const q = '/api/providers/mila/slots?serviceIds=55555555-5555-4555-8555-555555555555&from=2030-01-10&to=2030-01-10';
      expect((await t2.http.get(q).set('X-Forwarded-For', '3.3.3.3')).status).toBe(200);
      expect((await t2.http.get(q).set('X-Forwarded-For', '3.3.3.3')).status).toBe(429);
      expect((await t2.http.get(q).set('X-Forwarded-For', '4.4.4.4')).status).toBe(200);
    } finally {
      await closeTestApp(t2);
    }
  });
});
