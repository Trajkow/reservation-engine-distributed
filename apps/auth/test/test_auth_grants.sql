-- auth_app must be able to write the Better Auth tables, and only what it needs elsewhere.
-- Run as superuser against auth_test (pnpm test:db).
BEGIN;

INSERT INTO auth."user"(id, name, email, "emailVerified")
VALUES ('ag_u1', 'Auth Grant', 'auth-grant@t.com', false),
       ('ag_u2', 'Auth Grant 2', 'auth-grant2@t.com', false);

SET LOCAL ROLE auth_app;

DO
$$
    DECLARE
        n int;
    BEGIN
        INSERT INTO auth."user"(id, name, email, "emailVerified")
        VALUES ('ag_u3', 'Auth Grant 3', 'auth-grant3@t.com', false);
        RAISE NOTICE 'PASS: auth_app INSERT on auth.user';

        INSERT INTO auth.account(id, "accountId", "providerId", "userId", password)
        VALUES ('ag_a1', 'ag_u1', 'credential', 'ag_u1', 'hash');
        RAISE NOTICE 'PASS: auth_app INSERT on auth.account';

        INSERT INTO auth.session(id, "expiresAt", token, "userId")
        VALUES ('ag_s1', now() + interval '1 day', 'tok-1', 'ag_u1');
        RAISE NOTICE 'PASS: auth_app INSERT on auth.session';

        UPDATE auth."user" SET name = 'Renamed' WHERE id = 'ag_u1';
        GET DIAGNOSTICS n = ROW_COUNT;
        IF n <> 1 THEN RAISE EXCEPTION 'FAIL: UPDATE auth.user affected % rows', n; END IF;
        RAISE NOTICE 'PASS: auth_app UPDATE on auth.user';

        UPDATE auth.session SET "updatedAt" = now() WHERE id = 'ag_s1';
        GET DIAGNOSTICS n = ROW_COUNT;
        IF n <> 1 THEN RAISE EXCEPTION 'FAIL: UPDATE auth.session affected % rows', n; END IF;
        RAISE NOTICE 'PASS: auth_app UPDATE on auth.session';

        DELETE FROM auth.session WHERE id = 'ag_s1';
        GET DIAGNOSTICS n = ROW_COUNT;
        IF n <> 1 THEN RAISE EXCEPTION 'FAIL: DELETE auth.session affected % rows', n; END IF;
        RAISE NOTICE 'PASS: auth_app DELETE on auth.session';

        -- consumer: insert + update, no delete
        INSERT INTO auth.account_role(user_id, role) VALUES ('ag_u1', 'CONSUMER');
        INSERT INTO auth.consumer(id) VALUES ('ag_u1');
        UPDATE auth.consumer SET date_of_birth = '1990-01-01' WHERE id = 'ag_u1';
        GET DIAGNOSTICS n = ROW_COUNT;
        IF n <> 1 THEN RAISE EXCEPTION 'FAIL: UPDATE auth.consumer affected % rows', n; END IF;
        RAISE NOTICE 'PASS: auth_app INSERT/UPDATE on auth.consumer and INSERT on auth.account_role';

        -- one role per account
        BEGIN
            INSERT INTO auth.account_role(user_id, role) VALUES ('ag_u1', 'PROVIDER');
            RAISE EXCEPTION 'FAIL: second account_role row for the same user was accepted';
        EXCEPTION
            WHEN unique_violation THEN RAISE NOTICE 'PASS: second role for the same account rejected';
        END;

        -- invalid role value
        BEGIN
            INSERT INTO auth.account_role(user_id, role) VALUES ('ag_u2', 'TENANT');
            RAISE EXCEPTION 'FAIL: invalid role accepted';
        EXCEPTION
            WHEN check_violation THEN RAISE NOTICE 'PASS: invalid role rejected';
        END;

        -- the role is immutable: no UPDATE, no DELETE
        BEGIN
            UPDATE auth.account_role SET role = 'PROVIDER' WHERE user_id = 'ag_u1';
            RAISE EXCEPTION 'FAIL: auth_app could UPDATE auth.account_role';
        EXCEPTION
            WHEN insufficient_privilege THEN RAISE NOTICE 'PASS: auth_app cannot UPDATE auth.account_role';
        END;
        BEGIN
            DELETE FROM auth.account_role WHERE user_id = 'ag_u1';
            RAISE EXCEPTION 'FAIL: auth_app could DELETE auth.account_role';
        EXCEPTION
            WHEN insufficient_privilege THEN RAISE NOTICE 'PASS: auth_app cannot DELETE auth.account_role';
        END;

        -- consumers are never deleted by the service
        BEGIN
            DELETE FROM auth.consumer WHERE id = 'ag_u1';
            RAISE EXCEPTION 'FAIL: auth_app could DELETE auth.consumer';
        EXCEPTION
            WHEN insufficient_privilege THEN RAISE NOTICE 'PASS: auth_app cannot DELETE auth.consumer';
        END;

        -- admin is owner-managed: read only
        BEGIN
            INSERT INTO auth.admin(id) VALUES ('ag_u2');
            RAISE EXCEPTION 'FAIL: auth_app could INSERT auth.admin';
        EXCEPTION
            WHEN insufficient_privilege THEN RAISE NOTICE 'PASS: auth_app cannot INSERT auth.admin';
        END;
        PERFORM 1 FROM auth.admin;
        RAISE NOTICE 'PASS: auth_app SELECT on auth.admin';

        -- outbox is writable
        INSERT INTO auth.outbox(id, routing_key, payload) VALUES (gen_random_uuid(), 'account.onboarded', '{}');
        RAISE NOTICE 'PASS: auth_app INSERT on auth.outbox';
    END
$$;

ROLLBACK;
