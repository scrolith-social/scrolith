\set ON_ERROR_STOP on

-- Candidate-only, one-run metadata inspector. This is not a production-role
-- script. The password is intentionally provisioned separately with psql
-- \password or the approved candidate secret-management process.
\if :{?expected_server_fqdn}
\else
  \echo ERROR: expected_server_fqdn is required
  DO $abort$
  BEGIN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'expected_server_fqdn is required';
  END
  $abort$;
\endif
\if :{?inspector_login_valid_until}
\else
  \echo ERROR: inspector_login_valid_until is required
  DO $abort$
  BEGIN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'inspector_login_valid_until is required';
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
  \echo ERROR: candidate inspector target mismatch
  DO $abort$
  BEGIN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'candidate inspector target mismatch';
  END
  $abort$;
\endif

DO $setup_preflight$
DECLARE
  actor_oid oid;
  ledger_oid oid := to_regclass('public."_prisma_migrations"');
BEGIN
  SELECT oid INTO actor_oid FROM pg_catalog.pg_roles WHERE rolname = session_user;
  IF current_user <> session_user
     OR actor_oid IS NULL
     OR NOT EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE oid = actor_oid AND rolcreaterole AND NOT rolsuper)
     OR session_user IN (
       'scrolith_kyc_acceptance_runtime', 'scrolith_kyc_acceptance_runtime_login',
       'scrolith_kyc_acceptance_migrator', 'scrolith_kyc_acceptance_migrator_login',
       'scrolith_kyc_acceptance_inspector', 'scrolith_kyc_acceptance_inspector_login'
     ) THEN
    RAISE EXCEPTION 'candidate inspector setup requires an authorized non-superuser CREATEROLE operator';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_stat_ssl
     WHERE pid = pg_catalog.pg_backend_pid() AND ssl
  ) THEN
    RAISE EXCEPTION 'candidate inspector setup requires TLS';
  END IF;
  IF ledger_oid IS NULL
     OR NOT EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'scrolith_kyc_acceptance_runtime')
     OR NOT EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'scrolith_kyc_acceptance_migrator') THEN
    RAISE EXCEPTION 'candidate roles and migrated Prisma ledger must exist before inspector setup';
  END IF;
  IF EXISTS (
    SELECT 1 FROM pg_catalog.pg_roles
     WHERE rolname IN ('scrolith_kyc_acceptance_inspector','scrolith_kyc_acceptance_inspector_login')
  ) THEN
    RAISE EXCEPTION 'candidate inspector role already exists; stop and inspect instead of reusing it';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_attribute
     WHERE attrelid = ledger_oid AND attname = 'migration_name' AND attnum > 0 AND NOT attisdropped
  ) OR NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_attribute
     WHERE attrelid = ledger_oid AND attname = 'finished_at' AND attnum > 0 AND NOT attisdropped
  ) OR NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_attribute
     WHERE attrelid = ledger_oid AND attname = 'rolled_back_at' AND attnum > 0 AND NOT attisdropped
  ) THEN
    RAISE EXCEPTION 'candidate Prisma ledger schema differs from the reviewed three-column report';
  END IF;
  IF EXISTS (
    SELECT 1
      FROM pg_catalog.pg_proc p
      JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
      CROSS JOIN LATERAL pg_catalog.aclexplode(COALESCE(p.proacl, pg_catalog.acldefault('f', p.proowner))) a
     WHERE n.nspname = 'public' AND p.prosecdef AND a.grantee = 0 AND a.privilege_type = 'EXECUTE'
  ) THEN
    RAISE EXCEPTION 'PUBLIC can execute a SECURITY DEFINER function in public; review before inspector setup';
  END IF;
  IF EXISTS (
    SELECT 1
      FROM pg_catalog.pg_class c
      JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
      CROSS JOIN LATERAL pg_catalog.aclexplode(COALESCE(c.relacl, pg_catalog.acldefault('S', c.relowner))) a
     WHERE n.nspname = 'public' AND c.relkind = 'S' AND a.grantee = 0
       AND a.privilege_type IN ('USAGE','SELECT','UPDATE')
  ) THEN
    RAISE EXCEPTION 'PUBLIC has sequence privileges in public; review before inspector setup';
  END IF;
  IF EXISTS (
    SELECT 1
      FROM pg_catalog.pg_database d
      CROSS JOIN LATERAL pg_catalog.aclexplode(
        COALESCE(d.datacl, pg_catalog.acldefault('d', d.datdba))
      ) a
     WHERE d.datname = current_database() AND a.grantee = 0 AND a.privilege_type = 'CREATE'
  ) THEN
    RAISE EXCEPTION 'PUBLIC can create objects in the candidate database; resolve before inspector setup';
  END IF;
  IF EXISTS (
    SELECT 1
      FROM pg_catalog.pg_namespace n
      CROSS JOIN LATERAL pg_catalog.aclexplode(
        COALESCE(n.nspacl, pg_catalog.acldefault('n', n.nspowner))
      ) a
     WHERE n.nspname = 'public' AND a.grantee = 0
       AND a.privilege_type = 'CREATE'
  ) THEN
    RAISE EXCEPTION 'PUBLIC can create objects in the public schema; resolve before inspector setup';
  END IF;
