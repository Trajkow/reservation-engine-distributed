import {randomUUID} from 'node:crypto';
import {Injectable} from '@nestjs/common';
import {DateTime} from 'luxon';
import {
  AppError,
  assertActsAsConsumer,
  assertActsAsProvider,
  currentContext,
  isUniqueViolation,
  Outbox,
  requireActor,
  TenantTx,
  type RequestActor,
} from '@rd/service-kit';
import {CatalogGateway, type BookingContext} from './catalog.js';
import {bookingLength} from './domain/booking-length.js';
import {sumPrices} from './domain/money.js';
import {isTerminal, type ReservationStatus} from './domain/reservation-status.js';
import {computeSlots, isSlotAvailable} from './domain/slots.js';
import {cancelledEvent, confirmedEvent, heldEvent} from './events.js';
import {IdempotencyRepository, parseIdempotencyKey} from './infrastructure/idempotency.repository.js';
import {requestHash} from './infrastructure/request-hash.js';
import {ReservationRepository, toReservationDto} from './infrastructure/reservation.repository.js';
import {PrismaService} from './prisma.js';
import type {PaymentModeName, ReservationDto, Tx} from './types.js';

const MAX_RANGE_DAYS = 31;
const DAY_MS = 86_400_000;

export type Result<T> = {status: number; body: T};
export type RescheduleBody = {cancelled: ReservationDto; created: ReservationDto};

const notFound = () => new AppError('NOT_FOUND', 'Reservation not found');

function validation(message: string): AppError {
  return new AppError('VALIDATION_FAILED', message);
}

function checkServiceIds(ids: string[]): void {
  if (ids.length < 1 || ids.length > 5 || ids.some((id) => !id)) {
    throw validation('serviceIds must contain 1-5 ids');
  }
}

/** PAY_UPFRONT if any booked service is, else PAY_ON_SITE if any is, else FREE. */
export function reservationPaymentMode(modes: PaymentModeName[]): PaymentModeName {
  if (modes.includes('PAY_UPFRONT')) return 'PAY_UPFRONT';
  if (modes.includes('PAY_ON_SITE')) return 'PAY_ON_SITE';
  return 'FREE';
}

/** `reservation.held` always names a fee; a provider without a fee row owes 0 and gets this placeholder id. */
export const NO_FEE_ID = '00000000-0000-0000-0000-000000000000';

@Injectable()
export class ReservationsService {
  constructor(
    private readonly catalog: CatalogGateway,
    private readonly tenant: TenantTx<Tx>,
    private readonly idempotency: IdempotencyRepository,
    private readonly reservations: ReservationRepository,
    private readonly outbox: Outbox,
    private readonly prisma: PrismaService,
  ) {}

  // ---- slots (public)

  async slots(q: {providerId: string; serviceIds: string[]; from: string; to: string; tz?: string}) {
    checkServiceIds(q.serviceIds);
    // Catalog is read BEFORE the transaction (consistency trade-off: settings may be slightly older than the tx).
    const ctx = await this.catalog.getBookingContext(q.providerId, q.serviceIds);
    const tz = q.tz || ctx.provider.timeZone;
    if (!DateTime.local().setZone(tz).isValid) throw validation('Invalid time zone');
    const fromDay = DateTime.fromISO(q.from, {zone: tz}).startOf('day');
    const toDay = DateTime.fromISO(q.to, {zone: tz}).startOf('day');
    if (!fromDay.isValid || !toDay.isValid) throw validation('`from` and `to` must be dates (YYYY-MM-DD)');
    if (toDay < fromDay) throw validation('`to` must not be before `from`');
    if (toDay.diff(fromDay, 'days').days > MAX_RANGE_DAYS) {
      throw new AppError('RANGE_TOO_LARGE', `The range may span at most ${MAX_RANGE_DAYS} days`);
    }
    const from = fromDay.toJSDate();
    const to = toDay.plus({days: 1}).startOf('day').toJSDate(); // `to` is inclusive

    const {durationMin, bufferMin} = bookingLength(ctx.services);
    const now = new Date();
    // Pad the end so a candidate's duration + buffer is checked against bookings after the range.
    const paddedTo = new Date(to.getTime() + (durationMin + bufferMin) * 60_000);
    const busy = await this.tenant.run(ctx.provider.id, (tx) => this.reservations.findBusyWindows(tx, from, paddedTo));

    const starts = computeSlots({
      providerTz: ctx.provider.timeZone,
      schedule: ctx.schedule,
      exceptions: ctx.exceptions,
      busy,
      durationMin,
      bufferMin,
      minNoticeMin: ctx.provider.minNoticeMinutes,
      maxAdvanceDays: ctx.provider.maxAdvanceDays,
      now,
      from,
      to,
    });
    const render = (d: Date) => DateTime.fromJSDate(d, {zone: tz}).toISO({suppressMilliseconds: true})!;
    return {
      providerTz: ctx.provider.timeZone,
      tz,
      durationMin,
      bufferMin,
      slots: starts.map((s) => ({startAt: render(s), endAt: render(new Date(s.getTime() + durationMin * 60_000))})),
    };
  }

