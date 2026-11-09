// gRPC messages -> the monolith's JSON. Timestamps become ISO strings (`Date#toISOString`, as JSON.stringify did).
import {type auth, type catalog, fromTimestamp, type payment, type reservation, type Timestamp} from '@rd/proto';

const iso = (ts: Timestamp): string => fromTimestamp(ts).toISOString();
const isoOrNull = (ts: Timestamp | null | undefined): string | null => (ts ? iso(ts) : null);
const orNull = <T>(v: T | null | undefined): T | null => v ?? null;
const roleOrNull = (r: string | null | undefined): string | null => (r && r !== 'ROLE_UNSPECIFIED' ? r : null);

export function actorJson(a: {userId: string; role?: string | null; providerId?: string | null; consumerId?: string | null}) {
  return {
    userId: a.userId,
    role: roleOrNull(a.role),
    ...(a.providerId ? {providerId: a.providerId} : {}),
    ...(a.consumerId ? {consumerId: a.consumerId} : {}),
  };
}

export function meJson(account: auth.Account, provider?: {slug: string; timeZone: string}) {
  const role = roleOrNull(account.role);
  return {
    userId: account.userId,
    name: account.name,
    email: account.email,
    role,
    ...(provider && role === 'PROVIDER' ? {provider} : {}),
    ...(role === 'CONSUMER' ? {consumer: {dateOfBirth: orNull(account.consumer?.dateOfBirth)}} : {}),
  };
}

export function settingsJson(s: catalog.Settings) {
  return {
    slug: s.slug,
    bio: orNull(s.bio),
    timeZone: s.timeZone,
    cancellationCutoffMinutes: s.cancellationCutoffMinutes,
    minNoticeMinutes: s.minNoticeMinutes,
    maxAdvanceDays: s.maxAdvanceDays,
    pendingHoldMinutes: s.pendingHoldMinutes,
    autoConfirm: s.autoConfirm,
  };
}

export function serviceJson(s: catalog.Service) {
  return {
    id: s.id,
    title: s.title,
    price: s.price,
    currency: s.currency,
    duration: s.duration,
    bufferMinutes: s.bufferMinutes,
    paymentMode: s.paymentMode,
    archivedAt: isoOrNull(s.archivedAt),
  };
}

export function publicServiceJson(s: catalog.Service) {
  const {archivedAt: _archivedAt, ...rest} = serviceJson(s);
  return rest;
}

export function scheduleJson(s: catalog.Schedule) {
  return s.intervals.map((i) => ({dayOfWeek: i.dayOfWeek, start: i.start, end: i.end}));
}

export function exceptionJson(e: catalog.ProviderException) {
  return {id: e.id, startAt: iso(e.startAt!), endAt: iso(e.endAt!), reason: orNull(e.reason)};
}

export function reservationJson(r: reservation.Reservation) {
  return {
    id: r.id,
    providerSlug: r.providerSlug,
    status: r.status,
    startAt: iso(r.startAt!),
    endAt: iso(r.endAt!),
    expiresAt: isoOrNull(r.expiresAt),
    price: r.price,
    currency: r.currency,
    services: r.services.map((s) => ({id: s.id, title: s.title})),
    paymentMode: r.paymentMode,
  };
}

export function providerReservationJson(r: reservation.ProviderReservationItem, consumer: {name: string; email: string}) {
  return {
    id: r.id,
    status: r.status,
    startAt: iso(r.startAt!),
    endAt: iso(r.endAt!),
    expiresAt: isoOrNull(r.expiresAt),
    price: r.price,
    currency: r.currency,
    consumer,
    services: r.services.map((s) => ({id: s.id, title: s.title})),
    paymentMode: r.paymentMode,
  };
}

export function consumerReservationJson(r: reservation.ConsumerReservationItem) {
  return {
    id: r.id,
    provider: {slug: r.provider?.slug ?? '', name: r.provider?.name ?? ''},
    status: r.status,
    startAt: iso(r.startAt!),
    endAt: iso(r.endAt!),
    expiresAt: isoOrNull(r.expiresAt),
    price: r.price,
    currency: r.currency,
    services: r.services.map((s) => ({id: s.id, title: s.title})),
    rated: r.rated,
    paymentMode: r.paymentMode,
  };
}

export function ratingJson(r: reservation.Rating) {
  return {reservationId: r.reservationId, score: r.score, comment: orNull(r.comment), createdAt: iso(r.createdAt!)};
}

/** New route (not in the monolith): the payment a reservation is waiting for. */
export function paymentJson(p: payment.Payment) {
  return {
    id: p.id,
    reservationId: p.reservationId,
    status: p.status,
    amount: p.amount,
    currency: p.currency,
    checkoutUrl: orNull(p.checkoutUrl),
    expiresAt: isoOrNull(p.expiresAt),
    createdAt: iso(p.createdAt!),
    updatedAt: iso(p.updatedAt!),
  };
}
