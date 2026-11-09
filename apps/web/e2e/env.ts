// Shared constants for the browser tests. Everything runs on its own ports and its own database; the dev servers
// (3000/3001) and the dev database (reservation_db) are never used.
export const DB_NAME = "reservation_browser";
export const BACKEND_PORT = 3100;
export const FRONTEND_PORT = 3101;
export const BACKEND_URL = `http://localhost:${BACKEND_PORT}`;
export const FRONTEND_URL = `http://localhost:${FRONTEND_PORT}`;

/** Superuser connection to the Postgres server, without a database: `E2E_PG_URL`, default is the docker compose one. */
const SERVER = new URL(process.env.E2E_PG_URL ?? "postgresql://postgres:postgres@localhost:5432");

function urlFor(user: string, password: string, db: string): string {
  const u = new URL(SERVER.toString());
  u.username = user;
  u.password = password;
  u.pathname = `/${db}`;
  return u.toString();
}

/** Used to drop and create the database. */
export const ADMIN_DATABASE_URL = urlFor(decodeURIComponent(SERVER.username), decodeURIComponent(SERVER.password), "postgres");
/** Superuser on the browser database: migrations and test-only data manipulation (time shifts, sweeper functions). */
export const MIGRATE_DATABASE_URL = urlFor(decodeURIComponent(SERVER.username), decodeURIComponent(SERVER.password), DB_NAME);
/** What the backend runs as (non-superuser, subject to RLS). */
export const APP_DATABASE_URL = urlFor("reservation_app", "reservation_app", DB_NAME);

/** Refuses to touch any database other than the dedicated one. */
export function assertBrowserDatabase(url: string): void {
  const name = new URL(url).pathname.replace(/^\//, "");
  if (name !== DB_NAME) throw new Error(`Refusing to use database "${name}": browser tests only run against "${DB_NAME}".`);
}
