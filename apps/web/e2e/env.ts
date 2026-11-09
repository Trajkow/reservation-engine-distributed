// Shared constants for the browser tests. They run against the Compose stack (`pnpm stack:e2e`): the web app on
// :3001 talks to the gateway and the five services. Accounts are created through the API with unique emails and
// slugs, so the data of earlier runs does not matter. The only direct database access is the superuser connection
// below, used for time shifts and for running the sweeper functions (see helpers/db.ts).
export const DB_NAME = "reservation_db";
export const FRONTEND_URL = process.env.E2E_BASE_URL ?? "http://localhost:3001";

/** Superuser connection to the Compose Postgres (host port 5433), on the reservation service's database. */
export const MIGRATE_DATABASE_URL = process.env.E2E_PG_URL ?? `postgresql://postgres:postgres@127.0.0.1:5433/${DB_NAME}`;

/** Refuses to touch any database other than the reservation service's one. */
export function assertBrowserDatabase(url: string): void {
  const name = new URL(url).pathname.replace(/^\//, "");
  if (name !== DB_NAME) throw new Error(`Refusing to use database "${name}": browser tests only touch "${DB_NAME}".`);
}
