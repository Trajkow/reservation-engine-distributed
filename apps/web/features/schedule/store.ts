import { create } from "zustand";
import { sortIntervals } from "@/lib/schedule";
import type { ScheduleInterval } from "@/lib/schemas/provider";

export type DayDraft = { start: string; end: string }[];

type ScheduleDraftState = {
  /** null until initialised from the server. Index = dayOfWeek (0 = Sunday). */
  days: DayDraft[] | null;
  /** The server version the draft was started from, to detect unsaved changes. */
  baseline: string | null;
  init: (server: ScheduleInterval[]) => void;
  addInterval: (day: number) => void;
  removeInterval: (day: number, index: number) => void;
  updateInterval: (day: number, index: number, patch: Partial<{ start: string; end: string }>) => void;
  copyDay: (from: number, to: number[]) => void;
  reset: () => void;
};

const empty = (): DayDraft[] => Array.from({ length: 7 }, () => []);

export function toIntervals(days: DayDraft[]): ScheduleInterval[] {
  return sortIntervals(days.flatMap((intervals, dayOfWeek) => intervals.map((i) => ({ dayOfWeek, ...i }))));
}

function fromIntervals(server: ScheduleInterval[]): DayDraft[] {
  const days = empty();
  for (const i of server) days[i.dayOfWeek].push({ start: i.start, end: i.end });
  return days;
}

const serialize = (days: DayDraft[]) => JSON.stringify(toIntervals(days));

/** The weekly schedule being edited. Kept in a store so edits survive navigating between dashboard tabs. */
export const useScheduleDraft = create<ScheduleDraftState>((set, get) => ({
  days: null,
  baseline: null,
  init: (server) => {
    const days = fromIntervals(server);
    set({ days, baseline: serialize(days) });
  },
  addInterval: (day) =>
    set((s) => {
      const days = (s.days ?? empty()).map((d) => [...d]);
      const last = days[day][days[day].length - 1];
      days[day].push(last ? { start: last.end < "22:00" ? last.end : "22:00", end: "23:00" } : { start: "09:00", end: "17:00" });
      return { days };
    }),
  removeInterval: (day, index) =>
    set((s) => ({ days: (s.days ?? empty()).map((d, i) => (i === day ? d.filter((_, j) => j !== index) : d)) })),
  updateInterval: (day, index, patch) =>
    set((s) => ({
      days: (s.days ?? empty()).map((d, i) => (i === day ? d.map((iv, j) => (j === index ? { ...iv, ...patch } : iv)) : d)),
    })),
  copyDay: (from, to) =>
    set((s) => {
      const days = (s.days ?? empty()).map((d) => [...d]);
      for (const t of to) if (t !== from) days[t] = days[from].map((iv) => ({ ...iv }));
      return { days };
    }),
  reset: () => {
    const { baseline } = get();
    if (baseline !== null) set({ days: fromIntervals(JSON.parse(baseline)) });
  },
}));

export function isDirty(state: Pick<ScheduleDraftState, "days" | "baseline">): boolean {
  return state.days !== null && serialize(state.days) !== state.baseline;
}
