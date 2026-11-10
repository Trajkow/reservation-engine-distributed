-- D9a: payments talk to an external provider (MockPay now, Stripe later) through an adapter.
--  * payment gets the provider, the provider's checkout session and the bookkeeping of the checkout worker;
--  * provider_refund is the outbox for refunds: inserted in the same transaction as every REFUNDED ledger row, submitted
--    to the provider by a worker, confirmed by the provider's `refund.succeeded` webhook;
--  * lookup_provider_by_payment_ref now resolves the provider's session id (checkout_ref stays for old rows);
--  * SECURITY DEFINER functions let the (tenantless) workers claim due work across tenants.
-- Runs as payment_owner. Same RLS / grants rules as 0001_init.

-- ============================================================================
-- payment: provider columns
-- ============================================================================

ALTER TABLE "payment"."payment"
    ADD COLUMN "provider"            TEXT,
    ADD COLUMN "provider_session_id" TEXT,
    ADD COLUMN "checkout_url"        TEXT,
    ADD COLUMN "provider_payment_id" TEXT,
    ADD COLUMN "checkout_attempts"   INTEGER        NOT NULL DEFAULT 0,
    ADD COLUMN "checkout_next_at"    TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    ADD COLUMN "checkout_last_error" TEXT;

CREATE UNIQUE INDEX "payment_provider_session_id_key" ON "payment"."payment" ("provider_session_id");
-- the checkout worker's work list
CREATE INDEX "payment_checkout_due_idx" ON "payment"."payment" ("checkout_next_at")
    WHERE status = 'PENDING' AND provider_session_id IS NULL;

-- payment_app may set the checkout result and the provider's payment id; the attempt counters are only touched by
-- the SECURITY DEFINER claim function.
GRANT UPDATE ("provider", "provider_session_id", "checkout_url", "provider_payment_id", "checkout_last_error")
    ON "payment"."payment" TO payment_app;

-- ============================================================================
-- provider_refund (the refund outbox)
-- ============================================================================

CREATE TYPE "payment"."RefundStatus" AS ENUM ('PENDING', 'SUBMITTED', 'SUCCEEDED', 'FAILED');

CREATE TABLE "payment"."provider_refund"
(
    "id"                 TEXT                     NOT NULL,
    "provider_id"        TEXT                     NOT NULL,
    "payment_id"         TEXT                     NOT NULL,
    "amount"             DECIMAL(12, 2)           NOT NULL,
    "currency"           "payment"."Currency"     NOT NULL,
    "status"             "payment"."RefundStatus" NOT NULL DEFAULT 'PENDING',
    "provider_refund_id" TEXT,
    "attempts"           INTEGER                  NOT NULL DEFAULT 0,
    "next_attempt_at"    TIMESTAMPTZ(6)           NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "last_error"         TEXT,
    "created_at"         TIMESTAMPTZ(6)           NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at"         TIMESTAMPTZ(6)           NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "provider_refund_pkey" PRIMARY KEY ("id"),
    CONSTRAINT provider_refund_amount_check CHECK (amount >= 0),
    CONSTRAINT "provider_refund_provider_id_payment_id_fkey" FOREIGN KEY ("provider_id", "payment_id")
        REFERENCES "payment"."payment" ("provider_id", "id") ON DELETE NO ACTION ON UPDATE CASCADE
);

-- Refunds are always full, so a payment has at most one.
CREATE UNIQUE INDEX "provider_refund_payment_id_key" ON "payment"."provider_refund" ("payment_id");
CREATE UNIQUE INDEX "provider_refund_provider_refund_id_key" ON "payment"."provider_refund" ("provider_refund_id");
CREATE INDEX "provider_refund_due_idx" ON "payment"."provider_refund" ("next_attempt_at") WHERE status = 'PENDING';

ALTER TABLE "payment"."provider_refund" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "payment"."provider_refund" FORCE ROW LEVEL SECURITY;
CREATE POLICY provider_isolation ON "payment"."provider_refund"
    USING (provider_id = current_setting('app.provider_id', true))
    WITH CHECK (provider_id = current_setting('app.provider_id', true));

GRANT SELECT, INSERT ON "payment"."provider_refund" TO payment_app;
GRANT UPDATE ("status", "provider_refund_id", "last_error", "updated_at") ON "payment"."provider_refund" TO payment_app;

-- ============================================================================
-- OWNER POLICIES for the SECURITY DEFINER functions below (owner = payment_owner, subject to FORCE RLS).
-- They apply to payment_owner only; payment_app stays fully isolated by provider_isolation.
-- ============================================================================

CREATE POLICY owner_claim ON "payment"."payment" FOR UPDATE TO payment_owner USING (true) WITH CHECK (true);
CREATE POLICY owner_all ON "payment"."provider_refund" TO payment_owner USING (true) WITH CHECK (true);

-- ============================================================================
-- Webhook lookup: provider session id -> tenant
-- ============================================================================

