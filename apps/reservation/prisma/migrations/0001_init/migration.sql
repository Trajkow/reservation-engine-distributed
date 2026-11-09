-- reservation service: squashed init migration.
-- Final state of the monolith's reservation-schema tables, functions, triggers, exclusion constraint, RLS and grants
-- (7 monolith migrations), minus everything that belongs to other services (provider, consumer, service, fee,
-- schedule, auth, payment), plus the booking snapshots and the service-kit outbox/processed_message tables.
-- Runs as reservation_owner (not a superuser): see "OWNER POLICIES" for why the SECURITY DEFINER functions still work
-- with FORCE ROW LEVEL SECURITY.

CREATE SCHEMA IF NOT EXISTS reservation;
GRANT USAGE ON SCHEMA reservation TO reservation_app;

CREATE EXTENSION IF NOT EXISTS btree_gist;

-- ============================================================================
-- ENUMS
-- ============================================================================

CREATE TYPE "reservation"."ReservationStatus" AS ENUM ('PENDING', 'CONFIRMED', 'CANCELLED', 'COMPLETED', 'NO_SHOW', 'EXPIRED');
CREATE TYPE "reservation"."Currency" AS ENUM ('EUR', 'MKD');
-- Snapshot of the catalog's service payment mode. On a reservation: PAY_UPFRONT if any booked service is, else
-- PAY_ON_SITE if any is, else FREE.
CREATE TYPE "reservation"."PaymentMode" AS ENUM ('FREE', 'PAY_ON_SITE', 'PAY_UPFRONT');
CREATE TYPE "reservation"."IdempotencyOperation" AS ENUM ('CREATE_RESERVATION', 'CANCEL_RESERVATION');

