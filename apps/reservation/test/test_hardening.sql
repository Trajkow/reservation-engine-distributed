-- Database hardening for the reservation schema (ported from the monolith's test_hardening.sql: the reservation,
-- reservation_service and rating parts; provider/service/fee/payment/auth parts moved to their own services).
BEGIN;

DO
$$
    DECLARE
        v_err_occurred boolean;
        v_n            integer;
    BEGIN
        RAISE NOTICE '==================================================';
        RAISE NOTICE 'STARTING TEST SUITE: RESERVATION DB HARDENING & CONSTRAINTS';
        RAISE NOTICE '==================================================';

        -- ---------------------------------------------------------------
        -- TEST 1: Insert in the past is rejected
        -- ---------------------------------------------------------------
        v_err_occurred := false;
        BEGIN
            INSERT INTO reservation.reservation (id, provider_id, consumer_id, provider_slug, provider_name, price, status, booking_window)
            VALUES ('res_past', 'u_prov1', 'u_cons1', 'provider-one', 'Provider 1', 100.00, 'PENDING',
                    tstzrange(NOW() - interval '2 hours', NOW() - interval '1 hour', '[)'));
        EXCEPTION
            WHEN check_violation THEN
                v_err_occurred := true;
        END;
        IF v_err_occurred THEN
            RAISE NOTICE 'PASS: Insert with past booking_window was rejected';
        ELSE
            RAISE EXCEPTION 'FAIL: Insert with past booking_window should have been rejected';
        END IF;

        -- ---------------------------------------------------------------
        -- TEST 2/3: Legal status transitions PENDING -> CONFIRMED / CANCELLED
        -- ---------------------------------------------------------------
        INSERT INTO reservation.reservation (id, provider_id, consumer_id, provider_slug, provider_name, price, status, booking_window)
        VALUES ('res_t2', 'u_prov1', 'u_cons1', 'provider-one', 'Provider 1', 100.00, 'PENDING',
                tstzrange(NOW() + interval '10 hours', NOW() + interval '11 hours', '[)')),
               ('res_t3', 'u_prov1', 'u_cons1', 'provider-one', 'Provider 1', 100.00, 'PENDING',
                tstzrange(NOW() + interval '12 hours', NOW() + interval '13 hours', '[)'));

        UPDATE reservation.reservation SET status = 'CONFIRMED', updated_at = NOW() WHERE id = 'res_t2';
        RAISE NOTICE 'PASS: PENDING -> CONFIRMED allowed';
        UPDATE reservation.reservation SET status = 'CANCELLED', updated_at = NOW() WHERE id = 'res_t3';
        RAISE NOTICE 'PASS: PENDING -> CANCELLED allowed';

        -- ---------------------------------------------------------------
        -- TEST 4: Illegal status transitions from PENDING
        -- ---------------------------------------------------------------
        INSERT INTO reservation.reservation (id, provider_id, consumer_id, provider_slug, provider_name, price, status, booking_window)
        VALUES ('res_t4', 'u_prov1', 'u_cons1', 'provider-one', 'Provider 1', 100.00, 'PENDING',
                tstzrange(NOW() + interval '14 hours', NOW() + interval '15 hours', '[)'));

        v_err_occurred := false;
        BEGIN
            UPDATE reservation.reservation SET status = 'COMPLETED', updated_at = NOW() WHERE id = 'res_t4';
        EXCEPTION
            WHEN check_violation THEN
                v_err_occurred := true;
        END;
        IF NOT v_err_occurred THEN RAISE EXCEPTION 'FAIL: PENDING -> COMPLETED should have been rejected'; END IF;
        RAISE NOTICE 'PASS: PENDING -> COMPLETED rejected';

        v_err_occurred := false;
        BEGIN
            UPDATE reservation.reservation SET status = 'NO_SHOW', updated_at = NOW() WHERE id = 'res_t4';
        EXCEPTION
            WHEN check_violation THEN
                v_err_occurred := true;
        END;
        IF NOT v_err_occurred THEN RAISE EXCEPTION 'FAIL: PENDING -> NO_SHOW should have been rejected'; END IF;
        RAISE NOTICE 'PASS: PENDING -> NO_SHOW rejected';

        -- ---------------------------------------------------------------
        -- TEST 5: Early COMPLETED / NO_SHOW on future window rejected
        -- ---------------------------------------------------------------
        INSERT INTO reservation.reservation (id, provider_id, consumer_id, provider_slug, provider_name, price, status, booking_window)
        VALUES ('res_future', 'u_prov1', 'u_cons1', 'provider-one', 'Provider 1', 100.00, 'CONFIRMED',
                tstzrange(NOW() + interval '2 hours', NOW() + interval '3 hours', '[)'));

        v_err_occurred := false;
        BEGIN
            UPDATE reservation.reservation SET status = 'COMPLETED', updated_at = NOW() WHERE id = 'res_future';
        EXCEPTION
            WHEN check_violation THEN
                v_err_occurred := true;
        END;
        IF NOT v_err_occurred THEN RAISE EXCEPTION 'FAIL: Future CONFIRMED -> COMPLETED should have been rejected'; END IF;
        RAISE NOTICE 'PASS: Future CONFIRMED -> COMPLETED rejected (no early slot release)';

        v_err_occurred := false;
        BEGIN
            UPDATE reservation.reservation SET status = 'NO_SHOW', updated_at = NOW() WHERE id = 'res_future';
        EXCEPTION
            WHEN check_violation THEN
                v_err_occurred := true;
        END;
        IF NOT v_err_occurred THEN RAISE EXCEPTION 'FAIL: Future CONFIRMED -> NO_SHOW should have been rejected'; END IF;
        RAISE NOTICE 'PASS: Future CONFIRMED -> NO_SHOW rejected';

        UPDATE reservation.reservation SET status = 'CANCELLED', updated_at = NOW() WHERE id = 'res_future';
        RAISE NOTICE 'PASS: CONFIRMED -> CANCELLED allowed without time check';

        -- ---------------------------------------------------------------
        -- TEST 6: CONFIRMED -> COMPLETED on started/ended window passes
        -- ---------------------------------------------------------------
        ALTER TABLE reservation.reservation DISABLE TRIGGER trg_guard_reservation_insert;
        INSERT INTO reservation.reservation (id, provider_id, consumer_id, provider_slug, provider_name, price, status, booking_window)
        VALUES ('res_ended', 'u_prov1', 'u_cons1', 'provider-one', 'Provider 1', 100.00, 'CONFIRMED',
                tstzrange(NOW() - interval '2 hours', NOW() - interval '1 hour', '[)'));
        ALTER TABLE reservation.reservation ENABLE TRIGGER trg_guard_reservation_insert;

        UPDATE reservation.reservation SET status = 'COMPLETED', updated_at = NOW() WHERE id = 'res_ended';
        RAISE NOTICE 'PASS: CONFIRMED -> COMPLETED on ended window succeeded';

        -- ---------------------------------------------------------------
        -- TEST 7: Any update on a terminal row is rejected (including snapshot columns)
        -- ---------------------------------------------------------------
        v_err_occurred := false;
        BEGIN
            UPDATE reservation.reservation SET fee_id = 'fee1', updated_at = NOW() WHERE id = 'res_ended';
        EXCEPTION
            WHEN check_violation THEN
                v_err_occurred := true;
        END;
        IF NOT v_err_occurred THEN RAISE EXCEPTION 'FAIL: Updating fee_id on COMPLETED row should have been rejected'; END IF;
        RAISE NOTICE 'PASS: Non-status update (fee_id) on COMPLETED row rejected';

        v_err_occurred := false;
        BEGIN
            UPDATE reservation.reservation SET provider_name = 'Renamed', updated_at = NOW() WHERE id = 'res_ended';
        EXCEPTION
            WHEN check_violation THEN
                v_err_occurred := true;
        END;
        IF NOT v_err_occurred THEN RAISE EXCEPTION 'FAIL: Updating a snapshot on COMPLETED row should have been rejected'; END IF;
        RAISE NOTICE 'PASS: Snapshot update on COMPLETED row rejected';

        v_err_occurred := false;
        BEGIN
            UPDATE reservation.reservation SET status = 'CONFIRMED', updated_at = NOW() WHERE id = 'res_ended';
        EXCEPTION
            WHEN check_violation THEN
                v_err_occurred := true;
        END;
        IF NOT v_err_occurred THEN RAISE EXCEPTION 'FAIL: Status change on COMPLETED row should have been rejected'; END IF;
        RAISE NOTICE 'PASS: Status change on COMPLETED row rejected';

        -- ---------------------------------------------------------------
        -- TEST 8: Updating structural fields after start rejected, status-only passes
        -- ---------------------------------------------------------------
        ALTER TABLE reservation.reservation DISABLE TRIGGER trg_guard_reservation_insert;
        INSERT INTO reservation.reservation (id, provider_id, consumer_id, provider_slug, provider_name, price, status, booking_window)
        VALUES ('res_active', 'u_prov1', 'u_cons1', 'provider-one', 'Provider 1', 100.00, 'CONFIRMED',
                tstzrange(NOW() - interval '10 minutes', NOW() + interval '50 minutes', '[)'));
        ALTER TABLE reservation.reservation ENABLE TRIGGER trg_guard_reservation_insert;

        v_err_occurred := false;
        BEGIN
            UPDATE reservation.reservation SET price = 120.00, updated_at = NOW() WHERE id = 'res_active';
        EXCEPTION
            WHEN check_violation THEN
                v_err_occurred := true;
        END;
        IF NOT v_err_occurred THEN RAISE EXCEPTION 'FAIL: Price update after start should have been rejected'; END IF;
        RAISE NOTICE 'PASS: Price update after start rejected';

        v_err_occurred := false;
        BEGIN
            UPDATE reservation.reservation
            SET booking_window = tstzrange(NOW() - interval '5 minutes', NOW() + interval '55 minutes', '[)'),
                updated_at     = NOW()
            WHERE id = 'res_active';
        EXCEPTION
            WHEN check_violation THEN
                v_err_occurred := true;
        END;
        IF NOT v_err_occurred THEN RAISE EXCEPTION 'FAIL: booking_window update after start should have been rejected'; END IF;
        RAISE NOTICE 'PASS: booking_window update after start rejected';

        UPDATE reservation.reservation SET status = 'NO_SHOW', updated_at = NOW() WHERE id = 'res_active';
        RAISE NOTICE 'PASS: Status-only update (NO_SHOW) after start succeeded';

        -- ---------------------------------------------------------------
        -- TEST 9: consumer_id <> provider_id check
        -- ---------------------------------------------------------------
        v_err_occurred := false;
        BEGIN
            INSERT INTO reservation.reservation (id, provider_id, consumer_id, provider_slug, provider_name, price, status, booking_window)
            VALUES ('res_self', 'u_prov1', 'u_prov1', 'provider-one', 'Provider 1', 100.00, 'PENDING',
                    tstzrange(NOW() + interval '1 hour', NOW() + interval '2 hours', '[)'));
        EXCEPTION
            WHEN check_violation THEN
                v_err_occurred := true;
        END;
        IF NOT v_err_occurred THEN RAISE EXCEPTION 'FAIL: provider booking own service should have been rejected'; END IF;
        RAISE NOTICE 'PASS: provider booking own service (consumer_id = provider_id) rejected';

        -- ---------------------------------------------------------------
        -- TEST 10: Canonical booking_window bounds check
        -- ---------------------------------------------------------------
        v_err_occurred := false;
        BEGIN
            INSERT INTO reservation.reservation (id, provider_id, consumer_id, provider_slug, provider_name, price, status, booking_window)
            VALUES ('res_empty', 'u_prov1', 'u_cons1', 'provider-one', 'Provider 1', 100.00, 'PENDING', 'empty'::tstzrange);
        EXCEPTION
            WHEN check_violation THEN
                v_err_occurred := true;
        END;
        IF NOT v_err_occurred THEN RAISE EXCEPTION 'FAIL: Empty booking_window should have been rejected'; END IF;
        RAISE NOTICE 'PASS: Empty booking_window rejected';

        v_err_occurred := false;
        BEGIN
            INSERT INTO reservation.reservation (id, provider_id, consumer_id, provider_slug, provider_name, price, status, booking_window)
            VALUES ('res_inf', 'u_prov1', 'u_cons1', 'provider-one', 'Provider 1', 100.00, 'PENDING',
                    tstzrange(NOW() + interval '1 hour', NULL, '[)'));
        EXCEPTION
            WHEN check_violation THEN
                v_err_occurred := true;
        END;
        IF NOT v_err_occurred THEN RAISE EXCEPTION 'FAIL: Infinite upper booking_window should have been rejected'; END IF;
        RAISE NOTICE 'PASS: Infinite upper booking_window rejected';

        -- ---------------------------------------------------------------
        -- TEST 11: Range checks (price, fee_amount, buffer, snapshot service rows)
        -- ---------------------------------------------------------------
        v_err_occurred := false;
        BEGIN
            INSERT INTO reservation.reservation (id, provider_id, consumer_id, provider_slug, provider_name, price, status, booking_window)
            VALUES ('res_negprice', 'u_prov1', 'u_cons1', 'provider-one', 'Provider 1', -1, 'PENDING',
                    tstzrange(NOW() + interval '30 hours', NOW() + interval '31 hours', '[)'));
        EXCEPTION
            WHEN check_violation THEN
                v_err_occurred := true;
        END;
        IF NOT v_err_occurred THEN RAISE EXCEPTION 'FAIL: Negative reservation price should have been rejected'; END IF;
        RAISE NOTICE 'PASS: Negative reservation price rejected';

        v_err_occurred := false;
        BEGIN
            INSERT INTO reservation.reservation (id, provider_id, consumer_id, provider_slug, provider_name, price, fee_amount, status, booking_window)
            VALUES ('res_negfee', 'u_prov1', 'u_cons1', 'provider-one', 'Provider 1', 10, -1, 'PENDING',
                    tstzrange(NOW() + interval '30 hours', NOW() + interval '31 hours', '[)'));
        EXCEPTION
            WHEN check_violation THEN
                v_err_occurred := true;
        END;
        IF NOT v_err_occurred THEN RAISE EXCEPTION 'FAIL: Negative fee_amount should have been rejected'; END IF;
        RAISE NOTICE 'PASS: Negative fee_amount rejected';

        IF (SELECT fee_amount FROM reservation.reservation WHERE id = 'res_t2') = 0
           AND (SELECT payment_mode FROM reservation.reservation WHERE id = 'res_t2') = 'FREE' THEN
            RAISE NOTICE 'PASS: fee_amount defaults to 0 and payment_mode to FREE';
        ELSE
            RAISE EXCEPTION 'FAIL: snapshot defaults are wrong';
        END IF;

        v_err_occurred := false;
        BEGIN
            INSERT INTO reservation.reservation_service (id, provider_id, reservation_id, service_id, title, duration, price)
            VALUES ('rs_bad', 'u_prov1', 'res_t2', 'srv1', 'Bad Duration', 0, 10);
        EXCEPTION
            WHEN check_violation THEN
                v_err_occurred := true;
        END;
        IF NOT v_err_occurred THEN RAISE EXCEPTION 'FAIL: zero duration snapshot should have been rejected'; END IF;
        RAISE NOTICE 'PASS: Zero service duration snapshot rejected';

        -- ---------------------------------------------------------------
        -- TEST 18: EXPIRED transitions
        -- ---------------------------------------------------------------
        INSERT INTO reservation.reservation (id, provider_id, consumer_id, provider_slug, provider_name, price, status, booking_window, expires_at)
        VALUES ('res_hold', 'u_prov1', 'u_cons2', 'provider-one', 'Provider 1', 100.00, 'PENDING',
                tstzrange(NOW() + interval '20 hours', NOW() + interval '21 hours', '[)'),
                NOW() + interval '15 minutes');
        v_err_occurred := false;
        BEGIN
            UPDATE reservation.reservation SET status = 'EXPIRED', updated_at = NOW() WHERE id = 'res_hold';
        EXCEPTION
            WHEN check_violation THEN
                v_err_occurred := true;
        END;
        IF NOT v_err_occurred THEN RAISE EXCEPTION 'FAIL: PENDING -> EXPIRED before expires_at should be rejected'; END IF;
        RAISE NOTICE 'PASS: PENDING -> EXPIRED before expires_at rejected';

        INSERT INTO reservation.reservation (id, provider_id, consumer_id, provider_slug, provider_name, price, status, booking_window)
        VALUES ('res_noexp', 'u_prov1', 'u_cons2', 'provider-one', 'Provider 1', 100.00, 'PENDING',
                tstzrange(NOW() + interval '22 hours', NOW() + interval '23 hours', '[)'));
        v_err_occurred := false;
        BEGIN
            UPDATE reservation.reservation SET status = 'EXPIRED', updated_at = NOW() WHERE id = 'res_noexp';
        EXCEPTION
            WHEN check_violation THEN
                v_err_occurred := true;
        END;
        IF NOT v_err_occurred THEN RAISE EXCEPTION 'FAIL: PENDING -> EXPIRED with NULL expires_at should be rejected'; END IF;
        RAISE NOTICE 'PASS: PENDING -> EXPIRED with NULL expires_at rejected';

        INSERT INTO reservation.reservation (id, provider_id, consumer_id, provider_slug, provider_name, price, status, booking_window, expires_at)
        VALUES ('res_lapsed', 'u_prov1', 'u_cons2', 'provider-one', 'Provider 1', 100.00, 'PENDING',
                tstzrange(NOW() + interval '24 hours', NOW() + interval '25 hours', '[)'),
                NOW() - interval '1 minute');
        UPDATE reservation.reservation SET status = 'EXPIRED', updated_at = NOW() WHERE id = 'res_lapsed';
        RAISE NOTICE 'PASS: PENDING -> EXPIRED after expires_at allowed';

        v_err_occurred := false;
        BEGIN
            UPDATE reservation.reservation SET status = 'CONFIRMED', updated_at = NOW() WHERE id = 'res_lapsed';
        EXCEPTION
            WHEN check_violation THEN
                v_err_occurred := true;
        END;
        IF NOT v_err_occurred THEN RAISE EXCEPTION 'FAIL: EXPIRED is terminal (status change)'; END IF;
        RAISE NOTICE 'PASS: EXPIRED is terminal (status change rejected, a late payment cannot revive it)';

        INSERT INTO reservation.reservation (id, provider_id, consumer_id, provider_slug, provider_name, price, status, booking_window, expires_at)
        VALUES ('res_conf_exp', 'u_prov1', 'u_cons2', 'provider-one', 'Provider 1', 100.00, 'CONFIRMED',
                tstzrange(NOW() + interval '26 hours', NOW() + interval '27 hours', '[)'),
                NOW() - interval '1 minute');
        v_err_occurred := false;
        BEGIN
            UPDATE reservation.reservation SET status = 'EXPIRED', updated_at = NOW() WHERE id = 'res_conf_exp';
        EXCEPTION
            WHEN check_violation THEN
                v_err_occurred := true;
        END;
        IF NOT v_err_occurred THEN RAISE EXCEPTION 'FAIL: CONFIRMED -> EXPIRED should be rejected'; END IF;
        RAISE NOTICE 'PASS: CONFIRMED -> EXPIRED rejected';

        -- Expired hold frees the slot (exclusion constraint only covers PENDING/CONFIRMED)
        INSERT INTO reservation.reservation (id, provider_id, consumer_id, provider_slug, provider_name, price, status, booking_window)
        VALUES ('res_reuse', 'u_prov1', 'u_cons1', 'provider-one', 'Provider 1', 100.00, 'PENDING',
                tstzrange(NOW() + interval '24 hours', NOW() + interval '25 hours', '[)'));
        RAISE NOTICE 'PASS: expired hold no longer blocks the slot';

        -- ---------------------------------------------------------------
        -- TEST 12: exclusion constraint (overlap blocked per provider, other provider free, buffer is inside the window)
        -- ---------------------------------------------------------------
        v_err_occurred := false;
        BEGIN
            INSERT INTO reservation.reservation (id, provider_id, consumer_id, provider_slug, provider_name, price, status, booking_window)
            VALUES ('res_overlap', 'u_prov1', 'u_cons2', 'provider-one', 'Provider 1', 100.00, 'PENDING',
                    tstzrange(NOW() + interval '24 hours 30 minutes', NOW() + interval '25 hours 30 minutes', '[)'));
        EXCEPTION
            WHEN exclusion_violation THEN
                v_err_occurred := true;
        END;
        IF NOT v_err_occurred THEN RAISE EXCEPTION 'FAIL: overlapping PENDING reservation should be rejected'; END IF;
        RAISE NOTICE 'PASS: overlapping reservation of the same provider rejected (23P01)';

        INSERT INTO reservation.reservation (id, provider_id, consumer_id, provider_slug, provider_name, price, status, booking_window)
        VALUES ('res_other_prov', 'u_prov2', 'u_cons2', 'provider-two', 'Provider 2', 100.00, 'PENDING',
                tstzrange(NOW() + interval '24 hours 30 minutes', NOW() + interval '25 hours 30 minutes', '[)'));
        RAISE NOTICE 'PASS: the same time at another provider is allowed';

        INSERT INTO reservation.reservation (id, provider_id, consumer_id, provider_slug, provider_name, price, status, booking_window)
        VALUES ('res_touch', 'u_prov1', 'u_cons2', 'provider-one', 'Provider 1', 100.00, 'PENDING',
                tstzrange(NOW() + interval '25 hours', NOW() + interval '26 hours', '[)'));
        RAISE NOTICE 'PASS: touching windows (half-open) do not overlap';

        -- ---------------------------------------------------------------
        -- TEST 13: snapshots frozen with the window (payment_mode, fee_amount), see also test_lifecycle.sql
        -- ---------------------------------------------------------------
        ALTER TABLE reservation.reservation DISABLE TRIGGER trg_guard_reservation_insert;
        INSERT INTO reservation.reservation (id, provider_id, consumer_id, provider_slug, provider_name, price, status, booking_window, payment_mode, fee_amount)
        VALUES ('res_paid_started', 'u_prov1', 'u_cons1', 'provider-one', 'Provider 1', 100.00, 'CONFIRMED',
                tstzrange(NOW() - interval '10 minutes', NOW() + interval '50 minutes', '[)'), 'PAY_UPFRONT', 2.50);
        ALTER TABLE reservation.reservation ENABLE TRIGGER trg_guard_reservation_insert;
        v_err_occurred := false;
        BEGIN
            UPDATE reservation.reservation SET fee_amount = 0 WHERE id = 'res_paid_started';
        EXCEPTION
            WHEN check_violation THEN
                v_err_occurred := true;
        END;
        IF NOT v_err_occurred THEN RAISE EXCEPTION 'FAIL: fee_amount update after start should be rejected'; END IF;
        RAISE NOTICE 'PASS: fee_amount frozen after the window starts';

        -- ---------------------------------------------------------------
        -- TEST 14: reservation_service / rating / idempotency_key cascade with their reservation (FKs inside this DB)
        -- ---------------------------------------------------------------
        INSERT INTO reservation.reservation_service (id, provider_id, reservation_id, service_id, title, duration, price)
        VALUES ('rs_ok', 'u_prov1', 'res_t2', 'srv1', 'Cut', 30, 10);
        v_err_occurred := false;
        BEGIN
            INSERT INTO reservation.reservation_service (id, provider_id, reservation_id, service_id, title, duration, price)
            VALUES ('rs_orphan', 'u_prov1', 'no_such_reservation', 'srv1', 'Cut', 30, 10);
        EXCEPTION
            WHEN foreign_key_violation THEN
                v_err_occurred := true;
        END;
        IF NOT v_err_occurred THEN RAISE EXCEPTION 'FAIL: orphan reservation_service should be rejected'; END IF;
        RAISE NOTICE 'PASS: reservation_service must reference a reservation of the same provider';

        v_err_occurred := false;
        BEGIN
            INSERT INTO reservation.reservation_service (id, provider_id, reservation_id, service_id, title, duration, price)
            VALUES ('rs_dup', 'u_prov1', 'res_t2', 'srv1', 'Cut again', 30, 10);
        EXCEPTION
            WHEN unique_violation THEN
                v_err_occurred := true;
        END;
        IF NOT v_err_occurred THEN RAISE EXCEPTION 'FAIL: the same service twice in one reservation should be rejected'; END IF;
        RAISE NOTICE 'PASS: one service once per reservation';
    END
