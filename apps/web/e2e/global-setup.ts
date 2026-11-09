import { MIGRATE_DATABASE_URL, FRONTEND_URL, assertBrowserDatabase } from "./env";

/**
 * Checks that the stack answers readiness through the web proxy and warms the Next dev compiler so the first test of each route does not pay for compilation.
 */
export default async function globalSetup() {
  assertBrowserDatabase(MIGRATE_DATABASE_URL);
  const ready = await fetch(`${FRONTEND_URL}/api/health/ready`).catch(() => null);
  if (!ready?.ok) throw new Error(`The stack is not ready at ${FRONTEND_URL}: run \`pnpm stack:e2e\` first.`);
  for (const path of ["/", "/sign-in", "/sign-up", "/onboarding", "/providers", "/providers/warm-up", "/dashboard", "/me/reservations"]) {
    const res = await fetch(`${FRONTEND_URL}${path}`, { redirect: "manual" }).catch(() => null);
    await res?.arrayBuffer().catch(() => undefined);
  }
}
