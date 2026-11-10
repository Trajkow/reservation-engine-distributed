import {createServer, type Server} from 'node:http';
import type {AddressInfo} from 'node:net';
import type {NestExpressApplication} from '@nestjs/platform-express';
import {afterAll, beforeAll, beforeEach, describe, expect, it} from 'vitest';
import {createApp} from '../src/bootstrap.js';
import {loadConfig} from '../src/config.js';
import {verifySignature} from '../src/signature.js';

const API_KEY = 'e2e-api-key-123';
const SECRET = 'e2e-webhook-secret';

type Received = {headers: Record<string, string | string[] | undefined>; raw: string; json: any};

let receiver: Server;
let received: Received[];
/** Status codes to answer with per session id, in order; 200 once exhausted. */
let scripts: Map<string, number[]>;
let app: NestExpressApplication;
let base: string;
let seq = 0;

beforeAll(async () => {
  receiver = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      received.push({headers: req.headers, raw, json: JSON.parse(raw)});
      res.writeHead(scripts.get(received.at(-1)!.json.data?.sessionId)?.shift() ?? 200).end('{}');
    });
  });
  await new Promise<void>((r) => receiver.listen(0, '127.0.0.1', r));
  const receiverPort = (receiver.address() as AddressInfo).port;

  const config = loadConfig({
    NODE_ENV: 'test',
    HTTP_PORT: '0',
    MOCKPAY_API_KEY: API_KEY,
    MOCKPAY_WEBHOOK_SECRET: SECRET,
    MOCKPAY_WEBHOOK_URL: `http://127.0.0.1:${receiverPort}/webhooks/mockpay`,
    MOCKPAY_BACKOFF_SCALE: '0.01', // 2 s -> 20 ms, 5 s -> 50 ms
    MOCKPAY_REFUND_DELAY_MS: '30',
    MOCKPAY_SLOW_DELAY_S: '0.2',
  });
  app = await createApp(config);
  await app.listen(0, '127.0.0.1');
  base = `http://127.0.0.1:${(app.getHttpServer().address() as AddressInfo).port}`;
});

afterAll(async () => {
  await app?.close();
  await new Promise((r) => receiver?.close(r));
});

beforeEach(() => {
  received = [];
  scripts = new Map();
});

const api = (path: string, init: RequestInit & {key?: string; idem?: string; json?: unknown} = {}) => {
  const headers: Record<string, string> = {'content-type': 'application/json'};
  if (init.key !== '') headers.authorization = `Bearer ${init.key ?? API_KEY}`;
  if (init.idem) headers['idempotency-key'] = init.idem;
  return fetch(`${base}${path}`, {
    method: init.method ?? (init.json ? 'POST' : 'GET'),
    headers,
    body: init.json ? JSON.stringify(init.json) : undefined,
    redirect: 'manual',
  });
};

const sessionBody = (reference: string) => ({
  amount: '20.00',
  currency: 'EUR',
  reference,
  reservationId: '11111111-1111-4111-8111-111111111111',
  successUrl: 'http://web.test/me/reservations?paid=r1',
  cancelUrl: 'http://web.test/me/reservations?declined=r1',
  expiresAt: '2030-01-01T00:00:00.000Z',
});

async function newSession() {
  const ref = `pay-${++seq}`;
  const res = await api('/v1/checkout/sessions', {idem: ref, json: sessionBody(ref)});
  expect(res.status).toBe(201);
  return {ref, ...((await res.json()) as {id: string; url: string; status: string})};
}

const demoPay = (id: string, json: Record<string, unknown>) => api(`/demo/sessions/${id}/pay`, {json});

async function until<T>(fn: () => T | Promise<T>, ms = 20000): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > end) throw new Error('timed out');
    await new Promise((r) => setTimeout(r, 20));
  }
}

/** Webhooks received for one session, in arrival order (late deliveries of other tests are ignored). */
const hooksOf = (sessionId: string) => received.filter((r) => r.json.data?.sessionId === sessionId);

const deliveriesOf = async (id: string) => ((await (await api(`/demo/sessions/${id}`)).json()) as any).deliveries as any[];

