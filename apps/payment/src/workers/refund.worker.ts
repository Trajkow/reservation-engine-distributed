import {Inject, Injectable, Logger, type OnApplicationBootstrap, type OnApplicationShutdown} from '@nestjs/common';
import {TenantTx} from '@rd/service-kit';
import type {Config} from '../config.js';
import {PrismaService, type Tx} from '../prisma.js';
import {ProviderError, type CurrencyCode, type PaymentProvider} from '../providers/provider.js';
import {CONFIG, PAYMENT_PROVIDER} from '../tokens.js';
import {errorText} from './checkout.worker.js';
import {PollLoop, REFUND_LOCK_KEY, tryAdvisoryLock} from './poll-loop.js';

type Claimed = {
  id: string;
  provider_id: string;
  payment_id: string;
  amount: string;
  currency: string;
  provider_session_id: string | null;
  provider_payment_id: string | null;
  attempts: number;
};

/**
 * Submits `provider_refund` rows (inserted in the same transaction as the REFUNDED ledger row) to the provider with
 * `Idempotency-Key` = row id: PENDING -> SUBMITTED. The provider's `refund.succeeded` webhook then makes it SUCCEEDED.
 * Claiming works like the checkout worker's (advisory lock, `SKIP LOCKED`, lease with exponential backoff). A refund
 * that the provider rejects for good, or that still fails after `REFUND_MAX_ATTEMPTS`, is FAILED with `last_error`.
 */
@Injectable()
export class RefundWorker implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly log = new Logger(RefundWorker.name);
  private readonly loop: PollLoop;

  constructor(
    @Inject(CONFIG) private readonly config: Config,
    @Inject(PAYMENT_PROVIDER) private readonly provider: PaymentProvider,
    private readonly prisma: PrismaService,
    private readonly tenantTx: TenantTx<Tx>,
  ) {
    this.loop = new PollLoop(config.REFUND_POLL_MS, () => this.tick(), (err) =>
      this.log.error(`refund tick failed: ${errorText(err)}`),
    );
  }

  onApplicationBootstrap() {
    this.loop.start();
  }

  async onApplicationShutdown() {
    await this.loop.stop();
  }

  /** One pass. Returns how many refunds were submitted, or `'skipped'` when another replica holds the lock. */
  async tick(): Promise<number | 'skipped'> {
    const claimed = await this.prisma.$transaction(async (tx) => {
      if (!(await tryAdvisoryLock(tx, REFUND_LOCK_KEY))) return undefined;
      return tx.$queryRaw<Claimed[]>`
        SELECT * FROM payment.claim_refunds(${this.provider.name}, ${this.config.WORKER_BATCH_SIZE}::int,
                                            ${this.config.PROVIDER_BACKOFF_BASE_MS}::int,
                                            ${this.config.PROVIDER_BACKOFF_MAX_MS}::int)`;
    });
    if (!claimed) return 'skipped';
    const done = await Promise.all(claimed.map((row) => this.submitOne(row)));
    return done.filter(Boolean).length;
  }

  private async submitOne(row: Claimed): Promise<boolean> {
    if (!row.provider_session_id) {
      await this.finish(row, 'FAILED', {lastError: 'payment has no provider session: nothing to refund at the provider'});
      return false;
    }
    try {
      const {providerRefundId} = await this.provider.refund({
        refundId: row.id,
        sessionId: row.provider_session_id,
        providerPaymentId: row.provider_payment_id ?? undefined,
        amount: row.amount,
        currency: row.currency as CurrencyCode,
      });
      // Guarded: the refund.succeeded webhook may already have closed the row.
      await this.finish(row, 'SUBMITTED', {providerRefundId, lastError: null});
      return true;
    } catch (err) {
      const message = errorText(err).slice(0, 500);
      const final = (err instanceof ProviderError && !err.retryable) || row.attempts >= this.config.REFUND_MAX_ATTEMPTS;
      if (final) this.log.error(`refund ${row.id} failed for good after ${row.attempts} attempts: ${message}`);
      else this.log.warn(`refund ${row.id} failed (attempt ${row.attempts}), will retry: ${message}`);
      await this.finish(row, final ? 'FAILED' : 'PENDING', {lastError: message}).catch(() => undefined);
      return false;
    }
  }

  private finish(
    row: Claimed,
    status: 'PENDING' | 'SUBMITTED' | 'FAILED',
    data: {providerRefundId?: string; lastError: string | null},
  ) {
    return this.tenantTx.run(row.provider_id, (tx) =>
      tx.providerRefund.updateMany({where: {id: row.id, status: 'PENDING'}, data: {status, ...data}}),
    );
  }
}
