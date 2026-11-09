"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { ServiceForm } from "@/lib/schemas/provider";
import { archiveService, createService, listServices, updateService } from "./api";

export const SERVICES_KEY = ["provider", "services"] as const;

export function useServices(includeArchived: boolean) {
  return useQuery({ queryKey: [...SERVICES_KEY, { includeArchived }], queryFn: () => listServices(includeArchived) });
}

function useInvalidate() {
  const qc = useQueryClient();
  return () => qc.invalidateQueries({ queryKey: SERVICES_KEY });
}

export function useCreateService() {
  const invalidate = useInvalidate();
  return useMutation({ mutationFn: (input: ServiceForm) => createService(input), onSuccess: invalidate });
}

export function useUpdateService() {
  const invalidate = useInvalidate();
  return useMutation({
    mutationFn: ({ id, input }: { id: string; input: Partial<ServiceForm> }) => updateService(id, input),
    onSettled: invalidate,
  });
}

export function useArchiveService() {
  const invalidate = useInvalidate();
  return useMutation({ mutationFn: (id: string) => archiveService(id), onSettled: invalidate });
}
