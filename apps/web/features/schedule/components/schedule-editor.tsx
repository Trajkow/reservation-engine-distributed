"use client";

import { Ellipsis, Plus, X } from "lucide-react";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { ErrorState } from "@/components/error-state";
import { PageSkeleton } from "@/components/page-skeleton";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Field, FieldLabel } from "@/components/ui/field";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Switch } from "@/components/ui/switch";
import { useSettings } from "@/features/provider-settings/hooks";
import { toastError } from "@/lib/error-messages";
import { findOverlapDay } from "@/lib/schedule";
import { WEEKDAY_NAMES } from "@/lib/time";
import { useSaveSchedule, useSchedule } from "../hooks";
import { isDirty, toIntervals, useScheduleDraft } from "../store";

// Display Monday first; dayOfWeek values stay 0 = Sunday.
const DAY_ORDER = [1, 2, 3, 4, 5, 6, 0] as const;

export function ScheduleEditor() {
  const schedule = useSchedule();
  const settings = useSettings();
  const save = useSaveSchedule();
  const days = useScheduleDraft((s) => s.days);
  const dirty = useScheduleDraft((s) => isDirty(s));
  const { init, addInterval, removeInterval, updateInterval, reset } = useScheduleDraft.getState();
  const [copyFrom, setCopyFrom] = useState<number | null>(null);

  // Start from the server version once, and keep an unsaved draft when navigating back to this tab.
  useEffect(() => {
    if (schedule.data && useScheduleDraft.getState().days === null) init(schedule.data);
  }, [schedule.data, init]);

  if (schedule.isError) return <ErrorState error={schedule.error} onRetry={() => schedule.refetch()} />;
  if (!schedule.data || !days) return <PageSkeleton />;

  const intervals = toIntervals(days);
  const invalidInterval = intervals.some((i) => i.start >= i.end);
  const overlapDay = findOverlapDay(intervals);
  const problem = invalidInterval
    ? "Each interval must start before it ends."
    : overlapDay !== null
      ? `${WEEKDAY_NAMES[overlapDay]} has overlapping intervals.`
      : null;

  async function onSave() {
    try {
      const saved = await save.mutateAsync(intervals);
      init(saved);
      toast.success("Schedule saved");
    } catch (err) {
      toastError(err);
    }
  }

  const showBar = dirty || !!problem;

  return (
    <div className="flex flex-col gap-4 pb-24">
      <p className="text-footnote text-muted-foreground">
        Times are in your time zone{settings.data ? ` (${settings.data.timeZone})` : ""}. A day with no intervals is closed.
      </p>

      <ul className="divide-y divide-hairline overflow-hidden rounded-[22px] bg-card ring-1 ring-border">
        {DAY_ORDER.map((day) => {
          const open = days[day].length > 0;
          return (
            <li key={day} className="flex flex-wrap items-center gap-x-4 gap-y-3 px-4 py-3.5">
              <div className="flex w-36 shrink-0 items-center gap-3">
                <Switch
                  aria-label={`${WEEKDAY_NAMES[day]} is open`}
                  checked={open}
                  onCheckedChange={(on) => {
                    if (on) addInterval(day);
                    else for (let i = days[day].length - 1; i >= 0; i--) removeInterval(day, i);
                  }}
                />
                <span className="text-headline">{WEEKDAY_NAMES[day]}</span>
              </div>

              <div className="order-last flex basis-full flex-wrap items-center gap-2 sm:order-none sm:basis-0 sm:flex-1">
                {!open ? <span className="text-subhead text-muted-foreground">Closed</span> : null}
                {days[day].map((interval, index) => (
                  <div key={index} className="flex items-center gap-1 rounded-full border border-input bg-field py-0.5 pr-1 pl-3 max-md:min-h-11">
                    <input
                      type="time"
                      aria-label={`${WEEKDAY_NAMES[day]} interval ${index + 1} start`}
                      className="w-[5.5rem] rounded-md bg-transparent py-1 text-[0.9375rem] tabular-nums outline-none focus-visible:ring-2 focus-visible:ring-ring/85"
                      value={interval.start}
                      onChange={(e) => updateInterval(day, index, { start: e.target.value })}
                    />
                    <span aria-hidden className="text-muted-foreground">
                      &ndash;
                    </span>
                    <input
                      type="time"
                      aria-label={`${WEEKDAY_NAMES[day]} interval ${index + 1} end`}
                      className="w-[5.5rem] rounded-md bg-transparent py-1 text-[0.9375rem] tabular-nums outline-none focus-visible:ring-2 focus-visible:ring-ring/85"
                      value={interval.end}
                      onChange={(e) => updateInterval(day, index, { end: e.target.value })}
                    />
                    <Button
                      size="icon-xs"
                      variant="ghost"
                      aria-label={`Remove ${WEEKDAY_NAMES[day]} interval ${index + 1}`}
                      onClick={() => removeInterval(day, index)}
                    >
                      <X aria-hidden />
                    </Button>
                  </div>
                ))}
                {open ? (
                  <Button size="sm" variant="ghost" onClick={() => addInterval(day)}>
                    <Plus aria-hidden />
                    Add interval
                  </Button>
                ) : null}
              </div>

              <DropdownMenu>
                <DropdownMenuTrigger
                  render={<Button variant="ghost" size="icon-sm" aria-label={`More for ${WEEKDAY_NAMES[day]}`} className="ml-auto sm:ml-0" />}
                >
                  <Ellipsis aria-hidden />
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end" sideOffset={6} className="min-w-44">
                  <DropdownMenuItem onClick={() => addInterval(day)}>Add interval</DropdownMenuItem>
                  <DropdownMenuItem disabled={!open} onClick={() => setCopyFrom(day)}>
                    Copy to...
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            </li>
          );
        })}
      </ul>

      {showBar ? (
        <div className="glass fixed inset-x-3 bottom-[var(--float-bottom-tabbar)] z-30 mx-auto flex max-w-xl flex-wrap items-center justify-between gap-x-4 gap-y-2 rounded-[28px] py-2.5 pr-2.5 pl-5 animate-in fade-in-0 slide-in-from-bottom-2 duration-200 ease-out">
          {problem ? (
            <p role="alert" className="text-subhead font-medium text-danger">
              {problem}
            </p>
          ) : (
            <p className="text-subhead font-medium text-foreground">Unsaved changes</p>
          )}
          <div className="ml-auto flex gap-2">
            <Button variant="ghost" onClick={reset} disabled={!dirty}>
              Discard changes
            </Button>
            <Button onClick={onSave} disabled={!dirty || !!problem || save.isPending}>
              {save.isPending ? "Saving..." : "Save schedule"}
            </Button>
          </div>
        </div>
      ) : null}

      {copyFrom !== null ? <CopyDayDialog from={copyFrom} onClose={() => setCopyFrom(null)} /> : null}
    </div>
  );
}

function CopyDayDialog({ from, onClose }: { from: number; onClose: () => void }) {
  const [targets, setTargets] = useState<number[]>([]);
  const toggle = (day: number, on: boolean) => setTargets((t) => (on ? [...t, day] : t.filter((d) => d !== day)));
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Copy {WEEKDAY_NAMES[from]}&apos;s hours</DialogTitle>
          <DialogDescription>Replaces the hours on the days you pick.</DialogDescription>
        </DialogHeader>
        <div className="flex flex-col gap-2">
          {DAY_ORDER.filter((d) => d !== from).map((d) => (
            <Field key={d} orientation="horizontal">
              <Checkbox id={`copy-${d}`} checked={targets.includes(d)} onCheckedChange={(c) => toggle(d, c === true)} />
              <FieldLabel htmlFor={`copy-${d}`}>{WEEKDAY_NAMES[d]}</FieldLabel>
            </Field>
          ))}
        </div>
        <DialogFooter>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button
            disabled={targets.length === 0}
            onClick={() => {
              useScheduleDraft.getState().copyDay(from, targets);
              onClose();
            }}
          >
            Copy
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
