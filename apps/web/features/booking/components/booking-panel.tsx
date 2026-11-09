"use client";

import { CircleCheck, Clock } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { Button, buttonVariants } from "@/components/ui/button";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { StatusBadge } from "@/components/status-badge";
import { useMe } from "@/features/account/hooks";
import { isApiError, toastError } from "@/lib/error-messages";
import { formatMoney, sumPrices } from "@/lib/money";
import type { BookableService, Reservation } from "@/lib/schemas/reservations";
import { detectTimeZone, formatInstant } from "@/lib/time";
import { cn } from "@/lib/utils";
import { useBook } from "../hooks";
import { useBookingStore } from "../store";
import { SlotPicker } from "./slot-picker";

const SLOT_ERRORS = ["SLOT_TAKEN", "SLOT_UNAVAILABLE", "SERVICE_NOT_BOOKABLE"];

/** Choose a time for the selected services, review, and book (idempotently). */
export function BookingPanel({ slug, providerTz, services }: { slug: string; providerTz: string; services: BookableService[] }) {
  const me = useMe();
  const book = useBook(slug);
  const startAt = useBookingStore((s) => s.startAt);
  const setStartAt = useBookingStore((s) => s.setStartAt);
  const [booked, setBooked] = useState<Reservation | null>(null);
  const [sheetOpen, setSheetOpen] = useState(false);
  const [tz] = useState(() => detectTimeZone());

  const durationMin = services.reduce((sum, s) => sum + s.duration, 0);
  const currency = services[0].currency;
  const price = formatMoney(sumPrices(services.map((s) => s.price)), currency);
  const serviceIds = services.map((s) => s.id);

  async function onBook() {
    if (!startAt) return;
    try {
      const reservation = await book.mutateAsync({ serviceIds, startAt });
      setBooked(reservation);
      // Keep the chosen services (this panel renders only while some are selected) but drop the booked time so
      // it cannot be submitted again.
      setStartAt(null);
      setSheetOpen(false);
    } catch (err) {
      toastError(err);
      // The chosen time is gone: drop it so the refreshed slot list can be used.
      if (SLOT_ERRORS.some((code) => isApiError(err, code))) {
        setStartAt(null);
        setSheetOpen(false);
      }
    }
  }

  if (booked) {
    return (
      <section
        aria-live="polite"
        className="flex flex-col gap-4 rounded-[22px] bg-success-bg p-5 ring-1 ring-border sm:p-6"
      >
        <div className="flex flex-wrap items-center gap-3">
          <CircleCheck className="size-7 text-success" aria-hidden />
          <h2 className="text-title">Booked</h2>
          <StatusBadge status={booked.status} />
        </div>
        <div className="flex flex-col gap-1">
          <p className="text-headline">{formatInstant(booked.startAt, tz)}</p>
          <p className="text-foreground/80">{booked.services.map((s) => s.title).join(", ")}</p>
        </div>
        {booked.status === "PENDING" && booked.expiresAt ? (
          <p className="flex items-start gap-2 text-foreground/90">
            <Clock className="mt-0.5 size-4 shrink-0 text-warning" aria-hidden />
            {booked.paymentMode === "PAY_UPFRONT"
              ? `Pay before ${formatInstant(booked.expiresAt, tz)} to keep this time. Open my reservations to pay.`
              : `Awaiting confirmation from the provider until ${formatInstant(booked.expiresAt, tz)}. The time is held for you until then.`}
          </p>
        ) : (
          <p className="text-foreground/90">Your reservation is confirmed.</p>
        )}
        <div className="flex flex-wrap gap-2">
          <Link href="/me/reservations" className={buttonVariants()}>
            View my reservations
          </Link>
          <Button variant="glass" onClick={() => setBooked(null)}>
            Book another time
          </Button>
        </div>
      </section>
    );
  }

  const end = startAt ? new Date(Date.parse(startAt) + durationMin * 60_000) : null;
  const hasTabBar = me.data?.role === "CONSUMER" || me.data?.role === "PROVIDER";
  const dayLabel = startAt
    ? `${formatInstant(startAt, tz, { weekday: "short", month: "short", day: "numeric" })} · ${formatInstant(startAt, tz, { timeStyle: "short" })}`
    : "";

  // The primary action of the bar and the sheet. Same rules as before: sign in, finish setup, Consumer only.
  const action = me.isPending ? null : !me.data ? (
    <Link href={`/sign-in?next=${encodeURIComponent(`/providers/${slug}`)}`} className={buttonVariants({ size: "lg" })}>
      Sign in to book
    </Link>
  ) : me.data.role !== "CONSUMER" ? (
    <Button size="lg" variant="glass" onClick={() => setSheetOpen(true)}>
      Details
    </Button>
  ) : (
    <Button size="lg" onClick={onBook} disabled={book.isPending}>
      {book.isPending ? "Booking..." : "Book"}
    </Button>
  );

  return (
    <div className="flex flex-col gap-4">
      <h2 className="text-title">Choose a time</h2>
      <SlotPicker slug={slug} serviceIds={serviceIds} tz={tz} selected={startAt} onSelect={setStartAt} />

      {startAt && end ? (
        <>
          {/* Keeps the last content clear of the floating bar. */}
          <div aria-hidden className="h-20" />
          <div
            className={cn(
              "glass fixed inset-x-3 z-40 mx-auto flex max-w-2xl items-center gap-3 rounded-full py-2 pr-2 pl-5",
              hasTabBar ? "bottom-[var(--float-bottom-tabbar)]" : "bottom-[var(--float-bottom)]",
            )}
          >
            <button
              type="button"
              onClick={() => setSheetOpen(true)}
              aria-label="Show booking details"
              className="flex min-w-0 flex-1 flex-col rounded-full text-left outline-none focus-visible:ring-3 focus-visible:ring-ring/85"
            >
              <span className="truncate text-headline">{dayLabel}</span>
              <span className="truncate text-footnote text-foreground/80">
                {services.map((s) => s.title).join(", ")} · {durationMin} min · {price}
              </span>
            </button>
            {action}
          </div>

          <Sheet open={sheetOpen} onOpenChange={setSheetOpen}>
            <SheetContent side="bottom" showCloseButton={false}>
              <SheetHeader>
                <SheetTitle>Your booking</SheetTitle>
                <SheetDescription>
                  {formatInstant(startAt, tz)} to {formatInstant(end, tz, { timeStyle: "short" })} ({tz})
                </SheetDescription>
              </SheetHeader>
              <div className="flex flex-col gap-3 px-4 pb-4">
                {providerTz !== tz ? (
                  <p className="text-subhead text-foreground/80">
                    Provider&apos;s time: {formatInstant(startAt, providerTz)} ({providerTz})
                  </p>
                ) : null}
                <ul className="divide-y divide-hairline overflow-hidden rounded-xl bg-card ring-1 ring-border">
                  {services.map((s) => (
                    <li key={s.id} className="flex items-center justify-between gap-3 px-4 py-3">
                      <span className="flex min-w-0 flex-col">
                        <span className="truncate font-medium">{s.title}</span>
                        <span className="text-footnote text-muted-foreground">{s.duration} min</span>
                      </span>
                      <span className="shrink-0">{formatMoney(s.price, s.currency)}</span>
                    </li>
                  ))}
                  <li className="flex items-center justify-between gap-3 px-4 py-3 text-headline">
                    <span>Total · {durationMin} min</span>
                    <span>{price}</span>
                  </li>
                </ul>
                {me.data && me.data.role !== "CONSUMER" ? (
                  <p className="text-subhead text-foreground/80">
                    {me.data.role === null ? (
                      <>
                        Finish{" "}
                        <Link className="text-accent-link underline" href="/onboarding">
                          setting up your account
                        </Link>{" "}
                        as a Consumer to book.
                      </>
                    ) : (
                      "Only Consumer accounts can book. Sign in with a Consumer account."
                    )}
                  </p>
                ) : me.data ? (
                  <Button size="lg" className="w-full" onClick={onBook} disabled={book.isPending}>
                    {book.isPending ? "Booking..." : "Book"}
                  </Button>
                ) : (
                  <Link
                    href={`/sign-in?next=${encodeURIComponent(`/providers/${slug}`)}`}
                    className={buttonVariants({ size: "lg", className: "w-full" })}
                  >
                    Sign in to book
                  </Link>
                )}
              </div>
            </SheetContent>
          </Sheet>
        </>
      ) : null}
    </div>
  );
}
