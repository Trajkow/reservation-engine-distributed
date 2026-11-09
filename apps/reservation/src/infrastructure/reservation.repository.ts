import {randomUUID} from 'node:crypto';
import {Injectable} from '@nestjs/common';
import {Prisma} from '../generated/prisma/client.js';
import type {ReservationStatus} from '../domain/reservation-status.js';
import type {CurrencyName, PaymentModeName, ReservationDto, Tx} from '../types.js';
import {PrismaService} from '../prisma.js';

export type ReservationRow = {
  id: string;
  providerId: string;
  consumerId: string;
  status: ReservationStatus;
  startAt: Date;
  /** upper(booking_window): includes the buffer. */
  windowEnd: Date;
  bufferMinutes: number;
  expiresAt: Date | null;
  price: string;
  currency: CurrencyName;
  providerSlug: string;
  providerName: string;
  paymentMode: PaymentModeName;
  feeId: string | null;
  feeAmount: string;
};

export type ReservationView = ReservationRow & {services: {id: string; title: string}[]};

export type BusyWindow = {startAt: Date; endAt: Date};

const COLUMNS = Prisma.sql`
  r.id, r.provider_id AS "providerId", r.consumer_id AS "consumerId", r.status::text AS status,
  lower(r.booking_window) AS "startAt", upper(r.booking_window) AS "windowEnd",
  r.buffer_minutes AS "bufferMinutes", r.expires_at AS "expiresAt", r.price::text AS price, r.currency::text AS currency,
  r.provider_slug AS "providerSlug", r.provider_name AS "providerName", r.payment_mode::text AS "paymentMode",
  r.fee_id AS "feeId", r.fee_amount::text AS "feeAmount"`;

/** `endAt` excludes the buffer: it is `upper(booking_window) - buffer_minutes`. */
export function endAtOf(r: {windowEnd: Date; bufferMinutes: number}): Date {
  return new Date(r.windowEnd.getTime() - r.bufferMinutes * 60_000);
}

export function toReservationDto(v: ReservationView): ReservationDto {
  return {
    id: v.id,
    providerSlug: v.providerSlug,
    status: v.status,
    startAt: v.startAt.toISOString(),
    endAt: endAtOf(v).toISOString(),
    expiresAt: v.expiresAt ? v.expiresAt.toISOString() : null,
    price: v.price,
    currency: v.currency,
    services: v.services,
    providerId: v.providerId,
    consumerId: v.consumerId,
    paymentMode: v.paymentMode,
    feeAmount: v.feeAmount,
  };
}

/** Raw SQL because `booking_window` is an Unsupported(tstzrange) column. All methods run inside TenantTx. */
@Injectable()
export class ReservationRepository {
  constructor(private readonly prisma: PrismaService) {}

  /** Consumers don't know a reservation's provider: resolve it, but only for the consumer's own reservation. */
  async providerIdFor(consumerId: string, reservationId: string): Promise<string | null> {
    const [row] = await this.prisma.$queryRaw<{provider_id: string | null}[]>`
      SELECT reservation.lookup_reservation_provider(${reservationId}, ${consumerId}) AS provider_id`;
    return row?.provider_id ?? null;
  }

