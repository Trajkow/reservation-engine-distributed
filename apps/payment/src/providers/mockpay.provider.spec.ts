import {AppError} from '@rd/service-kit';
import {describe, expect, it} from 'vitest';
import {MockPayProvider} from './mockpay.provider.js';
import {checkSignature, signatureHeader, signPayload} from './mockpay.signature.js';
import {checkoutRedirects, ProviderError} from './provider.js';

const SECRET = 'secret-1234';
const NOW = 1_800_000_000_000;
const T = NOW / 1000;

const provider = (fetchImpl?: typeof fetch) =>
  new MockPayProvider({
    apiUrl: 'http://mockpay:3060/',
    apiKey: 'key-123456',
    webhookSecret: SECRET,
    webPublicUrl: 'http://localhost:3001/',
    fetch: fetchImpl,
    now: () => NOW,
  });

const signed = (body: unknown, t = T, secret = SECRET) => {
  const raw = Buffer.from(JSON.stringify(body));
  return {raw, headers: {'mockpay-signature': signatureHeader(secret, t, raw)}};
};

describe('MockPay-Signature', () => {
  const body = Buffer.from('{"id":"evt_1"}');
  const header = signatureHeader(SECRET, T, body);

  it('is t=<unix>,v1=hex(hmac_sha256(secret, "<t>.<body>"))', () => {
    expect(header).toBe(`t=${T},v1=${signPayload(SECRET, T, body)}`);
    expect(header).toMatch(/^t=\d+,v1=[0-9a-f]{64}$/);
    expect(checkSignature(SECRET, body, header, NOW)).toBe('ok');
  });
  it('rejects a wrong secret, a changed body and a changed timestamp', () => {
    expect(checkSignature('other-secret', body, header, NOW)).toBe('mismatch');
    expect(checkSignature(SECRET, Buffer.from('{"id":"evt_2"}'), header, NOW)).toBe('mismatch');
    const moved = header.replace(`t=${T}`, `t=${T + 1}`);
    expect(checkSignature(SECRET, body, moved, NOW)).toBe('mismatch');
  });
  it('accepts a timestamp within 300 s and rejects one outside (both directions)', () => {
    for (const delta of [-300, 300, 0]) {
      const h = signatureHeader(SECRET, T + delta, body);
      expect(checkSignature(SECRET, body, h, NOW)).toBe('ok');
    }
    for (const delta of [-301, 301, -3600]) {
      const h = signatureHeader(SECRET, T + delta, body);
      expect(checkSignature(SECRET, body, h, NOW)).toBe('expired');
    }
  });
  it('rejects a missing or malformed header', () => {
    expect(checkSignature(SECRET, body, undefined, NOW)).toBe('missing');
    expect(checkSignature(SECRET, body, '', NOW)).toBe('missing');
    for (const bad of ['deadbeef', `t=${T}`, `v1=${'a'.repeat(64)}`, `t=abc,v1=${'a'.repeat(64)}`, `t=${T},v1=zz`, `t=${T},v1=abcd`]) {
      expect(checkSignature(SECRET, body, bad, NOW)).toBe('malformed');
    }
  });
  it('accepts any matching v1 when several are present', () => {
    const h = `t=${T},v1=${'0'.repeat(64)},v1=${signPayload(SECRET, T, body)}`;
    expect(checkSignature(SECRET, body, h, NOW)).toBe('ok');
  });
});

