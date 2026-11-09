// Mirrors the `Currency` enum of backend/prisma/schema.prisma (reservation schema).
import { z } from "zod";

export const currencySchema = z.enum(["EUR", "MKD"]);
export type Currency = z.infer<typeof currencySchema>;

export const CURRENCY_LABELS: Record<Currency, string> = {
  EUR: "Euro (EUR)",
  MKD: "Macedonian denar (MKD)",
};
