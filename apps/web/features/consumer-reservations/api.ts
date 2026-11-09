import { z } from "zod";
import { apiFetch } from "@/lib/api";
import {
  consumerReservationSchema,
  reservationSchema,
  type ConsumerReservation,
  type RatingInput,
  type Reservation,
} from "@/lib/schemas/reservations";

export async function listMyReservations(): Promise<ConsumerReservation[]> {
  return z.array(consumerReservationSchema).parse(await apiFetch<unknown>("/api/me/reservations"));
}

export async function cancelMyReservation(id: string, idempotencyKey: string): Promise<Reservation> {
  return reservationSchema.parse(
    await apiFetch<unknown>(`/api/reservations/${id}/cancel`, { method: "POST", body: {}, idempotencyKey }),
  );
}

export async function rateReservation(id: string, input: { score: number; comment?: string }): Promise<unknown> {
  return apiFetch<unknown>(`/api/reservations/${id}/rating`, { method: "POST", body: input });
}

export type { RatingInput };
