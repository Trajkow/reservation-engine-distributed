import {AppError} from '@rd/service-kit';
import {z, type ZodType} from 'zod';

// Node's list omits "UTC", which is the column default.
const supportedTimeZones = new Set([...Intl.supportedValuesOf('timeZone'), 'UTC']);

export const timeZoneSchema = z.string().refine((tz) => supportedTimeZones.has(tz), 'Unknown IANA time zone');
export const slugSchema = z.string().regex(/^[a-z0-9-]{3,40}$/, 'slug must be 3-40 chars of a-z, 0-9 or -');

/** Monolith onboarding DTO. `role` ADMIN (and anything else) is rejected: admins are created with make-admin.sql. */
export const onboardingSchema = z.discriminatedUnion('role', [
  z.object({
    role: z.literal('PROVIDER'),
    slug: slugSchema,
    timeZone: timeZoneSchema,
  }),
  z.object({role: z.literal('CONSUMER')}),
]);
export type OnboardingDto = z.infer<typeof onboardingSchema>;

const dateOfBirth = z.iso
  .date()
  .refine((d) => d >= '1900-01-01', 'dateOfBirth is too far in the past')
  .refine((d) => d <= new Date().toISOString().slice(0, 10), 'dateOfBirth cannot be in the future');

/** Monolith PATCH body; `dateOfBirth: null` is `clear_date_of_birth` on the wire. */
export const updateProfileSchema = z
  .object({
    name: z.string().trim().min(1).max(100),
    dateOfBirth: dateOfBirth.nullable(),
  })
  .partial();
export type UpdateProfileDto = z.infer<typeof updateProfileSchema>;

/** Same error body as the monolith's ZodValidationPipe: 400 `{error: VALIDATION_FAILED, message, issues}`. */
export function parseOrThrow<T>(schema: ZodType<T>, value: unknown): T {
  const result = schema.safeParse(value);
  if (!result.success) {
    throw new AppError('VALIDATION_FAILED', 'Request validation failed', undefined, {
      issues: result.error.issues.map((i) => ({path: i.path, message: i.message})),
    });
  }
  return result.data;
}