  // ---- create

  async create(req: {providerId: string; consumerId: string; serviceIds: string[]; startAt: Date; idempotencyKey: string}) {
    const actor = assertActsAsConsumer(req.consumerId);
    const key = parseIdempotencyKey(req.idempotencyKey);
    checkServiceIds(req.serviceIds);
    const ctx = await this.catalog.getBookingContext(req.providerId, req.serviceIds);
    const providerId = ctx.provider.id;

    return this.tenant.run(providerId, async (tx): Promise<Result<ReservationDto>> => {
      const claim = await this.idempotency.claim(tx, {
        providerId,
        actorUserId: actor.id,
        operation: 'CREATE_RESERVATION',
        key,
        requestHash: requestHash({params: {providerId}, body: {serviceIds: req.serviceIds, startAt: req.startAt.toISOString()}}),
      });
      if (claim.kind === 'replay') return {status: claim.status, body: claim.body as ReservationDto};

      const body = await this.createInTx(tx, ctx, req.consumerId, req.startAt);
      await this.idempotency.complete(tx, claim.id, {reservationId: body.id, status: 201, body});
      return {status: 201, body};
    });
  }

  /**
   * The create steps without idempotency handling (reschedule manages its own key). Inside `TenantTx.run`.
   * `ctx` was read from catalog before the transaction.
   */
  async createInTx(tx: Tx, ctx: BookingContext, consumerId: string, startAt: Date): Promise<ReservationDto> {
    const providerId = ctx.provider.id;
    await this.reservations.lockProviderBookings(tx, providerId);
    const {durationMin, bufferMin} = bookingLength(ctx.services);
    const windowEnd = new Date(startAt.getTime() + (durationMin + bufferMin) * 60_000);
    const now = new Date();

    // App-level re-check for a clear error; the exclusion constraint remains the final guard.
    const busy = await this.reservations.findBusyWindows(tx, startAt, windowEnd);
    const available = isSlotAvailable(
      {
        providerTz: ctx.provider.timeZone,
        schedule: ctx.schedule,
        exceptions: ctx.exceptions,
        busy,
        durationMin,
        bufferMin,
        minNoticeMin: ctx.provider.minNoticeMinutes,
        maxAdvanceDays: ctx.provider.maxAdvanceDays,
        now,
      },
      startAt,
    );
    if (!available) throw new AppError('SLOT_UNAVAILABLE', 'The requested time is not available');

    const paymentMode = reservationPaymentMode(ctx.services.map((s) => s.paymentMode));
    const upfront = paymentMode === 'PAY_UPFRONT';

    // PAY_UPFRONT: always a PENDING hold until payment.succeeded, whatever auto_confirm says.
    const status = upfront ? 'PENDING' : ctx.provider.autoConfirm ? 'CONFIRMED' : 'PENDING';
    const expiresAt = status === 'PENDING' ? new Date(now.getTime() + ctx.provider.pendingHoldMinutes * 60_000) : null;

    const id = await this.reservations.insert(tx, {
      providerId,
      consumerId,
      startAt,
      windowEnd,
      bufferMinutes: bufferMin,
      price: sumPrices(ctx.services.map((s) => s.price)),
      currency: ctx.services[0].currency,
      status,
      expiresAt,
      providerSlug: ctx.provider.slug,
      providerName: ctx.provider.name,
      paymentMode,
      feeId: ctx.fee?.id ?? null,
      feeAmount: ctx.fee?.amount ?? '0.00',
    });
    await this.reservations.addServices(tx, providerId, id, ctx.services);

    const view = await this.reservations.findView(tx, id);
    if (upfront) await this.outbox.add(tx, heldEvent({...view, feeId: view.feeId ?? NO_FEE_ID}));
    else if (status === 'CONFIRMED') await this.outbox.add(tx, confirmedEvent(view));
    return toReservationDto(view);
  }

