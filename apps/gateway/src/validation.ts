import {BadRequestException, type PipeTransform} from '@nestjs/common';
import {AppError} from '@rd/service-kit';
import type {ZodType} from 'zod';
import {z} from 'zod';

/** Same body as the monolith's ZodValidationPipe: 400 `{error: VALIDATION_FAILED, message, issues}`. */
export class ZodValidationPipe<T> implements PipeTransform<unknown, T> {
  constructor(private readonly schema: ZodType<T>) {}
  transform(value: unknown): T {
    const result = this.schema.safeParse(value);
    if (!result.success) {
      throw new BadRequestException({
        error: 'VALIDATION_FAILED',
        message: 'Request validation failed',
        issues: result.error.issues.map((i) => ({path: i.path, message: i.message})),
      });
    }
    return result.data;
  }
}

// Node's list omits "UTC", which is the column default.
const supportedTimeZones = new Set([...Intl.supportedValuesOf('timeZone'), 'UTC']);
export const timeZoneSchema = z.string().refine((tz) => supportedTimeZones.has(tz), 'Unknown IANA time zone');
export const slugSchema = z.string().regex(/^[a-z0-9-]{3,40}$/, 'slug must be 3-40 chars of a-z, 0-9 or -');

/** Required on reservation create, cancel and reschedule: 1-100 characters. */
export function parseIdempotencyKey(header: string | string[] | undefined): string {
  const key = Array.isArray(header) ? header[0] : header;
  if (!key || key.length < 1 || key.length > 100) {
    throw new AppError('IDEMPOTENCY_KEY_REQUIRED', 'Idempotency-Key header (1-100 characters) is required');
  }
  return key;
}
