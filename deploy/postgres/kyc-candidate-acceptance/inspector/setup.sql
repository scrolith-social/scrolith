\set ON_ERROR_STOP on
BEGIN;
SET LOCAL lock_timeout = '5s';

\echo SCROLITH_INSPECTOR_PHASE preflight
DO $preflight$
DECLARE
  operator_oid oid;
  runtime_oid oid;
  runtime_login_oid oid;
  migrator_oid oid;
  migrator_login_oid oid;
BEGIN
  IF current_database() <> 'scrolith_kyc_acceptance_test' THEN
    RAISE EXCEPTION 'candidate inspector setup target database mismatch';
  END IF;
  IF current_setting('server_version_num')::integer < 170000
     OR current_setting('server_version_num')::integer >= 180000 THEN
    RAISE EXCEPTION 'candidate inspector setup requires PostgreSQL 17';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_stat_ssl
    WHERE pid = pg_catalog.pg_backend_pid() AND ssl
  ) THEN
    RAISE EXCEPTION 'candidate inspector setup requires TLS';
  END IF;
  IF session_user <> current_user THEN
    RAISE EXCEPTION 'candidate inspector setup must run directly as the authorized database administrator';
  END IF;

  SELECT oid INTO operator_oid FROM pg_catalog.pg_roles WHERE rolname = session_user;
  IF operator_oid IS NULL
     OR NOT EXISTS (
       SELECT 1 FROM pg_catalog.pg_roles
       WHERE oid = operator_oid AND rolcreaterole AND NOT rolsuper
     )
     OR NOT pg_catalog.pg_has_role(operator_oid, 'azure_pg_admin', 'MEMBER') THEN
    RAISE EXCEPTION 'candidate inspector setup requires the Azure PostgreSQL administrator with CREATEROLE';
  END IF;

  SELECT oid INTO runtime_oid FROM pg_catalog.pg_roles WHERE rolname = 'scrolith_kyc_acceptance_runtime';
  SELECT oid INTO runtime_login_oid FROM pg_catalog.pg_roles WHERE rolname = 'scrolith_kyc_acceptance_runtime_login';
  SELECT oid INTO migrator_oid FROM pg_catalog.pg_roles WHERE rolname = 'scrolith_kyc_acceptance_migrator';
  SELECT oid INTO migrator_login_oid FROM pg_catalog.pg_roles WHERE rolname = 'scrolith_kyc_acceptance_migrator_login';
  IF runtime_oid IS NULL OR runtime_login_oid IS NULL OR migrator_oid IS NULL OR migrator_login_oid IS NULL THEN
    RAISE EXCEPTION 'candidate runtime and migrator group/login roles must already exist';
  END IF;
  IF (SELECT rolcanlogin OR rolsuper OR rolcreatedb OR rolcreaterole OR rolreplication OR rolbypassrls OR NOT rolinherit
      FROM pg_catalog.pg_roles WHERE oid = runtime_oid)
     OR (SELECT NOT rolcanlogin OR rolsuper OR rolcreatedb OR rolcreaterole OR rolreplication OR rolbypassrls OR NOT rolinherit
         FROM pg_catalog.pg_roles WHERE oid = runtime_login_oid)
     OR (SELECT rolcanlogin OR rolsuper OR rolcreatedb OR rolcreaterole OR rolreplication OR rolbypassrls OR NOT rolinherit
         FROM pg_catalog.pg_roles WHERE oid = migrator_oid)
     OR (SELECT NOT rolcanlogin OR rolsuper OR rolcreatedb OR rolcreaterole OR rolreplication OR rolbypassrls OR rolinherit
         FROM pg_catalog.pg_roles WHERE oid = migrator_login_oid) THEN
    RAISE EXCEPTION 'candidate runtime or migrator role attributes do not match the reviewed role model';
  END IF;
  IF NOT EXISTS (
       SELECT 1 FROM pg_catalog.pg_auth_members
       WHERE roleid = runtime_oid AND member = runtime_login_oid
         AND inherit_option AND NOT set_option AND NOT admin_option
     ) OR NOT EXISTS (
       SELECT 1 FROM pg_catalog.pg_auth_members
       WHERE roleid = migrator_oid AND member = migrator_login_oid
         AND NOT inherit_option AND set_option AND NOT admin_option
     ) THEN
    RAISE EXCEPTION 'candidate runtime/migrator login membership options differ from the reviewed role model';
  END IF;
  IF EXISTS (
    SELECT 1 FROM pg_catalog.pg_roles
    WHERE rolname IN ('scrolith_kyc_acceptance_inspector', 'scrolith_kyc_acceptance_inspector_login')
  ) THEN
    RAISE EXCEPTION 'candidate inspector role names already exist; stop for separate state review';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_namespace WHERE nspname = 'public') THEN
    RAISE EXCEPTION 'candidate public schema is missing';
  END IF;
  IF EXISTS (
    SELECT 1
    FROM pg_catalog.pg_database AS d
    CROSS JOIN LATERAL pg_catalog.aclexplode(
      COALESCE(d.datacl, pg_catalog.acldefault('d', d.datdba))
    ) AS acl
    WHERE d.datname = current_database()
      AND acl.grantee = 0
      AND acl.privilege_type = 'CREATE'
  ) THEN
    RAISE EXCEPTION 'PUBLIC can create schemas in the candidate database; resolve this existing ACL before inspector setup';
  END IF;
  IF EXISTS (
    SELECT 1
    FROM pg_catalog.pg_namespace AS n
    CROSS JOIN LATERAL pg_catalog.aclexplode(
      COALESCE(n.nspacl, pg_catalog.acldefault('n', n.nspowner))
    ) AS acl
    WHERE n.nspname = 'public'
      AND acl.grantee = 0
      AND acl.privilege_type = 'CREATE'
  ) THEN
    RAISE EXCEPTION 'PUBLIC can create objects in public; resolve this existing ACL before inspector setup';
  END IF;

  -- A no-table-grant inspector must not receive application-row access through
  -- PUBLIC. Check both relation and column ACLs before creating its login.
  IF EXISTS (
    SELECT 1
    FROM pg_catalog.pg_class AS c
    JOIN pg_catalog.pg_namespace AS n ON n.oid = c.relnamespace
    CROSS JOIN LATERAL pg_catalog.aclexplode(
      COALESCE(c.relacl, pg_catalog.acldefault(
        CASE WHEN c.relkind = 'S' THEN 'S'::"char" ELSE 'r'::"char" END, c.relowner
      ))
    ) AS acl
    WHERE n.nspname = 'public'
      AND c.relkind IN ('r', 'p', 'v', 'm', 'f')
      AND acl.grantee = 0
      AND acl.privilege_type = 'SELECT'
  ) OR EXISTS (
    SELECT 1
    FROM pg_catalog.pg_attribute AS a
    JOIN pg_catalog.pg_class AS c ON c.oid = a.attrelid
    JOIN pg_catalog.pg_namespace AS n ON n.oid = c.relnamespace
    CROSS JOIN LATERAL pg_catalog.aclexplode(a.attacl) AS acl
    WHERE n.nspname = 'public'
      AND a.attnum > 0
      AND NOT a.attisdropped
      AND acl.grantee = 0
      AND acl.privilege_type = 'SELECT'
  ) THEN
    RAISE EXCEPTION 'PUBLIC can read a public-schema relation or column; resolve the ACL before inspector setup';
  END IF;

  -- A public SECURITY DEFINER function could bypass table ACLs. Do not create
  -- the inspector if an existing public-executable definer function exists.
  IF EXISTS (
    SELECT 1 FROM pg_catalog.pg_proc AS p
    JOIN pg_catalog.pg_namespace AS n ON n.oid = p.pronamespace
    CROSS JOIN LATERAL pg_catalog.aclexplode(COALESCE(p.proacl, pg_catalog.acldefault('f', p.proowner))) AS a
    WHERE n.nspname = 'public' AND p.prosecdef AND a.grantee = 0 AND a.privilege_type = 'EXECUTE'
  ) THEN
    RAISE EXCEPTION 'PUBLIC can execute a SECURITY DEFINER function in public; resolve the ACL before inspector setup';
  END IF;
  IF EXISTS (
    SELECT 1 FROM pg_catalog.pg_class AS c
    JOIN pg_catalog.pg_namespace AS n ON n.oid = c.relnamespace
    CROSS JOIN LATERAL pg_catalog.aclexplode(COALESCE(c.relacl, pg_catalog.acldefault('S', c.relowner))) AS a
    WHERE n.nspname = 'public' AND c.relkind = 'S' AND a.grantee = 0
      AND a.privilege_type IN ('USAGE', 'SELECT', 'UPDATE')
  ) THEN
    RAISE EXCEPTION 'PUBLIC has sequence privileges in public; resolve the ACL before inspector setup';
  END IF;
