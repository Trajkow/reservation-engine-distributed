import {randomBytes} from 'node:crypto';
import {Inject, Injectable, type OnModuleDestroy} from '@nestjs/common';
import {z} from 'zod';
import {cardOutcome} from './cards.js';
import {CONFIG, type Config} from './config.js';
import {DeliveryService, type WebhookEvent, type WebhookType} from './delivery.service.js';
import {ApiError} from './errors.js';

export const newId = (prefix: 'cs' | 'pi' | 're' | 'evt') => `${prefix}_${randomBytes(18).toString('base64url')}`;

const money = z.string().regex(/^\d+\.\d{2}$/, 'decimal string with 2 places').refine((v) => Number(v) > 0, 'must be positive');
const currency = z.enum(['EUR', 'MKD']);

export const createSessionSchema = z.object({
  amount: money,
  currency,
  reference: z.string().min(1),
  reservationId: z.string().min(1),
  successUrl: z.url(),
  cancelUrl: z.url(),
  expiresAt: z.iso.datetime({offset: true}),
});
export type CreateSession = z.infer<typeof createSessionSchema>;

export const createRefundSchema = z.object({sessionId: z.string().min(1), amount: money, currency});
export type CreateRefund = z.infer<typeof createRefundSchema>;

export const payOptionsSchema = z.object({
  card: z.string().min(1),
  duplicate: z.boolean().default(false),
  delaySeconds: z.number().min(0).max(3600).default(0),
  outOfOrder: z.boolean().default(false),
});
export type PayOptions = z.infer<typeof payOptionsSchema>;

export function parseBody<S extends z.ZodType>(schema: S, body: unknown): z.infer<S> {
  const r = schema.safeParse(body ?? {});
  if (!r.success) {
    throw new ApiError(400, 'VALIDATION_FAILED', {
      issues: r.error.issues.map((i) => ({path: i.path.join('.'), message: i.message})),
    });
  }
  return r.data;
}

export type SessionStatus = 'open' | 'succeeded' | 'failed' | 'expired';

export type Session = CreateSession & {
  id: string;
  status: SessionStatus;
  createdAt: string;
  paymentId: string | null;
  failureCode: string | null;
  idempotencyKey: string;
};

export type Refund = CreateRefund & {
  id: string;
  status: 'pending' | 'succeeded';
  createdAt: string;
  idempotencyKey: string;
};

const cents = (v: string) => Math.round(Number(v) * 100);
const fmt = (c: number) => (c / 100).toFixed(2);

/** The simulated payment company: sessions, card outcomes, refunds. State lives in memory. */
@Injectable()
export class ProviderService implements OnModuleDestroy {
  private readonly sessions = new Map<string, Session>();
  private readonly sessionKeys = new Map<string, string>();
  private readonly refunds = new Map<string, Refund>();
  private readonly refundKeys = new Map<string, string>();
  private readonly timers = new Set<NodeJS.Timeout>();

  constructor(
    @Inject(CONFIG) private readonly config: Config,
    private readonly deliveries: DeliveryService,
  ) {}

  onModuleDestroy() {
    for (const t of this.timers) clearTimeout(t);
    this.timers.clear();
  }

  // --- sessions ---

  createSession(key: string | undefined, body: unknown): {session: Session; created: boolean} {
    if (!key) throw new ApiError(400, 'VALIDATION_FAILED', {issues: [{path: 'Idempotency-Key', message: 'header is required'}]});
    const input = parseBody(createSessionSchema, body);
    const existingId = this.sessionKeys.get(key);
    if (existingId) {
      const existing = this.sessions.get(existingId)!;
      if (JSON.stringify(sessionInput(existing)) !== JSON.stringify(input)) throw new ApiError(409, 'IDEMPOTENCY_KEY_REUSED');
      return {session: existing, created: false};
    }
    const session: Session = {
      ...input,
      id: newId('cs'),
      status: 'open',
      createdAt: new Date().toISOString(),
      paymentId: null,
      failureCode: null,
      idempotencyKey: key,
    };
    this.sessions.set(session.id, session);
    this.sessionKeys.set(key, session.id);
    return {session, created: true};
  }

  getSession(id: string): Session {
    const s = this.sessions.get(id);
    if (!s) throw new ApiError(404, 'NOT_FOUND');
    return s;
  }

  listSessions(): Session[] {
    return [...this.sessions.values()];
  }

  /** Moves only `open` to `expired`; idempotent; a closed session answers 409. */
  expire(id: string): Session {
    const s = this.getSession(id);
    if (s.status === 'expired') return s;
    if (s.status !== 'open') throw new ApiError(409, 'SESSION_CLOSED');
    s.status = 'expired';
    this.emit('checkout.expired', this.checkoutData(s));
    return s;
  }

  publicView(s: Session) {
    return {
      id: s.id,
      url: `${this.config.MOCKPAY_PUBLIC_URL.replace(/\/$/, '')}/checkout/${s.id}`,
      status: s.status,
      amount: s.amount,
      currency: s.currency,
      reference: s.reference,
      expiresAt: s.expiresAt,
    };
  }

