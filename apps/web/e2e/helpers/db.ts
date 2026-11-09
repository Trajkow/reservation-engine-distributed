import { execFileSync } from "node:child_process";
import { MIGRATE_DATABASE_URL, assertBrowserDatabase } from "../env";

assertBrowserDatabase(MIGRATE_DATABASE_URL);

/**
 * Test-only database manipulation as the superuser (bypasses RLS): shifting a reservation into the past, running the
 * sweeper functions. Uses psql, never an API route. Returns the first column of each row.
 */
export function sql(statement: string): string[] {
  const out = execFileSync("psql", [MIGRATE_DATABASE_URL, "-v", "ON_ERROR_STOP=1", "-At", "-q", "-c", statement], {
    encoding: "utf8",
  });
  return out
    .split("\n")
    .map((l) => l.split("|")[0].trim())
    .filter(Boolean);
}

/** Moves a reservation's window (the guard only freezes windows that have already started, so a future one can move). */
export function shiftReservation(id: string, startOffset: string, endOffset: string): void {
  sql(
    `UPDATE reservation.reservation
     SET booking_window = tstzrange(now() + interval '${startOffset}', now() + interval '${endOffset}', '[)')
     WHERE id = '${id.replace(/[^0-9a-f-]/gi, "")}' RETURNING id`,
  );
}

/** What the sweeper cron does, on demand: expire due holds and complete finished reservations. */
export function runSweeper(): void {
  sql("SELECT reservation.expire_due_holds()");
  sql("SELECT reservation.complete_finished_reservations()");
}
