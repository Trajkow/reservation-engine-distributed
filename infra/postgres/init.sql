-- Runs once as the postgres superuser on first volume init.
-- Per service: <svc>_owner (migrations), <svc>_app (runtime, subject to RLS),
-- <svc>_db (dev/runtime) and <svc>_test (e2e). Dev passwords = role name.
-- Schemas and table grants are created by each service's migration.

DO $$
DECLARE
  svc text;
  db text;
BEGIN
  -- Roles first (must exist before CREATE DATABASE ... OWNER).
  FOREACH svc IN ARRAY ARRAY['auth', 'catalog', 'reservation', 'payment', 'notification'] LOOP
    EXECUTE format('CREATE ROLE %I LOGIN PASSWORD %L', svc || '_owner', svc || '_owner');
    EXECUTE format(
      'CREATE ROLE %I LOGIN PASSWORD %L NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE',
      svc || '_app', svc || '_app');
  END LOOP;
END
$$;

-- CREATE DATABASE cannot run inside a function/transaction block, so list explicitly.
CREATE DATABASE auth_db OWNER auth_owner;
CREATE DATABASE auth_test OWNER auth_owner;
CREATE DATABASE catalog_db OWNER catalog_owner;
CREATE DATABASE catalog_test OWNER catalog_owner;
CREATE DATABASE reservation_db OWNER reservation_owner;
CREATE DATABASE reservation_test OWNER reservation_owner;
CREATE DATABASE payment_db OWNER payment_owner;
CREATE DATABASE payment_test OWNER payment_owner;
CREATE DATABASE notification_db OWNER notification_owner;
CREATE DATABASE notification_test OWNER notification_owner;

REVOKE ALL ON DATABASE auth_db, auth_test FROM PUBLIC;
GRANT CONNECT ON DATABASE auth_db, auth_test TO auth_owner, auth_app;
REVOKE ALL ON DATABASE catalog_db, catalog_test FROM PUBLIC;
GRANT CONNECT ON DATABASE catalog_db, catalog_test TO catalog_owner, catalog_app;
REVOKE ALL ON DATABASE reservation_db, reservation_test FROM PUBLIC;
GRANT CONNECT ON DATABASE reservation_db, reservation_test TO reservation_owner, reservation_app;
REVOKE ALL ON DATABASE payment_db, payment_test FROM PUBLIC;
GRANT CONNECT ON DATABASE payment_db, payment_test TO payment_owner, payment_app;
REVOKE ALL ON DATABASE notification_db, notification_test FROM PUBLIC;
GRANT CONNECT ON DATABASE notification_db, notification_test TO notification_owner, notification_app;

-- Per database: btree_gist (catalog/reservation need it; harmless elsewhere), lock down public schema.
\connect auth_db
CREATE EXTENSION IF NOT EXISTS btree_gist;
REVOKE CREATE ON SCHEMA public FROM PUBLIC;
\connect auth_test
CREATE EXTENSION IF NOT EXISTS btree_gist;
REVOKE CREATE ON SCHEMA public FROM PUBLIC;
\connect catalog_db
CREATE EXTENSION IF NOT EXISTS btree_gist;
REVOKE CREATE ON SCHEMA public FROM PUBLIC;
\connect catalog_test
CREATE EXTENSION IF NOT EXISTS btree_gist;
REVOKE CREATE ON SCHEMA public FROM PUBLIC;
\connect reservation_db
CREATE EXTENSION IF NOT EXISTS btree_gist;
REVOKE CREATE ON SCHEMA public FROM PUBLIC;
\connect reservation_test
CREATE EXTENSION IF NOT EXISTS btree_gist;
REVOKE CREATE ON SCHEMA public FROM PUBLIC;
\connect payment_db
CREATE EXTENSION IF NOT EXISTS btree_gist;
REVOKE CREATE ON SCHEMA public FROM PUBLIC;
\connect payment_test
CREATE EXTENSION IF NOT EXISTS btree_gist;
REVOKE CREATE ON SCHEMA public FROM PUBLIC;
\connect notification_db
CREATE EXTENSION IF NOT EXISTS btree_gist;
REVOKE CREATE ON SCHEMA public FROM PUBLIC;
\connect notification_test
CREATE EXTENSION IF NOT EXISTS btree_gist;
REVOKE CREATE ON SCHEMA public FROM PUBLIC;
