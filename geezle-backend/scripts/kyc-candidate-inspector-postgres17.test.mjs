import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { lookup } from 'node:dns/promises';
import { access, chmod, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import { dirname, isAbsolute, relative, resolve, sep } from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import {
  classifyCandidateInspectorGuard,
  parseCandidateInspectorIdentityContext
} from './kyc-candidate-inspector-guard-diagnostic.mjs';

const enabled = process.env.SCROLITH_RUN_KYC_CANDIDATE_INSPECTOR_PG17 === '1';
const backendRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const repoRoot = resolve(backendRoot, '..');
const sqlRoot = resolve(repoRoot, 'deploy/postgres/kyc-candidate-acceptance');
const inspectorRoot = resolve(sqlRoot, 'inspector');
const database = 'scrolith_kyc_acceptance_test';
const roleNames = [
  'scrolith_kyc_acceptance_runtime',
  'scrolith_kyc_acceptance_runtime_login',
  'scrolith_kyc_acceptance_migrator',
  'scrolith_kyc_acceptance_migrator_login',
  'scrolith_kyc_acceptance_inspector',
  'scrolith_kyc_acceptance_inspector_login'
];
const privateSentinel = 'SYNTHETIC_APPLICATION_ROW_MUST_NOT_APPEAR';

function safeEnv(user, db, passfile, extra = {}) {
  const env = {};
  for (const key of ['PATH', 'Path', 'SystemRoot', 'WINDIR', 'TEMP', 'TMP', 'PATHEXT']) {
    if (process.env[key]) env[key] = process.env[key];
  }
  Object.assign(env, {
    PGHOST: process.env.PGHOST,
    PGHOSTADDR: process.env.PGHOSTADDR,
    PGPORT: process.env.PGPORT,
    PGUSER: user,
    PGDATABASE: db,
    PGSSLMODE: 'verify-full',
    PGSSLROOTCERT: process.env.PGSSLROOTCERT,
    PGAPPNAME: 'scrolith-disposable-kyc-inspector-pg17-test',
    PGCONNECT_TIMEOUT: '5',
    PGPASSFILE: passfile
  }, extra);
  return env;
}

function args(extra) {
  return ['-X', '-w', '-v', 'ON_ERROR_STOP=1', '-v', 'VERBOSITY=verbose', '-A', '-t', '-q', ...extra];
}

function migratorRoleArgs(extra) {
  // The login is deliberately NOINHERIT and receives SET (not INHERIT) on
  // the migrator group. Activate that group after connection in the same
  // psql session before running its guarded SQL or synthetic ACL operation.
  return ['-c', 'SET ROLE scrolith_kyc_acceptance_migrator', ...extra];
}

function safeSqlContext(stderr) {
  // PostgreSQL may put a multi-line SQL statement in CONTEXT before emitting
  // the PL/pgSQL location on its own line. Match only that fixed location
  // line; never retain query text or other server diagnostics.
  const match = String(stderr ?? '').match(/(?:^|\r?\n)(?:CONTEXT:\s+)?PL\/pgSQL function (?:inline_code_block|[A-Za-z0-9_.]+) line ([0-9]+) at (RAISE|IF|SQL statement|assignment|PERFORM|EXECUTE|RETURN)(?:\r?\n|$)/m);
  return match ? { line: Number(match[1]), operation: match[2] } : null;
}

function safeSqlPhase(stdout) {
  const phases = new Map([
    ['SCROLITH_INSPECTOR_PHASE preflight', 'preflight'],
    ['SCROLITH_INSPECTOR_PHASE role-creation', 'role-creation'],
    ['SCROLITH_INSPECTOR_PHASE base-grants', 'base-grants'],
    ['SCROLITH_INSPECTOR_PHASE privilege-assertions', 'privilege-assertions']
  ]);
  let phase = null;
  for (const line of String(stdout ?? '').split(/\r?\n/)) {
    const knownPhase = phases.get(line.trim());
    if (knownPhase !== undefined) phase = knownPhase;
  }
  return phase;
}

function safeConnectionFailure(stderr) {
  // libpq reports connection-time role/password denials as FATAL diagnostics;
  // psql does not consistently expose their SQLSTATE. Reduce only known cases
  // to fixed enums and never retain the role name or server message.
  const diagnostic = String(stderr ?? '');
  if (/FATAL:\s*role\s+"[^"\r\n]+"\s+is not permitted to log in\b/i.test(diagnostic)) {
    return 'role_login_disabled';
  }
  if (/FATAL:\s*(?:28P01:\s*)?password authentication failed for user\s+"[^"\r\n]+"/i.test(diagnostic)) {
    return 'password_authentication_rejected';
  }
  if (/FATAL:\s*(?:53300:\s*)?too many connections for role\s+"[^"\r\n]+"/i.test(diagnostic)) {
    return 'role_connection_limit_reached';
  }
  return null;
}

