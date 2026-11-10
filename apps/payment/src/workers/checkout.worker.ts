import {Inject, Injectable, Logger, type OnApplicationBootstrap, type OnApplicationShutdown} from '@nestjs/common';
import {TenantTx} from '@rd/service-kit';
import type {Config} from '../config.js';
import {PrismaService, type Tx} from '../prisma.js';
import type {CurrencyCode, PaymentProvider} from '../providers/provider.js';
import {CONFIG, PAYMENT_PROVIDER} from '../tokens.js';
import {CHECKOUT_LOCK_KEY, PollLoop, tryAdvisoryLock} from './poll-loop.js';

type Claimed = {
  id: string;
  provider_id: string;
  reservation_id: string;
  amount: string;
  currency: string;
  expires_at: Date | null;
  attempts: number;
};

/**
 * Creates the provider's checkout session for PENDING payments that have none yet (`reservation.held` only creates the
 * payment: an HTTP call must not run inside the consumer's transaction).
 *
 * Claiming: under a transaction-scoped advisory lock, `payment.claim_checkouts` takes due rows `FOR UPDATE SKIP LOCKED`,
 * bumps `checkout_attempts` and pushes `checkout_next_at` out by an exponential backoff (a lease). The HTTP call then
 * runs outside any transaction. The `Idempotency-Key` is the payment id, so a retry (or a second replica that picked the
 * row up after the lease ran out) gets the same session back. Success stores the session id and url.
 */
@Injectable()
export class CheckoutWorker implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly log = new Logger(CheckoutWorker.name);
  private readonly loop: PollLoop;

  constructor(
    @Inject(CONFIG) private readonly config: Config,
    @Inject(PAYMENT_PROVIDER) private readonly provider: PaymentProvider,
    private readonly prisma: PrismaService,
    private readonly tenantTx: TenantTx<Tx>,
  ) {
    this.loop = new PollLoop(config.CHECKOUT_POLL_MS, () => this.tick(), (err) =>
      this.log.error(`checkout tick failed: ${errorText(err)}`),
    );
  }

  onApplicationBootstrap() {
    this.loop.start();
  }

  async onApplicationShutdown() {
    await this.loop.stop();
  }

  /** One pass. Returns how many checkouts were created, or `'skipped'` when another replica holds the lock. */
  async tick(): Promise<number | 'skipped'> {
    const claimed = await this.prisma.$transaction(async (tx) => {
      if (!(await tryAdvisoryLock(tx, CHECKOUT_LOCK_KEY))) return undefined;
      return tx.$queryRaw<Claimed[]>`
        SELECT * FROM payment.claim_checkouts(${this.provider.name}, ${this.config.WORKER_BATCH_SIZE}::int,
                                              ${this.config.PROVIDER_BACKOFF_BASE_MS}::int,
                                              ${this.config.PROVIDER_BACKOFF_MAX_MS}::int)`;
    });
    if (!claimed) return 'skipped';
    const done = await Promise.all(claimed.map((row) => this.createOne(row)));
    return done.filter(Boolean).length;
  }

  private async createOne(row: Claimed): Promise<boolean> {
    try {
      const expiresAt = row.expires_at ? new Date(row.expires_at) : new Date(Date.now() + 15 * 60_000);
      const {sessionId, url} = await this.provider.createCheckout({
        paymentId: row.id,
        amount: row.amount,
        currency: row.currency as CurrencyCode,
        reservationId: row.reservation_id,
        expiresAt,
      });
      await this.tenantTx.run(row.provider_id, (tx) =>
        tx.payment.updateMany({
          where: {id: row.id, providerSessionId: null},
          data: {provider: this.provider.name, providerSessionId: sessionId, checkoutUrl: url, checkoutLastError: null},
        }),
      );
      if (row.attempts > 1) this.log.log(`checkout for payment ${row.id} created after ${row.attempts} attempts`);
      return true;
    } catch (err) {
      const message = errorText(err);
      this.log.warn(`checkout for payment ${row.id} failed (attempt ${row.attempts}), will retry: ${message}`);
      await this.tenantTx
        .run(row.provider_id, (tx) =>
          tx.payment.updateMany({where: {id: row.id, providerSessionId: null}, data: {checkoutLastError: message.slice(0, 500)}}),
        )
        .catch(() => undefined);
      return false;
    }
  }
}

export const errorText = (err: unknown): string => (err instanceof Error ? err.message : String(err));
