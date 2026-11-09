// Mirrors backend/src/modules/providers/dto/{settings,service,schedule,exception}.dto.ts and the responses of
// backend/src/modules/providers/services/*.
import { z } from "zod";
import { currencySchema } from "@/lib/schemas/currency";
import { slugSchema, timeZoneSchema } from "@/lib/schemas/accounts";

const hhmm = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Use HH:mm");

// ---- settings
export const settingsSchema = z.object({
  slug: slugSchema,
  bio: z.string().nullable(),
  timeZone: z.string(),
  cancellationCutoffMinutes: z.number(),
  minNoticeMinutes: z.number(),
  maxAdvanceDays: z.number(),
  pendingHoldMinutes: z.number(),
  autoConfirm: z.boolean(),
});
export type Settings = z.infer<typeof settingsSchema>;

export const settingsFormSchema = z.object({
  slug: slugSchema,
  bio: z.string().max(2000, "At most 2000 characters"),
  timeZone: timeZoneSchema,
  cancellationCutoffMinutes: z.number("Enter a number").int("Whole minutes").min(0, "Cannot be negative").max(525_600, "At most one year"),
  minNoticeMinutes: z.number("Enter a number").int("Whole minutes").min(0, "Cannot be negative").max(525_600, "At most one year"),
  maxAdvanceDays: z.number("Enter a number").int("Whole days").min(1, "At least 1").max(730, "At most 730"),
  pendingHoldMinutes: z.number("Enter a number").int("Whole minutes").min(1, "At least 1").max(1440, "At most 1440"),
  autoConfirm: z.boolean(),
});
export type SettingsForm = z.infer<typeof settingsFormSchema>;

// ---- services
export const paymentModeSchema = z.enum(["FREE", "PAY_UPFRONT", "PAY_ON_SITE"]);
export type PaymentMode = z.infer<typeof paymentModeSchema>;

export const serviceSchema = z.object({
  id: z.string(),
  title: z.string(),
  price: z.string(),
  currency: currencySchema,
  duration: z.number(),
  bufferMinutes: z.number(),
  paymentMode: paymentModeSchema,
  archivedAt: z.string().nullable(),
});
export type Service = z.infer<typeof serviceSchema>;

/** All three modes: catalog accepts `PAY_UPFRONT` now that the payment saga exists. */
export const selectablePaymentModes = ["FREE", "PAY_ON_SITE", "PAY_UPFRONT"] as const;

export const serviceFormSchema = z.object({
  title: z.string().trim().min(1, "Enter a title").max(120, "At most 120 characters"),
  price: z.string().regex(/^\d+(\.\d{1,2})?$/, "Use a number with at most 2 decimals, e.g. 20 or 20.50"),
  duration: z.number("Enter a number").int("Whole minutes").min(5, "At least 5 minutes").max(1440, "At most 1440 minutes"),
  bufferMinutes: z.number("Enter a number").int("Whole minutes").min(0, "Cannot be negative").max(240, "At most 240 minutes"),
  paymentMode: z.enum(selectablePaymentModes),
  currency: currencySchema,
});
export type ServiceForm = z.infer<typeof serviceFormSchema>;

// ---- weekly schedule (dayOfWeek: 0 = Sunday)
export const scheduleIntervalSchema = z.object({
  dayOfWeek: z.number().int().min(0).max(6),
  start: hhmm,
  end: hhmm,
});
export type ScheduleInterval = z.infer<typeof scheduleIntervalSchema>;
export const scheduleSchema = z.array(scheduleIntervalSchema);

// ---- exceptions
export const exceptionSchema = z.object({
  id: z.string(),
  startAt: z.string(),
  endAt: z.string(),
  reason: z.string().nullable(),
});
export type ProviderException = z.infer<typeof exceptionSchema>;
