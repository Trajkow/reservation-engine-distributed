-- RLS isolation, app-role grants, SECURITY DEFINER hygiene. Runs as superuser inside BEGIN ... ROLLBACK.
BEGIN;

-- Seed past RLS (superuser): two providers.
INSERT INTO payment.payment (id, provider_id, reservation_id, consumer_id, checkout_ref, provider, provider_session_id,
                             amount, fee_amount, currency, correlation_id)
VALUES ('pa', 'provA', 'resA', 'consA', 'refA', 'mockpay', 'cs_A', 100.00, 10.00, 'EUR', gen_random_uuid()),
       ('pb', 'provB', 'resB', 'consB', 'refB', 'mockpay', 'cs_B', 50.00, 0.00, 'MKD', gen_random_uuid());
INSERT INTO payment.provider_refund (id, provider_id, payment_id, amount, currency)
VALUES ('ra', 'provA', 'pa', 100.00, 'EUR'),
       ('rb', 'provB', 'pb', 50.00, 'MKD');
INSERT INTO payment.ledger (id, provider_id, consumer_id, payment_id, reservation_id, amount, platform_fee, service_cost,
                            currency, status)
VALUES ('la', 'provA', 'consA', 'pa', 'resA', 100.00, 10.00, 90.00, 'EUR', 'PENDING'),
       ('lb', 'provB', 'consB', 'pb', 'resB', 50.00, 0.00, 50.00, 'MKD', 'PENDING');
INSERT INTO payment.reservation_closure (reservation_id, provider_id, status)
VALUES ('resX', 'provA', 'EXPIRED'),
       ('resY', 'provB', 'CANCELLED');

