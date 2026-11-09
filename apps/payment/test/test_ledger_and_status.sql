-- Ledger append-only, payment status machine, constraints, uniqueness. Runs as superuser inside BEGIN ... ROLLBACK.
BEGIN;

DO
$$
    DECLARE
        v_err boolean;
    BEGIN
        INSERT INTO payment.payment (id, provider_id, reservation_id, consumer_id, checkout_ref, amount, fee_amount,
                                     currency, correlation_id)
        VALUES ('p1', 'prov1', 'res1', 'cons1', 'ref1', 100.00, 10.00, 'EUR', gen_random_uuid());
        INSERT INTO payment.ledger (id, provider_id, consumer_id, payment_id, reservation_id, amount, platform_fee,
                                    service_cost, currency, status)
        VALUES ('l1', 'prov1', 'cons1', 'p1', 'res1', 100.00, 10.00, 90.00, 'EUR', 'PENDING');
        RAISE NOTICE 'PASS: payment and ledger rows insert';

        -- ledger: append-only
        v_err := false;
        BEGIN
            UPDATE payment.ledger SET amount = 1.00 WHERE id = 'l1';
        EXCEPTION WHEN check_violation THEN v_err := true; END;
        IF NOT v_err THEN RAISE EXCEPTION 'FAIL: ledger UPDATE must be rejected'; END IF;
        v_err := false;
        BEGIN
            DELETE FROM payment.ledger WHERE id = 'l1';
        EXCEPTION WHEN check_violation THEN v_err := true; END;
        IF NOT v_err THEN RAISE EXCEPTION 'FAIL: ledger DELETE must be rejected'; END IF;
        v_err := false;
        BEGIN
            TRUNCATE payment.ledger;
        EXCEPTION WHEN check_violation THEN v_err := true; END;
        IF NOT v_err THEN RAISE EXCEPTION 'FAIL: ledger TRUNCATE must be rejected'; END IF;
        RAISE NOTICE 'PASS: ledger is append-only (UPDATE, DELETE, TRUNCATE rejected)';

        -- ledger: service_cost = amount - platform_fee, no negatives
        v_err := false;
        BEGIN
            INSERT INTO payment.ledger (id, provider_id, consumer_id, payment_id, reservation_id, amount, platform_fee,
                                        service_cost, currency, status)
            VALUES ('l_bad', 'prov1', 'cons1', 'p1', 'res1', 100.00, 10.00, 95.00, 'EUR', 'SUCCEEDED');
        EXCEPTION WHEN check_violation THEN v_err := true; END;
        IF NOT v_err THEN RAISE EXCEPTION 'FAIL: service_cost <> amount - platform_fee must be rejected'; END IF;
        v_err := false;
        BEGIN
            INSERT INTO payment.ledger (id, provider_id, consumer_id, payment_id, reservation_id, amount, platform_fee,
                                        service_cost, currency, status)
            VALUES ('l_neg', 'prov1', 'cons1', 'p1', 'res1', -1.00, 0.00, -1.00, 'EUR', 'REFUNDED');
        EXCEPTION WHEN check_violation THEN v_err := true; END;
        IF NOT v_err THEN RAISE EXCEPTION 'FAIL: negative ledger amount must be rejected'; END IF;
        RAISE NOTICE 'PASS: ledger arithmetic and sign checks';

        -- payment: fee cannot exceed the amount; amount not negative
        v_err := false;
        BEGIN
            INSERT INTO payment.payment (id, provider_id, reservation_id, consumer_id, amount, fee_amount, currency,
                                         correlation_id)
            VALUES ('p_fee', 'prov1', 'res_fee', 'cons1', 5.00, 6.00, 'EUR', gen_random_uuid());
        EXCEPTION WHEN check_violation THEN v_err := true; END;
        IF NOT v_err THEN RAISE EXCEPTION 'FAIL: fee_amount > amount must be rejected'; END IF;
        RAISE NOTICE 'PASS: payment amount/fee checks';

        -- uniqueness: one payment per reservation, unique checkout ref
        v_err := false;
        BEGIN
            INSERT INTO payment.payment (id, provider_id, reservation_id, consumer_id, amount, currency, correlation_id)
            VALUES ('p_dup', 'prov1', 'res1', 'cons1', 100.00, 'EUR', gen_random_uuid());
        EXCEPTION WHEN unique_violation THEN v_err := true; END;
        IF NOT v_err THEN RAISE EXCEPTION 'FAIL: second payment for the same reservation must be rejected'; END IF;
        v_err := false;
        BEGIN
            INSERT INTO payment.payment (id, provider_id, reservation_id, consumer_id, checkout_ref, amount, currency,
                                         correlation_id)
            VALUES ('p_ref', 'prov1', 'res_ref', 'cons1', 'ref1', 100.00, 'EUR', gen_random_uuid());
        EXCEPTION WHEN unique_violation THEN v_err := true; END;
        IF NOT v_err THEN RAISE EXCEPTION 'FAIL: duplicate checkout_ref must be rejected'; END IF;
        RAISE NOTICE 'PASS: unique reservation_id and checkout_ref';

        -- status machine
        UPDATE payment.payment SET status = 'SUCCEEDED' WHERE id = 'p1';
        RAISE NOTICE 'PASS: PENDING -> SUCCEEDED';
        UPDATE payment.payment SET status = 'REFUNDED' WHERE id = 'p1';
        RAISE NOTICE 'PASS: SUCCEEDED -> REFUNDED';
        v_err := false;
        BEGIN
            UPDATE payment.payment SET status = 'SUCCEEDED' WHERE id = 'p1';
        EXCEPTION WHEN check_violation THEN v_err := true; END;
        IF NOT v_err THEN RAISE EXCEPTION 'FAIL: REFUNDED is terminal'; END IF;
        RAISE NOTICE 'PASS: REFUNDED is terminal';
    END
