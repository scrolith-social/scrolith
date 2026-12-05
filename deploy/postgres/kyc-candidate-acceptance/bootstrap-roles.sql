\set ON_ERROR_STOP on
BEGIN;
SET LOCAL lock_timeout = '5s';

-- Candidate-only role bootstrap. Group roles carry privileges; the separate
-- login principals have no passwords here. Provision credentials separately.
-- Run only after preflight.sql passes.
DO $guard$
DECLARE
  runtime_oid oid;
  runtime_login_oid oid;
  migrator_oid oid;
  migrator_login_oid oid;
BEGIN
  IF current_database() <> 'scrolith_kyc_acceptance_test' THEN
    RAISE EXCEPTION 'candidate role bootstrap target database mismatch';
  END IF;
  IF current_setting('server_version_num')::integer < 170000
     OR current_setting('server_version_num')::integer >= 180000 THEN
    RAISE EXCEPTION 'candidate database must be PostgreSQL 17';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_stat_ssl
    WHERE pid = pg_catalog.pg_backend_pid() AND ssl
  ) THEN
    RAISE EXCEPTION 'candidate role bootstrap requires a TLS connection';
  END IF;

  IF EXISTS (
    SELECT 1 FROM pg_catalog.pg_roles
    WHERE rolname IN (
      'scrolith_kyc_acceptance_runtime',
      'scrolith_kyc_acceptance_runtime_login',
      'scrolith_kyc_acceptance_migrator',
      'scrolith_kyc_acceptance_migrator_login'
    )
  ) THEN
    RAISE EXCEPTION 'candidate roles already exist; stop for separate role-state review';
  END IF;

  EXECUTE 'CREATE ROLE scrolith_kyc_acceptance_runtime NOLOGIN INHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS';
  EXECUTE 'CREATE ROLE scrolith_kyc_acceptance_migrator NOLOGIN INHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS';
  EXECUTE 'CREATE ROLE scrolith_kyc_acceptance_runtime_login LOGIN INHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS';
  EXECUTE 'CREATE ROLE scrolith_kyc_acceptance_migrator_login LOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS';

  IF EXISTS (
    SELECT 1 FROM pg_catalog.pg_roles
    WHERE rolname IN ('scrolith_kyc_acceptance_runtime', 'scrolith_kyc_acceptance_migrator')
      AND (rolsuper OR rolcreaterole OR rolcreatedb OR rolcanlogin OR NOT rolinherit OR rolreplication OR rolbypassrls OR rolconfig IS NOT NULL)
  ) OR EXISTS (
    SELECT 1 FROM pg_catalog.pg_roles
    WHERE rolname = 'scrolith_kyc_acceptance_runtime_login'
      AND (rolsuper OR rolcreaterole OR rolcreatedb OR NOT rolcanlogin OR NOT rolinherit OR rolreplication OR rolbypassrls OR rolconfig IS NOT NULL)
  ) OR EXISTS (
    SELECT 1 FROM pg_catalog.pg_roles
    WHERE rolname = 'scrolith_kyc_acceptance_migrator_login'
      AND (rolsuper OR rolcreaterole OR rolcreatedb OR NOT rolcanlogin OR rolinherit OR rolreplication OR rolbypassrls OR rolconfig IS NOT NULL)
  ) THEN
    RAISE EXCEPTION 'candidate role attributes differ from the reviewed group/login model';
  END IF;

  SELECT oid INTO runtime_oid FROM pg_catalog.pg_roles WHERE rolname = 'scrolith_kyc_acceptance_runtime';
  SELECT oid INTO runtime_login_oid FROM pg_catalog.pg_roles WHERE rolname = 'scrolith_kyc_acceptance_runtime_login';
  SELECT oid INTO migrator_oid FROM pg_catalog.pg_roles WHERE rolname = 'scrolith_kyc_acceptance_migrator';
  SELECT oid INTO migrator_login_oid FROM pg_catalog.pg_roles WHERE rolname = 'scrolith_kyc_acceptance_migrator_login';

  IF EXISTS (
    SELECT 1 FROM pg_catalog.pg_auth_members AS m
    WHERE (m.member IN (runtime_oid, runtime_login_oid, migrator_oid, migrator_login_oid)
       OR m.roleid IN (runtime_oid, runtime_login_oid, migrator_oid, migrator_login_oid))
      AND NOT (
        (m.roleid = runtime_oid AND m.member = runtime_login_oid
          AND m.inherit_option AND NOT m.set_option AND NOT m.admin_option)
        OR
        (m.roleid = migrator_oid AND m.member = migrator_login_oid
          AND NOT m.inherit_option AND m.set_option AND NOT m.admin_option)
      )
  ) THEN
    RAISE EXCEPTION 'candidate roles have an unexpected membership; stop for review';
  END IF;