DO
$$
    DECLARE
        v_n    integer;
        v_err  boolean;
        v_prov text;
        v_bad  text;
        r      record;
    BEGIN
        IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'payment_app' AND (rolsuper OR rolbypassrls OR rolcreaterole OR rolcreatedb)) THEN
            RAISE EXCEPTION 'FAIL: payment_app must be an unprivileged role';
        END IF;

        SET LOCAL ROLE payment_app;

        -- no tenant set: nothing visible
        SELECT count(*) INTO v_n FROM payment.payment;
        IF v_n <> 0 THEN RAISE EXCEPTION 'FAIL: payment visible without a tenant (%)', v_n; END IF;
        SELECT count(*) INTO v_n FROM payment.ledger;
        IF v_n <> 0 THEN RAISE EXCEPTION 'FAIL: ledger visible without a tenant (%)', v_n; END IF;
        SELECT count(*) INTO v_n FROM payment.reservation_closure;
        IF v_n <> 0 THEN RAISE EXCEPTION 'FAIL: reservation_closure visible without a tenant (%)', v_n; END IF;
        SELECT count(*) INTO v_n FROM payment.provider_refund;
        IF v_n <> 0 THEN RAISE EXCEPTION 'FAIL: provider_refund visible without a tenant (%)', v_n; END IF;

        -- tenant A sees only A
        PERFORM set_config('app.provider_id', 'provA', true);
        SELECT count(*) INTO v_n FROM payment.payment;
        IF v_n <> 1 THEN RAISE EXCEPTION 'FAIL: provA should see exactly its payment, saw %', v_n; END IF;
        SELECT count(*) INTO v_n FROM payment.ledger WHERE provider_id <> 'provA';
        IF v_n <> 0 THEN RAISE EXCEPTION 'FAIL: provA sees foreign ledger rows'; END IF;
        SELECT count(*) INTO v_n FROM payment.reservation_closure;
        IF v_n <> 1 THEN RAISE EXCEPTION 'FAIL: provA should see exactly its closure, saw %', v_n; END IF;
        SELECT count(*) INTO v_n FROM payment.provider_refund WHERE provider_id <> 'provA';
        IF v_n <> 0 THEN RAISE EXCEPTION 'FAIL: provA sees foreign provider_refund rows'; END IF;
        SELECT count(*) INTO v_n FROM payment.provider_refund;
        IF v_n <> 1 THEN RAISE EXCEPTION 'FAIL: provA should see exactly its refund, saw %', v_n; END IF;
        RAISE NOTICE 'PASS: RLS isolates payment, ledger, reservation_closure and provider_refund per provider';

        -- cannot write another tenant's rows (WITH CHECK)
        v_err := false;
        BEGIN
            INSERT INTO payment.payment (id, provider_id, reservation_id, consumer_id, amount, currency, correlation_id)
            VALUES ('p_x', 'provB', 'res_x', 'consA', 1.00, 'EUR', gen_random_uuid());
        EXCEPTION WHEN insufficient_privilege THEN v_err := true; END;
        IF NOT v_err THEN RAISE EXCEPTION 'FAIL: provA must not insert a payment for provB'; END IF;
        v_err := false;
        BEGIN
            INSERT INTO payment.ledger (id, provider_id, consumer_id, payment_id, reservation_id, amount, platform_fee,
                                        service_cost, currency, status)
            VALUES ('l_x', 'provB', 'consB', 'pb', 'resB', 1.00, 0, 1.00, 'MKD', 'FAILED');
        EXCEPTION WHEN insufficient_privilege THEN v_err := true; END;
        IF NOT v_err THEN RAISE EXCEPTION 'FAIL: provA must not insert a ledger row for provB'; END IF;
        v_err := false;
        BEGIN
            INSERT INTO payment.provider_refund (id, provider_id, payment_id, amount, currency)
            VALUES ('r_x', 'provB', 'pb', 1.00, 'MKD');
        EXCEPTION WHEN insufficient_privilege THEN v_err := true; END;
        IF NOT v_err THEN RAISE EXCEPTION 'FAIL: provA must not insert a provider_refund for provB'; END IF;
        RAISE NOTICE 'PASS: cross-tenant inserts rejected';

        -- cross-tenant UPDATE touches nothing
        UPDATE payment.payment SET status = 'FAILED' WHERE id = 'pb';
        GET DIAGNOSTICS v_n = ROW_COUNT;
        IF v_n <> 0 THEN RAISE EXCEPTION 'FAIL: provA updated provB''s payment'; END IF;
        RAISE NOTICE 'PASS: cross-tenant update affects 0 rows';

        -- allowed columns: status (and updated_at); not amount; no DELETE on anything
        UPDATE payment.payment SET status = 'SUCCEEDED', updated_at = now() WHERE id = 'pa';
        RAISE NOTICE 'PASS: payment_app can update status and updated_at';
        UPDATE payment.payment
        SET provider_session_id = 'cs_A2', checkout_url = 'http://x/checkout/cs_A2', provider_payment_id = 'pi_1',
            checkout_last_error = NULL, provider = 'mockpay'
        WHERE id = 'pa';
        RAISE NOTICE 'PASS: payment_app can set the checkout result and the provider payment id';
        v_err := false;
        BEGIN
            UPDATE payment.payment SET checkout_attempts = 0 WHERE id = 'pa';
        EXCEPTION WHEN insufficient_privilege THEN v_err := true; END;
        IF NOT v_err THEN RAISE EXCEPTION 'FAIL: payment_app must not touch checkout_attempts (only the claim function does)'; END IF;
        UPDATE payment.provider_refund SET status = 'SUBMITTED', provider_refund_id = 're_1', last_error = NULL, updated_at = now() WHERE id = 'ra';
        UPDATE payment.provider_refund SET status = 'SUCCEEDED' WHERE id = 'rb';
        GET DIAGNOSTICS v_n = ROW_COUNT;
        IF v_n <> 0 THEN RAISE EXCEPTION 'FAIL: provA updated provB''s provider_refund'; END IF;
        v_err := false;
        BEGIN
            UPDATE payment.provider_refund SET amount = 1.00 WHERE id = 'ra';
        EXCEPTION WHEN insufficient_privilege THEN v_err := true; END;
        IF NOT v_err THEN RAISE EXCEPTION 'FAIL: payment_app must not update provider_refund.amount'; END IF;
        v_err := false;
        BEGIN
            UPDATE payment.provider_refund SET attempts = 0 WHERE id = 'ra';
        EXCEPTION WHEN insufficient_privilege THEN v_err := true; END;
        IF NOT v_err THEN RAISE EXCEPTION 'FAIL: payment_app must not update provider_refund.attempts'; END IF;
        v_err := false;
        BEGIN
            DELETE FROM payment.provider_refund WHERE id = 'ra';
        EXCEPTION WHEN insufficient_privilege THEN v_err := true; END;
        IF NOT v_err THEN RAISE EXCEPTION 'FAIL: payment_app must not delete provider_refund rows'; END IF;
        RAISE NOTICE 'PASS: column-level UPDATE on provider_refund, no DELETE, no cross-tenant update';
        v_err := false;
        BEGIN
            UPDATE payment.payment SET amount = 999.00 WHERE id = 'pa';
        EXCEPTION WHEN insufficient_privilege THEN v_err := true; END;
        IF NOT v_err THEN RAISE EXCEPTION 'FAIL: payment_app must not update amount'; END IF;
        v_err := false;
        BEGIN
            UPDATE payment.payment SET checkout_ref = 'hijack' WHERE id = 'pa';
        EXCEPTION WHEN insufficient_privilege THEN v_err := true; END;
        IF NOT v_err THEN RAISE EXCEPTION 'FAIL: payment_app must not update checkout_ref'; END IF;
        v_err := false;
        BEGIN
            DELETE FROM payment.payment WHERE id = 'pa';
        EXCEPTION WHEN insufficient_privilege THEN v_err := true; END;
        IF NOT v_err THEN RAISE EXCEPTION 'FAIL: payment_app must not delete payments'; END IF;
        v_err := false;
        BEGIN
            UPDATE payment.ledger SET amount = 1.00 WHERE id = 'la';
        EXCEPTION WHEN insufficient_privilege THEN v_err := true; END;
        IF NOT v_err THEN RAISE EXCEPTION 'FAIL: payment_app must not have UPDATE on ledger'; END IF;
        v_err := false;
        BEGIN
            DELETE FROM payment.ledger WHERE id = 'la';
        EXCEPTION WHEN insufficient_privilege THEN v_err := true; END;
        IF NOT v_err THEN RAISE EXCEPTION 'FAIL: payment_app must not have DELETE on ledger'; END IF;
        v_err := false;
        BEGIN
            UPDATE payment.webhook_event SET outcome = 'x';
        EXCEPTION WHEN insufficient_privilege THEN v_err := true; END;
        IF NOT v_err THEN RAISE EXCEPTION 'FAIL: payment_app must not update webhook_event'; END IF;
        RAISE NOTICE 'PASS: column-level UPDATE on payment, no UPDATE/DELETE on ledger or webhook_event';

        -- webhook lookup: tenantless, via the SECURITY DEFINER function only
        PERFORM set_config('app.provider_id', '', true);
        SELECT payment.lookup_provider_by_payment_ref('cs_B') INTO v_prov;
        IF v_prov IS DISTINCT FROM 'provB' THEN
            RAISE EXCEPTION 'FAIL: lookup_provider_by_payment_ref(cs_B) = %', v_prov;
        END IF;
        IF payment.lookup_provider_by_payment_ref('refB') IS NOT NULL THEN
            RAISE EXCEPTION 'FAIL: the lookup is by provider_session_id, not by the legacy checkout_ref';
        END IF;
        IF payment.lookup_provider_by_payment_ref('nope') IS NOT NULL THEN
            RAISE EXCEPTION 'FAIL: lookup of an unknown ref must be NULL';
        END IF;
        SELECT count(*) INTO v_n FROM payment.payment;
        IF v_n <> 0 THEN RAISE EXCEPTION 'FAIL: the lookup policy must not widen payment_app''s own view (%)', v_n; END IF;
        RAISE NOTICE 'PASS: tenantless webhook lookup works through the SECURITY DEFINER function only';

        -- TRUNCATE / TRIGGER / REFERENCES are not granted
        FOR r IN SELECT c.relname
                 FROM pg_class c
                          JOIN pg_namespace n ON n.oid = c.relnamespace
                 WHERE n.nspname = 'payment' AND c.relkind IN ('r', 'p')
            LOOP
                IF has_table_privilege('payment_app', format('payment.%I', r.relname), 'TRUNCATE')
                    OR has_table_privilege('payment_app', format('payment.%I', r.relname), 'TRIGGER')
                    OR has_table_privilege('payment_app', format('payment.%I', r.relname), 'REFERENCES') THEN
                    RAISE EXCEPTION 'FAIL: payment_app has TRUNCATE/TRIGGER/REFERENCES on payment.%', r.relname;
                END IF;
            END LOOP;
        RAISE NOTICE 'PASS: no TRUNCATE/TRIGGER/REFERENCES for payment_app';

        RESET ROLE;

        -- structure: every table with provider_id has ENABLE + FORCE RLS and provider_isolation
        SELECT string_agg(c.relname, ', ')
        INTO v_bad
        FROM pg_attribute a
                 JOIN pg_class c ON c.oid = a.attrelid AND c.relkind IN ('r', 'p')
                 JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'payment'
          AND a.attname = 'provider_id'
          AND NOT a.attisdropped
          AND c.relname <> 'webhook_event' -- tenantless by design: written before the tenant is known, no business data
          AND NOT (c.relrowsecurity AND c.relforcerowsecurity
            AND EXISTS (SELECT 1
                        FROM pg_policy p
                        WHERE p.polrelid = c.oid
                          AND p.polname = 'provider_isolation'
                          AND p.polcmd = '*'
                          AND pg_get_expr(p.polqual, p.polrelid) LIKE '%provider_id%'
                          AND pg_get_expr(p.polwithcheck, p.polrelid) LIKE '%provider_id%'));
        IF v_bad IS NOT NULL THEN
            RAISE EXCEPTION 'FAIL: tenant tables without ENABLE+FORCE RLS and provider_isolation: %', v_bad;
        END IF;
        RAISE NOTICE 'PASS: all tenant tables have ENABLE + FORCE RLS and provider_isolation';

        -- SECURITY DEFINER hygiene: exactly the lookup function, fixed search_path, not executable by PUBLIC
        SELECT string_agg(p.proname, ', ' ORDER BY p.proname)
        INTO v_bad
        FROM pg_proc p
                 JOIN pg_namespace n ON n.oid = p.pronamespace
        WHERE p.prosecdef AND n.nspname IN ('payment', 'public');
        IF v_bad IS DISTINCT FROM 'claim_checkouts, claim_refunds, lookup_provider_by_payment_ref, worker_backlog' THEN
            RAISE EXCEPTION 'FAIL: unexpected SECURITY DEFINER functions: %', v_bad;
        END IF;
        IF EXISTS (SELECT 1
                   FROM pg_proc p
                   WHERE p.prosecdef AND p.pronamespace = 'payment'::regnamespace
                     AND (NOT EXISTS (SELECT 1 FROM unnest(p.proconfig) c WHERE c LIKE 'search_path=%' AND c LIKE '%pg_temp%')
                       OR has_function_privilege('public', p.oid, 'EXECUTE')
                       OR NOT has_function_privilege('payment_app', p.oid, 'EXECUTE'))) THEN
            RAISE EXCEPTION 'FAIL: a SECURITY DEFINER function has a loose search_path or wrong grants';
        END IF;
        RAISE NOTICE 'PASS: SECURITY DEFINER functions have a fixed search_path and restricted EXECUTE';

        -- payment_app owns nothing
        SELECT string_agg(c.relname, ', ')
        INTO v_bad
        FROM pg_class c
                 JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'payment' AND c.relkind IN ('r', 'p') AND pg_get_userbyid(c.relowner) = 'payment_app';
        IF v_bad IS NOT NULL THEN RAISE EXCEPTION 'FAIL: payment_app owns tables: %', v_bad; END IF;
        RAISE NOTICE 'PASS: payment_app owns no tables';
    END
$$;

ROLLBACK;
