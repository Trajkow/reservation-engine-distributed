"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { createException, deleteException, listExceptions } from "./api";

export const EXCEPTIONS_KEY = ["provider", "exceptions"] as const;

export function useExceptions() {
  return useQuery({ queryKey: EXCEPTIONS_KEY, queryFn: listExceptions });
}

export function useCreateException() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: createException,
    onSuccess: () => qc.invalidateQueries({ queryKey: EXCEPTIONS_KEY }),
  });
}

export function useDeleteException() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: deleteException,
    onSettled: () => qc.invalidateQueries({ queryKey: EXCEPTIONS_KEY }),
  });
}
