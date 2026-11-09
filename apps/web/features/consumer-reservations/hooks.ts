"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { clearIdempotencyKey, idempotencyKeyFor } from "@/lib/idempotency-store";
import { cancelMyReservation, listMyReservations, rateReservation } from "./api";

export const MY_RESERVATIONS_KEY = ["me-reservations"] as const;

export function useMyReservations() {
  return useQuery({ queryKey: MY_RESERVATIONS_KEY, queryFn: listMyReservations });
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
