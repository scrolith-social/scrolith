\set ON_ERROR_STOP on
BEGIN;
SET LOCAL lock_timeout = '5s';
DO $guard$
DECLARE
  operator_oid oid;
  group_oid oid := pg_catalog.to_regrole('scrolith_kyc_acceptance_inspector');
  login_oid oid := pg_catalog.to_regrole('scrolith_kyc_acceptance_inspector_login');
BEGIN
  IF current_database() <> 'scrolith_kyc_acceptance_test'
     OR current_setting('server_version_num')::integer < 170000
     OR current_setting('server_version_num')::integer >= 180000
     OR session_user <> current_user THEN
    RAISE EXCEPTION 'candidate inspector cleanup requires a direct admin session on the named PostgreSQL 17 database';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_stat_ssl WHERE pid = pg_catalog.pg_backend_pid() AND ssl) THEN
    RAISE EXCEPTION 'candidate inspector cleanup requires TLS';
  END IF;
  SELECT oid INTO operator_oid FROM pg_catalog.pg_roles WHERE rolname = session_user;
  IF operator_oid IS NULL
     OR NOT EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE oid = operator_oid AND rolcreaterole AND NOT rolsuper)
     OR NOT pg_catalog.pg_has_role(operator_oid, 'azure_pg_admin', 'MEMBER') THEN
    RAISE EXCEPTION 'candidate inspector cleanup requires the authorized Azure PostgreSQL administrator';
  END IF;
  IF group_oid IS NULL OR login_oid IS NULL THEN
    RAISE EXCEPTION 'candidate inspector role pair is missing or partially removed';
  END IF;
  IF (SELECT rolcanlogin FROM pg_catalog.pg_roles WHERE oid = group_oid)
     OR (SELECT rolcanlogin FROM pg_catalog.pg_roles WHERE oid = login_oid) THEN
    RAISE EXCEPTION 'both candidate inspector roles must be NOLOGIN before cleanup';
  END IF;
  IF EXISTS (
    SELECT 1 FROM pg_catalog.pg_roles
    WHERE oid IN (group_oid, login_oid)
      AND (rolsuper OR rolcreatedb OR rolcreaterole OR rolreplication OR rolbypassrls)
  ) OR (SELECT rolinherit FROM pg_catalog.pg_roles WHERE oid = group_oid)
    OR NOT (SELECT rolinherit FROM pg_catalog.pg_roles WHERE oid = login_oid) THEN
    RAISE EXCEPTION 'candidate inspector role attributes changed; preserve state for review';
  END IF;
  IF EXISTS (
    SELECT 1 FROM pg_catalog.pg_stat_activity
    WHERE usename = 'scrolith_kyc_acceptance_inspector_login'
  ) THEN
    RAISE EXCEPTION 'candidate inspector still has active sessions';
  END IF;
  IF pg_catalog.to_regclass('public."_prisma_migrations"') IS NOT NULL AND EXISTS (
    SELECT 1 FROM pg_catalog.pg_attribute AS a
    WHERE a.attrelid = 'public."_prisma_migrations"'::regclass
      AND a.attnum > 0 AND NOT a.attisdropped
      AND pg_catalog.has_column_privilege(group_oid, a.attrelid, a.attnum, 'SELECT')
  ) THEN
    RAISE EXCEPTION 'revoke the reviewed migration-ledger grant before role cleanup';
  END IF;
  IF EXISTS (
    SELECT 1 FROM pg_catalog.pg_class AS c
    JOIN pg_catalog.pg_namespace AS n ON n.oid = c.relnamespace
    JOIN pg_catalog.pg_attribute AS a ON a.attrelid = c.oid
    WHERE n.nspname = 'public' AND a.attnum > 0 AND NOT a.attisdropped
      AND (pg_catalog.has_column_privilege(group_oid, c.oid, a.attnum, 'SELECT,INSERT,UPDATE,REFERENCES')
           OR pg_catalog.has_column_privilege(login_oid, c.oid, a.attnum, 'SELECT,INSERT,UPDATE,REFERENCES'))
  ) THEN
    RAISE EXCEPTION 'candidate inspector has unexpected public column privileges';
  END IF;
  IF EXISTS (
    SELECT 1 FROM pg_catalog.pg_class AS c
    JOIN pg_catalog.pg_namespace AS n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public'
      AND c.relkind IN ('r', 'p', 'v', 'm', 'f')
      AND (pg_catalog.has_table_privilege(group_oid, c.oid, 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
           OR pg_catalog.has_table_privilege(login_oid, c.oid, 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER'))
  ) THEN
    RAISE EXCEPTION 'candidate inspector has unexpected public relation privileges';
  END IF;
  IF EXISTS (
    SELECT 1 FROM pg_catalog.pg_class AS c
    JOIN pg_catalog.pg_namespace AS n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND c.relkind = 'S'
      AND (pg_catalog.has_sequence_privilege(group_oid, c.oid, 'USAGE,SELECT,UPDATE')
           OR pg_catalog.has_sequence_privilege(login_oid, c.oid, 'USAGE,SELECT,UPDATE'))
  ) THEN
    RAISE EXCEPTION 'candidate inspector has unexpected sequence privileges';
  END IF;
  IF EXISTS (
    SELECT 1 FROM pg_catalog.pg_proc AS p
    JOIN pg_catalog.pg_namespace AS n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public' AND p.prosecdef
      AND (pg_catalog.has_function_privilege(group_oid, p.oid, 'EXECUTE')
           OR pg_catalog.has_function_privilege(login_oid, p.oid, 'EXECUTE'))
  ) THEN
    RAISE EXCEPTION 'candidate inspector has unexpected SECURITY DEFINER execution privilege';
  END IF;
  IF (SELECT count(*) FROM pg_catalog.pg_auth_members
      WHERE roleid IN (group_oid, login_oid) OR member IN (group_oid, login_oid)) <> 3
     OR NOT EXISTS (
       SELECT 1 FROM pg_catalog.pg_auth_members
       WHERE roleid = group_oid AND member = login_oid
         AND inherit_option AND NOT set_option AND NOT admin_option
     ) OR NOT EXISTS (
       SELECT 1 FROM pg_catalog.pg_auth_members
       WHERE roleid = group_oid AND member = operator_oid
         AND admin_option AND NOT inherit_option AND NOT set_option
     ) OR NOT EXISTS (
       SELECT 1 FROM pg_catalog.pg_auth_members
       WHERE roleid = login_oid AND member = operator_oid
         AND admin_option AND NOT inherit_option AND NOT set_option
     ) OR EXISTS (
    SELECT 1 FROM pg_catalog.pg_auth_members
    WHERE (roleid IN (group_oid, login_oid) OR member IN (group_oid, login_oid))
      AND NOT ((roleid = group_oid AND member = login_oid
                AND inherit_option AND NOT set_option AND NOT admin_option)
           OR (member = operator_oid AND roleid IN (group_oid, login_oid)
               AND admin_option AND NOT inherit_option AND NOT set_option))
  ) THEN
    RAISE EXCEPTION 'candidate inspector has unexpected memberships; preserve state for review';
  END IF;
  IF EXISTS (
    SELECT 1
    FROM pg_catalog.pg_database AS d
    CROSS JOIN LATERAL pg_catalog.aclexplode(
      COALESCE(d.datacl, pg_catalog.acldefault('d', d.datdba))
    ) AS acl
    WHERE d.datname = current_database()
      AND acl.grantee IN (group_oid, login_oid)
      AND acl.privilege_type IN ('CREATE', 'TEMPORARY')
  ) OR pg_catalog.has_database_privilege(group_oid, current_database(), 'CREATE')
    OR pg_catalog.has_database_privilege(login_oid, current_database(), 'CREATE')
    OR pg_catalog.has_schema_privilege(group_oid, 'public', 'CREATE')
    OR pg_catalog.has_schema_privilege(login_oid, 'public', 'CREATE') THEN
    RAISE EXCEPTION 'candidate inspector has unexpected database/schema privileges';
  END IF;
  IF EXISTS (
    SELECT 1 FROM pg_catalog.pg_namespace AS n
    JOIN pg_catalog.pg_class AS c ON c.relnamespace = n.oid
    WHERE n.nspname = 'public' AND c.relowner IN (group_oid, login_oid)
  ) THEN
    RAISE EXCEPTION 'candidate inspector owns a relation; do not drop roles automatically';
  END IF;
END
$guard$;

REVOKE USAGE ON SCHEMA public FROM scrolith_kyc_acceptance_inspector;
REVOKE CONNECT ON DATABASE scrolith_kyc_acceptance_test FROM scrolith_kyc_acceptance_inspector;
REVOKE scrolith_kyc_acceptance_inspector FROM scrolith_kyc_acceptance_inspector_login;
DROP ROLE scrolith_kyc_acceptance_inspector_login;
DROP ROLE scrolith_kyc_acceptance_inspector;
COMMIT;
\echo 'Candidate inspector roles removed; no data, application role, migration, or Key Vault entry was changed.'
