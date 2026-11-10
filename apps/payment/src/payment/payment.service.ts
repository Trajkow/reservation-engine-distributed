import {randomUUID} from 'node:crypto';
import {Inject, Injectable, Logger} from '@nestjs/common';
import {makeEvent, RoutingKey, type DomainEvent} from '@rd/contracts';
import {Outbox} from '@rd/service-kit';
import {PAYMENT_PROVIDER} from '../tokens.js';
import type {NormalizedWebhookEvent, PaymentProvider} from '../providers/provider.js';
import type {Payment} from '../generated/prisma/client.js';
import type {Tx} from '../prisma.js';
import {money, serviceCost} from './money.js';

type Ctx = {correlationId: string; tenantId: string};

/**
 * The payment side of the saga. Every method takes the caller's transaction (`TenantTx` of the consumer wrapper or of
 * the webhook handler), so state change, ledger row and outbox event commit together.
 *
 * Transition rule: a status only ever changes with an atomic `UPDATE … WHERE status = <expected>`; the DB trigger
 * `guard_payment_status` is the last line of defence.
 */
@Injectable()
export class PaymentService {
  private readonly log = new Logger(PaymentService.name);

  constructor(
    private readonly outbox: Outbox,
    @Inject(PAYMENT_PROVIDER) private readonly provider: PaymentProvider,
  ) {}

  // ---- reservation.held

  async onHeld(event: DomainEvent<'reservation.held'>, tx: Tx): Promise<void> {
    const p = event.payload;
    if (await tx.payment.findUnique({where: {reservationId: p.reservationId}})) return; // duplicate held: no-op

    const closed = await tx.reservationClosure.findUnique({where: {reservationId: p.reservationId}});
    const id = randomUUID();
    const base = {
      id,
      providerId: p.providerId,
      reservationId: p.reservationId,
      consumerId: p.consumerId,
      amount: p.amount,
      feeAmount: p.feeAmount,
      currency: p.currency,
      expiresAt: new Date(p.expiresAt),
      correlationId: event.correlationId,
      provider: this.provider.name,
    };
    if (closed) {
      // expired/cancelled overtook held: nothing to pay any more, so no checkout and no ledger row.
      await tx.payment.create({data: {...base, status: 'CANCELLED'}});
      this.log.log(`reservation ${p.reservationId} was already ${closed.status}: payment created CANCELLED`);
      return;
    }
    // No checkout yet: an HTTP call to the provider must not run inside this transaction. The checkout worker creates
    // the session (idempotent on the payment id) and stores its id and url.
    const payment = await tx.payment.create({data: {...base, status: 'PENDING'}});
    await this.ledger(tx, payment, 'PENDING');
  }

  // ---- reservation.expired / reservation.cancelled

  /**
   * `PENDING -> CANCELLED`. No ledger row (the PENDING row stays as the history of the opened checkout; only the
   * status changes, our choice). Paid + CANCELLED: full refund (`REFUNDED`, ledger row, `payment.refunded {CANCELLED}`). Paid + EXPIRED can't happen (only PENDING holds expire); a late
   * payment is refunded through `payment.refund_requested`. No payment yet: remember the closure (out-of-order delivery).
   */
  async onClosed(
    reservationId: string,
    providerId: string,
    closure: 'EXPIRED' | 'CANCELLED',
    tx: Tx,
    ctx?: Ctx,
  ): Promise<void> {
    const found = await tx.payment.findUnique({where: {reservationId}});
    if (!found) {
      await tx.$executeRawUnsafe(
        `INSERT INTO "payment".reservation_closure (reservation_id, provider_id, status)
         VALUES ($1, $2, $3::"payment"."ClosureStatus") ON CONFLICT (reservation_id) DO NOTHING`,
        reservationId,
        providerId,
        closure,
      );
      return;
    }
    if (found.status === 'PENDING') {
      await this.transition(tx, found.id, 'PENDING', 'CANCELLED');
      return;
    }
    if (found.status === 'SUCCEEDED' && closure === 'CANCELLED') {
      // Paid booking cancelled by the consumer (before the cutoff) or the provider: always a full refund (no partial
      // refunds, the cancellation rules themselves are enforced by the reservation service).
      await this.refund(tx, found, 'CANCELLED', ctx ?? this.ctxOf(found));
    }
  }

  // ---- payment.refund_requested

  async onRefundRequested(event: DomainEvent<'payment.refund_requested'>, tx: Tx): Promise<void> {
    const found = await tx.payment.findUnique({where: {reservationId: event.payload.reservationId}});
    // A refund is only requested for a payment.succeeded we published, so the row must exist; retry if it does not.
    if (!found) throw new Error(`payment for reservation ${event.payload.reservationId} not found`);
    if (found.status !== 'SUCCEEDED') {
      this.log.log(`refund_requested for payment ${found.id} in ${found.status}: nothing to refund`);
      return;
    }
    await this.refund(tx, found, 'LATE_PAYMENT', {correlationId: event.correlationId, tenantId: event.tenantId});
  }

  // ---- webhook outcomes (called by the webhook handler inside its transaction)

