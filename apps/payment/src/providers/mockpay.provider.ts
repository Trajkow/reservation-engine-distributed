import type {IncomingHttpHeaders} from 'node:http';
import {AppError} from '@rd/service-kit';
import {z} from 'zod';
import {
  checkoutRedirects,
  ProviderError,
  type CurrencyCode,
  type NormalizedWebhookEvent,
  type PaymentProvider,
} from './provider.js';
import {checkSignature, MOCKPAY_SIGNATURE_HEADER} from './mockpay.signature.js';

export type MockPayOptions = {
  /** Base URL of the MockPay API, e.g. `http://mockpay:3060`. */
  apiUrl: string;
  apiKey: string;
  webhookSecret: string;
  /** Public base URL of the web app: the checkout redirects back to it. */
  webPublicUrl: string;
  timeoutMs?: number;
  fetch?: typeof fetch;
  now?: () => number;
};

const money = z.string().regex(/^\d+\.\d{2}$/);
const currency = z.enum(['EUR', 'MKD']);

const sessionResponse = z.object({id: z.string().min(1), url: z.string().min(1)});
const refundResponse = z.object({id: z.string().min(1)});

const envelope = z.object({
  id: z.string().min(1).max(200),
  type: z.string().min(1),
  createdAt: z.iso.datetime({offset: true}),
  data: z.record(z.string(), z.unknown()),
});
const checkoutData = z.object({
  sessionId: z.string().min(1),
  reference: z.string().optional(),
  amount: money,
  currency,
  paymentId: z.string().nullish(),
  failureCode: z.string().nullish(),
});
const refundData = z.object({refundId: z.string().min(1), sessionId: z.string().min(1), amount: money, currency});

/**
 * Client of the MockPay HTTP API (`apps/mockpay`) and verifier of its webhooks. The wire contract is documented in
 * docs/architecture/arhitektura.md section 4.5 (MockPay as an external system).
 */
export class MockPayProvider implements PaymentProvider {
  readonly name = 'mockpay' as const;
  /** The session stays payable after the hold ends, so the late-payment refund path can be demonstrated. */
  readonly expireOnCancel = false;

  private readonly baseUrl: string;
  private readonly timeoutMs: number;
  private readonly http: typeof fetch;
  private readonly now: () => number;

  constructor(private readonly options: MockPayOptions) {
    this.baseUrl = options.apiUrl.replace(/\/$/, '');
    this.timeoutMs = options.timeoutMs ?? 5000;
    this.http = options.fetch ?? fetch;
    this.now = options.now ?? Date.now;
  }

  async createCheckout(p: {
    paymentId: string;
    amount: string;
    currency: CurrencyCode;
    reservationId: string;
    expiresAt: Date;
  }): Promise<{sessionId: string; url: string}> {
    const {successUrl, cancelUrl} = checkoutRedirects(this.options.webPublicUrl, p.reservationId);
    const body = await this.call('POST', '/v1/checkout/sessions', p.paymentId, {
      amount: p.amount,
      currency: p.currency,
      reference: p.paymentId,
      reservationId: p.reservationId,
      successUrl,
      cancelUrl,
      expiresAt: p.expiresAt.toISOString(),
    });
    const parsed = sessionResponse.safeParse(body);
    if (!parsed.success) throw new ProviderError('MockPay answered with an unexpected checkout session body', true);
    return {sessionId: parsed.data.id, url: parsed.data.url};
  }

  async expireCheckout(sessionId: string): Promise<void> {
    try {
      await this.call('POST', `/v1/checkout/sessions/${encodeURIComponent(sessionId)}/expire`);
    } catch (err) {
      if (err instanceof ProviderError && err.status === 409) return; // SESSION_CLOSED: nothing left to expire
      throw err;
    }
  }

