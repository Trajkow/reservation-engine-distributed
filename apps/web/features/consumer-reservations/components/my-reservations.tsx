"use client";

import Link from "next/link";
import { useState } from "react";
import { CalendarDays, Clock, History } from "lucide-react";
import { EmptyState } from "@/components/empty-state";
import { ErrorState } from "@/components/error-state";
import { PageSkeleton } from "@/components/page-skeleton";
import { StatusBadge } from "@/components/status-badge";
import { Button, buttonVariants } from "@/components/ui/button";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { formatMoney } from "@/lib/money";
import type { ConsumerReservation } from "@/lib/schemas/reservations";
import { detectTimeZone, formatInstant } from "@/lib/time";
import { useNow } from "@/lib/use-now";
import { useMyReservations } from "../hooks";
import { PayNow } from "./pay-now";
import { RefundNote } from "./refund-note";
import { PaymentReturnToast } from "./payment-return-toast";
import { CancelDialog, RateDialog, RescheduleDialog } from "./reservation-dialogs";

type Dialog = { kind: "cancel" | "reschedule" | "rate"; reservation: ConsumerReservation } | null;

export function MyReservations() {
  const reservations = useMyReservations();
  const now = useNow();
  const [tz] = useState(() => detectTimeZone());
  const [dialog, setDialog] = useState<Dialog>(null);

  if (reservations.isError) return <ErrorState error={reservations.error} onRetry={() => reservations.refetch()} />;
  if (!reservations.data) return <PageSkeleton variant="cards" />;

  const isUpcoming = (r: ConsumerReservation) => (r.status === "PENDING" || r.status === "CONFIRMED") && Date.parse(r.endAt) > now;
  const upcoming = reservations.data.filter(isUpcoming);
  // Newest first for history.
  const past = reservations.data.filter((r) => !isUpcoming(r)).sort((a, b) => b.startAt.localeCompare(a.startAt));
  const close = () => setDialog(null);

  const card = (r: ConsumerReservation, upcomingTab: boolean) => {
    const date = formatInstant(r.startAt, tz, { weekday: "short", month: "short", day: "numeric", year: "numeric" });
    const start = formatInstant(r.startAt, tz, { timeStyle: "short" });
    const end = formatInstant(r.endAt, tz, { timeStyle: "short" });
    return (
      <article key={r.id} className="flex flex-col gap-4 rounded-[22px] bg-card p-5 ring-1 ring-border">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <p className="text-subhead text-muted-foreground">{date}</p>
            <p className="text-title tabular-nums">
              {start} <span className="text-headline font-normal text-muted-foreground">to {end}</span>
            </p>
          </div>
          <StatusBadge status={r.status} />
        </div>
        <div className="flex items-end justify-between gap-3">
          <div className="min-w-0">
            <Link href={`/providers/${r.provider.slug}`} className="text-headline hover:underline">
              {r.provider.name}
            </Link>
            <p className="text-subhead text-muted-foreground">{r.services.map((s) => s.title).join(", ")}</p>
          </div>
          <p className="shrink-0 text-headline tabular-nums">{formatMoney(r.price, r.currency)}</p>
        </div>
        {r.status === "PENDING" && r.expiresAt ? (
          <p className="flex items-start gap-2 text-subhead text-foreground/80">
            <Clock className="mt-0.5 size-4 shrink-0 text-warning" aria-hidden />
            {r.paymentMode === "PAY_UPFRONT" ? "Pay before" : "Awaiting confirmation until"} {formatInstant(r.expiresAt, tz)}
          </p>
        ) : null}
        {r.status === "PENDING" && r.paymentMode === "PAY_UPFRONT" ? <PayNow reservation={r} /> : null}
        {r.status === "CANCELLED" && r.paymentMode === "PAY_UPFRONT" ? <RefundNote reservation={r} /> : null}
        {upcomingTab ? (
          <div className="flex flex-wrap gap-2">
            <Button variant="glass" onClick={() => setDialog({ kind: "reschedule", reservation: r })}>
              Reschedule
            </Button>
            <Button variant="destructive" onClick={() => setDialog({ kind: "cancel", reservation: r })}>
              Cancel
            </Button>
          </div>
        ) : r.status === "COMPLETED" ? (
          r.rated ? (
            <p className="text-subhead text-muted-foreground">You rated this</p>
          ) : (
            <div className="flex flex-wrap gap-2">
              <Button onClick={() => setDialog({ kind: "rate", reservation: r })}>Rate</Button>
            </div>
          )
        ) : null}
      </article>
    );
  };

  const findProvider = (
    <Link href="/providers" className={buttonVariants()}>
      Find a provider
    </Link>
  );

  return (
    <>
      <PaymentReturnToast />
      <Tabs defaultValue="upcoming">
        <TabsList className="w-full sm:w-fit">
          <TabsTrigger value="upcoming">Upcoming ({upcoming.length})</TabsTrigger>
          <TabsTrigger value="past">Past ({past.length})</TabsTrigger>
        </TabsList>
        <TabsContent value="upcoming" className="mt-4 flex flex-col gap-4">
          {upcoming.length === 0 ? (
            <EmptyState
              icon={CalendarDays}
              title="No upcoming reservations"
              description="Book a time with a provider and it shows up here."
              action={findProvider}
            />
          ) : upcoming.map((r) => card(r, true))}
        </TabsContent>
        <TabsContent value="past" className="mt-4 flex flex-col gap-4">
          {past.length === 0 ? (
            <EmptyState
              icon={History}
              title="No past reservations yet"
              description="Finished and cancelled bookings are kept here."
              action={findProvider}
            />
          ) : past.map((r) => card(r, false))}
        </TabsContent>
      </Tabs>
      {dialog?.kind === "cancel" ? <CancelDialog reservation={dialog.reservation} onClose={close} /> : null}
      {dialog?.kind === "reschedule" ? <RescheduleDialog reservation={dialog.reservation} onClose={close} /> : null}
      {dialog?.kind === "rate" ? <RateDialog reservation={dialog.reservation} onClose={close} /> : null}
    </>
  );
}
