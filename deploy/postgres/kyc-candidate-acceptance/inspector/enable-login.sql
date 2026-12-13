\set ON_ERROR_STOP on
\if :{?inspector_valid_until}
\else
  \echo ERROR: inspector_valid_until is required and must be between five minutes and two hours from now
  DO $missing_parameter$
  BEGIN
    RAISE EXCEPTION 'inspector_valid_until is required and must be between five minutes and two hours from now';
  END
  $missing_parameter$;
\endif
BEGIN;
SET LOCAL statement_timeout = '30s';
SET LOCAL lock_timeout = '5s';

DO $guard$
DECLARE
  operator_oid oid;
  group_oid oid := pg_catalog.to_regrole('scrolith_kyc_acceptance_inspector');
  login_oid oid := pg_catalog.to_regrole('scrolith_kyc_acceptance_inspector_login');
  ledger_oid oid := pg_catalog.to_regclass('public."_prisma_migrations"');
  ledger_columns name[];
BEGIN
  IF current_database() <> 'scrolith_kyc_acceptance_test'
     OR current_setting('server_version_num')::integer < 170000
     OR current_setting('server_version_num')::integer >= 180000 THEN
    RAISE EXCEPTION 'candidate inspector login enable requires the named PostgreSQL 17 database';
  END IF;
  IF session_user <> current_user THEN
    RAISE EXCEPTION 'candidate inspector login enable must use a direct administrator session';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_stat_ssl
    WHERE pid = pg_catalog.pg_backend_pid() AND ssl
  ) THEN
    RAISE EXCEPTION 'candidate inspector login enable requires TLS';
  END IF;
  SELECT oid INTO operator_oid FROM pg_catalog.pg_roles WHERE rolname = session_user;
  IF operator_oid IS NULL
     OR NOT EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE oid = operator_oid AND rolcreaterole AND NOT rolsuper)
     OR NOT pg_catalog.pg_has_role(operator_oid, 'azure_pg_admin', 'MEMBER') THEN
    RAISE EXCEPTION 'candidate inspector login enable requires the authorized Azure PostgreSQL administrator';
  END IF;
  IF group_oid IS NULL OR login_oid IS NULL OR ledger_oid IS NULL THEN
    RAISE EXCEPTION 'candidate inspector roles or migration ledger are missing';
  END IF;
  IF (SELECT rolcanlogin OR rolsuper OR rolcreatedb OR rolcreaterole OR rolreplication OR rolbypassrls OR rolinherit
      FROM pg_catalog.pg_roles WHERE oid = group_oid) THEN
    RAISE EXCEPTION 'candidate inspector group has unexpected role attributes';
  END IF;
  IF (SELECT rolcanlogin OR rolconnlimit <> 1 OR rolsuper OR rolcreatedb OR rolcreaterole OR rolreplication OR rolbypassrls OR NOT rolinherit
      FROM pg_catalog.pg_roles WHERE oid = login_oid) THEN
    RAISE EXCEPTION 'candidate inspector login has unexpected attributes or connection limit';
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
     ) THEN
    RAISE EXCEPTION 'candidate inspector login membership is not the reviewed inherit-only membership';
  END IF;
  IF EXISTS (
    SELECT 1 FROM pg_catalog.pg_auth_members
    WHERE (roleid IN (group_oid, login_oid) OR member IN (group_oid, login_oid))
      AND NOT (roleid = group_oid AND member = login_oid
               AND inherit_option AND NOT set_option AND NOT admin_option)
      AND NOT (member = operator_oid AND roleid IN (group_oid, login_oid)
               AND admin_option AND NOT inherit_option AND NOT set_option)
  ) THEN
    RAISE EXCEPTION 'candidate inspector has an unexpected role membership';
  END IF;
  SELECT COALESCE(array_agg(a.attname ORDER BY a.attname::text COLLATE "C"), ARRAY[]::name[])
    INTO ledger_columns
    FROM pg_catalog.pg_attribute AS a
   WHERE a.attrelid = ledger_oid AND a.attnum > 0 AND NOT a.attisdropped
     AND pg_catalog.has_column_privilege(group_oid, ledger_oid, a.attnum, 'SELECT');
  IF ledger_columns <> ARRAY['finished_at', 'migration_name', 'rolled_back_at']::name[]
     OR (
       SELECT COALESCE(array_agg(a.attname ORDER BY a.attname::text COLLATE "C"), ARRAY[]::name[])
       FROM pg_catalog.pg_attribute AS a
       WHERE a.attrelid = ledger_oid AND a.attnum > 0 AND NOT a.attisdropped
         AND pg_catalog.has_column_privilege(login_oid, ledger_oid, a.attnum, 'SELECT')
     ) <> ARRAY['finished_at', 'migration_name', 'rolled_back_at']::name[]
     OR pg_catalog.has_table_privilege(group_oid, ledger_oid, 'SELECT')
     OR pg_catalog.has_table_privilege(login_oid, ledger_oid, 'SELECT')
     OR pg_catalog.has_table_privilege(group_oid, ledger_oid, 'INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
     OR pg_catalog.has_table_privilege(login_oid, ledger_oid, 'INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
     OR EXISTS (
       SELECT 1 FROM pg_catalog.pg_class AS c
       JOIN pg_catalog.pg_namespace AS n ON n.oid = c.relnamespace
       WHERE n.nspname = 'public' AND c.oid <> ledger_oid
         AND c.relkind IN ('r', 'p', 'v', 'm', 'f')
         AND (pg_catalog.has_table_privilege(group_oid, c.oid, 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
              OR pg_catalog.has_table_privilege(login_oid, c.oid, 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER'))
     ) OR EXISTS (
       SELECT 1 FROM pg_catalog.pg_class AS c
       JOIN pg_catalog.pg_namespace AS n ON n.oid = c.relnamespace
       JOIN pg_catalog.pg_attribute AS a ON a.attrelid = c.oid
       WHERE n.nspname = 'public' AND c.oid <> ledger_oid
         AND a.attnum > 0 AND NOT a.attisdropped
         AND (pg_catalog.has_column_privilege(group_oid, c.oid, a.attnum, 'SELECT,INSERT,UPDATE,REFERENCES')
              OR pg_catalog.has_column_privilege(login_oid, c.oid, a.attnum, 'SELECT,INSERT,UPDATE,REFERENCES'))
     ) OR EXISTS (
       SELECT 1 FROM pg_catalog.pg_attribute AS a
       WHERE a.attrelid = ledger_oid AND a.attnum > 0 AND NOT a.attisdropped
         AND (pg_catalog.has_column_privilege(group_oid, ledger_oid, a.attnum, 'INSERT,UPDATE,REFERENCES')
              OR pg_catalog.has_column_privilege(login_oid, ledger_oid, a.attnum, 'INSERT,UPDATE,REFERENCES'))
     ) OR EXISTS (
       SELECT 1 FROM pg_catalog.pg_class AS c
       JOIN pg_catalog.pg_namespace AS n ON n.oid = c.relnamespace
       WHERE n.nspname = 'public' AND c.relkind = 'S'
         AND (pg_catalog.has_sequence_privilege(group_oid, c.oid, 'USAGE,SELECT,UPDATE')
              OR pg_catalog.has_sequence_privilege(login_oid, c.oid, 'USAGE,SELECT,UPDATE'))
     ) OR EXISTS (
       SELECT 1 FROM pg_catalog.pg_proc AS p
       JOIN pg_catalog.pg_namespace AS n ON n.oid = p.pronamespace
       WHERE n.nspname = 'public' AND p.prosecdef
         AND (pg_catalog.has_function_privilege(group_oid, p.oid, 'EXECUTE')
              OR pg_catalog.has_function_privilege(login_oid, p.oid, 'EXECUTE'))
     ) OR EXISTS (
       SELECT 1 FROM pg_catalog.pg_database AS d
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
    RAISE EXCEPTION 'candidate inspector privilege state differs from the reviewed allowlist';
  END IF;
  IF EXISTS (
    SELECT 1 FROM pg_catalog.pg_stat_activity
    WHERE usename = 'scrolith_kyc_acceptance_inspector_login'
  ) THEN
    RAISE EXCEPTION 'candidate inspector login unexpectedly has an active session';
  END IF;
END
$guard$;

SELECT CASE WHEN :'inspector_valid_until'::timestamptz >= clock_timestamp() + interval '5 minutes'
                  AND :'inspector_valid_until'::timestamptz <= clock_timestamp() + interval '2 hours'
            THEN true ELSE false END AS inspector_validity_is_bounded \gset
\if :inspector_validity_is_bounded
\else
  \echo ERROR: inspector_valid_until is outside the approved five-minute to two-hour window
  ROLLBACK;
  DO $invalid_validity$
  BEGIN
    RAISE EXCEPTION 'inspector_valid_until is outside the approved five-minute to two-hour window';
  END
  $invalid_validity$;
\endif

-- The password or identity credential must already be provisioned through a
-- separately approved secret/authentication path. This script never handles it.
ALTER ROLE scrolith_kyc_acceptance_inspector_login LOGIN CONNECTION LIMIT 1 VALID UNTIL :'inspector_valid_until';

DO $assertions$
BEGIN
  IF NOT (SELECT rolcanlogin AND rolconnlimit = 1 AND rolvaliduntil > clock_timestamp()
                  AND rolvaliduntil <= clock_timestamp() + interval '2 hours'
          FROM pg_catalog.pg_roles
          WHERE rolname = 'scrolith_kyc_acceptance_inspector_login') THEN
    RAISE EXCEPTION 'candidate inspector login did not enable with bounded connection and authentication expiry';
  END IF;
END
$assertions$;
COMMIT;
\echo 'Candidate inspector login enabled; credential material was not read or changed.'
