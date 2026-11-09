import {Injectable} from '@nestjs/common';
import type {DomainEvent} from '@rd/contracts';
import {AppError, Outbox, type EventHandlers} from '@rd/service-kit';
import {cancelledEvent, confirmedEvent, refundRequestedEvent} from './events.js';
import {ReservationRepository} from './infrastructure/reservation.repository.js';
import type {Tx} from './types.js';

/**
 * Reservation side of the PAY_UPFRONT saga (choreography). Handlers run inside the idempotent consumer's tenant
 * transaction (`processed_message` row + these writes commit together). Each one locks the reservation row first and
 * is correct whatever the arrival order: `PENDING` moves with the atomic `UPDATE … WHERE status = …`, and the DB
 * triggers stay the last line of defence.
 */
@Injectable()
export class PaymentSaga {
  constructor(
    private readonly reservations: ReservationRepository,
    private readonly outbox: Outbox,
  ) {}

  handlers(): EventHandlers<Tx> {
    return {
      'payment.succeeded': (event, tx) => this.onSucceeded(event, tx),
      'payment.failed': (event, tx) => this.onFailed(event, tx),
    };
  }

  /** PENDING -> CONFIRMED; EXPIRED/CANCELLED -> no state change, ask payment to refund; anything else -> no-op. */
  async onSucceeded(event: DomainEvent<'payment.succeeded'>, tx: Tx): Promise<void> {
    const {reservationId, paymentId} = event.payload;
    const row = await this.reservations.findById(tx, reservationId, {lock: true});
    if (!row) throw new AppError('NOT_FOUND', `Reservation ${reservationId} not found for payment.succeeded`);
    const meta = {correlationId: event.correlationId};

    if (row.status === 'PENDING') {
      // Not `notExpired`: the customer paid, so a hold the sweeper has not reached yet is still confirmed.
      if (await this.reservations.transition(tx, reservationId, 'CONFIRMED', ['PENDING'])) {
        const confirmed = await this.reservations.findById(tx, reservationId);
        await this.outbox.add(tx, confirmedEvent(confirmed!, meta));
        return;
      }
      throw new AppError('CONCURRENT_MODIFICATION', 'Reservation changed while handling payment.succeeded');
    }
    if (row.status === 'EXPIRED' || row.status === 'CANCELLED') {
      await this.outbox.add(tx, refundRequestedEvent(row, paymentId, meta));
    }
    // CONFIRMED / COMPLETED / NO_SHOW: already paid and confirmed (duplicate or reordered) -> no-op.
  }

  /** PENDING -> CANCELLED by SYSTEM (slot freed); any other status -> no-op. */
  async onFailed(event: DomainEvent<'payment.failed'>, tx: Tx): Promise<void> {
    const {reservationId} = event.payload;
    const row = await this.reservations.findById(tx, reservationId, {lock: true});
    if (!row) throw new AppError('NOT_FOUND', `Reservation ${reservationId} not found for payment.failed`);
    if (row.status !== 'PENDING') return;
    if (await this.reservations.transition(tx, reservationId, 'CANCELLED', ['PENDING'])) {
      await this.outbox.add(tx, cancelledEvent(row, 'SYSTEM', {correlationId: event.correlationId}));
    }
  }
}
