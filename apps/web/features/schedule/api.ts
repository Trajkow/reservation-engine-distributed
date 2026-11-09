import { apiFetch } from "@/lib/api";
import { scheduleSchema, type ScheduleInterval } from "@/lib/schemas/provider";

export async function getSchedule(): Promise<ScheduleInterval[]> {
  return scheduleSchema.parse(await apiFetch<unknown>("/api/provider/schedule"));
}

export async function putSchedule(intervals: ScheduleInterval[]): Promise<ScheduleInterval[]> {
  return scheduleSchema.parse(await apiFetch<unknown>("/api/provider/schedule", { method: "PUT", body: intervals }));
}