END
$guard$;

-- Runtime inherits only runtime grants and cannot SET ROLE to its group.
GRANT scrolith_kyc_acceptance_runtime TO scrolith_kyc_acceptance_runtime_login
  WITH INHERIT TRUE, SET FALSE;
-- The migration URL must start its session with options=-c role=<group> so
-- migration-created objects are owned by the NOLOGIN migrator group.
GRANT scrolith_kyc_acceptance_migrator TO scrolith_kyc_acceptance_migrator_login
  WITH INHERIT FALSE, SET TRUE;

DO $membership_check$
BEGIN
  IF (SELECT count(*) FROM pg_catalog.pg_auth_members AS m
      JOIN pg_catalog.pg_roles AS granted ON granted.oid = m.roleid
      JOIN pg_catalog.pg_roles AS member ON member.oid = m.member
      WHERE (granted.rolname, member.rolname) IN (
        ('scrolith_kyc_acceptance_runtime', 'scrolith_kyc_acceptance_runtime_login'),
        ('scrolith_kyc_acceptance_migrator', 'scrolith_kyc_acceptance_migrator_login')
      )
        AND ((granted.rolname = 'scrolith_kyc_acceptance_runtime'
              AND m.inherit_option AND NOT m.set_option AND NOT m.admin_option)
          OR (granted.rolname = 'scrolith_kyc_acceptance_migrator'
              AND NOT m.inherit_option AND m.set_option AND NOT m.admin_option))) <> 2
     OR EXISTS (
       SELECT 1 FROM pg_catalog.pg_auth_members AS m
       JOIN pg_catalog.pg_roles AS granted ON granted.oid = m.roleid
       JOIN pg_catalog.pg_roles AS member ON member.oid = m.member
       WHERE (granted.rolname IN (
                'scrolith_kyc_acceptance_runtime',
                'scrolith_kyc_acceptance_runtime_login',
                'scrolith_kyc_acceptance_migrator',
                'scrolith_kyc_acceptance_migrator_login'
              )
          OR member.rolname IN (
                'scrolith_kyc_acceptance_runtime',
                'scrolith_kyc_acceptance_runtime_login',
                'scrolith_kyc_acceptance_migrator',
                'scrolith_kyc_acceptance_migrator_login'
              ))
         AND NOT (
           (granted.rolname = 'scrolith_kyc_acceptance_runtime'
             AND member.rolname = 'scrolith_kyc_acceptance_runtime_login'
             AND m.inherit_option AND NOT m.set_option AND NOT m.admin_option)
           OR (granted.rolname = 'scrolith_kyc_acceptance_migrator'
             AND member.rolname = 'scrolith_kyc_acceptance_migrator_login'
             AND NOT m.inherit_option AND m.set_option AND NOT m.admin_option)
         )
     ) THEN
    RAISE EXCEPTION 'candidate login/group membership options differ from the reviewed model';
  END IF;
END
$membership_check$;

GRANT CONNECT ON DATABASE scrolith_kyc_acceptance_test
  TO scrolith_kyc_acceptance_runtime, scrolith_kyc_acceptance_migrator;
-- NOINHERIT means the migrator login cannot inherit CONNECT from its group
-- before startup options activate the group role, so grant CONNECT directly.
GRANT CONNECT ON DATABASE scrolith_kyc_acceptance_test
  TO scrolith_kyc_acceptance_migrator_login;
REVOKE CREATE ON SCHEMA public FROM PUBLIC;
GRANT USAGE ON SCHEMA public TO scrolith_kyc_acceptance_runtime;
GRANT USAGE, CREATE ON SCHEMA public TO scrolith_kyc_acceptance_migrator;

COMMIT;