  /**
   * Serialises booking writes of one provider for the rest of the transaction. Without it, concurrent inserts into the
   * `no_overlapping_bookings` exclusion constraint wait on each other and Postgres resolves the cycles by aborting
   * victims after `deadlock_timeout` (1 s). The constraint stays the final guard; this only avoids the pile-up.
   */
  async lockProviderBookings(tx: Tx, providerId: string): Promise<void> {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${'bookings:' + providerId}, 0))`;
  }

  async insert(
    tx: Tx,
    r: {
      providerId: string;
      consumerId: string;
      startAt: Date;
      windowEnd: Date;
      bufferMinutes: number;
      price: string;
      currency: CurrencyName;
      status: 'PENDING' | 'CONFIRMED';
      expiresAt: Date | null;
      providerSlug: string;
      providerName: string;
      paymentMode: PaymentModeName;
      feeId: string | null;
      feeAmount: string;
    },
  ): Promise<string> {
    const [row] = await tx.$queryRaw<{id: string}[]>`
      INSERT INTO reservation.reservation
        (id, provider_id, consumer_id, booking_window, buffer_minutes, price, currency, status, expires_at,
         provider_slug, provider_name, payment_mode, fee_id, fee_amount, updated_at)
      VALUES (gen_random_uuid()::text, ${r.providerId}, ${r.consumerId},
              tstzrange(${r.startAt}::timestamptz, ${r.windowEnd}::timestamptz, '[)'), ${r.bufferMinutes},
              ${r.price}::numeric, ${r.currency}::"reservation"."Currency", ${r.status}::"reservation"."ReservationStatus",
              ${r.expiresAt}::timestamptz, ${r.providerSlug}, ${r.providerName},
              ${r.paymentMode}::"reservation"."PaymentMode", ${r.feeId}, ${r.feeAmount}::numeric, now())
      RETURNING id`;
    return row.id;
  }

  async addServices(
    tx: Tx,
    providerId: string,
    reservationId: string,
    services: {id: string; title: string; duration: number; bufferMinutes: number; price: string; currency: CurrencyName}[],
  ): Promise<void> {
    await tx.reservationService.createMany({
      data: services.map((s) => ({
        id: randomUUID(),
        providerId,
        reservationId,
        serviceId: s.id,
        title: s.title,
        duration: s.duration,
        bufferMinutes: s.bufferMinutes,
        price: s.price,
        currency: s.currency,
      })),
    });
  }

  async findById(tx: Tx, id: string, opts: {lock?: boolean; consumerId?: string} = {}): Promise<ReservationRow | null> {
    const consumerFilter = opts.consumerId ? Prisma.sql`AND r.consumer_id = ${opts.consumerId}` : Prisma.empty;
    const lock = opts.lock ? Prisma.sql`FOR UPDATE` : Prisma.empty;
    const rows = await tx.$queryRaw<ReservationRow[]>(
      Prisma.sql`SELECT ${COLUMNS} FROM reservation.reservation r WHERE r.id = ${id} ${consumerFilter} ${lock}`,
    );
    return rows[0] ?? null;
  }

  async findView(tx: Tx, id: string): Promise<ReservationView> {
    const row = await this.findById(tx, id);
    if (!row) throw new Error(`reservation ${id} not found`);
    return (await this.withServices(tx, [row]))[0];
  }

  async withServices(tx: Tx, rows: ReservationRow[]): Promise<ReservationView[]> {
    if (!rows.length) return [];
    const links = await tx.reservationService.findMany({
      where: {reservationId: {in: rows.map((r) => r.id)}},
      select: {reservationId: true, serviceId: true, title: true},
      orderBy: [{title: 'asc'}, {serviceId: 'asc'}],
    });
    return rows.map((r) => ({
      ...r,
      services: links.filter((l) => l.reservationId === r.id).map((l) => ({id: l.serviceId, title: l.title})),
    }));
  }

  /** Atomic transition: only updates while the row is still in one of `from`. Returns false if nothing matched. */
  async transition(
    tx: Tx,
    id: string,
    to: ReservationStatus,
    from: ReservationStatus[],
    opts: {notExpired?: boolean} = {},
  ): Promise<boolean> {
    const expiry = opts.notExpired ? Prisma.sql`AND expires_at > now()` : Prisma.empty;
    const rows = await tx.$queryRaw<{id: string}[]>(Prisma.sql`
      UPDATE reservation.reservation
      SET status = ${to}::"reservation"."ReservationStatus", updated_at = now()
      WHERE id = ${id} AND status::text IN (${Prisma.join(from)}) ${expiry}
      RETURNING id`);
    return rows.length > 0;
  }

  async listForProvider(tx: Tx, q: {from: Date; to: Date; statuses?: ReservationStatus[]}): Promise<ReservationRow[]> {
    const statusFilter = q.statuses?.length ? Prisma.sql`AND r.status::text IN (${Prisma.join(q.statuses)})` : Prisma.empty;
    return tx.$queryRaw<ReservationRow[]>(Prisma.sql`
      SELECT ${COLUMNS}
      FROM reservation.reservation r
      WHERE r.booking_window && tstzrange(${q.from}::timestamptz, ${q.to}::timestamptz, '[)') ${statusFilter}
      ORDER BY lower(r.booking_window), r.id`);
  }

  /**
   * Windows of PENDING/CONFIRMED reservations overlapping [from, to). Reservations starting before `from` are
   * included. The caller pads `to` by the booking length so a candidate's trailing buffer is checked too.
   */
  findBusyWindows(tx: Tx, from: Date, to: Date): Promise<BusyWindow[]> {
    return tx.$queryRaw<BusyWindow[]>`
      SELECT lower(booking_window) AS "startAt", upper(booking_window) AS "endAt"
      FROM reservation.reservation
      WHERE status IN ('PENDING', 'CONFIRMED')
        AND booking_window && tstzrange(${from}::timestamptz, ${to}::timestamptz, '[)')
      ORDER BY lower(booking_window)`;
  }
}
