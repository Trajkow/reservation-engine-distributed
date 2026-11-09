import {reservation, common, fromTimestamp, toTimestamp, toTimestampOpt} from '@rd/proto';
import {AppError} from '@rd/service-kit';
import {GrpcController} from '@rd/service-kit/nest';
import {RESERVATION_STATUSES, type ReservationStatus} from './domain/reservation-status.js';
import {ReservationsService} from './reservations.service.js';
import type {ReservationDto} from './types.js';

const toProto = (d: ReservationDto): reservation.Reservation => ({
  id: d.id,
  providerSlug: d.providerSlug,
  status: d.status as reservation.ReservationStatus,
  startAt: toTimestamp(d.startAt),
  endAt: toTimestamp(d.endAt),
  expiresAt: toTimestampOpt(d.expiresAt),
  price: d.price,
  currency: d.currency as common.Currency,
  services: d.services,
  providerId: d.providerId,
  consumerId: d.consumerId,
  paymentMode: d.paymentMode as common.PaymentMode,
  feeAmount: d.feeAmount,
});

function requiredInstant(ts: {seconds: number; nanos: number} | null | undefined, name: string): Date {
  if (!ts) throw new AppError('VALIDATION_FAILED', `${name} is required`);
  return fromTimestamp(ts as any);
}

function statuses(list: reservation.ReservationStatus[]): ReservationStatus[] {
  return list.map((s) => {
    if (!(RESERVATION_STATUSES as readonly string[]).includes(s)) throw new AppError('VALIDATION_FAILED', `Unknown status ${s}`);
    return s as ReservationStatus;
  });
}

@GrpcController()
@reservation.ReservationServiceControllerMethods()
export class ReservationGrpcController implements reservation.ReservationServiceController {
  constructor(private readonly service: ReservationsService) {}

  async getSlots(req: reservation.GetSlotsRequest): Promise<reservation.SlotsResponse> {
    const res = await this.service.slots({
      providerId: req.providerId,
      serviceIds: req.serviceIds,
      from: req.from,
      to: req.to,
      tz: req.tz,
    });
    return {providerTz: res.providerTz, tz: res.tz, durationMin: res.durationMin, bufferMin: res.bufferMin, slots: res.slots};
  }

  async createReservation(req: reservation.CreateReservationRequest): Promise<reservation.ReservationResult> {
    const res = await this.service.create({
      providerId: req.providerId,
      consumerId: req.consumerId,
      serviceIds: req.serviceIds,
      startAt: requiredInstant(req.startAt, 'startAt'),
      idempotencyKey: req.idempotencyKey,
    });
    return {httpStatus: res.status, reservation: toProto(res.body)};
  }

  async cancelReservation(req: reservation.CancelReservationRequest): Promise<reservation.ReservationResult> {
    const res = await this.service.cancel({reservationId: req.reservationId, idempotencyKey: req.idempotencyKey, reason: req.reason});
    return {httpStatus: res.status, reservation: toProto(res.body)};
  }

  async rescheduleReservation(req: reservation.RescheduleReservationRequest): Promise<reservation.RescheduleResult> {
    const res = await this.service.reschedule({
      reservationId: req.reservationId,
      serviceIds: req.serviceIds,
      startAt: requiredInstant(req.startAt, 'startAt'),
      idempotencyKey: req.idempotencyKey,
    });
    return {httpStatus: res.status, cancelled: toProto(res.body.cancelled), created: toProto(res.body.created)};
  }

  async confirmReservation(req: reservation.ProviderReservationActionRequest): Promise<reservation.Reservation> {
    return toProto(await this.service.confirm(req.providerId, req.reservationId));
  }

  async markNoShow(req: reservation.ProviderReservationActionRequest): Promise<reservation.Reservation> {
    return toProto(await this.service.noShow(req.providerId, req.reservationId));
  }

  async listProviderReservations(req: reservation.ListProviderReservationsRequest): Promise<reservation.ListProviderReservationsResponse> {
    const list = await this.service.listForProvider(req.providerId, {
      from: req.from ? fromTimestamp(req.from) : undefined,
      to: req.to ? fromTimestamp(req.to) : undefined,
      statuses: statuses(req.statuses),
    });
    return {
      items: list.map((d) => ({
        id: d.id,
        status: d.status as reservation.ReservationStatus,
        startAt: toTimestamp(d.startAt),
        endAt: toTimestamp(d.endAt),
        expiresAt: toTimestampOpt(d.expiresAt),
        price: d.price,
        currency: d.currency as common.Currency,
        services: d.services,
        consumerId: d.consumerId,
        paymentMode: d.paymentMode as common.PaymentMode,
      })),
    };
  }

  async listConsumerReservations(req: reservation.ListConsumerReservationsRequest): Promise<reservation.ListConsumerReservationsResponse> {
    const rows = await this.service.listForConsumer(req.consumerId, {
      from: req.from ? fromTimestamp(req.from) : undefined,
      to: req.to ? fromTimestamp(req.to) : undefined,
      statuses: statuses(req.statuses),
    });
    return {
      items: rows.map((r) => ({
        id: r.id,
        provider: {slug: r.provider_slug, name: r.provider_name},
        status: r.status as reservation.ReservationStatus,
        startAt: toTimestamp(r.start_at),
        endAt: toTimestamp(r.end_at),
        expiresAt: toTimestampOpt(r.expires_at),
        price: r.price,
        currency: r.currency as common.Currency,
        services: r.services,
        rated: r.rated,
        providerId: r.provider_id,
        paymentMode: r.payment_mode as common.PaymentMode,
      })),
    };
  }

  async getReservation(req: reservation.GetReservationRequest): Promise<reservation.Reservation> {
    return toProto(await this.service.get(req.reservationId));
  }

  async rateReservation(req: reservation.RateReservationRequest): Promise<reservation.Rating> {
    const r = await this.service.rate(req.consumerId, req.reservationId, req.score, req.comment);
    return {reservationId: r.reservationId, score: r.score, comment: r.comment ?? undefined, createdAt: toTimestamp(r.createdAt)};
  }

  async listRatings(req: reservation.ListRatingsRequest): Promise<reservation.ListRatingsResponse> {
    const r = await this.service.listRatings(req.providerId, req.page?.page ?? 0, req.page?.pageSize ?? 0);
    return {
      average: r.average,
      count: r.count,
      page: {page: r.page, pageSize: r.pageSize, total: r.count},
      items: r.items.map((i) => ({score: i.score, comment: i.comment ?? undefined, createdAt: toTimestamp(i.createdAt)})),
    };
  }
}
