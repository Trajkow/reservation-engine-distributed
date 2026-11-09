import {randomUUID} from 'node:crypto';
import {makeEvent, RoutingKey} from '@rd/contracts';
import {currentContext} from '@rd/service-kit';
import {endAtOf, type ReservationRow} from './infrastructure/reservation.repository.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The correlation id of the current request/message (events require a uuid; anything else gets a fresh one). */
export function correlationId(): string {
  const id = currentContext().correlationId;
  return UUID.test(id) ? id : randomUUID();
}

type Meta = {correlationId?: string};

const meta = (row: Pick<ReservationRow, 'providerId'>, m: Meta) => ({
  correlationId: m.correlationId ?? correlationId(),
  tenantId: row.providerId,
});

export const heldEvent = (r: ReservationRow & {feeId: string}, m: Meta = {}) =>
  makeEvent(
    RoutingKey.ReservationHeld,
    {
      reservationId: r.id,
      providerId: r.providerId,
      consumerId: r.consumerId,
      amount: r.price,
      currency: r.currency,
      feeId: r.feeId,
      feeAmount: r.feeAmount,
      startAt: r.startAt.toISOString(),
      expiresAt: r.expiresAt!.toISOString(),
    },
    meta(r, m),
  );

export const confirmedEvent = (r: ReservationRow, m: Meta = {}) =>
  makeEvent(
    RoutingKey.ReservationConfirmed,
    {
      reservationId: r.id,
      providerId: r.providerId,
      consumerId: r.consumerId,
      startAt: r.startAt.toISOString(),
      endAt: endAtOf(r).toISOString(),
      paymentMode: r.paymentMode,
    },
    meta(r, m),
  );

export const cancelledEvent = (r: ReservationRow, cancelledBy: 'CONSUMER' | 'PROVIDER' | 'ADMIN' | 'SYSTEM', m: Meta = {}) =>
  makeEvent(
    RoutingKey.ReservationCancelled,
    {reservationId: r.id, providerId: r.providerId, consumerId: r.consumerId, cancelledBy, paymentMode: r.paymentMode},
    meta(r, m),
  );

export const expiredEvent = (r: {id: string; providerId: string}, m: Meta = {}) =>
  makeEvent(RoutingKey.ReservationExpired, {reservationId: r.id, providerId: r.providerId}, meta(r, m));

export const refundRequestedEvent = (r: ReservationRow, paymentId: string, m: Meta = {}) =>
  makeEvent(
    RoutingKey.PaymentRefundRequested,
    {reservationId: r.id, paymentId, reason: 'LATE_PAYMENT'},
    meta(r, m),
  );
