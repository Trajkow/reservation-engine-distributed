import { toast } from "sonner";
import { ApiError } from "@/lib/api";

/** Backend error codes -> messages for people. One place, shared by the dashboard and the booking flow. */
const MESSAGES: Record<string, string> = {
  SLOT_TAKEN: "Someone just booked that time. Please pick another slot.",
  SLOT_UNAVAILABLE: "That time is no longer available. Please pick another slot.",
  SERVICE_NOT_BOOKABLE: "One of the selected services can no longer be booked.",
  INVALID_STATE: "That reservation can no longer be changed this way. Its status has probably changed.",
  CANCELLATION_CUTOFF_PASSED: "It is too late to cancel online. The provider's cancellation cutoff has passed.",
  NOT_RATEABLE: "Only completed reservations can be rated.",
  ALREADY_RATED: "You have already rated this reservation.",
  SCHEDULE_OVERLAP: "Two intervals on the same day overlap. Fix them and save again.",
  PAYMENT_MODE_UNSUPPORTED: "Paying upfront is not supported yet.",
  MIXED_CURRENCY: "Services with different currencies can't be booked together.",
  SERVICE_ARCHIVED: "Archived services cannot be edited.",
  SLUG_TAKEN: "This slug is already taken.",
  ROLE_ALREADY_SET: "Your account already has a role.",
  ROLE_REQUIRED: "You do not have access to this.",
  IDEMPOTENCY_KEY_REUSED: "This request conflicts with an earlier one. Please reload and try again.",
  IDEMPOTENCY_KEY_REQUIRED: "Something went wrong sending the request. Please try again.",
  IN_PROGRESS: "Your request is still being processed. Please wait a moment.",
  CONCURRENT_MODIFICATION: "That changed at the same time as another request. Please try again.",
  RANGE_TOO_LARGE: "That date range is too large.",
  NOT_FOUND: "We could not find that.",
  FORBIDDEN: "You are not allowed to do that.",
  VALIDATION_FAILED: "Some of the values are not valid.",
  RATE_LIMITED: "Too many attempts, try again in a minute.",
  INTERNAL: "Something went wrong on our side. Please try again.",
};

export function errorMessage(err: unknown, fallback = "Something went wrong. Please try again."): string {
  if (err instanceof ApiError) return MESSAGES[err.code] ?? err.message ?? fallback;
  if (err instanceof Error) return err.message || fallback;
  return fallback;
}

export function toastError(err: unknown, fallback?: string) {
  toast.error(errorMessage(err, fallback));
}

export function isApiError(err: unknown, code: string): boolean {
  return err instanceof ApiError && err.code === code;
}
