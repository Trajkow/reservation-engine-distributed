"use client";

import { zodResolver } from "@hookform/resolvers/zod";
import { CalendarOff, Ellipsis, Plus } from "lucide-react";
import { useState, useSyncExternalStore } from "react";
import type { DateRange } from "react-day-picker";
import { useForm, useWatch } from "react-hook-form";
import { toast } from "sonner";
import { z } from "zod";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { EmptyState } from "@/components/empty-state";
import { ErrorState } from "@/components/error-state";
import { PageSkeleton } from "@/components/page-skeleton";
import { ResponsiveModal } from "@/components/responsive-modal";
import { Button } from "@/components/ui/button";
import { Calendar } from "@/components/ui/calendar";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Field, FieldDescription, FieldError, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { useSettings } from "@/features/provider-settings/hooks";
import { errorMessage, toastError } from "@/lib/error-messages";
import { applyIssues } from "@/lib/forms";
import type { ProviderException } from "@/lib/schemas/provider";
import { addDays, formatDate, formatInstant, todayIn, zonedParts, zonedTimeToInstant } from "@/lib/time";
import { useCreateException, useDeleteException, useExceptions } from "../hooks";

const DAY_MS = 86_400_000;

const formSchema = z.object({
  startDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Choose a date"),
  startTime: z.string().regex(/^\d{2}:\d{2}$/, "Choose a time"),
  endDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Choose a date"),
  endTime: z.string().regex(/^\d{2}:\d{2}$/, "Choose a time"),
  reason: z.string().max(500, "At most 500 characters"),
});
type FormValues = z.infer<typeof formSchema>;

export function ExceptionsList() {
  const settings = useSettings();
  const exceptions = useExceptions();
  const remove = useDeleteException();
  const [creating, setCreating] = useState(false);
  const [deleting, setDeleting] = useState<ProviderException | null>(null);
  const tz = settings.data?.timeZone;

  async function confirmDelete() {
    if (!deleting) return;
    try {
      await remove.mutateAsync(deleting.id);
      toast.success("Time off removed");
      setDeleting(null);
    } catch (err) {
      toastError(err);
    }
  }

  if (exceptions.isError) return <ErrorState error={exceptions.error} onRetry={() => exceptions.refetch()} />;
  if (!exceptions.data || !tz) return <PageSkeleton />;

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="max-w-prose text-footnote text-muted-foreground">
          Time off overrides your weekly schedule. Shown in your time zone ({tz}) for the next 90 days.
        </p>
        <Button onClick={() => setCreating(true)}>
          <Plus aria-hidden />
          Add time off
        </Button>
      </div>

      {exceptions.data.length === 0 ? (
        <EmptyState
          icon={CalendarOff}
          title="No upcoming time off"
          description="Add holidays or days off here."
          action={<Button onClick={() => setCreating(true)}>Add time off</Button>}
        />
      ) : (
        <ul className="divide-y divide-hairline overflow-hidden rounded-[22px] bg-card ring-1 ring-border">
          {exceptions.data.map((e) => (
            <li key={e.id} className="flex items-center gap-3 px-4 py-3.5">
              <span className="flex size-10 shrink-0 items-center justify-center rounded-full bg-primary/12 text-accent-link">
                <CalendarOff className="size-5" aria-hidden />
              </span>
              <div className="min-w-0 flex-1">
                <p className="text-headline">{describeRange(e.startAt, e.endAt, tz)}</p>
                <p className="truncate text-subhead text-muted-foreground">{e.reason || "No reason given"}</p>
              </div>
              <DropdownMenu>
                <DropdownMenuTrigger render={<Button variant="ghost" size="icon-sm" aria-label="Time off actions" />}>
                  <Ellipsis aria-hidden />
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end" sideOffset={6} className="min-w-40">
                  <DropdownMenuItem variant="destructive" onClick={() => setDeleting(e)}>
                    Remove
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            </li>
          ))}
        </ul>
      )}

      {creating ? <ExceptionDialog tz={tz} onClose={() => setCreating(false)} /> : null}
      <ConfirmDialog
        open={!!deleting}
        onOpenChange={(o) => !o && setDeleting(null)}
        title="Remove this time off?"
        description="The time becomes bookable again (subject to your weekly schedule)."
        confirmLabel="Remove"
        destructive
        pending={remove.isPending}
        onConfirm={confirmDelete}
      />
    </div>
  );
}

/** Whole days (midnight to midnight in the zone) read as "Oct 27" or "Oct 27 to Oct 29"; anything else shows times. */
function describeRange(startAt: string, endAt: string, tz: string): string {
  const s = zonedParts(startAt, tz);
  const e = zonedParts(endAt, tz);
  if (s.time === "00:00" && e.time === "00:00") {
    const first = formatDate(s.date, { weekday: "short", month: "short", day: "numeric" });
    const lastDate = addDays(e.date, -1);
    if (lastDate <= s.date) return `${first}, all day`;
    return `${first} to ${formatDate(lastDate, { weekday: "short", month: "short", day: "numeric" })}`;
  }
  return `${formatInstant(startAt, tz)} to ${formatInstant(endAt, tz)}`;
}

const MONTHS_QUERY = "(min-width: 640px)";

/** Two months side by side from `sm`, one below. */
function useTwoMonths() {
  return useSyncExternalStore(
    (onChange) => {
      const mq = window.matchMedia(MONTHS_QUERY);
      mq.addEventListener("change", onChange);
      return () => mq.removeEventListener("change", onChange);
    },
    () => window.matchMedia(MONTHS_QUERY).matches,
    () => false,
  );
}

