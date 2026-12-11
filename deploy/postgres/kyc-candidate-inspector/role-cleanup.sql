\set ON_ERROR_STOP on

\if :{?expected_server_fqdn}
\else
  \echo ERROR: expected_server_fqdn is required
  DO $abort$
  BEGIN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'expected_server_fqdn is required';
  END
  $abort$;
\endif

SELECT (
  current_database() = 'scrolith_kyc_acceptance_test'
  AND :'expected_server_fqdn' ~ '^(scrolithkycpg179sea27[.]postgres[.]database[.]azure[.]com|localhost)$'
  AND current_setting('server_version_num')::integer >= 170000
  AND current_setting('server_version_num')::integer < 180000
) AS _candidate_target_ok \gset
\if :_candidate_target_ok
\else
  \echo ERROR: candidate inspector cleanup target mismatch
  DO $abort$
  BEGIN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'candidate inspector cleanup target mismatch';
  END
  $abort$;
\endif

-- Run from a separate authorized candidate administration session only after
-- the inspector process has exited and no inspector sessions remain.
DO $cleanup_preflight$
DECLARE
  actor_oid oid;
  inspector_oid oid := to_regrole('scrolith_kyc_acceptance_inspector');
  login_oid oid := to_regrole('scrolith_kyc_acceptance_inspector_login');
  ledger_oid oid := to_regclass('public."_prisma_migrations"');
