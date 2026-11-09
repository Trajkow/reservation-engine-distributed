"use client";

import { CalendarDays } from "lucide-react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useMemo, useState } from "react";
import { EmptyState } from "@/components/empty-state";
import { ErrorState } from "@/components/error-state";
import { PageSkeleton } from "@/components/page-skeleton";
import { Field, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useSettings } from "@/features/provider-settings/hooks";
import type { ReservationStatus } from "@/lib/schemas/reservations";
import { addDays, todayIn, zonedTimeToInstant } from "@/lib/time";
import { useProviderReservations } from "../hooks";
import { ReservationGroups, useReservationActions } from "./reservation-list";

// Short labels for the segmented control (the full labels live in lib/reservation-status.ts).
const STATUS_SEGMENTS: { value: "ALL" | ReservationStatus; label: string }[] = [
  { value: "ALL", label: "All" },
  { value: "PENDING", label: "Pending" },
  { value: "CONFIRMED", label: "Confirmed" },
  { value: "COMPLETED", label: "Completed" },
  { value: "CANCELLED", label: "Cancelled" },
  { value: "EXPIRED", label: "Expired" },
  { value: "NO_SHOW", label: "No-show" },
];

const STATUS_VALUES = new Set<string>(STATUS_SEGMENTS.map((s) => s.value));

/** Reads `?status=` once on arrival. Anything that is not a known status falls back to "All". */
function initialStatus(param: string | null): "ALL" | ReservationStatus {
  return param && STATUS_VALUES.has(param) ? (param as "ALL" | ReservationStatus) : "ALL";
}

export function ReservationsTable() {
  const settings = useSettings();
  const tz = settings.data?.timeZone;
  if (settings.isError) return <ErrorState error={settings.error} onRetry={() => settings.refetch()} />;
  if (!tz) return <PageSkeleton />;
  return <Loaded tz={tz} />;
}

function Loaded({ tz }: { tz: string }) {
  const today = todayIn(tz);
  const [fromDate, setFromDate] = useState(today);
  const [toDate, setToDate] = useState(addDays(today, 30));
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const [status, setStatus] = useState<"ALL" | ReservationStatus>(() => initialStatus(searchParams.get("status")));

  // Keep the URL in sync so refresh and back keep the filter. The default ("All") has no query string.
  function changeStatus(next: "ALL" | ReservationStatus) {
    setStatus(next);
    const qs = new URLSearchParams(searchParams.toString());
    if (next === "ALL") qs.delete("status");
    else qs.set("status", next);
    const query = qs.toString();
    router.replace(query ? `${pathname}?${query}` : pathname, { scroll: false });
  }
  const actions = useReservationActions(tz);

  // Local dates in the provider's zone -> instants; `to` is the end of the chosen day.
  const params = useMemo(
    () => ({
      from: zonedTimeToInstant(fromDate, "00:00", tz).toISOString(),
      to: zonedTimeToInstant(addDays(toDate, 1), "00:00", tz).toISOString(),
      status: status === "ALL" ? undefined : [status],
    }),
    [fromDate, toDate, status, tz],
  );
  const rangeDays = (Date.parse(params.to) - Date.parse(params.from)) / 86_400_000;
  const rangeProblem = rangeDays <= 0 ? "The end date must not be before the start date." : rangeDays > 93 ? "Choose at most 93 days." : null;
  const reservations = useProviderReservations(params, !rangeProblem);

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-col gap-4">
        {/* Padding and negative margin keep the glass control's shadow from being clipped by the scroll area. */}
        <div className="-m-2 max-w-full self-start overflow-x-auto p-2 scroll-slim">
          <Tabs value={status} onValueChange={(v) => v && changeStatus(v as typeof status)}>
            <TabsList aria-label="Status" className="w-max">
              {STATUS_SEGMENTS.map((s) => (
                <TabsTrigger key={s.value} value={s.value}>
                  {s.label}
                </TabsTrigger>
              ))}
            </TabsList>
          </Tabs>
        </div>
        <div className="flex flex-wrap items-end gap-3">
          <Field className="w-auto">
            <FieldLabel htmlFor="from">From</FieldLabel>
            <Input id="from" type="date" value={fromDate} onChange={(e) => e.target.value && setFromDate(e.target.value)} />
          </Field>
          <Field className="w-auto">
            <FieldLabel htmlFor="to">To</FieldLabel>
            <Input id="to" type="date" value={toDate} onChange={(e) => e.target.value && setToDate(e.target.value)} />
          </Field>
        </div>
      </div>
      <p className="text-footnote text-muted-foreground">Times are in your time zone ({tz}).</p>

      {rangeProblem ? (
        <p role="alert" className="text-subhead text-destructive">
          {rangeProblem}
        </p>
      ) : reservations.isError ? (
        <ErrorState error={reservations.error} onRetry={() => reservations.refetch()} />
      ) : !reservations.data ? (
        <PageSkeleton />
      ) : reservations.data.length === 0 ? (
        <EmptyState icon={CalendarDays} title="No reservations" description="Nothing matches these filters." />
      ) : (
        <ReservationGroups rows={reservations.data} tz={tz} actions={actions} />
      )}
      {actions.dialog}
    </div>
  );
}
