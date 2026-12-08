import {randomUUID} from 'node:crypto';
import {z} from 'zod';

// ---- routing keys (docs/architecture/arhitektura.md §6.2-6.3, docs/architecture/event-catalog.md)

export const RoutingKey = {
  AccountOnboarded: 'account.onboarded',
  ReservationHeld: 'reservation.held',
  ReservationConfirmed: 'reservation.confirmed',
  ReservationExpired: 'reservation.expired',
  ReservationCancelled: 'reservation.cancelled',
  PaymentSucceeded: 'payment.succeeded',
  PaymentFailed: 'payment.failed',
  PaymentRefundRequested: 'payment.refund_requested',
  PaymentRefunded: 'payment.refunded',
} as const;

export type EventType = (typeof RoutingKey)[keyof typeof RoutingKey];

export const EVENT_TYPES = Object.values(RoutingKey) as EventType[];

export const EVENT_VERSION = 1;

/** `tenantId` of non-tenant events (the consumer runs those handlers in a plain transaction, not `TenantTx`). */
export const NO_TENANT = '';

// ---- building blocks

/** Decimal string with exactly 2 decimals, e.g. `"1500.00"`. */
const money = z.string().regex(/^\d+\.\d{2}$/, 'amount must be a decimal string with 2 decimals');
const currency = z.enum(['EUR', 'MKD']);
const instant = z.iso.datetime({offset: true});
const id = z.string().min(1);
const paymentMode = z.enum(['FREE', 'PAY_ON_SITE', 'PAY_UPFRONT']);

// ---- payloads (v1)

export const payloadSchemas = {
  'account.onboarded': z.object({
    userId: id,
    role: z.enum(['PROVIDER', 'CONSUMER']),
    name: z.string(),
    email: z.string(),
  }),
  'reservation.held': z.object({
    reservationId: id,
    providerId: id,
    consumerId: id,
    amount: money,
    currency,
    feeId: id,
    feeAmount: money,
    startAt: instant,
    expiresAt: instant,
  }),
  'reservation.confirmed': z.object({
    reservationId: id,
    providerId: id,
    consumerId: id,
    startAt: instant,
    endAt: instant,
    paymentMode,
  }),
  'reservation.expired': z.object({
    reservationId: id,
    providerId: id,
  }),
  'reservation.cancelled': z.object({
    reservationId: id,
    providerId: id,
    consumerId: id,
    cancelledBy: z.enum(['CONSUMER', 'PROVIDER', 'ADMIN', 'SYSTEM']),
    paymentMode,
  }),
  'payment.succeeded': z.object({
    paymentId: id,
    reservationId: id,
    amount: money,
    currency,
  }),
  'payment.failed': z.object({
    paymentId: id,
    reservationId: id,
    reason: z.string(),
  }),
  'payment.refund_requested': z.object({
    reservationId: id,
    paymentId: id,
    reason: z.literal('LATE_PAYMENT'),
  }),
  'payment.refunded': z.object({
    paymentId: id,
    reservationId: id,
    amount: money,
    currency,
    reason: z.enum(['LATE_PAYMENT', 'CANCELLED']),
  }),
} as const satisfies Record<EventType, z.ZodType>;

export type PayloadOf<T extends EventType> = z.infer<(typeof payloadSchemas)[T]>;

// ---- envelope

const envelopeBase = {
  id: z.uuid(),
  version: z.number().int().min(1),
  occurredAt: instant,
  correlationId: z.uuid(),
  /** providerId for tenant events, `""` for non-tenant events (`account.onboarded`). */
  tenantId: z.string(),
};

/** Envelope with an untyped payload and any `type` string: the first step of consuming (routing by type). */
export const EventEnvelopeSchema = z.object({
  ...envelopeBase,
  type: z.string().min(1),
  payload: z.unknown(),
});
export type EventEnvelope = z.infer<typeof EventEnvelopeSchema>;

export type DomainEvent<T extends EventType = EventType> = {
  [K in T]: {
    id: string;
    type: K;
    version: number;
    occurredAt: string;
    correlationId: string;
    tenantId: string;
    payload: PayloadOf<K>;
  };
}[T];

