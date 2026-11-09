import {Metadata, status as GrpcStatus} from '@grpc/grpc-js';

/** Error codes of the monolith (+ new ones) with the HTTP status the monolith used for them. */
export const ERROR_CODES = {
  // 400
  VALIDATION_FAILED: 400,
  IDEMPOTENCY_KEY_REQUIRED: 400,
  RANGE_TOO_LARGE: 400,
  SCHEDULE_OVERLAP: 400,
  INVALID_JSON: 400,
  // 401 / 403 / 404
  UNAUTHENTICATED: 401,
  FORBIDDEN: 403,
  ROLE_REQUIRED: 403,
  NOT_FOUND: 404,
  PAYMENT_NOT_READY: 404,
  // 409
  CONFLICT: 409,
  SLOT_TAKEN: 409,
  SLOT_UNAVAILABLE: 409,
  SLUG_TAKEN: 409,
  ROLE_ALREADY_SET: 409,
  SERVICE_ARCHIVED: 409,
  INVALID_STATE: 409,
  IN_PROGRESS: 409,
  CANCELLATION_CUTOFF_PASSED: 409,
  NOT_RATEABLE: 409,
  ALREADY_RATED: 409,
  CONCURRENT_MODIFICATION: 409,
  PAYMENT_REQUIRED: 409,
  // 413 / 415
  PAYLOAD_TOO_LARGE: 413,
  UNSUPPORTED_MEDIA_TYPE: 415,
  // 422
  IDEMPOTENCY_KEY_REUSED: 422,
  MIXED_CURRENCY: 422,
  PAYMENT_MODE_UNSUPPORTED: 422,
  SERVICE_NOT_BOOKABLE: 422,
  INVALID_REFERENCE: 422,
  WEBHOOK_MISMATCH: 422,
  // 429
  RATE_LIMITED: 429,
  // 5xx
  INTERNAL: 500,
  UPSTREAM_UNAVAILABLE: 503,
  UPSTREAM_TIMEOUT: 504,
} as const;

export type ErrorCode = keyof typeof ERROR_CODES;

/** Use-case error with a stable machine-readable code and the HTTP status the gateway answers with. */
export class AppError extends Error {
  readonly httpStatus: number;

  constructor(
    readonly code: ErrorCode | (string & {}),
    message?: string,
    httpStatus?: number,
    /** Extra JSON-serialisable body fields, e.g. validation `issues`. Travels in the `x-error-details` trailer. */
    readonly details?: Record<string, unknown>,
  ) {
    super(message ?? code);
    this.name = 'AppError';
    this.httpStatus = httpStatus ?? (ERROR_CODES as Record<string, number>)[code] ?? 500;
  }

  /** The monolith's HTTP error body. */
  toBody(): {error: string; message: string; [k: string]: unknown} {
    return {error: this.code, message: this.message, ...this.details};
  }
}

export const TRAILER = {
  code: 'x-error-code',
  httpStatus: 'x-http-status',
  details: 'x-error-details',
} as const;

// ---- AppError <-> gRPC

function grpcStatusFor(httpStatus: number): GrpcStatus {
  switch (httpStatus) {
    case 400:
    case 413:
    case 415:
      return GrpcStatus.INVALID_ARGUMENT;
    case 401:
      return GrpcStatus.UNAUTHENTICATED;
    case 403:
      return GrpcStatus.PERMISSION_DENIED;
    case 404:
      return GrpcStatus.NOT_FOUND;
    case 409:
      return GrpcStatus.ABORTED;
    case 422:
      return GrpcStatus.FAILED_PRECONDITION;
    case 429:
      return GrpcStatus.RESOURCE_EXHAUSTED;
    case 503:
      return GrpcStatus.UNAVAILABLE;
    case 504:
      return GrpcStatus.DEADLINE_EXCEEDED;
    default:
      return GrpcStatus.INTERNAL;
  }
}

export type GrpcErrorLike = {code: GrpcStatus; details: string; message: string; metadata: Metadata};

/** gRPC error object (status + trailers `x-error-code`, `x-http-status`) for a thrown AppError, DB error or unknown error. */
export function toGrpcError(err: unknown): GrpcErrorLike {
  const app = toAppError(err);
  const metadata = new Metadata();
  metadata.set(TRAILER.code, app.code);
  metadata.set(TRAILER.httpStatus, String(app.httpStatus));
  if (app.details) metadata.set(TRAILER.details, JSON.stringify(app.details));
  return {code: grpcStatusFor(app.httpStatus), details: app.message, message: app.message, metadata};
}

/**
 * Inverse of `toGrpcError`, for callers of another service (gateway, reservation -> catalog, auth -> catalog).
 * Trailers win; without them: UNAVAILABLE -> 503 UPSTREAM_UNAVAILABLE, DEADLINE_EXCEEDED -> 504 UPSTREAM_TIMEOUT.
 */