  // ---- cancel

  async cancel(req: {reservationId: string; idempotencyKey: string; reason?: string}) {
    const actor = requireActor('CONSUMER', 'PROVIDER');
    const key = parseIdempotencyKey(req.idempotencyKey);
    const providerId = actor.role === 'CONSUMER' ? await this.reservations.providerIdFor(actor.id, req.reservationId) : actor.id;
    if (!providerId) throw notFound();
    // Catalog before the transaction; only a consumer is bound by the cutoff.
    const cutoff = actor.role === 'CONSUMER' ? await this.catalog.getCancellationCutoff(providerId) : 0;

    return this.tenant.run(providerId, async (tx): Promise<Result<ReservationDto>> => {
      const claim = await this.idempotency.claim(tx, {
        providerId,
        actorUserId: actor.id,
        operation: 'CANCEL_RESERVATION',
        key,
        requestHash: requestHash({params: {id: req.reservationId}, body: req.reason ? {reason: req.reason} : {}}),
      });
      if (claim.kind === 'replay') return {status: claim.status, body: claim.body as ReservationDto};

      const body = await this.cancelInTx(tx, actor, req.reservationId, cutoff);
      await this.idempotency.complete(tx, claim.id, {reservationId: req.reservationId, status: 200, body});
      return {status: 200, body};
    });
  }

  /** The cancel steps without idempotency handling (reschedule reuses them). Inside `TenantTx.run`. */
  async cancelInTx(tx: Tx, actor: RequestActor, reservationId: string, cutoffMinutes: number): Promise<ReservationDto> {
    const isConsumer = actor.role === 'CONSUMER';
    // Lock the row; RLS hides other providers' reservations, the consumer filter hides other consumers'.
    const row = await this.reservations.findById(tx, reservationId, {lock: true, consumerId: isConsumer ? actor.id : undefined});
    if (!row) throw notFound();
    if (isTerminal(row.status)) throw new AppError('INVALID_STATE', `Reservation is already ${row.status}`);

    if (isConsumer && !(row.startAt.getTime() - Date.now() > cutoffMinutes * 60_000)) {
      throw new AppError('CANCELLATION_CUTOFF_PASSED', 'The cancellation cutoff has passed');
    }

    const changed = await this.reservations.transition(tx, reservationId, 'CANCELLED', ['PENDING', 'CONFIRMED']);
    if (!changed) throw new AppError('INVALID_STATE', 'Reservation can no longer be cancelled');

    await this.outbox.add(tx, cancelledEvent(row, actor.role));
    return toReservationDto(await this.reservations.findView(tx, reservationId));
  }

  // ---- reschedule

