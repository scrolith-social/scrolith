import assert from 'node:assert/strict';
import { access, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import os from 'node:os';
import { basename, dirname, isAbsolute, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const enabled = process.env.SCROLITH_RUN_KYC_CANDIDATE_INSPECTOR_PG17 === '1';
const repositoryRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const sqlRoot = resolve(repositoryRoot, 'deploy/postgres/kyc-candidate-inspector');
const dbName = 'scrolith_kyc_acceptance_test';
const runtimeRole = 'scrolith_kyc_acceptance_runtime';
const migratorRole = 'scrolith_kyc_acceptance_migrator';
const migratorLoginRole = 'scrolith_kyc_acceptance_migrator_login';
const inspectorRole = 'scrolith_kyc_acceptance_inspector';
const loginRole = 'scrolith_kyc_acceptance_inspector_login';
const sentinel = 'SYNTHETIC_PRIVATE_KYC_ROW_SENTINEL';
const fixture = [
  'CREATE ROLE ' + runtimeRole + ' NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS;',
  'CREATE ROLE ' + migratorRole + ' NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS;',
  'CREATE ROLE ' + migratorLoginRole + ' LOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;',
  'GRANT ' + migratorRole + ' TO ' + migratorLoginRole + ' WITH ADMIN FALSE, INHERIT FALSE, SET TRUE;',
  'GRANT CONNECT ON DATABASE ' + dbName + ' TO ' + migratorLoginRole + ';',
  'GRANT USAGE, CREATE ON SCHEMA public TO ' + migratorRole + ';'
].join('\n');
const migrationFixture = [
  'SET ROLE ' + migratorRole + ';',
  'CREATE TABLE public."_prisma_migrations" (id text PRIMARY KEY, checksum text NOT NULL, migration_name text NOT NULL, started_at timestamptz NOT NULL, finished_at timestamptz, rolled_back_at timestamptz, logs text, applied_steps_count integer NOT NULL);',
  "INSERT INTO public.\"_prisma_migrations\" VALUES ('1',repeat('a',64),'20261201000000_synthetic_initial',now(),now(),NULL,'SYNTHETIC_PRIVATE_MIGRATION_LOG',1),('2',repeat('b',64),'20261202000000_synthetic_followup',now(),now(),NULL,'SYNTHETIC_PRIVATE_MIGRATION_LOG',1),('3',repeat('c',64),'20261203000000_synthetic_pending',now(),NULL,NULL,'SYNTHETIC_PRIVATE_MIGRATION_LOG',0);",
  'CREATE TABLE public."User" (id text PRIMARY KEY, email text NOT NULL, private_note text NOT NULL);',
  "INSERT INTO public.\"User\" VALUES ('synthetic-user','synthetic@example.invalid','" + sentinel + "');",
  'CREATE TABLE public."KYCDocument" (id text PRIMARY KEY, owner_id text NOT NULL, private_path text NOT NULL);',
  "INSERT INTO public.\"KYCDocument\" VALUES ('synthetic-kyc','synthetic-user','" + sentinel + "');",
  'CREATE TABLE public."KYCSubmission" (id text PRIMARY KEY, private_payload text NOT NULL);',
  "INSERT INTO public.\"KYCSubmission\" VALUES ('synthetic-submission','" + sentinel + "');"
].join('\n');function dbEnvironment(user, database) {
  const env = {};
  for (const key of ['PATH', 'Path', 'SystemRoot', 'WINDIR', 'TEMP', 'TMP', 'PATHEXT']) {
    if (process.env[key]) env[key] = process.env[key];
  }
  Object.assign(env, {
    PGHOST: process.env.PGHOST,
    PGPORT: process.env.PGPORT,
    PGDATABASE: database,
    PGUSER: user,
    PGSSLMODE: 'verify-full',
    PGSSLROOTCERT: process.env.PGSSLROOTCERT,
    PGAPPNAME: 'scrolith-kyc-candidate-inspector-pg17-test',
    PGCONNECT_TIMEOUT: '5'
  });
  return env;
}

function runPsql(psqlPath, extraArgs, env, label, expectedFailure, steps) {
  let executable = psqlPath;
  let commandArgs = [
    '-X', '-w', '-v', 'ON_ERROR_STOP=1', '-v', 'VERBOSITY=sqlstate',
    '-A', '-t', '-q', ...extraArgs
  ];
  if (process.env.SCROLITH_PSQL_DOCKER_CONTAINER) {
    executable = 'docker';
    commandArgs = ['exec', '-i', '--user', 'postgres'];
    const dockerEnv = {
      PGHOST: 'localhost', PGPORT: '5432', PGDATABASE: env.PGDATABASE,
      PGUSER: env.PGUSER, PGSSLMODE: 'verify-full',
      PGSSLROOTCERT: '/var/lib/postgresql/data/server.crt',
      PGAPPNAME: env.PGAPPNAME, PGCONNECT_TIMEOUT: '5'
    };
    for (const [key, value] of Object.entries(dockerEnv)) commandArgs.push('--env', `${key}=${value}`);
    commandArgs.push(process.env.SCROLITH_PSQL_DOCKER_CONTAINER, 'psql');
    for (let i = 0; i < extraArgs.length; i += 1) {
      const arg = extraArgs[i];
      if (arg === '--file' && extraArgs[i + 1]) {
        commandArgs.push(arg, `/tmp/scrolith-kyc-candidate-inspector/${basename(extraArgs[++i])}`);
      } else if (arg.startsWith('--file=')) {
        commandArgs.push(`--file=/tmp/scrolith-kyc-candidate-inspector/${basename(arg.slice('--file='.length))}`);
      } else {
        commandArgs.push(arg);
      }
    }
    commandArgs.splice(commandArgs.indexOf('psql') + 1, 0,
      '-X', '-w', '-v', 'ON_ERROR_STOP=1', '-v', 'VERBOSITY=sqlstate', '-A', '-t', '-q');
  } else {
    commandArgs = [
      '-X', '-w', '-v', 'ON_ERROR_STOP=1', '-v', 'VERBOSITY=sqlstate',
      '-A', '-t', '-q', ...extraArgs
    ];
  }
  const result = spawnSync(executable, commandArgs, { env, cwd: repositoryRoot, encoding: 'utf8', timeout: 30000,
    maxBuffer: 2 * 1024 * 1024, windowsHide: true });
  const code = result.status ?? (result.error ? 124 : 1);
  const sqlState = (result.stderr ?? '').match(/ERROR:\s+(?:[0-9A-Z]{5}:\s*)?([0-9A-Z]{5})\b/)?.[1] ?? null;
  steps.push({ label, exitCode: code, expectedFailure: Boolean(expectedFailure), sqlState });
  if (expectedFailure) assert.notEqual(code, 0, `${label} unexpectedly succeeded`);
  else assert.equal(code, 0, `${label} failed${sqlState ? ` (SQLSTATE ${sqlState})` : ' (diagnostic withheld)'}`);
  return result.stdout ?? '';
}

test('candidate inspector least privilege and guarded cleanup on disposable PostgreSQL 17 TLS', {
  skip: enabled ? false : 'set SCROLITH_RUN_KYC_CANDIDATE_INSPECTOR_PG17=1 only for task-owned loopback PostgreSQL 17'
}, async () => {
  assert.equal(process.env.PGHOST, 'localhost', 'harness accepts only the loopback TLS hostname');
  assert.ok(Number(process.env.PGPORT) > 1024 && Number(process.env.PGPORT) !== 5432,
    'use the task-owned nonstandard local port');
  assert.equal(process.env.PGDATABASE, 'postgres');
  assert.equal(process.env.PGUSER, 'synthetic_kyc_inspector_admin');
  assert.equal(process.env.PGSSLMODE, 'verify-full');
  assert.ok(process.env.PGSSLROOTCERT);
  if (!process.env.SCROLITH_PSQL_DOCKER_CONTAINER) await access(process.env.PGSSLROOTCERT);
  const psqlPath = process.env.SCROLITH_PSQL;
  if (!process.env.SCROLITH_PSQL_DOCKER_CONTAINER) {
    assert.ok(psqlPath && isAbsolute(psqlPath), 'provide an absolute local psql executable');
    await access(psqlPath);
  }

  const evidenceDir = resolve(process.env.SCROLITH_KYC_INSPECTOR_EVIDENCE_DIR || '');
  assert.ok(process.env.SCROLITH_KYC_INSPECTOR_EVIDENCE_DIR, 'set evidence path outside the repository');
  const relativeEvidence = relative(repositoryRoot, evidenceDir);
  assert.ok(relativeEvidence === '..' || relativeEvidence.startsWith('..' + sep),
    'evidence must be outside the repository worktree');
  await mkdir(evidenceDir, { recursive: true });

  const tempDir = await mkdtemp(resolve(os.tmpdir(), 'scrolith-kyc-inspector-pg17-'));
  const fixturePath = resolve(tempDir, 'synthetic.sql');
  const migrationFixturePath = resolve(tempDir, 'synthetic-migration-owner.sql');
  await writeFile(fixturePath, fixture, { encoding: 'utf8', flag: 'wx' });
  await writeFile(migrationFixturePath, migrationFixture, { encoding: 'utf8', flag: 'wx' });
  if (process.env.SCROLITH_PSQL_DOCKER_CONTAINER) {
    const container = process.env.SCROLITH_PSQL_DOCKER_CONTAINER;
    const mkdirResult = spawnSync('docker', ['exec', container, 'mkdir', '-p', '/tmp/scrolith-kyc-candidate-inspector'],
      { encoding: 'utf8', timeout: 10000, windowsHide: true });
    assert.equal(mkdirResult.status, 0, 'failed to prepare the task-owned PostgreSQL test container');
    for (const path of [fixturePath, migrationFixturePath, ...['role-setup.sql', 'ledger-grant.sql', 'ledger-revoke.sql', 'inspect.sql', 'role-cleanup.sql'].map((name) => resolve(sqlRoot, name))]) {
      const copyResult = spawnSync('docker', ['cp', path, `${container}:/tmp/scrolith-kyc-candidate-inspector/${basename(path)}`],
        { encoding: 'utf8', timeout: 10000, windowsHide: true });
      assert.equal(copyResult.status, 0, 'failed to copy a public test fixture into the task-owned container');
    }
  }
  const steps = [];
  const summary = {
    postgresMajor: 17,
    database: dbName,
    transport: 'TLS verify-full, loopback only',
    syntheticRowsOnly: true,
    applicationRowsReturned: false,
    steps
  };
  const adminEnv = dbEnvironment('synthetic_kyc_inspector_admin', 'postgres');
  const appEnv = dbEnvironment('synthetic_kyc_inspector_admin', dbName);
  const migratorEnv = dbEnvironment(migratorLoginRole, dbName);
  let rolesCreated = false;
  let databaseCreated = false;
  let inspectorCreated = false;
  let inspectorCleaned = false;

  try {
    const identity = runPsql(psqlPath, ['--command', "SELECT current_setting('server_version_num') || '|' || current_user || '|' || (SELECT rolsuper::text || ':' || rolcreatedb::text || ':' || rolcreaterole::text FROM pg_roles WHERE rolname=current_user)"], adminEnv,
      'verify PostgreSQL 17 and non-superuser operator', false, steps).trim();
    assert.match(identity, /^17\d{4}\|synthetic_kyc_inspector_admin\|false:true:true$/);

    const prior = runPsql(psqlPath, ['--command', `SELECT (EXISTS (SELECT 1 FROM pg_database WHERE datname='${dbName}'))::text || '|' || (SELECT count(*)::text FROM pg_roles WHERE rolname = ANY(ARRAY['${runtimeRole}','${migratorRole}','${migratorLoginRole}','${inspectorRole}','${loginRole}']))`], adminEnv,
      'refuse existing database or fixed role names', false, steps).trim();
    assert.equal(prior, 'false|0');

    runPsql(psqlPath, ['--command', `CREATE DATABASE ${dbName} OWNER synthetic_kyc_inspector_admin`], adminEnv,
      'create task-owned empty candidate database', false, steps);
    databaseCreated = true;
    runPsql(psqlPath, ['--file', fixturePath], appEnv,
      'create synthetic runtime/migrator group and login roles', false, steps);
    rolesCreated = true;
    runPsql(psqlPath, ['--file', migrationFixturePath], migratorEnv,
      'create synthetic migration ledger and protected app-row sentinels under the NOLOGIN migrator owner', false, steps);

    const noInspectorRoles = () => runPsql(psqlPath, ['--command', "SELECT count(*)::text FROM pg_roles WHERE rolname IN ('scrolith_kyc_acceptance_inspector','scrolith_kyc_acceptance_inspector_login')"], adminEnv,
      'assert failed setup left no inspector roles', false, steps).trim();
    runPsql(psqlPath, ['--file', resolve(sqlRoot, 'role-setup.sql')], appEnv,
      'reject missing setup hostname with nonzero psql status', true, steps);
    assert.equal(noInspectorRoles(), '0');
    runPsql(psqlPath, ['--set', 'expected_server_fqdn=attacker.invalid', '--set', 'inspector_login_valid_until=' + new Date(Date.now() + 45 * 60_000).toISOString(), '--file', resolve(sqlRoot, 'role-setup.sql')], appEnv,
      'reject setup target mismatch before role creation', true, steps);
    assert.equal(noInspectorRoles(), '0');
    runPsql(psqlPath, ['--set', 'expected_server_fqdn=localhost', '--set', 'inspector_login_valid_until=' + new Date(Date.now() + 60_000).toISOString(), '--file', resolve(sqlRoot, 'role-setup.sql')], appEnv,
      'reject temporary login expiry outside the approved window', true, steps);
    assert.equal(noInspectorRoles(), '0');

    const setupVars = ['--set', 'expected_server_fqdn=localhost', '--set', `inspector_login_valid_until=${new Date(Date.now() + 45 * 60_000).toISOString()}`];
    runPsql(psqlPath, [...setupVars, '--file', resolve(sqlRoot, 'role-setup.sql')], appEnv,
      'create NOLOGIN inspector group and temporary SET-only login without ledger grants', false, steps);
    inspectorCreated = true;

    const ledgerState = () => runPsql(psqlPath, ['--command', `SELECT
      has_table_privilege('${inspectorRole}','public."_prisma_migrations"','SELECT')::text || '|' ||
      has_column_privilege('${inspectorRole}','public."_prisma_migrations"','migration_name','SELECT')::text || '|' ||
      has_column_privilege('${inspectorRole}','public."_prisma_migrations"','finished_at','SELECT')::text || '|' ||
      has_column_privilege('${inspectorRole}','public."_prisma_migrations"','rolled_back_at','SELECT')::text || '|' ||
      has_column_privilege('${inspectorRole}','public."_prisma_migrations"','checksum','SELECT')::text`], appEnv,
      'assert exact candidate migration-ledger column ACL', false, steps).trim();
    assert.equal(ledgerState(), 'false|false|false|false|false');
    runPsql(psqlPath, ['--set', 'expected_server_fqdn=attacker.invalid', '--file', resolve(sqlRoot, 'ledger-grant.sql')], migratorEnv,
      'reject ledger grant target mismatch before any ACL change', true, steps);
    assert.equal(ledgerState(), 'false|false|false|false|false');
    const migratorGrants = ['--command', `SET ROLE ${migratorRole}; GRANT SELECT (checksum) ON TABLE public."_prisma_migrations" TO ${inspectorRole};`];
    runPsql(psqlPath, migratorGrants, migratorEnv,
      'inject an unexpected synthetic ledger column ACL for fail-closed revoke coverage', false, steps);
    runPsql(psqlPath, ['--set', 'expected_server_fqdn=localhost', '--file', resolve(sqlRoot, 'ledger-grant.sql')], migratorEnv,
      'reject non-empty ledger ACL before applying reviewed grant', true, steps);
    assert.equal(ledgerState(), 'false|false|false|false|true');
    runPsql(psqlPath, ['--command', `SET ROLE ${migratorRole}; REVOKE SELECT (checksum) ON TABLE public."_prisma_migrations" FROM ${inspectorRole};`], migratorEnv,
      'remove only the synthetic unexpected ledger ACL', false, steps);
    runPsql(psqlPath, ['--set', 'expected_server_fqdn=localhost', '--file', resolve(sqlRoot, 'ledger-grant.sql')], migratorEnv,
      'grant only migration name and migration outcome columns as the ledger owner', false, steps);
    assert.equal(ledgerState(), 'false|true|true|true|false');

    const wrongHostReport = runPsql(psqlPath, ['--set', 'expected_server_fqdn=attacker.invalid', '--file', resolve(sqlRoot, 'inspect.sql')],
      dbEnvironment(loginRole, dbName), 'reject mismatched expected host before report output', true, steps);
    assert.match(wrongHostReport, /^ERROR: candidate inspector hostname mismatch\n$/,
      'wrong-host guard may emit its fixed diagnostic but must emit no report rows');

    const report = runPsql(psqlPath, ['--set', 'expected_server_fqdn=localhost', '--file', resolve(sqlRoot, 'inspect.sql')],
      dbEnvironment(loginRole, dbName), 'run the fixed report through verified TLS and explicit SET ROLE', false, steps);
    assert.match(report, /scrolith_kyc_acceptance_test/);
    assert.match(report, /localhost/);
    assert.match(report, /migration_ledger/);
    assert.match(report, /3/);
    assert.match(report, /2/);
    assert.doesNotMatch(report, new RegExp(sentinel));
    assert.doesNotMatch(report, /SYNTHETIC_PRIVATE_MIGRATION_LOG|synthetic@example\.invalid|private_path/);

    const allowlist = runPsql(psqlPath, ['--command', `SELECT
      has_database_privilege('${loginRole}','${dbName}','CONNECT')::text || '|' ||
      has_database_privilege('${inspectorRole}','${dbName}','CREATE')::text || '|' ||
      has_schema_privilege('${inspectorRole}','public','USAGE')::text || '|' ||
      has_schema_privilege('${inspectorRole}','public','CREATE')::text || '|' ||
      has_table_privilege('${inspectorRole}','public."_prisma_migrations"','SELECT')::text || '|' ||
      has_column_privilege('${inspectorRole}','public."_prisma_migrations"','migration_name','SELECT')::text || '|' ||
      has_column_privilege('${inspectorRole}','public."_prisma_migrations"','logs','SELECT')::text || '|' ||
      has_table_privilege('${inspectorRole}','public."User"','SELECT')::text || '|' ||
      has_table_privilege('${inspectorRole}','public."KYCDocument"','SELECT')::text || '|' ||
      has_table_privilege('${inspectorRole}','public."KYCSubmission"','SELECT')::text || '|' ||
      (SELECT rolbypassrls::text FROM pg_roles WHERE rolname='${inspectorRole}')`], appEnv,
      'assert effective read, write, and RLS boundaries', false, steps).trim();
    assert.equal(allowlist, 'true|false|true|false|false|true|false|false|false|false|false');

    const denied = [
      ['deny user/personal row read', 'SELECT email FROM public."User";'],
      ['deny KYC document read', 'SELECT private_path FROM public."KYCDocument";'],
      ['deny KYC submission read', 'SELECT private_payload FROM public."KYCSubmission";'],
      ['deny migration log read', 'SELECT logs FROM public."_prisma_migrations";'],
      ['deny migration checksum read', 'SELECT checksum FROM public."_prisma_migrations";'],
      ['deny migration ledger insert', `INSERT INTO public."_prisma_migrations" (id,checksum,migration_name,started_at,applied_steps_count) VALUES ('x',repeat('x',64),'x',now(),1);`],
      ['deny application update', 'UPDATE public."User" SET private_note=private_note;'],
      ['deny persistent schema creation', 'CREATE TABLE public.inspector_forbidden_probe(id integer);'],
      ['deny protected table alteration', 'ALTER TABLE public."User" ADD COLUMN inspector_probe integer;'],
      ['deny runtime role assumption', `SET ROLE ${runtimeRole};`],
      ['deny migrator role assumption', `SET ROLE ${migratorRole};`],
      ['deny role alteration', `ALTER ROLE ${loginRole} BYPASSRLS;`],
      ['deny grant escalation', `GRANT SELECT ON public."User" TO PUBLIC;`]
    ];
    for (const [label, sql] of denied) {
      runPsql(psqlPath, ['--command', sql], dbEnvironment(loginRole, dbName), label, true, steps);
    }

    runPsql(psqlPath, ['--set', 'expected_server_fqdn=attacker.invalid', '--file', resolve(sqlRoot, 'ledger-revoke.sql')], migratorEnv,
      'reject ledger revoke target mismatch without partial privilege changes', true, steps);
    assert.equal(ledgerState(), 'false|true|true|true|false');
    runPsql(psqlPath, ['--command', `SET ROLE ${migratorRole}; REVOKE SELECT (finished_at) ON TABLE public."_prisma_migrations" FROM ${inspectorRole};`], migratorEnv,
      'inject a synthetic partial ledger grant state', false, steps);
    runPsql(psqlPath, ['--set', 'expected_server_fqdn=localhost', '--file', resolve(sqlRoot, 'ledger-revoke.sql')], migratorEnv,
      'reject partial ledger ACL before any revoke', true, steps);
    assert.equal(ledgerState(), 'false|true|false|true|false');
    runPsql(psqlPath, ['--command', `SET ROLE ${migratorRole}; GRANT SELECT (finished_at) ON TABLE public."_prisma_migrations" TO ${inspectorRole};`], migratorEnv,
      'restore only the synthetic expected ledger ACL', false, steps);
    assert.equal(ledgerState(), 'false|true|true|true|false');
    runPsql(psqlPath, ['--set', 'expected_server_fqdn=localhost', '--file', resolve(sqlRoot, 'ledger-revoke.sql')], migratorEnv,
      'revoke exactly the temporary ledger column grant as its grantor', false, steps);
    assert.equal(ledgerState(), 'false|false|false|false|false');

    runPsql(psqlPath, ['--command', `SET ROLE ${migratorRole}; GRANT SELECT (private_note) ON TABLE public."User" TO ${inspectorRole};`], migratorEnv,
      'inject synthetic unexpected column ACL for cleanup guard test', false, steps);
    runPsql(psqlPath, ['--set', 'expected_server_fqdn=attacker.invalid', '--file', resolve(sqlRoot, 'role-cleanup.sql')], appEnv,
      'reject cleanup target mismatch before privilege changes', true, steps);
    const wrongTargetState = runPsql(psqlPath, ['--command', "SELECT rolcanlogin::text || '|' || has_column_privilege('scrolith_kyc_acceptance_inspector','public.\"User\"','private_note','SELECT')::text FROM pg_roles WHERE rolname='scrolith_kyc_acceptance_inspector_login'"], appEnv,
      'verify wrong-target cleanup made no partial privilege changes', false, steps).trim();
    assert.equal(wrongTargetState, 'true|true');
    runPsql(psqlPath, ['--set', 'expected_server_fqdn=localhost', '--file', resolve(sqlRoot, 'role-cleanup.sql')], appEnv,
      'reject cleanup while unexpected personal-data ACL exists', true, steps);
    const unchanged = runPsql(psqlPath, ['--command', `SELECT rolcanlogin::text || '|' || has_column_privilege('${inspectorRole}','public."User"','private_note','SELECT')::text FROM pg_roles WHERE rolname='${loginRole}'`], appEnv,
      'verify rejected cleanup performed no partial revocation', false, steps).trim();
    assert.equal(unchanged, 'true|true');
    runPsql(psqlPath, ['--command', `SET ROLE ${migratorRole}; REVOKE SELECT (private_note) ON TABLE public."User" FROM ${inspectorRole};`], migratorEnv,
      'remove only the synthetic unexpected ACL', false, steps);

    runPsql(psqlPath, ['--set', 'expected_server_fqdn=localhost', '--file', resolve(sqlRoot, 'role-cleanup.sql')], appEnv,
      'run the guarded candidate inspector cleanup', false, steps);
    inspectorCleaned = true;
    const absent = runPsql(psqlPath, ['--command', `SELECT count(*)::text FROM pg_roles WHERE rolname = ANY(ARRAY['${inspectorRole}','${loginRole}'])`], adminEnv,
      'verify both temporary inspector roles are absent', false, steps).trim();
    assert.equal(absent, '0');
  } finally {
    if (databaseCreated) {
      runPsql(psqlPath, ['--command', `DROP DATABASE ${dbName} WITH (FORCE)`], adminEnv,
        'remove only task-owned synthetic database', false, steps);
      databaseCreated = false;
    }
    if (inspectorCreated && !inspectorCleaned) {
      runPsql(psqlPath, ['--command', 'DROP ROLE IF EXISTS ' + loginRole + ', ' + inspectorRole], adminEnv,
        'remove only task-created inspector roles after failed assertions', false, steps);
      inspectorCreated = false;
    }
    if (rolesCreated) {
      runPsql(psqlPath, ['--command', `DROP ROLE IF EXISTS ${runtimeRole}, ${migratorRole}, ${migratorLoginRole}`], adminEnv,
        'remove only task-created candidate group roles', false, steps);
      rolesCreated = false;
    }
    summary.inspectorCleanupCompleted = inspectorCleaned;
    summary.databaseCleanupCompleted = !databaseCreated;
    await writeFile(resolve(evidenceDir, 'kyc-candidate-inspector-pg17-summary.json'),
      JSON.stringify(summary, null, 2) + '\n', { encoding: 'utf8' });
    await rm(tempDir, { recursive: true, force: true });
  }
});
