\set ON_ERROR_STOP on

-- Run as the existing candidate migrator LOGIN over TLS. SET ROLE below is
-- required because Prisma-created objects are owned by the NOLOGIN migrator.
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
  \echo ERROR: candidate inspector grant target mismatch
  DO $abort$
  BEGIN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'candidate inspector grant target mismatch';
  END
  $abort$;
\endif

DO $login_guard$
BEGIN
  IF current_database() <> 'scrolith_kyc_acceptance_test'
     OR current_setting('server_version_num')::integer < 170000
     OR current_setting('server_version_num')::integer >= 180000
     OR session_user <> 'scrolith_kyc_acceptance_migrator_login'
     OR current_user <> session_user THEN
    RAISE EXCEPTION 'candidate ledger grant requires a direct migrator login before SET ROLE';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_stat_ssl
     WHERE pid = pg_catalog.pg_backend_pid() AND ssl
  ) THEN
    RAISE EXCEPTION 'candidate ledger grant requires TLS';
  END IF;
END
$login_guard$;

SET ROLE scrolith_kyc_acceptance_migrator;
BEGIN;
SET LOCAL lock_timeout = '3s';

DO $grant_preflight$
DECLARE
  migrator_oid oid := 'scrolith_kyc_acceptance_migrator'::regrole;
  login_oid oid := 'scrolith_kyc_acceptance_migrator_login'::regrole;
  inspector_oid oid := to_regrole('scrolith_kyc_acceptance_inspector');
  inspector_login_oid oid := to_regrole('scrolith_kyc_acceptance_inspector_login');
  ledger_oid oid := to_regclass('public."_prisma_migrations"');
BEGIN
  IF current_user <> 'scrolith_kyc_acceptance_migrator'
     OR session_user <> 'scrolith_kyc_acceptance_migrator_login'
     OR ledger_oid IS NULL
     OR (SELECT relowner FROM pg_catalog.pg_class WHERE oid = ledger_oid) <> migrator_oid THEN
    RAISE EXCEPTION 'candidate migration ledger is not owned by the active migrator group';
  END IF;
  IF inspector_oid IS NULL OR inspector_login_oid IS NULL THEN
    RAISE EXCEPTION 'candidate inspector roles must be created before the ledger grant';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_auth_members
     WHERE roleid = migrator_oid AND member = login_oid
       AND NOT admin_option AND NOT inherit_option AND set_option
  ) OR (
    SELECT count(*) FROM pg_catalog.pg_auth_members WHERE member = login_oid
  ) <> 1 THEN
    RAISE EXCEPTION 'migrator login does not have the exact reviewed SET-only membership';
  END IF;
  IF EXISTS (
    SELECT 1 FROM pg_catalog.pg_stat_activity
     WHERE usename = 'scrolith_kyc_acceptance_inspector_login'
  ) THEN
    RAISE EXCEPTION 'candidate inspector login sessions must be absent before granting ledger access';
  END IF;
  IF pg_catalog.has_table_privilege(inspector_oid, ledger_oid, 'SELECT')
     OR pg_catalog.has_table_privilege(inspector_login_oid, ledger_oid, 'SELECT')
     OR EXISTS (
       SELECT 1 FROM pg_catalog.pg_attribute a
        WHERE a.attrelid = ledger_oid AND a.attnum > 0 AND NOT a.attisdropped
          AND (pg_catalog.has_column_privilege(inspector_oid, ledger_oid, a.attnum, 'SELECT')
            OR pg_catalog.has_column_privilege(inspector_login_oid, ledger_oid, a.attnum, 'SELECT')
            OR pg_catalog.has_column_privilege(inspector_oid, ledger_oid, a.attnum, 'INSERT,UPDATE,REFERENCES')
            OR pg_catalog.has_column_privilege(inspector_login_oid, ledger_oid, a.attnum, 'INSERT,UPDATE,REFERENCES'))
     ) OR pg_catalog.has_table_privilege(inspector_oid, ledger_oid, 'INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER') THEN
    RAISE EXCEPTION 'inspector ledger ACL is not empty before the reviewed grant';
  END IF;
  IF EXISTS (
    SELECT 1 FROM pg_catalog.pg_class c
     WHERE c.relnamespace = 'public'::regnamespace
       AND c.relkind IN ('r','p','v','m','f')
       AND c.oid <> ledger_oid
       AND pg_catalog.has_table_privilege(inspector_oid, c.oid, 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
  ) OR EXISTS (
    SELECT 1
      FROM pg_catalog.pg_class c
      JOIN pg_catalog.pg_attribute a ON a.attrelid = c.oid
      CROSS JOIN unnest(ARRAY['SELECT','INSERT','UPDATE','REFERENCES']) p(privilege_name)
     WHERE c.relnamespace = 'public'::regnamespace
       AND c.relkind IN ('r','p','v','m','f')
       AND c.oid <> ledger_oid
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
    RAISE EXCEPTION 'inspector has privileges outside the candidate report allowlist';
  END IF;
END
$grant_preflight$;

GRANT SELECT (migration_name, finished_at, rolled_back_at)
  ON TABLE public."_prisma_migrations"
  TO scrolith_kyc_acceptance_inspector;

DO $grant_assertions$
DECLARE
  inspector_oid oid := 'scrolith_kyc_acceptance_inspector'::regrole;
  inspector_login_oid oid := 'scrolith_kyc_acceptance_inspector_login'::regrole;
  ledger_oid oid := 'public."_prisma_migrations"'::regclass;
BEGIN
  IF pg_catalog.has_table_privilege(inspector_oid, ledger_oid, 'SELECT')
     OR NOT pg_catalog.has_column_privilege(inspector_oid, ledger_oid, 'migration_name', 'SELECT')
     OR NOT pg_catalog.has_column_privilege(inspector_oid, ledger_oid, 'finished_at', 'SELECT')
     OR NOT pg_catalog.has_column_privilege(inspector_oid, ledger_oid, 'rolled_back_at', 'SELECT')
     OR EXISTS (
       SELECT 1 FROM pg_catalog.pg_attribute a
        WHERE a.attrelid = ledger_oid AND a.attnum > 0 AND NOT a.attisdropped
          AND a.attname NOT IN ('migration_name','finished_at','rolled_back_at')
          AND pg_catalog.has_column_privilege(inspector_oid, ledger_oid, a.attnum, 'SELECT')
     ) OR EXISTS (
       SELECT 1 FROM pg_catalog.pg_attribute a
        WHERE a.attrelid = ledger_oid AND a.attnum > 0 AND NOT a.attisdropped
          AND pg_catalog.has_column_privilege(inspector_oid, ledger_oid, a.attnum, 'INSERT,UPDATE,REFERENCES')
     ) OR pg_catalog.has_table_privilege(inspector_oid, ledger_oid, 'INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
     OR pg_catalog.has_table_privilege(inspector_login_oid, ledger_oid, 'SELECT')
     OR EXISTS (
       SELECT 1 FROM pg_catalog.pg_attribute a
        WHERE a.attrelid = ledger_oid AND a.attnum > 0 AND NOT a.attisdropped
          AND (pg_catalog.has_column_privilege(inspector_login_oid, ledger_oid, a.attnum, 'SELECT')
            OR pg_catalog.has_column_privilege(inspector_login_oid, ledger_oid, a.attnum, 'INSERT,UPDATE,REFERENCES'))
     ) THEN
    RAISE EXCEPTION 'candidate inspector ledger grants differ from the exact three-column allowlist';
  END IF;
END
$grant_assertions$;

COMMIT;
\echo 'Three-column candidate migration ledger grant applied by the migrator owner role.'
