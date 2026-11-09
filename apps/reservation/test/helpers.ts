import {randomUUID} from 'node:crypto';
import {toTimestamp, type reservation} from '@rd/proto';
import {
  consumer,
  dayAt,
  nextMonday,
  providerActor,
  type Actor,
  type FakeProvider,
  type FakeService,
  type Harness,
} from './harness.js';

export type Setup = {
  p: FakeProvider;
  service: FakeService;
  prov: Actor;
  day: string;
  at: (hhmm: string) => Date;
};

/** A UTC provider open Mondays 09:00-12:00 with one FREE service `Cut` (60 min). */
export function setupProvider(
  h: Harness,
  opts: {
    autoConfirm?: boolean;
    cutoffMinutes?: number;
    holdMinutes?: number;
    duration?: number;
    bufferMinutes?: number;
    paymentMode?: FakeService['paymentMode'];
    feeAmount?: string;
    /** The provider has no fee row: catalog leaves `fee` unset. */
    noFee?: boolean;
    price?: string;
  } = {},
): Setup {
  const p = h.catalog.addProvider({
    autoConfirm: opts.autoConfirm ?? true,
    cancellationCutoffMinutes: opts.cutoffMinutes ?? 0,
    pendingHoldMinutes: opts.holdMinutes ?? 15,
    fee: opts.noFee ? null : {id: `fee_${randomUUID()}`, amount: opts.feeAmount ?? '0.00'},
  });
  const service = h.catalog.addService(p, {
    duration: opts.duration ?? 60,
    bufferMinutes: opts.bufferMinutes ?? 0,
    paymentMode: opts.paymentMode ?? 'FREE',
    price: opts.price ?? '20.50',
  });
  const day = nextMonday();
  return {p, service, prov: providerActor(p), day, at: (hhmm) => dayAt(day, hhmm)};
}

export const createReq = (
  s: Setup,
  c: Actor,
  startAt: Date,
  over: Partial<reservation.CreateReservationRequest> = {},
): reservation.CreateReservationRequest => ({
  providerId: s.p.id,
  consumerId: c.id,
  serviceIds: [s.service.id],
  startAt: toTimestamp(startAt),
  idempotencyKey: randomUUID(),
  ...over,
});

export const book = (h: Harness, s: Setup, c: Actor, startAt: Date, over: Partial<reservation.CreateReservationRequest> = {}) =>
  h.as(c).createReservation(createReq(s, c, startAt, over));

export const cancel = (h: Harness, who: Actor, id: string, key = randomUUID()) =>
  h.as(who).cancelReservation({reservationId: id, idempotencyKey: key});

export const newConsumer = consumer;

/** Outbox events (type + payload) written for one reservation, oldest first. */
export async function outboxFor(h: Harness, reservationId: string) {
  const res = await h.admin.query(
    `SELECT routing_key, payload FROM reservation.outbox WHERE payload->'payload'->>'reservationId' = $1 ORDER BY created_at, id`,
    [reservationId],
  );
  return res.rows.map((r) => ({type: r.routing_key as string, event: r.payload as any}));
}

export async function dbRow(h: Harness, id: string) {
  const res = await h.admin.query(
    `SELECT status::text, lower(booking_window) AS start, upper(booking_window) AS "end", buffer_minutes, price::text,
            currency::text, expires_at, provider_slug, provider_name, payment_mode::text, fee_id, fee_amount::text
     FROM reservation.reservation WHERE id = $1`,
    [id],
  );
  return res.rows[0];
}

export async function activeCount(h: Harness, providerId: string) {
  const res = await h.admin.query(
    `SELECT count(*)::int AS n FROM reservation.reservation WHERE provider_id = $1 AND status IN ('PENDING', 'CONFIRMED')`,
    [providerId],
  );
  return res.rows[0].n as number;
}

/**
 * Inserts a reservation straight into the database (owner role, bypassing the insert-in-the-past trigger), for
 * states that cannot be reached through the API in a test: started, ended, due holds.
 */
export async function seedReservation(
  h: Harness,
  s: Setup,
  c: Actor,
  o: {
    status: string;
    start: Date;
    end: Date;
    expiresAt?: Date | null;
    paymentMode?: string;
    feeAmount?: string;
    service?: FakeService;
  },
): Promise<string> {
  const id = randomUUID();
  const svc = o.service ?? s.service;
  await h.admin.query('ALTER TABLE reservation.reservation DISABLE TRIGGER trg_guard_reservation_insert');
  try {
    await h.admin.query(
      `INSERT INTO reservation.reservation (id, provider_id, consumer_id, provider_slug, provider_name, price, status, booking_window, expires_at, payment_mode, fee_id, fee_amount)
       VALUES ($1, $2, $3, $4, $5, 10, $6::"reservation"."ReservationStatus", tstzrange($7::timestamptz, $8::timestamptz, '[)'), $9, $10::"reservation"."PaymentMode", $11, $12)`,
      [id, s.p.id, c.id, s.p.slug, s.p.name, o.status, o.start, o.end, o.expiresAt ?? null, o.paymentMode ?? 'FREE', s.p.fee?.id ?? null, o.feeAmount ?? '0.00'],
    );
  } finally {
    await h.admin.query('ALTER TABLE reservation.reservation ENABLE TRIGGER trg_guard_reservation_insert');
  }
  await h.admin.query(
    `INSERT INTO reservation.reservation_service (id, provider_id, reservation_id, service_id, title, duration, price)
     VALUES ($1, $2, $3, $4, $5, $6, 10)`,
    [randomUUID(), s.p.id, id, svc.id, svc.title, svc.duration],
  );
  return id;
}
