"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { ScheduleInterval } from "@/lib/schemas/provider";
import { getSchedule, putSchedule } from "./api";

export const SCHEDULE_KEY = ["provider", "schedule"] as const;

export function useSchedule() {
  return useQuery({ queryKey: SCHEDULE_KEY, queryFn: getSchedule });
}

export function useSaveSchedule() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (intervals: ScheduleInterval[]) => putSchedule(intervals),
    onSuccess: (data) => qc.setQueryData(SCHEDULE_KEY, data),
  });
}
