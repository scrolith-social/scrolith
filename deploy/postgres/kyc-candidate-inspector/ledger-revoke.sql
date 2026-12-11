\set ON_ERROR_STOP on

-- Revoke only the inspector grant, as the existing migrator object owner.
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
  \echo ERROR: candidate inspector revoke target mismatch
  DO $abort$
  BEGIN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'candidate inspector revoke target mismatch';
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
    RAISE EXCEPTION 'candidate ledger revoke requires a direct migrator login before SET ROLE';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_stat_ssl
     WHERE pid = pg_catalog.pg_backend_pid() AND ssl
  ) THEN
    RAISE EXCEPTION 'candidate ledger revoke requires TLS';
  END IF;
END
$login_guard$;

SET ROLE scrolith_kyc_acceptance_migrator;
BEGIN;
SET LOCAL lock_timeout = '3s';

DO $revoke_preflight$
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
    RAISE EXCEPTION 'candidate inspector roles are absent; stop and inspect manually';
  END IF;
  IF EXISTS (
    SELECT 1 FROM pg_catalog.pg_stat_activity
     WHERE usename = 'scrolith_kyc_acceptance_inspector_login'
  ) THEN
    RAISE EXCEPTION 'candidate inspector login sessions remain active; stop runner before revocation';
  END IF;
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
    RAISE EXCEPTION 'candidate inspector ledger ACL is not exactly the reviewed three-column grant';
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
    RAISE EXCEPTION 'candidate inspector ACL drifted outside the ledger grant';
  END IF;
END
$revoke_preflight$;

REVOKE SELECT (migration_name, finished_at, rolled_back_at)
  ON TABLE public."_prisma_migrations"
  FROM scrolith_kyc_acceptance_inspector;

DO $revoke_assertions$
DECLARE
  inspector_oid oid := 'scrolith_kyc_acceptance_inspector'::regrole;
  ledger_oid oid := 'public."_prisma_migrations"'::regclass;
BEGIN
  IF pg_catalog.has_table_privilege(inspector_oid, ledger_oid, 'SELECT')
     OR EXISTS (
       SELECT 1 FROM pg_catalog.pg_attribute a
        WHERE a.attrelid = ledger_oid AND a.attnum > 0 AND NOT a.attisdropped
          AND (pg_catalog.has_column_privilege(inspector_oid, ledger_oid, a.attnum, 'SELECT')
            OR pg_catalog.has_column_privilege(inspector_oid, ledger_oid, a.attnum, 'INSERT,UPDATE,REFERENCES'))
     ) OR pg_catalog.has_table_privilege(inspector_oid, ledger_oid, 'INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER') THEN
    RAISE EXCEPTION 'candidate inspector ledger revocation did not remove all direct report grants';
  END IF;
END
$revoke_assertions$;

COMMIT;
\echo 'Candidate inspector ledger grant revoked by the migrator owner role.'
