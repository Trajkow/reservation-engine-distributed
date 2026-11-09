import { create } from "zustand";

type BookingState = {
  providerSlug: string | null;
  serviceIds: string[];
  startAt: string | null;
  setServices: (providerSlug: string, serviceIds: string[]) => void;
  setStartAt: (startAt: string | null) => void;
  clear: () => void;
};

/**
 * The booking selection in progress. It lives in a store so it survives a client-side detour through sign-in
 * (`/sign-in?next=...` then back). The Idempotency-Key for a submission is derived from this selection by
 * `idempotencyKeyFor` (lib/idempotency-store.ts): same selection = same key, changed selection = new key.
 */
export const useBookingStore = create<BookingState>((set) => ({
  providerSlug: null,
  serviceIds: [],
  startAt: null,
  // Changing the services invalidates the chosen slot (its length may differ).
  setServices: (providerSlug, serviceIds) => set({ providerSlug, serviceIds, startAt: null }),
  setStartAt: (startAt) => set({ startAt }),
  clear: () => set({ providerSlug: null, serviceIds: [], startAt: null }),
}));