function safeUndefinedFunction(stderr, sqlState) {
  if (sqlState !== '42883') return null;
  const match = String(stderr ?? '').match(/ERROR:\s+42883:\s+function ((?:pg_catalog\.)?[A-Za-z_][A-Za-z0-9_.]*)\s*\(/);
  return match ? match[1] : null;
}

function failureSuffix(sqlState, sqlContext, undefinedFunction, sqlPhase, sqlGuard) {
  const state = sqlState ? ` (SQLSTATE ${sqlState}` : ' (diagnostic output withheld';
  const context = sqlContext === null ? '' : `, PL/pgSQL ${sqlContext.operation} line ${sqlContext.line}`;
  const functionName = undefinedFunction === null ? '' : `, undefined function ${undefinedFunction}`;
  const phase = sqlPhase === null ? '' : `, setup phase ${sqlPhase}`;
  const guard = sqlGuard === null ? '' : `, safe guard ${sqlGuard}`;
  return `${state}${context}${functionName}${phase}${guard})`;
}

function pgpassEscape(value) {
  return String(value).replaceAll('\\', '\\\\').replaceAll(':', '\\:');
}

async function setScramPassword(psqlPath, roleName, user, db, passfile, adminEnv, steps) {
  const password = randomBytes(32).toString('base64url');
  assert.match(password, /^[A-Za-z0-9_-]{40,}$/);
  const result = spawnSync(psqlPath, args(['-c', `\\password ${roleName}`]), {
    env: adminEnv,
    cwd: repoRoot,
    encoding: 'utf8',
    input: `${password}\n${password}\n`,
    timeout: 30000,
    maxBuffer: 1024 * 1024,
    windowsHide: true
  });
  const exitCode = result.status ?? (result.error ? 124 : 1);
  const sqlState = (result.stderr ?? '').split(/\r?\n/)
    .map((line) => line.match(/ERROR:\s+([0-9A-Z]{5})/))
    .find(Boolean)?.[1] ?? null;
  const sqlContext = safeSqlContext(result.stderr);
  const sqlPhase = safeSqlPhase(result.stdout);
  const undefinedFunction = safeUndefinedFunction(result.stderr, sqlState);
  const sqlGuard = classifyCandidateInspectorGuard(result.stderr);
  steps.push({ label: `set ephemeral SCRAM password for ${roleName}`, exitCode, expectedFailure: false, sqlState, sqlContextLine: sqlContext?.line ?? null, sqlContextOperation: sqlContext?.operation ?? null, undefinedFunction, sqlPhase, sqlGuard });
  assert.equal(exitCode, 0, `setting the ephemeral SCRAM password failed${failureSuffix(sqlState, sqlContext, undefinedFunction, sqlPhase, sqlGuard)}`);
  await writeFile(passfile, `${pgpassEscape('localhost')}:${process.env.PGPORT}:${pgpassEscape(db)}:${pgpassEscape(user)}:${password}\n`, { encoding: 'utf8', mode: 0o600 });
  await chmod(passfile, 0o600);
}

function runPsql(psqlPath, extra, env, label, { expectFailure = false, steps, cwd = repoRoot } = {}) {
  const result = spawnSync(psqlPath, args(extra), {
    env, cwd, encoding: 'utf8', timeout: 30000, maxBuffer: 4 * 1024 * 1024, windowsHide: true
  });
  const exitCode = result.status ?? (result.error ? 124 : 1);
  const sqlState = (result.stderr ?? '').split(/\r?\n/)
    .map((line) => line.match(/ERROR:\s+([0-9A-Z]{5})/))
    .find(Boolean)?.[1] ?? null;
  const sqlContext = safeSqlContext(result.stderr);
  const sqlPhase = safeSqlPhase(result.stdout);
  const undefinedFunction = safeUndefinedFunction(result.stderr, sqlState);
  const sqlGuard = classifyCandidateInspectorGuard(result.stderr);
  const connectionFailure = safeConnectionFailure(result.stderr);
  steps?.push({ label, exitCode, expectedFailure: Boolean(expectFailure), sqlState, sqlContextLine: sqlContext?.line ?? null, sqlContextOperation: sqlContext?.operation ?? null, undefinedFunction, sqlPhase, sqlGuard, connectionFailure });
  if (expectFailure) assert.notEqual(exitCode, 0, `${label} unexpectedly succeeded`);
  else assert.equal(exitCode, 0, `${label} failed${failureSuffix(sqlState, sqlContext, undefinedFunction, sqlPhase, sqlGuard)}`);
  return result.stdout ?? '';
}

async function waitForInspectorSession(psqlPath, adminEnv, steps, expectedCount) {
  for (let attempt = 0; attempt < 50; attempt += 1) {
    const count = runPsql(psqlPath, ['-c', "SELECT count(*)::text FROM pg_catalog.pg_stat_activity WHERE usename='scrolith_kyc_acceptance_inspector_login' AND application_name='scrolith-disposable-kyc-inspector-pg17-test'"], adminEnv, 'observe only the synthetic inspector test session count', { steps }).trim();
    if (count === String(expectedCount)) return;
    await new Promise((resolveWait) => setTimeout(resolveWait, 100));
  }
  assert.fail(`expected ${expectedCount} active synthetic inspector session(s)`);
}

test('safe PostgreSQL context parsing accepts multiline locations without retaining statement text', () => {
  const stderr = `ERROR: 42809: synthetic error\nCONTEXT: SQL statement "SELECT 'SYNTHETIC_PRIVATE_SENTINEL'\n  FROM public."User""\nPL/pgSQL function inline_code_block line 84 at IF`;
  const context = safeSqlContext(stderr);
  assert.deepEqual(context, { line: 84, operation: 'IF' });
  assert.doesNotMatch(JSON.stringify(context), /SYNTHETIC_PRIVATE_SENTINEL|public|SELECT/);
  assert.equal(safeSqlContext('ERROR: synthetic error without context'), null);
  assert.equal(safeSqlPhase('SCROLITH_INSPECTOR_PHASE preflight\nSCROLITH_INSPECTOR_PHASE role-creation'), 'role-creation');
  assert.equal(safeSqlPhase('untrusted output SCROLITH_INSPECTOR_PHASE role-creation'), null);
});

test('safe PostgreSQL connection diagnostics classify auth denials without retaining server text', () => {
  const noLogin = safeConnectionFailure('psql: error: connection failed: FATAL: role "synthetic_inspector" is not permitted to log in');
  assert.equal(noLogin, 'role_login_disabled');
  assert.doesNotMatch(JSON.stringify(noLogin), /synthetic_inspector|FATAL|connection/);
  const badPassword = safeConnectionFailure('psql: error: FATAL: 28P01: password authentication failed for user "synthetic_inspector"');
  assert.equal(badPassword, 'password_authentication_rejected');
  assert.doesNotMatch(JSON.stringify(badPassword), /synthetic_inspector|28P01|FATAL/);
  assert.equal(safeConnectionFailure('FATAL: password authentication failed for user "synthetic_inspector"'), 'password_authentication_rejected');
  const connectionLimit = safeConnectionFailure('psql: error: FATAL: 53300: too many connections for role "synthetic_inspector"');
  assert.equal(connectionLimit, 'role_connection_limit_reached');
  assert.doesNotMatch(JSON.stringify(connectionLimit), /synthetic_inspector|53300|FATAL|connections/);
  assert.equal(safeConnectionFailure('connection to server failed: Connection refused'), null);
});

test('candidate KYC inspector SQL applies, reports, rejects ACL drift, and rolls back on disposable TLS PostgreSQL 17', {
  skip: enabled ? false : 'set SCROLITH_RUN_KYC_CANDIDATE_INSPECTOR_PG17=1 for the task-owned loopback PostgreSQL 17 TLS cluster'
}, async () => {
  assert.equal(process.env.PGHOST, 'localhost');
  assert.equal(process.env.PGHOSTADDR, '127.0.0.1', 'use the IPv4-only loopback publish address without changing the TLS hostname');
  const port = Number(process.env.PGPORT);
  assert.ok(Number.isInteger(port) && port > 1024 && port !== 5432);
  assert.equal(process.env.PGDATABASE, 'postgres');
  assert.equal(process.env.PGUSER, 'synthetic_inspector_admin');
  assert.equal(process.env.PGSSLMODE, 'verify-full');
  assert.ok(process.env.PGSSLROOTCERT);
  await access(process.env.PGSSLROOTCERT);
  const addresses = await lookup(process.env.PGHOST, { all: true });
  assert.ok(addresses.length > 0 && addresses.every((entry) => entry.address === '127.0.0.1' || entry.address === '::1'));
  const psqlPath = process.env.SCROLITH_PSQL;
  assert.ok(psqlPath && isAbsolute(psqlPath));
  await access(psqlPath);
  const evidenceRoot = resolve(process.env.SCROLITH_KYC_INSPECTOR_EVIDENCE_DIR || '');
  assert.ok(process.env.SCROLITH_KYC_INSPECTOR_EVIDENCE_DIR);
  const evidenceRelative = relative(repoRoot, evidenceRoot);
  assert.ok(evidenceRelative === '..' || evidenceRelative.startsWith('..' + sep) || isAbsolute(evidenceRelative),
    'test evidence must stay outside the source worktree');
  await mkdir(evidenceRoot, { recursive: true });

  const tempRoot = await mkdtemp(resolve(os.tmpdir(), 'scrolith-kyc-inspector-pg17-'));
  const passfile = resolve(tempRoot, 'inspector.pgpass');
  await writeFile(passfile, '', { encoding: 'utf8', mode: 0o600 });
  await chmod(passfile, 0o600);
  const steps = [];
  const summary = {
    postgresMajor: 17,
    database,
    transport: 'TLS verify-full over localhost loopback',
    syntheticOnly: true,
    applicationRowsRead: false,
    steps
  };
  let databaseCreated = false;
  let appRolesCreated = false;
  let inspectorRolesCreated = false;
  let reportOutput = '';
  let testFailure;
  let activeSession;
  let activeSessionExit;
  const adminMaintenance = safeEnv('synthetic_inspector_admin', 'postgres', passfile);
  const adminDb = safeEnv('synthetic_inspector_admin', database, passfile);
  const postgresMaintenance = safeEnv('postgres', 'postgres', passfile);
  const postgresDb = safeEnv('postgres', database, passfile);

  try {
    const identity = runPsql(psqlPath, ['-c', "SELECT current_setting('server_version_num') || '|' || current_user || '|' || (SELECT (rolsuper=false AND rolcreatedb AND rolcreaterole)::text FROM pg_catalog.pg_roles WHERE rolname=current_user)"], adminMaintenance, 'verify disposable PG17 non-superuser administrator', { steps }).trim();
    assert.match(identity, /^17\d{4}\|synthetic_inspector_admin\|true$/);
    const membership = runPsql(psqlPath, ['-c', "SELECT pg_catalog.pg_has_role(current_user, 'azure_pg_admin', 'MEMBER')::text"], adminMaintenance, 'verify synthetic Azure administrator membership emulation', { steps }).trim();
    assert.equal(membership, 'true');
    const prior = runPsql(psqlPath, ['-c', `SELECT EXISTS (SELECT 1 FROM pg_catalog.pg_database WHERE datname='${database}')::text || '|' || COALESCE((SELECT string_agg(rolname, ',' ORDER BY rolname) FROM pg_catalog.pg_roles WHERE rolname = ANY(ARRAY[${roleNames.map((name) => `'${name}'`).join(',')} ])), '')`], adminMaintenance, 'refuse pre-existing test database or roles', { steps }).trim();
    assert.equal(prior, 'false|');

    runPsql(psqlPath, ['-c', `CREATE DATABASE ${database} OWNER synthetic_inspector_admin`], adminMaintenance, 'create task database', { steps });
    databaseCreated = true;
    appRolesCreated = true;
    runPsql(psqlPath, ['-c', `CREATE ROLE scrolith_kyc_acceptance_runtime NOLOGIN INHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS; CREATE ROLE scrolith_kyc_acceptance_runtime_login LOGIN INHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS; CREATE ROLE scrolith_kyc_acceptance_migrator NOLOGIN INHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS; CREATE ROLE scrolith_kyc_acceptance_migrator_login LOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS; GRANT scrolith_kyc_acceptance_runtime TO scrolith_kyc_acceptance_runtime_login WITH INHERIT TRUE, SET FALSE, ADMIN FALSE; GRANT scrolith_kyc_acceptance_migrator TO scrolith_kyc_acceptance_migrator_login WITH INHERIT FALSE, SET TRUE, ADMIN FALSE;`], adminMaintenance, 'create synthetic application role model', { steps });
    runPsql(psqlPath, ['-c', `CREATE TABLE public."_prisma_migrations" (id text PRIMARY KEY, migration_name text NOT NULL, finished_at timestamptz, rolled_back_at timestamptz, logs text); CREATE TABLE public."User" (id text PRIMARY KEY, email text NOT NULL, private_note text NOT NULL); CREATE TABLE public."KYCDocument" (id text PRIMARY KEY, owner_id text NOT NULL, private_document_bytes text NOT NULL); INSERT INTO public."_prisma_migrations" (id,migration_name,finished_at,rolled_back_at,logs) VALUES ('m1','synthetic_first',now(),NULL,'${privateSentinel}'),('m2','synthetic_second',now(),NULL,'${privateSentinel}'),('m3','synthetic_incomplete',NULL,NULL,'${privateSentinel}'),('m4','synthetic_rolled_back',NULL,now(),'${privateSentinel}'); INSERT INTO public."User" VALUES ('synthetic-user','synthetic@example.invalid','${privateSentinel}'); INSERT INTO public."KYCDocument" VALUES ('synthetic-kyc','synthetic-user','${privateSentinel}'); ALTER TABLE public."_prisma_migrations" OWNER TO scrolith_kyc_acceptance_migrator;`], postgresDb, 'create synthetic ledger, user, and private KYC row with migrator ledger ownership', { steps });
    runPsql(psqlPath, ['-f', resolve(inspectorRoot, 'preflight.sql')], adminDb, 'run read-only preflight before inspector roles exist', { steps });

    inspectorRolesCreated = true;
    runPsql(psqlPath, ['-f', resolve(inspectorRoot, 'setup.sql')], adminDb, 'create disabled candidate inspector login/group', { steps });
    const disabled = runPsql(psqlPath, ['-c', "SELECT (NOT rolcanlogin AND NOT rolsuper AND NOT rolcreatedb AND NOT rolcreaterole AND NOT rolinherit)::text FROM pg_catalog.pg_roles WHERE rolname='scrolith_kyc_acceptance_inspector'"], adminMaintenance, 'assert inspector group remains NOLOGIN', { steps }).trim();
    assert.equal(disabled, 'true');
    const initialConnectionLimits = runPsql(psqlPath, ['-c', "SELECT g.rolconnlimit::text || '|' || l.rolcanlogin::text || '|' || l.rolconnlimit::text || '|' || l.rolinherit::text FROM pg_catalog.pg_roles AS g CROSS JOIN pg_catalog.pg_roles AS l WHERE g.rolname='scrolith_kyc_acceptance_inspector' AND l.rolname='scrolith_kyc_acceptance_inspector_login'"], adminMaintenance, 'verify only the inspector LOGIN role has the one-connection limit', { steps }).trim();
    assert.equal(initialConnectionLimits, '-1|false|1|true');
    await setScramPassword(psqlPath, 'scrolith_kyc_acceptance_inspector_login', 'scrolith_kyc_acceptance_inspector_login', database, passfile, adminDb, steps);
    const inspectorEnv = safeEnv('scrolith_kyc_acceptance_inspector_login', database, passfile);
    const validUntil = new Date(Date.now() + 30 * 60 * 1000).toISOString();
    runPsql(psqlPath, ['-c', 'SELECT 1'], inspectorEnv, 'reject inspector connection while login is NOLOGIN', { expectFailure: true, steps });
    assert.ok(['role_login_disabled', 'password_authentication_rejected'].includes(steps.at(-1).connectionFailure));
    runPsql(psqlPath, ['-f', resolve(inspectorRoot, 'enable-login.sql')], adminDb, 'reject login enablement without a bounded validity parameter', { expectFailure: true, steps });
    assert.equal(steps.at(-1).sqlState, 'P0001');
    assert.equal(steps.at(-1).exitCode, 3);
    const excessiveValidity = new Date(Date.now() + 3 * 60 * 60 * 1000).toISOString();
    runPsql(psqlPath, ['-v', `inspector_valid_until=${excessiveValidity}`, '-f', resolve(inspectorRoot, 'enable-login.sql')], adminDb, 'reject login enablement beyond the two-hour bound', { expectFailure: true, steps });
    assert.equal(steps.at(-1).sqlState, 'P0001');
    assert.equal(steps.at(-1).exitCode, 3);
    const stillDisabledAfterValidityFailures = runPsql(psqlPath, ['-c', "SELECT (NOT rolcanlogin AND rolconnlimit=1)::text FROM pg_catalog.pg_roles WHERE rolname='scrolith_kyc_acceptance_inspector_login'"], adminMaintenance, 'verify invalid validity requests leave inspector disabled', { steps }).trim();
    assert.equal(stillDisabledAfterValidityFailures, 'true');

    const migratorEnv = safeEnv('scrolith_kyc_acceptance_migrator_login', database, passfile);
    const migratorLoginContext = runPsql(psqlPath, ['-c', "SELECT current_database() || '|' || current_setting('server_version_num') || '|' || session_user || '|' || current_user || '|' || COALESCE((SELECT ssl::text FROM pg_catalog.pg_stat_ssl WHERE pid = pg_catalog.pg_backend_pid()), 'none')"], migratorEnv, 'verify migrator login database, server, authenticated role, and TLS before ledger grant', { steps }).trim();
    const [migratorDatabase, serverVersionNum, migratorSessionUser, migratorCurrentUser, migratorTls] = parseCandidateInspectorIdentityContext(migratorLoginContext, 5) ?? [];
    summary.migratorSession = migratorDatabase === undefined
      ? { contextStatus: 'unparseable' }
      : { database: migratorDatabase, serverVersionNum, sessionUser: migratorSessionUser, currentUser: migratorCurrentUser, tls: migratorTls };
    assert.equal(migratorDatabase, database);
    assert.match(serverVersionNum ?? '', /^\d{6}$/);
    assert.equal(migratorSessionUser, 'scrolith_kyc_acceptance_migrator_login');
    assert.equal(migratorCurrentUser, 'scrolith_kyc_acceptance_migrator_login');
    assert.match(serverVersionNum, /^17\d{4}$/);
    assert.equal(migratorTls, 'true');
    const migratorGroupContext = runPsql(psqlPath, migratorRoleArgs(['-c', "SELECT current_database() || '|' || session_user || '|' || current_user || '|' || COALESCE((SELECT ssl::text FROM pg_catalog.pg_stat_ssl WHERE pid = pg_catalog.pg_backend_pid()), 'none')"]), migratorEnv, 'verify psql role transition on the same authenticated session', { steps }).trim();
    const [roleDatabase, roleSessionUser, roleCurrentUser, roleTls] = parseCandidateInspectorIdentityContext(migratorGroupContext, 4) ?? [];
    summary.migratorRoleTransition = roleDatabase === undefined
      ? { contextStatus: 'unparseable' }
      : { database: roleDatabase, sessionUser: roleSessionUser, currentUser: roleCurrentUser, tls: roleTls };
    assert.equal(roleDatabase, database);
    assert.equal(roleSessionUser, 'scrolith_kyc_acceptance_migrator_login');
    assert.equal(roleCurrentUser, 'scrolith_kyc_acceptance_migrator');
    runPsql(psqlPath, ['-c', 'GRANT SELECT (private_note) ON public."User" TO scrolith_kyc_acceptance_inspector_login'], postgresDb, 'introduce synthetic direct application-column ACL drift', { steps });
    runPsql(psqlPath, ['-f', resolve(inspectorRoot, 'grant-ledger.sql')], migratorEnv, 'reject direct application-column ACL before ledger grant', { expectFailure: true, steps });
    assert.equal(steps.at(-1).sqlState, 'P0001');
    assert.equal(steps.at(-1).sqlGuard, 'grant_inspector_privilege_drift');
    const noPartialLedger = runPsql(psqlPath, ['-c', "SELECT (NOT pg_catalog.has_column_privilege('scrolith_kyc_acceptance_inspector','public.\"_prisma_migrations\"','migration_name','SELECT'))::text"], adminDb, 'assert rejected grant did not create ledger access', { steps }).trim();
    assert.equal(noPartialLedger, 'true');
    runPsql(psqlPath, ['-c', 'REVOKE SELECT (private_note) ON public."User" FROM scrolith_kyc_acceptance_inspector_login'], postgresDb, 'remove synthetic direct application-column ACL drift', { steps });
    runPsql(psqlPath, ['-f', resolve(inspectorRoot, 'grant-ledger.sql')], migratorEnv, 'apply exact three-column ledger grant as migrator group', { steps });
    runPsql(psqlPath, migratorRoleArgs(['-c', 'REVOKE SELECT (finished_at) ON TABLE public."_prisma_migrations" FROM scrolith_kyc_acceptance_inspector']), migratorEnv, 'introduce synthetic partial ACL state', { steps });
    runPsql(psqlPath, ['-f', resolve(inspectorRoot, 'rollback-ledger.sql')], migratorEnv, 'reject partial rollback state', { expectFailure: true, steps });
    const partialUnchanged = runPsql(psqlPath, ['-c', "SELECT pg_catalog.has_column_privilege('scrolith_kyc_acceptance_inspector','public.\"_prisma_migrations\"','migration_name','SELECT')::text || '|' || pg_catalog.has_column_privilege('scrolith_kyc_acceptance_inspector','public.\"_prisma_migrations\"','finished_at','SELECT')::text || '|' || pg_catalog.has_column_privilege('scrolith_kyc_acceptance_inspector','public.\"_prisma_migrations\"','rolled_back_at','SELECT')::text"], adminDb, 'verify failed rollback made no additional ACL changes', { steps }).trim();
    assert.equal(partialUnchanged, 'true|false|true');
    runPsql(psqlPath, migratorRoleArgs(['-c', 'GRANT SELECT (finished_at) ON TABLE public."_prisma_migrations" TO scrolith_kyc_acceptance_inspector']), migratorEnv, 'restore only synthetic partial ACL', { steps });

    runPsql(psqlPath, ['-c', 'GRANT SELECT (private_document_bytes) ON public."KYCDocument" TO scrolith_kyc_acceptance_inspector_login'], postgresDb, 'introduce direct KYC-column ACL drift before login enablement', { steps });
    runPsql(psqlPath, ['-v', `inspector_valid_until=${validUntil}`, '-f', resolve(inspectorRoot, 'enable-login.sql')], adminDb, 'reject login enablement while private KYC-column ACL exists', { expectFailure: true, steps });
    assert.equal(steps.at(-1).sqlState, 'P0001');
    const stillNoLogin = runPsql(psqlPath, ['-c', "SELECT (NOT rolcanlogin)::text FROM pg_catalog.pg_roles WHERE rolname='scrolith_kyc_acceptance_inspector_login'"], adminMaintenance, 'verify rejected enablement kept inspector NOLOGIN', { steps }).trim();
    assert.equal(stillNoLogin, 'true');
    runPsql(psqlPath, ['-c', 'REVOKE SELECT (private_document_bytes) ON public."KYCDocument" FROM scrolith_kyc_acceptance_inspector_login'], postgresDb, 'remove synthetic KYC-column ACL drift', { steps });
    runPsql(psqlPath, ['-c', 'ALTER ROLE scrolith_kyc_acceptance_inspector_login CONNECTION LIMIT 2'], adminDb, 'introduce synthetic inspector login connection-limit drift', { steps });
    runPsql(psqlPath, ['-v', `inspector_valid_until=${validUntil}`, '-f', resolve(inspectorRoot, 'enable-login.sql')], adminDb, 'reject login enablement when the LOGIN role exceeds one connection', { expectFailure: true, steps });
    assert.equal(steps.at(-1).sqlState, 'P0001');
    assert.equal(steps.at(-1).sqlGuard, 'enable_login_role_attributes');
    const connectionLimitDriftPreservedNoLogin = runPsql(psqlPath, ['-c', "SELECT (NOT rolcanlogin AND rolconnlimit=2)::text FROM pg_catalog.pg_roles WHERE rolname='scrolith_kyc_acceptance_inspector_login'"], adminMaintenance, 'assert rejected connection-limit drift leaves inspector disabled', { steps }).trim();
    assert.equal(connectionLimitDriftPreservedNoLogin, 'true');
    runPsql(psqlPath, ['-c', 'ALTER ROLE scrolith_kyc_acceptance_inspector_login CONNECTION LIMIT 1'], adminDb, 'restore the reviewed one-connection login limit', { steps });
    runPsql(psqlPath, ['-v', `inspector_valid_until=${validUntil}`, '-f', resolve(inspectorRoot, 'enable-login.sql')], adminDb, 'enable the inspector login only after the grant is verified with a bounded expiry', { steps });
    const boundedLogin = runPsql(psqlPath, ['-c', "SELECT rolconnlimit::text || '|' || (rolvaliduntil > now() AND rolvaliduntil <= now() + interval '2 hours')::text FROM pg_catalog.pg_roles WHERE rolname='scrolith_kyc_acceptance_inspector_login'"], adminMaintenance, 'verify inspector login connection and authentication limits', { steps }).trim();
    assert.equal(boundedLogin, '1|true');
    const wrongPassfile = resolve(tempRoot, 'wrong.pgpass');
    await writeFile(wrongPassfile, `localhost:${process.env.PGPORT}:${database}:scrolith_kyc_acceptance_inspector_login:${randomBytes(32).toString('base64url')}\n`, { encoding: 'utf8', mode: 0o600 });
    await chmod(wrongPassfile, 0o600);
    runPsql(psqlPath, ['-c', 'SELECT 1'], safeEnv('scrolith_kyc_acceptance_inspector_login', database, wrongPassfile), 'reject an incorrect synthetic SCRAM password', { expectFailure: true, steps });
    assert.equal(steps.at(-1).connectionFailure, 'password_authentication_rejected');
    runPsql(psqlPath, ['-c', 'SELECT 1'], inspectorEnv, 'accept the temporary correct synthetic SCRAM password', { steps }).trim();
    const passwordMethod = runPsql(psqlPath, ['-c', "SELECT current_setting('password_encryption')"], adminMaintenance, 'verify disposable PostgreSQL uses SCRAM password hashing', { steps }).trim();
    assert.equal(passwordMethod, 'scram-sha-256');
    runPsql(psqlPath, ['-c', 'SELECT logs FROM public."_prisma_migrations" LIMIT 1'], inspectorEnv, 'deny migration log access to inspector', { expectFailure: true, steps });
    assert.equal(steps.at(-1).sqlState, '42501');
    runPsql(psqlPath, ['-c', 'SELECT * FROM public."User" LIMIT 1'], inspectorEnv, 'deny table-wide application-row read', { expectFailure: true, steps });
    assert.equal(steps.at(-1).sqlState, '42501');
    runPsql(psqlPath, ['-c', 'SELECT private_note FROM public."User" LIMIT 1'], inspectorEnv, 'deny application-row access to inspector', { expectFailure: true, steps });
    assert.equal(steps.at(-1).sqlState, '42501');
    runPsql(psqlPath, ['-c', 'SELECT * FROM public."KYCDocument" LIMIT 1'], inspectorEnv, 'deny protected KYC-record access', { expectFailure: true, steps });
    assert.equal(steps.at(-1).sqlState, '42501');
    runPsql(psqlPath, ['-c', 'SELECT private_document_bytes FROM public."KYCDocument" LIMIT 1'], inspectorEnv, 'deny KYC document content access', { expectFailure: true, steps });
    assert.equal(steps.at(-1).sqlState, '42501');
    for (const [sql, label] of [
      ['SET ROLE scrolith_kyc_acceptance_runtime', 'deny assumption of runtime role'],
      ['SET ROLE scrolith_kyc_acceptance_migrator', 'deny assumption of migrator role'],
      ['SET ROLE azure_pg_admin', 'deny assumption of Azure administrator role'],
      ['INSERT INTO public."_prisma_migrations" (id,migration_name) VALUES (\'blocked\',\'blocked\')', 'deny migration-ledger write'],
      ['GRANT SELECT ON public."User" TO PUBLIC', 'deny ACL modification'],
      ['ALTER ROLE scrolith_kyc_acceptance_inspector_login NOLOGIN', 'deny role modification'],
      ['CREATE ROLE scrolith_inspector_must_not_create', 'deny role creation']
    ]) {
      runPsql(psqlPath, ['-c', sql], inspectorEnv, label, { expectFailure: true, steps });
      assert.equal(steps.at(-1).sqlState, '42501', `${label} must fail with insufficient privilege`);
    }
    runPsql(psqlPath, ['-c', "INSERT INTO public.\"User\" (id,email,private_note) VALUES ('blocked','blocked@example.invalid','blocked')"], inspectorEnv, 'deny application-row insert', { expectFailure: true, steps });
    assert.equal(steps.at(-1).sqlState, '42501');
    runPsql(psqlPath, ['-c', "UPDATE public.\"User\" SET private_note='blocked' WHERE id='synthetic-user'"], inspectorEnv, 'deny application-row update', { expectFailure: true, steps });
    assert.equal(steps.at(-1).sqlState, '42501');
    runPsql(psqlPath, ['-c', "DELETE FROM public.\"User\" WHERE id='synthetic-user'"], inspectorEnv, 'deny application-row delete', { expectFailure: true, steps });
    assert.equal(steps.at(-1).sqlState, '42501');
    runPsql(psqlPath, ['-c', 'TRUNCATE public."User"'], inspectorEnv, 'deny application-table truncate', { expectFailure: true, steps });
    assert.equal(steps.at(-1).sqlState, '42501');
    runPsql(psqlPath, ['-c', 'CREATE TABLE public.inspector_must_not_create(id integer)'], inspectorEnv, 'deny schema object creation to inspector', { expectFailure: true, steps });
    assert.equal(steps.at(-1).sqlState, '42501');
    reportOutput = runPsql(psqlPath, ['-f', resolve(inspectorRoot, 'inspect.sql')], inspectorEnv, 'run read-only inspection as dedicated candidate login', { steps });
    assert.match(reportOutput, /scrolith_kyc_acceptance_inspector_login/);
    assert.match(reportOutput, /migration_ledger\|present\|4\|2\|1\|1/);
    assert.match(reportOutput, /transaction_read_only\|on/);
    assert.doesNotMatch(reportOutput, new RegExp(privateSentinel));

    runPsql(psqlPath, ['-c', "ALTER ROLE scrolith_kyc_acceptance_inspector_login VALID UNTIL 'epoch'"], adminMaintenance, 'expire the synthetic inspector password for the negative authentication case', { steps });
    runPsql(psqlPath, ['-c', 'SELECT 1'], inspectorEnv, 'reject an expired synthetic SCRAM password', { expectFailure: true, steps });
    assert.equal(steps.at(-1).connectionFailure, 'password_authentication_rejected');

    runPsql(psqlPath, ['-c', `ALTER ROLE scrolith_kyc_acceptance_inspector_login VALID UNTIL '${validUntil}'`], adminMaintenance, 'restore only the short-lived synthetic login window for session-disablement coverage', { steps });
    activeSession = spawn(psqlPath, args(['-c', 'SELECT pg_sleep(10)']), {
      env: inspectorEnv,
      cwd: repoRoot,
      stdio: 'ignore',
      windowsHide: true
    });
    activeSessionExit = new Promise((resolveExit) => activeSession.once('close', resolveExit));
    await waitForInspectorSession(psqlPath, postgresDb, steps, 1);
    runPsql(psqlPath, ['-c', 'SELECT 1'], inspectorEnv, 'enforce one-connection limit while an inspector session is active', { expectFailure: true, steps });
    assert.equal(steps.at(-1).connectionFailure, 'role_connection_limit_reached');
    runPsql(psqlPath, ['-f', resolve(inspectorRoot, 'disable-login.sql')], adminDb, 'disable inspector login after bounded synthetic inspection', { steps });
    await waitForInspectorSession(psqlPath, postgresDb, steps, 1);
    const activeExitCode = await activeSessionExit;
    activeSession = undefined;
    steps.push({ label: 'existing bounded inspector session exits without forced termination', exitCode: activeExitCode, expectedFailure: false, sqlState: null });
    assert.equal(activeExitCode, 0);
    await waitForInspectorSession(psqlPath, postgresDb, steps, 0);
    runPsql(psqlPath, ['-c', 'SELECT 1'], inspectorEnv, 'reject the inspector login after NOLOGIN restoration', { expectFailure: true, steps });
    assert.ok(['role_login_disabled', 'password_authentication_rejected'].includes(steps.at(-1).connectionFailure));
    const loginDisabled = runPsql(psqlPath, ['-c', "SELECT (NOT rolcanlogin AND rolconnlimit=1 AND rolvaliduntil <= timestamptz '1970-01-01 00:00:01+00')::text FROM pg_catalog.pg_roles WHERE rolname='scrolith_kyc_acceptance_inspector_login'"], adminMaintenance, 'verify inspector login is disabled, expired, and connection limited', { steps }).trim();
    assert.equal(loginDisabled, 'true');
    runPsql(psqlPath, ['-c', 'GRANT SELECT (private_document_bytes) ON public."KYCDocument" TO scrolith_kyc_acceptance_inspector_login'], postgresDb, 'introduce direct KYC ACL drift before inspector grant rollback', { steps });
    runPsql(psqlPath, ['-f', resolve(inspectorRoot, 'rollback-ledger.sql')], migratorEnv, 'reject ledger rollback while inspector login retains direct KYC access', { expectFailure: true, steps });
    assert.equal(steps.at(-1).sqlState, 'P0001');
    assert.equal(steps.at(-1).sqlGuard, 'rollback_acl_state_rejected');
    const unexpectedKycAccessPreserved = runPsql(psqlPath, ['-c', "SELECT pg_catalog.has_column_privilege('scrolith_kyc_acceptance_inspector_login','public.\"KYCDocument\"','private_document_bytes','SELECT')::text"], adminDb, 'verify rejected rollback leaves unexpected KYC access untouched for explicit operator repair', { steps }).trim();
    assert.equal(unexpectedKycAccessPreserved, 'true');
    const grantStillIntact = runPsql(psqlPath, ['-c', "SELECT pg_catalog.has_column_privilege('scrolith_kyc_acceptance_inspector','public.\"_prisma_migrations\"','migration_name','SELECT')::text || '|' || pg_catalog.has_column_privilege('scrolith_kyc_acceptance_inspector','public.\"_prisma_migrations\"','finished_at','SELECT')::text || '|' || pg_catalog.has_column_privilege('scrolith_kyc_acceptance_inspector','public.\"_prisma_migrations\"','rolled_back_at','SELECT')::text"], adminDb, 'verify rejected rollback preserved all intended ledger grants', { steps }).trim();
    assert.equal(grantStillIntact, 'true|true|true');
    runPsql(psqlPath, ['-c', 'REVOKE SELECT (private_document_bytes) ON public."KYCDocument" FROM scrolith_kyc_acceptance_inspector_login'], postgresDb, 'remove synthetic KYC ACL drift before rollback', { steps });
    runPsql(psqlPath, ['-f', resolve(inspectorRoot, 'rollback-ledger.sql')], migratorEnv, 'revoke only the exact three ledger-column grants', { steps });
    const noLedgerAccess = runPsql(psqlPath, ['-c', "SELECT (NOT pg_catalog.has_table_privilege('scrolith_kyc_acceptance_inspector','public.\"_prisma_migrations\"','SELECT') AND NOT pg_catalog.has_column_privilege('scrolith_kyc_acceptance_inspector','public.\"_prisma_migrations\"','migration_name','SELECT'))::text"], adminDb, 'assert ledger select removed after rollback', { steps }).trim();
    assert.equal(noLedgerAccess, 'true');
    runPsql(psqlPath, ['-f', resolve(inspectorRoot, 'cleanup-roles.sql')], adminDb, 'remove only test inspector roles after grants and sessions are clear', { steps });
    inspectorRolesCreated = false;
    summary.result = 'passed';
  } catch (error) {
    summary.result = 'failed';
    testFailure = error;
  } finally {
    if (activeSession && activeSession.exitCode === null) {
      activeSession.kill('SIGTERM');
      await activeSessionExit;
    }
    // The database is created inside a fresh task-owned CI PostgreSQL
    // container; cleanup targets only this fixed, preflight-absent test DB and
    // six task-specific test roles.
    const cleanup = { database: 'not-created', roles: 'not-created' };
    if (databaseCreated) {
      try {
        const result = spawnSync(psqlPath, args(['-c', `DROP DATABASE IF EXISTS ${database};`]), {
          env: postgresMaintenance, cwd: repoRoot, encoding: 'utf8', timeout: 30000, windowsHide: true
        });
        const exitCode = result.status ?? (result.error ? 124 : 1);
        cleanup.database = exitCode === 0 ? 'passed' : 'failed';
        steps.push({ label: 'drop task-created synthetic database', exitCode, expectedFailure: false });
      } catch {
        cleanup.database = 'failed';
        steps.push({ label: 'drop task-created synthetic database', exitCode: 1, expectedFailure: false });
      }
    }
    if (appRolesCreated || inspectorRolesCreated) {
      try {
        const result = spawnSync(psqlPath, args(['-c', `DROP ROLE IF EXISTS ${roleNames.join(', ')};`]), {
          env: postgresMaintenance, cwd: repoRoot, encoding: 'utf8', timeout: 30000, windowsHide: true
        });
        const exitCode = result.status ?? (result.error ? 124 : 1);
        cleanup.roles = exitCode === 0 ? 'passed' : 'failed';
        steps.push({ label: 'drop task-created synthetic role pair', exitCode, expectedFailure: false });
      } catch {
        cleanup.roles = 'failed';
        steps.push({ label: 'drop task-created synthetic role pair', exitCode: 1, expectedFailure: false });
      }
    }
    summary.testResult = summary.result;
    summary.cleanup = cleanup;
    if (Object.values(cleanup).includes('failed')) summary.result = 'cleanup_failed';
    try {
      await writeFile(resolve(evidenceRoot, 'kyc-candidate-inspector-pg17-summary.json'), JSON.stringify(summary, null, 2) + '\n', { encoding: 'utf8' });
    } finally {
      await rm(tempRoot, { recursive: true, force: true });
    }
  }
  if (testFailure) throw testFailure;
  if (summary.result === 'cleanup_failed') throw new Error('task-owned PostgreSQL test cleanup failed; raw output withheld');
});
