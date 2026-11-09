import type { ReservationStatus } from "@/lib/schemas/reservations";

/** Presentation of reservation statuses. Colours come from the status tokens (see docs/design-system.md). */
export type StatusTone = "success" | "warning" | "danger" | "secondary";

export const STATUS_LABELS: Record<ReservationStatus, string> = {
  PENDING: "Pending",
  CONFIRMED: "Confirmed",
  COMPLETED: "Completed",
  CANCELLED: "Cancelled",
  EXPIRED: "Expired",
  NO_SHOW: "No-show",
};

export const STATUS_TONES: Record<ReservationStatus, StatusTone> = {
  PENDING: "warning",
  CONFIRMED: "success",
  COMPLETED: "secondary",
  CANCELLED: "danger",
  EXPIRED: "danger",
  NO_SHOW: "danger",
};