BEGIN
  SELECT oid INTO actor_oid FROM pg_catalog.pg_roles WHERE rolname = session_user;
  IF current_database() <> 'scrolith_kyc_acceptance_test'
     OR current_setting('server_version_num')::integer < 170000
     OR current_setting('server_version_num')::integer >= 180000
     OR current_user <> session_user
     OR actor_oid IS NULL
     OR NOT EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE oid = actor_oid AND rolcreaterole AND NOT rolsuper) THEN
    RAISE EXCEPTION 'candidate inspector cleanup requires an authorized non-superuser CREATEROLE operator';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_stat_ssl
     WHERE pid = pg_catalog.pg_backend_pid() AND ssl
  ) THEN
    RAISE EXCEPTION 'candidate inspector cleanup requires a TLS session';
  END IF;
  IF inspector_oid IS NULL OR login_oid IS NULL OR ledger_oid IS NULL THEN
    RAISE EXCEPTION 'expected candidate inspector roles or migration ledger are absent; stop and inspect manually';
  END IF;
  IF EXISTS (
    SELECT 1 FROM pg_catalog.pg_stat_activity
     WHERE usename = 'scrolith_kyc_acceptance_inspector_login'
  ) THEN
    RAISE EXCEPTION 'inspector sessions remain active; stop/expire the runner, verify exit, then retry cleanup';
  END IF;
  IF EXISTS (
    SELECT 1 FROM pg_catalog.pg_roles
     WHERE oid = inspector_oid
       AND (rolcanlogin OR rolsuper OR rolcreatedb OR rolcreaterole OR rolreplication OR rolbypassrls OR rolinherit OR rolconfig IS NOT NULL)
  ) OR EXISTS (
    SELECT 1 FROM pg_catalog.pg_roles
     WHERE oid = login_oid
       AND (NOT rolcanlogin OR rolsuper OR rolcreatedb OR rolcreaterole OR rolreplication OR rolbypassrls OR rolinherit OR rolconnlimit <> 1)
  ) THEN
    RAISE EXCEPTION 'inspector role attributes drifted; refuse cleanup';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_auth_members
     WHERE roleid = inspector_oid AND member = login_oid
       AND NOT admin_option AND NOT inherit_option AND set_option
  ) OR (
    SELECT count(*) FROM pg_catalog.pg_auth_members WHERE member = login_oid
  ) <> 1 THEN
    RAISE EXCEPTION 'inspector login membership drifted; refuse cleanup';
  END IF;
  IF EXISTS (
    SELECT 1
      FROM pg_catalog.pg_database d
      CROSS JOIN LATERAL pg_catalog.aclexplode(
        COALESCE(d.datacl, pg_catalog.acldefault('d', d.datdba))
      ) a
     WHERE d.datname = current_database()
       AND a.grantee IN (inspector_oid, login_oid)
       AND a.privilege_type IN ('CREATE', 'TEMPORARY')
  ) OR EXISTS (
    SELECT 1
      FROM pg_catalog.pg_namespace n
      CROSS JOIN LATERAL pg_catalog.aclexplode(
        COALESCE(n.nspacl, pg_catalog.acldefault('n', n.nspowner))
      ) a
     WHERE n.nspname = 'public' AND a.grantee = inspector_oid
       AND a.privilege_type = 'CREATE'
  ) THEN
    RAISE EXCEPTION 'inspector has a direct database or schema write grant; refuse cleanup';
  END IF;
  IF pg_catalog.has_table_privilege(inspector_oid, ledger_oid, 'SELECT')
     OR EXISTS (
       SELECT 1 FROM pg_catalog.pg_attribute a
        WHERE a.attrelid = ledger_oid AND a.attnum > 0 AND NOT a.attisdropped
          AND pg_catalog.has_column_privilege(inspector_oid, ledger_oid, a.attnum, 'SELECT')
     ) OR EXISTS (
       SELECT 1 FROM pg_catalog.pg_attribute a
        WHERE a.attrelid = ledger_oid AND a.attnum > 0 AND NOT a.attisdropped
          AND pg_catalog.has_column_privilege(inspector_oid, ledger_oid, a.attnum, 'INSERT,UPDATE,REFERENCES')
     ) OR pg_catalog.has_table_privilege(inspector_oid, ledger_oid, 'INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
     OR EXISTS (
       SELECT 1 FROM pg_catalog.pg_attribute a
        WHERE a.attrelid = ledger_oid AND a.attnum > 0 AND NOT a.attisdropped
          AND (pg_catalog.has_column_privilege(login_oid, ledger_oid, a.attnum, 'SELECT')
            OR pg_catalog.has_column_privilege(login_oid, ledger_oid, a.attnum, 'INSERT,UPDATE,REFERENCES'))
     )
     OR EXISTS (
       SELECT 1 FROM pg_catalog.pg_class c
        WHERE c.relnamespace = 'public'::regnamespace AND c.oid <> ledger_oid
          AND pg_catalog.has_table_privilege(inspector_oid, c.oid, 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
     ) OR EXISTS (
       SELECT 1
         FROM pg_catalog.pg_class c
         JOIN pg_catalog.pg_attribute a ON a.attrelid = c.oid
         CROSS JOIN unnest(ARRAY['SELECT','INSERT','UPDATE','REFERENCES']) p(privilege_name)
        WHERE c.relnamespace = 'public'::regnamespace AND c.oid <> ledger_oid
          AND a.attnum > 0 AND NOT a.attisdropped
          AND pg_catalog.has_column_privilege(inspector_oid, c.oid, a.attnum, p.privilege_name)
     ) OR EXISTS (
       SELECT 1 FROM pg_catalog.pg_class c
        WHERE c.relnamespace = 'public'::regnamespace
          AND CASE WHEN c.relkind = 'S'
                   THEN pg_catalog.has_sequence_privilege(inspector_oid, c.oid, 'USAGE,SELECT,UPDATE')
                   ELSE false
              END
     ) OR EXISTS (
       SELECT 1 FROM pg_catalog.pg_proc p
        JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
        WHERE n.nspname = 'public' AND p.prosecdef
          AND pg_catalog.has_function_privilege(inspector_oid, p.oid, 'EXECUTE')
     ) OR pg_catalog.has_schema_privilege(inspector_oid, 'public', 'CREATE') THEN
    RAISE EXCEPTION 'inspector ACL state drifted or the migrator-owned ledger grant has not been revoked; refuse cleanup';
  END IF;
END
$cleanup_preflight$;

BEGIN;
SET LOCAL lock_timeout = '3s';
ALTER ROLE scrolith_kyc_acceptance_inspector_login NOLOGIN;
REVOKE scrolith_kyc_acceptance_inspector
  FROM scrolith_kyc_acceptance_inspector_login;
REVOKE USAGE ON SCHEMA public FROM scrolith_kyc_acceptance_inspector;
REVOKE CONNECT ON DATABASE scrolith_kyc_acceptance_test
  FROM scrolith_kyc_acceptance_inspector_login;
ALTER ROLE scrolith_kyc_acceptance_inspector_login RESET ALL;
DROP ROLE scrolith_kyc_acceptance_inspector_login;
DROP ROLE scrolith_kyc_acceptance_inspector;
COMMIT;

\echo 'Temporary candidate inspector login and group removed; no application data changed.'
