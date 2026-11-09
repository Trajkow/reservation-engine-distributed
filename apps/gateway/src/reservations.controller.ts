import {Body, Controller, Get, Headers, HttpCode, Param, Post, Query, Res} from '@nestjs/common';
import {AppError} from '@rd/service-kit';
import {toTimestamp, toTimestampOpt, type reservation} from '@rd/proto';
import type {Response} from 'express';
import {type Actor, CurrentActor, RequireRole} from './auth/actor.js';
import {Clients} from './clients.js';
import {
  cancelReservationSchema,
  consumerReservationsQuerySchema,
  createReservationSchema,
  listProviderReservationsSchema,
  ratingSchema,
  rescheduleSchema,
  type CancelReservationDto,
  type ConsumerReservationsQuery,
  type CreateReservationDto,
  type ListProviderReservationsQuery,
  type RatingDto,
  type RescheduleDto,
} from './dto.js';
import {
  consumerReservationJson,
  paymentJson,
  providerReservationJson,
  ratingJson,
  reservationJson,
} from './mappers.js';
import {ProviderLookup} from './provider-lookup.js';
import {RateLimit} from './rate-limit.js';
import {parseIdempotencyKey, ZodValidationPipe} from './validation.js';

const statuses = (s: string[] | undefined) => (s ?? []) as unknown as reservation.ReservationStatus[];

@Controller()
export class ReservationsController {
  constructor(
    private readonly clients: Clients,
    private readonly lookup: ProviderLookup,
  ) {}

  // ---- consumer
  @Post('providers/:slug/reservations')
  @RateLimit.booking()
  @RequireRole('CONSUMER')
  async create(
    @CurrentActor() actor: Actor,
    @Param('slug') slug: string,
    @Headers('idempotency-key') keyHeader: string | undefined,
    @Body(new ZodValidationPipe(createReservationSchema)) dto: CreateReservationDto,
    @Res({passthrough: true}) res: Response,
  ) {
    const key = parseIdempotencyKey(keyHeader);
    const providerId = await this.lookup.idForSlug(slug);
    const result = await this.clients.reservation.createReservation(
      {providerId, consumerId: actor.consumerId!, serviceIds: dto.serviceIds, startAt: toTimestamp(dto.startAt), idempotencyKey: key},
      {tenantId: providerId},
    );
    res.status(result.httpStatus || 201);
    return reservationJson(result.reservation!);
  }

  @Post('reservations/:id/cancel')
  @RateLimit.booking()
  @RequireRole('CONSUMER', 'PROVIDER')
  @HttpCode(200)
  async cancel(
    @CurrentActor() _actor: Actor,
    @Param('id') id: string,
    @Headers('idempotency-key') keyHeader: string | undefined,
    @Body(new ZodValidationPipe(cancelReservationSchema)) dto: CancelReservationDto,
    @Res({passthrough: true}) res: Response,
  ) {
    const key = parseIdempotencyKey(keyHeader);
    const result = await this.clients.reservation.cancelReservation({reservationId: id, idempotencyKey: key, reason: dto.reason});
    res.status(result.httpStatus || 200);
    return reservationJson(result.reservation!);
  }

  @Post('reservations/:id/reschedule')
  @RateLimit.booking()
  @RequireRole('CONSUMER')
  async reschedule(
    @Param('id') id: string,
    @Headers('idempotency-key') keyHeader: string | undefined,
    @Body(new ZodValidationPipe(rescheduleSchema)) dto: RescheduleDto,
    @Res({passthrough: true}) res: Response,
  ) {
    const key = parseIdempotencyKey(keyHeader);
    const result = await this.clients.reservation.rescheduleReservation({
      reservationId: id,
      serviceIds: dto.serviceIds ?? [],
      startAt: toTimestamp(dto.startAt),
      idempotencyKey: key,
    });
    res.status(result.httpStatus || 201);
    return {cancelled: reservationJson(result.cancelled!), created: reservationJson(result.created!)};
  }

  @Get('me/reservations')
  @RequireRole('CONSUMER')
  async listMine(
    @CurrentActor() actor: Actor,
    @Query(new ZodValidationPipe(consumerReservationsQuerySchema)) q: ConsumerReservationsQuery,
  ) {
    const res = await this.clients.reservation.listConsumerReservations({
      consumerId: actor.consumerId!,
      from: toTimestampOpt(q.from),
      to: toTimestampOpt(q.to),
      statuses: statuses(q.status),
    });
    return res.items.map(consumerReservationJson);
  }

  @Post('reservations/:id/rating')
  @RateLimit.sensitive()
  @RequireRole('CONSUMER')
  async rate(
    @CurrentActor() actor: Actor,
    @Param('id') id: string,
    @Body(new ZodValidationPipe(ratingSchema)) dto: RatingDto,
  ) {
    const res = await this.clients.reservation.rateReservation({
      reservationId: id,
      consumerId: actor.consumerId!,
      score: dto.score,
      comment: dto.comment,
    });
    return ratingJson(res);
  }

  // ---- provider
  @Get('provider/reservations')
  @RequireRole('PROVIDER')
  async listProvider(
    @CurrentActor() actor: Actor,
    @Query(new ZodValidationPipe(listProviderReservationsSchema)) q: ListProviderReservationsQuery,
  ) {
    const res = await this.clients.reservation.listProviderReservations({
      providerId: actor.providerId!,
      from: toTimestampOpt(q.from),
      to: toTimestampOpt(q.to),
      statuses: statuses(q.status),
    });
    // The only route that shows a consumer's name and email: composed from Auth.
    const ids = [...new Set(res.items.map((i) => i.consumerId))];
    const names = ids.length ? await this.clients.auth.getConsumerNames({ids}) : {names: {}, emails: {}};
    return res.items.map((i) =>
      providerReservationJson(i, {name: names.names[i.consumerId] ?? '', email: names.emails[i.consumerId] ?? ''}),
    );
  }

  @Post('provider/reservations/:id/confirm')
  @RequireRole('PROVIDER')
  @HttpCode(200)
  async confirm(@CurrentActor() actor: Actor, @Param('id') id: string) {
    return reservationJson(await this.clients.reservation.confirmReservation({providerId: actor.providerId!, reservationId: id}));
  }

  @Post('provider/reservations/:id/no-show')
  @RequireRole('PROVIDER')
  @HttpCode(200)
  async noShow(@CurrentActor() actor: Actor, @Param('id') id: string) {
    return reservationJson(await this.clients.reservation.markNoShow({providerId: actor.providerId!, reservationId: id}));
  }

  // ---- payment (new)
  /** The reservation's payment (consumer who owns it, or its provider). Not created yet -> 404 PAYMENT_NOT_READY. */
  @Get('reservations/:id/payment')
  @RequireRole('CONSUMER', 'PROVIDER')
  async payment(@Param('id') id: string) {
    // Reservation enforces access (unknown or not yours -> 404) and tells us the tenant for the RLS-protected payment row.
    const r = await this.clients.reservation.getReservation({reservationId: id});
    try {
      const p = await this.clients.payment.getPaymentForReservation({reservationId: id}, {tenantId: r.providerId});
      return paymentJson(p);
    } catch (err) {
      if (err instanceof AppError && err.code === 'NOT_FOUND') {
        throw new AppError('PAYMENT_NOT_READY', 'The payment for this reservation is not ready yet');
      }
      throw err;
    }
  }
}