END
$preflight$;

-- No password is set here. Provision it through the approved interactive
-- password prompt and secret store, then run enable-login.sql separately.
\echo SCROLITH_INSPECTOR_PHASE role-creation
DO $create_roles$
BEGIN
  EXECUTE 'CREATE ROLE scrolith_kyc_acceptance_inspector NOLOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS';
  EXECUTE 'CREATE ROLE scrolith_kyc_acceptance_inspector_login NOLOGIN INHERIT CONNECTION LIMIT 1 NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS';
END
$create_roles$;

\echo SCROLITH_INSPECTOR_PHASE base-grants
GRANT scrolith_kyc_acceptance_inspector TO scrolith_kyc_acceptance_inspector_login
  WITH INHERIT TRUE, SET FALSE, ADMIN FALSE;
GRANT CONNECT ON DATABASE scrolith_kyc_acceptance_test
  TO scrolith_kyc_acceptance_inspector;
GRANT USAGE ON SCHEMA public TO scrolith_kyc_acceptance_inspector;

\echo SCROLITH_INSPECTOR_PHASE privilege-assertions
DO $assertions$
DECLARE
  inspector_oid oid := 'scrolith_kyc_acceptance_inspector'::regrole;
  login_oid oid := 'scrolith_kyc_acceptance_inspector_login'::regrole;
  creator_oid oid := session_user::regrole;
  membership_rows integer;
