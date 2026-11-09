#!/usr/bin/env sh
# Runs every test/*.sql file; each one wraps itself in BEGIN ... ROLLBACK and raises on failure.
# Needs a superuser connection (the tests seed past RLS and then SET ROLE payment_app) to a database whose `payment`
# schema is migrated: by default the shared Compose Postgres, database `payment_test` (the e2e suite recreates it).
set -eu

cd "$(dirname "$0")/.."

URL="${SQL_TEST_DATABASE_URL:-postgresql://postgres:postgres@127.0.0.1:5433/payment_test}"
OWNER_URL="${MIGRATE_DATABASE_URL:-postgresql://payment_owner:payment_owner@127.0.0.1:5433/payment_test}"

# Idempotent: applies 0001_init only when the schema is missing.
MIGRATE_DATABASE_URL="$OWNER_URL" pnpm exec prisma migrate deploy --config prisma.config.ts >/dev/null

for f in test/*.sql; do
  echo "== $f"
  psql "$URL" -v ON_ERROR_STOP=1 -q -f "$f"
done
