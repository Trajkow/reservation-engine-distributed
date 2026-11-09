-- payment service: squashed init migration.
-- Ported from the monolith's final state of the `payment` schema (tables, guard_ledger_immutability,
-- guard_payment_status, lookup_provider_by_payment_ref, RLS, grants), extended with CANCELLED, consumer_id,
-- fee_amount, expires_at, checkout_ref, webhook_event, reservation_closure and the service-kit outbox tables.
-- No foreign keys to reservation/provider/consumer: ids only.

CREATE SCHEMA IF NOT EXISTS "payment";
GRANT USAGE ON SCHEMA "payment" TO payment_app;

-- ============================================================================
-- ENUMS
-- ============================================================================

CREATE TYPE "payment"."PaymentStatus" AS ENUM ('PENDING', 'SUCCEEDED', 'FAILED', 'CANCELLED', 'REFUNDED');
CREATE TYPE "payment"."LedgerStatus" AS ENUM ('PENDING', 'SUCCEEDED', 'COMPLETED', 'FAILED', 'REFUNDED');
CREATE TYPE "payment"."Currency" AS ENUM ('EUR', 'MKD');
CREATE TYPE "payment"."ClosureStatus" AS ENUM ('EXPIRED', 'CANCELLED');

-- ============================================================================
-- TABLES
-- ============================================================================

CREATE TABLE "payment"."payment"
(
    "id"             TEXT                      NOT NULL,
    "provider_id"    TEXT                      NOT NULL,
    "reservation_id" TEXT                      NOT NULL,
    "consumer_id"    TEXT                      NOT NULL,
    "checkout_ref"   TEXT,
    "amount"         DECIMAL(12, 2)            NOT NULL,
    "fee_amount"     DECIMAL(12, 2)            NOT NULL DEFAULT 0,
    "currency"       "payment"."Currency"      NOT NULL,
    "status"         "payment"."PaymentStatus" NOT NULL DEFAULT 'PENDING',
    "expires_at"     TIMESTAMPTZ(6),
    "correlation_id" UUID                      NOT NULL,
    "created_at"     TIMESTAMPTZ(6)            NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at"     TIMESTAMPTZ(6)            NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "payment_pkey" PRIMARY KEY ("id"),
    CONSTRAINT payment_amount_non_negative_check CHECK (amount >= 0),
    CONSTRAINT payment_fee_amount_check CHECK (fee_amount >= 0 AND fee_amount <= amount)
);

CREATE UNIQUE INDEX "payment_reservation_id_key" ON "payment"."payment" ("reservation_id");
CREATE UNIQUE INDEX "payment_checkout_ref_key" ON "payment"."payment" ("checkout_ref");
CREATE UNIQUE INDEX "payment_provider_id_id_key" ON "payment"."payment" ("provider_id", "id");
CREATE INDEX "payment_provider_id_idx" ON "payment"."payment" ("provider_id");

CREATE TABLE "payment"."ledger"
(
    "id"             TEXT                      NOT NULL,
    "provider_id"    TEXT                      NOT NULL,
    "consumer_id"    TEXT                      NOT NULL,
    "payment_id"     TEXT                      NOT NULL,
    "reservation_id" TEXT                      NOT NULL,
    "amount"         DECIMAL(12, 2)            NOT NULL,
    "platform_fee"   DECIMAL(12, 2)            NOT NULL,
    "service_cost"   DECIMAL(12, 2)            NOT NULL,
    "currency"       "payment"."Currency"      NOT NULL,
    "status"         "payment"."LedgerStatus"  NOT NULL,
    "created_at"     TIMESTAMPTZ(6)            NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ledger_pkey" PRIMARY KEY ("id"),
    CONSTRAINT ledger_amount_non_negative_check CHECK (amount >= 0),
    CONSTRAINT ledger_platform_fee_non_negative_check CHECK (platform_fee >= 0),
    CONSTRAINT ledger_service_cost_non_negative_check CHECK (service_cost >= 0),
    -- service_cost = amount - platform_fee (docs/plan.md section 3)
    CONSTRAINT ledger_service_cost_sum_check CHECK (service_cost = amount - platform_fee),
    CONSTRAINT "ledger_provider_id_payment_id_fkey" FOREIGN KEY ("provider_id", "payment_id")
        REFERENCES "payment"."payment" ("provider_id", "id") ON DELETE NO ACTION ON UPDATE CASCADE
);

