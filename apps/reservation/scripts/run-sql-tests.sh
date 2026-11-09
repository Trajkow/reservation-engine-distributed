#!/usr/bin/env sh
# Runs every test/*.sql file against a freshly migrated reservation_test. Each file wraps itself in BEGIN ... ROLLBACK
# and raises on failure (RAISE EXCEPTION 'FAIL: ...').
# SQL_TEST_DATABASE_URL must be a SUPERUSER url: the tests seed rows past RLS and switch to reservation_app with
# SET ROLE. Default: the shared Compose Postgres (postgres/postgres on 127.0.0.1:5433), database reservation_test.
set -eu

cd "$(dirname "$0")/.."

URL="${SQL_TEST_DATABASE_URL:-postgresql://postgres:postgres@127.0.0.1:5433/reservation_test}"

node scripts/prepare-test-db.mjs

for f in test/*.sql; do
  echo "== $f"
  psql "$URL" -v ON_ERROR_STOP=1 -q -f "$f"
done