const typedEnvelopeSchemas = Object.fromEntries(
  EVENT_TYPES.map((type) => [
    type,
    z
      .object({...envelopeBase, type: z.literal(type), payload: payloadSchemas[type]})
      .refine((e) => (type === RoutingKey.AccountOnboarded ? e.tenantId === NO_TENANT : e.tenantId !== NO_TENANT), {
        message:
          type === RoutingKey.AccountOnboarded
            ? 'tenantId must be "" for account.onboarded'
            : 'tenantId (providerId) must not be empty for tenant events',
        path: ['tenantId'],
      }),
  ]),
) as unknown as Record<EventType, z.ZodType<DomainEvent>>;

export class InvalidEventError extends Error {
  constructor(
    readonly reason: 'INVALID_ENVELOPE' | 'UNKNOWN_TYPE' | 'UNSUPPORTED_VERSION' | 'INVALID_PAYLOAD',
    message: string,
    readonly issues: {path: PropertyKey[]; message: string}[] = [],
  ) {
    super(message);
    this.name = 'InvalidEventError';
  }
}

export function isEventType(type: string): type is EventType {
  return (EVENT_TYPES as string[]).includes(type);
}

function toJson(raw: unknown): unknown {
  if (typeof raw === 'string') return JSON.parse(raw);
  if (raw instanceof Uint8Array) return JSON.parse(Buffer.from(raw).toString('utf8'));
  return raw;
}

/**
 * Step 1 of consuming: validate the envelope only (payload untouched), so the consumer can route by `type` and
 * ack-and-ignore types it has no handler for. Accepts an object, a JSON string or a Buffer.
 */
export function parseEnvelope(raw: unknown): EventEnvelope {
  let json: unknown;
  try {
    json = toJson(raw);
  } catch {
    throw new InvalidEventError('INVALID_ENVELOPE', 'Message body is not valid JSON');
  }
  const result = EventEnvelopeSchema.safeParse(json);
  if (!result.success) {
    throw new InvalidEventError(
      'INVALID_ENVELOPE',
      `Invalid envelope: ${result.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ')}`,
      result.error.issues.map((i) => ({path: i.path, message: i.message})),
    );
  }
  return result.data;
}

/** Full validation (envelope + payload of the known type) -> discriminated union. Throws `InvalidEventError`. */
export function parseEvent(raw: unknown): DomainEvent {
  const envelope = parseEnvelope(raw);
  if (!isEventType(envelope.type)) {
    throw new InvalidEventError('UNKNOWN_TYPE', `Unknown event type "${envelope.type}"`);
  }
  if (envelope.version !== EVENT_VERSION) {
    throw new InvalidEventError('UNSUPPORTED_VERSION', `Unsupported version ${envelope.version} of ${envelope.type}`);
  }
  const result = typedEnvelopeSchemas[envelope.type].safeParse(envelope);
  if (!result.success) {
    throw new InvalidEventError(
      'INVALID_PAYLOAD',
      `Invalid ${envelope.type}: ${result.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ')}`,
      result.error.issues.map((i) => ({path: i.path, message: i.message})),
    );
  }
  return result.data;
}

/**
 * Build a validated event: fills `id`, `occurredAt`, `version`. `tenantId` is the providerId, or `""` (NO_TENANT) for
 * `account.onboarded`. Throws `InvalidEventError` if the payload does not match the schema.
 */
export function makeEvent<T extends EventType>(
  type: T,
  payload: PayloadOf<T>,
  meta: {correlationId: string; tenantId: string; id?: string; occurredAt?: Date},
): DomainEvent<T> {
  const event = {
    id: meta.id ?? randomUUID(),
    type,
    version: EVENT_VERSION,
    occurredAt: (meta.occurredAt ?? new Date()).toISOString(),
    correlationId: meta.correlationId,
    tenantId: meta.tenantId,
    payload,
  };
  return parseEvent(event) as DomainEvent<T>;
}
