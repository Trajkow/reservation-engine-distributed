import { apiFetch } from "@/lib/api";
import {
  reservationSchema,
  rescheduleResultSchema,
  slotsResponseSchema,
  type Reservation,
  type RescheduleResult,
  type SlotsResponse,
} from "@/lib/schemas/reservations";

export async function getSlots(params: { slug: string; serviceIds: string[]; from: string; to: string; tz: string }): Promise<SlotsResponse> {
  const q = new URLSearchParams({ serviceIds: params.serviceIds.join(","), from: params.from, to: params.to, tz: params.tz });
  return slotsResponseSchema.parse(await apiFetch<unknown>(`/api/providers/${encodeURIComponent(params.slug)}/slots?${q}`));
}

export async function createReservation(
  slug: string,
  body: { serviceIds: string[]; startAt: string },
  idempotencyKey: string,
): Promise<Reservation> {
  return reservationSchema.parse(
    await apiFetch<unknown>(`/api/providers/${encodeURIComponent(slug)}/reservations`, { method: "POST", body, idempotencyKey }),
  );
}

export async function rescheduleReservation(
  id: string,
  body: { serviceIds?: string[]; startAt: string },
  idempotencyKey: string,
): Promise<RescheduleResult> {
  return rescheduleResultSchema.parse(
    await apiFetch<unknown>(`/api/reservations/${id}/reschedule`, { method: "POST", body, idempotencyKey }),
  );
}
