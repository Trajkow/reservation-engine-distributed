import { apiFetch } from "@/lib/api";
import { settingsSchema, type Settings, type SettingsForm } from "@/lib/schemas/provider";

export async function getSettings(): Promise<Settings> {
  return settingsSchema.parse(await apiFetch<unknown>("/api/provider/settings"));
}

export async function updateSettings(input: Partial<Omit<SettingsForm, "bio">> & { bio?: string | null }): Promise<Settings> {
  return settingsSchema.parse(await apiFetch<unknown>("/api/provider/settings", { method: "PATCH", body: input }));
}
