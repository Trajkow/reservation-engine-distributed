"use client";

import { CalendarCheck2, CalendarDays, ChevronRight, Clock } from "lucide-react";
import Link from "next/link";
import { EmptyState } from "@/components/empty-state";
import { ErrorState } from "@/components/error-state";
import { PageSkeleton } from "@/components/page-skeleton";
import { useMe } from "@/features/account/hooks";
import { useSettings } from "@/features/provider-settings/hooks";
import { addDays, formatDate, todayIn, zonedParts, zonedTimeToInstant } from "@/lib/time";
import { useNow } from "@/lib/use-now";
import { cn } from "@/lib/utils";
import { useProviderReservations } from "../hooks";
import { groupedListClass, ReservationGroups, ReservationRow, useReservationActions } from "./reservation-list";

export function Overview() {
  const settings = useSettings();
  const tz = settings.data?.timeZone;
  if (settings.isError) return <ErrorState error={settings.error} onRetry={() => settings.refetch()} />;
  if (!tz) return <PageSkeleton />;
  return <Loaded tz={tz} />;
}

function greetingFor(hour: number): string {
  if (hour < 12) return "Good morning";
  if (hour < 18) return "Good afternoon";
  return "Good evening";
}

function MetricTile({ label, value, tone }: { label: string; value: number; tone?: "warning" }) {
  return (
    <div
      className={cn(
        "rounded-[22px] bg-card p-5 ring-1 ring-border",
        tone === "warning" && "bg-linear-to-b from-warning-bg to-warning-bg",
      )}
    >
      <p className={cn("text-subhead", tone === "warning" ? "font-medium text-warning" : "text-muted-foreground")}>{label}</p>
      <p className={cn("mt-1 text-large-title tabular-nums", tone === "warning" && "text-warning")}>{value}</p>
    </div>
  );
}

function Loaded({ tz }: { tz: string }) {
  const me = useMe();
  const now = useNow();
  const actions = useReservationActions(tz);
  const today = todayIn(tz);
  const from = zonedTimeToInstant(today, "00:00", tz).toISOString();
  const to = zonedTimeToInstant(addDays(today, 7), "00:00", tz).toISOString();
  const upcoming = useProviderReservations({ from, to, status: ["PENDING", "CONFIRMED"] });

  if (upcoming.isError) return <ErrorState error={upcoming.error} onRetry={() => upcoming.refetch()} />;
  if (!upcoming.data) return <PageSkeleton />;

  const pending = upcoming.data.filter((r) => r.status === "PENDING");
  const todays = upcoming.data.filter((r) => zonedParts(r.startAt, tz).date === today);
  const later = upcoming.data.filter((r) => zonedParts(r.startAt, tz).date !== today);
  const firstName = me.data?.name.trim().split(/\s+/)[0];
  const greeting = greetingFor(Number(zonedParts(new Date(now), tz).time.slice(0, 2)));

  return (
    <div className="flex flex-col gap-6">
      <header>
        <p className="text-subhead text-muted-foreground">
          {formatDate(today, { weekday: "long", month: "long", day: "numeric" })}
        </p>
        <h1 className="text-large-title">
          {greeting}
          {firstName ? `, ${firstName}` : ""}
        </h1>
      </header>

      <div className="grid gap-3 sm:grid-cols-3">
        <MetricTile label="Today" value={todays.length} />
        <MetricTile label="Next 7 days" value={upcoming.data.length} />
        <MetricTile label="Needs confirmation" value={pending.length} tone="warning" />
      </div>

      {pending.length > 0 ? (
        <Link
          href="/dashboard/reservations?status=PENDING"
          className="flex items-center gap-3 rounded-[22px] bg-card bg-linear-to-b from-warning-bg to-warning-bg p-4 ring-1 ring-border outline-none transition-colors duration-200 ease-out hover:brightness-95 focus-visible:ring-3 focus-visible:ring-ring/85"
        >
          <span className="flex size-10 shrink-0 items-center justify-center rounded-full bg-[#FF9F0A] text-[#1D1D1F]">
            <Clock className="size-5" aria-hidden />
          </span>
          <span className="min-w-0 flex-1">
            <span className="block text-headline text-warning">
              {pending.length} {pending.length === 1 ? "reservation is" : "reservations are"} waiting for you
            </span>
            <span className="block text-subhead text-foreground/80">
              Pending bookings hold their time until you confirm them. If the hold runs out, the time frees up.
            </span>
          </span>
          <span className="flex shrink-0 items-center gap-0.5 text-subhead font-medium text-warning">
            Review
            <ChevronRight className="size-4" aria-hidden />
          </span>
        </Link>
      ) : null}

      <section className="flex flex-col gap-2">
        <h2 className="text-headline">Today</h2>
        {todays.length === 0 ? (
          <EmptyState compact icon={CalendarCheck2} title="No reservations today" description="New bookings for today appear here." />
        ) : (
          <ul className={groupedListClass}>
            {todays.map((r) => (
              <ReservationRow key={r.id} reservation={r} tz={tz} now={now} actions={actions} inlineConfirm />
            ))}
          </ul>
        )}
      </section>

      <section className="flex flex-col gap-1">
        <h2 className="text-headline">Coming up this week</h2>
        {later.length === 0 ? (
          <EmptyState compact icon={CalendarDays} title="Nothing else this week" description="Later bookings in the next 7 days appear here." />
        ) : (
          <ReservationGroups rows={later} tz={tz} actions={actions} inlineConfirm />
        )}
      </section>
      {actions.dialog}
    </div>
  );
}
