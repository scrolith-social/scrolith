\set ON_ERROR_STOP on
BEGIN READ ONLY;
SET LOCAL statement_timeout = '30s';
SET LOCAL lock_timeout = '5s';

-- Read-only catalog inspection. Never select application rows or secret data.
DO $guard$
BEGIN
  IF current_database() <> 'scrolith_kyc_acceptance_test' THEN
    RAISE EXCEPTION 'candidate inspection target database mismatch';
  END IF;
  IF current_setting('server_version_num')::integer < 170000
     OR current_setting('server_version_num')::integer >= 180000 THEN
    RAISE EXCEPTION 'candidate database must be PostgreSQL 17';
  END IF;
  IF session_user <> 'scrolith_kyc_acceptance_inspector_login'
     OR current_user <> 'scrolith_kyc_acceptance_inspector_login'
     OR NOT pg_catalog.pg_has_role(
       session_user, 'scrolith_kyc_acceptance_inspector', 'USAGE'
     ) THEN
    RAISE EXCEPTION 'candidate inspection requires the dedicated inspector login';
  END IF;
END
$guard$;

-- Check TLS on this login's own connection before any catalog report. The
-- client must separately use sslmode=verify-full with the approved CA and
-- canonical hostname; this server-side flag proves encryption only.
SELECT COALESCE((
  SELECT ssl FROM pg_catalog.pg_stat_ssl
  WHERE pid = pg_catalog.pg_backend_pid()
), false) AS kyc_tls_active \gset
\if :kyc_tls_active
\else
  \echo ERROR: candidate inspection requires a TLS connection
  DO $tls_required$
  BEGIN
    RAISE EXCEPTION 'candidate inspection requires a TLS connection';
  END
  $tls_required$;
\endif
SELECT current_database() AS database_name,
       session_user AS authenticated_login,
       current_user AS inspection_role,
       current_setting('server_version') AS postgres_version,
       :'kyc_tls_active'::boolean AS tls_active;
SELECT 'transaction_read_only|' || current_setting('transaction_read_only');

-- Role attributes only; do not query pg_authid or password verifiers.
SELECT rolname, rolsuper, rolinherit, rolcreaterole, rolcreatedb,
       rolcanlogin, rolreplication, rolbypassrls, rolconnlimit
FROM pg_catalog.pg_roles
WHERE rolname IN (
  'scrolith_kyc_acceptance_runtime',
  'scrolith_kyc_acceptance_runtime_login',
  'scrolith_kyc_acceptance_migrator',
  'scrolith_kyc_acceptance_migrator_login',
  'scrolith_kyc_acceptance_inspector',
  'scrolith_kyc_acceptance_inspector_login'
)
ORDER BY rolname;

-- Include the server-generated ADMIN-only creator memberships as well as
-- the two application login/group links. The former cannot inherit privileges
-- or SET ROLE; never read password hashes or authentication verifier data.
SELECT granted.rolname AS granted_role,
       member.rolname AS member_role,
       grantor.rolname AS grantor_role,
       m.inherit_option,
       m.set_option,
       m.admin_option
FROM pg_catalog.pg_auth_members AS m
JOIN pg_catalog.pg_roles AS granted ON granted.oid = m.roleid
JOIN pg_catalog.pg_roles AS member ON member.oid = m.member
JOIN pg_catalog.pg_roles AS grantor ON grantor.oid = m.grantor
WHERE granted.rolname IN (
        'scrolith_kyc_acceptance_runtime',
        'scrolith_kyc_acceptance_runtime_login',
        'scrolith_kyc_acceptance_migrator',
        'scrolith_kyc_acceptance_migrator_login',
        'scrolith_kyc_acceptance_inspector',
        'scrolith_kyc_acceptance_inspector_login'
      )
   OR member.rolname IN (
        'scrolith_kyc_acceptance_runtime',
        'scrolith_kyc_acceptance_runtime_login',
        'scrolith_kyc_acceptance_migrator',
        'scrolith_kyc_acceptance_migrator_login'
      )
ORDER BY granted.rolname, member.rolname, grantor.rolname;

SELECT n.nspname AS schema_name, pg_catalog.pg_get_userbyid(n.nspowner) AS schema_owner,
       c.relname AS relation_name, c.relkind AS relation_kind,
       pg_catalog.pg_get_userbyid(c.relowner) AS relation_owner
FROM pg_catalog.pg_namespace AS n
JOIN pg_catalog.pg_class AS c ON c.relnamespace = n.oid
WHERE n.nspname = 'public'
  AND c.relkind IN ('r', 'p', 'v', 'm', 'S', 'f')
ORDER BY c.relname;

-- Effective privileges on the narrowly reviewed acceptance tables only.
SELECT c.relname AS relation_name,
       pg_catalog.has_table_privilege(
         pg_catalog.to_regrole('scrolith_kyc_acceptance_runtime'), c.oid, 'SELECT'
       ) AS runtime_select,
       pg_catalog.has_table_privilege(
         pg_catalog.to_regrole('scrolith_kyc_acceptance_runtime'), c.oid, 'INSERT'
       ) AS runtime_insert,
       pg_catalog.has_table_privilege(
         pg_catalog.to_regrole('scrolith_kyc_acceptance_runtime'), c.oid, 'UPDATE'
       ) AS runtime_table_update,
       pg_catalog.has_table_privilege(
         pg_catalog.to_regrole('scrolith_kyc_acceptance_runtime'), c.oid, 'DELETE'
       ) AS runtime_delete,
       pg_catalog.has_table_privilege(
         pg_catalog.to_regrole('scrolith_kyc_acceptance_runtime'), c.oid, 'TRUNCATE'
       ) AS runtime_truncate
FROM pg_catalog.pg_class AS c
JOIN pg_catalog.pg_namespace AS n ON n.oid = c.relnamespace
WHERE n.nspname = 'public'
  AND c.relname = ANY (ARRAY[
    'User', 'StaffUser', 'StaffRole', 'AuthSession', 'OAuthExchangeCode',
    'AuthAuditLog', 'KYCSubmission', 'KYCDocument', 'KYCConsent',
    'KYCAuditEvent', 'AppSetting', 'files', 'FileUsage'
  ])
ORDER BY c.relname;

-- psql branches before parsing the ledger query. A clean pre-migration database
-- therefore reports absence, while any error in the present-ledger query still
-- fails because ON_ERROR_STOP is enabled; do not catch or mask SQL errors.
SELECT pg_catalog.to_regclass('public."_prisma_migrations"') IS NOT NULL
       AS kyc_migration_ledger_present \gset
\if :kyc_migration_ledger_present
SELECT 'migration_ledger' AS report,
       'present' AS state,
       count(migration_name)::bigint AS migration_rows,
       count(migration_name) FILTER (WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL)::bigint AS successful_rows,
       count(migration_name) FILTER (WHERE finished_at IS NULL AND rolled_back_at IS NULL)::bigint AS unfinished_rows,
       count(migration_name) FILTER (WHERE rolled_back_at IS NOT NULL)::bigint AS rolled_back_rows
FROM public."_prisma_migrations";
\else
SELECT 'migration_ledger' AS report,
       'absent' AS state,
       NULL::bigint AS migration_rows,
       NULL::bigint AS successful_rows,
       NULL::bigint AS unfinished_rows,
       NULL::bigint AS rolled_back_rows;
\endif
COMMIT;
