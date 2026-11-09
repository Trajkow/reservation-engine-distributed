-- catalog: constraints, time-zone guard, RLS isolation, app-role hygiene. Runs as superuser, wrapped in ROLLBACK.
BEGIN;

INSERT INTO catalog.provider(id, display_name, slug) VALUES ('uA', 'A', 'prov-a'), ('uB', 'B', 'prov-b');
INSERT INTO catalog.service(id, provider_id, title, price, duration)
VALUES ('sA', 'uA', 'Haircut', 20, 30), ('sB', 'uB', 'Massage', 50, 60);
INSERT INTO catalog.fee(id, provider_id, amount, description) VALUES ('fA', 'uA', 0, 'Platform fee'), ('fB', 'uB', 5, 'Fee');
INSERT INTO catalog.provider_schedule(id, provider_id, day_of_week, start_time, end_time)
VALUES ('chA', 'uA', 1, '09:00', '17:00'), ('chB', 'uB', 2, '09:00', '17:00');
INSERT INTO catalog.provider_exception(id, provider_id, start_time, end_time)
VALUES ('eA', 'uA', now(), now() + interval '1 day'), ('eB', 'uB', now(), now() + interval '1 day');

-- Defaults: new provider gets the documented settings, fee amount defaults to 0
DO
$$
    BEGIN
        IF (SELECT time_zone || cancellation_cutoff_minutes || '/' || min_notice_minutes || '/' || max_advance_days || '/' ||
                   pending_hold_minutes || '/' || auto_confirm
            FROM catalog.provider WHERE id = 'uA') IS DISTINCT FROM 'UTC0/0/90/15/true' THEN
            RAISE EXCEPTION 'FAIL: provider defaults';
        END IF;
        INSERT INTO catalog.fee(id, provider_id, description) VALUES ('fDef', 'uA', 'default');
        IF (SELECT amount FROM catalog.fee WHERE id = 'fDef') <> 0 THEN RAISE EXCEPTION 'FAIL: fee default amount'; END IF;
        RAISE NOTICE 'PASS: defaults';
    END
$$;

-- Time zone guard
DO
$$
    BEGIN
        UPDATE catalog.provider SET time_zone = 'Europe/Skopje' WHERE id = 'uA';
        RAISE NOTICE 'PASS: valid IANA time zone accepted';
        BEGIN
            UPDATE catalog.provider SET time_zone = 'Mars/Olympus' WHERE id = 'uA';
            RAISE EXCEPTION 'FAIL: invalid time zone accepted on update';
        EXCEPTION
            WHEN check_violation THEN RAISE NOTICE 'PASS: invalid time zone rejected on update';
        END;
        BEGIN
            INSERT INTO catalog.provider(id, display_name, slug, time_zone) VALUES ('uBad', 'Bad', 'bad-tz', 'Nope/Zone');
            RAISE EXCEPTION 'FAIL: invalid time zone accepted on insert';
        EXCEPTION
            WHEN check_violation THEN RAISE NOTICE 'PASS: invalid time zone rejected on insert';
        END;
    END
$$;

