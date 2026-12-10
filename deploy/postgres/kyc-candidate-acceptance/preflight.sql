\set ON_ERROR_STOP on

-- Read-only first-launch guard. Run only after connecting with TLS hostname
-- verification to the canonical candidate server FQDN and target database.
DO $guard$
BEGIN
  IF current_database() <> 'scrolith_kyc_acceptance_test' THEN
    RAISE EXCEPTION 'candidate preflight target database mismatch';
  END IF;
  IF current_setting('server_version_num')::integer < 170000
     OR current_setting('server_version_num')::integer >= 180000 THEN
    RAISE EXCEPTION 'candidate database must be PostgreSQL 17';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_stat_ssl
    WHERE pid = pg_catalog.pg_backend_pid() AND ssl
  ) THEN
    RAISE EXCEPTION 'candidate preflight requires a TLS connection';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_namespace WHERE nspname = 'public') THEN
    RAISE EXCEPTION 'candidate public schema is missing';
  END IF;
  IF pg_catalog.to_regclass('public._prisma_migrations') IS NOT NULL THEN
    RAISE EXCEPTION 'candidate database is not an unmigrated first-launch target';
  END IF;
  IF EXISTS (
    SELECT 1
    FROM pg_catalog.pg_class AS c
    JOIN pg_catalog.pg_namespace AS n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p', 'v', 'm', 'S', 'f')
  ) OR EXISTS (
    SELECT 1 FROM pg_catalog.pg_proc AS p
    JOIN pg_catalog.pg_namespace AS n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public' AND p.prokind IN ('f', 'p')
  ) THEN
    RAISE EXCEPTION 'candidate public schema is not empty; stop for separate review';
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
    RAISE EXCEPTION 'candidate database roles already exist; stop for separate role-state review';
  END IF;
END
$guard$;

SELECT current_database() AS database_name,
       current_setting('server_version') AS postgres_version,
       (SELECT ssl FROM pg_catalog.pg_stat_ssl WHERE pid = pg_catalog.pg_backend_pid()) AS tls_active,
       'first-launch target has no public application objects' AS preflight_result;
