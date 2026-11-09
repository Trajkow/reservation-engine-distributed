import { z } from "zod";
import { ApiError, apiFetch } from "@/lib/api";
import {
  consumerReservationSchema,
  paymentSchema,
  type Payment,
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

/** The payment of a PAY_UPFRONT hold, or `null` while the saga has not created it yet (404 PAYMENT_NOT_READY). */
export async function getReservationPayment(id: string): Promise<Payment | null> {
  try {
    return paymentSchema.parse(await apiFetch<unknown>(`/api/reservations/${id}/payment`));
  } catch (err) {
    if (err instanceof ApiError && err.status === 404 && err.code === "PAYMENT_NOT_READY") return null;
    throw err;
  }
}

export type { RatingInput };
