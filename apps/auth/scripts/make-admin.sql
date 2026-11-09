-- Promote an existing account to Platform Admin. Run as the migration/owner role:
--   psql "$MIGRATE_DATABASE_URL" -v user_id=<auth.user id> -f scripts/make-admin.sql
-- The account must not already have a role (one role per account): the primary key of auth.account_role rejects it.
BEGIN;
INSERT INTO auth.account_role (user_id, role) VALUES (:'user_id', 'ADMIN');
INSERT INTO auth.admin (id) VALUES (:'user_id');
COMMIT;
