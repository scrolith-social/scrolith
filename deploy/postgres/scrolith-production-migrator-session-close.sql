-- Restore NOLOGIN before running verification that could fail. This change
-- prevents new migrator connections but does not terminate existing sessions.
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
ALTER ROLE scrolith_migrator NOLOGIN;
COMMIT;

DO $verify_migrator_close$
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
    RAISE EXCEPTION 'NOLOGIN was restored, but the session operator is not the finalized policy marker administrator';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_roles
     WHERE rolname = current_user
       AND rolcreaterole
       AND NOT rolsuper
  ) THEN
    RAISE EXCEPTION 'NOLOGIN was restored, but the session operator lacks the expected non-superuser CREATEROLE authority';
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
    RAISE EXCEPTION 'NOLOGIN was restored, but the session operator lacks the reviewed admin-only migrator membership';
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
    RAISE EXCEPTION 'migrator NOLOGIN was restored, but role attributes differ from the expected non-elevated state';
  END IF;
  IF NOT (
    pg_has_role(current_user, 'pg_read_all_stats', 'MEMBER')
    OR pg_has_role(current_user, 'pg_monitor', 'MEMBER')
  ) THEN
    RAISE EXCEPTION 'migrator NOLOGIN was restored, but the operator cannot verify all active sessions';
  END IF;
  IF EXISTS (
    SELECT 1 FROM pg_stat_activity
     WHERE usename = 'scrolith_migrator'
       AND pid <> pg_backend_pid()
  ) THEN
    RAISE EXCEPTION 'migrator NOLOGIN was restored, but active migrator sessions remain; drain them under the approved DBA procedure';
  END IF;
END
$verify_migrator_close$;

\echo 'NOLOGIN is restored and no other migrator session remains.'
