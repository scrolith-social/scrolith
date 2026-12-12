\set ON_ERROR_STOP on
BEGIN READ ONLY;

DO $guard$
BEGIN
  IF current_database() <> 'scrolith_kyc_acceptance_test' THEN
    RAISE EXCEPTION 'candidate inspector preflight target database mismatch';
  END IF;
  IF current_setting('server_version_num')::integer < 170000
     OR current_setting('server_version_num')::integer >= 180000 THEN
    RAISE EXCEPTION 'candidate inspector requires PostgreSQL 17';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_stat_ssl
    WHERE pid = pg_catalog.pg_backend_pid() AND ssl
  ) THEN
    RAISE EXCEPTION 'candidate inspector preflight requires TLS';
  END IF;
  IF session_user <> current_user THEN
    RAISE EXCEPTION 'preflight must run directly as the database owner/admin login';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_namespace WHERE nspname = 'public') THEN
    RAISE EXCEPTION 'candidate public schema is missing';
  END IF;
END
$guard$;

SELECT current_database() AS database_name,
       current_setting('server_version') AS postgres_version,
       session_user AS authenticated_operator,
       current_user AS effective_operator,
       (SELECT ssl FROM pg_catalog.pg_stat_ssl WHERE pid = pg_catalog.pg_backend_pid()) AS tls_active;

SELECT rolname, rolcanlogin, rolconnlimit, rolvaliduntil,
       rolsuper, rolcreatedb, rolcreaterole,
       rolreplication, rolbypassrls, rolinherit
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

SELECT pg_catalog.to_regclass('public."_prisma_migrations"') IS NOT NULL AS migration_ledger_exists,
       COALESCE((
         SELECT pg_catalog.pg_get_userbyid(c.relowner)
         FROM pg_catalog.pg_class AS c
         WHERE c.oid = pg_catalog.to_regclass('public."_prisma_migrations"')
       ), 'absent') AS migration_ledger_owner,
       COALESCE(pg_catalog.has_database_privilege(
         pg_catalog.to_regrole('scrolith_kyc_acceptance_inspector'), current_database(), 'CONNECT'
       ), false) AS inspector_effective_connect,
       COALESCE(pg_catalog.has_database_privilege(
         pg_catalog.to_regrole('scrolith_kyc_acceptance_inspector'), current_database(), 'TEMPORARY'
       ), false) AS inspector_effective_temporary,
       COALESCE(pg_catalog.has_database_privilege(
         pg_catalog.to_regrole('scrolith_kyc_acceptance_inspector'), current_database(), 'CREATE'
       ), false) AS inspector_effective_database_create,
       COALESCE(pg_catalog.has_schema_privilege(
         pg_catalog.to_regrole('scrolith_kyc_acceptance_inspector'), 'public', 'USAGE'
       ), false) AS inspector_effective_schema_usage,
       COALESCE(pg_catalog.has_schema_privilege(
         pg_catalog.to_regrole('scrolith_kyc_acceptance_inspector'), 'public', 'CREATE'
       ), false) AS inspector_effective_schema_create,
       COALESCE(pg_catalog.has_column_privilege(
         pg_catalog.to_regrole('scrolith_kyc_acceptance_inspector'),
         pg_catalog.to_regclass('public."_prisma_migrations"'), 'migration_name', 'SELECT'
       ), false) AS inspector_ledger_column_select;

SELECT n.nspname AS schema_name,
       c.relname AS relation_name,
       c.relkind AS relation_kind,
       pg_catalog.pg_get_userbyid(c.relowner) AS relation_owner
FROM pg_catalog.pg_class AS c
JOIN pg_catalog.pg_namespace AS n ON n.oid = c.relnamespace
WHERE n.nspname = 'public'
  AND c.relkind IN ('r', 'p', 'v', 'm', 'S', 'f')
ORDER BY c.relname;

SELECT pg_catalog.pg_get_userbyid(d.datdba) AS database_owner,
       pg_catalog.has_database_privilege(session_user, d.oid, 'CONNECT') AS operator_connect,
       pg_catalog.has_schema_privilege(session_user, 'public', 'USAGE') AS operator_schema_usage,
       pg_catalog.has_schema_privilege(session_user, 'public', 'CREATE') AS operator_schema_create
FROM pg_catalog.pg_database AS d
WHERE d.datname = current_database();

ROLLBACK;
