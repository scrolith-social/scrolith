-- Open one short direct-login window for the existing migrator object owner.
-- This changes only the LOGIN attribute; it neither changes the password nor
-- grants membership or application privileges.
\set ON_ERROR_STOP on
\ir scrolith-production-target-guard.sql

\set _policy_commit_missing true
\if :{?expected_policy_source_commit}
  \set _policy_commit_missing false
\endif
\if :_policy_commit_missing
DO $guard$ BEGIN RAISE EXCEPTION 'expected_policy_source_commit is required'; END $guard$;
\endif
SELECT (:'expected_policy_source_commit' ~ '^[0-9a-f]{40}$') AS _policy_commit_valid \gset
\if :_policy_commit_valid
\else
DO $guard$ BEGIN RAISE EXCEPTION 'expected_policy_source_commit must be a 40-character lowercase Git SHA'; END $guard$;
\endif
SELECT set_config('scrolith.expected_policy_source_commit', :'expected_policy_source_commit', false);

BEGIN;
SET LOCAL statement_timeout = '10s';
SET LOCAL lock_timeout = '3s';
DO $open_migrator_session$
DECLARE
  approved_admin TEXT;
BEGIN
  SELECT bootstrap_admin_role INTO approved_admin
    FROM public.scrolith_runtime_policy_state
   WHERE singleton
     AND source_commit = current_setting('scrolith.expected_policy_source_commit', true)
     AND migration_count = 143
     AND last_migration = '20261122100000_restrict_order_gig_history'
     AND ownership_verified
     AND finalized
     AND finalized_at IS NOT NULL;

  IF approved_admin IS NULL OR current_user <> approved_admin THEN
    RAISE EXCEPTION 'session operator is not the finalized policy marker administrator';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_roles
     WHERE rolname = current_user
       AND rolcreaterole
       AND NOT rolsuper
  ) THEN
    RAISE EXCEPTION 'session operator lacks the required non-superuser CREATEROLE authority';
  END IF;
  IF NOT EXISTS (
    SELECT 1
      FROM pg_auth_members membership
      JOIN pg_roles member_role ON member_role.oid = membership.member
      JOIN pg_roles granted_role ON granted_role.oid = membership.roleid
     WHERE member_role.rolname = current_user
       AND granted_role.rolname = 'scrolith_migrator'
       AND membership.admin_option
       AND NOT membership.inherit_option
       AND NOT membership.set_option
  ) THEN
    RAISE EXCEPTION 'session operator lacks the reviewed admin-only migrator membership';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_roles
     WHERE rolname = 'scrolith_migrator'
       AND NOT rolcanlogin
       AND NOT rolsuper
       AND NOT rolcreatedb
       AND NOT rolcreaterole
       AND NOT rolreplication
       AND NOT rolbypassrls
       AND NOT rolinherit
  ) THEN
    RAISE EXCEPTION 'migrator role state differs from the expected NOLOGIN baseline';
  END IF;
  IF NOT (
    pg_has_role(current_user, 'pg_read_all_stats', 'MEMBER')
    OR pg_has_role(current_user, 'pg_monitor', 'MEMBER')
  ) THEN
    RAISE EXCEPTION 'session operator cannot verify all active database sessions';
  END IF;
  IF EXISTS (
    SELECT 1 FROM pg_stat_activity
     WHERE usename = 'scrolith_migrator'
       AND pid <> pg_backend_pid()
  ) THEN
    RAISE EXCEPTION 'a migrator session already exists; do not open another login window';
  END IF;
END
$open_migrator_session$;

ALTER ROLE scrolith_migrator LOGIN;

DO $verify_migrator_login$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_roles
     WHERE rolname = 'scrolith_migrator'
       AND rolcanlogin
       AND NOT rolsuper
       AND NOT rolcreatedb
       AND NOT rolcreaterole
       AND NOT rolreplication
       AND NOT rolbypassrls
       AND NOT rolinherit
  ) THEN
    RAISE EXCEPTION 'migrator LOGIN transition failed or changed additional role attributes';
  END IF;
END
$verify_migrator_login$;
COMMIT;

\echo 'Temporary migrator LOGIN opened; run one approved guarded apply/rollback, then restore NOLOGIN immediately.'