describe('MockPayProvider.parseWebhook', () => {
  const envelope = (type: string, data: Record<string, unknown>, id = 'evt_abc') => ({
    id,
    type,
    createdAt: '2026-11-10T10:00:00.000Z',
    data,
  });
  const checkout = {sessionId: 'cs_1', reference: 'pay-1', amount: '20.00', currency: 'EUR'};

  it('maps checkout.succeeded to succeeded with the provider payment id', () => {
    const {raw, headers} = signed(envelope('checkout.succeeded', {...checkout, paymentId: 'pi_9', failureCode: null}));
    expect(provider().parseWebhook(raw, headers)).toEqual({
      eventId: 'evt_abc',
      sessionId: 'cs_1',
      kind: 'succeeded',
      amount: '20.00',
      currency: 'EUR',
      occurredAt: new Date('2026-11-10T10:00:00.000Z'),
      providerPaymentId: 'pi_9',
    });
  });
  it('maps checkout.failed and checkout.expired to failed', () => {
    for (const type of ['checkout.failed', 'checkout.expired']) {
      const {raw, headers} = signed(envelope(type, {...checkout, paymentId: null, failureCode: 'card_declined'}));
      expect(provider().parseWebhook(raw, headers)).toMatchObject({kind: 'failed', sessionId: 'cs_1', providerPaymentId: undefined});
    }
  });
  it('maps refund.succeeded to refunded with the refund id', () => {
    const {raw, headers} = signed(envelope('refund.succeeded', {refundId: 're_1', sessionId: 'cs_1', amount: '20.00', currency: 'MKD'}));
    expect(provider().parseWebhook(raw, headers)).toMatchObject({kind: 'refunded', providerRefundId: 're_1', currency: 'MKD', eventId: 'evt_abc'});
  });
  it('returns null for a valid event of an unknown type', () => {
    const {raw, headers} = signed(envelope('customer.created', {}));
    expect(provider().parseWebhook(raw, headers)).toBeNull();
  });
  it('401 for a bad signature, an old timestamp and no header', () => {
    const body = envelope('checkout.succeeded', checkout);
    const attempts = [signed(body, T, 'wrong-secret'), signed(body, T - 1000), {raw: Buffer.from(JSON.stringify(body)), headers: {}}];
    for (const {raw, headers} of attempts) {
      expect(() => provider().parseWebhook(raw, headers)).toThrowError(expect.objectContaining({code: 'UNAUTHENTICATED', httpStatus: 401}));
    }
  });
  it('400 for invalid JSON and for a body that does not fit the contract', () => {
    const raw = Buffer.from('not json');
    const headers = {'mockpay-signature': signatureHeader(SECRET, T, raw)};
    expect(() => provider().parseWebhook(raw, headers)).toThrowError(expect.objectContaining({code: 'INVALID_JSON'}));
    for (const body of [{nope: true}, envelope('checkout.succeeded', {sessionId: 'cs_1'}), envelope('checkout.succeeded', {...checkout, amount: '20'})]) {
      const s = signed(body);
      const err = (() => {
        try {
          provider().parseWebhook(s.raw, s.headers);
        } catch (e) {
          return e;
        }
      })();
      expect(err).toBeInstanceOf(AppError);
      expect((err as AppError).httpStatus).toBe(400);
    }
  });
});

