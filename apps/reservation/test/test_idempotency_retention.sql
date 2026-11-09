-- reservation.purge_idempotency_keys (ported from the monolith's test_idempotency_retention.sql)
BEGIN;

DO
$$
    DECLARE
        v_n       integer;
        v_err     boolean;
        v_left    integer;
        v_secdef  boolean;
        v_config  text[];
    BEGIN
        -- superuser inserts bypass RLS
        INSERT INTO reservation.idempotency_key (id, provider_id, actor_user_id, operation, key, request_hash, created_at)
        VALUES ('ik_old1', 'ik_prov', 'a', 'CREATE_RESERVATION', 'k-old', 'h', now() - interval '8 days'),
               ('ik_old2', 'ik_prov2', 'a', 'CANCEL_RESERVATION', 'k-old', 'h', now() - interval '30 days'),
               ('ik_new1', 'ik_prov', 'a', 'CREATE_RESERVATION', 'k-new', 'h', now() - interval '6 days'),
               ('ik_new2', 'ik_prov2', 'a', 'CREATE_RESERVATION', 'k-new', 'h', now());

        -- the function is SECURITY DEFINER with a fixed search_path
        SELECT p.prosecdef, p.proconfig
        INTO v_secdef, v_config
        FROM pg_proc p
        WHERE p.oid = 'reservation.purge_idempotency_keys(interval)'::regprocedure;
        IF v_secdef AND v_config IS NOT NULL AND 'search_path=reservation, pg_temp' = ANY (v_config) THEN
            RAISE NOTICE 'PASS: purge_idempotency_keys is SECURITY DEFINER with a fixed search_path';
        ELSE
            RAISE EXCEPTION 'FAIL: purge_idempotency_keys must be SECURITY DEFINER with search_path = reservation, pg_temp (got %, %)', v_secdef, v_config;
        END IF;

        -- PUBLIC cannot execute it, the app role can
        IF NOT has_function_privilege('public', 'reservation.purge_idempotency_keys(interval)', 'EXECUTE')
            AND has_function_privilege('reservation_app', 'reservation.purge_idempotency_keys(interval)', 'EXECUTE') THEN
            RAISE NOTICE 'PASS: purge_idempotency_keys is executable by reservation_app only';
        ELSE
            RAISE EXCEPTION 'FAIL: purge_idempotency_keys grants are wrong';
        END IF;

        -- as the app role, with no tenant set: deletes old rows of every tenant, keeps recent ones
        SET LOCAL ROLE reservation_app;
        SELECT reservation.purge_idempotency_keys(interval '7 days') INTO v_n;
        RESET ROLE;
        SELECT count(*) INTO v_left FROM reservation.idempotency_key WHERE id LIKE 'ik\_%';
        IF v_n >= 2 AND v_left = 2
            AND NOT EXISTS (SELECT 1 FROM reservation.idempotency_key WHERE id IN ('ik_old1', 'ik_old2'))
            AND (SELECT count(*) FROM reservation.idempotency_key WHERE id IN ('ik_new1', 'ik_new2')) = 2 THEN
            RAISE NOTICE 'PASS: old keys purged across tenants, recent keys kept (% deleted)', v_n;
        ELSE
            RAISE EXCEPTION 'FAIL: purge should delete the 2 old rows and keep the 2 recent ones (deleted %, left %)', v_n, v_left;
        END IF;

        -- a non-positive window is rejected
        v_err := false;
        BEGIN
            PERFORM reservation.purge_idempotency_keys(interval '0');
        EXCEPTION
            WHEN invalid_parameter_value THEN v_err := true;
        END;
        IF v_err THEN
            RAISE NOTICE 'PASS: a zero window is rejected';
        ELSE
            RAISE EXCEPTION 'FAIL: a zero window must be rejected';
        END IF;

        -- the app role cannot DELETE directly (not even with the tenant set)
        PERFORM set_config('app.provider_id', 'ik_prov', true);
        SET LOCAL ROLE reservation_app;
        v_err := false;
        BEGIN
            DELETE FROM reservation.idempotency_key WHERE id = 'ik_new1';
        EXCEPTION
            WHEN insufficient_privilege THEN v_err := true;
        END;
        RESET ROLE;
        IF v_err THEN
            RAISE NOTICE 'PASS: reservation_app cannot DELETE from idempotency_key';
        ELSE
            RAISE EXCEPTION 'FAIL: reservation_app must not be able to DELETE from idempotency_key';
        END IF;
    END
$$;

ROLLBACK;