  async reschedule(req: {reservationId: string; serviceIds: string[]; startAt: Date; idempotencyKey: string}) {
    const actor = requireActor('CONSUMER');
    const key = parseIdempotencyKey(req.idempotencyKey);
    if (req.serviceIds.length) checkServiceIds(req.serviceIds);
    const providerId = await this.reservations.providerIdFor(actor.id, req.reservationId);
    if (!providerId) throw notFound();

    let serviceIds = req.serviceIds;
    if (!serviceIds.length) {
      serviceIds = await this.tenant.run(providerId, async (tx) => {
        const old = await this.reservations.findById(tx, req.reservationId, {consumerId: actor.id});
        if (!old) throw notFound();
        return (await this.reservations.findView(tx, req.reservationId)).services.map((s) => s.id);
      });
    }
    const ctx = await this.catalog.getBookingContext(providerId, serviceIds);

    return this.tenant.run(providerId, async (tx): Promise<Result<RescheduleBody>> => {
      // Rescheduling creates a reservation, so it shares the CREATE_RESERVATION key space; the hash includes the old id.
      const claim = await this.idempotency.claim(tx, {
        providerId,
        actorUserId: actor.id,
        operation: 'CREATE_RESERVATION',
        key,
        requestHash: requestHash({
          params: {rescheduleOf: req.reservationId},
          body: {serviceIds: req.serviceIds.length ? req.serviceIds : undefined, startAt: req.startAt.toISOString()},
        }),
      });
      if (claim.kind === 'replay') return {status: claim.status, body: claim.body as RescheduleBody};

      // Take the provider's booking lock before any row lock (create takes it too), so the order is always the same.
      await this.reservations.lockProviderBookings(tx, providerId);
      // Old cancelled first so the new window may overlap it; same rules as a plain cancel (terminal -> 409, cutoff).
      const cancelled = await this.cancelInTx(tx, actor, req.reservationId, ctx.provider.cancellationCutoffMinutes);
      const created = await this.createInTx(tx, ctx, actor.id, req.startAt);
      const body: RescheduleBody = {cancelled, created};
      await this.idempotency.complete(tx, claim.id, {reservationId: created.id, status: 201, body});
      return {status: 201, body};
    });
  }

  // ---- provider actions

  /** PENDING -> CONFIRMED, only while the hold has not expired. PAY_UPFRONT + PENDING -> 409 PAYMENT_REQUIRED. */
  confirm(providerId: string, id: string) {
    assertActsAsProvider(providerId);
    return this.act(providerId, id, 'CONFIRMED', ['PENDING'], {notExpired: true});
  }

  /** CONFIRMED -> NO_SHOW; the database trigger rejects it before the window starts (422 INVALID_STATE). */
  noShow(providerId: string, id: string) {
    assertActsAsProvider(providerId);
    return this.act(providerId, id, 'NO_SHOW', ['CONFIRMED']);
  }

  private act(providerId: string, id: string, to: 'CONFIRMED' | 'NO_SHOW', from: ('PENDING' | 'CONFIRMED')[], opts: {notExpired?: boolean} = {}) {
    return this.tenant.run(providerId, async (tx) => {
      if (to === 'CONFIRMED') {
        const row = await this.reservations.findById(tx, id);
        if (row?.status === 'PENDING' && row.paymentMode === 'PAY_UPFRONT') {
          throw new AppError('PAYMENT_REQUIRED', 'This reservation is confirmed by its payment');
        }
      }
      const changed = await this.reservations.transition(tx, id, to, from, opts);
      if (!changed) {
        // RLS makes other providers' reservations invisible, so "missing" and "not yours" are both 404.
        const exists = await this.reservations.findById(tx, id);
        if (!exists) throw notFound();
        throw new AppError('INVALID_STATE', `Reservation is ${exists.status} and cannot move to ${to}`);
      }
      const view = await this.reservations.findView(tx, id);
      if (to === 'CONFIRMED') await this.outbox.add(tx, confirmedEvent(view));
      return toReservationDto(view);
    });
  }

  // ---- reads

  /** Access: the reservation's consumer, its provider, or ADMIN (which must send x-tenant-id); else NOT_FOUND. */
  async get(reservationId: string): Promise<ReservationDto> {
    const actor = requireActor();
    let providerId: string | null | undefined;
    if (actor.role === 'CONSUMER') providerId = await this.reservations.providerIdFor(actor.id, reservationId);
    else if (actor.role === 'PROVIDER') providerId = actor.id;
    else providerId = currentContext().tenantId;
    if (!providerId) throw notFound();
    return this.tenant.run(providerId, async (tx) => {
      const row = await this.reservations.findById(tx, reservationId, {consumerId: actor.role === 'CONSUMER' ? actor.id : undefined});
      if (!row) throw notFound();
      return toReservationDto((await this.reservations.withServices(tx, [row]))[0]);
    });
  }

