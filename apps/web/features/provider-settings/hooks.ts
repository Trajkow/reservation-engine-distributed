"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ME_KEY } from "@/features/account/hooks";
import { getSettings, updateSettings } from "./api";

export const SETTINGS_KEY = ["provider", "settings"] as const;

export function useSettings() {
  return useQuery({ queryKey: SETTINGS_KEY, queryFn: getSettings });
}

export function useUpdateSettings() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: Parameters<typeof updateSettings>[0]) => updateSettings(input),
    onSuccess: (data) => {
      qc.setQueryData(SETTINGS_KEY, data);
      // slug / time zone are also part of /me
      qc.invalidateQueries({ queryKey: ME_KEY });
    },
  });
}
