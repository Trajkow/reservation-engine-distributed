import {Injectable, Logger} from '@nestjs/common';
import {AppError, TenantTx} from '@rd/service-kit';
import {money} from '../payment/money.js';
import {PaymentService} from '../payment/payment.service.js';
import {PrismaService, type Tx} from '../prisma.js';
import type {NormalizedWebhookEvent} from '../providers/provider.js';

export type WebhookResult =
  | 'succeeded'
  | 'failed'
  | 'late-refunded'
  | 'refunded'
  | 'ignored'
  | 'duplicate';

@Injectable()
export class WebhookService {
  private readonly log = new Logger(WebhookService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly tenantTx: TenantTx<Tx>,
    private readonly payments: PaymentService,
  ) {}

  /**
   * The provider-independent part of a webhook (the adapter already verified the signature and parsed the body):
   * resolve the tenant from the provider's session id (404) -> ONE transaction: record the provider's event id
   * (duplicate = 200 no-op), check amount/currency (422), apply the transition, ledger row and outbox event. The caller
   * answers 200 only after this returns, i.e. after commit.
   */
  async handle(event: NormalizedWebhookEvent): Promise<WebhookResult> {
    // The webhook has no tenant: the SECURITY DEFINER lookup maps the session to its provider, then RLS applies as usual.
    const rows = await this.prisma.$queryRawUnsafe<{provider_id: string | null}[]>(
      `SELECT "payment".lookup_provider_by_payment_ref($1) AS provider_id`,
      event.sessionId,
    );
    const providerId = rows[0]?.provider_id;
    if (!providerId) throw new AppError('NOT_FOUND', 'Unknown checkout session');

    return this.tenantTx.run(providerId, async (tx) => {
      const inserted = await tx.$executeRawUnsafe(
        `INSERT INTO "payment".webhook_event (event_id, ref, outcome, provider_id)
         VALUES ($1, $2, $3, $4) ON CONFLICT (event_id) DO NOTHING`,
        event.eventId,
        event.sessionId,
        event.kind,
        providerId,
      );
      if (inserted === 0) {
        this.log.log(`webhook ${event.eventId} (${event.kind}) duplicate: already processed`);
        return 'duplicate';
      }

      const found = await tx.payment.findUnique({where: {providerSessionId: event.sessionId}});
      if (!found) throw new AppError('NOT_FOUND', 'Unknown checkout session');

      if (event.kind === 'refunded') {
        const result = await this.payments.onRefundConfirmed(tx, found, event);
        if (result === 'ignored') this.log.warn(`webhook ${event.eventId} (refunded) ignored: no open refund for payment ${found.id}`);
        return result;
      }

      if (money(found.amount) !== event.amount || found.currency !== event.currency) {
        this.log.error(
          `webhook ${event.eventId} for payment ${found.id}: amount/currency mismatch ` +
            `(${event.amount} ${event.currency} vs ${money(found.amount)} ${found.currency})`,
        );
        // Throwing rolls the dedupe row back too: nothing was applied.
        throw new AppError('WEBHOOK_MISMATCH', 'Amount or currency does not match the payment');
      }

      const result =
        event.kind === 'succeeded'
          ? await this.payments.onPaymentCaptured(tx, found, event.providerPaymentId)
          : await this.payments.onPaymentDeclined(tx, found);
      if (result === 'ignored') {
        this.log.warn(`webhook ${event.eventId} (${event.kind}) ignored: payment ${found.id} is ${found.status}`);
      }
      return result;
    });
  }
}
