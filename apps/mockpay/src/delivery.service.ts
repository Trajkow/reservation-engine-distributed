import {Inject, Injectable, Logger, type OnModuleDestroy} from '@nestjs/common';
import {backoffSeconds} from './backoff.js';
import {CONFIG, type Config} from './config.js';
import {SIGNATURE_HEADER, signPayload} from './signature.js';

export type WebhookType = 'checkout.succeeded' | 'checkout.failed' | 'checkout.expired' | 'refund.succeeded';

export type WebhookEvent = {id: string; type: WebhookType; createdAt: string; data: Record<string, unknown>};

export type Attempt = {at: string; statusCode: number | null; error: string | null; ms: number};

export type Delivery = {
  /** Unique per copy: "send twice" creates two deliveries with the same eventId. */
  deliveryId: number;
  eventId: string;
  type: WebhookType;
  /** Raw body, fixed at enqueue time; every retry sends and signs the same bytes. */
  body: string;
  sessionId: string | null;
  status: 'pending' | 'delivered' | 'failed';
  attempts: Attempt[];
  nextAttemptAt: string | null;
  /** Epoch ms the first attempt is due; the retry window is measured from here. */
  startedAtMs: number;
  onDelivered?: (() => void) | undefined;
};

/** In-memory webhook delivery queue: signed POSTs, retries with backoff, every attempt recorded. */
@Injectable()
export class DeliveryService implements OnModuleDestroy {
  private readonly log = new Logger(DeliveryService.name);
  private readonly deliveries: Delivery[] = [];
  private readonly timers = new Set<NodeJS.Timeout>();
  private seq = 0;

  constructor(@Inject(CONFIG) private readonly config: Config) {}

  /** `onDelivered` runs once, after the first 2xx answer of this delivery. */
  enqueue(event: WebhookEvent, delayMs = 0, onDelivered?: () => void): Delivery {
    const sessionId = typeof event.data.sessionId === 'string' ? event.data.sessionId : null;
    const delivery: Delivery = {
      deliveryId: ++this.seq,
      eventId: event.id,
      type: event.type,
      body: JSON.stringify(event),
      sessionId,
      status: 'pending',
      attempts: [],
      nextAttemptAt: new Date(Date.now() + delayMs).toISOString(),
      startedAtMs: Date.now() + delayMs,
      onDelivered,
    };
    this.deliveries.push(delivery);
    this.schedule(delivery, delayMs);
    return delivery;
  }

  list(): Delivery[] {
    return this.deliveries;
  }

  forSession(sessionId: string): Delivery[] {
    return this.deliveries.filter((d) => d.sessionId === sessionId);
  }

  onModuleDestroy() {
    for (const t of this.timers) clearTimeout(t);
    this.timers.clear();
  }

  private schedule(d: Delivery, delayMs: number) {
    const timer = setTimeout(() => {
      this.timers.delete(timer);
      void this.attempt(d);
    }, delayMs);
    this.timers.add(timer);
  }

  private async attempt(d: Delivery): Promise<void> {
    const started = Date.now();
    let statusCode: number | null = null;
    let error: string | null = null;
    try {
      const res = await fetch(this.config.MOCKPAY_WEBHOOK_URL, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          // Signed per attempt, so a retry minutes later is still inside the receiver's tolerance.
          [SIGNATURE_HEADER]: signPayload(this.config.MOCKPAY_WEBHOOK_SECRET, d.body),
        },
        body: d.body,
        redirect: 'manual',
        signal: AbortSignal.timeout(this.config.MOCKPAY_WEBHOOK_TIMEOUT_MS),
      });
      statusCode = res.status;
      await res.body?.cancel().catch(() => undefined);
    } catch (err) {
      error = err instanceof Error && err.name === 'TimeoutError' ? 'timeout' : String((err as Error)?.cause ?? err);
    }
    d.attempts.push({at: new Date(started).toISOString(), statusCode, error, ms: Date.now() - started});

    if (statusCode !== null && statusCode >= 200 && statusCode < 300) {
      d.status = 'delivered';
      d.nextAttemptAt = null;
      const hook = d.onDelivered;
      d.onDelivered = undefined;
      hook?.();
      return;
    }
    const delay = backoffSeconds(d.attempts.length) * 1000 * this.config.MOCKPAY_BACKOFF_SCALE;
    if (Date.now() + delay > d.startedAtMs + this.config.MOCKPAY_DELIVERY_WINDOW_S * 1000) {
      d.status = 'failed';
      d.nextAttemptAt = null;
      this.log.warn(`giving up on ${d.eventId} (${d.type}) after ${d.attempts.length} attempts`);
      return;
    }
    d.nextAttemptAt = new Date(Date.now() + delay).toISOString();
    this.schedule(d, delay);
  }
}
