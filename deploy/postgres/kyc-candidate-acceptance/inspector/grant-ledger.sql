\set ON_ERROR_STOP on

-- Grant only the three ledger columns read by the candidate inspection report.
-- Connect as the dedicated migrator login. The script validates session_user
-- and switches to its NOLOGIN group before beginning the grant transaction.
-- This transaction never reads application rows.
DO $login_identity$
BEGIN
  IF session_user <> 'scrolith_kyc_acceptance_migrator_login' THEN
    RAISE EXCEPTION 'candidate ledger grant requires the dedicated migrator login';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_stat_ssl
    WHERE pid = pg_catalog.pg_backend_pid() AND ssl
  ) THEN
    RAISE EXCEPTION 'candidate ledger grant requires TLS';
  END IF;
END
$login_identity$;

SET ROLE scrolith_kyc_acceptance_migrator;

BEGIN;
SET LOCAL lock_timeout = '5s';

DO $guard$
DECLARE
  ledger_oid oid := pg_catalog.to_regclass('public."_prisma_migrations"');
  migrator_oid oid := pg_catalog.to_regrole('scrolith_kyc_acceptance_migrator');
  inspector_oid oid := pg_catalog.to_regrole('scrolith_kyc_acceptance_inspector');
  inspector_login_oid oid := pg_catalog.to_regrole('scrolith_kyc_acceptance_inspector_login');
  creator_oid oid;
  membership_rows integer;
