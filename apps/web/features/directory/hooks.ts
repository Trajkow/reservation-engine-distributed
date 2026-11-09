"use client";

import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { getProviderPage, getProviderRatings, listProviders } from "./api";

export function useProviders(query: string, page: number, pageSize = 12) {
  return useQuery({
    queryKey: ["providers", { query, page, pageSize }],
    queryFn: () => listProviders({ query: query || undefined, page, pageSize }),
    placeholderData: keepPreviousData,
  });
}

export function useProviderPage(slug: string) {
  return useQuery({ queryKey: ["provider-page", slug], queryFn: () => getProviderPage(slug) });
}

export function useProviderRatings(slug: string) {
  return useQuery({ queryKey: ["provider-ratings", slug], queryFn: () => getProviderRatings(slug) });
}