describe('provider API', () => {
  it('requires the bearer key', async () => {
    const res = await api('/v1/checkout/sessions', {key: 'wrong-key-000', idem: 'x', json: sessionBody('x')});
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({error: 'UNAUTHENTICATED'});
    expect((await api('/v1/checkout/sessions/cs_x', {key: ''})).status).toBe(401);
  });

  it('creates idempotently: 201 then 200, 409 on a different body, 400 on bad input, 404 unknown', async () => {
    const s = await newSession();
    expect(s.url).toBe(`http://localhost:3060/checkout/${s.id}`);
    expect(s.status).toBe('open');
    const replay = await api('/v1/checkout/sessions', {idem: s.ref, json: sessionBody(s.ref)});
    expect(replay.status).toBe(200);
    expect(((await replay.json()) as {id: string}).id).toBe(s.id);
    const clash = await api('/v1/checkout/sessions', {idem: s.ref, json: {...sessionBody(s.ref), amount: '1.00'}});
    expect(clash.status).toBe(409);
    expect(await clash.json()).toEqual({error: 'IDEMPOTENCY_KEY_REUSED'});
    const bad = await api('/v1/checkout/sessions', {idem: 'bad', json: {amount: 'x'}});
    expect(bad.status).toBe(400);
    expect(((await bad.json()) as any).error).toBe('VALIDATION_FAILED');
    expect((await api('/v1/checkout/sessions', {json: sessionBody('nokey')})).status).toBe(400);
    const missing = await api('/v1/checkout/sessions/cs_missing');
    expect(missing.status).toBe(404);
    expect(await missing.json()).toEqual({error: 'NOT_FOUND'});
  });

  it('serves /health', async () => {
    const res = await fetch(`${base}/health`);
    expect(res.status).toBe(200);
    expect(((await res.json()) as any).status).toBe('ok');
  });
});