END
$setup_preflight$;

SELECT (
  :'inspector_login_valid_until'::timestamptz > clock_timestamp() + interval '5 minutes'
  AND :'inspector_login_valid_until'::timestamptz <= clock_timestamp() + interval '2 hours'
) AS _login_expiry_ok \gset
\if :_login_expiry_ok
\else
  \echo ERROR: temporary login expiry must be between five minutes and two hours from now
  DO $abort$
  BEGIN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'temporary login expiry must be between five minutes and two hours from now';
  END
  $abort$;
\endif

BEGIN;
SET LOCAL lock_timeout = '3s';
CREATE ROLE scrolith_kyc_acceptance_inspector
  NOLOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;

SELECT pg_catalog.format(
  'CREATE ROLE scrolith_kyc_acceptance_inspector_login LOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS CONNECTION LIMIT 1 VALID UNTIL %L',
  :'inspector_login_valid_until'::timestamptz
) \gexec

ALTER ROLE scrolith_kyc_acceptance_inspector_login
  SET default_transaction_read_only = 'on';
ALTER ROLE scrolith_kyc_acceptance_inspector_login
  SET statement_timeout = '20s';
ALTER ROLE scrolith_kyc_acceptance_inspector_login
  SET lock_timeout = '3s';
ALTER ROLE scrolith_kyc_acceptance_inspector_login
  SET idle_in_transaction_session_timeout = '15s';

GRANT CONNECT ON DATABASE scrolith_kyc_acceptance_test
  TO scrolith_kyc_acceptance_inspector_login;
GRANT USAGE ON SCHEMA public TO scrolith_kyc_acceptance_inspector;
GRANT scrolith_kyc_acceptance_inspector
  TO scrolith_kyc_acceptance_inspector_login
  WITH ADMIN FALSE, INHERIT FALSE, SET TRUE;

DO $setup_assertions$
DECLARE
  inspector_oid oid := 'scrolith_kyc_acceptance_inspector'::regrole;
  login_oid oid := 'scrolith_kyc_acceptance_inspector_login'::regrole;
  ledger_oid oid := 'public."_prisma_migrations"'::regclass;
