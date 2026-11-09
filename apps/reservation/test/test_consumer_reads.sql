-- consumer_reservations() (reads the booking snapshots) and rating guards
-- (ported from the monolith's test_consumer_reads.sql)
BEGIN;

DO
$$
    DECLARE
        v_err boolean;
        v_n integer;
        v_row record;
    BEGIN
        -- c1 has reservations at both providers, c2 has one at p1.
        INSERT INTO reservation.reservation (id, provider_id, consumer_id, provider_slug, provider_name, price, currency, payment_mode, status, booking_window, buffer_minutes)
        VALUES ('cr_r1', 'cr_p1', 'cr_c1', 'cr-one', 'Provider One', 15, 'EUR', 'PAY_ON_SITE', 'CONFIRMED',
                tstzrange(NOW() + interval '2 days', NOW() + interval '2 days 45 minutes', '[)'), 15),
               ('cr_r2', 'cr_p2', 'cr_c1', 'cr-two', 'Provider Two', 20, 'MKD', 'PAY_UPFRONT', 'PENDING',
                tstzrange(NOW() + interval '1 day', NOW() + interval '1 day 1 hour', '[)'), 0),
               ('cr_r3', 'cr_p1', 'cr_c2', 'cr-one', 'Provider One', 10, 'EUR', 'FREE', 'CONFIRMED',
                tstzrange(NOW() + interval '5 days', NOW() + interval '5 days 30 minutes', '[)'), 0);
        INSERT INTO reservation.reservation_service (id, provider_id, reservation_id, service_id, title, duration, price, currency, created_at, updated_at)
        VALUES ('cr_rs1', 'cr_p1', 'cr_r1', 'cr_s1', 'Beta', 30, 10, 'EUR', NOW(), NOW()),
               ('cr_rs1b', 'cr_p1', 'cr_r1', 'cr_s1b', 'Alpha', 30, 5, 'EUR', NOW(), NOW()),
               ('cr_rs2', 'cr_p2', 'cr_r2', 'cr_s2', 'Gamma', 60, 20, 'MKD', NOW(), NOW()),
               ('cr_rs3', 'cr_p1', 'cr_r3', 'cr_s1', 'Beta', 30, 10, 'EUR', NOW(), NOW());

        -- ---------------------------------------------------------------
        -- TEST 1: only that consumer's rows, across two providers, ordered by start
        -- ---------------------------------------------------------------
        SELECT count(*) INTO v_n
        FROM reservation.consumer_reservations('cr_c1', NOW(), NOW() + interval '30 days');
        IF v_n = 2 AND NOT EXISTS (SELECT 1 FROM reservation.consumer_reservations('cr_c1', NOW(), NOW() + interval '30 days') WHERE id = 'cr_r3')
           AND (SELECT array_agg(id ORDER BY start_at) FROM reservation.consumer_reservations('cr_c1', NOW(), NOW() + interval '30 days')) = ARRAY ['cr_r2', 'cr_r1'] THEN
            RAISE NOTICE 'PASS: consumer_reservations returns only the consumer''s rows across providers, ordered';
        ELSE
            RAISE EXCEPTION 'FAIL: consumer_reservations returned % rows / wrong set', v_n;
        END IF;

        IF (SELECT count(*) FROM reservation.consumer_reservations('cr_nobody', NOW(), NOW() + interval '30 days')) = 0 THEN
            RAISE NOTICE 'PASS: unknown consumer sees nothing';
        ELSE
            RAISE EXCEPTION 'FAIL: unknown consumer saw rows';
        END IF;

        -- ---------------------------------------------------------------
        -- TEST 2: columns (provider snapshot, end without buffer, services, rated)
        -- ---------------------------------------------------------------
        SELECT * INTO v_row FROM reservation.consumer_reservations('cr_c1', NOW(), NOW() + interval '30 days') WHERE id = 'cr_r1';
        IF v_row.provider_slug = 'cr-one' AND v_row.provider_name = 'Provider One' AND v_row.provider_id = 'cr_p1'
           AND v_row.end_at = v_row.start_at + interval '30 minutes'
           AND v_row.status = 'CONFIRMED' AND v_row.price = 15 AND v_row.currency = 'EUR' AND v_row.rated = false
           AND v_row.payment_mode = 'PAY_ON_SITE'
           AND v_row.services = '[{"id": "cr_s1b", "title": "Alpha"}, {"id": "cr_s1", "title": "Beta"}]'::jsonb THEN
            RAISE NOTICE 'PASS: provider, end_at (buffer excluded), sorted services and rated flag';
        ELSE
            RAISE EXCEPTION 'FAIL: unexpected row %', row_to_json(v_row);
        END IF;

        IF (SELECT currency FROM reservation.consumer_reservations('cr_c1', NOW(), NOW() + interval '30 days') WHERE id = 'cr_r2') = 'MKD'
           AND (SELECT payment_mode FROM reservation.consumer_reservations('cr_c1', NOW(), NOW() + interval '30 days') WHERE id = 'cr_r2') = 'PAY_UPFRONT' THEN
            RAISE NOTICE 'PASS: consumer_reservations returns each reservation''s currency and payment mode';
        ELSE
            RAISE EXCEPTION 'FAIL: consumer_reservations did not return the MKD currency / payment mode';
        END IF;

        -- ---------------------------------------------------------------
        -- TEST 3: filters
        -- ---------------------------------------------------------------
        IF (SELECT count(*) FROM reservation.consumer_reservations('cr_c1', NOW(), NOW() + interval '30 days', ARRAY ['PENDING'])) = 1
           AND (SELECT count(*) FROM reservation.consumer_reservations('cr_c1', NOW(), NOW() + interval '30 days', ARRAY ['CANCELLED'])) = 0
           AND (SELECT count(*) FROM reservation.consumer_reservations('cr_c1', NOW() + interval '3 days', NOW() + interval '30 days')) = 0 THEN
            RAISE NOTICE 'PASS: status and window filters';
        ELSE
            RAISE EXCEPTION 'FAIL: filters did not behave';
        END IF;

        -- ---------------------------------------------------------------
        -- TEST 4: callable as the app role without a tenant (it is SECURITY DEFINER), not by PUBLIC
        -- ---------------------------------------------------------------
        SET LOCAL ROLE reservation_app;
        SELECT count(*) INTO v_n FROM reservation.consumer_reservations('cr_c1', NOW(), NOW() + interval '30 days');
        RESET ROLE;
        IF v_n = 2 THEN
            RAISE NOTICE 'PASS: reservation_app reads across providers through the function';
        ELSE
            RAISE EXCEPTION 'FAIL: reservation_app got % rows', v_n;
        END IF;
        IF NOT has_function_privilege('public', 'reservation.consumer_reservations(text, timestamptz, timestamptz, text[])', 'EXECUTE') THEN
            RAISE NOTICE 'PASS: PUBLIC cannot execute consumer_reservations';
        ELSE
            RAISE EXCEPTION 'FAIL: PUBLIC can execute consumer_reservations';
        END IF;

        -- ---------------------------------------------------------------
        -- TEST 5: ratings only for COMPLETED reservations
        -- ---------------------------------------------------------------
        v_err := false;
        BEGIN
            INSERT INTO reservation.rating (id, provider_id, reservation_id, score, created_at, updated_at)
            VALUES ('cr_rt_bad', 'cr_p1', 'cr_r1', 5, NOW(), NOW());
        EXCEPTION
            WHEN check_violation THEN v_err := true;
        END;
        IF v_err THEN
            RAISE NOTICE 'PASS: rating a CONFIRMED reservation rejected';
        ELSE
            RAISE EXCEPTION 'FAIL: rating a CONFIRMED reservation should be rejected';
        END IF;

        ALTER TABLE reservation.reservation DISABLE TRIGGER trg_guard_reservation_insert;
        INSERT INTO reservation.reservation (id, provider_id, consumer_id, provider_slug, provider_name, price, status, booking_window)
        VALUES ('cr_done', 'cr_p1', 'cr_c1', 'cr-one', 'Provider One', 10, 'CONFIRMED',
                tstzrange(NOW() - interval '3 hours', NOW() - interval '2 hours', '[)'));
        ALTER TABLE reservation.reservation ENABLE TRIGGER trg_guard_reservation_insert;
        UPDATE reservation.reservation SET status = 'COMPLETED' WHERE id = 'cr_done';

        INSERT INTO reservation.rating (id, provider_id, reservation_id, score, comment, created_at, updated_at)
        VALUES ('cr_rt', 'cr_p1', 'cr_done', 4, 'nice', NOW(), NOW());
        RAISE NOTICE 'PASS: rating a COMPLETED reservation allowed';

        IF (SELECT rated FROM reservation.consumer_reservations('cr_c1', NOW() - interval '1 day', NOW() + interval '1 day') WHERE id = 'cr_done') THEN
            RAISE NOTICE 'PASS: rated flag turns true after rating';
        ELSE
            RAISE EXCEPTION 'FAIL: rated flag should be true';
        END IF;

        v_err := false;
        BEGIN
            INSERT INTO reservation.rating (id, provider_id, reservation_id, score, created_at, updated_at)
            VALUES ('cr_rt2', 'cr_p1', 'cr_done', 5, NOW(), NOW());
        EXCEPTION
            WHEN unique_violation THEN v_err := true;
        END;
        IF v_err THEN
            RAISE NOTICE 'PASS: second rating for the same reservation rejected';
        ELSE
            RAISE EXCEPTION 'FAIL: second rating should be rejected';
        END IF;

        v_err := false;
        BEGIN
            INSERT INTO reservation.rating (id, provider_id, reservation_id, score, created_at, updated_at)
            VALUES ('cr_rt_score', 'cr_p1', 'cr_done', 6, NOW(), NOW());
        EXCEPTION
            WHEN check_violation OR unique_violation THEN v_err := true;
        END;
        IF NOT v_err THEN RAISE EXCEPTION 'FAIL: score above 5 should be rejected'; END IF;

        -- ---------------------------------------------------------------
        -- TEST 6: reservation_app cannot update or delete ratings, but can select and insert
        -- ---------------------------------------------------------------
        SET LOCAL ROLE reservation_app;
        PERFORM set_config('app.provider_id', 'cr_p1', true);

        v_err := false;
        BEGIN
            UPDATE reservation.rating SET score = 1 WHERE id = 'cr_rt';
        EXCEPTION
            WHEN insufficient_privilege THEN v_err := true;
        END;
        IF NOT v_err THEN RAISE EXCEPTION 'FAIL: reservation_app should not UPDATE ratings'; END IF;

        v_err := false;
        BEGIN
            DELETE FROM reservation.rating WHERE id = 'cr_rt';
        EXCEPTION
            WHEN insufficient_privilege THEN v_err := true;
        END;
        IF NOT v_err THEN RAISE EXCEPTION 'FAIL: reservation_app should not DELETE ratings'; END IF;

        SELECT count(*) INTO v_n FROM reservation.rating;
        RESET ROLE;
        IF v_n = 1 THEN
            RAISE NOTICE 'PASS: reservation_app cannot update or delete ratings (SELECT works)';
        ELSE
            RAISE EXCEPTION 'FAIL: reservation_app should select 1 rating, got %', v_n;
        END IF;

        RAISE NOTICE 'ALL CONSUMER READ TESTS PASSED';
    END
$$;

ROLLBACK;