describe('webhook delivery', () => {
  it('500, 500, then 200: three attempts recorded, delivered once, signature verifies', async () => {
    const s = await newSession();
    scripts.set(s.id, [500, 500]);
    const res = await demoPay(s.id, {card: '4242 4242 4242 4242'});
    expect(res.status).toBe(200);
    const {outcome, eventId} = (await res.json()) as {outcome: string; eventId: string};
    expect(outcome).toBe('succeeded');

    await until(async () => (await deliveriesOf(s.id)).every((d) => d.status === 'delivered'));
    const [delivery] = await deliveriesOf(s.id);
    expect(delivery.eventId).toBe(eventId);
    expect(delivery.attempts.map((a: any) => a.statusCode)).toEqual([500, 500, 200]);
    const got = hooksOf(s.id);
    expect(got).toHaveLength(3);
    // same event id and same bytes on every attempt, fresh signature each time
    expect(new Set(got.map((r) => r.raw)).size).toBe(1);
    for (const r of got) {
      expect(r.headers['content-type']).toContain('application/json');
      expect(verifySignature(SECRET, r.raw, r.headers['mockpay-signature'] as string)).toBe(true);
      expect(verifySignature('wrong-secret-0', r.raw, r.headers['mockpay-signature'] as string)).toBe(false);
    }
    expect(got[0]!.json).toMatchObject({
      id: eventId,
      type: 'checkout.succeeded',
      data: {sessionId: s.id, reference: s.ref, amount: '20.00', currency: 'EUR', failureCode: null},
    });
    expect(got[0]!.json.data.paymentId).toMatch(/^pi_/);
    // nothing else arrives afterwards
    await new Promise((r) => setTimeout(r, 200));
    expect(hooksOf(s.id)).toHaveLength(3);
  });

  it('a declined card sends checkout.failed', async () => {
    const s = await newSession();
    const res = await demoPay(s.id, {card: '4000000000009995'});
    expect(((await res.json()) as any).outcome).toBe('failed');
    await until(() => hooksOf(s.id).length === 1);
    expect(hooksOf(s.id)[0]!.json).toMatchObject({type: 'checkout.failed', data: {failureCode: 'insufficient_funds', paymentId: null}});
  });

  it('duplicate control: same event id twice', async () => {
    const s = await newSession();
    await demoPay(s.id, {card: '4242424242424242', duplicate: true});
    await until(() => hooksOf(s.id).length === 2);
    const got = hooksOf(s.id);
    expect(got[0]!.json.id).toBe(got[1]!.json.id);
    expect(got.map((r) => r.json.type)).toEqual(['checkout.succeeded', 'checkout.succeeded']);
  });

  it('out-of-order control: success then a stale failure created earlier', async () => {
    const s = await newSession();
    await demoPay(s.id, {card: '4242424242424242', outOfOrder: true});
    await until(() => hooksOf(s.id).length === 2);
    const got = hooksOf(s.id);
    // The stale failure is queued only after the success was delivered, so it arrives second.
    expect(got.map((r) => r.json.type)).toEqual(['checkout.succeeded', 'checkout.failed']);
    const success = got.find((r) => r.json.type === 'checkout.succeeded')!.json;
    const stale = got.find((r) => r.json.type === 'checkout.failed')!.json;
    expect(Date.parse(stale.createdAt)).toBeLessThan(Date.parse(success.createdAt));
    expect(stale.id).not.toBe(success.id);
  });

  it('out-of-order control: the stale failure waits until the success got a 2xx', async () => {
    const s = await newSession();
    scripts.set(s.id, [500, 500]); // success fails twice first
    await demoPay(s.id, {card: '4242424242424242', outOfOrder: true});
    await until(() => hooksOf(s.id).length === 4);
    expect(hooksOf(s.id).map((r) => r.json.type)).toEqual([
      'checkout.succeeded',
      'checkout.succeeded',
      'checkout.succeeded',
      'checkout.failed',
    ]);
  });

  it('delay control holds the first attempt back', async () => {
    const s = await newSession();
    const start = Date.now();
    await demoPay(s.id, {card: '4242424242424242', delaySeconds: 0.3});
    expect(hooksOf(s.id)).toHaveLength(0);
    await until(() => hooksOf(s.id).length === 1);
    expect(Date.now() - start).toBeGreaterThanOrEqual(250);
  });

  it('slow-bank card delays the webhook', async () => {
    const s = await newSession();
    await demoPay(s.id, {card: '4000000000000077'});
    expect(hooksOf(s.id)).toHaveLength(0);
    await until(() => hooksOf(s.id).length === 1);
    expect(hooksOf(s.id)[0]!.json.type).toBe('checkout.succeeded');
  });

  it('expire sends checkout.expired once; a paid session answers 409', async () => {
    const s = await newSession();
    for (let i = 0; i < 2; i++) {
      const res = await api(`/v1/checkout/sessions/${s.id}/expire`, {method: 'POST'});
      expect(res.status).toBe(200);
      expect(((await res.json()) as any).status).toBe('expired');
    }
    await until(() => hooksOf(s.id).length >= 1);
    await new Promise((r) => setTimeout(r, 100));
    expect(hooksOf(s.id).map((r) => r.json.type)).toEqual(['checkout.expired']);
    const paid = await newSession();
    await demoPay(paid.id, {card: '4242424242424242'});
    const res = await api(`/v1/checkout/sessions/${paid.id}/expire`, {method: 'POST'});
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({error: 'SESSION_CLOSED'});
  });
});

describe('refunds', () => {
  it('refund -> pending, then a signed refund.succeeded webhook; limits enforced', async () => {
    const s = await newSession();
    expect(((await (await api('/v1/refunds', {idem: 'rf-0', json: {sessionId: s.id, amount: '5.00', currency: 'EUR'}})).json()) as any).error).toBe(
      'SESSION_NOT_PAID',
    );
    await demoPay(s.id, {card: '4242424242424242'});
    await until(() => hooksOf(s.id).some((r) => r.json.type === 'checkout.succeeded'));

    const res = await api('/v1/refunds', {idem: 'rf-1', json: {sessionId: s.id, amount: '20.00', currency: 'EUR'}});
    expect(res.status).toBe(201);
    const refund = (await res.json()) as {id: string; status: string};
    expect(refund).toMatchObject({sessionId: s.id, amount: '20.00', currency: 'EUR', status: 'pending'});
    expect(refund.id).toMatch(/^re_/);

    const replay = await api('/v1/refunds', {idem: 'rf-1', json: {sessionId: s.id, amount: '20.00', currency: 'EUR'}});
    expect(replay.status).toBe(200);
    expect(((await replay.json()) as any).id).toBe(refund.id);

    const over = await api('/v1/refunds', {idem: 'rf-2', json: {sessionId: s.id, amount: '0.01', currency: 'EUR'}});
    expect(over.status).toBe(422);
    expect(await over.json()).toEqual({error: 'REFUND_EXCEEDS_PAYMENT'});

    const hook = await until(() => hooksOf(s.id).find((r) => r.json.type === 'refund.succeeded'));
    expect(verifySignature(SECRET, hook.raw, hook.headers['mockpay-signature'] as string)).toBe(true);
    expect(hook.json.type).toBe('refund.succeeded');
    expect(hook.json.data).toEqual({refundId: refund.id, sessionId: s.id, amount: '20.00', currency: 'EUR'});
    const state = (await (await api(`/demo/sessions/${s.id}`)).json()) as any;
    expect(state.refunds).toMatchObject([{id: refund.id, status: 'succeeded'}]);
  });
});