  async listForProvider(providerId: string, q: {from?: Date; to?: Date; statuses: ReservationStatus[]}) {
    assertActsAsProvider(providerId);
    const from = q.from ?? new Date();
    const to = q.to ?? new Date(from.getTime() + 30 * DAY_MS);
    if (!(from < to)) throw validation('from must be before to');
    if (to.getTime() - from.getTime() > 93 * DAY_MS) throw validation('range may span at most 93 days');
    return this.tenant.run(providerId, async (tx) => {
      const rows = await this.reservations.listForProvider(tx, {from, to, statuses: q.statuses});
      return (await this.reservations.withServices(tx, rows)).map(toReservationDto);
    });
  }

  /** Cross-provider read through the SECURITY DEFINER function; no tenant transaction (and no tenant) needed. */
  async listForConsumer(consumerId: string, q: {from?: Date; to?: Date; statuses: ReservationStatus[]}) {
    assertActsAsConsumer(consumerId);
    const now = Date.now();
    const from = q.from ?? new Date(now - 30 * DAY_MS);
    const to = q.to ?? new Date(now + 365 * DAY_MS);
    if (!(from < to)) throw validation('from must be before to');
    if (to.getTime() - from.getTime() > 400 * DAY_MS) throw validation('range may span at most 400 days');
    const statuses = q.statuses.length ? q.statuses : null;

    return this.prisma.$queryRaw<
      {
        id: string;
        provider_id: string;
        provider_slug: string;
        provider_name: string;
        status: string;
        start_at: Date;
        end_at: Date;
        expires_at: Date | null;
        price: string;
        currency: string;
        payment_mode: string;
        services: {id: string; title: string}[];
        rated: boolean;
      }[]
    >`
      SELECT id, provider_id, provider_slug, provider_name, status, start_at, end_at, expires_at, price::text AS price,
             currency, payment_mode, services, rated
      FROM reservation.consumer_reservations(${consumerId}, ${from}::timestamptz, ${to}::timestamptz, ${statuses}::text[])`;
  }

  // ---- ratings

  async rate(consumerId: string, reservationId: string, score: number, comment?: string) {
    assertActsAsConsumer(consumerId);
    if (!Number.isInteger(score) || score < 1 || score > 5) throw validation('score must be an integer from 1 to 5');
    if (comment && comment.length > 1000) throw validation('comment must be at most 1000 characters');
    const providerId = await this.reservations.providerIdFor(consumerId, reservationId);
    if (!providerId) throw notFound();

    try {
      return await this.tenant.run(providerId, async (tx) => {
        const row = await this.reservations.findById(tx, reservationId, {consumerId});
        if (!row) throw notFound();
        if (row.status !== 'COMPLETED') throw new AppError('NOT_RATEABLE', 'Only completed reservations can be rated');
        const rating = await tx.rating.create({
          data: {id: randomUUID(), providerId, reservationId, score, comment: comment ?? null},
        });
        return {reservationId, score: rating.score, comment: rating.comment, createdAt: rating.createdAt};
      });
    } catch (err) {
      if (isUniqueViolation(err)) throw new AppError('ALREADY_RATED', 'This reservation has already been rated');
      throw err;
    }
  }

  /** Public: no consumer identity in the output. */
  async listRatings(providerId: string, page: number, pageSize: number) {
    if (pageSize > 50) throw validation('pageSize must be at most 50');
    const p = page > 0 ? page : 1;
    const size = pageSize > 0 ? pageSize : 20;
    const {agg, items} = await this.tenant.run(providerId, async (tx) => ({
      agg: await tx.rating.aggregate({_avg: {score: true}, _count: {_all: true}}),
      items: await tx.rating.findMany({
        orderBy: [{createdAt: 'desc'}, {id: 'asc'}],
        skip: (p - 1) * size,
        take: size,
        select: {score: true, comment: true, createdAt: true},
      }),
    }));
    return {
      average: agg._avg.score === null ? undefined : Math.round(agg._avg.score * 100) / 100,
      count: agg._count._all,
      page: p,
      pageSize: size,
      items,
    };
  }
}
