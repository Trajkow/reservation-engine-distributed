import { z } from "zod";
import { apiFetch } from "@/lib/api";
import { exceptionSchema, type ProviderException } from "@/lib/schemas/provider";

export async function listExceptions(): Promise<ProviderException[]> {
  return z.array(exceptionSchema).parse(await apiFetch<unknown>("/api/provider/exceptions"));
}

export async function createException(input: { startAt: string; endAt: string; reason?: string }): Promise<ProviderException> {
  return exceptionSchema.parse(await apiFetch<unknown>("/api/provider/exceptions", { method: "POST", body: input }));
}

export async function deleteException(id: string): Promise<void> {
  await apiFetch<void>(`/api/provider/exceptions/${id}`, { method: "DELETE" });
}