describe('checkout page and dashboard', () => {
  it('renders the form with the test-card table, accepts a card and redirects (303)', async () => {
    const s = await newSession();
    const html = await (await fetch(`${base}/checkout/${s.id}`)).text();
    expect(html).toContain('4242 4242 4242 4242');
    expect(html).toContain('Demo controls');
    expect(html).toContain('width=device-width');

    const post = (form: Record<string, string>) =>
      fetch(`${base}/checkout/${s.id}`, {
        method: 'POST',
        headers: {'content-type': 'application/x-www-form-urlencoded'},
        body: new URLSearchParams(form),
        redirect: 'manual',
      });
    const unknown = await post({card: '1111 1111 1111 1111', exp: '12/40', cvc: '123'});
    expect(unknown.status).toBe(422);
    expect(await unknown.text()).toContain('Unknown test card');
    expect(hooksOf(s.id)).toHaveLength(0);

    const ok = await post({card: '4242 4242 4242 4242', exp: '12/40', cvc: '123', duplicate: '1'});
    expect(ok.status).toBe(303);
    expect(ok.headers.get('location')).toBe('http://web.test/me/reservations?paid=r1');
    await until(() => hooksOf(s.id).length === 2);

    const declined = await newSession();
    const no = await fetch(`${base}/checkout/${declined.id}`, {
      method: 'POST',
      headers: {'content-type': 'application/x-www-form-urlencoded'},
      body: new URLSearchParams({card: '4000000000000002', exp: '12/40', cvc: '123'}),
      redirect: 'manual',
    });
    expect(no.status).toBe(303);
    expect(no.headers.get('location')).toBe('http://web.test/me/reservations?declined=r1');
  });

  it('lists sessions and deliveries on /dashboard and in /demo/state', async () => {
    const s = await newSession();
    await demoPay(s.id, {card: '4242424242424242'});
    await until(async () => (await deliveriesOf(s.id)).every((d) => d.status === 'delivered'));
    const html = await (await fetch(`${base}/dashboard`)).text();
    expect(html).toContain(s.id);
    expect(html).toContain('checkout.succeeded');
    expect(html).toContain('/dashboard?fragment=1');
    const state = (await (await api('/demo/state')).json()) as any;
    expect(state.sessions.some((x: any) => x.id === s.id)).toBe(true);
    expect(state.deliveries.some((d: any) => d.sessionId === s.id && d.status === 'delivered')).toBe(true);
  });
});

describe('demo controls off', () => {
  it('answers 404 on /demo/* and hides the panel', async () => {
    const off = await createApp(
      loadConfig({
        NODE_ENV: 'test',
        HTTP_PORT: '0',
        MOCKPAY_API_KEY: API_KEY,
        MOCKPAY_WEBHOOK_SECRET: SECRET,
        MOCKPAY_WEBHOOK_URL: 'http://127.0.0.1:9/x',
        MOCKPAY_DEMO_CONTROLS: 'false',
      }),
    );
    await off.listen(0, '127.0.0.1');
    try {
      const url = `http://127.0.0.1:${(off.getHttpServer().address() as AddressInfo).port}`;
      expect((await fetch(`${url}/demo/state`)).status).toBe(404);
      const created = await fetch(`${url}/v1/checkout/sessions`, {
        method: 'POST',
        headers: {authorization: `Bearer ${API_KEY}`, 'content-type': 'application/json', 'idempotency-key': 'off-1'},
        body: JSON.stringify(sessionBody('off-1')),
      });
      const {id} = (await created.json()) as {id: string};
      expect((await fetch(`${url}/demo/sessions/${id}/pay`, {method: 'POST'})).status).toBe(404);
      expect(await (await fetch(`${url}/checkout/${id}`)).text()).not.toContain('Demo controls');
    } finally {
      await off.close();
    }
  });
});
