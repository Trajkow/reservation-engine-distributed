import {AppError} from '@rd/service-kit';
import {z, type ZodType} from 'zod';
import {hasOverlap} from './schedule.util.js';
import {hhmmPattern} from './time-of-day.js';

// Defence in depth: the gateway validates HTTP input, the service validates what reaches it over gRPC.

/** Parse with zod; a failure is the monolith's `400 VALIDATION_FAILED {issues}`. */
export function parseInput<T>(schema: ZodType<T>, value: unknown): T {
  const result = schema.safeParse(value);
  if (!result.success) {
    throw new AppError('VALIDATION_FAILED', 'Request validation failed', 400, {
      issues: result.error.issues.map((i) => ({path: i.path, message: i.message})),
    });
  }
  return result.data;
}

// Node's list omits "UTC", which is the column default.
const supportedTimeZones = new Set([...Intl.supportedValuesOf('timeZone'), 'UTC']);

export const timeZoneSchema = z.string().refine((tz) => supportedTimeZones.has(tz), 'Unknown IANA time zone');

export const slugSchema = z.string().regex(/^[a-z0-9-]{3,40}$/, 'slug must be 3-40 chars of a-z, 0-9 or -');

// ---- provider

export const createProviderSchema = z.object({
  providerId: z.string().trim().min(1).max(200),
  slug: slugSchema,
  timeZone: timeZoneSchema,
  displayName: z.string().trim().min(1).max(200),
});

/** One year; keeps the values far inside the INTEGER columns. */
const MAX_MINUTES = 525_600;

export const updateSettingsSchema = z
  .object({
    slug: slugSchema,
    bio: z.string().max(2000).nullable(),
    timeZone: timeZoneSchema,
    cancellationCutoffMinutes: z.number().int().min(0).max(MAX_MINUTES),
    minNoticeMinutes: z.number().int().min(0).max(MAX_MINUTES),
    maxAdvanceDays: z.number().int().min(1).max(730),
    pendingHoldMinutes: z.number().int().min(1).max(1440),
    autoConfirm: z.boolean(),
  })
  .partial();

export type UpdateSettingsDto = z.infer<typeof updateSettingsSchema>;

export const directoryQuerySchema = z.object({
  query: z.string().trim().max(100).optional(),
  page: z.number().int().min(1).max(100_000),
  pageSize: z.number().int().min(1).max(50),
});

// ---- services

const MAX_PRICE = 9_999_999_999.99;

const priceSchema = z
  .string()
  .regex(/^\d+(\.\d{1,2})?$/, 'price must have at most 2 decimals')
  .refine((v) => Number(v) <= MAX_PRICE, 'price too large')
  .transform((v) => Number(v).toFixed(2));

const serviceInputShape = {
  title: z.string().trim().min(1).max(120),
  price: priceSchema,
  duration: z.number().int().min(5).max(1440),
  bufferMinutes: z.number().int().min(0).max(240),
  // PAY_UPFRONT is allowed now that the payment service exists (the monolith answered 422 PAYMENT_MODE_UNSUPPORTED).
  paymentMode: z.enum(['FREE', 'PAY_ON_SITE', 'PAY_UPFRONT']),
  currency: z.enum(['EUR', 'MKD']),
};

export const createServiceSchema = z.object({
  ...serviceInputShape,
  bufferMinutes: serviceInputShape.bufferMinutes.default(0),
  paymentMode: serviceInputShape.paymentMode.default('FREE'),
  currency: serviceInputShape.currency.default('EUR'),
});
export const updateServiceSchema = z.object(serviceInputShape).partial();

export type CreateServiceDto = z.infer<typeof createServiceSchema>;
export type UpdateServiceDto = z.infer<typeof updateServiceSchema>;

// ---- schedule

const hhmm = z.string().regex(hhmmPattern, 'time must be HH:mm');

export const scheduleSchema = z
  .array(
    z
      .object({dayOfWeek: z.number().int().min(0).max(6), start: hhmm, end: hhmm})
      .refine((i) => i.start < i.end, 'start must be before end'),
  )
  .max(50);

export type ScheduleDto = z.infer<typeof scheduleSchema>;

export function assertNoOverlap(schedule: ScheduleDto) {
  if (hasOverlap(schedule)) {
    throw new AppError('SCHEDULE_OVERLAP', 'Schedule intervals on the same day must not overlap');
  }
}

// ---- exceptions

const DAY_MS = 24 * 60 * 60 * 1000;

const instant = z.date().refine((d) => !Number.isNaN(d.getTime()), 'invalid instant');

export const createExceptionSchema = z
  .object({startAt: instant, endAt: instant, reason: z.string().max(500).optional()})
  .refine((e) => e.startAt < e.endAt, {message: 'startAt must be before endAt', path: ['endAt']})
  .refine((e) => e.endAt.getTime() - e.startAt.getTime() <= 366 * DAY_MS, {
    message: 'exception may span at most 366 days',
    path: ['endAt'],
  });

export type CreateExceptionDto = z.infer<typeof createExceptionSchema>;

export const listExceptionsQuerySchema = z
  .object({from: instant.optional(), to: instant.optional()})
  .refine((q) => !q.from || !q.to || q.from < q.to, {message: 'from must be before to', path: ['to']});

export type ListExceptionsQuery = z.infer<typeof listExceptionsQuerySchema>;
