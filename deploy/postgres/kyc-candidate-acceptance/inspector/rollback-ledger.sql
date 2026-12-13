\set ON_ERROR_STOP on
-- Connect as the dedicated migrator login. The script validates session_user
-- and switches to its NOLOGIN group before beginning the rollback transaction.
DO $login_identity$
BEGIN
  IF session_user <> 'scrolith_kyc_acceptance_migrator_login' THEN
    RAISE EXCEPTION 'candidate ledger rollback requires the dedicated migrator login';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_stat_ssl
    WHERE pid = pg_catalog.pg_backend_pid() AND ssl
  ) THEN
    RAISE EXCEPTION 'candidate ledger rollback requires TLS';
  END IF;
END
$login_identity$;

SET ROLE scrolith_kyc_acceptance_migrator;

BEGIN;
SET LOCAL lock_timeout = '5s';

DO $guard$
DECLARE
  ledger_oid oid := pg_catalog.to_regclass('public."_prisma_migrations"');
  inspector_oid oid := pg_catalog.to_regrole('scrolith_kyc_acceptance_inspector');
  expected name[] := ARRAY['finished_at', 'migration_name', 'rolled_back_at']::name[];
  actual name[];
  login_actual name[];
BEGIN
  IF current_database() <> 'scrolith_kyc_acceptance_test'
     OR current_setting('server_version_num')::integer < 170000
     OR current_setting('server_version_num')::integer >= 180000
     OR session_user <> 'scrolith_kyc_acceptance_migrator_login'
     OR current_user <> 'scrolith_kyc_acceptance_migrator' THEN
    RAISE EXCEPTION 'candidate ledger rollback requires the named PostgreSQL 17 database and migrator group';
  END IF;
  IF ledger_oid IS NULL OR inspector_oid IS NULL THEN
    RAISE EXCEPTION 'candidate migration ledger or inspector role is missing';
  END IF;
  SELECT COALESCE(array_agg(a.attname ORDER BY a.attname::text COLLATE "C"), ARRAY[]::name[])
    INTO actual
    FROM pg_catalog.pg_attribute AS a
   WHERE a.attrelid = ledger_oid AND a.attnum > 0 AND NOT a.attisdropped
     AND pg_catalog.has_column_privilege(inspector_oid, ledger_oid, a.attnum, 'SELECT');
  SELECT COALESCE(array_agg(a.attname ORDER BY a.attname::text COLLATE "C"), ARRAY[]::name[])
    INTO login_actual
    FROM pg_catalog.pg_attribute AS a
   WHERE a.attrelid = ledger_oid AND a.attnum > 0 AND NOT a.attisdropped
     AND pg_catalog.has_column_privilege('scrolith_kyc_acceptance_inspector_login', ledger_oid, a.attnum, 'SELECT');
  IF actual <> expected OR login_actual <> expected
     OR pg_catalog.has_table_privilege(inspector_oid, ledger_oid, 'SELECT')
     OR pg_catalog.has_table_privilege('scrolith_kyc_acceptance_inspector_login', ledger_oid, 'SELECT')
     OR pg_catalog.has_table_privilege(inspector_oid, ledger_oid, 'INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
     OR pg_catalog.has_table_privilege('scrolith_kyc_acceptance_inspector_login', ledger_oid, 'INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
     OR EXISTS (
       SELECT 1 FROM pg_catalog.pg_attribute AS a
       WHERE a.attrelid = ledger_oid AND a.attnum > 0 AND NOT a.attisdropped
         AND pg_catalog.has_column_privilege(inspector_oid, ledger_oid, a.attnum, 'INSERT,UPDATE,REFERENCES')
     ) OR EXISTS (
       SELECT 1 FROM pg_catalog.pg_attribute AS a
       WHERE a.attrelid = ledger_oid AND a.attnum > 0 AND NOT a.attisdropped
         AND pg_catalog.has_column_privilege('scrolith_kyc_acceptance_inspector_login', ledger_oid, a.attnum, 'INSERT,UPDATE,REFERENCES')
     ) OR EXISTS (
       SELECT 1
       FROM pg_catalog.pg_class AS c
       JOIN pg_catalog.pg_namespace AS n ON n.oid = c.relnamespace
       WHERE n.nspname = 'public' AND c.oid <> ledger_oid
         AND c.relkind IN ('r', 'p', 'v', 'm', 'f')
         AND (
           pg_catalog.has_table_privilege(inspector_oid, c.oid, 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
           OR pg_catalog.has_table_privilege('scrolith_kyc_acceptance_inspector_login', c.oid, 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
         )
     ) OR EXISTS (
       SELECT 1
       FROM pg_catalog.pg_class AS c
       JOIN pg_catalog.pg_namespace AS n ON n.oid = c.relnamespace
       JOIN pg_catalog.pg_attribute AS a ON a.attrelid = c.oid
       WHERE n.nspname = 'public' AND c.oid <> ledger_oid
         AND a.attnum > 0 AND NOT a.attisdropped
         AND (
           pg_catalog.has_column_privilege(inspector_oid, c.oid, a.attnum, 'SELECT,INSERT,UPDATE,REFERENCES')
           OR pg_catalog.has_column_privilege('scrolith_kyc_acceptance_inspector_login', c.oid, a.attnum, 'SELECT,INSERT,UPDATE,REFERENCES')
         )
     ) OR EXISTS (
       SELECT 1
       FROM pg_catalog.pg_class AS c
       JOIN pg_catalog.pg_namespace AS n ON n.oid = c.relnamespace
       WHERE n.nspname = 'public' AND c.relkind = 'S'
         AND (
           pg_catalog.has_sequence_privilege(inspector_oid, c.oid, 'USAGE,SELECT,UPDATE')
           OR pg_catalog.has_sequence_privilege('scrolith_kyc_acceptance_inspector_login', c.oid, 'USAGE,SELECT,UPDATE')
         )
     ) OR EXISTS (
       SELECT 1
       FROM pg_catalog.pg_proc AS p
       JOIN pg_catalog.pg_namespace AS n ON n.oid = p.pronamespace
       WHERE n.nspname = 'public' AND p.prosecdef
         AND (
           pg_catalog.has_function_privilege(inspector_oid, p.oid, 'EXECUTE')
           OR pg_catalog.has_function_privilege('scrolith_kyc_acceptance_inspector_login', p.oid, 'EXECUTE')
         )
     ) OR pg_catalog.has_database_privilege(inspector_oid, current_database(), 'CREATE')
       OR pg_catalog.has_database_privilege('scrolith_kyc_acceptance_inspector_login', current_database(), 'CREATE')
       OR pg_catalog.has_schema_privilege(inspector_oid, 'public', 'CREATE')
       OR pg_catalog.has_schema_privilege('scrolith_kyc_acceptance_inspector_login', 'public', 'CREATE')
       OR EXISTS (
         SELECT 1
         FROM pg_catalog.pg_database AS d
         CROSS JOIN LATERAL pg_catalog.aclexplode(
           COALESCE(d.datacl, pg_catalog.acldefault('d', d.datdba))
         ) AS acl
         WHERE d.datname = current_database()
           AND acl.grantee IN (inspector_oid, pg_catalog.to_regrole('scrolith_kyc_acceptance_inspector_login'))
           AND acl.privilege_type IN ('CREATE', 'TEMPORARY')
       ) THEN
    RAISE EXCEPTION 'candidate inspector ledger ACL is partial or unexpected; no rollback was applied';
  END IF;
END
$guard$;

REVOKE SELECT (migration_name, finished_at, rolled_back_at)
  ON TABLE public."_prisma_migrations"
  FROM scrolith_kyc_acceptance_inspector;

DO $assertions$
BEGIN
  IF EXISTS (
    SELECT 1 FROM pg_catalog.pg_attribute AS a
    WHERE a.attrelid = 'public."_prisma_migrations"'::regclass
      AND a.attnum > 0 AND NOT a.attisdropped
      AND pg_catalog.has_column_privilege(
        'scrolith_kyc_acceptance_inspector', a.attrelid, a.attnum, 'SELECT'
      )
  ) OR pg_catalog.has_table_privilege(
    'scrolith_kyc_acceptance_inspector', 'public."_prisma_migrations"', 'SELECT'
  ) OR EXISTS (
    SELECT 1 FROM pg_catalog.pg_attribute AS a
    WHERE a.attrelid = 'public."_prisma_migrations"'::regclass
      AND a.attnum > 0 AND NOT a.attisdropped
      AND pg_catalog.has_column_privilege(
        'scrolith_kyc_acceptance_inspector_login', a.attrelid, a.attnum, 'SELECT'
      )
  ) OR pg_catalog.has_table_privilege(
    'scrolith_kyc_acceptance_inspector_login', 'public."_prisma_migrations"', 'SELECT'
  ) THEN
    RAISE EXCEPTION 'candidate inspector ledger SELECT remains after rollback';
  END IF;
END
$assertions$;
COMMIT;

\echo 'Candidate migration-ledger SELECT was revoked; unrelated ACLs were not changed.'
