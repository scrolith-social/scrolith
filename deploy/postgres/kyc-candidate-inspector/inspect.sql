\set ON_ERROR_STOP on

-- Fixed, read-only candidate report. Never select application rows, migration
-- logs/checksums, password verifiers, KYC metadata, or user content.
\if :{?expected_server_fqdn}
\else
  \echo ERROR: expected_server_fqdn is required
  DO $abort$
  BEGIN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'expected_server_fqdn is required';
  END
  $abort$;
\endif

SELECT (:'expected_server_fqdn' ~ '^(scrolithkycpg179sea27[.]postgres[.]database[.]azure[.]com|localhost)$')
  AS _candidate_host_ok \gset
\if :_candidate_host_ok
\else
  \echo ERROR: candidate inspector hostname mismatch
  DO $abort$
  BEGIN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'candidate inspector hostname mismatch';
  END
  $abort$;
\endif

DO $identity_guard$
BEGIN
  IF current_database() <> 'scrolith_kyc_acceptance_test'
     OR current_setting('server_version_num')::integer < 170000
     OR current_setting('server_version_num')::integer >= 180000
     OR session_user <> 'scrolith_kyc_acceptance_inspector_login'
     OR current_user <> session_user THEN
    RAISE EXCEPTION 'candidate inspection target or direct login identity mismatch';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'scrolith_kyc_acceptance_runtime')
     OR NOT EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'scrolith_kyc_acceptance_migrator') THEN
    RAISE EXCEPTION 'candidate runtime or migrator role is missing';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_stat_ssl
     WHERE pid = pg_catalog.pg_backend_pid() AND ssl
  ) THEN
    RAISE EXCEPTION 'candidate inspection requires a TLS session';
  END IF;
END
$identity_guard$;

-- Confirm the physical TLS session before assuming the NOLOGIN reporting role.
SELECT COALESCE((
  SELECT ssl FROM pg_catalog.pg_stat_ssl
   WHERE pid = pg_catalog.pg_backend_pid()
), false) AS kyc_inspector_tls_active \gset
\if :kyc_inspector_tls_active
\else
  \echo ERROR: candidate inspection requires TLS
  DO $abort$
  BEGIN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'candidate inspection requires TLS';
  END
  $abort$;
\endif

SET ROLE scrolith_kyc_acceptance_inspector;
BEGIN READ ONLY;
SET LOCAL statement_timeout = '20s';
SET LOCAL lock_timeout = '3s';

DO $role_guard$
BEGIN
  IF session_user <> 'scrolith_kyc_acceptance_inspector_login'
     OR current_user <> 'scrolith_kyc_acceptance_inspector'
     OR current_setting('transaction_read_only') <> 'on' THEN
    RAISE EXCEPTION 'candidate inspection role or read-only transaction assertion failed';
  END IF;
END
$role_guard$;

SELECT current_database() AS database_name,
       :'expected_server_fqdn' AS expected_tls_server_name,
       session_user AS authenticated_login,
       current_user AS inspection_group,
       current_setting('server_version') AS postgres_version,
       :'kyc_inspector_tls_active'::boolean AS tls_active,
       current_setting('transaction_read_only') AS transaction_read_only;

-- pg_roles is the documented password-redacted view. Never query pg_authid.
SELECT rolname, rolsuper, rolinherit, rolcreaterole, rolcreatedb,
       rolcanlogin, rolreplication, rolbypassrls, rolconnlimit,
       rolvaliduntil IS NOT NULL AND rolvaliduntil > clock_timestamp() AS role_login_not_expired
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

SELECT granted.rolname AS granted_role,
       member.rolname AS member_role,
       m.inherit_option,
       m.set_option,
       m.admin_option
FROM pg_catalog.pg_auth_members AS m
JOIN pg_catalog.pg_roles AS granted ON granted.oid = m.roleid
JOIN pg_catalog.pg_roles AS member ON member.oid = m.member
WHERE granted.rolname IN (
        'scrolith_kyc_acceptance_runtime', 'scrolith_kyc_acceptance_runtime_login',
        'scrolith_kyc_acceptance_migrator', 'scrolith_kyc_acceptance_migrator_login',
        'scrolith_kyc_acceptance_inspector', 'scrolith_kyc_acceptance_inspector_login'
      )
   OR member.rolname IN (
        'scrolith_kyc_acceptance_runtime', 'scrolith_kyc_acceptance_runtime_login',
        'scrolith_kyc_acceptance_migrator', 'scrolith_kyc_acceptance_migrator_login',
        'scrolith_kyc_acceptance_inspector', 'scrolith_kyc_acceptance_inspector_login'
      )
ORDER BY granted.rolname, member.rolname;

-- Ownership/ACL evidence is limited to relation names and effective privilege
-- booleans. No application row is read.
WITH expected_relations(relation_name) AS (
  VALUES ('User'), ('KYCSubmission'), ('KYCDocument'), ('KYCConsent'),
         ('KYCAuditEvent'), ('files'), ('FileUsage'), ('_prisma_migrations')
)
SELECT e.relation_name,
       COALESCE(pg_catalog.pg_get_userbyid(c.relowner), 'missing') AS owner_role,
       COALESCE(pg_catalog.has_table_privilege('scrolith_kyc_acceptance_runtime', c.oid, 'SELECT'), false) AS runtime_select,
       COALESCE(pg_catalog.has_table_privilege('scrolith_kyc_acceptance_runtime', c.oid, 'INSERT'), false) AS runtime_insert,
       COALESCE(pg_catalog.has_table_privilege('scrolith_kyc_acceptance_runtime', c.oid, 'UPDATE'), false) AS runtime_table_update,
       COALESCE(pg_catalog.has_table_privilege('scrolith_kyc_acceptance_runtime', c.oid, 'DELETE'), false) AS runtime_delete,
       COALESCE(pg_catalog.has_table_privilege('scrolith_kyc_acceptance_migrator', c.oid, 'SELECT'), false) AS migrator_select,
       COALESCE(pg_catalog.has_table_privilege('scrolith_kyc_acceptance_inspector', c.oid, 'SELECT'), false) AS inspector_table_select,
       COALESCE(pg_catalog.has_table_privilege('scrolith_kyc_acceptance_inspector', c.oid, 'INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER'), false) AS inspector_write_or_ddl
FROM expected_relations e
LEFT JOIN pg_catalog.pg_class c
  ON c.relnamespace = 'public'::regnamespace AND c.relname = e.relation_name
ORDER BY e.relation_name;

SELECT 'migration_ledger' AS report,
       count(*)::bigint AS migration_rows,
       count(*) FILTER (WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL)::bigint AS successful_rows,
       count(*) FILTER (WHERE finished_at IS NULL AND rolled_back_at IS NULL)::bigint AS unfinished_rows,
       count(*) FILTER (WHERE rolled_back_at IS NOT NULL)::bigint AS rolled_back_rows,
       max(migration_name) FILTER (WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL) AS latest_successful_migration
FROM public."_prisma_migrations";

ROLLBACK;
