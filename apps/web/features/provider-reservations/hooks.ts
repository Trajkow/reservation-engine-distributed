"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { clearIdempotencyKey, idempotencyKeyFor } from "@/lib/idempotency-store";
import { cancelReservation, confirmReservation, listProviderReservations, markNoShow, type ProviderReservationsParams } from "./api";

export const PROVIDER_RESERVATIONS_KEY = ["provider", "reservations"] as const;

export function useProviderReservations(params: ProviderReservationsParams, enabled = true) {
  return useQuery({
    queryKey: [...PROVIDER_RESERVATIONS_KEY, params],
    queryFn: () => listProviderReservations(params),
    enabled,
  });
}

function useInvalidate() {
  const qc = useQueryClient();
  return () => qc.invalidateQueries({ queryKey: PROVIDER_RESERVATIONS_KEY });
}

export function useConfirmReservation() {
  const invalidate = useInvalidate();
  return useMutation({ mutationFn: confirmReservation, onSettled: invalidate });
}

export function useNoShow() {
  const invalidate = useInvalidate();
  return useMutation({ mutationFn: markNoShow, onSettled: invalidate });
}

/** One key per cancel action: a retry after a network error reuses it; success clears it. */
export function useProviderCancel() {
  const invalidate = useInvalidate();
  return useMutation({
    mutationFn: async (id: string) => {
      const scope = `cancel:${id}`;
      const result = await cancelReservation(id, idempotencyKeyFor(scope));
      clearIdempotencyKey(scope);
      return result;
    },
    onSettled: invalidate,
  });
}