const pad = (n: number) => String(n).padStart(2, "0");
const toISODate = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const fromISODate = (s: string) => {
  const [y, m, d] = s.split("-").map(Number);
  return new Date(y, m - 1, d);
};

function ExceptionDialog({ tz, onClose }: { tz: string; onClose: () => void }) {
  const create = useCreateException();
  const twoMonths = useTwoMonths();
  const today = todayIn(tz);
  const [fullDay, setFullDay] = useState(true);
  const form = useForm<FormValues>({
    resolver: zodResolver(formSchema),
    defaultValues: { startDate: today, startTime: "09:00", endDate: today, endTime: "17:00", reason: "" },
  });
  const { errors } = form.formState;
  const [startDate, endDate] = useWatch({ control: form.control, name: ["startDate", "endDate"] });
  const range: DateRange | undefined = startDate ? { from: fromISODate(startDate), to: endDate ? fromISODate(endDate) : undefined } : undefined;
  const dateFormat = { weekday: "short", month: "short", day: "numeric" } as const;
  const rangeText = !startDate
    ? "Choose the dates"
    : !endDate || endDate === startDate
      ? formatDate(startDate, dateFormat)
      : `${formatDate(startDate, dateFormat)} to ${formatDate(endDate, dateFormat)}`;

  function onSelect(next: DateRange | undefined) {
    const from = next?.from ? toISODate(next.from) : "";
    const to = next?.to ? toISODate(next.to) : from;
    form.setValue("startDate", from, { shouldValidate: form.formState.isSubmitted });
    form.setValue("endDate", to, { shouldValidate: form.formState.isSubmitted });
  }

  async function onSubmit(v: FormValues) {
    // Full day: midnight to midnight across the whole range, in the provider's zone.
    const startTime = fullDay ? "00:00" : v.startTime;
    const endDateValue = fullDay ? addDays(v.endDate, 1) : v.endDate;
    const endTime = fullDay ? "00:00" : v.endTime;
    const start = zonedTimeToInstant(v.startDate, startTime, tz);
    const end = zonedTimeToInstant(endDateValue, endTime, tz);
    if (!(start < end)) return form.setError("endDate", { message: "The end must be after the start" });
    if (end.getTime() - start.getTime() > 366 * DAY_MS) return form.setError("endDate", { message: "At most 366 days" });
    try {
      await create.mutateAsync({ startAt: start.toISOString(), endAt: end.toISOString(), reason: v.reason.trim() || undefined });
      toast.success("Time off added");
      onClose();
    } catch (err) {
      if (applyIssues(err, form.setError, ["reason"])) return;
      form.setError("root", { message: errorMessage(err) });
    }
  }

  return (
    <ResponsiveModal wide onClose={onClose} title="Add time off" description={`Dates and times are in your time zone (${tz}).`}>
      <form onSubmit={form.handleSubmit(onSubmit)} noValidate className="flex flex-col gap-5">
        <div className="flex flex-col items-center gap-2">
          <p className="text-headline" aria-live="polite">
            {rangeText}
          </p>
          <Calendar
            mode="range"
            numberOfMonths={twoMonths ? 2 : 1}
            selected={range}
            onSelect={onSelect}
            today={fromISODate(today)}
            disabled={{ before: fromISODate(today) }}
            defaultMonth={fromISODate(today)}
            className="rounded-2xl bg-card p-3 ring-1 ring-border [--cell-size:--spacing(9)] sm:[--cell-size:--spacing(10)]"
            classNames={{ months: "relative flex flex-col gap-4 sm:flex-row sm:gap-6" }}
          />
          <FieldError errors={[errors.startDate, errors.endDate]} />
        </div>

        <Field orientation="horizontal">
          <Switch id="fullDay" checked={fullDay} onCheckedChange={setFullDay} />
          <FieldLabel htmlFor="fullDay">Full day</FieldLabel>
        </Field>
        <FieldDescription className="-mt-3">
          {fullDay ? "Midnight to midnight across the whole range." : "Choose the hours on the first and last day."}
        </FieldDescription>

        {!fullDay ? (
          <FieldGroup>
            <Field data-invalid={!!errors.startTime}>
              <FieldLabel htmlFor="startTime">Start time</FieldLabel>
              <Input id="startTime" type="time" aria-invalid={!!errors.startTime} {...form.register("startTime")} />
              <FieldError errors={[errors.startTime]} />
            </Field>
            <Field data-invalid={!!errors.endTime}>
              <FieldLabel htmlFor="endTime">End time</FieldLabel>
              <Input id="endTime" type="time" aria-invalid={!!errors.endTime} {...form.register("endTime")} />
              <FieldError errors={[errors.endTime]} />
            </Field>
          </FieldGroup>
        ) : null}

        <Field data-invalid={!!errors.reason}>
          <FieldLabel htmlFor="reason">Reason (optional)</FieldLabel>
          <Input id="reason" aria-invalid={!!errors.reason} {...form.register("reason")} />
          <FieldError errors={[errors.reason]} />
        </Field>
        <FieldError errors={[errors.root]} />
        <div className="flex justify-end gap-2">
          <Button type="button" variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" disabled={form.formState.isSubmitting}>
            {form.formState.isSubmitting ? "Saving..." : "Add time off"}
          </Button>
        </div>
      </form>
    </ResponsiveModal>
  );
}
