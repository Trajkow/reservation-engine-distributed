import { MIGRATE_DATABASE_URL, FRONTEND_URL, assertBrowserDatabase } from "./env";

/**
 * Runs after the web servers are up (the backend command already recreated the database). Double-checks the database
 * name and warms the Next dev compiler so the first test of each route does not pay for compilation.
 */
export default async function globalSetup() {
  assertBrowserDatabase(MIGRATE_DATABASE_URL);
  for (const path of ["/", "/sign-in", "/sign-up", "/onboarding", "/providers", "/providers/warm-up", "/dashboard", "/me/reservations"]) {
    const res = await fetch(`${FRONTEND_URL}${path}`, { redirect: "manual" }).catch(() => null);
    await res?.arrayBuffer().catch(() => undefined);
  }
}
