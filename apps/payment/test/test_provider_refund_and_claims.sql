-- provider_refund constraints and the worker claim functions (SECURITY DEFINER, cross-tenant, leases).
-- Runs as superuser inside BEGIN ... ROLLBACK; the claim calls run as payment_app with NO tenant set.
BEGIN;

-- The database may hold rows of earlier test runs: park them (rolled back at the end) and remember the baseline counts.
UPDATE payment.payment SET checkout_next_at = now() + interval '1 day';
UPDATE payment.provider_refund SET next_attempt_at = now() + interval '1 day';
CREATE TEMP TABLE baseline AS SELECT * FROM payment.worker_backlog();
GRANT SELECT ON baseline TO payment_app;

INSERT INTO payment.payment (id, provider_id, reservation_id, consumer_id, provider, provider_session_id, amount, fee_amount,
                             currency, status, correlation_id)
VALUES ('c1', 'provA', 'rc1', 'cons', 'mockpay', NULL, 10.00, 1.00, 'EUR', 'PENDING', gen_random_uuid()),
       ('c2', 'provB', 'rc2', 'cons', 'mockpay', NULL, 20.00, 2.00, 'EUR', 'PENDING', gen_random_uuid()),
       ('c3', 'provA', 'rc3', 'cons', 'mockpay', 'cs_3', 30.00, 3.00, 'EUR', 'PENDING', gen_random_uuid()),   -- already has a session
       ('c4', 'provA', 'rc4', 'cons', 'mockpay', NULL, 40.00, 4.00, 'EUR', 'CANCELLED', gen_random_uuid()),   -- closed: no checkout
       ('c5', 'provB', 'rc5', 'cons', 'stripe', NULL, 50.00, 5.00, 'EUR', 'PENDING', gen_random_uuid()),      -- other provider
       ('s1', 'provA', 'rs1', 'cons', 'mockpay', 'cs_s1', 60.00, 6.00, 'EUR', 'REFUNDED', gen_random_uuid()),
       ('s2', 'provB', 'rs2', 'cons', 'mockpay', 'cs_s2', 70.00, 7.00, 'EUR', 'REFUNDED', gen_random_uuid()),
       ('s3', 'provB', 'rs3', 'cons', 'mockpay', 'cs_s3', 80.00, 8.00, 'EUR', 'REFUNDED', gen_random_uuid());
INSERT INTO payment.provider_refund (id, provider_id, payment_id, amount, currency, status, next_attempt_at)
VALUES ('r1', 'provA', 's1', 60.00, 'EUR', 'PENDING', now() - interval '1 minute'),
       ('r2', 'provB', 's2', 70.00, 'EUR', 'PENDING', now() - interval '1 minute'),
       ('r3', 'provB', 's3', 80.00, 'EUR', 'SUBMITTED', now() - interval '1 minute');

DO
$$
    DECLARE
        v_n    integer;
        v_err  boolean;
        v_ids  text;
        v_att  integer;
        v_wait double precision;
    BEGIN
        -- table constraints ------------------------------------------------------------------------------------------
        v_err := false;
        BEGIN
            INSERT INTO payment.provider_refund (id, provider_id, payment_id, amount, currency) VALUES ('r_dup', 'provA', 's1', 1.00, 'EUR');
        EXCEPTION WHEN unique_violation THEN v_err := true; END;
        IF NOT v_err THEN RAISE EXCEPTION 'FAIL: a payment may have only one provider_refund'; END IF;
        v_err := false;
        BEGIN
            INSERT INTO payment.provider_refund (id, provider_id, payment_id, amount, currency) VALUES ('r_fk', 'provB', 'c1', 1.00, 'EUR');
        EXCEPTION WHEN foreign_key_violation THEN v_err := true; END;
        IF NOT v_err THEN RAISE EXCEPTION 'FAIL: provider_refund must reference a payment of the same provider'; END IF;
        v_err := false;
        BEGIN
            INSERT INTO payment.provider_refund (id, provider_id, payment_id, amount, currency) VALUES ('r_neg', 'provA', 'c1', -1.00, 'EUR');
        EXCEPTION WHEN check_violation THEN v_err := true; END;
        IF NOT v_err THEN RAISE EXCEPTION 'FAIL: negative refund amount must be rejected'; END IF;
        v_err := false;
        BEGIN
            UPDATE payment.provider_refund SET provider_refund_id = 're_same' WHERE id = 'r1';
            UPDATE payment.provider_refund SET provider_refund_id = 're_same' WHERE id = 'r2';
        EXCEPTION WHEN unique_violation THEN v_err := true; END;
        IF NOT v_err THEN RAISE EXCEPTION 'FAIL: provider_refund_id must be unique'; END IF;
        RAISE NOTICE 'PASS: provider_refund constraints';
    END
$$;

-- the unique violation above aborted nothing outside its sub-block; reset the value for the claims below
UPDATE payment.provider_refund SET provider_refund_id = NULL;