describe('MockPayProvider HTTP client', () => {
  type Call = {url: string; init: RequestInit};
  const fakeFetch = (respond: (c: Call) => Response | Promise<Response>) => {
    const calls: Call[] = [];
    const impl = (async (url: string, init: RequestInit) => {
      const c = {url, init};
      calls.push(c);
      return respond(c);
    }) as unknown as typeof fetch;
    return {calls, impl};
  };
  const json = (status: number, body: unknown) => new Response(JSON.stringify(body), {status, headers: {'content-type': 'application/json'}});

  it('createCheckout: bearer key, Idempotency-Key = payment id, contract body, redirects from WEB_PUBLIC_URL', async () => {
    const {calls, impl} = fakeFetch(() => json(201, {id: 'cs_abc', url: 'http://localhost:3060/checkout/cs_abc', status: 'open'}));
    const out = await provider(impl).createCheckout({
      paymentId: 'pay-1',
      amount: '20.00',
      currency: 'EUR',
      reservationId: 'res-1',
      expiresAt: new Date('2026-11-10T10:15:00.000Z'),
    });
    expect(out).toEqual({sessionId: 'cs_abc', url: 'http://localhost:3060/checkout/cs_abc'});
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe('http://mockpay:3060/v1/checkout/sessions');
    expect(calls[0].init.method).toBe('POST');
    expect(calls[0].init.headers).toMatchObject({authorization: 'Bearer key-123456', 'idempotency-key': 'pay-1', 'content-type': 'application/json'});
    expect(JSON.parse(calls[0].init.body as string)).toEqual({
      amount: '20.00',
      currency: 'EUR',
      reference: 'pay-1',
      reservationId: 'res-1',
      successUrl: 'http://localhost:3001/me/reservations?paid=res-1',
      cancelUrl: 'http://localhost:3001/me/reservations?declined=res-1',
      expiresAt: '2026-11-10T10:15:00.000Z',
    });
    expect(calls[0].init.signal).toBeInstanceOf(AbortSignal);
  });

  it('refund: Idempotency-Key = refund id', async () => {
    const {calls, impl} = fakeFetch(() => json(201, {id: 're_1', sessionId: 'cs_1', amount: '20.00', currency: 'EUR', status: 'pending'}));
    const out = await provider(impl).refund({refundId: 'ref-9', sessionId: 'cs_1', amount: '20.00', currency: 'EUR'});
    expect(out).toEqual({providerRefundId: 're_1'});
    expect(calls[0].url).toBe('http://mockpay:3060/v1/refunds');
    expect(calls[0].init.headers).toMatchObject({'idempotency-key': 'ref-9'});
    expect(JSON.parse(calls[0].init.body as string)).toEqual({sessionId: 'cs_1', amount: '20.00', currency: 'EUR'});
  });

  it('expireCheckout treats 409 SESSION_CLOSED as done', async () => {
    const {calls, impl} = fakeFetch(() => json(409, {error: 'SESSION_CLOSED'}));
    await expect(provider(impl).expireCheckout('cs_1')).resolves.toBeUndefined();
    expect(calls[0].url).toBe('http://mockpay:3060/v1/checkout/sessions/cs_1/expire');
  });

  it('classifies failures: network, timeout, 5xx, 401 and 429 are retryable; 400/409/422 are not', async () => {
    const attempt = async (impl: typeof fetch) => {
      try {
        await provider(impl).refund({refundId: 'r', sessionId: 's', amount: '1.00', currency: 'EUR'});
      } catch (e) {
        return e as ProviderError;
      }
      throw new Error('expected a failure');
    };
    for (const status of [500, 503, 401, 429]) {
      expect((await attempt(fakeFetch(() => json(status, {error: 'X'})).impl)).retryable).toBe(true);
    }
    for (const status of [400, 409, 422]) {
      const err = await attempt(fakeFetch(() => json(status, {error: 'REFUND_EXCEEDS_PAYMENT'})).impl);
      expect(err).toMatchObject({retryable: false, status});
      expect(err.message).toContain('REFUND_EXCEEDS_PAYMENT');
    }
    const refused = await attempt((async () => {
      throw new TypeError('fetch failed');
    }) as unknown as typeof fetch);
    expect(refused).toMatchObject({retryable: true});
    const timeout = await attempt((async () => {
      throw Object.assign(new Error('timed out'), {name: 'TimeoutError'});
    }) as unknown as typeof fetch);
    expect(timeout.message).toContain('timed out');
  });

  it('expireOnCancel is false for MockPay (late payments stay possible)', () => {
    expect(provider().expireOnCancel).toBe(false);
    expect(provider().name).toBe('mockpay');
  });
});

describe('checkoutRedirects', () => {
  it('builds the success and cancel urls from WEB_PUBLIC_URL', () => {
    expect(checkoutRedirects('http://localhost:3001', 'abc-1')).toEqual({
      successUrl: 'http://localhost:3001/me/reservations?paid=abc-1',
      cancelUrl: 'http://localhost:3001/me/reservations?declined=abc-1',
    });
    expect(checkoutRedirects('https://web.example.com/', 'x y').successUrl).toBe('https://web.example.com/me/reservations?paid=x%20y');
  });
});
