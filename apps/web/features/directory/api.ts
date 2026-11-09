import { apiFetch } from "@/lib/api";
import {
  directoryPageSchema,
  providerPageSchema,
  ratingsSchema,
  type DirectoryPage,
  type ProviderPage,
  type Ratings,
} from "@/lib/schemas/reservations";

export async function listProviders(params: { query?: string; page: number; pageSize: number }): Promise<DirectoryPage> {
  const q = new URLSearchParams({ page: String(params.page), pageSize: String(params.pageSize) });
  if (params.query) q.set("query", params.query);
  return directoryPageSchema.parse(await apiFetch<unknown>(`/api/providers?${q}`));
}

export async function getProviderPage(slug: string): Promise<ProviderPage> {
  return providerPageSchema.parse(await apiFetch<unknown>(`/api/providers/${encodeURIComponent(slug)}`));
}

export async function getProviderRatings(slug: string, page = 1, pageSize = 5): Promise<Ratings> {
  return ratingsSchema.parse(
    await apiFetch<unknown>(`/api/providers/${encodeURIComponent(slug)}/ratings?page=${page}&pageSize=${pageSize}`),
  );
}