DO
$$
    DECLARE
        v_n    integer;
        v_ids  text;
        v_att  integer;
        v_wait double precision;
    BEGIN
        SET LOCAL ROLE payment_app;
        PERFORM set_config('app.provider_id', '', true);

        -- claim_checkouts: all tenants, PENDING + no session + active provider only ------------------------------------
        SELECT string_agg(id, ',' ORDER BY id) INTO v_ids FROM payment.claim_checkouts('mockpay', 10, 1000, 60000);
        IF v_ids IS DISTINCT FROM 'c1,c2' THEN
            RAISE EXCEPTION 'FAIL: claim_checkouts should return c1,c2 (got %)', v_ids;
        END IF;
        RAISE NOTICE 'PASS: claim_checkouts spans tenants and skips sessions, closed payments and other providers';

        -- the claim is a lease: attempts bumped, next_at pushed by base * 2^attempts, nothing due right after
        RESET ROLE;
        SELECT checkout_attempts, extract(epoch FROM checkout_next_at - now()) INTO v_att, v_wait
        FROM payment.payment WHERE id = 'c1';
        IF v_att <> 1 OR v_wait < 0.5 OR v_wait > 1.5 THEN
            RAISE EXCEPTION 'FAIL: first lease should be ~1 s with attempts=1 (attempts=%, wait=%)', v_att, v_wait;
        END IF;
        SET LOCAL ROLE payment_app;
        SELECT count(*) INTO v_n FROM payment.claim_checkouts('mockpay', 10, 1000, 60000);
        IF v_n <> 0 THEN RAISE EXCEPTION 'FAIL: a leased checkout must not be claimed again (%)', v_n; END IF;
        RAISE NOTICE 'PASS: claim_checkouts leases the row (attempts, backoff)';

        -- backoff doubles and is capped
        RESET ROLE;
        UPDATE payment.payment SET checkout_next_at = now() - interval '1 second' WHERE id = 'c1';
        SET LOCAL ROLE payment_app;
        PERFORM 1 FROM payment.claim_checkouts('mockpay', 1, 1000, 1500);
        RESET ROLE;
        SELECT extract(epoch FROM checkout_next_at - now()) INTO v_wait FROM payment.payment WHERE id = 'c1';
        IF v_wait < 1.0 OR v_wait > 1.6 THEN RAISE EXCEPTION 'FAIL: backoff must be capped at max (wait=%)', v_wait; END IF;
        RAISE NOTICE 'PASS: backoff is capped';

        -- limit
        UPDATE payment.payment SET checkout_next_at = now() - interval '1 second' WHERE id IN ('c1', 'c2');
        SET LOCAL ROLE payment_app;
        SELECT count(*) INTO v_n FROM payment.claim_checkouts('mockpay', 1, 1000, 60000);
        IF v_n <> 1 THEN RAISE EXCEPTION 'FAIL: claim_checkouts must honour the limit (%)', v_n; END IF;

        -- claim_refunds: PENDING only (SUBMITTED waits for the webhook), session id of the payment included ----------
        SELECT string_agg(id, ',' ORDER BY id) INTO v_ids FROM payment.claim_refunds('mockpay', 10, 1000, 60000);
        IF v_ids IS DISTINCT FROM 'r1,r2' THEN RAISE EXCEPTION 'FAIL: claim_refunds should return r1,r2 (got %)', v_ids; END IF;
        RESET ROLE;
        SELECT attempts INTO v_att FROM payment.provider_refund WHERE id = 'r1';
        IF v_att <> 1 THEN RAISE EXCEPTION 'FAIL: claim_refunds must bump attempts'; END IF;
        SET LOCAL ROLE payment_app;
        SELECT count(*) INTO v_n FROM payment.claim_refunds('mockpay', 10, 1000, 60000);
        IF v_n <> 0 THEN RAISE EXCEPTION 'FAIL: a leased refund must not be claimed again'; END IF;
        SELECT count(*) INTO v_n FROM payment.claim_refunds('stripe', 10, 1000, 60000);
        IF v_n <> 0 THEN RAISE EXCEPTION 'FAIL: refunds of mockpay payments must not be claimed by the stripe provider'; END IF;
        IF (SELECT count(*) FROM (SELECT * FROM payment.claim_refunds('mockpay', 10, 1000, 60000)) x) <> 0 THEN
            RAISE EXCEPTION 'FAIL: unexpected claim';
        END IF;
        RAISE NOTICE 'PASS: claim_refunds spans tenants, leases rows, respects the provider';

        -- the app role still sees nothing without a tenant
        SELECT count(*) INTO v_n FROM payment.provider_refund;
        IF v_n <> 0 THEN RAISE EXCEPTION 'FAIL: the claim functions must not widen payment_app''s view (%)', v_n; END IF;

        -- worker_backlog: counts only
        RESET ROLE;
        UPDATE payment.provider_refund SET status = 'PENDING' WHERE id = 'r1';
        SET LOCAL ROLE payment_app;
        SELECT w.pending_checkouts - b.pending_checkouts, w.pending_refunds - b.pending_refunds INTO v_n, v_att
        FROM payment.worker_backlog() w, baseline b;
        IF v_n <> 3 OR v_att <> 2 THEN
            RAISE EXCEPTION 'FAIL: worker_backlog delta = (checkouts %, refunds %), expected (3, 2)', v_n, v_att;
        END IF;
        IF (SELECT w.submitted_refunds - b.submitted_refunds FROM payment.worker_backlog() w, baseline b) <> 1 THEN
            RAISE EXCEPTION 'FAIL: submitted_refunds';
        END IF;
        RAISE NOTICE 'PASS: worker_backlog counts across tenants';
        RESET ROLE;
    END
$$;

ROLLBACK;
