import { z } from "zod";
import { apiFetch } from "@/lib/api";
import { serviceSchema, type Service, type ServiceForm } from "@/lib/schemas/provider";

export async function listServices(includeArchived: boolean): Promise<Service[]> {
  return z.array(serviceSchema).parse(await apiFetch<unknown>(`/api/provider/services?includeArchived=${includeArchived}`));
}

export async function createService(input: ServiceForm): Promise<Service> {
  return serviceSchema.parse(await apiFetch<unknown>("/api/provider/services", { method: "POST", body: input }));
}

export async function updateService(id: string, input: Partial<ServiceForm>): Promise<Service> {
  return serviceSchema.parse(await apiFetch<unknown>(`/api/provider/services/${id}`, { method: "PATCH", body: input }));
}

export async function archiveService(id: string): Promise<Service> {
  return serviceSchema.parse(await apiFetch<unknown>(`/api/provider/services/${id}/archive`, { method: "POST" }));
}