CREATE UNIQUE INDEX "ledger_provider_id_id_key" ON "payment"."ledger" ("provider_id", "id");
CREATE INDEX "ledger_provider_id_created_at_idx" ON "payment"."ledger" ("provider_id", "created_at");
CREATE INDEX "ledger_payment_id_idx" ON "payment"."ledger" ("payment_id");

-- Deduplicates provider webhooks (the provider's own event id). No tenant column that RLS needs: the webhook
-- arrives without a tenant.
CREATE TABLE "payment"."webhook_event"
(
    "event_id"    TEXT           NOT NULL,
    "ref"         TEXT           NOT NULL,
    "outcome"     TEXT           NOT NULL,
    "provider_id" TEXT,
    "received_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "webhook_event_pkey" PRIMARY KEY ("event_id")
);

-- reservation.expired / reservation.cancelled that arrived before reservation.held (out-of-order delivery).
CREATE TABLE "payment"."reservation_closure"
(
    "reservation_id" TEXT                       NOT NULL,
    "provider_id"    TEXT                       NOT NULL,
    "status"         "payment"."ClosureStatus"  NOT NULL,
    "closed_at"      TIMESTAMPTZ(6)             NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "reservation_closure_pkey" PRIMARY KEY ("reservation_id")
);

CREATE INDEX "reservation_closure_provider_id_idx" ON "payment"."reservation_closure" ("provider_id");

-- ============================================================================
-- TRIGGERS AND FUNCTIONS
-- ============================================================================

-- Ledger is append-only: corrections are new rows (kept verbatim from the monolith).
CREATE OR REPLACE FUNCTION payment.guard_ledger_immutability()
    RETURNS trigger
    LANGUAGE plpgsql AS
$$
BEGIN
    RAISE EXCEPTION 'Ledger entries are append-only: updates and deletes are prohibited'
        USING ERRCODE = 'check_violation';
END;
$$;

DROP TRIGGER IF EXISTS trg_guard_ledger_immutability ON "payment"."ledger";
CREATE TRIGGER trg_guard_ledger_immutability
    BEFORE UPDATE OR DELETE
    ON "payment"."ledger"
    FOR EACH ROW
EXECUTE FUNCTION payment.guard_ledger_immutability();

-- TRUNCATE bypasses row triggers; block it too.
CREATE TRIGGER trg_guard_ledger_no_truncate
    BEFORE TRUNCATE
    ON "payment"."ledger"
    FOR EACH STATEMENT
EXECUTE FUNCTION payment.guard_ledger_immutability();

-- PENDING -> SUCCEEDED | FAILED | CANCELLED, SUCCEEDED -> REFUNDED; everything else rejected.
CREATE OR REPLACE FUNCTION payment.guard_payment_status()
    RETURNS trigger
    LANGUAGE plpgsql AS
$$
BEGIN
    IF NEW.status = OLD.status THEN
        RETURN NEW;
    END IF;

    IF OLD.status = 'PENDING' THEN
        IF NEW.status NOT IN ('SUCCEEDED', 'FAILED', 'CANCELLED') THEN
            RAISE EXCEPTION 'Invalid payment status transition: PENDING -> %. Allowed: SUCCEEDED, FAILED, CANCELLED', NEW.status
                USING ERRCODE = 'check_violation';
        END IF;
    ELSIF OLD.status = 'SUCCEEDED' THEN
        IF NEW.status NOT IN ('REFUNDED') THEN
            RAISE EXCEPTION 'Invalid payment status transition: SUCCEEDED -> %. Allowed: REFUNDED', NEW.status
                USING ERRCODE = 'check_violation';
        END IF;
    ELSIF OLD.status IN ('FAILED', 'CANCELLED', 'REFUNDED') THEN
        RAISE EXCEPTION 'Payment in terminal status % cannot be modified', OLD.status
            USING ERRCODE = 'check_violation';
    END IF;

    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_guard_payment_status ON "payment"."payment";
CREATE TRIGGER trg_guard_payment_status
    BEFORE UPDATE
    ON "payment"."payment"
    FOR EACH ROW
EXECUTE FUNCTION payment.guard_payment_status();

-- Webhook lookup path for RLS: the webhook carries no tenant, only the checkout ref.
CREATE OR REPLACE FUNCTION payment.lookup_provider_by_payment_ref(p_ref text)
    RETURNS text
    LANGUAGE sql
    SECURITY DEFINER
    SET search_path = payment, pg_temp
AS
$$
SELECT provider_id
FROM payment.payment
WHERE checkout_ref = p_ref;
$$;

-- ============================================================================
-- ROW LEVEL SECURITY
-- ============================================================================

ALTER TABLE "payment"."payment" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "payment"."payment" FORCE ROW LEVEL SECURITY;
CREATE POLICY provider_isolation ON "payment"."payment"
    USING (provider_id = current_setting('app.provider_id', true))
    WITH CHECK (provider_id = current_setting('app.provider_id', true));

ALTER TABLE "payment"."ledger" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "payment"."ledger" FORCE ROW LEVEL SECURITY;
CREATE POLICY provider_isolation ON "payment"."ledger"
    USING (provider_id = current_setting('app.provider_id', true))
    WITH CHECK (provider_id = current_setting('app.provider_id', true));

ALTER TABLE "payment"."reservation_closure" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "payment"."reservation_closure" FORCE ROW LEVEL SECURITY;
CREATE POLICY provider_isolation ON "payment"."reservation_closure"
    USING (provider_id = current_setting('app.provider_id', true))
    WITH CHECK (provider_id = current_setting('app.provider_id', true));

-- FORCE ROW LEVEL SECURITY also binds the table owner. The SECURITY DEFINER lookup function runs as the owner
-- (payment_owner here; the monolith's owner was a superuser, which bypasses RLS), so it needs its own narrow
-- policy: SELECT only, for the owner role only. payment_app stays fully isolated by provider_isolation.
CREATE POLICY owner_lookup ON "payment"."payment" FOR SELECT TO payment_owner USING (true);

-- ============================================================================
-- GRANTS (payment_app)
-- ============================================================================

-- payment: SELECT, INSERT; UPDATE only on the columns that change; no DELETE.
GRANT SELECT, INSERT ON "payment"."payment" TO payment_app;
GRANT UPDATE (status, updated_at) ON "payment"."payment" TO payment_app;
-- ledger: SELECT, INSERT only (the trigger blocks UPDATE/DELETE as well).
GRANT SELECT, INSERT ON "payment"."ledger" TO payment_app;
GRANT SELECT, INSERT ON "payment"."webhook_event" TO payment_app;
GRANT SELECT, INSERT ON "payment"."reservation_closure" TO payment_app;

REVOKE ALL ON FUNCTION payment.lookup_provider_by_payment_ref(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION payment.lookup_provider_by_payment_ref(text) TO payment_app;

-- ============================================================================
-- service-kit: outbox + processed_message
-- ============================================================================
-- service-kit: transactional outbox + idempotent-consumer tables.
-- Paste into the service's init migration (runs as the <svc>_owner role), replacing:
--   payment    the service's Postgres schema (auth, catalog, reservation, payment, notification)
--   payment_app  the runtime role (auth_app, catalog_app, ...)
-- `outboxSql({schema, appRole})` from '@rd/service-kit' returns this text with the placeholders filled in.
-- Neither table has RLS: they hold no tenant-readable business data and are written by the relay/consumer without a
-- tenant context.

CREATE TABLE "payment".outbox (
  id           uuid PRIMARY KEY,                 -- = event id (envelope.id)
  routing_key  text        NOT NULL,             -- = event type
  payload      jsonb       NOT NULL,             -- the full event envelope
  created_at   timestamptz NOT NULL DEFAULT now(),
  published_at timestamptz,
  attempts     integer     NOT NULL DEFAULT 0,
  last_error   text
);

CREATE INDEX outbox_unpublished_idx ON "payment".outbox (created_at, id) WHERE published_at IS NULL;
CREATE INDEX outbox_published_idx ON "payment".outbox (published_at) WHERE published_at IS NOT NULL;

CREATE TABLE "payment".processed_message (
  message_id   uuid PRIMARY KEY,
  type         text        NOT NULL,
  processed_at timestamptz NOT NULL DEFAULT now()
);

GRANT SELECT, INSERT, UPDATE, DELETE ON "payment".outbox TO "payment_app";
GRANT SELECT, INSERT, DELETE ON "payment".processed_message TO "payment_app";
