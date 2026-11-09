// Request schemas: ported verbatim from the monolith's DTOs (the HTTP contract). Shape validation only.
import {z} from 'zod';
import {slugSchema, timeZoneSchema} from './validation.js';

const instant = z.iso.datetime({offset: true});
const DAY_MS = 86_400_000;
export const RESERVATION_STATUSES = ['PENDING', 'CONFIRMED', 'COMPLETED', 'CANCELLED', 'EXPIRED', 'NO_SHOW'] as const;

const statusList = z
  .string()
  .transform((v) => v.split(',').map((s) => s.trim()).filter(Boolean))
  .pipe(z.array(z.enum(RESERVATION_STATUSES)))
  .optional();

// ---- accounts
export const onboardingSchema = z.discriminatedUnion('role', [
  z.object({role: z.literal('PROVIDER'), slug: slugSchema, timeZone: timeZoneSchema}),
  z.object({role: z.literal('CONSUMER')}),
]);
export type OnboardingDto = z.infer<typeof onboardingSchema>;

const dateOfBirth = z.iso
  .date()
  .refine((d) => d >= '1900-01-01', 'dateOfBirth is too far in the past')
  .refine((d) => d <= new Date().toISOString().slice(0, 10), 'dateOfBirth cannot be in the future');
export const updateProfileSchema = z
  .object({name: z.string().trim().min(1).max(100), dateOfBirth: dateOfBirth.nullable()})
  .partial();
export type UpdateProfileDto = z.infer<typeof updateProfileSchema>;

// ---- provider management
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

const MAX_PRICE = 9_999_999_999.99;
const priceSchema = z
  .union([z.string().regex(/^\d+(\.\d{1,2})?$/, 'price must have at most 2 decimals'), z.number().nonnegative()])
  .refine((v) => typeof v === 'string' || Math.abs(Math.round(v * 100) - v * 100) < 1e-6, 'price must have at most 2 decimals')
  .refine((v) => Number(v) <= MAX_PRICE, 'price too large')
  .transform((v) => Number(v).toFixed(2));
const serviceInputShape = {
  title: z.string().trim().min(1).max(120),
  price: priceSchema,
  duration: z.number().int().min(5).max(1440),
  bufferMinutes: z.number().int().min(0).max(240),
  // PAY_UPFRONT is enabled in the distributed port (saga); catalog decides whether it is acceptable.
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
export const listServicesQuerySchema = z.object({
  includeArchived: z.enum(['true', 'false']).default('false').transform((v) => v === 'true'),
});

const hhmm = z.string().regex(/^([01]\d|2[0-3]):([0-5]\d)$/, 'time must be HH:mm');
export const scheduleSchema = z
  .array(
    z
      .object({dayOfWeek: z.number().int().min(0).max(6), start: hhmm, end: hhmm})
      .refine((i) => i.start < i.end, 'start must be before end'),
  )
  .max(50);
export type ScheduleDto = z.infer<typeof scheduleSchema>;

/** Zero-padded 'HH:mm' strings compare correctly as text. Touching intervals (end == next start) are fine. */
export function hasOverlap(intervals: ScheduleDto): boolean {
  const sorted = [...intervals].sort((a, b) => a.dayOfWeek - b.dayOfWeek || a.start.localeCompare(b.start));
  for (let i = 1; i < sorted.length; i++) {
    if (sorted[i - 1].dayOfWeek === sorted[i].dayOfWeek && sorted[i].start < sorted[i - 1].end) return true;
  }
  return false;
}

export const createExceptionSchema = z
  .object({startAt: instant, endAt: instant, reason: z.string().max(500).optional()})
  .refine((e) => new Date(e.startAt) < new Date(e.endAt), {message: 'startAt must be before endAt', path: ['endAt']})
  .refine((e) => new Date(e.endAt).getTime() - new Date(e.startAt).getTime() <= 366 * DAY_MS, {
    message: 'exception may span at most 366 days',
    path: ['endAt'],
  });
export type CreateExceptionDto = z.infer<typeof createExceptionSchema>;
export const listExceptionsQuerySchema = z
  .object({from: instant.optional(), to: instant.optional()})
  .refine((q) => !q.from || !q.to || new Date(q.from) < new Date(q.to), {message: 'from must be before to', path: ['to']});
export type ListExceptionsQuery = z.infer<typeof listExceptionsQuerySchema>;

// ---- directory, slots
export const directoryQuerySchema = z.object({
  query: z.string().trim().max(100).optional(),
  page: z.coerce.number().int().min(1).max(100_000).default(1),
  pageSize: z.coerce.number().int().min(1).max(50).default(20),
});
export type DirectoryQuery = z.infer<typeof directoryQuerySchema>;

export const slotsQuerySchema = z.object({
  serviceIds: z
    .string()
    .transform((v) => v.split(',').map((id) => id.trim()))
    .pipe(z.array(z.uuid()).min(1).max(5)),
  from: z.iso.date(),
  to: z.iso.date(),
  tz: timeZoneSchema.optional(),
});
export type SlotsQuery = z.infer<typeof slotsQuerySchema>;

// ---- reservations
export const createReservationSchema = z.object({
  serviceIds: z.array(z.uuid()).min(1).max(5),
  startAt: instant,
});
export type CreateReservationDto = z.infer<typeof createReservationSchema>;

export const cancelReservationSchema = z
  .object({reason: z.string().max(500).optional()})
  .optional()
  .transform((v) => v ?? {});
export type CancelReservationDto = z.infer<typeof cancelReservationSchema>;

export const listProviderReservationsSchema = z
  .object({from: instant.optional(), to: instant.optional(), status: statusList})
  .refine((q) => !q.from || !q.to || new Date(q.from) < new Date(q.to), {message: 'from must be before to', path: ['to']})
  .refine((q) => !q.from || !q.to || new Date(q.to).getTime() - new Date(q.from).getTime() <= 93 * DAY_MS, {
    message: 'range may span at most 93 days',
    path: ['to'],
  });
export type ListProviderReservationsQuery = z.infer<typeof listProviderReservationsSchema>;

export const consumerReservationsQuerySchema = z
  .object({from: instant.optional(), to: instant.optional(), status: statusList})
  .refine((q) => !q.from || !q.to || new Date(q.from) < new Date(q.to), {message: 'from must be before to', path: ['to']})
  .refine((q) => !q.from || !q.to || new Date(q.to).getTime() - new Date(q.from).getTime() <= 400 * DAY_MS, {
    message: 'range may span at most 400 days',
    path: ['to'],
  });
export type ConsumerReservationsQuery = z.infer<typeof consumerReservationsQuerySchema>;

export const rescheduleSchema = z.object({
  serviceIds: z.array(z.uuid()).min(1).max(5).optional(),
  startAt: instant,
});
export type RescheduleDto = z.infer<typeof rescheduleSchema>;

export const ratingSchema = z.object({score: z.number().int().min(1).max(5), comment: z.string().max(1000).optional()});
export type RatingDto = z.infer<typeof ratingSchema>;

export const ratingsQuerySchema = z.object({
  page: z.coerce.number().int().min(1).max(100_000).default(1),
  pageSize: z.coerce.number().int().min(1).max(50).default(20),
});
export type RatingsQuery = z.infer<typeof ratingsQuerySchema>;
