#!/usr/bin/env sh
# Runs every test/*.sql file against `catalog_test` (migrations applied first). Each file wraps itself in
# BEGIN ... ROLLBACK and raises on failure.
# - SQL_TEST_DATABASE_URL (superuser URL; the tests seed past RLS), default the shared Compose Postgres.
# - MIGRATE_DATABASE_URL (owner role), default catalog_owner on catalog_test.
set -eu

cd "$(dirname "$0")/.."

SQL_TEST_DATABASE_URL="${SQL_TEST_DATABASE_URL:-postgresql://postgres:postgres@127.0.0.1:5433/catalog_test}"
MIGRATE_DATABASE_URL="${MIGRATE_DATABASE_URL:-postgresql://catalog_owner:catalog_owner@127.0.0.1:5433/catalog_test}"
export MIGRATE_DATABASE_URL

pnpm run db:deploy >/dev/null

for f in test/*.sql; do
  echo "== $f"
  psql "$SQL_TEST_DATABASE_URL" -v ON_ERROR_STOP=1 -q -f "$f"
done