BEGIN
  IF (SELECT rolcanlogin OR rolsuper OR rolcreatedb OR rolcreaterole OR rolreplication OR rolbypassrls OR rolinherit
      FROM pg_catalog.pg_roles WHERE oid = inspector_oid)
      OR (SELECT rolcanlogin OR rolconnlimit <> 1 OR rolsuper OR rolcreatedb OR rolcreaterole OR rolreplication OR rolbypassrls OR NOT rolinherit
          FROM pg_catalog.pg_roles WHERE oid = login_oid) THEN
    RAISE EXCEPTION 'candidate inspector roles have unexpected role attributes';
  END IF;
  SELECT count(*) INTO membership_rows
  FROM pg_catalog.pg_auth_members
  WHERE roleid IN (inspector_oid, login_oid) OR member IN (inspector_oid, login_oid);
  IF membership_rows <> 3
     OR NOT EXISTS (
       SELECT 1 FROM pg_catalog.pg_auth_members
       WHERE roleid = inspector_oid AND member = login_oid
         AND inherit_option AND NOT set_option AND NOT admin_option
     )
     OR NOT EXISTS (
       SELECT 1 FROM pg_catalog.pg_auth_members
       WHERE roleid = inspector_oid AND member = creator_oid
         AND admin_option AND NOT inherit_option AND NOT set_option
     )
     OR NOT EXISTS (
       SELECT 1 FROM pg_catalog.pg_auth_members
       WHERE roleid = login_oid AND member = creator_oid
         AND admin_option AND NOT inherit_option AND NOT set_option
     ) THEN
    RAISE EXCEPTION 'candidate inspector memberships differ from the login/group and creator-only model';
  END IF;
  IF pg_catalog.has_database_privilege(inspector_oid, current_database(), 'CREATE')
     OR pg_catalog.has_schema_privilege(inspector_oid, 'public', 'CREATE')
     OR NOT pg_catalog.has_database_privilege(inspector_oid, current_database(), 'CONNECT')
     OR NOT pg_catalog.has_schema_privilege(inspector_oid, 'public', 'USAGE') THEN
    RAISE EXCEPTION 'candidate inspector database/schema grants differ from CONNECT and USAGE only';
  END IF;
  IF EXISTS (
    SELECT 1
    FROM pg_catalog.pg_database AS d
    CROSS JOIN LATERAL pg_catalog.aclexplode(
      COALESCE(d.datacl, pg_catalog.acldefault('d', d.datdba))
    ) AS acl
    WHERE d.datname = current_database()
      AND acl.grantee IN (inspector_oid, login_oid)
      AND acl.privilege_type IN ('CREATE', 'TEMPORARY')
  ) THEN
    RAISE EXCEPTION 'candidate inspector roles have an unexpected direct database privilege';
  END IF;
  -- Keep the prohibited paths as individual assertions. This preserves the
  -- fail-closed model while allowing the PG17 harness to identify the exact
  -- offending path using only the numeric RAISE location.
  IF pg_catalog.pg_has_role(login_oid, 'scrolith_kyc_acceptance_runtime', 'MEMBER') THEN
    RAISE EXCEPTION 'candidate inspector login must not be a runtime member';
  END IF;
  IF pg_catalog.pg_has_role(login_oid, 'scrolith_kyc_acceptance_migrator', 'MEMBER') THEN
    RAISE EXCEPTION 'candidate inspector login must not be a migrator member';
  END IF;
  IF pg_catalog.pg_has_role(login_oid, 'azure_pg_admin', 'MEMBER') THEN
    RAISE EXCEPTION 'candidate inspector login must not be an Azure administrator member';
  END IF;
  IF pg_catalog.pg_has_role(inspector_oid, 'scrolith_kyc_acceptance_runtime', 'MEMBER') THEN
    RAISE EXCEPTION 'candidate inspector group must not be a runtime member';
  END IF;
  IF pg_catalog.pg_has_role(inspector_oid, 'scrolith_kyc_acceptance_migrator', 'MEMBER') THEN
    RAISE EXCEPTION 'candidate inspector group must not be a migrator member';
  END IF;
  IF pg_catalog.pg_has_role(inspector_oid, 'azure_pg_admin', 'MEMBER') THEN
    RAISE EXCEPTION 'candidate inspector group must not be an Azure administrator member';
  END IF;
  IF EXISTS (
    SELECT 1 FROM pg_catalog.pg_class AS c
    JOIN pg_catalog.pg_namespace AS n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public'
      AND c.relkind IN ('r', 'p', 'v', 'm', 'f')
      AND pg_catalog.has_table_privilege(inspector_oid, c.oid, 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
  ) THEN
    RAISE EXCEPTION 'candidate inspector unexpectedly has table privileges before the migration-ledger grant';
  END IF;
  IF EXISTS (
    SELECT 1 FROM pg_catalog.pg_class AS c
    JOIN pg_catalog.pg_namespace AS n ON n.oid = c.relnamespace
    JOIN pg_catalog.pg_attribute AS a ON a.attrelid = c.oid
    WHERE n.nspname = 'public' AND a.attnum > 0 AND NOT a.attisdropped
      AND pg_catalog.has_column_privilege(inspector_oid, c.oid, a.attnum, 'SELECT,INSERT,UPDATE,REFERENCES')
  ) THEN
    RAISE EXCEPTION 'candidate inspector unexpectedly has column privileges before the migration-ledger grant';
  END IF;
  IF EXISTS (
    SELECT 1 FROM pg_catalog.pg_proc AS p
    JOIN pg_catalog.pg_namespace AS n ON n.oid = p.pronamespace
    CROSS JOIN LATERAL pg_catalog.aclexplode(
      COALESCE(p.proacl, pg_catalog.acldefault('f'::"char", p.proowner))
    ) AS acl
    WHERE n.nspname = 'public' AND p.prosecdef
      AND acl.grantee IN (inspector_oid, login_oid)
      AND acl.privilege_type = 'EXECUTE'
  ) OR EXISTS (
    SELECT 1 FROM pg_catalog.pg_class AS c
    JOIN pg_catalog.pg_namespace AS n ON n.oid = c.relnamespace
    CROSS JOIN LATERAL pg_catalog.aclexplode(
      COALESCE(c.relacl, pg_catalog.acldefault('s'::"char", c.relowner))
    ) AS acl
    WHERE n.nspname = 'public' AND c.relkind = 'S'
      AND acl.grantee IN (inspector_oid, login_oid)
      AND acl.privilege_type IN ('USAGE', 'SELECT', 'UPDATE')
  ) THEN
    RAISE EXCEPTION 'candidate inspector has an unapproved SECURITY DEFINER or sequence privilege';
  END IF;
END
$assertions$;

COMMIT;
\echo 'Candidate inspector roles created disabled; no password or ledger grant was applied.'