  async refund(p: {
    refundId: string;
    sessionId: string;
    providerPaymentId?: string;
    amount: string;
    currency: CurrencyCode;
  }): Promise<{providerRefundId: string}> {
    const body = await this.call('POST', '/v1/refunds', p.refundId, {
      sessionId: p.sessionId,
      amount: p.amount,
      currency: p.currency,
    });
    const parsed = refundResponse.safeParse(body);
    if (!parsed.success) throw new ProviderError('MockPay answered with an unexpected refund body', true);
    return {providerRefundId: parsed.data.id};
  }

  parseWebhook(rawBody: Buffer, headers: IncomingHttpHeaders): NormalizedWebhookEvent | null {
    const header = headers[MOCKPAY_SIGNATURE_HEADER];
    const check = checkSignature(
      this.options.webhookSecret,
      rawBody,
      Array.isArray(header) ? header[0] : header,
      this.now(),
    );
    if (check !== 'ok') throw new AppError('UNAUTHENTICATED', `Invalid webhook signature (${check})`);

    let json: unknown;
    try {
      json = JSON.parse(rawBody.toString('utf8'));
    } catch {
      throw new AppError('INVALID_JSON', 'Webhook body is not valid JSON');
    }
    const env = envelope.safeParse(json);
    if (!env.success) throw invalid(env.error);
    const {id, type, createdAt, data} = env.data;
    const occurredAt = new Date(createdAt);

    switch (type) {
      case 'checkout.succeeded':
      case 'checkout.failed':
      case 'checkout.expired': {
        const d = checkoutData.safeParse(data);
        if (!d.success) throw invalid(d.error);
        const succeeded = type === 'checkout.succeeded';
        return {
          eventId: id,
          sessionId: d.data.sessionId,
          kind: succeeded ? 'succeeded' : 'failed',
          amount: d.data.amount,
          currency: d.data.currency,
          occurredAt,
          providerPaymentId: succeeded ? (d.data.paymentId ?? undefined) : undefined,
        };
      }
      case 'refund.succeeded': {
        const d = refundData.safeParse(data);
        if (!d.success) throw invalid(d.error);
        return {
          eventId: id,
          sessionId: d.data.sessionId,
          kind: 'refunded',
          amount: d.data.amount,
          currency: d.data.currency,
          occurredAt,
          providerRefundId: d.data.refundId,
        };
      }
      default:
        return null;
    }
  }

  /** One JSON call. Network errors, timeouts, 408/429/5xx and auth problems are retryable; other 4xx are not. */
  private async call(method: 'POST' | 'GET', path: string, idempotencyKey?: string, body?: unknown): Promise<unknown> {
    const headers: Record<string, string> = {authorization: `Bearer ${this.options.apiKey}`};
    if (body !== undefined) headers['content-type'] = 'application/json';
    if (idempotencyKey) headers['idempotency-key'] = idempotencyKey;

    let res: Response;
    try {
      res = await this.http(`${this.baseUrl}${path}`, {
        method,
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch (err) {
      const timedOut = err instanceof Error && (err.name === 'TimeoutError' || err.name === 'AbortError');
      throw new ProviderError(timedOut ? `MockPay timed out after ${this.timeoutMs} ms` : `MockPay unreachable: ${String(err)}`, true);
    }
    const text = await res.text();
    let json: unknown;
    try {
      json = text ? JSON.parse(text) : undefined;
    } catch {
      json = undefined;
    }
    if (res.ok) return json;

    const code = (json as {error?: unknown} | undefined)?.error;
    const retryable = res.status >= 500 || [401, 403, 408, 429].includes(res.status);
    throw new ProviderError(`MockPay ${method} ${path} -> ${res.status}${typeof code === 'string' ? ` ${code}` : ''}`, retryable, res.status);
  }
}

function invalid(error: z.ZodError): AppError {
  return new AppError('VALIDATION_FAILED', 'Invalid webhook body', 400, {
    issues: error.issues.map((i) => ({path: i.path.join('.'), message: i.message})),
  });
}