export function fromGrpcError(err: unknown): AppError {
  if (err instanceof AppError) return err;
  const e = err as Partial<GrpcErrorLike> | null;
  if (!e || typeof e !== 'object' || typeof e.code !== 'number') {
    return new AppError('INTERNAL', 'Internal server error');
  }
  const md = e.metadata;
  const code = md?.get(TRAILER.code)?.[0];
  const http = md?.get(TRAILER.httpStatus)?.[0];
  const rawDetails = md?.get(TRAILER.details)?.[0];
  if (typeof code === 'string' && typeof http === 'string') {
    let details: Record<string, unknown> | undefined;
    try {
      details = rawDetails ? JSON.parse(String(rawDetails)) : undefined;
    } catch {
      details = undefined;
    }
    return new AppError(code, e.details ?? e.message, Number(http), details);
  }
  switch (e.code) {
    case GrpcStatus.UNAVAILABLE:
      return new AppError('UPSTREAM_UNAVAILABLE', 'A required service is unavailable');
    case GrpcStatus.DEADLINE_EXCEEDED:
      return new AppError('UPSTREAM_TIMEOUT', 'A required service did not answer in time');
    case GrpcStatus.UNAUTHENTICATED:
      return new AppError('UNAUTHENTICATED', e.details || 'Unauthenticated');
    case GrpcStatus.PERMISSION_DENIED:
      return new AppError('FORBIDDEN', e.details || 'Forbidden');
    case GrpcStatus.NOT_FOUND:
      return new AppError('NOT_FOUND', e.details || 'Not found');
    case GrpcStatus.INVALID_ARGUMENT:
      return new AppError('VALIDATION_FAILED', e.details || 'Invalid request');
    default:
      return new AppError('INTERNAL', 'Internal server error');
  }
}

// ---- database errors (port of the monolith's db-exception.filter.ts / unique-violation.ts / error-codes.ts)

/** Collect every string-valued code-ish field reachable through cause/meta, to see through Prisma's wrapping. */
export function collectCodes(err: unknown, out: string[] = [], depth = 0): string[] {
  if (!err || typeof err !== 'object' || depth > 6) return out;
  const o = err as Record<string, unknown>;
  for (const key of ['code', 'originalCode', 'sqlState']) {
    if (typeof o[key] === 'string') out.push(o[key] as string);
  }
  for (const key of ['cause', 'meta', 'driverAdapterError', 'originalError']) {
    collectCodes(o[key], out, depth + 1);
  }
  return out;
}

/** deadlock_detected, serialization_failure, and Prisma's "transaction failed due to a write conflict or a deadlock". */
const TRANSIENT_CODES = new Set(['40P01', '40001', 'P2034']);

/** True when the database aborted the transaction for a reason that a retry can resolve. */
export function isTransientTxError(err: unknown): boolean {
  return collectCodes(err).some((c) => TRANSIENT_CODES.has(c));
}

/** True for a Prisma P2002 or a raw pg 23505 unique violation. */
export function isUniqueViolation(err: unknown): boolean {
  return collectCodes(err).some((c) => c === 'P2002' || c === '23505');
}

const PG_CODES: Record<string, {status: number; error: ErrorCode}> = {
  '23P01': {status: 409, error: 'SLOT_TAKEN'},
  '23505': {status: 409, error: 'CONFLICT'},
  '42501': {status: 403, error: 'FORBIDDEN'},
  '23514': {status: 422, error: 'INVALID_STATE'},
  '23503': {status: 422, error: 'INVALID_REFERENCE'},
};

const PRISMA_CODES: Record<string, {status: number; error: ErrorCode}> = {
  P2002: {status: 409, error: 'CONFLICT'},
  P2025: {status: 404, error: 'NOT_FOUND'},
};

/** Map a Postgres / Prisma error to an AppError (same statuses as the monolith), or `null` if it is not one. */
export function mapDbError(err: unknown): AppError | null {
  if (isTransientTxError(err)) {
    return new AppError('CONCURRENT_MODIFICATION', 'The request conflicted with a concurrent change; please retry', 409);
  }
  const codes = collectCodes(err);
  for (const code of codes) {
    const hit = PG_CODES[code];
    if (hit) return new AppError(hit.error, hit.error, hit.status);
  }
  for (const code of codes) {
    const hit = PRISMA_CODES[code];
    if (hit) return new AppError(hit.error, hit.error, hit.status);
  }
  return null;
}

/** AppError as is, a known DB error mapped, anything else -> 500 INTERNAL (message not leaked). */
export function toAppError(err: unknown): AppError {
  if (err instanceof AppError) return err;
  return mapDbError(err) ?? new AppError('INTERNAL', 'Internal server error');
}

/** True when `toAppError(err)` is the catch-all (the caller should log the original error). */
export function isUnexpectedError(err: unknown): boolean {
  return !(err instanceof AppError) && mapDbError(err) === null;
}
