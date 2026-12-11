import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const packageRoot = resolve(root, 'deploy/postgres/kyc-candidate-inspector');
const read = (name) => readFile(resolve(packageRoot, name), 'utf8');

test('candidate inspector separates admin role setup from migrator-owned ledger grants', async () => {
  const setup = await read('role-setup.sql');
  const grant = await read('ledger-grant.sql');
  const revoke = await read('ledger-revoke.sql');
  const inspect = await read('inspect.sql');
  const cleanup = await read('role-cleanup.sql');

  assert.match(setup, /current_database\(\) = 'scrolith_kyc_acceptance_test'/);
  assert.match(setup, /server_version_num.*170000/);
  assert.match(setup, /pg_stat_ssl/);
  assert.match(setup, /rolcreaterole AND NOT rolsuper/);
  assert.match(setup, /scrolith_kyc_acceptance_runtime/);
  assert.match(setup, /scrolith_kyc_acceptance_migrator/);
  assert.match(setup, /CREATE ROLE scrolith_kyc_acceptance_inspector\s+NOLOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS/);
  assert.match(setup, /CREATE ROLE scrolith_kyc_acceptance_inspector_login LOGIN NOINHERIT/);
  assert.match(setup, /CONNECTION LIMIT 1 VALID UNTIL/);
  assert.match(setup, /WITH ADMIN FALSE, INHERIT FALSE, SET TRUE/);
  assert.doesNotMatch(setup, /GRANT SELECT\s*\([^)]*migration_name/i,
    'the CREATEROLE setup operator must not grant columns on a migrator-owned ledger');
  assert.match(setup, /inspector ledger privileges must be absent before the migrator-owned grant step/);
  assert.doesNotMatch(setup, /GRANT\s+SELECT\s+ON\s+TABLE/i);
  assert.doesNotMatch(setup, /GRANT\s+(?:SELECT|INSERT|UPDATE|DELETE)\s+ON\s+ALL/i);
  assert.doesNotMatch(setup, /PASSWORD\s+'[^']+'/i);
  assert.doesNotMatch(setup, /PGPASSWORD|DATABASE_URL/i);
  assert.doesNotMatch(setup, /\\quit\s+\d+/,
    'target and parameter guard failures must not rely on unsupported psql exit-code arguments');
  assert.match(setup, /RAISE EXCEPTION USING ERRCODE = '22023'/);
  assert.match(setup, /direct database CREATE or TEMPORARY grant/);
  assert.match(setup, /CASE WHEN c\.relkind = 'S'[\s\S]*has_sequence_privilege/,
    'sequence privilege checks must not invoke the sequence-only helper for TOAST or other relation kinds');
  assert.doesNotMatch(setup, /has_database_privilege\([^\n]*'TEMPORARY'/,
    'do not reject PostgreSQL default PUBLIC TEMPORARY based on effective privilege');

  for (const [name, sql, action] of [['grant', grant, 'grant'], ['revoke', revoke, 'revoke']]) {
    assert.match(sql, /current_database\(\) = 'scrolith_kyc_acceptance_test'/, `${name} pins candidate database`);
    assert.match(sql, /server_version_num.*170000/, `${name} pins PostgreSQL 17`);
    assert.match(sql, /pg_stat_ssl/, `${name} requires TLS`);
    assert.match(sql, /session_user <> 'scrolith_kyc_acceptance_migrator_login'/,
      `${name} requires the direct migrator login`);
    assert.match(sql, /SET ROLE scrolith_kyc_acceptance_migrator/,
      `${name} uses the existing SET-only membership to execute as ledger owner`);
    assert.match(sql, new RegExp(`${action.toUpperCase()} SELECT \\(migration_name, finished_at, rolled_back_at\\)`));
    assert.match(sql, /public\."_prisma_migrations"/);
    assert.match(sql, /current_user <> 'scrolith_kyc_acceptance_migrator'/);
    assert.match(sql, /relowner.*migrator_oid/);
    assert.match(sql, /BEGIN;[\s\S]*SET LOCAL lock_timeout/);
    assert.match(sql, /COMMIT;/);
    assert.doesNotMatch(sql, /GRANT\s+SELECT\s+ON\s+TABLE|REVOKE\s+SELECT\s+ON\s+TABLE/i);
    assert.doesNotMatch(sql, /PASSWORD\s+'[^']+'|PGPASSWORD|DATABASE_URL/i);
    assert.doesNotMatch(sql, /\\quit\s+\d+/);
  }
  assert.match(grant, /candidate migration ledger is not owned by the active migrator group/);
  assert.match(grant, /candidate inspector ACL is empty before the reviewed grant|inspector ledger ACL is not empty before the reviewed grant/);
  assert.match(revoke, /inspector login sessions remain active/);
  assert.match(revoke, /candidate inspector ledger ACL is not exactly the reviewed three-column grant/);
  assert.match(revoke, /candidate inspector ledger revocation did not remove all direct report grants/);

  assert.match(inspect, /expected_server_fqdn/);
  assert.doesNotMatch(inspect, /\\quit\s+\d+/,
    'inspection guard failures must return a nonzero psql exit through ON_ERROR_STOP');
  assert.match(inspect, /RAISE EXCEPTION USING ERRCODE = '22023'/);
  assert.match(inspect, /candidate inspector hostname mismatch/);
  assert.match(inspect, /session_user <> 'scrolith_kyc_acceptance_inspector_login'/);
  assert.match(inspect, /SET ROLE scrolith_kyc_acceptance_inspector/);
  assert.match(inspect, /BEGIN READ ONLY;/);
  assert.match(inspect, /ROLLBACK;/);
  assert.match(inspect, /count\(\*\) FILTER/);
  assert.doesNotMatch(inspect, /SELECT\s+\*\s+FROM/i);
  assert.doesNotMatch(inspect, /FROM\s+public\."(?:User|KYCDocument|KYCSubmission)"/i);
  assert.doesNotMatch(inspect, /FROM\s+pg_catalog\.pg_authid/i);
  assert.doesNotMatch(inspect, /SELECT\s+(?:[^;\n]*\b(?:checksum|logs)\b[^;\n]*?)\s+FROM\s+public\."_prisma_migrations"/i);
  assert.match(inspect, /expected_tls_server_name/,
    'SQL describes the supplied expected hostname; verify-full is enforced by libpq in the wrapper');

  assert.match(cleanup, /pg_stat_activity/);
  assert.match(cleanup, /ALTER ROLE scrolith_kyc_acceptance_inspector_login NOLOGIN/);
  assert.match(cleanup, /direct database or schema write grant/);
  assert.match(cleanup, /inspector ACL state drifted or the migrator-owned ledger grant has not been revoked; refuse cleanup/);
  assert.match(cleanup, /CASE WHEN c\.relkind = 'S'[\s\S]*has_sequence_privilege/);
  assert.match(cleanup, /ledger grant has not been revoked/);
  assert.match(cleanup, /DROP ROLE scrolith_kyc_acceptance_inspector_login/);
  assert.doesNotMatch(cleanup, /\\quit\s+\d+/,
    'cleanup target guard failures must return a nonzero psql exit');
  assert.match(cleanup, /RAISE EXCEPTION USING ERRCODE = '22023'/);
  assert.doesNotMatch(cleanup, /CASCADE/i);
});

test('candidate inspector wrapper is bounded, private, TLS-verifying, and report-atomic', async () => {
  const runner = await read('run-inspector.sh');
  const dockerfile = await read('Dockerfile');

  assert.match(runner, /^#!\/bin\/sh\nset -eu/m);
  assert.match(runner, /scrolithkycpg179sea27\.postgres\.database\.azure\.com/);
  assert.match(runner, /PGSSLMODE:-\}.*verify-full/);
  assert.match(runner, /PGPASSFILE:-\}.*\/run\/secrets\/inspector\.pgpass/);
  assert.match(runner, /stat -c '%a'/);
  assert.match(runner, /stat -c '%u'/);
  assert.match(runner, /PGPASSWORD/);
  assert.match(runner, /PGCONNECT_TIMEOUT=5/);
  assert.match(runner, /timeout -k 5 45/);
  assert.match(runner, /PGCONNECT_TIMEOUT=5/);
  assert.match(runner, /mktemp/);
  assert.match(runner, /trap .*rm -f/);
  assert.match(runner, /if timeout -k 5 45 psql[\s\S]*then\n  cat/);
  assert.match(runner, /2>\/dev\/null/);
  assert.doesNotMatch(runner, /set -x|env\s*\$|echo .*PGPASS|cat .*PGPASS/);

  assert.match(dockerfile, /FROM alpine:3\.24\.4@sha256:[0-9a-f]{64}/);
  assert.match(dockerfile, /postgresql17-client=\$\{POSTGRESQL17_CLIENT_VERSION\}/);
  assert.match(dockerfile, /POSTGRESQL17_CLIENT_VERSION=17\.12-r0/);
  assert.match(dockerfile, /openssl_version='3\.5\.10-r0'/);
  assert.match(dockerfile, /busybox_version='1\.37\.0-r32'/);
  assert.match(dockerfile, /sha512sum -c -/);
  assert.match(dockerfile, /apk add --no-cache/);
  assert.match(dockerfile, /COPY deploy\/postgres\/kyc-candidate-inspector\/inspect\.sql/);
  assert.match(dockerfile, /USER 10001:10001/);
  assert.match(dockerfile, /ENTRYPOINT \["\/bin\/sh", "\/opt\/scrolith\/run-inspector\.sh"\]/);
  assert.doesNotMatch(dockerfile, /FROM postgres:|PASSWORD|DATABASE_URL|PGPASSWORD/);
});
