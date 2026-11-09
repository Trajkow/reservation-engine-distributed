import { apiFetch } from "@/lib/api";
import {
  providerReservationSchema,
  reservationSchema,
  type ProviderReservation,
  type Reservation,
  type ReservationStatus,
} from "@/lib/schemas/reservations";
import { z } from "zod";

export type ProviderReservationsParams = { from?: string; to?: string; status?: ReservationStatus[] };

export async function listProviderReservations(params: ProviderReservationsParams): Promise<ProviderReservation[]> {
  const q = new URLSearchParams();
  if (params.from) q.set("from", params.from);
  if (params.to) q.set("to", params.to);
  if (params.status?.length) q.set("status", params.status.join(","));
  const qs = q.toString();
  return z.array(providerReservationSchema).parse(await apiFetch<unknown>(`/api/provider/reservations${qs ? `?${qs}` : ""}`));
}

export async function confirmReservation(id: string): Promise<Reservation> {
  return reservationSchema.parse(await apiFetch<unknown>(`/api/provider/reservations/${id}/confirm`, { method: "POST" }));
}

export async function markNoShow(id: string): Promise<Reservation> {
  return reservationSchema.parse(await apiFetch<unknown>(`/api/provider/reservations/${id}/no-show`, { method: "POST" }));
}

export async function cancelReservation(id: string, idempotencyKey: string): Promise<Reservation> {
  return reservationSchema.parse(
    await apiFetch<unknown>(`/api/reservations/${id}/cancel`, { method: "POST", body: {}, idempotencyKey }),
  );
}