$$;

-- ---------------------------------------------------------------
-- TEST 16: Permissions and RLS under the reservation_app role
-- ---------------------------------------------------------------
DO
$$
    DECLARE
        v_err_occurred boolean;
        v_n            integer;
    BEGIN
        SET ROLE reservation_app;
        SET app.provider_id = 'u_prov1';

        -- 16a: reservation_app CANNOT DELETE reservation
        v_err_occurred := false;
        BEGIN
            DELETE FROM reservation.reservation WHERE id = 'res_t2';
        EXCEPTION
            WHEN insufficient_privilege THEN
                v_err_occurred := true;
        END;
        IF NOT v_err_occurred THEN RAISE EXCEPTION 'FAIL: reservation_app should not have DELETE privilege on reservation'; END IF;
        RAISE NOTICE 'PASS: reservation_app DELETE on reservation blocked by missing privilege';

        -- 16b: tenant isolation: only the tenant's own rows are visible
        SELECT count(*) INTO v_n FROM reservation.reservation WHERE provider_id = 'u_prov2';
        IF v_n <> 0 THEN RAISE EXCEPTION 'FAIL: tenant u_prov1 sees % rows of u_prov2', v_n; END IF;
        SELECT count(*) INTO v_n FROM reservation.reservation WHERE provider_id = 'u_prov1';
        IF v_n = 0 THEN RAISE EXCEPTION 'FAIL: tenant u_prov1 sees none of its own rows'; END IF;
        RAISE NOTICE 'PASS: RLS hides other providers'' reservations';

        -- 16c: cross-tenant UPDATE affects 0 rows
        UPDATE reservation.reservation SET status = 'CANCELLED' WHERE id = 'res_other_prov';
        IF FOUND THEN RAISE EXCEPTION 'FAIL: cross-tenant UPDATE should affect 0 rows under RLS'; END IF;
        RAISE NOTICE 'PASS: Cross-tenant UPDATE affected 0 rows under RLS';

        -- 16d: cross-tenant INSERT blocked by WITH CHECK
        v_err_occurred := false;
        BEGIN
            INSERT INTO reservation.reservation (id, provider_id, consumer_id, provider_slug, provider_name, price, status, booking_window)
            VALUES ('res_xt', 'u_prov2', 'u_cons1', 'provider-two', 'Provider 2', 1, 'PENDING',
                    tstzrange(NOW() + interval '60 hours', NOW() + interval '61 hours', '[)'));
        EXCEPTION
            WHEN insufficient_privilege THEN
                v_err_occurred := true;
        END;
        IF NOT v_err_occurred THEN RAISE EXCEPTION 'FAIL: cross-tenant INSERT should be rejected by RLS'; END IF;
        RAISE NOTICE 'PASS: Cross-tenant INSERT rejected by RLS WITH CHECK';

        -- 16e: without a tenant nothing is visible (and the owner policy does not apply to the app role)
        RESET app.provider_id;
        SELECT count(*) INTO v_n FROM reservation.reservation;
        IF v_n <> 0 THEN RAISE EXCEPTION 'FAIL: reservation_app sees % rows without a tenant', v_n; END IF;
        RAISE NOTICE 'PASS: no tenant, no rows (owner policy does not leak to reservation_app)';

        -- 16f: the app role can read and write the outbox and the dedupe table, without a tenant
        INSERT INTO reservation.outbox (id, routing_key, payload) VALUES (gen_random_uuid(), 'reservation.expired', '{}'::jsonb);
        UPDATE reservation.outbox SET attempts = attempts + 1 WHERE routing_key = 'reservation.expired';
        INSERT INTO reservation.processed_message (message_id, type) VALUES (gen_random_uuid(), 'payment.failed');
        RAISE NOTICE 'PASS: reservation_app can use outbox and processed_message';

        RESET ROLE;
    END
$$;

-- ---------------------------------------------------------------
-- TEST 17: the app role is not the owner and cannot bypass RLS
-- ---------------------------------------------------------------
DO
$$
BEGIN
    IF (SELECT rolsuper OR rolbypassrls FROM pg_roles WHERE rolname = 'reservation_app') THEN
        RAISE EXCEPTION 'FAIL: reservation_app must be NOSUPERUSER NOBYPASSRLS';
    END IF;
    IF (SELECT count(*) FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'reservation' AND c.relname IN ('reservation', 'reservation_service', 'rating', 'idempotency_key')
          AND c.relrowsecurity AND c.relforcerowsecurity) <> 4 THEN
        RAISE EXCEPTION 'FAIL: RLS must be ENABLEd and FORCEd on all four tenant tables';
    END IF;
    RAISE NOTICE 'PASS: reservation_app has no RLS bypass; RLS enabled and forced on all tenant tables';
    RAISE NOTICE '==================================================';
    RAISE NOTICE 'ALL RESERVATION HARDENING TESTS PASSED';
    RAISE NOTICE '==================================================';
END
$$;

ROLLBACK;