CREATE OR REPLACE FUNCTION payment.lookup_provider_by_payment_ref(p_ref text)
    RETURNS text
    LANGUAGE sql
    SECURITY DEFINER
    SET search_path = payment, pg_temp
AS
$$
SELECT provider_id
FROM payment.payment
WHERE provider_session_id = p_ref;
$$;

-- ============================================================================
-- Workers: claim due work across tenants.
-- Each claim bumps the attempt counter and pushes next_at forward by min(max, base * 2^attempts) ms, which doubles as a
-- lease: another replica (or the next tick) does not pick the row up again until the lease ran out. The callers hold a
-- transaction-scoped advisory lock and the rows are taken FOR UPDATE SKIP LOCKED.
-- ============================================================================

CREATE OR REPLACE FUNCTION payment.claim_checkouts(p_provider text, p_limit integer, p_base_ms integer, p_max_ms integer)
    RETURNS TABLE
            (
                id             text,
                provider_id    text,
                reservation_id text,
                amount         text,
                currency       text,
                expires_at     timestamptz,
                attempts       integer
            )
    LANGUAGE sql
    SECURITY DEFINER
    SET search_path = payment, pg_temp
AS
$$
WITH due AS (SELECT p.id
             FROM payment.payment p
             WHERE p.status = 'PENDING'
               AND p.provider_session_id IS NULL
               AND (p.provider IS NULL OR p.provider = p_provider)
               AND p.checkout_next_at <= now()
             ORDER BY p.checkout_next_at, p.id
             LIMIT p_limit FOR UPDATE SKIP LOCKED)
UPDATE payment.payment p
SET checkout_attempts = p.checkout_attempts + 1,
    checkout_next_at  = now() + make_interval(
            secs => least(p_max_ms::double precision, p_base_ms * power(2, p.checkout_attempts)) / 1000.0)
FROM due
WHERE p.id = due.id
RETURNING p.id, p.provider_id, p.reservation_id, p.amount::text, p.currency::text, p.expires_at, p.checkout_attempts;
$$;

CREATE OR REPLACE FUNCTION payment.claim_refunds(p_provider text, p_limit integer, p_base_ms integer, p_max_ms integer)
    RETURNS TABLE
            (
                id                  text,
                provider_id         text,
                payment_id          text,
                amount              text,
                currency            text,
                provider_session_id text,
                provider_payment_id text,
                attempts            integer
            )
    LANGUAGE sql
    SECURITY DEFINER
    SET search_path = payment, pg_temp
AS
$$
WITH due AS (SELECT r.id
             FROM payment.provider_refund r
                      JOIN payment.payment p ON p.id = r.payment_id
             WHERE r.status = 'PENDING'
               AND (p.provider IS NULL OR p.provider = p_provider)
               AND r.next_attempt_at <= now()
             ORDER BY r.next_attempt_at, r.id
             LIMIT p_limit FOR UPDATE OF r SKIP LOCKED),
     upd AS (
         UPDATE payment.provider_refund r
             SET attempts = r.attempts + 1,
                 next_attempt_at = now() + make_interval(
                         secs => least(p_max_ms::double precision, p_base_ms * power(2, r.attempts)) / 1000.0),
                 updated_at = now()
             FROM due
             WHERE r.id = due.id
             RETURNING r.id, r.provider_id, r.payment_id, r.amount, r.currency, r.attempts)
SELECT u.id, u.provider_id, u.payment_id, u.amount::text, u.currency::text, p.provider_session_id, p.provider_payment_id,
       u.attempts
FROM upd u
         JOIN payment.payment p ON p.id = u.payment_id;
$$;

-- Backlog for GET /health (all tenants, counts only).
CREATE OR REPLACE FUNCTION payment.worker_backlog()
    RETURNS TABLE
            (
                pending_checkouts bigint,
                pending_refunds   bigint,
                submitted_refunds bigint
            )
    LANGUAGE sql
    SECURITY DEFINER
    SET search_path = payment, pg_temp
AS
$$
SELECT (SELECT count(*) FROM payment.payment WHERE status = 'PENDING' AND provider_session_id IS NULL),
       (SELECT count(*) FROM payment.provider_refund WHERE status = 'PENDING'),
       (SELECT count(*) FROM payment.provider_refund WHERE status = 'SUBMITTED');
$$;

REVOKE ALL ON FUNCTION payment.claim_checkouts(text, integer, integer, integer) FROM PUBLIC;
REVOKE ALL ON FUNCTION payment.claim_refunds(text, integer, integer, integer) FROM PUBLIC;
REVOKE ALL ON FUNCTION payment.worker_backlog() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION payment.claim_checkouts(text, integer, integer, integer) TO payment_app;
GRANT EXECUTE ON FUNCTION payment.claim_refunds(text, integer, integer, integer) TO payment_app;
GRANT EXECUTE ON FUNCTION payment.worker_backlog() TO payment_app;