-- Check constraints and uniqueness
DO
$$
    DECLARE
        r record;
    BEGIN
        FOR r IN SELECT * FROM (VALUES
            ('negative price', $q$INSERT INTO catalog.service(id, provider_id, title, price, duration) VALUES ('x1', 'uA', 't', -1, 30)$q$),
            ('zero duration', $q$INSERT INTO catalog.service(id, provider_id, title, price, duration) VALUES ('x2', 'uA', 't', 1, 0)$q$),
            ('negative buffer', $q$INSERT INTO catalog.service(id, provider_id, title, price, duration, buffer_minutes) VALUES ('x3', 'uA', 't', 1, 30, -1)$q$),
            ('negative fee', $q$INSERT INTO catalog.fee(id, provider_id, amount, description) VALUES ('x4', 'uA', -1, 'f')$q$),
            ('day_of_week 7', $q$INSERT INTO catalog.provider_schedule(id, provider_id, day_of_week, start_time, end_time) VALUES ('x5', 'uA', 7, '09:00', '10:00')$q$),
            ('schedule start>=end', $q$INSERT INTO catalog.provider_schedule(id, provider_id, day_of_week, start_time, end_time) VALUES ('x6', 'uA', 1, '10:00', '10:00')$q$),
            ('exception start>=end', $q$INSERT INTO catalog.provider_exception(id, provider_id, start_time, end_time) VALUES ('x7', 'uA', now(), now())$q$),
            ('max_advance_days 0', $q$UPDATE catalog.provider SET max_advance_days = 0 WHERE id = 'uA'$q$),
            ('negative min notice', $q$UPDATE catalog.provider SET min_notice_minutes = -1 WHERE id = 'uA'$q$),
            ('pending hold 0', $q$UPDATE catalog.provider SET pending_hold_minutes = 0 WHERE id = 'uA'$q$),
            ('negative cutoff', $q$UPDATE catalog.provider SET cancellation_cutoff_minutes = -1 WHERE id = 'uA'$q$),
            ('duplicate slug', $q$INSERT INTO catalog.provider(id, display_name, slug) VALUES ('uDup', 'D', 'prov-a')$q$),
            ('service for unknown provider', $q$INSERT INTO catalog.service(id, provider_id, title, price, duration) VALUES ('x8', 'ghost', 't', 1, 30)$q$)
        ) AS t(name, stmt)
            LOOP
                BEGIN
                    EXECUTE r.stmt;
                    RAISE EXCEPTION 'FAIL: % was accepted', r.name;
                EXCEPTION
                    WHEN check_violation OR unique_violation OR foreign_key_violation THEN RAISE NOTICE 'PASS: % rejected', r.name;
                END;
            END LOOP;
    END
$$;

-- Deleting a provider cascades to its tenant rows
DO
$$
    BEGIN
        DELETE FROM catalog.provider WHERE id = 'uB';
        IF EXISTS (SELECT 1 FROM catalog.service WHERE provider_id = 'uB')
            OR EXISTS (SELECT 1 FROM catalog.fee WHERE provider_id = 'uB')
            OR EXISTS (SELECT 1 FROM catalog.provider_schedule WHERE provider_id = 'uB')
            OR EXISTS (SELECT 1 FROM catalog.provider_exception WHERE provider_id = 'uB') THEN
            RAISE EXCEPTION 'FAIL: cascade delete left rows behind';
        END IF;
        RAISE NOTICE 'PASS: provider delete cascades';
    END
$$;
-- re-seed B for the RLS checks
INSERT INTO catalog.provider(id, display_name, slug) VALUES ('uB', 'B', 'prov-b');
INSERT INTO catalog.service(id, provider_id, title, price, duration) VALUES ('sB', 'uB', 'Massage', 50, 60);
INSERT INTO catalog.fee(id, provider_id, amount, description) VALUES ('fB', 'uB', 5, 'Fee');

-- Structure: every tenant table has ENABLE + FORCE RLS and the provider_isolation policy
DO
$$
    DECLARE
        v_bad text;
        v_n   integer;
    BEGIN
        SELECT count(*) INTO v_n
        FROM pg_attribute a
                 JOIN pg_class c ON c.oid = a.attrelid AND c.relkind IN ('r', 'p')
                 JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'catalog' AND a.attname = 'provider_id' AND NOT a.attisdropped;
        IF v_n <> 4 THEN RAISE EXCEPTION 'FAIL: expected 4 tenant tables, found %', v_n; END IF;

        SELECT string_agg(c.relname, ', ') INTO v_bad
        FROM pg_attribute a
                 JOIN pg_class c ON c.oid = a.attrelid AND c.relkind IN ('r', 'p')
                 JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'catalog' AND a.attname = 'provider_id' AND NOT a.attisdropped
          AND NOT (c.relrowsecurity AND c.relforcerowsecurity
            AND EXISTS (SELECT 1 FROM pg_policy p
                        WHERE p.polrelid = c.oid AND p.polname = 'provider_isolation' AND p.polcmd = '*'
                          AND p.polqual IS NOT NULL AND p.polwithcheck IS NOT NULL
                          AND pg_get_expr(p.polqual, p.polrelid) LIKE '%provider_id%'
                          AND pg_get_expr(p.polwithcheck, p.polrelid) LIKE '%provider_id%'));
        IF v_bad IS NOT NULL THEN RAISE EXCEPTION 'FAIL: tables without ENABLE+FORCE RLS and provider_isolation: %', v_bad; END IF;
        RAISE NOTICE 'PASS: all % tenant tables have ENABLE + FORCE RLS and provider_isolation', v_n;

        IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'catalog_app' AND (rolsuper OR rolbypassrls OR rolcreaterole OR rolcreatedb)) THEN
            RAISE EXCEPTION 'FAIL: catalog_app must not be superuser, BYPASSRLS, CREATEROLE or CREATEDB';
        END IF;
        IF EXISTS (SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
                   WHERE n.nspname = 'catalog' AND c.relkind IN ('r', 'p') AND pg_get_userbyid(c.relowner) = 'catalog_app') THEN
            RAISE EXCEPTION 'FAIL: catalog_app owns tables (owners are exempt from RLS without FORCE)';
        END IF;
        IF has_table_privilege('catalog_app', 'catalog.service', 'TRUNCATE') THEN
            RAISE EXCEPTION 'FAIL: catalog_app has TRUNCATE';
        END IF;
        RAISE NOTICE 'PASS: catalog_app is an unprivileged non-owner role';
    END
