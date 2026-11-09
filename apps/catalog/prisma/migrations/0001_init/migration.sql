-- catalog service: squashed init migration (final state of the monolith's provider/service/fee/schedule/exception
-- tables, renamed schema reservation -> catalog), plus the outbox tables of @rd/service-kit.

CREATE SCHEMA IF NOT EXISTS catalog;
GRANT USAGE ON SCHEMA catalog TO catalog_app;

-- ============================================================================
-- ENUMS
-- ============================================================================
CREATE TYPE "catalog"."ServicePaymentMode" AS ENUM ('FREE', 'PAY_UPFRONT', 'PAY_ON_SITE');
CREATE TYPE "catalog"."Currency" AS ENUM ('EUR', 'MKD');

-- ============================================================================
-- TABLES
-- ============================================================================

-- provider.id = the auth user id; no FK (the user lives in the auth service's database).
-- Not RLS-protected (same as the monolith): the public directory and slug lookups read it across providers.
CREATE TABLE "catalog"."provider"
(
    "id"                           TEXT         NOT NULL,
    "display_name"                 TEXT         NOT NULL,
    "slug"                         TEXT         NOT NULL,
    "bio"                          TEXT,
    "time_zone"                    TEXT         NOT NULL DEFAULT 'UTC',
    "cancellation_cutoff_minutes"  INTEGER      NOT NULL DEFAULT 0,
    "min_notice_minutes"           INTEGER      NOT NULL DEFAULT 0,
    "max_advance_days"             INTEGER      NOT NULL DEFAULT 90,
    "pending_hold_minutes"         INTEGER      NOT NULL DEFAULT 15,
    "auto_confirm"                 BOOLEAN      NOT NULL DEFAULT true,
    "created_at"                   TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at"                   TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "provider_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "catalog"."service"
(
    "id"             TEXT                          NOT NULL,
    "provider_id"    TEXT                          NOT NULL,
    "title"          TEXT                          NOT NULL,
    "price"          DECIMAL(12, 2)                NOT NULL,
    "currency"       "catalog"."Currency"          NOT NULL DEFAULT 'EUR',
    "duration"       INTEGER                       NOT NULL,
    "buffer_minutes" INTEGER                       NOT NULL DEFAULT 0,
    "payment_mode"   "catalog"."ServicePaymentMode" NOT NULL DEFAULT 'FREE',
    "archived_at"    TIMESTAMPTZ,
    "created_at"     TIMESTAMP(3)                  NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at"     TIMESTAMP(3)                  NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "service_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "catalog"."fee"
(
    "id"          TEXT           NOT NULL,
    "provider_id" TEXT           NOT NULL,
    "amount"      DECIMAL(12, 2) NOT NULL DEFAULT 0,
    "description" TEXT           NOT NULL,
    "created_at"  TIMESTAMP(3)   NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at"  TIMESTAMP(3)   NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "fee_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "catalog"."provider_schedule"
(
    "id"          TEXT         NOT NULL,
    "provider_id" TEXT         NOT NULL,
    "day_of_week" INTEGER      NOT NULL,
    "start_time"  TIME         NOT NULL,
    "end_time"    TIME         NOT NULL,
    "created_at"  TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at"  TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "provider_schedule_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "catalog"."provider_exception"
(
    "id"          TEXT         NOT NULL,
    "provider_id" TEXT         NOT NULL,
    "start_time"  TIMESTAMPTZ  NOT NULL,
    "end_time"    TIMESTAMPTZ  NOT NULL,
    "reason"      TEXT,
    "created_at"  TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at"  TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "provider_exception_pkey" PRIMARY KEY ("id")
);

-- ============================================================================
-- INDEXES
-- ============================================================================
CREATE UNIQUE INDEX "provider_slug_key" ON "catalog"."provider" ("slug");

CREATE INDEX "service_provider_id_idx" ON "catalog"."service" ("provider_id");
CREATE UNIQUE INDEX "service_provider_id_id_key" ON "catalog"."service" ("provider_id", "id");

CREATE INDEX "fee_provider_id_idx" ON "catalog"."fee" ("provider_id");
CREATE UNIQUE INDEX "fee_provider_id_id_key" ON "catalog"."fee" ("provider_id", "id");

CREATE INDEX "provider_schedule_provider_id_idx" ON "catalog"."provider_schedule" ("provider_id");
CREATE UNIQUE INDEX "provider_schedule_provider_id_id_key" ON "catalog"."provider_schedule" ("provider_id", "id");

CREATE INDEX "provider_exception_provider_id_idx" ON "catalog"."provider_exception" ("provider_id");
CREATE UNIQUE INDEX "provider_exception_provider_id_id_key" ON "catalog"."provider_exception" ("provider_id", "id");

-- ============================================================================
-- FOREIGN KEYS
-- ============================================================================
ALTER TABLE "catalog"."service"
    ADD CONSTRAINT "service_provider_id_fkey" FOREIGN KEY ("provider_id") REFERENCES "catalog"."provider" ("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "catalog"."fee"
    ADD CONSTRAINT "fee_provider_id_fkey" FOREIGN KEY ("provider_id") REFERENCES "catalog"."provider" ("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "catalog"."provider_schedule"
    ADD CONSTRAINT "provider_schedule_provider_id_fkey" FOREIGN KEY ("provider_id") REFERENCES "catalog"."provider" ("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "catalog"."provider_exception"
    ADD CONSTRAINT "provider_exception_provider_id_fkey" FOREIGN KEY ("provider_id") REFERENCES "catalog"."provider" ("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- ============================================================================
-- CHECK CONSTRAINTS
-- ============================================================================
ALTER TABLE "catalog"."provider"
    ADD CONSTRAINT provider_cancellation_cutoff_minutes_check CHECK (cancellation_cutoff_minutes >= 0),
    ADD CONSTRAINT provider_min_notice_minutes_check CHECK (min_notice_minutes >= 0),
    ADD CONSTRAINT provider_max_advance_days_check CHECK (max_advance_days > 0),
    ADD CONSTRAINT provider_pending_hold_minutes_check CHECK (pending_hold_minutes > 0);

ALTER TABLE "catalog"."service"
    ADD CONSTRAINT service_price_non_negative_check CHECK (price >= 0),
    ADD CONSTRAINT service_duration_positive_check CHECK (duration > 0),
    ADD CONSTRAINT service_buffer_minutes_non_negative_check CHECK (buffer_minutes >= 0);

ALTER TABLE "catalog"."fee"
    ADD CONSTRAINT fee_amount_non_negative_check CHECK (amount >= 0);

ALTER TABLE "catalog"."provider_schedule"
    ADD CONSTRAINT provider_schedule_day_of_week_check CHECK (day_of_week >= 0 AND day_of_week <= 6),
    ADD CONSTRAINT provider_schedule_start_before_end_check CHECK (start_time < end_time);

ALTER TABLE "catalog"."provider_exception"
    ADD CONSTRAINT provider_exception_start_before_end_check CHECK (start_time < end_time);

-- ============================================================================
-- TRIGGERS
-- ============================================================================

-- Validate time_zone against the IANA names known to Postgres
CREATE OR REPLACE FUNCTION catalog.guard_provider_time_zone()
    RETURNS trigger
    LANGUAGE plpgsql AS
$$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_timezone_names WHERE name = NEW.time_zone) THEN
        RAISE EXCEPTION 'Invalid time zone: %', NEW.time_zone
            USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_guard_provider_time_zone ON "catalog"."provider";
CREATE TRIGGER trg_guard_provider_time_zone
    BEFORE INSERT OR UPDATE OF time_zone
    ON "catalog"."provider"
    FOR EACH ROW
EXECUTE FUNCTION catalog.guard_provider_time_zone();

-- ============================================================================
-- ROW LEVEL SECURITY (tenant tables; see TenantTx / docs/rls.md in the monolith)
-- ============================================================================
ALTER TABLE "catalog"."service" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "catalog"."service" FORCE ROW LEVEL SECURITY;
CREATE POLICY provider_isolation ON "catalog"."service"
    USING (provider_id = current_setting('app.provider_id', true))
    WITH CHECK (provider_id = current_setting('app.provider_id', true));

ALTER TABLE "catalog"."fee" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "catalog"."fee" FORCE ROW LEVEL SECURITY;
CREATE POLICY provider_isolation ON "catalog"."fee"
    USING (provider_id = current_setting('app.provider_id', true))
    WITH CHECK (provider_id = current_setting('app.provider_id', true));

ALTER TABLE "catalog"."provider_schedule" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "catalog"."provider_schedule" FORCE ROW LEVEL SECURITY;
CREATE POLICY provider_isolation ON "catalog"."provider_schedule"
    USING (provider_id = current_setting('app.provider_id', true))
    WITH CHECK (provider_id = current_setting('app.provider_id', true));

ALTER TABLE "catalog"."provider_exception" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "catalog"."provider_exception" FORCE ROW LEVEL SECURITY;
CREATE POLICY provider_isolation ON "catalog"."provider_exception"
    USING (provider_id = current_setting('app.provider_id', true))
    WITH CHECK (provider_id = current_setting('app.provider_id', true));

-- ============================================================================
-- GRANTS (runtime role catalog_app: CRUD on the domain tables, no DDL, no TRUNCATE)
-- ============================================================================
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA catalog TO catalog_app;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA catalog TO catalog_app;
ALTER DEFAULT PRIVILEGES IN SCHEMA catalog GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO catalog_app;
ALTER DEFAULT PRIVILEGES IN SCHEMA catalog GRANT USAGE, SELECT ON SEQUENCES TO catalog_app;

-- ============================================================================
-- OUTBOX (generated by outboxSql({schema: 'catalog', appRole: 'catalog_app'}) from @rd/service-kit)
-- ============================================================================
-- service-kit: transactional outbox + idempotent-consumer tables.
-- Paste into the service's init migration (runs as the <svc>_owner role), replacing:
--   catalog    the service's Postgres schema (auth, catalog, reservation, payment, notification)
--   catalog_app  the runtime role (auth_app, catalog_app, ...)
-- `outboxSql({schema, appRole})` from '@rd/service-kit' returns this text with the placeholders filled in.
-- Neither table has RLS: they hold no tenant-readable business data and are written by the relay/consumer without a
-- tenant context.

CREATE TABLE "catalog".outbox (
  id           uuid PRIMARY KEY,                 -- = event id (envelope.id)
  routing_key  text        NOT NULL,             -- = event type
  payload      jsonb       NOT NULL,             -- the full event envelope
  created_at   timestamptz NOT NULL DEFAULT now(),
  published_at timestamptz,
  attempts     integer     NOT NULL DEFAULT 0,
  last_error   text
);

CREATE INDEX outbox_unpublished_idx ON "catalog".outbox (created_at, id) WHERE published_at IS NULL;
CREATE INDEX outbox_published_idx ON "catalog".outbox (published_at) WHERE published_at IS NOT NULL;

CREATE TABLE "catalog".processed_message (
  message_id   uuid PRIMARY KEY,
  type         text        NOT NULL,
  processed_at timestamptz NOT NULL DEFAULT now()
);

GRANT SELECT, INSERT, UPDATE, DELETE ON "catalog".outbox TO "catalog_app";
GRANT SELECT, INSERT, DELETE ON "catalog".processed_message TO "catalog_app";

