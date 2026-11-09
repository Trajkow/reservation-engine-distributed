// Mirrors backend/src/modules/accounts/dto/onboarding.dto.ts (onboardingSchema),
// backend/src/common/validation/time-zone.ts (slugSchema, timeZoneSchema) and
// backend/src/modules/accounts/accounts.service.ts (MeResponse).
import { z } from "zod";
import { isSupportedTimeZone } from "@/lib/time";

export const slugSchema = z
  .string()
  .regex(/^[a-z0-9-]{3,40}$/, "Use 3-40 characters: a-z, 0-9 or -");

export const timeZoneSchema = z
  .string()
  .refine(isSupportedTimeZone, "Choose a valid time zone");

export const providerOnboardingSchema = z.object({
  role: z.literal("PROVIDER"),
  slug: slugSchema,
  timeZone: timeZoneSchema,
});

export const consumerOnboardingSchema = z.object({ role: z.literal("CONSUMER") });

export const onboardingSchema = z.discriminatedUnion("role", [
  providerOnboardingSchema,
  consumerOnboardingSchema,
]);

export type OnboardingInput = z.infer<typeof onboardingSchema>;
export type ProviderOnboardingInput = z.infer<typeof providerOnboardingSchema>;

export const roleSchema = z.enum(["PROVIDER", "CONSUMER", "ADMIN"]);
export type Role = z.infer<typeof roleSchema>;

export const meSchema = z.object({
  userId: z.string(),
  name: z.string(),
  email: z.string(),
  role: roleSchema.nullable(),
  provider: z.object({ slug: z.string(), timeZone: z.string() }).optional(),
  consumer: z.object({ dateOfBirth: z.string().nullable() }).optional(),
});

export type Me = z.infer<typeof meSchema>;
