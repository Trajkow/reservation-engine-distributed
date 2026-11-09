import type { Role } from "@/lib/schemas/accounts";

/** Where an account lands after signing in, by role (null = onboarding not finished). */
export function homeFor(role: Role | null): string {
  switch (role) {
    case null:
      return "/onboarding";
    case "PROVIDER":
      return "/dashboard";
    case "CONSUMER":
      return "/providers";
    case "ADMIN":
      return "/";
  }
}

/**
 * Only follow same-site relative paths from a `?next=` parameter. URL parsers drop tabs and newlines, so
 * `/\t/evil.com` would become `//evil.com`: control characters and backslashes are rejected outright, and the
 * result must still resolve to this origin.
 */
export function safeNext(next: string | null | undefined): string | null {
  if (!next || !next.startsWith("/") || next.startsWith("//")) return null;
  // oxlint-disable-next-line no-control-regex -- rejecting control characters is the point
  if (/[\\\u0000-\u001f\u007f]/.test(next)) return null;
  try {
    if (new URL(next, "http://placeholder.invalid").origin !== "http://placeholder.invalid") return null;
  } catch {
    return null;
  }
  return next;
}