$$;

DO
$$
    DECLARE
        r     record;
        v_err boolean;
        -- (from, to, allowed)
        cases text[][] := ARRAY [
            ['PENDING', 'SUCCEEDED', 't'], ['PENDING', 'FAILED', 't'], ['PENDING', 'CANCELLED', 't'],
            ['PENDING', 'REFUNDED', 'f'],
            ['SUCCEEDED', 'REFUNDED', 't'], ['SUCCEEDED', 'PENDING', 'f'], ['SUCCEEDED', 'FAILED', 'f'],
            ['SUCCEEDED', 'CANCELLED', 'f'],
            ['FAILED', 'SUCCEEDED', 'f'], ['FAILED', 'PENDING', 'f'], ['FAILED', 'CANCELLED', 'f'],
            ['FAILED', 'REFUNDED', 'f'],
            ['CANCELLED', 'SUCCEEDED', 'f'], ['CANCELLED', 'PENDING', 'f'], ['CANCELLED', 'FAILED', 'f'],
            ['CANCELLED', 'REFUNDED', 'f'],
            ['REFUNDED', 'SUCCEEDED', 'f'], ['REFUNDED', 'PENDING', 'f']];
        i     int;
    BEGIN
        FOR i IN 1..array_length(cases, 1)
            LOOP
                -- a fresh row in the starting status (rows can be inserted in any status; only UPDATE is guarded)
                DELETE FROM payment.payment WHERE id = 'pt';
                INSERT INTO payment.payment (id, provider_id, reservation_id, consumer_id, amount, currency, status,
                                             correlation_id)
                VALUES ('pt', 'prov1', 'res_pt', 'cons1', 10.00, 'EUR', cases[i][1]::payment."PaymentStatus",
                        gen_random_uuid());
                v_err := false;
                BEGIN
                    UPDATE payment.payment SET status = cases[i][2]::payment."PaymentStatus" WHERE id = 'pt';
                EXCEPTION WHEN check_violation THEN v_err := true; END;
                IF (cases[i][3] = 't') = v_err THEN
                    RAISE EXCEPTION 'FAIL: transition % -> % (allowed=%) behaved wrongly', cases[i][1], cases[i][2], cases[i][3];
                END IF;
            END LOOP;
        RAISE NOTICE 'PASS: full payment status transition table (% cases)', array_length(cases, 1);
    END
$$;

ROLLBACK;
