import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';
import type {Config} from './config.js';
import type {DeliveryService, WebhookEvent} from './delivery.service.js';
import {ApiError} from './errors.js';
import {ProviderService} from './provider.service.js';

const config = {
  MOCKPAY_PUBLIC_URL: 'http://localhost:3060',
  MOCKPAY_SLOW_DELAY_S: 20,
  MOCKPAY_REFUND_DELAY_MS: 10,
} as Config;

const body = {
  amount: '20.00',
  currency: 'EUR',
  reference: 'pay-1',
  reservationId: 'res-1',
  successUrl: 'http://web/ok',
  cancelUrl: 'http://web/no',
  expiresAt: '2030-01-01T00:00:00.000Z',
};

const OK_CARD = {card: '4242424242424242', duplicate: false, delaySeconds: 0, outOfOrder: false};

let sent: {event: WebhookEvent; delayMs: number}[];
let hooks: (() => void)[];
let provider: ProviderService;

beforeEach(() => {
  sent = [];
  hooks = [];
  const deliveries = {
    enqueue: (event: WebhookEvent, delayMs = 0, onDelivered?: () => void) => {
      sent.push({event, delayMs});
      if (onDelivered) hooks.push(onDelivered);
    },
  } as unknown as DeliveryService;
  provider = new ProviderService(config, deliveries);
});

afterEach(() => provider.onModuleDestroy());

const code = (fn: () => unknown) => {
  try {
    fn();
  } catch (e) {
    return e instanceof ApiError ? `${e.getStatus()} ${e.code}` : String(e);
  }
  return 'no error';
};

let n = 0;
const open = () => provider.createSession(`k${++n}`, body).session;
const paid = () => {
  const s = open();
  provider.pay(s.id, OK_CARD);
  return s;
};

describe('idempotent session creation', () => {
  it('returns the same session for the same key and body', () => {
    const a = provider.createSession('k1', body);
    const b = provider.createSession('k1', {...body});
    expect(a.created).toBe(true);
    expect(b.created).toBe(false);
    expect(b.session.id).toBe(a.session.id);
    expect(a.session.id).toMatch(/^cs_[A-Za-z0-9_-]{24}$/);
  });

  it('409 when the key is reused with a different body', () => {
    provider.createSession('k1', body);
    expect(code(() => provider.createSession('k1', {...body, amount: '21.00'}))).toBe('409 IDEMPOTENCY_KEY_REUSED');
  });

  it('400 without a key or with an invalid body', () => {
    expect(code(() => provider.createSession(undefined, body))).toBe('400 VALIDATION_FAILED');
    expect(code(() => provider.createSession('k', {...body, amount: '20'}))).toBe('400 VALIDATION_FAILED');
    expect(code(() => provider.createSession('k', {...body, currency: 'USD'}))).toBe('400 VALIDATION_FAILED');
  });

  it('builds the public url from MOCKPAY_PUBLIC_URL', () => {
    const s = open();
    expect(provider.publicView(s)).toMatchObject({url: `http://localhost:3060/checkout/${s.id}`, status: 'open'});
  });
});

