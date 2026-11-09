-- Lifecycle columns and SECURITY DEFINER functions (ported from the monolith's test_lifecycle.sql)
BEGIN;

DO
$$
    DECLARE
        v_err      boolean;
        v_provider text;
        v_n        integer;
        v_ids      text[];
    BEGIN
        -- Reservations (future windows, spaced apart so the exclusion constraint is happy)
        INSERT INTO reservation.reservation (id, provider_id, consumer_id, provider_slug, provider_name, price, status, booking_window, expires_at)
        VALUES ('lc_due', 'lc_prov', 'lc_c1', 'lc-prov', 'Provider', 10, 'PENDING',
                tstzrange(NOW() + interval '1 day', NOW() + interval '1 day 1 hour', '[)'),
                NOW() - interval '1 minute'),
               ('lc_hold', 'lc_prov', 'lc_c1', 'lc-prov', 'Provider', 10, 'PENDING',
                tstzrange(NOW() + interval '2 day', NOW() + interval '2 day 1 hour', '[)'),
                NOW() + interval '10 minutes'),
               ('lc_conf', 'lc_prov', 'lc_c1', 'lc-prov', 'Provider', 10, 'CONFIRMED',
                tstzrange(NOW() + interval '3 day', NOW() + interval '3 day 1 hour', '[)'),
                NOW() - interval '1 minute'),
               ('lc_due_other', 'lc_prov2', 'lc_c1', 'lc-prov2', 'Provider 2', 10, 'PENDING',
                tstzrange(NOW() + interval '1 day', NOW() + interval '1 day 1 hour', '[)'),
                NOW() - interval '1 minute');

        -- ---------------------------------------------------------------
        -- TEST 1: lookup_reservation_provider
        -- ---------------------------------------------------------------
        SELECT reservation.lookup_reservation_provider('lc_hold', 'lc_c1') INTO v_provider;
        IF v_provider = 'lc_prov' THEN
            RAISE NOTICE 'PASS: lookup returns the provider for the owning consumer';
        ELSE
            RAISE EXCEPTION 'FAIL: lookup should return lc_prov, got %', v_provider;
        END IF;
        IF reservation.lookup_reservation_provider('lc_hold', 'lc_c2') IS NULL
            AND reservation.lookup_reservation_provider('nope', 'lc_c1') IS NULL THEN
            RAISE NOTICE 'PASS: lookup returns NULL for the wrong consumer or unknown reservation';
        ELSE
            RAISE EXCEPTION 'FAIL: lookup leaked a provider';
        END IF;

        -- the lookup also works for the app role with no tenant set (SECURITY DEFINER + owner policy)
        SET LOCAL ROLE reservation_app;
        SELECT reservation.lookup_reservation_provider('lc_hold', 'lc_c1') INTO v_provider;
        RESET ROLE;
        IF v_provider = 'lc_prov' THEN
            RAISE NOTICE 'PASS: lookup works as reservation_app without a tenant';
        ELSE
            RAISE EXCEPTION 'FAIL: lookup as reservation_app returned %', v_provider;
        END IF;

        -- ---------------------------------------------------------------
        -- TEST 2: expire_due_holds, as the app role with no tenant set; returns the expired rows
        -- ---------------------------------------------------------------
        SET LOCAL ROLE reservation_app;
        SELECT array_agg(id ORDER BY id) INTO v_ids FROM reservation.expire_due_holds();
        RESET ROLE;
        IF v_ids = ARRAY ['lc_due', 'lc_due_other'] THEN
            RAISE NOTICE 'PASS: expire_due_holds returns the expired ids of every tenant';
        ELSE
            RAISE EXCEPTION 'FAIL: expire_due_holds returned %', v_ids;
        END IF;
        IF (SELECT status FROM reservation.reservation WHERE id = 'lc_due') = 'EXPIRED'
           AND (SELECT status FROM reservation.reservation WHERE id = 'lc_due_other') = 'EXPIRED' THEN
            RAISE NOTICE 'PASS: expire_due_holds expires due PENDING holds across tenants';
        ELSE
            RAISE EXCEPTION 'FAIL: lc_due should be EXPIRED';
        END IF;
        IF (SELECT provider_id || '/' || consumer_id FROM reservation.expire_due_holds() LIMIT 1) IS NOT NULL THEN
            RAISE EXCEPTION 'FAIL: a second sweep must not return already expired rows';
        END IF;
        RAISE NOTICE 'PASS: a second sweep is empty';
        IF (SELECT status FROM reservation.reservation WHERE id = 'lc_hold') = 'PENDING' THEN
            RAISE NOTICE 'PASS: expire_due_holds leaves a future hold alone';
        ELSE
            RAISE EXCEPTION 'FAIL: lc_hold must stay PENDING';
        END IF;
        IF (SELECT status FROM reservation.reservation WHERE id = 'lc_conf') = 'CONFIRMED' THEN
            RAISE NOTICE 'PASS: expire_due_holds leaves CONFIRMED alone';
        ELSE
            RAISE EXCEPTION 'FAIL: lc_conf must stay CONFIRMED';
        END IF;

        -- ---------------------------------------------------------------
        -- TEST 3: complete_finished_reservations
        -- ---------------------------------------------------------------
        ALTER TABLE reservation.reservation
            DISABLE TRIGGER trg_guard_reservation_insert;
        INSERT INTO reservation.reservation (id, provider_id, consumer_id, provider_slug, provider_name, price, status, booking_window)
        VALUES ('lc_ended', 'lc_prov', 'lc_c1', 'lc-prov', 'Provider', 10, 'CONFIRMED',
                tstzrange(NOW() - interval '3 hours', NOW() - interval '2 hours', '[)')),
               ('lc_running', 'lc_prov', 'lc_c1', 'lc-prov', 'Provider', 10, 'CONFIRMED',
                tstzrange(NOW() - interval '30 minutes', NOW() + interval '30 minutes', '[)')),
               ('lc_pending_ended', 'lc_prov', 'lc_c1', 'lc-prov', 'Provider', 10, 'PENDING',
                tstzrange(NOW() - interval '6 hours', NOW() - interval '5 hours', '[)'));
        ALTER TABLE reservation.reservation
            ENABLE TRIGGER trg_guard_reservation_insert;

        SET LOCAL ROLE reservation_app;
        SELECT reservation.complete_finished_reservations() INTO v_n;
        RESET ROLE;
        IF (SELECT status FROM reservation.reservation WHERE id = 'lc_ended') = 'COMPLETED' THEN
            RAISE NOTICE 'PASS: complete_finished_reservations completes an ended CONFIRMED reservation';
        ELSE
            RAISE EXCEPTION 'FAIL: lc_ended should be COMPLETED';
        END IF;
        IF (SELECT status FROM reservation.reservation WHERE id = 'lc_running') = 'CONFIRMED'
            AND (SELECT status FROM reservation.reservation WHERE id = 'lc_conf') = 'CONFIRMED'
            AND (SELECT status FROM reservation.reservation WHERE id = 'lc_pending_ended') = 'PENDING' THEN
            RAISE NOTICE 'PASS: complete_finished_reservations ignores running, future and PENDING rows';
        ELSE
            RAISE EXCEPTION 'FAIL: complete_finished_reservations touched the wrong rows';
        END IF;

        -- ---------------------------------------------------------------
        -- TEST 4: buffer_minutes constraints and immutability
        -- ---------------------------------------------------------------
        v_err := false;
        BEGIN
            UPDATE reservation.reservation SET buffer_minutes = -1 WHERE id = 'lc_hold';
        EXCEPTION
            WHEN check_violation THEN v_err := true;
        END;
        IF v_err THEN
            RAISE NOTICE 'PASS: negative buffer_minutes rejected';
        ELSE
            RAISE EXCEPTION 'FAIL: negative buffer_minutes should be rejected';
        END IF;

        UPDATE reservation.reservation SET buffer_minutes = 15 WHERE id = 'lc_hold';
        RAISE NOTICE 'PASS: buffer_minutes can change before the window starts';

        v_err := false;
        BEGIN
            UPDATE reservation.reservation SET buffer_minutes = 15 WHERE id = 'lc_running';
        EXCEPTION
            WHEN check_violation THEN v_err := true;
        END;
        IF v_err THEN
            RAISE NOTICE 'PASS: buffer_minutes is immutable after the window has started';
        ELSE
            RAISE EXCEPTION 'FAIL: buffer_minutes change after start should be rejected';
        END IF;

        -- currency is frozen with the window, like price
        UPDATE reservation.reservation SET currency = 'MKD' WHERE id = 'lc_hold';
        UPDATE reservation.reservation SET currency = 'EUR' WHERE id = 'lc_hold';
        RAISE NOTICE 'PASS: currency can change before the window starts';

        v_err := false;
        BEGIN
            UPDATE reservation.reservation SET currency = 'MKD' WHERE id = 'lc_running';
        EXCEPTION
            WHEN check_violation THEN v_err := true;
        END;
        IF v_err THEN
            RAISE NOTICE 'PASS: currency is immutable after the window has started';
        ELSE
            RAISE EXCEPTION 'FAIL: currency change after start should be rejected';
        END IF;

        -- fee_amount and payment_mode are frozen with the window too (extension of the monolith's guard)
        UPDATE reservation.reservation SET fee_amount = 1, payment_mode = 'PAY_UPFRONT' WHERE id = 'lc_hold';
        UPDATE reservation.reservation SET fee_amount = 0, payment_mode = 'FREE' WHERE id = 'lc_hold';
        RAISE NOTICE 'PASS: fee_amount and payment_mode can change before the window starts';

        v_err := false;
        BEGIN
            UPDATE reservation.reservation SET fee_amount = 5 WHERE id = 'lc_running';
        EXCEPTION
            WHEN check_violation THEN v_err := true;
        END;
        IF NOT v_err THEN RAISE EXCEPTION 'FAIL: fee_amount change after start should be rejected'; END IF;

        v_err := false;
        BEGIN
            UPDATE reservation.reservation SET payment_mode = 'PAY_ON_SITE' WHERE id = 'lc_running';
        EXCEPTION
            WHEN check_violation THEN v_err := true;
        END;
        IF NOT v_err THEN RAISE EXCEPTION 'FAIL: payment_mode change after start should be rejected'; END IF;
        RAISE NOTICE 'PASS: fee_amount and payment_mode are immutable after the window has started';

        -- ---------------------------------------------------------------
        -- TEST 5: the functions are not callable by PUBLIC roles
        -- ---------------------------------------------------------------
        IF NOT has_function_privilege('public', 'reservation.expire_due_holds()', 'EXECUTE')
            AND has_function_privilege('reservation_app', 'reservation.expire_due_holds()', 'EXECUTE') THEN
            RAISE NOTICE 'PASS: lifecycle functions are executable by reservation_app only';
        ELSE
            RAISE EXCEPTION 'FAIL: unexpected EXECUTE privileges on expire_due_holds';
        END IF;

        RAISE NOTICE 'ALL LIFECYCLE TESTS PASSED';
    END
$$;

ROLLBACK;