  async onPaymentCaptured(
    tx: Tx,
    found: Payment,
    providerPaymentId?: string,
  ): Promise<'succeeded' | 'late-refunded' | 'ignored'> {
    const ctx = this.ctxOf(found);
    if (providerPaymentId && !found.providerPaymentId) {
      await tx.payment.updateMany({where: {id: found.id}, data: {providerPaymentId}});
    }
    if (found.status === 'PENDING') {
      if (!(await this.transition(tx, found.id, 'PENDING', 'SUCCEEDED'))) return 'ignored';
      await this.ledger(tx, found, 'SUCCEEDED');
      await this.publish(tx, RoutingKey.PaymentSucceeded, ctx, {
        paymentId: found.id,
        reservationId: found.reservationId,
        amount: money(found.amount),
        currency: found.currency,
      });
      return 'succeeded';
    }
    if (found.status === 'CANCELLED') {
      // Customer paid after the hold ran out. The state machine does not allow CANCELLED -> SUCCEEDED, and the
      // reservation must never see a payment.succeeded. We did receive the money, so the ledger records it and its
      // immediate refund (the payment row stays CANCELLED) and payment.refunded goes out.
      const already = await tx.ledger.count({where: {paymentId: found.id, status: 'SUCCEEDED'}});
      if (already > 0) return 'ignored'; // a second captured webhook (other eventId) for the same checkout
      await this.ledger(tx, found, 'SUCCEEDED');
      await this.ledger(tx, found, 'REFUNDED');
      await this.queueProviderRefund(tx, found);
      await this.publish(tx, RoutingKey.PaymentRefunded, ctx, {
        paymentId: found.id,
        reservationId: found.reservationId,
        amount: money(found.amount),
        currency: found.currency,
        reason: 'LATE_PAYMENT',
      });
      return 'late-refunded';
    }
    return 'ignored';
  }

  async onPaymentDeclined(tx: Tx, found: Payment): Promise<'failed' | 'ignored'> {
    if (found.status !== 'PENDING') return 'ignored'; // a decline after cancel/expiry changes nothing
    if (!(await this.transition(tx, found.id, 'PENDING', 'FAILED'))) return 'ignored';
    await this.ledger(tx, found, 'FAILED');
    await this.publish(tx, RoutingKey.PaymentFailed, this.ctxOf(found), {
      paymentId: found.id,
      reservationId: found.reservationId,
      reason: 'DECLINED',
    });
    return 'failed';
  }

  // ---- building blocks

  /**
   * Books the refund (status, ledger, event) and queues it for the provider in the same transaction; the refund worker
   * submits it and the provider's `refund.succeeded` webhook closes it.
   */
  private async refund(tx: Tx, found: Payment, reason: 'LATE_PAYMENT' | 'CANCELLED', ctx: Ctx): Promise<void> {
    if (!(await this.transition(tx, found.id, 'SUCCEEDED', 'REFUNDED'))) return;
    await this.ledger(tx, found, 'REFUNDED');
    await this.queueProviderRefund(tx, found);
    await this.publish(tx, RoutingKey.PaymentRefunded, ctx, {
      paymentId: found.id,
      reservationId: found.reservationId,
      amount: money(found.amount),
      currency: found.currency,
      reason,
    });
  }

  /** Refund outbox: one row per REFUNDED ledger row, inserted in the same transaction. */
  private queueProviderRefund(tx: Tx, found: Payment) {
    return tx.providerRefund.create({
      data: {
        id: randomUUID(),
        providerId: found.providerId,
        paymentId: found.id,
        amount: money(found.amount),
        currency: found.currency,
      },
    });
  }

  /** The provider confirmed a refund (`refund.succeeded`): SUBMITTED (or still PENDING, if it overtook us) -> SUCCEEDED. */
  async onRefundConfirmed(tx: Tx, found: Payment, event: NormalizedWebhookEvent): Promise<'refunded' | 'ignored'> {
    const open = ['PENDING', 'SUBMITTED'] as const;
    const byId = event.providerRefundId
      ? await tx.providerRefund.findFirst({where: {providerRefundId: event.providerRefundId}})
      : null;
    // The webhook can beat the worker's bookkeeping of the submit response: then match the payment's open refund.
    const row = byId ?? (await tx.providerRefund.findFirst({where: {paymentId: found.id, status: {in: [...open]}}}));
    if (!row) return 'ignored';
    const {count} = await tx.providerRefund.updateMany({
      where: {id: row.id, status: {in: [...open]}},
      data: {status: 'SUCCEEDED', providerRefundId: event.providerRefundId ?? row.providerRefundId, lastError: null},
    });
    return count === 1 ? 'refunded' : 'ignored';
  }

  /** Atomic `UPDATE … WHERE status = from`. False when someone else moved it first. */
  private async transition(tx: Tx, id: string, from: Payment['status'], to: Payment['status']): Promise<boolean> {
    const {count} = await tx.payment.updateMany({where: {id, status: from}, data: {status: to}});
    return count === 1;
  }

  /** Append one ledger row; `service_cost = amount - platform_fee`. Never updated afterwards (DB trigger). */
  private ledger(tx: Tx, found: Payment, status: 'PENDING' | 'SUCCEEDED' | 'FAILED' | 'REFUNDED') {
    const amount = money(found.amount);
    const platformFee = money(found.feeAmount);
    return tx.ledger.create({
      data: {
        id: randomUUID(),
        providerId: found.providerId,
        consumerId: found.consumerId,
        paymentId: found.id,
        reservationId: found.reservationId,
        amount,
        platformFee,
        serviceCost: serviceCost(amount, platformFee),
        currency: found.currency,
        status,
      },
    });
  }

  private ctxOf(found: Payment): Ctx {
    return {correlationId: found.correlationId, tenantId: found.providerId};
  }

  private publish<T extends 'payment.succeeded' | 'payment.failed' | 'payment.refunded'>(
    tx: Tx,
    type: T,
    ctx: Ctx,
    payload: Parameters<typeof makeEvent<T>>[1],
  ) {
    return this.outbox.add(tx, makeEvent(type, payload, ctx) as DomainEvent);
  }
}
