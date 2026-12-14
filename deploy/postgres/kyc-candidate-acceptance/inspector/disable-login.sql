\set ON_ERROR_STOP on
BEGIN;
SET LOCAL lock_timeout = '5s';
DO $guard$
DECLARE
  operator_oid oid;
  login_oid oid := pg_catalog.to_regrole('scrolith_kyc_acceptance_inspector_login');
BEGIN
  IF current_database() <> 'scrolith_kyc_acceptance_test'
     OR current_setting('server_version_num')::integer < 170000
     OR current_setting('server_version_num')::integer >= 180000
     OR session_user <> current_user THEN
    RAISE EXCEPTION 'candidate inspector disable requires a direct admin session on the named PostgreSQL 17 database';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_stat_ssl WHERE pid = pg_catalog.pg_backend_pid() AND ssl) THEN
    RAISE EXCEPTION 'candidate inspector disable requires TLS';
  END IF;
  SELECT oid INTO operator_oid FROM pg_catalog.pg_roles WHERE rolname = session_user;
  IF operator_oid IS NULL
     OR NOT EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE oid = operator_oid AND rolcreaterole AND NOT rolsuper)
     OR NOT pg_catalog.pg_has_role(operator_oid, 'azure_pg_admin', 'MEMBER') THEN
    RAISE EXCEPTION 'candidate inspector disable requires the authorized Azure PostgreSQL administrator';
  END IF;
  IF login_oid IS NULL OR NOT (SELECT rolcanlogin FROM pg_catalog.pg_roles WHERE oid = login_oid) THEN
    RAISE EXCEPTION 'candidate inspector login is absent or already disabled';
  END IF;
END
$guard$;

ALTER ROLE scrolith_kyc_acceptance_inspector_login NOLOGIN VALID UNTIL 'epoch';
COMMIT;

-- NOLOGIN prevents new connections but does not terminate existing sessions.
-- Do not auto-terminate them; wait for the bounded inspection to exit, then
-- verify this count is zero before deleting any task-owned role or secret.
SELECT count(*)::integer AS inspector_sessions_remaining
FROM pg_catalog.pg_stat_activity
WHERE usename = 'scrolith_kyc_acceptance_inspector_login';
\echo 'Login is NOLOGIN. Any remaining session must be handled by the database owner.'
