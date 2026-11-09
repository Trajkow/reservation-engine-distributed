import { apiFetch, ApiError } from "@/lib/api";
import { meSchema, type Me, type OnboardingInput } from "@/lib/schemas/accounts";
import type { SignInInput, SignUpInput } from "@/lib/schemas/auth";

// Better Auth is called with plain fetch (better-auth/react is not approved).
export function signUp(input: SignUpInput) {
  return apiFetch<unknown>("/api/auth/sign-up/email", { method: "POST", body: input });
}

export function signIn(input: SignInInput) {
  return apiFetch<unknown>("/api/auth/sign-in/email", { method: "POST", body: input });
}

export function signOut() {
  return apiFetch<unknown>("/api/auth/sign-out", { method: "POST", body: {} });
}

/** `null` when signed out (401). */
export async function getMe(): Promise<Me | null> {
  try {
    return meSchema.parse(await apiFetch<unknown>("/api/accounts/me"));
  } catch (err) {
    if (err instanceof ApiError && err.status === 401) return null;
    throw err;
  }
}

export function onboard(input: OnboardingInput) {
  return apiFetch<unknown>("/api/accounts/onboarding", { method: "POST", body: input });
}