  /**
   * A card was submitted for an open session. A session past its `expiresAt` is still payable (late-payment demo);
   * only an explicit `expire` closes it.
   */
  pay(id: string, options: PayOptions): {outcome: 'succeeded' | 'failed'; eventId: string; redirectTo: string} {
    const s = this.getSession(id);
    const outcome = cardOutcome(options.card);
    if (outcome.kind === 'unknown') throw new ApiError(422, 'UNKNOWN_TEST_CARD');
    if (s.status !== 'open') throw new ApiError(409, 'SESSION_CLOSED');

    const delayMs =
      (options.delaySeconds > 0 ? options.delaySeconds : outcome.kind === 'succeeded' && outcome.slow ? this.config.MOCKPAY_SLOW_DELAY_S : 0) * 1000;

    if (outcome.kind === 'failed') {
      s.status = 'failed';
      s.failureCode = outcome.failureCode;
      const event = this.emit('checkout.failed', this.checkoutData(s), {delayMs});
      if (options.duplicate) this.deliveries.enqueue(event, delayMs);
      return {outcome: 'failed', eventId: event.id, redirectTo: s.cancelUrl};
    }

    s.status = 'succeeded';
    s.paymentId = newId('pi');
    const successData = this.checkoutData(s);
    const created = new Date().toISOString();
    // The stale failure (created before the success) is queued only after the success was delivered (2xx), so
    // it always arrives second, also when the first attempts fail and are retried.
    const onDelivered = options.outOfOrder
      ? () => {
          const stale = {...successData, paymentId: null, failureCode: 'card_declined'};
          this.emit('checkout.failed', stale, {createdAt: new Date(Date.parse(created) - 60_000).toISOString()});
        }
      : undefined;
    const event = this.emit('checkout.succeeded', successData, {delayMs, createdAt: created, onDelivered});
    if (options.duplicate) this.deliveries.enqueue(event, delayMs);
    return {outcome: 'succeeded', eventId: event.id, redirectTo: s.successUrl};
  }

  // --- refunds ---

  createRefund(key: string | undefined, body: unknown): {refund: Refund; created: boolean} {
    if (!key) throw new ApiError(400, 'VALIDATION_FAILED', {issues: [{path: 'Idempotency-Key', message: 'header is required'}]});
    const input = parseBody(createRefundSchema, body);
    const existingId = this.refundKeys.get(key);
    if (existingId) {
      const existing = this.refunds.get(existingId)!;
      const same = existing.sessionId === input.sessionId && existing.amount === input.amount && existing.currency === input.currency;
      if (!same) throw new ApiError(409, 'IDEMPOTENCY_KEY_REUSED');
      return {refund: existing, created: false};
    }
    const s = this.getSession(input.sessionId);
    if (s.status !== 'succeeded') throw new ApiError(409, 'SESSION_NOT_PAID');
    if (input.currency !== s.currency) {
      throw new ApiError(400, 'VALIDATION_FAILED', {issues: [{path: 'currency', message: 'does not match the session'}]});
    }
    const refunded = this.refundedCents(s.id);
    if (cents(input.amount) > cents(s.amount) - refunded) throw new ApiError(422, 'REFUND_EXCEEDS_PAYMENT');

    const refund: Refund = {...input, id: newId('re'), status: 'pending', createdAt: new Date().toISOString(), idempotencyKey: key};
    this.refunds.set(refund.id, refund);
    this.refundKeys.set(key, refund.id);
    const timer = setTimeout(() => {
      this.timers.delete(timer);
      refund.status = 'succeeded';
      this.emit('refund.succeeded', {refundId: refund.id, sessionId: refund.sessionId, amount: refund.amount, currency: refund.currency});
    }, this.config.MOCKPAY_REFUND_DELAY_MS);
    this.timers.add(timer);
    return {refund, created: true};
  }

  refundView(r: Refund) {
    // `pending` = accepted; success is announced by the refund.succeeded webhook.
    return {id: r.id, sessionId: r.sessionId, amount: r.amount, currency: r.currency, status: 'pending' as const};
  }

  listRefunds(sessionId?: string): Refund[] {
    return [...this.refunds.values()].filter((r) => !sessionId || r.sessionId === sessionId);
  }

  refundable(s: Session): string {
    return fmt(Math.max(0, cents(s.amount) - this.refundedCents(s.id)));
  }

  // --- internals ---

  private refundedCents(sessionId: string): number {
    return this.listRefunds(sessionId).reduce((sum, r) => sum + cents(r.amount), 0);
  }

  private checkoutData(s: Session) {
    return {
      sessionId: s.id,
      reference: s.reference,
      amount: s.amount,
      currency: s.currency,
      paymentId: s.paymentId,
      failureCode: s.failureCode,
    };
  }

  private emit(type: WebhookType, data: Record<string, unknown>, opts: {delayMs?: number; createdAt?: string; onDelivered?: (() => void) | undefined} = {}): WebhookEvent {
    const event: WebhookEvent = {id: newId('evt'), type, createdAt: opts.createdAt ?? new Date().toISOString(), data};
    this.deliveries.enqueue(event, opts.delayMs ?? 0, opts.onDelivered);
    return event;
  }
}

function sessionInput(s: Session): CreateSession {
  const {amount, currency, reference, reservationId, successUrl, cancelUrl, expiresAt} = s;
  return {amount, currency, reference, reservationId, successUrl, cancelUrl, expiresAt};
}
