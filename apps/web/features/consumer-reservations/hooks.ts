"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { clearIdempotencyKey, idempotencyKeyFor } from "@/lib/idempotency-store";
import { cancelMyReservation, getReservationPayment, listMyReservations, rateReservation } from "./api";

export const MY_RESERVATIONS_KEY = ["me-reservations"] as const;

export function useMyReservations() {
  return useQuery({
    queryKey: MY_RESERVATIONS_KEY,
    queryFn: listMyReservations,
    // A PAY_UPFRONT hold changes by itself (payment saga, expiry): follow it until it is CONFIRMED / CANCELLED / EXPIRED.
    refetchInterval: (query) =>
      query.state.data?.some((r) => r.status === "PENDING" && r.paymentMode === "PAY_UPFRONT") ? 2000 : false,
  });
}

/** The payment behind a PENDING PAY_UPFRONT hold; `data === null` means "not created yet", polled every 2 s. */
export function useReservationPayment(id: string, enabled: boolean) {
  return useQuery({
    queryKey: ["reservation-payment", id],
    queryFn: () => getReservationPayment(id),
    enabled,
    refetchInterval: (query) => (query.state.data === null || query.state.data?.status === "PENDING" || query.state.data?.status === "SUCCEEDED" ? 2000 : false),
  });
}

export function useCancelMine() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (id: string) => {
      const scope = `cancel:${id}`;
      const result = await cancelMyReservation(id, idempotencyKeyFor(scope));
      clearIdempotencyKey(scope);
      return result;
    },
    onSettled: () => {
      qc.invalidateQueries({ queryKey: MY_RESERVATIONS_KEY });
      qc.invalidateQueries({ queryKey: ["slots"] });
    },
  });
}

export function useRate() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, score, comment }: { id: string; score: number; comment?: string }) => rateReservation(id, { score, comment }),
    onSettled: () => {
      qc.invalidateQueries({ queryKey: MY_RESERVATIONS_KEY });
      qc.invalidateQueries({ queryKey: ["provider-ratings"] });
    },
  });
}