-- ============================================================================
-- TABLES (no foreign keys to provider / consumer / service / fee: those live in other services' databases)
-- ============================================================================

CREATE TABLE "reservation"."reservation"
(
    "id"             TEXT                              NOT NULL,
    "provider_id"    TEXT                              NOT NULL,
    "consumer_id"    TEXT                              NOT NULL,
    "booking_window" tstzrange                         NOT NULL,
    "buffer_minutes" INTEGER                           NOT NULL DEFAULT 0,
    "price"          DECIMAL(12, 2)                    NOT NULL,
    "currency"       "reservation"."Currency"          NOT NULL DEFAULT 'EUR',
    "status"         "reservation"."ReservationStatus" NOT NULL DEFAULT 'PENDING',
    "expires_at"     TIMESTAMPTZ,
    -- snapshots written at booking (catalog data is copied, never joined)
    "provider_slug"  TEXT                              NOT NULL,
    "provider_name"  TEXT                              NOT NULL,
    "payment_mode"   "reservation"."PaymentMode"       NOT NULL DEFAULT 'FREE',
    "fee_id"         TEXT,
    "fee_amount"     DECIMAL(12, 2)                    NOT NULL DEFAULT 0,
    "created_at"     TIMESTAMP(3)                      NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at"     TIMESTAMP(3)                      NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "reservation_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "reservation"."reservation_service"
(
    "id"             TEXT           NOT NULL,
    "provider_id"    TEXT           NOT NULL,
    "reservation_id" TEXT           NOT NULL,
    "service_id"     TEXT           NOT NULL,
    -- snapshot of the catalog service at booking
    "title"          TEXT           NOT NULL,
    "duration"       INTEGER        NOT NULL,
    "buffer_minutes" INTEGER        NOT NULL DEFAULT 0,
    "price"          DECIMAL(12, 2) NOT NULL,
    "currency"       "reservation"."Currency" NOT NULL DEFAULT 'EUR',
    "created_at"     TIMESTAMP(3)   NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at"     TIMESTAMP(3)   NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "reservation_service_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "reservation"."rating"
(
    "id"             TEXT         NOT NULL,
    "provider_id"    TEXT         NOT NULL,
    "reservation_id" TEXT         NOT NULL,
    "score"          INTEGER      NOT NULL,
    "comment"        TEXT,
    "created_at"     TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at"     TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "rating_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "reservation"."idempotency_key"
(
    "id"              TEXT                                 NOT NULL,
    "provider_id"     TEXT                                 NOT NULL,
    "actor_user_id"   TEXT                                 NOT NULL,
    "operation"       "reservation"."IdempotencyOperation" NOT NULL,
    "key"             TEXT                                 NOT NULL,
    "request_hash"    TEXT                                 NOT NULL,
    "reservation_id"  TEXT,
    "response_status" INTEGER,
    "response_body"   JSONB,
    "created_at"      TIMESTAMP(3)                         NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "idempotency_key_pkey" PRIMARY KEY ("id")
);

-- ============================================================================
-- INDEXES
-- ============================================================================

CREATE INDEX "reservation_provider_id_idx" ON "reservation"."reservation" ("provider_id");
CREATE INDEX "reservation_consumer_id_idx" ON "reservation"."reservation" ("consumer_id");
CREATE UNIQUE INDEX "reservation_provider_id_id_key" ON "reservation"."reservation" ("provider_id", "id");

CREATE INDEX "reservation_service_provider_id_idx" ON "reservation"."reservation_service" ("provider_id");
CREATE UNIQUE INDEX "reservation_service_reservation_id_service_id_key" ON "reservation"."reservation_service" ("reservation_id", "service_id");
CREATE UNIQUE INDEX "reservation_service_provider_id_id_key" ON "reservation"."reservation_service" ("provider_id", "id");

CREATE UNIQUE INDEX "rating_reservation_id_key" ON "reservation"."rating" ("reservation_id");
CREATE INDEX "rating_provider_id_idx" ON "reservation"."rating" ("provider_id");
CREATE UNIQUE INDEX "rating_provider_id_id_key" ON "reservation"."rating" ("provider_id", "id");
CREATE UNIQUE INDEX "rating_provider_id_reservation_id_key" ON "reservation"."rating" ("provider_id", "reservation_id");

CREATE INDEX "idempotency_key_provider_id_idx" ON "reservation"."idempotency_key" ("provider_id");
CREATE UNIQUE INDEX "idempotency_key_provider_id_actor_user_id_operation_key_key"
    ON "reservation"."idempotency_key" ("provider_id", "actor_user_id", "operation", "key");

-- ============================================================================
-- FOREIGN KEYS (inside this database only)
-- ============================================================================

ALTER TABLE "reservation"."reservation_service"
    ADD CONSTRAINT "reservation_service_provider_id_reservation_id_fkey" FOREIGN KEY ("provider_id", "reservation_id") REFERENCES "reservation"."reservation" ("provider_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "reservation"."rating"
    ADD CONSTRAINT "rating_provider_id_reservation_id_fkey" FOREIGN KEY ("provider_id", "reservation_id") REFERENCES "reservation"."reservation" ("provider_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "reservation"."idempotency_key"
    ADD CONSTRAINT "idempotency_key_provider_id_reservation_id_fkey" FOREIGN KEY ("provider_id", "reservation_id") REFERENCES "reservation"."reservation" ("provider_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- ============================================================================
-- CONSTRAINTS
-- ============================================================================

-- Block double-booking: no two PENDING/CONFIRMED reservations of one provider may overlap (buffer included).
ALTER TABLE "reservation"."reservation"
    ADD CONSTRAINT no_overlapping_bookings EXCLUDE USING gist (provider_id WITH =, booking_window WITH &&) WHERE (status IN ('PENDING', 'CONFIRMED'));

ALTER TABLE "reservation"."rating"
    ADD CONSTRAINT rating_score_check CHECK (score >= 1 AND score <= 5);

-- Canonical half-open interval [start, end)
ALTER TABLE "reservation"."reservation"
    ADD CONSTRAINT reservation_booking_window_valid_bounds_check
        CHECK (
            NOT isempty(booking_window)
                AND NOT lower_inf(booking_window)
                AND NOT upper_inf(booking_window)
                AND lower_inc(booking_window)
                AND NOT upper_inc(booking_window)
            );

ALTER TABLE "reservation"."reservation"
    ADD CONSTRAINT reservation_consumer_different_from_provider_check
        CHECK (consumer_id <> provider_id);

ALTER TABLE "reservation"."reservation"
    ADD CONSTRAINT reservation_price_non_negative_check CHECK (price >= 0),
    ADD CONSTRAINT reservation_buffer_minutes_non_negative_check CHECK (buffer_minutes >= 0),
    ADD CONSTRAINT reservation_fee_amount_non_negative_check CHECK (fee_amount >= 0);

ALTER TABLE "reservation"."reservation_service"
    ADD CONSTRAINT reservation_service_price_non_negative_check CHECK (price >= 0),
    ADD CONSTRAINT reservation_service_duration_positive_check CHECK (duration > 0),
    ADD CONSTRAINT reservation_service_buffer_minutes_non_negative_check CHECK (buffer_minutes >= 0);

-- ============================================================================
-- TRIGGERS
-- ============================================================================

-- Once lower(booking_window) <= now(), the booked window and everything the money depends on is frozen.
-- Status changes are allowed (and checked by guard_reservation_mutation).
-- Extended from the monolith: payment_mode and fee_amount are frozen too.
CREATE OR REPLACE FUNCTION reservation.guard_booking_window()
    RETURNS trigger
    LANGUAGE plpgsql AS
$$
BEGIN
    IF lower(OLD.booking_window) <= now() THEN
        IF NEW.booking_window IS DISTINCT FROM OLD.booking_window OR
           NEW.buffer_minutes IS DISTINCT FROM OLD.buffer_minutes OR
           NEW.price IS DISTINCT FROM OLD.price OR
           NEW.currency IS DISTINCT FROM OLD.currency OR
           NEW.fee_amount IS DISTINCT FROM OLD.fee_amount OR
           NEW.payment_mode IS DISTINCT FROM OLD.payment_mode OR
           NEW.provider_id IS DISTINCT FROM OLD.provider_id OR
           NEW.consumer_id IS DISTINCT FROM OLD.consumer_id THEN
            RAISE EXCEPTION 'Cannot change booking_window, buffer_minutes, price, currency, fee_amount, payment_mode, provider_id, or consumer_id after the booking window has started'
                USING ERRCODE = 'check_violation';
        END IF;
    END IF;
    RETURN NEW;
END;
$$;

CREATE TRIGGER trg_guard_booking_window
    BEFORE UPDATE
    ON "reservation"."reservation"
    FOR EACH ROW
EXECUTE FUNCTION reservation.guard_booking_window();

-- Status state machine.
-- Terminal: COMPLETED, CANCELLED, EXPIRED, NO_SHOW
-- PENDING -> CONFIRMED | CANCELLED | EXPIRED (EXPIRED only once expires_at <= now())
-- CONFIRMED -> COMPLETED | NO_SHOW | CANCELLED (COMPLETED/NO_SHOW only after the window starts)
CREATE OR REPLACE FUNCTION reservation.guard_reservation_mutation()
    RETURNS trigger
    LANGUAGE plpgsql AS
$$
BEGIN
    -- 1. Reject ALL mutations on terminal rows (no early exit before this)
    IF OLD.status IN ('COMPLETED', 'CANCELLED', 'EXPIRED', 'NO_SHOW') THEN
        RAISE EXCEPTION 'Cannot mutate a reservation in terminal status: %', OLD.status
            USING ERRCODE = 'check_violation';
    END IF;

    -- 2. Non-terminal rows with no status change: allow (guard_booking_window handles structural guards)
    IF NEW.status = OLD.status THEN
        RETURN NEW;
    END IF;

    -- 3. Validate state transitions
    IF OLD.status = 'PENDING' THEN
        IF NEW.status NOT IN ('CONFIRMED', 'CANCELLED', 'EXPIRED') THEN
            RAISE EXCEPTION 'Invalid transition: PENDING -> %. Allowed: CONFIRMED, CANCELLED, EXPIRED', NEW.status
                USING ERRCODE = 'check_violation';
        END IF;

        IF NEW.status = 'EXPIRED' AND (OLD.expires_at IS NULL OR OLD.expires_at > now()) THEN
            RAISE EXCEPTION 'Cannot expire a reservation before its expires_at'
                USING ERRCODE = 'check_violation';
        END IF;
    ELSIF OLD.status = 'CONFIRMED' THEN
        IF NEW.status NOT IN ('COMPLETED', 'NO_SHOW', 'CANCELLED') THEN
            RAISE EXCEPTION 'Invalid transition: CONFIRMED -> %. Allowed: COMPLETED, NO_SHOW, CANCELLED', NEW.status
                USING ERRCODE = 'check_violation';
        END IF;

        -- 4. Reject COMPLETED / NO_SHOW before window starts
        IF NEW.status IN ('COMPLETED', 'NO_SHOW') AND lower(OLD.booking_window) > now() THEN
            RAISE EXCEPTION 'Cannot mark a reservation as % before booking window has started', NEW.status
                USING ERRCODE = 'check_violation';
        END IF;
    ELSE
        RAISE EXCEPTION 'Invalid reservation status transition from %', OLD.status
            USING ERRCODE = 'check_violation';
    END IF;

    RETURN NEW;
END;
$$;

CREATE TRIGGER trg_guard_reservation_mutation
    BEFORE UPDATE
    ON "reservation"."reservation"
    FOR EACH ROW
EXECUTE FUNCTION reservation.guard_reservation_mutation();

-- BEFORE INSERT: reject lower(booking_window) < now()
CREATE OR REPLACE FUNCTION reservation.guard_reservation_insert()
    RETURNS trigger
    LANGUAGE plpgsql AS
$$
BEGIN
    IF lower(NEW.booking_window) < now() THEN
        RAISE EXCEPTION 'Cannot create a reservation with a booking window that starts in the past'
            USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
END;
$$;

CREATE TRIGGER trg_guard_reservation_insert
    BEFORE INSERT
    ON "reservation"."reservation"
    FOR EACH ROW
EXECUTE FUNCTION reservation.guard_reservation_insert();

-- Only COMPLETED reservations can be rated (the app also checks, for a clear error).
CREATE OR REPLACE FUNCTION reservation.guard_rating_insert()
    RETURNS trigger
    LANGUAGE plpgsql AS
$$
DECLARE
    v_status text;
BEGIN
    SELECT r.status::text
    INTO v_status
    FROM reservation.reservation r
    WHERE r.provider_id = NEW.provider_id
      AND r.id = NEW.reservation_id;

    IF v_status IS DISTINCT FROM 'COMPLETED' THEN
        RAISE EXCEPTION 'Only COMPLETED reservations can be rated (reservation is %)', coalesce(v_status, 'not visible')
            USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
END;
$$;

CREATE TRIGGER trg_guard_rating_insert
    BEFORE INSERT
    ON "reservation"."rating"
    FOR EACH ROW
EXECUTE FUNCTION reservation.guard_rating_insert();

-- ============================================================================
-- ROW LEVEL SECURITY (tenant = provider)
-- ============================================================================

ALTER TABLE "reservation"."reservation" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "reservation"."reservation" FORCE ROW LEVEL SECURITY;
CREATE POLICY provider_isolation ON "reservation"."reservation"
    USING (provider_id = current_setting('app.provider_id', true))
    WITH CHECK (provider_id = current_setting('app.provider_id', true));

ALTER TABLE "reservation"."reservation_service" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "reservation"."reservation_service" FORCE ROW LEVEL SECURITY;
CREATE POLICY provider_isolation ON "reservation"."reservation_service"
    USING (provider_id = current_setting('app.provider_id', true))
    WITH CHECK (provider_id = current_setting('app.provider_id', true));

ALTER TABLE "reservation"."rating" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "reservation"."rating" FORCE ROW LEVEL SECURITY;
CREATE POLICY provider_isolation ON "reservation"."rating"
    USING (provider_id = current_setting('app.provider_id', true))
    WITH CHECK (provider_id = current_setting('app.provider_id', true));

ALTER TABLE "reservation"."idempotency_key" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "reservation"."idempotency_key" FORCE ROW LEVEL SECURITY;
CREATE POLICY provider_isolation ON "reservation"."idempotency_key"
    USING (provider_id = current_setting('app.provider_id', true))
    WITH CHECK (provider_id = current_setting('app.provider_id', true));

-- ============================================================================
-- OWNER POLICIES (deviation from the monolith, required by the role model)
-- ============================================================================
-- In the monolith the SECURITY DEFINER functions below were owned by a superuser, which bypasses RLS. Here the
-- migration role reservation_owner owns them and is NOT a superuser; with FORCE ROW LEVEL SECURITY the owner is
-- subject to the policies, so without a policy the cross-tenant functions would see zero rows. These policies apply
-- ONLY to the role reservation_owner (the definer of those functions and of migrations). The runtime role
-- reservation_app stays fully bound by provider_isolation and has no way to become the owner.
CREATE POLICY owner_all ON "reservation"."reservation" TO reservation_owner USING (true) WITH CHECK (true);
CREATE POLICY owner_all ON "reservation"."reservation_service" TO reservation_owner USING (true) WITH CHECK (true);
CREATE POLICY owner_all ON "reservation"."rating" TO reservation_owner USING (true) WITH CHECK (true);
CREATE POLICY owner_all ON "reservation"."idempotency_key" TO reservation_owner USING (true) WITH CHECK (true);

-- ============================================================================
-- CROSS-TENANT LOOKUPS AND SWEEPS (SECURITY DEFINER, owned by the migration role)
-- ============================================================================

-- Consumers don't know a reservation's provider; resolve it, but only for the reservation's own consumer.
CREATE OR REPLACE FUNCTION reservation.lookup_reservation_provider(p_reservation_id text, p_consumer_id text)
    RETURNS text
    LANGUAGE sql
    SECURITY DEFINER
    SET search_path = reservation, pg_temp
AS
$$
SELECT r.provider_id
FROM reservation.reservation r
WHERE r.id = p_reservation_id
  AND r.consumer_id = p_consumer_id;
$$;

-- Expire PENDING holds whose expires_at has passed (all tenants) and return what was expired, so the app can write
-- one `reservation.expired` outbox event per row in the same transaction. Triggers still validate each row.
-- (Monolith: returned only a count.)
CREATE OR REPLACE FUNCTION reservation.expire_due_holds()
    RETURNS TABLE
            (
                id          text,
                provider_id text,
                consumer_id text
            )
    LANGUAGE sql
    SECURITY DEFINER
    SET search_path = reservation, pg_temp
AS
$$
UPDATE reservation.reservation r
SET status = 'EXPIRED', updated_at = now()
WHERE r.status = 'PENDING'
  AND r.expires_at <= now()
RETURNING r.id, r.provider_id, r.consumer_id;
$$;

-- Complete CONFIRMED reservations whose window has ended (all tenants).
CREATE OR REPLACE FUNCTION reservation.complete_finished_reservations()
    RETURNS integer
    LANGUAGE plpgsql
    SECURITY DEFINER
    SET search_path = reservation, pg_temp
AS
$$
DECLARE
    n integer;
BEGIN
    UPDATE reservation.reservation
    SET status = 'COMPLETED', updated_at = now()
    WHERE status = 'CONFIRMED'
      AND upper(booking_window) <= now();
    GET DIAGNOSTICS n = ROW_COUNT;
    RETURN n;
END;
$$;

-- A consumer's reservations across all providers. The app passes the authenticated consumer id; the function
-- never trusts anything else and only ever returns rows with that consumer_id. Reads the booking snapshots
-- (provider slug/name, service titles) instead of joining other services' tables.
CREATE OR REPLACE FUNCTION reservation.consumer_reservations(
    p_consumer_id text,
    p_from timestamptz,
    p_to timestamptz,
    p_statuses text[] DEFAULT NULL
)
    RETURNS TABLE
            (
                id            text,
                provider_id   text,
                provider_slug text,
                provider_name text,
                status        text,
                start_at      timestamptz,
                end_at        timestamptz,
                expires_at    timestamptz,
                price         numeric,
                currency      text,
                payment_mode  text,
                services      jsonb,
                rated         boolean
            )
    LANGUAGE sql
    STABLE
    SECURITY DEFINER
    SET search_path = reservation, pg_temp
AS
$$
SELECT r.id,
       r.provider_id,
       r.provider_slug,
       r.provider_name,
       r.status::text,
       lower(r.booking_window),
       -- the stored window includes the buffer; the API reports the end without it
       upper(r.booking_window) - r.buffer_minutes * interval '1 minute',
       r.expires_at,
       r.price,
       r.currency::text,
       r.payment_mode::text,
       (SELECT coalesce(jsonb_agg(jsonb_build_object('id', s.service_id, 'title', s.title) ORDER BY s.title, s.service_id), '[]'::jsonb)
        FROM reservation.reservation_service s
        WHERE s.provider_id = r.provider_id
          AND s.reservation_id = r.id),
       EXISTS (SELECT 1
               FROM reservation.rating rt
               WHERE rt.provider_id = r.provider_id
                 AND rt.reservation_id = r.id)
FROM reservation.reservation r
WHERE r.consumer_id = p_consumer_id
  AND r.booking_window && tstzrange(p_from, p_to, '[)')
  AND (p_statuses IS NULL OR r.status::text = ANY (p_statuses))
ORDER BY lower(r.booking_window), r.id;
$$;

-- Idempotency key retention: the app role has no DELETE on reservation.idempotency_key, so the daily purge goes
-- through a SECURITY DEFINER function. A replay of a key older than the retention window runs the request again.
CREATE OR REPLACE FUNCTION reservation.purge_idempotency_keys(p_older_than interval)
    RETURNS integer
    LANGUAGE plpgsql
    SECURITY DEFINER
    SET search_path = reservation, pg_temp
AS
$$
DECLARE
    n integer;
BEGIN
    -- a zero or negative window would wipe live keys
    IF p_older_than IS NULL OR p_older_than <= interval '0' THEN
        RAISE EXCEPTION 'p_older_than must be a positive interval' USING ERRCODE = 'invalid_parameter_value';
    END IF;

    DELETE
    FROM reservation.idempotency_key
    WHERE created_at < now() - p_older_than;
    GET DIAGNOSTICS n = ROW_COUNT;
    RETURN n;
END;
$$;

REVOKE ALL ON FUNCTION reservation.lookup_reservation_provider(text, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION reservation.expire_due_holds() FROM PUBLIC;
REVOKE ALL ON FUNCTION reservation.complete_finished_reservations() FROM PUBLIC;
REVOKE ALL ON FUNCTION reservation.consumer_reservations(text, timestamptz, timestamptz, text[]) FROM PUBLIC;
REVOKE ALL ON FUNCTION reservation.purge_idempotency_keys(interval) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION reservation.lookup_reservation_provider(text, text) TO reservation_app;
GRANT EXECUTE ON FUNCTION reservation.expire_due_holds() TO reservation_app;
GRANT EXECUTE ON FUNCTION reservation.complete_finished_reservations() TO reservation_app;
GRANT EXECUTE ON FUNCTION reservation.consumer_reservations(text, timestamptz, timestamptz, text[]) TO reservation_app;
GRANT EXECUTE ON FUNCTION reservation.purge_idempotency_keys(interval) TO reservation_app;

-- ============================================================================
-- GRANTS
-- ============================================================================

-- CRUD on the tenant tables, except: no DELETE on reservation, no DELETE/UPDATE on idempotency_key (purge goes
-- through the function) and ratings are immutable for the app role.
GRANT SELECT, INSERT, UPDATE, DELETE ON "reservation"."reservation_service" TO reservation_app;
GRANT SELECT, INSERT, UPDATE ON "reservation"."reservation" TO reservation_app;
GRANT SELECT, INSERT ON "reservation"."rating" TO reservation_app;
GRANT SELECT, INSERT, UPDATE ON "reservation"."idempotency_key" TO reservation_app;

-- ============================================================================
-- OUTBOX + PROCESSED_MESSAGE (service-kit: outboxSql({schema: 'reservation', appRole: 'reservation_app'}))
-- ============================================================================

-- service-kit: transactional outbox + idempotent-consumer tables.
-- Neither table has RLS: they hold no tenant-readable business data and are written by the relay/consumer without a
-- tenant context.

CREATE TABLE "reservation".outbox (
  id           uuid PRIMARY KEY,                 -- = event id (envelope.id)
  routing_key  text        NOT NULL,             -- = event type
  payload      jsonb       NOT NULL,             -- the full event envelope
  created_at   timestamptz NOT NULL DEFAULT now(),
  published_at timestamptz,
  attempts     integer     NOT NULL DEFAULT 0,
  last_error   text
);

CREATE INDEX outbox_unpublished_idx ON "reservation".outbox (created_at, id) WHERE published_at IS NULL;
CREATE INDEX outbox_published_idx ON "reservation".outbox (published_at) WHERE published_at IS NOT NULL;

CREATE TABLE "reservation".processed_message (
  message_id   uuid PRIMARY KEY,
  type         text        NOT NULL,
  processed_at timestamptz NOT NULL DEFAULT now()
);

GRANT SELECT, INSERT, UPDATE, DELETE ON "reservation".outbox TO "reservation_app";
GRANT SELECT, INSERT, DELETE ON "reservation".processed_message TO "reservation_app";