$$;

-- RLS behaviour as the restricted role
SET LOCAL ROLE catalog_app;

DO
$$
    BEGIN
        -- no tenant set: nothing visible
        IF (SELECT count(*) FROM catalog.service) <> 0 OR (SELECT count(*) FROM catalog.fee) <> 0 THEN
            RAISE EXCEPTION 'FAIL: rows visible without app.provider_id';
        END IF;
        RAISE NOTICE 'PASS: no tenant -> no rows';

        PERFORM set_config('app.provider_id', 'uA', true);
        IF (SELECT count(*) FROM catalog.service) <> 1 OR (SELECT count(*) FROM catalog.service WHERE id = 'sB') <> 0 THEN
            RAISE EXCEPTION 'FAIL: tenant A sees B''s services';
        END IF;
        IF EXISTS (SELECT 1 FROM catalog.fee WHERE provider_id = 'uB')
            OR EXISTS (SELECT 1 FROM catalog.provider_schedule WHERE provider_id = 'uB')
            OR EXISTS (SELECT 1 FROM catalog.provider_exception WHERE provider_id = 'uB') THEN
            RAISE EXCEPTION 'FAIL: tenant A sees B''s fee/schedule/exceptions';
        END IF;
        RAISE NOTICE 'PASS: tenant A sees only its own rows';

        -- the provider table itself is readable across tenants (directory)
        IF (SELECT count(*) FROM catalog.provider WHERE id IN ('uA', 'uB')) <> 2 THEN
            RAISE EXCEPTION 'FAIL: provider table should be readable across tenants';
        END IF;

        -- cross-tenant UPDATE / DELETE touch 0 rows
        UPDATE catalog.service SET title = 'hijack' WHERE id = 'sB';
        IF NOT FOUND THEN RAISE NOTICE 'PASS: cross-tenant UPDATE affected 0 rows'; ELSE RAISE EXCEPTION 'FAIL: cross-tenant UPDATE'; END IF;
        DELETE FROM catalog.service WHERE id = 'sB';
        IF NOT FOUND THEN RAISE NOTICE 'PASS: cross-tenant DELETE affected 0 rows'; ELSE RAISE EXCEPTION 'FAIL: cross-tenant DELETE'; END IF;

        -- cross-tenant INSERT violates WITH CHECK
        BEGIN
            INSERT INTO catalog.service(id, provider_id, title, price, duration) VALUES ('sX', 'uB', 'x', 1, 30);
            RAISE EXCEPTION 'FAIL: cross-tenant INSERT allowed';
        EXCEPTION
            WHEN insufficient_privilege THEN RAISE NOTICE 'PASS: cross-tenant INSERT blocked by WITH CHECK';
        END;
        BEGIN
            INSERT INTO catalog.fee(id, provider_id, amount, description) VALUES ('fX', 'uB', 1, 'x');
            RAISE EXCEPTION 'FAIL: cross-tenant fee INSERT allowed';
        EXCEPTION
            WHEN insufficient_privilege THEN RAISE NOTICE 'PASS: cross-tenant fee INSERT blocked by WITH CHECK';
        END;
    END
$$;

ROLLBACK;
