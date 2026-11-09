#!/usr/bin/env sh
# Runs every test/*.sql file against auth_test as a superuser (SET ROLE auth_app needs it); each file wraps itself in BEGIN ... ROLLBACK and
# raises on failure. The schema must exist first (run `pnpm test:e2e` once, or `db:deploy` against auth_test).
# SQL_TEST_DATABASE_URL overrides the default (shared Compose Postgres, superuser).
set -eu

cd "$(dirname "$0")/.."
URL="${SQL_TEST_DATABASE_URL:-postgresql://postgres:postgres@127.0.0.1:5433/auth_test}"

for f in test/*.sql; do
  echo "== $f"
  psql "$URL" -v ON_ERROR_STOP=1 -q -f "$f"
done