BEGIN
  IF EXISTS (
    SELECT 1 FROM pg_catalog.pg_roles
     WHERE oid = inspector_oid
       AND (rolcanlogin OR rolsuper OR rolcreatedb OR rolcreaterole OR rolreplication OR rolbypassrls OR rolinherit OR rolconfig IS NOT NULL)
  ) OR EXISTS (
    SELECT 1 FROM pg_catalog.pg_roles
     WHERE oid = login_oid
       AND (NOT rolcanlogin OR rolsuper OR rolcreatedb OR rolcreaterole OR rolreplication OR rolbypassrls OR rolinherit OR rolconnlimit <> 1)
  ) THEN
    RAISE EXCEPTION 'inspector group or login role attributes differ from the reviewed policy';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_auth_members
     WHERE roleid = inspector_oid AND member = login_oid
       AND NOT admin_option AND NOT inherit_option AND set_option
  ) OR (
    SELECT count(*) FROM pg_catalog.pg_auth_members WHERE member = login_oid
  ) <> 1 THEN
    RAISE EXCEPTION 'login must have exactly one non-inheriting SET-only membership in the inspector group';
  END IF;
  IF pg_catalog.has_database_privilege(inspector_oid, current_database(), 'CREATE')
     OR NOT pg_catalog.has_schema_privilege(inspector_oid, 'public', 'USAGE')
     OR pg_catalog.has_schema_privilege(inspector_oid, 'public', 'CREATE')
     OR pg_catalog.has_database_privilege(login_oid, current_database(), 'CREATE')
     OR NOT pg_catalog.has_database_privilege(login_oid, current_database(), 'CONNECT')
     OR pg_catalog.has_schema_privilege(login_oid, 'public', 'CREATE') THEN
    RAISE EXCEPTION 'effective database or schema privileges exceed the inspector allowlist';
  END IF;
  -- PostgreSQL commonly grants TEMPORARY to PUBLIC by default. Do not revoke
  -- that database-wide default to accommodate an inspector. Instead verify no
  -- direct CREATE/TEMP grant was added for either inspector role. The runner
  -- still executes the report in a read-only transaction and never creates
  -- temporary objects.
  IF EXISTS (
    SELECT 1
      FROM pg_catalog.pg_database d
      CROSS JOIN LATERAL pg_catalog.aclexplode(
        COALESCE(d.datacl, pg_catalog.acldefault('d', d.datdba))
      ) a
     WHERE d.datname = current_database()
       AND a.grantee IN (inspector_oid, login_oid)
       AND a.privilege_type IN ('CREATE', 'TEMPORARY')
  ) THEN
    RAISE EXCEPTION 'inspector roles have a direct database CREATE or TEMPORARY grant';
  END IF;
  IF pg_catalog.has_table_privilege(inspector_oid, ledger_oid, 'SELECT')
     OR pg_catalog.has_table_privilege(login_oid, ledger_oid, 'SELECT')
     OR EXISTS (
       SELECT 1 FROM pg_catalog.pg_attribute a
        WHERE a.attrelid = ledger_oid AND a.attnum > 0 AND NOT a.attisdropped
          AND pg_catalog.has_column_privilege(inspector_oid, ledger_oid, a.attnum, 'SELECT')
     ) OR EXISTS (
       SELECT 1 FROM pg_catalog.pg_attribute a
        WHERE a.attrelid = ledger_oid AND a.attnum > 0 AND NOT a.attisdropped
          AND pg_catalog.has_column_privilege(inspector_oid, ledger_oid, a.attnum, 'INSERT,UPDATE,REFERENCES')
     ) OR pg_catalog.has_table_privilege(inspector_oid, ledger_oid, 'INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER') THEN
    RAISE EXCEPTION 'inspector ledger privileges must be absent before the migrator-owned grant step';
  END IF;
  IF EXISTS (
    SELECT 1 FROM pg_catalog.pg_class c
     WHERE c.relnamespace = 'public'::regnamespace AND c.oid <> ledger_oid
       AND pg_catalog.has_table_privilege(inspector_oid, c.oid, 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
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
  ) THEN
    RAISE EXCEPTION 'inspector can access an unapproved relation, sequence, or security-definer function';
  END IF;
  IF pg_catalog.has_column_privilege(login_oid, ledger_oid, 'migration_name', 'SELECT')
     OR pg_catalog.has_column_privilege(login_oid, ledger_oid, 'finished_at', 'SELECT')
     OR pg_catalog.has_column_privilege(login_oid, ledger_oid, 'rolled_back_at', 'SELECT')
     OR pg_catalog.has_table_privilege(inspector_oid, 'public."User"', 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE')
     OR pg_catalog.has_table_privilege(inspector_oid, 'public."KYCDocument"', 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE') THEN
    RAISE EXCEPTION 'login inherits report grants or inspector can access protected application rows';
  END IF;
END
$setup_assertions$;
COMMIT;

\echo 'Candidate inspector group and restricted temporary login created; password must be provisioned separately.'
