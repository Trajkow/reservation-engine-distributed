"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { clearIdempotencyKey, idempotencyKeyFor } from "@/lib/idempotency-store";
import { createReservation, getSlots, rescheduleReservation } from "./api";

export function useSlots(params: { slug: string; serviceIds: string[]; from: string; to: string; tz: string }, enabled = true) {
  return useQuery({
    queryKey: ["slots", params],
    queryFn: () => getSlots(params),
    enabled: enabled && params.serviceIds.length > 0,
    // Availability changes as others book: never serve a stale list as fresh.
    staleTime: 0,
  });
}

export function bookingScope(slug: string, serviceIds: string[], startAt: string) {
  return `book:${slug}:${[...serviceIds].sort().join(",")}:${startAt}`;
}

export function useBook(slug: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (input: { serviceIds: string[]; startAt: string }) => {
      const scope = bookingScope(slug, input.serviceIds, input.startAt);
      // Same selection => same key, so a double click or a retry after a network error cannot book twice.
      const result = await createReservation(slug, input, idempotencyKeyFor(scope));
      clearIdempotencyKey(scope);
      return result;
    },
    onSettled: () => {
      qc.invalidateQueries({ queryKey: ["slots"] });
      qc.invalidateQueries({ queryKey: ["me-reservations"] });
    },
  });
}

export function useReschedule(reservationId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (input: { serviceIds?: string[]; startAt: string }) => {
      const scope = `reschedule:${reservationId}:${input.startAt}`;
      const result = await rescheduleReservation(reservationId, input, idempotencyKeyFor(scope));
      clearIdempotencyKey(scope);
      return result;
    },
    onSettled: () => {
      qc.invalidateQueries({ queryKey: ["slots"] });
      qc.invalidateQueries({ queryKey: ["me-reservations"] });
    },
  });
}
