# Postgres

One Postgres 16 instance, host port **5433** (5432 is often taken locally), superuser `postgres`/`postgres`.

- Per service `svc` in `auth, catalog, reservation, payment, notification`: databases `svc_db` (dev) and `svc_test` (e2e).
- `svc_owner` (LOGIN, owns the DBs) runs migrations: `MIGRATE_DATABASE_URL`. No `CREATEDB`; tests reset by dropping and recreating the schema.
- `svc_app` (LOGIN, NOSUPERUSER, NOBYPASSRLS) is the runtime role: `DATABASE_URL`. RLS applies to it.
- Dev passwords equal the role name. Each role can connect only to its own service's databases (`PUBLIC` connect is revoked).
- Schemas, tables and grants come from each service's migration; `init.sql` only runs on first volume init.

Reset (humans only, destroys all data):
`docker compose -f infra/docker-compose.yml down` then `docker volume rm rd_pgdata`.
