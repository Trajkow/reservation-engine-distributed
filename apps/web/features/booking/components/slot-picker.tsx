"use client";

import { ChevronLeft, ChevronRight } from "lucide-react";
import { useMemo, useState } from "react";
import { ErrorState } from "@/components/error-state";
import { PageSkeleton } from "@/components/page-skeleton";
import { Button } from "@/components/ui/button";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { addDays, formatClock, formatDate, startOfWeek, todayIn, zonedParts } from "@/lib/time";
import { cn } from "@/lib/utils";
import { useSlots } from "../hooks";

type Mode = "week" | "day";

/**
 * Week-by-week picker of bookable start times, shown in `tz` (the Consumer's zone). Used for new bookings and for
 * rescheduling. The backend returns at most 31 days per request; one week per request keeps it small.
 * Week mode shows a row of day chips; Day mode steps one day at a time. Only the selected day's times are listed.
 */
export function SlotPicker({
  slug,
  serviceIds,
  tz,
  selected,
  onSelect,
}: {
  slug: string;
  serviceIds: string[];
  tz: string;
  selected: string | null;
  onSelect: (startAt: string) => void;
}) {
  const today = useMemo(() => todayIn(tz), [tz]);
  const thisWeek = useMemo(() => startOfWeek(today), [today]);
  const [mode, setMode] = useState<Mode>("week");
  // Open on the day of an existing selection (e.g. coming back from sign-in), otherwise on today.
  const [date, setDate] = useState(() => (selected ? zonedParts(selected, tz).date : today));

  const weekStart = startOfWeek(date);
  const weekEnd = addDays(weekStart, 6);
  const slots = useSlots({ slug, serviceIds, from: weekStart, to: weekEnd, tz });

  const days = (() => {
    const byDay = new Map<string, string[]>();
    for (const s of slots.data?.slots ?? []) {
      const d = zonedParts(s.startAt, tz).date;
      byDay.set(d, [...(byDay.get(d) ?? []), s.startAt]);
    }
    return Array.from({ length: 7 }, (_, i) => {
      const d = addDays(weekStart, i);
      return { date: d, starts: byDay.get(d) ?? [] };
    });
  })();

  const step = mode === "week" ? 7 : 1;
  const canGoBack = mode === "week" ? weekStart > thisWeek : date > today;
  const selectedMs = selected ? Date.parse(selected) : null;
  const dayStarts = days.find((d) => d.date === date)?.starts ?? [];
  const nextWithTimes = days.find((d) => d.date > date && d.starts.length > 0);

  function go(delta: number) {
    const next = addDays(date, delta);
    // Never move before today; a week step lands on the same weekday, clamped to today in the current week.
    setDate(next < today ? today : next);
  }

  const label =
    mode === "week"
      ? `${formatDate(weekStart, { month: "short", day: "numeric" })} – ${formatDate(weekEnd, { month: "short", day: "numeric" })}`
      : formatDate(date, { weekday: "long", month: "short", day: "numeric" });

  return (
    <div className="flex flex-col gap-4 rounded-[22px] bg-card p-4 ring-1 ring-border sm:p-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-1">
          <Button
            variant="glass"
            size="icon"
            aria-label={mode === "week" ? "Previous week" : "Previous day"}
            disabled={!canGoBack}
            onClick={() => go(-step)}
          >
            <ChevronLeft aria-hidden />
          </Button>
          <p className="min-w-36 px-2 text-center text-headline" aria-live="polite">
            {label}
          </p>
          <Button variant="glass" size="icon" aria-label={mode === "week" ? "Next week" : "Next day"} onClick={() => go(step)}>
            <ChevronRight aria-hidden />
          </Button>
        </div>
        <Tabs value={mode} onValueChange={(v) => setMode(v as Mode)}>
          <TabsList aria-label="Calendar view">
            <TabsTrigger value="week">Week</TabsTrigger>
            <TabsTrigger value="day">Day</TabsTrigger>
          </TabsList>
        </Tabs>
      </div>

      {slots.isError ? (
        <ErrorState error={slots.error} onRetry={() => slots.refetch()} />
      ) : !slots.data ? (
        <PageSkeleton />
      ) : (
        <>
          {mode === "week" ? (
            <div role="group" aria-label="Choose a day" className="grid grid-cols-7 gap-1.5 sm:gap-2">
              {days.map((d) => {
                const isSelected = d.date === date;
                const isToday = d.date === today;
                const isPast = d.date < today;
                const empty = d.starts.length === 0;
                return (
                  <button
                    key={d.date}
                    type="button"
                    disabled={isPast}
                    aria-pressed={isSelected}
                    aria-label={`${formatDate(d.date, { weekday: "long", month: "long", day: "numeric" })}${isToday ? ", today" : ""}${empty ? ", no times" : ""}`}
                    onClick={() => setDate(d.date)}
                    className={cn(
                      "flex min-h-16 min-w-0 flex-col items-center justify-center gap-0.5 rounded-2xl px-1 py-2 outline-none transition-colors duration-200 ease-out focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring active:scale-[0.98] motion-reduce:active:scale-100",
                      isSelected
                        ? "bg-primary text-primary-foreground"
                        : "bg-muted text-foreground hover:bg-accent",
                      !isSelected && empty && "opacity-45",
                      isPast && "pointer-events-none opacity-30",
                    )}
                  >
                    <span className="text-footnote font-medium">
                      {formatDate(d.date, { weekday: "short" })}
                    </span>
                    <span className="text-[1.375rem] leading-none font-semibold tabular-nums">
                      {formatDate(d.date, { day: "numeric" })}
                    </span>
                    <span
                      aria-hidden
                      className={cn(
                        "size-1.5 rounded-full",
                        isToday ? (isSelected ? "bg-primary-foreground" : "bg-accent-link") : "bg-transparent",
                      )}
                    />
                  </button>
                );
              })}
            </div>
          ) : null}

          <div className="flex flex-col gap-3">
            {mode === "week" ? (
              <p className="text-subhead font-medium">
                {formatDate(date, { weekday: "long", month: "long", day: "numeric" })}
              </p>
            ) : null}
            {dayStarts.length === 0 ? (
              <div className="flex flex-col items-start gap-2 text-subhead text-muted-foreground">
                <p>No available times this day.</p>
                {nextWithTimes ? (
                  <Button variant="glass" size="sm" onClick={() => setDate(nextWithTimes.date)}>
                    Next available: {formatDate(nextWithTimes.date)}
                  </Button>
                ) : !days.some((d) => d.starts.length > 0) ? (
                  <p>Nothing this week. Try the next week.</p>
                ) : null}
              </div>
            ) : (
              <div
                className="scroll-slim grid max-h-80 grid-cols-3 gap-2.5 overflow-y-auto p-1.5 pr-2 sm:grid-cols-4 sm:gap-3 lg:grid-cols-6"
                role="group"
                aria-label="Available times"
              >
                {dayStarts.map((startAt) => {
                  const isSelected = selectedMs === Date.parse(startAt);
                  return (
                    <button
                      key={startAt}
                      type="button"
                      aria-pressed={isSelected}
                      onClick={() => onSelect(startAt)}
                      className={cn(
                        "h-11 rounded-full text-[0.9375rem] font-medium whitespace-nowrap tabular-nums outline-none transition-colors duration-200 ease-out focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring active:scale-[0.98] motion-reduce:active:scale-100",
                        isSelected
                          ? "bg-primary/15 text-accent-link ring-2 ring-primary ring-inset"
                          : "bg-card text-foreground ring-1 ring-border ring-inset hover:bg-muted",
                      )}
                    >
                      {formatClock(startAt, tz)}
                    </button>
                  );
                })}
              </div>
            )}
          </div>

          <p className="text-footnote text-muted-foreground">
            Times are shown in your time zone ({tz}){slots.data.providerTz !== tz ? `; the provider is in ${slots.data.providerTz}` : ""}.
          </p>
        </>
      )}
    </div>
  );
}