BEGIN
  IF current_database() <> 'scrolith_kyc_acceptance_test'
     OR current_setting('server_version_num')::integer < 170000
     OR current_setting('server_version_num')::integer >= 180000 THEN
    RAISE EXCEPTION 'candidate ledger grant requires the named PostgreSQL 17 database';
  END IF;
  IF session_user <> 'scrolith_kyc_acceptance_migrator_login'
     OR current_user <> 'scrolith_kyc_acceptance_migrator' THEN
    RAISE EXCEPTION 'candidate ledger grant requires the migrator login with its group active';
  END IF;
  IF ledger_oid IS NULL OR migrator_oid IS NULL OR inspector_oid IS NULL OR inspector_login_oid IS NULL THEN
    RAISE EXCEPTION 'candidate migration ledger or reviewed roles are missing';
  END IF;
  IF (SELECT relowner FROM pg_catalog.pg_class WHERE oid = ledger_oid) <> migrator_oid THEN
    RAISE EXCEPTION 'candidate migration ledger is not owned by the migrator group';
  END IF;
  IF (SELECT count(migration_name) FROM public."_prisma_migrations") = 0 THEN
    RAISE EXCEPTION 'candidate migration ledger is empty';
  END IF;
  IF EXISTS (
    SELECT 1 FROM public."_prisma_migrations"
    WHERE migration_name IS NULL
  ) THEN
    RAISE EXCEPTION 'candidate migration ledger contains an invalid null migration name';
  END IF;
  IF EXISTS (
    SELECT 1 FROM pg_catalog.pg_roles
    WHERE oid IN (inspector_oid, inspector_login_oid)
      AND (rolcanlogin OR rolsuper OR rolcreatedb OR rolcreaterole OR rolreplication OR rolbypassrls)
  ) OR (SELECT rolinherit FROM pg_catalog.pg_roles WHERE oid = inspector_oid)
    OR NOT (SELECT rolinherit FROM pg_catalog.pg_roles WHERE oid = inspector_login_oid) THEN
    RAISE EXCEPTION 'candidate inspector roles must remain disabled and unprivileged before ledger grant';
  END IF;
  SELECT member INTO creator_oid
  FROM pg_catalog.pg_auth_members
  WHERE roleid = inspector_oid AND member <> inspector_login_oid;
  SELECT count(*) INTO membership_rows
  FROM pg_catalog.pg_auth_members
  WHERE roleid IN (inspector_oid, inspector_login_oid)
     OR member IN (inspector_oid, inspector_login_oid);
  IF creator_oid IS NULL OR membership_rows <> 3
     OR NOT EXISTS (
       SELECT 1 FROM pg_catalog.pg_auth_members
       WHERE roleid = inspector_oid AND member = inspector_login_oid
         AND inherit_option AND NOT set_option AND NOT admin_option
     ) OR NOT EXISTS (
       SELECT 1 FROM pg_catalog.pg_auth_members
       WHERE roleid = inspector_oid AND member = creator_oid
         AND admin_option AND NOT inherit_option AND NOT set_option
     ) OR NOT EXISTS (
       SELECT 1 FROM pg_catalog.pg_auth_members
       WHERE roleid = inspector_login_oid AND member = creator_oid
         AND admin_option AND NOT inherit_option AND NOT set_option
     ) OR EXISTS (
       SELECT 1 FROM pg_catalog.pg_auth_members
       WHERE (roleid IN (inspector_oid, inspector_login_oid)
              OR member IN (inspector_oid, inspector_login_oid))
         AND NOT ((roleid = inspector_oid AND member = inspector_login_oid
                   AND inherit_option AND NOT set_option AND NOT admin_option)
              OR (roleid = inspector_oid AND member = creator_oid
                  AND admin_option AND NOT inherit_option AND NOT set_option)
              OR (roleid = inspector_login_oid AND member = creator_oid
                  AND admin_option AND NOT inherit_option AND NOT set_option))
     ) THEN
    RAISE EXCEPTION 'candidate inspector membership differs from the reviewed login/group model';
  END IF;
  IF EXISTS (
    SELECT 1
    FROM pg_catalog.pg_class AS c
    JOIN pg_catalog.pg_namespace AS n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public'
      AND c.relkind IN ('r', 'p', 'v', 'm', 'f')
      AND pg_catalog.has_table_privilege(inspector_oid, c.oid, 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
  ) OR EXISTS (
    SELECT 1
    FROM pg_catalog.pg_class AS c
    JOIN pg_catalog.pg_namespace AS n ON n.oid = c.relnamespace
    JOIN pg_catalog.pg_attribute AS a ON a.attrelid = c.oid
    WHERE n.nspname = 'public' AND a.attnum > 0 AND NOT a.attisdropped
      AND pg_catalog.has_column_privilege(inspector_oid, c.oid, a.attnum, 'SELECT,INSERT,UPDATE,REFERENCES')
  ) OR EXISTS (
    SELECT 1 FROM pg_catalog.pg_class AS c
    JOIN pg_catalog.pg_namespace AS n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public'
      AND c.relkind IN ('r', 'p', 'v', 'm', 'f')
      AND pg_catalog.has_table_privilege(inspector_login_oid, c.oid, 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
  ) OR EXISTS (
    SELECT 1 FROM pg_catalog.pg_class AS c
    JOIN pg_catalog.pg_namespace AS n ON n.oid = c.relnamespace
    JOIN pg_catalog.pg_attribute AS a ON a.attrelid = c.oid
    WHERE n.nspname = 'public' AND a.attnum > 0 AND NOT a.attisdropped
      AND pg_catalog.has_column_privilege(inspector_login_oid, c.oid, a.attnum, 'SELECT,INSERT,UPDATE,REFERENCES')
  ) OR EXISTS (
    SELECT 1 FROM pg_catalog.pg_class AS c
    JOIN pg_catalog.pg_namespace AS n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND c.relkind = 'S'
      AND (pg_catalog.has_sequence_privilege(inspector_oid, c.oid, 'USAGE,SELECT,UPDATE')
           OR pg_catalog.has_sequence_privilege(inspector_login_oid, c.oid, 'USAGE,SELECT,UPDATE'))
  ) OR EXISTS (
    SELECT 1 FROM pg_catalog.pg_proc AS p
    JOIN pg_catalog.pg_namespace AS n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public' AND p.prosecdef
      AND (pg_catalog.has_function_privilege(inspector_oid, p.oid, 'EXECUTE')
           OR pg_catalog.has_function_privilege(inspector_login_oid, p.oid, 'EXECUTE'))
  ) OR EXISTS (
    SELECT 1 FROM pg_catalog.pg_database AS d
    CROSS JOIN LATERAL pg_catalog.aclexplode(
      COALESCE(d.datacl, pg_catalog.acldefault('d', d.datdba))
    ) AS acl
    WHERE d.datname = current_database()
      AND acl.grantee IN (inspector_oid, inspector_login_oid)
      AND acl.privilege_type IN ('CREATE', 'TEMPORARY')
  ) OR pg_catalog.has_database_privilege(inspector_oid, current_database(), 'CREATE')
    OR pg_catalog.has_database_privilege(inspector_login_oid, current_database(), 'CREATE')
    OR pg_catalog.has_schema_privilege(inspector_oid, 'public', 'CREATE')
    OR pg_catalog.has_schema_privilege(inspector_login_oid, 'public', 'CREATE') THEN
    RAISE EXCEPTION 'candidate inspector has unexpected relation privileges before the ledger grant';
  END IF;
  IF EXISTS (
    SELECT 1
    FROM pg_catalog.pg_attribute AS a
    CROSS JOIN LATERAL pg_catalog.aclexplode(a.attacl) AS acl
    WHERE a.attrelid = ledger_oid AND acl.grantee = 0 AND acl.privilege_type = 'SELECT'
  ) THEN
    RAISE EXCEPTION 'PUBLIC can read migration ledger columns; resolve ACL before adding inspector access';
  END IF;
  IF EXISTS (
    SELECT 1 FROM pg_catalog.pg_class AS c
    CROSS JOIN LATERAL pg_catalog.aclexplode(
      COALESCE(c.relacl, pg_catalog.acldefault('r', c.relowner))
    ) AS acl
    WHERE c.oid = ledger_oid AND acl.grantee = 0 AND acl.privilege_type = 'SELECT'
  ) THEN
    RAISE EXCEPTION 'PUBLIC can read the migration ledger; resolve ACL before adding inspector access';
  END IF;
END
$guard$;

GRANT SELECT (migration_name, finished_at, rolled_back_at)
  ON TABLE public."_prisma_migrations"
  TO scrolith_kyc_acceptance_inspector;

DO $assertions$
DECLARE
  ledger_oid oid := 'public."_prisma_migrations"'::regclass;
  inspector_oid oid := 'scrolith_kyc_acceptance_inspector'::regrole;
  expected name[] := ARRAY['finished_at', 'migration_name', 'rolled_back_at']::name[];
  actual name[];
  login_actual name[];
BEGIN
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
     ) THEN
    RAISE EXCEPTION 'candidate inspector ledger ACL does not match the three-column SELECT allowlist';
  END IF;
END
$assertions$;
COMMIT;

\echo 'Candidate inspector can read only migration_name, finished_at, and rolled_back_at.'
