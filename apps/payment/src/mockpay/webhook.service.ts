import {Inject, Injectable, Logger} from '@nestjs/common';
import {AppError, TenantTx} from '@rd/service-kit';
import {z} from 'zod';
import type {Config} from '../config.js';
import {PaymentService} from '../payment/payment.service.js';
import {money} from '../payment/money.js';
import {PrismaService, type Tx} from '../prisma.js';
import {CONFIG} from '../tokens.js';
import {verifySignature} from './signature.js';

/** What MockPay (an "external company") posts to `POST /webhooks/mockpay`. */
export const webhookSchema = z.object({
  eventId: z.string().min(1).max(200),
  ref: z.string().min(1).max(200),
  outcome: z.enum(['succeeded', 'failed']),
  amount: z.string().regex(/^\d+\.\d{2}$/),
  currency: z.enum(['EUR', 'MKD']),
  occurredAt: z.iso.datetime({offset: true}),
});
export type WebhookBody = z.infer<typeof webhookSchema>;

export type WebhookResult = 'succeeded' | 'failed' | 'late-refunded' | 'ignored' | 'duplicate';

@Injectable()
export class WebhookService {
  private readonly log = new Logger(WebhookService.name);

  constructor(
    @Inject(CONFIG) private readonly config: Config,
    private readonly prisma: PrismaService,
    private readonly tenantTx: TenantTx<Tx>,
    private readonly payments: PaymentService,
  ) {}

  /**
   * Verify (401) -> parse (400) -> resolve the tenant from the checkout ref (404) -> ONE transaction: record the
   * provider's event id (duplicate = 200 no-op), check amount/currency (422), apply the transition, ledger row and
   * outbox event. The caller answers 200 only after this returns, i.e. after commit.
   */
  async handle(rawBody: Buffer | undefined, signature: string | undefined): Promise<WebhookResult> {
    if (!rawBody || !verifySignature(this.config.MOCKPAY_WEBHOOK_SECRET, rawBody, signature)) {
      throw new AppError('UNAUTHENTICATED', 'Invalid webhook signature');
    }
    let json: unknown;
    try {
      json = JSON.parse(rawBody.toString('utf8'));
    } catch {
      throw new AppError('INVALID_JSON', 'Webhook body is not valid JSON');
    }
    const parsed = webhookSchema.safeParse(json);
    if (!parsed.success) {
      throw new AppError('VALIDATION_FAILED', 'Invalid webhook body', 400, {
        issues: parsed.error.issues.map((i) => ({path: i.path.join('.'), message: i.message})),
      });
    }
    const body = parsed.data;

    // The webhook has no tenant: the SECURITY DEFINER lookup maps the ref to its provider, then RLS applies as usual.
    const rows = await this.prisma.$queryRawUnsafe<{provider_id: string | null}[]>(
      `SELECT "payment".lookup_provider_by_payment_ref($1) AS provider_id`,
      body.ref,
    );
    const providerId = rows[0]?.provider_id;
    if (!providerId) throw new AppError('NOT_FOUND', 'Unknown checkout reference');

    return this.tenantTx.run(providerId, async (tx) => {
      const inserted = await tx.$executeRawUnsafe(
        `INSERT INTO "payment".webhook_event (event_id, ref, outcome, provider_id)
         VALUES ($1, $2, $3, $4) ON CONFLICT (event_id) DO NOTHING`,
        body.eventId,
        body.ref,
        body.outcome,
        providerId,
      );
      if (inserted === 0) return 'duplicate';

      const found = await tx.payment.findUnique({where: {checkoutRef: body.ref}});
      if (!found) throw new AppError('NOT_FOUND', 'Unknown checkout reference');
      if (money(found.amount) !== body.amount || found.currency !== body.currency) {
        this.log.error(
          `webhook ${body.eventId} for payment ${found.id}: amount/currency mismatch ` +
            `(${body.amount} ${body.currency} vs ${money(found.amount)} ${found.currency})`,
        );
        // Throwing rolls the dedupe row back too: nothing was applied.
        throw new AppError('WEBHOOK_MISMATCH', 'Amount or currency does not match the payment', 422);
      }

      const result =
        body.outcome === 'succeeded'
          ? await this.payments.onPaymentCaptured(tx, found)
          : await this.payments.onPaymentDeclined(tx, found);
      if (result === 'ignored') {
        this.log.warn(`webhook ${body.eventId} (${body.outcome}) ignored: payment ${found.id} is ${found.status}`);
      }
      return result;
    });
  }
}
