// Mirrors the reservation responses of backend/src/modules/reservations/application/*
// (reservation.dto.ts, provider-reservations.service.ts, consumer-reservations.service.ts, slots.service.ts,
// ratings.service.ts, reschedule-reservation.use-case.ts) and backend/src/modules/providers/services/directory.service.ts.
import { z } from "zod";
import { currencySchema } from "@/lib/schemas/currency";
import { paymentModeSchema } from "@/lib/schemas/provider";

export const reservationStatusSchema = z.enum(["PENDING", "CONFIRMED", "COMPLETED", "CANCELLED", "EXPIRED", "NO_SHOW"]);
export type ReservationStatus = z.infer<typeof reservationStatusSchema>;

const serviceRefSchema = z.object({ id: z.string(), title: z.string() });

/** Create / cancel / provider confirm responses. */
export const reservationSchema = z.object({
  id: z.string(),
  providerSlug: z.string(),
  status: reservationStatusSchema,
  startAt: z.string(),
  endAt: z.string(),
  expiresAt: z.string().nullable(),
  price: z.string(),
  currency: currencySchema,
  services: z.array(serviceRefSchema),
  paymentMode: paymentModeSchema.optional(),
});
export type Reservation = z.infer<typeof reservationSchema>;

export const rescheduleResultSchema = z.object({ cancelled: reservationSchema, created: reservationSchema });
export type RescheduleResult = z.infer<typeof rescheduleResultSchema>;

export const providerReservationSchema = z.object({
  id: z.string(),
  status: reservationStatusSchema,
  startAt: z.string(),
  endAt: z.string(),
  expiresAt: z.string().nullable(),
  price: z.string(),
  currency: currencySchema,
  consumer: z.object({ name: z.string(), email: z.string() }),
  services: z.array(serviceRefSchema),
  paymentMode: paymentModeSchema,
});
export type ProviderReservation = z.infer<typeof providerReservationSchema>;

export const consumerReservationSchema = z.object({
  id: z.string(),
  provider: z.object({ slug: z.string(), name: z.string() }),
  status: reservationStatusSchema,
  startAt: z.string(),
  endAt: z.string(),
  expiresAt: z.string().nullable(),
  price: z.string(),
  currency: currencySchema,
  services: z.array(serviceRefSchema),
  rated: z.boolean(),
  paymentMode: paymentModeSchema,
});
export type ConsumerReservation = z.infer<typeof consumerReservationSchema>;

export const slotsResponseSchema = z.object({
  providerTz: z.string(),
  tz: z.string(),
  durationMin: z.number(),
  bufferMin: z.number(),
  slots: z.array(z.object({ startAt: z.string(), endAt: z.string() })),
});
export type SlotsResponse = z.infer<typeof slotsResponseSchema>;

// ---- public directory
export const directoryProviderSchema = z.object({ slug: z.string(), name: z.string(), bio: z.string().nullable() });
export const directoryPageSchema = z.object({
  items: z.array(directoryProviderSchema),
  page: z.number(),
  pageSize: z.number(),
  total: z.number(),
});
export type DirectoryPage = z.infer<typeof directoryPageSchema>;

export const bookableServiceSchema = z.object({
  id: z.string(),
  title: z.string(),
  price: z.string(),
  currency: currencySchema,
  duration: z.number(),
  bufferMinutes: z.number(),
  paymentMode: z.enum(["FREE", "PAY_UPFRONT", "PAY_ON_SITE"]),
});
export type BookableService = z.infer<typeof bookableServiceSchema>;

export const providerPageSchema = z.object({
  slug: z.string(),
  name: z.string(),
  bio: z.string().nullable(),
  timeZone: z.string(),
  services: z.array(bookableServiceSchema),
});
export type ProviderPage = z.infer<typeof providerPageSchema>;

export const ratingsSchema = z.object({
  average: z.number().nullable(),
  count: z.number(),
  page: z.number(),
  pageSize: z.number(),
  items: z.array(z.object({ score: z.number(), comment: z.string().nullable(), createdAt: z.string() })),
});
export type Ratings = z.infer<typeof ratingsSchema>;

export const ratingInputSchema = z.object({
  score: z.number().int().min(1).max(5),
  comment: z.string().max(1000, "At most 1000 characters"),
});
export type RatingInput = z.infer<typeof ratingInputSchema>;

// ---- consumer profile (mirrors backend/src/modules/accounts/dto/update-profile.dto.ts)
export const profileFormSchema = z.object({
  name: z.string().trim().min(1, "Enter your name").max(100, "At most 100 characters"),
  dateOfBirth: z
    .string()
    .refine((v) => v === "" || /^\d{4}-\d{2}-\d{2}$/.test(v), "Use YYYY-MM-DD")
    .refine((v) => v === "" || v >= "1900-01-01", "Too far in the past")
    .refine((v) => v === "" || v <= new Date().toISOString().slice(0, 10), "Cannot be in the future"),
});
export type ProfileForm = z.infer<typeof profileFormSchema>;

/** `GET /api/reservations/:id/payment` (distributed backend only): the payment a PAY_UPFRONT hold waits for. */
export const paymentSchema = z.object({
  id: z.string(),
  reservationId: z.string(),
  status: z.enum(["PENDING", "SUCCEEDED", "FAILED", "CANCELLED", "REFUNDED"]),
  amount: z.string(),
  currency: currencySchema,
  checkoutUrl: z.string().nullable(),
  expiresAt: z.string().nullable(),
});
export type Payment = z.infer<typeof paymentSchema>;