describe('card outcomes', () => {
  const pay = (card: string, extra = {}) => provider.pay(open().id, {...OK_CARD, card, ...extra});

  it('4242 succeeds and sends checkout.succeeded at once', () => {
    expect(pay('4242 4242 4242 4242').outcome).toBe('succeeded');
    expect(sent).toHaveLength(1);
    expect(sent[0]!.event.type).toBe('checkout.succeeded');
    expect(sent[0]!.delayMs).toBe(0);
    expect(sent[0]!.event.data).toMatchObject({reference: 'pay-1', amount: '20.00', failureCode: null});
    expect(sent[0]!.event.data.paymentId).toMatch(/^pi_[A-Za-z0-9_-]{24}$/);
    expect(sent[0]!.event.id).toMatch(/^evt_[A-Za-z0-9_-]{24}$/);
  });

  it('slow card delays the webhook by MOCKPAY_SLOW_DELAY_S', () => {
    expect(pay('4000000000000077').outcome).toBe('succeeded');
    expect(sent[0]!.delayMs).toBe(20_000);
  });

  it('declines with the failure code and no paymentId', () => {
    expect(pay('4000000000000002').outcome).toBe('failed');
    expect(sent[0]!.event.type).toBe('checkout.failed');
    expect(sent[0]!.event.data).toMatchObject({paymentId: null, failureCode: 'card_declined'});
    pay('4000000000009995');
    expect(sent[1]!.event.data).toMatchObject({failureCode: 'insufficient_funds'});
  });

  it('unknown card: error and no webhook, session stays open', () => {
    const s = open();
    expect(code(() => provider.pay(s.id, {...OK_CARD, card: '1111'}))).toBe('422 UNKNOWN_TEST_CARD');
    expect(sent).toHaveLength(0);
    expect(s.status).toBe('open');
  });

  it('duplicate sends the same event id twice', () => {
    pay('4242424242424242', {duplicate: true});
    expect(sent).toHaveLength(2);
    expect(sent[0]!.event.id).toBe(sent[1]!.event.id);
  });

  it('out of order sends an older checkout.failed after the success', () => {
    pay('4242424242424242', {outOfOrder: true});
    expect(sent.map((x) => x.event.type)).toEqual(['checkout.succeeded']); // the stale one waits for the 2xx
    hooks[0]!();
    expect(sent.map((x) => x.event.type)).toEqual(['checkout.succeeded', 'checkout.failed']);
    expect(Date.parse(sent[1]!.event.createdAt)).toBeLessThan(Date.parse(sent[0]!.event.createdAt));
    expect(sent[1]!.event.id).not.toBe(sent[0]!.event.id);
  });

  it('a past-expiresAt session is still payable, an explicitly expired one is not', () => {
    const late = provider.createSession('late', {...body, expiresAt: '2000-01-01T00:00:00.000Z'}).session;
    expect(provider.pay(late.id, OK_CARD).outcome).toBe('succeeded');
    const s = provider.createSession('other', body).session;
    provider.expire(s.id);
    expect(code(() => provider.pay(s.id, OK_CARD))).toBe('409 SESSION_CLOSED');
  });
});

describe('expire', () => {
  it('is idempotent and sends checkout.expired once', () => {
    const s = open();
    expect(provider.expire(s.id).status).toBe('expired');
    expect(provider.expire(s.id).status).toBe('expired');
    expect(sent.map((x) => x.event.type)).toEqual(['checkout.expired']);
  });

  it('409 on a paid session', () => {
    const s = paid();
    expect(code(() => provider.expire(s.id))).toBe('409 SESSION_CLOSED');
  });
});

describe('refunds', () => {
  const refundBody = (sessionId: string, amount = '5.00') => ({sessionId, amount, currency: 'EUR'});

  it('409 SESSION_NOT_PAID for an open session', () => {
    const s = open();
    expect(code(() => provider.createRefund('r1', refundBody(s.id)))).toBe('409 SESSION_NOT_PAID');
  });

  it('422 when exceeding what is left, counting earlier refunds', () => {
    const s = paid();
    provider.createRefund('r1', refundBody(s.id, '15.00'));
    expect(code(() => provider.createRefund('r2', refundBody(s.id, '5.01')))).toBe('422 REFUND_EXCEEDS_PAYMENT');
    expect(provider.createRefund('r3', refundBody(s.id, '5.00')).created).toBe(true);
    expect(provider.refundable(s)).toBe('0.00');
  });

  it('is idempotent per key; 409 on a different body; key required', () => {
    const s = paid();
    const a = provider.createRefund('r1', refundBody(s.id));
    const b = provider.createRefund('r1', refundBody(s.id));
    expect(b.created).toBe(false);
    expect(b.refund.id).toBe(a.refund.id);
    expect(a.refund.id).toMatch(/^re_[A-Za-z0-9_-]{24}$/);
    expect(code(() => provider.createRefund('r1', refundBody(s.id, '6.00')))).toBe('409 IDEMPOTENCY_KEY_REUSED');
    expect(code(() => provider.createRefund(undefined, refundBody(s.id)))).toBe('400 VALIDATION_FAILED');
  });

  it('404 for an unknown session', () => {
    expect(code(() => provider.createRefund('r0', refundBody('cs_nope')))).toBe('404 NOT_FOUND');
  });

  it('sends refund.succeeded after the delay', async () => {
    const s = paid();
    sent.length = 0;
    vi.useFakeTimers();
    try {
      const {refund} = provider.createRefund('z1', refundBody(s.id));
      expect(sent).toHaveLength(0);
      await vi.advanceTimersByTimeAsync(20);
      expect(sent[0]!.event.type).toBe('refund.succeeded');
      expect(sent[0]!.event.data).toMatchObject({refundId: refund.id, sessionId: s.id, amount: '5.00', currency: 'EUR'});
      expect(refund.status).toBe('succeeded');
    } finally {
      vi.useRealTimers();
    }
  });
});
