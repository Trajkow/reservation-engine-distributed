// Drops and recreates `reservation_browser` and applies the backend migrations. Runs as the first part of the
// backend web server command (Playwright starts web servers before global setup, and the backend needs the database
// to exist). Run with `node e2e/prepare-db.ts` from frontend/.
import { execFileSync } from "node:child_process";
import { resolve } from "node:path";
import { ADMIN_DATABASE_URL, DB_NAME, MIGRATE_DATABASE_URL, assertBrowserDatabase } from "./env.ts";

assertBrowserDatabase(MIGRATE_DATABASE_URL);

function psql(url: string, sql: string) {
  execFileSync("psql", [url, "-v", "ON_ERROR_STOP=1", "-q", "-c", sql], { stdio: "inherit" });
}

psql(ADMIN_DATABASE_URL, `DROP DATABASE IF EXISTS ${DB_NAME} WITH (FORCE)`);
psql(ADMIN_DATABASE_URL, `CREATE DATABASE ${DB_NAME}`);

// Same migrations as production: the app role, RLS, triggers and functions all come from them.
execFileSync("npx", ["prisma", "migrate", "deploy", "--config", "prisma.config.ts"], {
  cwd: resolve(import.meta.dirname, "../../backend"),
  env: { ...process.env, MIGRATE_DATABASE_URL },
  stdio: "inherit",
});
console.log(`${DB_NAME} is ready`);
