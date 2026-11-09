"use client";

import { useState } from "react";
import { toast } from "sonner";
import { ResponsiveModal } from "@/components/responsive-modal";
import { Button } from "@/components/ui/button";
import { Field, FieldError, FieldLabel } from "@/components/ui/field";
import { Textarea } from "@/components/ui/textarea";
import { SlotPicker } from "@/features/booking/components/slot-picker";
import { useReschedule } from "@/features/booking/hooks";
import { errorMessage, isApiError, toastError } from "@/lib/error-messages";
import type { ConsumerReservation } from "@/lib/schemas/reservations";
import { detectTimeZone, formatInstant } from "@/lib/time";
import { cn } from "@/lib/utils";
import { useCancelMine, useRate } from "../hooks";

export function CancelDialog({ reservation, onClose }: { reservation: ConsumerReservation; onClose: () => void }) {
  const cancel = useCancelMine();
  const [tz] = useState(() => detectTimeZone());

  async function onConfirm() {
    try {
      await cancel.mutateAsync(reservation.id);
      toast.success("Reservation cancelled");
      onClose();
    } catch (err) {
      toastError(err);
      // The reservation changed under us (or the cutoff passed): close so the refreshed list shows the truth.
      if (isApiError(err, "INVALID_STATE") || isApiError(err, "CANCELLATION_CUTOFF_PASSED")) onClose();
    }
  }

  return (
    <ResponsiveModal
      onClose={onClose}
      showCloseButton={false}
      title="Cancel this reservation?"
      description={`${reservation.services.map((s) => s.title).join(", ")} with ${reservation.provider.name} on ${formatInstant(reservation.startAt, tz)}. The provider may not let you cancel close to the start time.`}
    >
      <div className="flex flex-col gap-2 sm:flex-row-reverse">
        <Button variant="destructive-solid" size="lg" onClick={onConfirm} disabled={cancel.isPending}>
          {cancel.isPending ? "Working..." : "Cancel reservation"}
        </Button>
        <Button variant="glass" size="lg" onClick={onClose} disabled={cancel.isPending}>
          Keep it
        </Button>
      </div>
    </ResponsiveModal>
  );
}

export function RescheduleDialog({ reservation, onClose }: { reservation: ConsumerReservation; onClose: () => void }) {
  const reschedule = useReschedule(reservation.id);
  const [tz] = useState(() => detectTimeZone());
  const [startAt, setStartAt] = useState<string | null>(null);

  async function onConfirm() {
    if (!startAt) return;
    try {
      await reschedule.mutateAsync({ startAt });
      toast.success("Reservation moved");
      onClose();
    } catch (err) {
      toastError(err);
      if (isApiError(err, "CANCELLATION_CUTOFF_PASSED") || isApiError(err, "INVALID_STATE")) onClose();
      else setStartAt(null); // slot gone: pick again from the refreshed list
    }
  }

  return (
    <ResponsiveModal
      onClose={onClose}
      wide
      title="Reschedule"
      description={`${reservation.services.map((s) => s.title).join(", ")} with ${reservation.provider.name}. Currently ${formatInstant(reservation.startAt, tz)}. Your current time is released when the new one is booked.`}
    >
      <SlotPicker
        slug={reservation.provider.slug}
        serviceIds={reservation.services.map((s) => s.id)}
        tz={tz}
        selected={startAt}
        onSelect={setStartAt}
      />
      {/* Same floating capsule pattern as the booking bar, pinned to the bottom of the scrolling modal. */}
      <div className="sticky bottom-0 z-10 -mx-1 pb-[max(0.25rem,env(safe-area-inset-bottom))]">
        <div className="glass flex items-center gap-2 rounded-full py-2 pr-2 pl-5">
          <div className="flex min-w-0 flex-1 flex-col" aria-live="polite">
            <span className="text-footnote text-foreground/80">New time</span>
            <span className="truncate text-headline">{startAt ? formatInstant(startAt, tz) : "Choose a time"}</span>
          </div>
          <Button variant="ghost" onClick={onClose} disabled={reschedule.isPending} className="max-sm:hidden">
            Keep current time
          </Button>
          <Button size="lg" onClick={onConfirm} disabled={!startAt || reschedule.isPending}>
            {reschedule.isPending ? "Moving..." : "Move"}
          </Button>
        </div>
      </div>
    </ResponsiveModal>
  );
}

export function RateDialog({ reservation, onClose }: { reservation: ConsumerReservation; onClose: () => void }) {
  const rate = useRate();
  const [score, setScore] = useState(0);
  const [comment, setComment] = useState("");
  const [error, setError] = useState<string | null>(null);

  async function onSubmit() {
    if (score < 1) return setError("Choose a rating from 1 to 5 stars.");
    if (comment.length > 1000) return setError("The comment can be at most 1000 characters.");
    setError(null);
    try {
      await rate.mutateAsync({ id: reservation.id, score, comment: comment.trim() || undefined });
      toast.success("Thanks for your rating");
      onClose();
    } catch (err) {
      if (isApiError(err, "ALREADY_RATED") || isApiError(err, "NOT_RATEABLE")) {
        toastError(err);
        onClose();
      } else {
        setError(errorMessage(err));
      }
    }
  }

  return (
    <ResponsiveModal
      onClose={onClose}
      title={`Rate ${reservation.provider.name}`}
      description={reservation.services.map((s) => s.title).join(", ")}
    >
      <div className="flex flex-col gap-4">
        <div role="radiogroup" aria-label="Rating" className="flex justify-center gap-1">
          {[1, 2, 3, 4, 5].map((n) => (
            <button
              key={n}
              type="button"
              role="radio"
              aria-checked={score === n}
              aria-label={`${n} ${n === 1 ? "star" : "stars"}`}
              onClick={() => setScore(n)}
              className={cn(
                "flex size-12 items-center justify-center rounded-full text-[2.5rem] leading-none outline-none transition-[color,transform] duration-150 ease-out focus-visible:ring-3 focus-visible:ring-ring/85 active:scale-95 motion-reduce:active:scale-100",
                n <= score ? "text-star" : "text-foreground/20 hover:text-foreground/35",
              )}
            >
              <span aria-hidden>★</span>
            </button>
          ))}
        </div>
        <Field data-invalid={!!error}>
          <FieldLabel htmlFor="rating-comment" className="text-footnote text-muted-foreground">
            Comment (optional)
          </FieldLabel>
          <Textarea id="rating-comment" rows={4} value={comment} onChange={(e) => setComment(e.target.value)} />
          <FieldError>{error}</FieldError>
        </Field>
      </div>
      <div className="flex flex-col gap-2 sm:flex-row-reverse">
        <Button size="lg" onClick={onSubmit} disabled={rate.isPending}>
          {rate.isPending ? "Sending..." : "Submit rating"}
        </Button>
        <Button variant="glass" size="lg" onClick={onClose}>
          Cancel
        </Button>
      </div>
    </ResponsiveModal>
  );
}
