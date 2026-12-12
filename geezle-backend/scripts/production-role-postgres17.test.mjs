import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const enabled = process.env.SCROLITH_RUN_PRODUCTION_ROLE_PG17 === '1';
const backendRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const repositoryRoot = resolve(backendRoot, '..');
const runtimeTlsProbe = resolve(backendRoot, 'scripts', 'production-postgres-runtime-tls-probe.mjs');
const postgresScripts = resolve(repositoryRoot, 'deploy', 'postgres');
const kycCandidateSql = resolve(postgresScripts, 'kyc-candidate-acceptance');
const defaultSourceSha = '15ca15c9b1ce462a8a140090cf45c0354d762ce6';
const sourceSha = process.env.SCROLITH_ROLE_TEST_SOURCE_SHA ?? defaultSourceSha;
const incrementalReleaseSha = process.env.SCROLITH_ROLE_TEST_INCREMENTAL_SOURCE_SHA
  ?? '1111111111111111111111111111111111111111';
const expectedFqdn = 'scrolith-validation.postgres.database.azure.com';
const dockerImage = process.env.SCROLITH_PG17_TEST_IMAGE ?? 'postgres:17';
const evidenceRoot = process.env.SCROLITH_ROLE_VALIDATION_EVIDENCE_DIR
  ?? join(os.tmpdir(), 'scrolith-production-role-pg17-evidence');
const scriptNames = [
  'scrolith-production-target-guard.sql',
  'scrolith-production-role-bootstrap.sql',
  'scrolith-production-migrator-enable.sql',
  'scrolith-production-migration-init.sql',
  'scrolith-production-role-handoff.sql',
  'scrolith-production-runtime-finalize.sql',
  'scrolith-production-runtime-grants.sql',
  'scrolith-production-runtime-enable.sql',
  'scrolith-production-profile-update-rollback.sql',
  'scrolith-production-user-language-preferences-inspect.sql',
  'scrolith-production-user-language-preferences-apply.sql',
  'scrolith-production-user-language-preferences-preflight.sql',
  'scrolith-production-user-language-preferences-rollback.sql',
  'scrolith-production-migrator-session-open.sql',
  'scrolith-production-migrator-session-close.sql'
];

const redact = (value) => String(value)
  .replace(/postgres(?:ql)?:\/\/[^\s"'`]+/gi, '[REDACTED_DATABASE_URL]')
  .replace(/((?:password|token|secret)\s*[=:]\s*)[^\s,;]+/gi, '$1[REDACTED]');

function parseJestSummary(output, label) {
  const suiteSummary = output.match(/Test Suites:\s*([^\r\n]+)/)?.[1] ?? '';
  const testSummary = output.match(/Tests:\s*([^\r\n]+)/)?.[1] ?? '';
  const counts = Object.fromEntries(
    [...testSummary.matchAll(/(\d+)\s+(failed|skipped|passed|pending|todo|total)/g)]
      .map((match) => [match[2], Number(match[1])])
  );
  assert.match(suiteSummary, /^1 passed,\s*1 total$/, `${label} must execute exactly one real suite`);
  assert.equal(counts.failed ?? 0, 0, `${label} must not contain failed tests`);
  assert.equal(counts.pending ?? 0, 0, `${label} must not contain pending tests`);
  assert.equal(counts.todo ?? 0, 0, `${label} must not contain todo tests`);
  assert.equal(counts.skipped ?? 0, 0, `${label} must not contain skipped tests`);
  return { suiteCount: 1, testCount: counts.total, passed: counts.passed ?? 0, skipped: counts.skipped ?? 0, failed: counts.failed ?? 0 };
}

function assertKycInspectionIdentityAndTls(output, label) {
  const row = output.split(/\r?\n/)
    .find((line) => line.startsWith('scrolith_kyc_acceptance_test|'));
  assert.ok(row, `${label} must emit the bounded inspection summary`);
  const [database, login, role, version, tls] = row.split('|');
  assert.equal(database, 'scrolith_kyc_acceptance_test', `${label} must inspect the candidate database`);
  assert.equal(login, 'scrolith_kyc_acceptance_migrator_login', `${label} must use the dedicated login`);
  assert.equal(role, 'scrolith_kyc_acceptance_migrator', `${label} must restore the migrator group before catalog inspection`);
  assert.match(version, /^17\./, `${label} must report PostgreSQL 17`);
  assert.equal(tls, 't', `${label} must report that the session used TLS`);
}

test('production PostgreSQL role bootstrap, migrations, finalization and runtime grants on a fresh PG17 database', {
  skip: enabled ? false : 'set SCROLITH_RUN_PRODUCTION_ROLE_PG17=1 to create a task-owned disposable PostgreSQL 17 container'
}, async () => {
  assert.match(sourceSha, /^[0-9a-f]{40}$/, 'the recorded migration marker input must be a SHA-shaped value');
  assert.match(incrementalReleaseSha, /^[0-9a-f]{40}$/, 'the incremental release input must be a SHA-shaped value');
  assert.notEqual(incrementalReleaseSha, sourceSha, 'the incremental code release must be distinct from the existing policy-marker commit');

  const runtimeGrantSql = await readFile(join(postgresScripts, 'scrolith-production-runtime-grants.sql'), 'utf8');
  const profileRollbackSql = await readFile(join(postgresScripts, 'scrolith-production-profile-update-rollback.sql'), 'utf8');
  const kycBootstrapSql = await readFile(join(kycCandidateSql, 'bootstrap-roles.sql'), 'utf8');
  const kycInspectSql = await readFile(join(kycCandidateSql, 'inspect.sql'), 'utf8');
  const extractColumns = (sql, pattern, label) => {
    const match = sql.match(pattern);
    assert.ok(match, `${label} must contain the reviewed Profile column list`);
    return [...match[1].matchAll(/"([A-Za-z][A-Za-z0-9]*)"/g)].map((column) => column[1]);
  };
  const profileGrantedColumns = extractColumns(
    runtimeGrantSql,
    /GRANT UPDATE \(([^)]*)\)\s*ON TABLE :"application_schema"\."Profile" TO :"runtime_role";/,
    'runtime grant policy'
  );
  const profileRevokedColumns = extractColumns(
    profileRollbackSql,
    /REVOKE UPDATE \(([^)]*)\)\s*ON TABLE public\."Profile" FROM scrolith_runtime;/,
    'Profile rollback'
  );
  const rollbackAssertionColumn = profileRollbackSql.match(
    /has_column_privilege\('scrolith_runtime',\s*'public\."Profile"',\s*'([^']+)',\s*'UPDATE'\)/
  )?.[1];
  assert.equal(new Set(profileGrantedColumns).size, profileGrantedColumns.length, 'Profile grant columns must be unique');
  assert.equal(new Set(profileRevokedColumns).size, profileRevokedColumns.length, 'Profile rollback columns must be unique');
  assert.ok(profileRevokedColumns.includes(rollbackAssertionColumn), 'the rollback assertion checks a column in its SQL-derived revoke list');
  assert.ok(profileGrantedColumns.includes('updatedAt'), 'Profile.updatedAt is part of the pre-existing grant state');
  assert.deepEqual(
    [...profileGrantedColumns.filter((column) => column !== 'updatedAt')].sort(),
    [...profileRevokedColumns].sort(),
    'the Profile rollback must revoke exactly the Profile columns added by the grant policy, preserving updatedAt'
  );
  const profileRollbackArray = `ARRAY[${profileRevokedColumns.map((column) => `'${column}'`).join(',')}]::text[]`;
  const profileIdentifierList = profileGrantedColumns.map((column) => `"${column}"`).join(', ');

  await mkdir(evidenceRoot, { recursive: true });
  const runId = `${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`;
  const containerName = `scrolith-role-pg17-${runId}`;
  const tempRoot = await mkdtemp(join(os.tmpdir(), 'scrolith-role-pg17-'));
  const logLines = [];
  const resultSummary = {
    sourceSha,
    postgresImage: dockerImage,
    containerName,
    migrationsExpected: 143,
    steps: []
  };
  let validationComplete = false;
  let containerStarted = false;
  let hostPort;
  let mismatchHostsEntry;
  let mismatchHostsEntryAdded = false;

  const actualClientVersions = {
    prismaCli: JSON.parse(await readFile(join(backendRoot, 'node_modules', 'prisma', 'package.json'), 'utf8')).version,
    prismaClient: JSON.parse(await readFile(join(backendRoot, 'node_modules', '@prisma', 'client', 'package.json'), 'utf8')).version,
    adapterPg: JSON.parse(await readFile(join(backendRoot, 'node_modules', '@prisma', 'adapter-pg', 'package.json'), 'utf8')).version,
    pg: JSON.parse(await readFile(join(backendRoot, 'node_modules', 'pg', 'package.json'), 'utf8')).version
  };
  assert.deepEqual(actualClientVersions, {
    prismaCli: '7.10.0',
    prismaClient: '7.10.0',
    adapterPg: '7.10.0',
    pg: '8.16.3'
  }, 'TLS behavior must be tested with the explicitly requested exact installed clients');
  resultSummary.clientVersions = actualClientVersions;

  function run(label, executable, args, options = {}) {
    const started = Date.now();
    const result = spawnSync(executable, args, {
      cwd: options.cwd,
      env: options.env ?? process.env,
      input: options.input,
      encoding: 'utf8',
      timeout: options.timeout ?? 120000,
      maxBuffer: 32 * 1024 * 1024,
      windowsHide: true
    });
    const output = redact(`${result.stdout ?? ''}${result.stderr ?? ''}`);
    const exitCode = result.status ?? (result.error ? 124 : 1);
    const step = { label, exitCode, durationMs: Date.now() - started };
    resultSummary.steps.push(step);
    logLines.push(`## ${label}\nexit=${exitCode} durationMs=${step.durationMs}\n${output.trim()}\n`);
    if (result.error) logLines.push(`spawnError=${redact(result.error.message)}\n`);
    if (options.expectFailure) {
      assert.notEqual(exitCode, 0, `${label} unexpectedly succeeded`);
    } else {
      assert.equal(exitCode, 0, `${label} failed:\n${output}`);
    }
    return { ...step, output };
  }

  const docker = (label, args, options = {}) => run(label, 'docker', args, options);
  const execDocker = (label, args, options = {}) => docker(label, ['exec', ...args], options);
  const psqlArgs = (role, database, more = [], startupRole = null) => [
    'exec', '-i', '-e', 'PGSSLMODE=require',
    ...(startupRole ? ['-e', `PGOPTIONS=-c role=${startupRole}`] : []),
    containerName,
    'psql', '-X', '-v', 'ON_ERROR_STOP=1',
    '-v', 'SCROLITH_PRODUCTION_CHANGE_APPROVED=true',
    '-v', `expected_server_fqdn=${expectedFqdn}`,
    '-v', `expected_source_commit=${sourceSha}`,
    '-h', '127.0.0.1', '-p', '5432', '-U', role, '-d', database,
    ...more
  ];
  const psql = (label, role, database, sql) => docker(label, psqlArgs(role, database), { input: sql });
  const psqlFile = (label, role, file, vars = []) => docker(label, psqlArgs(role, 'scrolith', [
    ...vars.flatMap(([key, value]) => ['-v', `${key}=${value}`]),
    '-f', file
  ]));
  const query = (label, role, sql, database = 'scrolith', startupRole = null) => docker(label, psqlArgs(role, database, ['-A', '-t'], startupRole), { input: sql }).output.trim();
  function authenticatedConnectionCount() {
    const result = spawnSync('docker', ['logs', containerName], {
      encoding: 'utf8', windowsHide: true, timeout: 10000
    });
    assert.equal(result.status, 0, 'could not read the task-owned PostgreSQL authentication event count');
    return (redact(`${result.stdout ?? ''}${result.stderr ?? ''}`).match(/connection authenticated:/g) ?? []).length;
  }

  function assertTlsFailureBeforeAuthentication(label, result, beforeCount) {
    assert.match(result.output, /(?:ssl|tls|certificate|hostname|verify|root ca|P1001|reach database)/i,
      `${label} should report a connection/TLS failure, not a migration or authentication result`);
    assert.equal(authenticatedConnectionCount(), beforeCount,
      `${label} must fail TLS before PostgreSQL authenticates a connection`);
  }

  const makeDatabaseUrl = (principal, database, hostname, parameters) => {
    const queryString = Object.entries(parameters)
      .map(([key, value]) => `${encodeURIComponent(key)}=${encodeURIComponent(value)}`)
      .join('&');
    return `postgresql://${principal}@${hostname}:${hostPort}/${database}?${queryString}`;
  };

  function assertMigrationLedgerAbsent(label) {
    const ledger = query(
      `${label}: verify TLS failure created no migration ledger`,
      'postgres',
      `SELECT CASE WHEN to_regclass('public."_prisma_migrations"') IS NULL THEN 'absent' ELSE 'present' END;`,
      'scrolith_kyc_acceptance_test'
    );
    assert.equal(ledger, 'absent', `${label} must stop before Prisma migration work`);
  }

  const expectDenied = (label, sql, expectedText) => {
    const result = docker(label, psqlArgs('scrolith_runtime', 'scrolith'), {
      input: `${sql.replace(/;?\s*$/, ';')}\n`,
      expectFailure: true
    });
    if (expectedText) assert.match(result.output, expectedText, `${label} failed for an unexpected reason`);
    return result;
  };

  async function makeSqlCopy(name, mutate) {
    const dir = join(tempRoot, name);
    await mkdir(dir, { recursive: true });
    for (const script of scriptNames) {
      let contents = await readFile(join(postgresScripts, script), 'utf8');
      if (mutate && script === mutate.file) contents = mutate.apply(contents);
      await writeFile(join(dir, script), contents, 'utf8');
    }
    docker(`copy ${name} role SQL into the task-owned container`, ['cp', dir, `${containerName}:/tmp/${name}`]);
    return `/tmp/${name}`;
  }

  try {
    const image = docker('inspect locally available PostgreSQL 17 image without pulling', [
      'image', 'inspect', dockerImage, '--format', '{{.Id}} {{index .RepoDigests 0}}'
    ]);
    resultSummary.postgresImageId = image.output.trim().split(/\s+/)[0];
    assert.match(resultSummary.postgresImageId, /^sha256:[0-9a-f]{64}$/);

    const tlsSetup = `set -euo pipefail
mkdir -p /tmp/pg-tls
openssl genrsa -out /tmp/pg-tls/root.key 2048 >/dev/null 2>&1
openssl req -x509 -new -key /tmp/pg-tls/root.key -sha256 -days 2 -subj /CN=Scrolith-Disposable-Test-Root -addext 'basicConstraints=critical,CA:TRUE' -addext 'keyUsage=critical,keyCertSign,cRLSign' -out /tmp/pg-tls/root.crt >/dev/null 2>&1
openssl genrsa -out /tmp/pg-tls/server.key 2048 >/dev/null 2>&1
openssl req -new -key /tmp/pg-tls/server.key -subj /CN=localhost -out /tmp/pg-tls/server.csr >/dev/null 2>&1
printf '%s\\n' 'basicConstraints=critical,CA:FALSE' 'keyUsage=critical,digitalSignature,keyEncipherment' 'extendedKeyUsage=serverAuth' 'subjectAltName=DNS:localhost' > /tmp/pg-tls/server.ext
openssl x509 -req -in /tmp/pg-tls/server.csr -CA /tmp/pg-tls/root.crt -CAkey /tmp/pg-tls/root.key -CAcreateserial -out /tmp/pg-tls/server.crt -days 2 -sha256 -extfile /tmp/pg-tls/server.ext >/dev/null 2>&1
openssl req -x509 -newkey rsa:2048 -nodes -keyout /tmp/pg-tls/untrusted.key -out /tmp/pg-tls/untrusted-root.crt -days 2 -sha256 -subj /CN=Scrolith-Disposable-Untrusted-Root >/dev/null 2>&1
chown postgres:postgres /tmp/pg-tls/server.key /tmp/pg-tls/server.crt
chmod 600 /tmp/pg-tls/server.key
chmod 644 /tmp/pg-tls/server.crt /tmp/pg-tls/root.crt /tmp/pg-tls/untrusted-root.crt
exec /usr/local/bin/docker-entrypoint.sh postgres -c ssl=on -c ssl_cert_file=/tmp/pg-tls/server.crt -c ssl_key_file=/tmp/pg-tls/server.key -c log_connections=on`;

    docker('create fresh task-owned PostgreSQL 17 container with loopback-only ephemeral port, tmpfs data, and a test-CA server certificate for DNS:localhost', [
      'run', '-d', '--pull=never', '--name', containerName,
      '--label', 'com.scrolith.validation.owner=production-db-role-pg17-20261121',
      '--publish', '127.0.0.1::5432',
      '--tmpfs', '/var/lib/postgresql/data:rw,noexec,nosuid,size=1g',
      '-e', 'POSTGRES_HOST_AUTH_METHOD=trust',
      '--entrypoint', 'bash', dockerImage, '-c', tlsSetup
    ]);
    containerStarted = true;

    const mapped = docker('resolve only the task container ephemeral loopback port', ['port', containerName, '5432/tcp']);
    const portMatch = mapped.output.match(/127\.0\.0\.1:(\d+)/);
    assert.ok(portMatch, `expected loopback-only mapped PostgreSQL port, received ${mapped.output}`);
    hostPort = Number(portMatch[1]);
    resultSummary.hostPort = hostPort;

    // Certificate generation happens asynchronously after `docker run -d` returns.
    // Wait for the disposable public CA files before copying them; otherwise a fast
    // runner can race the shell setup and fail before any TLS client is exercised.
    const certificateWaitStarted = Date.now();
    let certificatesReady = false;
    while (Date.now() - certificateWaitStarted < 60000) {
      const probe = spawnSync('docker', [
        'exec', containerName, 'bash', '-c',
        'test -s /tmp/pg-tls/root.crt && test -s /tmp/pg-tls/untrusted-root.crt && test -s /tmp/pg-tls/server.crt'
      ], { encoding: 'utf8', windowsHide: true, timeout: 5000 });
      if (probe.status === 0) {
        certificatesReady = true;
        break;
      }
      const state = spawnSync('docker', [
        'inspect', containerName, '--format', '{{.State.Running}}'
      ], { encoding: 'utf8', windowsHide: true, timeout: 5000 });
      if (state.status === 0 && state.stdout.trim() !== 'true') break;
      await new Promise((resolvePromise) => setTimeout(resolvePromise, 250));
    }
    assert.equal(certificatesReady, true,
      'disposable PostgreSQL TLS certificate setup did not finish before the readiness deadline');

    // Use a nonmatching DNS name that resolves to the same loopback listener. A
    // numeric-IP target does not exercise the DNS SAN check performed for the
    // canonical Azure-style DNS endpoint, so create a unique temporary alias on
    // this disposable Linux runner and remove it in finally below.
    const mismatchHostname = `scrolith-pg17-mismatch-${process.pid}-${Date.now()}.invalid`;
    mismatchHostsEntry = `127.0.0.1 ${mismatchHostname}`;
    mismatchHostsEntryAdded = true;
    const hostsWrite = spawnSync('sudo', ['tee', '-a', '/etc/hosts'], {
      encoding: 'utf8', input: `${mismatchHostsEntry}\n`, windowsHide: true, timeout: 10000
    });
    assert.equal(hostsWrite.status, 0, 'could not add an ephemeral loopback-only TLS mismatch hostname');
    const hostResolution = spawnSync('getent', ['ahostsv4', mismatchHostname], {
      encoding: 'utf8', windowsHide: true, timeout: 5000
    });
    assert.equal(hostResolution.status, 0, 'the temporary TLS mismatch hostname did not resolve');
    const resolvedAddresses = [...new Set(hostResolution.stdout.trim().split(/\r?\n/)
      .map((line) => line.trim().split(/\s+/)[0]))];
    assert.deepEqual(resolvedAddresses, ['127.0.0.1'],
      'the TLS mismatch hostname must resolve only to the disposable loopback listener');

    const trustedCaPath = join(tempRoot, 'pg-test-root.crt');
    const unrelatedCaPath = join(tempRoot, 'pg-untrusted-root.crt');
    docker('copy only the disposable public CA certificates out of the task-owned PostgreSQL container', [
      'cp', `${containerName}:/tmp/pg-tls/root.crt`, trustedCaPath
    ]);
    docker('copy the unrelated disposable public CA certificate out of the task-owned PostgreSQL container', [
      'cp', `${containerName}:/tmp/pg-tls/untrusted-root.crt`, unrelatedCaPath
    ]);

    const waitStart = Date.now();
    let ready = false;
    while (Date.now() - waitStart < 45000) {
      const probe = spawnSync('docker', ['exec', containerName, 'pg_isready', '-h', '127.0.0.1', '-p', '5432', '-U', 'postgres', '-d', 'postgres'], {
        encoding: 'utf8', windowsHide: true, timeout: 5000
      });
      if (probe.status === 0) { ready = true; break; }
      await new Promise((resolvePromise) => setTimeout(resolvePromise, 500));
    }
    if (!ready) {
      const state = spawnSync('docker', ['inspect', containerName, '--format', '{{.State.Status}}/{{.State.ExitCode}}'], {
        encoding: 'utf8', windowsHide: true, timeout: 10000
      });
      const startupLogs = spawnSync('docker', ['logs', containerName], {
        encoding: 'utf8', windowsHide: true, timeout: 10000
      });
      logLines.push(`## failed PostgreSQL startup diagnostics\nstate=${redact(state.stdout ?? '').trim()}\n${redact(`${startupLogs.stdout ?? ''}${startupLogs.stderr ?? ''}`).trim()}\n`);
      assert.fail(`task-owned PostgreSQL 17 did not become ready within 45 seconds; state=${redact(state.stdout ?? '').trim()}; logs=${redact(`${startupLogs.stdout ?? ''}${startupLogs.stderr ?? ''}`).trim()}`);
    }
    logLines.push(`## wait for task-owned PostgreSQL 17\nexit=0 durationMs=${Date.now() - waitStart}\n`);

    docker('create synthetic Azure administrator role and fresh empty scrolith database', [
      'exec', '-i', '-e', 'PGSSLMODE=require', containerName,
      'psql', '-X', '-v', 'ON_ERROR_STOP=1', '-h', '127.0.0.1', '-p', '5432', '-U', 'postgres', '-d', 'postgres'
    ], {
      input: `CREATE ROLE azure_pg_admin NOLOGIN;\nCREATE ROLE synthetic_bootstrap_admin LOGIN CREATEROLE CREATEDB NOINHERIT;\nGRANT azure_pg_admin TO synthetic_bootstrap_admin WITH ADMIN OPTION, INHERIT FALSE, SET FALSE;\nGRANT pg_read_all_stats TO synthetic_bootstrap_admin;\nCREATE DATABASE scrolith OWNER synthetic_bootstrap_admin;\nCREATE DATABASE scrolith_kyc_acceptance_test OWNER synthetic_bootstrap_admin;\n`
    });

    docker('bootstrap candidate roles on a fresh pre-migration KYC database as a synthetic Azure Flexible Server administrator', psqlArgs('synthetic_bootstrap_admin', 'scrolith_kyc_acceptance_test'), {
      input: kycBootstrapSql
    });
    const kycMembershipSummary = query(
      'verify exact PostgreSQL 17 Azure creator ADMIN-only links and the two application memberships',
      'synthetic_bootstrap_admin',
      `SELECT concat_ws('|',
        count(*)::text,
        count(*) FILTER (WHERE grantor.rolsuper
          AND member.rolname = 'synthetic_bootstrap_admin'
          AND member.rolcreaterole AND NOT member.rolsuper
          AND pg_catalog.pg_has_role(member.oid, 'azure_pg_admin', 'MEMBER')
          AND m.admin_option AND NOT m.inherit_option AND NOT m.set_option)::text,
        count(*) FILTER (WHERE
          (granted.rolname = 'scrolith_kyc_acceptance_runtime'
            AND member.rolname = 'scrolith_kyc_acceptance_runtime_login'
            AND m.inherit_option AND NOT m.set_option AND NOT m.admin_option)
          OR
          (granted.rolname = 'scrolith_kyc_acceptance_migrator'
            AND member.rolname = 'scrolith_kyc_acceptance_migrator_login'
            AND NOT m.inherit_option AND m.set_option AND NOT m.admin_option))::text,
        count(DISTINCT m.member) FILTER (WHERE grantor.rolsuper
          AND member.rolname = 'synthetic_bootstrap_admin'
          AND m.admin_option AND NOT m.inherit_option AND NOT m.set_option)::text,
        count(DISTINCT m.roleid) FILTER (WHERE grantor.rolsuper
          AND member.rolname = 'synthetic_bootstrap_admin'
          AND m.admin_option AND NOT m.inherit_option AND NOT m.set_option)::text)
      FROM pg_catalog.pg_auth_members AS m
      JOIN pg_catalog.pg_roles AS granted ON granted.oid = m.roleid
      JOIN pg_catalog.pg_roles AS member ON member.oid = m.member
      JOIN pg_catalog.pg_roles AS grantor ON grantor.oid = m.grantor
      WHERE granted.rolname IN (
        'scrolith_kyc_acceptance_runtime',
        'scrolith_kyc_acceptance_runtime_login',
        'scrolith_kyc_acceptance_migrator',
        'scrolith_kyc_acceptance_migrator_login'
      );`,
      'scrolith_kyc_acceptance_test'
    );
    assert.equal(kycMembershipSummary, '6|4|2|1|4',
      'the Azure-like CREATEROLE bootstrap must add four non-inheriting admin links and only two app memberships');
    const freshKycInspection = docker(
      'run actual KYC inspection as the candidate migrator login against a fresh pre-migration database with ON_ERROR_STOP',
      psqlArgs('scrolith_kyc_acceptance_migrator_login', 'scrolith_kyc_acceptance_test', ['-A', '-t', '-F', '|'], 'scrolith_kyc_acceptance_migrator'),
      { input: kycInspectSql }
    );
    assert.match(freshKycInspection.output, /migration_ledger\|absent\|/);
    assertKycInspectionIdentityAndTls(freshKycInspection.output, 'fresh-database inspection');
    assert.doesNotMatch(freshKycInspection.output, /ERROR:/i);

    const normalDir = await makeSqlCopy('role-sql-normal');
    const bootstrap = psqlFile('production role bootstrap as synthetic Flexible Server administrator over TLS', 'synthetic_bootstrap_admin', `${normalDir}/scrolith-production-role-bootstrap.sql`);
    assert.doesNotMatch(bootstrap.output, /no privileges could be revoked[^\n]*public|public[^\n]*no privileges could be revoked/i,
      'conditional bootstrap PUBLIC ACL cleanup should not issue a no-op revoke');
    let states = query('verify all roles start NOLOGIN', 'synthetic_bootstrap_admin', `SELECT string_agg(rolname || ':' || CASE WHEN rolcanlogin THEN 'LOGIN' ELSE 'NOLOGIN' END, ',' ORDER BY rolname) FROM pg_roles WHERE rolname IN ('scrolith_runtime','scrolith_migrator','scrolith_backup');`);
    assert.equal(states, 'scrolith_backup:NOLOGIN,scrolith_migrator:NOLOGIN,scrolith_runtime:NOLOGIN');

    psqlFile('separately enable migrator only', 'synthetic_bootstrap_admin', `${normalDir}/scrolith-production-migrator-enable.sql`);
    states = query('verify migrator LOGIN while runtime and backup stay NOLOGIN', 'synthetic_bootstrap_admin', `SELECT string_agg(rolname || ':' || CASE WHEN rolcanlogin THEN 'LOGIN' ELSE 'NOLOGIN' END, ',' ORDER BY rolname) FROM pg_roles WHERE rolname IN ('scrolith_runtime','scrolith_migrator','scrolith_backup');`);
    assert.equal(states, 'scrolith_backup:NOLOGIN,scrolith_migrator:LOGIN,scrolith_runtime:NOLOGIN');

    psqlFile('initialize default ACL policy as migrator before Prisma creates schema objects', 'scrolith_migrator', `${normalDir}/scrolith-production-migration-init.sql`, [['bootstrap_admin_role', 'synthetic_bootstrap_admin']]);

    // Prisma CLI 7.10.0's schema engine uses `sslcert` for a custom server CA;
    // the Node pg runtime path instead consumes `sslrootcert`.
    const dbUrl = makeDatabaseUrl('scrolith_migrator', 'scrolith', 'localhost', {
      sslmode: 'verify-full',
      sslaccept: 'strict',
      sslcert: trustedCaPath
    });
    const isolatedEnv = {
      PATH: process.env.PATH,
      SYSTEMROOT: process.env.SYSTEMROOT,
      WINDIR: process.env.WINDIR,
      TEMP: process.env.TEMP,
      TMP: process.env.TMP,
      USERPROFILE: process.env.USERPROFILE,
      NODE_OPTIONS: '--dns-result-order=ipv4first',
      DATABASE_URL: dbUrl,
      DOTENV_CONFIG_PATH: join(tempRoot, 'empty.env'),
      DOTENV_CONFIG_QUIET: 'true',
      NODE_ENV: 'production'
    };
    await writeFile(isolatedEnv.DOTENV_CONFIG_PATH, '', 'utf8');
    const prismaCli = resolve(backendRoot, 'node_modules', 'prisma', 'build', 'index.js');
    const migrationArgs = [prismaCli, 'migrate', 'deploy', '--schema', 'prisma/schema.prisma'];

    function runPrismaTlsFailure(label, hostname, caPath, caParameter = 'sslrootcert', expectedTlsError) {
      const parameters = {
        sslmode: 'verify-full',
        sslaccept: 'strict',
        options: '-c role=scrolith_kyc_acceptance_migrator'
      };
      if (caPath) parameters[caParameter] = caPath;
      const env = {
        ...isolatedEnv,
        DATABASE_URL: makeDatabaseUrl(
          'scrolith_kyc_acceptance_migrator_login',
          'scrolith_kyc_acceptance_test',
          hostname,
          parameters
        )
      };
      const authBefore = authenticatedConnectionCount();
      const failed = run(label, process.execPath, migrationArgs, {
        cwd: backendRoot, env, timeout: 60000, expectFailure: true
      });
      assertTlsFailureBeforeAuthentication(label, failed, authBefore);
      if (expectedTlsError) assert.match(failed.output, expectedTlsError, `${label} must fail for the intended TLS reason`);
      assertMigrationLedgerAbsent(label);
    }

    const psqlAuthBefore = authenticatedConnectionCount();
    const psqlVerified = docker('libpq accepts the matching localhost SAN and trusted test CA', [
      'exec', '-i', '-e', 'PGSSLMODE=verify-full', '-e', 'PGSSLROOTCERT=/tmp/pg-tls/root.crt',
      containerName, 'psql', '-X', '-v', 'ON_ERROR_STOP=1', '-A', '-t',
      '-h', 'localhost', '-p', '5432', '-U', 'postgres', '-d', 'scrolith_kyc_acceptance_test',
      '-c', 'SELECT current_database();'
    ]);
    assert.equal(psqlVerified.output.trim(), 'scrolith_kyc_acceptance_test');
    assert.ok(authenticatedConnectionCount() > psqlAuthBefore,
      'the PostgreSQL log counter must observe the positive libpq authentication before it is used to prove TLS failures stop earlier');

    const psqlBadHostAuthCount = authenticatedConnectionCount();
    const psqlBadHost = docker('libpq rejects a trusted CA when the connection hostname does not match the server SAN', [
      'exec', '-i', '-e', 'PGSSLMODE=verify-full', '-e', 'PGSSLROOTCERT=/tmp/pg-tls/root.crt',
      '-e', 'PGHOSTADDR=127.0.0.1',
      containerName, 'psql', '-X', '-v', 'ON_ERROR_STOP=1',
      '-h', mismatchHostname, '-p', '5432', '-U', 'postgres', '-d', 'scrolith_kyc_acceptance_test',
      '-c', 'SELECT 1;'
    ], { expectFailure: true });
    assert.match(psqlBadHost.output, /certificate|hostname|subject alternative|does not match/i);
    assert.equal(authenticatedConnectionCount(), psqlBadHostAuthCount,
      'libpq hostname rejection must occur before PostgreSQL authentication');

    const psqlBadCaAuthCount = authenticatedConnectionCount();
    const psqlBadCa = docker('libpq rejects the matching hostname when the CA is untrusted', [
      'exec', '-i', '-e', 'PGSSLMODE=verify-full', '-e', 'PGSSLROOTCERT=/tmp/pg-tls/untrusted-root.crt',
      containerName, 'psql', '-X', '-v', 'ON_ERROR_STOP=1',
      '-h', 'localhost', '-p', '5432', '-U', 'postgres', '-d', 'scrolith_kyc_acceptance_test',
      '-c', 'SELECT 1;'
    ], { expectFailure: true });
    assert.match(psqlBadCa.output, /certificate|authority|issuer|verify/i);
    assert.equal(authenticatedConnectionCount(), psqlBadCaAuthCount,
      'libpq CA rejection must occur before PostgreSQL authentication');

    const runtimeTlsEnv = {
      ...isolatedEnv,
      SCROLITH_TLS_EXPECTED_DATABASE: 'scrolith_kyc_acceptance_test'
    };
    const runtimeUrl = (hostname, caPath) => makeDatabaseUrl(
      'scrolith_kyc_acceptance_runtime_login',
      'scrolith_kyc_acceptance_test',
      hostname,
      { sslmode: 'verify-full', sslrootcert: caPath }
    );
    const runtimeAccepted = run('exact pg 8.16.3 Pool to PrismaPg 7.10.0 runtime path accepts matching hostname and trusted CA',
      process.execPath, [runtimeTlsProbe], {
        cwd: backendRoot,
        env: { ...runtimeTlsEnv, DATABASE_URL: runtimeUrl('localhost', trustedCaPath) }
      });
    assert.equal(runtimeAccepted.output.trim(), 'runtime_tls_probe=accepted');

    for (const [label, hostname, caPath] of [
      ['runtime Pool to PrismaPg rejects an unrelated CA before authentication', 'localhost', unrelatedCaPath],
      ['runtime Pool to PrismaPg rejects a DNS hostname mismatch before authentication', mismatchHostname, trustedCaPath]
    ]) {
      const authBefore = authenticatedConnectionCount();
      const rejected = run(label, process.execPath, [runtimeTlsProbe], {
        cwd: backendRoot,
        env: { ...runtimeTlsEnv, DATABASE_URL: runtimeUrl(hostname, caPath) },
        expectFailure: true
      });
      assert.match(rejected.output, /runtime_tls_probe=failed class=tls_rejected/);
      assertTlsFailureBeforeAuthentication(label, rejected, authBefore);
      assertMigrationLedgerAbsent(label);
    }

    runPrismaTlsFailure('Prisma CLI 7.10.0 rejects an unrelated CA supplied through sslcert before authentication or migration',
      'localhost', unrelatedCaPath, 'sslcert', /certificate verify failed|local issuer|unknown issuer|self.signed|certificate/i);
    runPrismaTlsFailure('Prisma CLI 7.10.0 rejects a hostname mismatch with a trusted CA before authentication or migration',
      mismatchHostname, trustedCaPath, 'sslcert', /hostname|subject alternative|does not match|altname/i);
    runPrismaTlsFailure('Prisma CLI 7.10.0 rejects a trusted custom CA supplied only as sslrootcert on a clean runner',
      'localhost', trustedCaPath, 'sslrootcert', /certificate verify failed|local issuer|unknown issuer|self.signed|certificate/i);
    runPrismaTlsFailure('Prisma CLI 7.10.0 rejects missing sslrootcert with sslaccept=strict before authentication or migration',
      'localhost', null, 'sslrootcert', /certificate verify failed|local issuer|unknown issuer|self.signed|certificate/i);
    runPrismaTlsFailure('Prisma CLI 7.10.0 rejects an unrelated sslrootcert with sslaccept=strict before authentication or migration',
      'localhost', unrelatedCaPath, 'sslrootcert', /certificate verify failed|local issuer|unknown issuer|self.signed|certificate/i);

    run('apply all Prisma migrations on fresh disposable PostgreSQL 17', process.execPath, migrationArgs, {
      cwd: backendRoot, env: isolatedEnv, timeout: 600000
    });
    let migrationCount = query('count completed migrations after first deploy', 'scrolith_migrator', `SELECT count(*)::text FROM public."_prisma_migrations" WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL;`);
    assert.equal(migrationCount, '143');
    run('replay Prisma migrate deploy and confirm it is idempotent', process.execPath, migrationArgs, {
      cwd: backendRoot, env: isolatedEnv, timeout: 600000
    });
    migrationCount = query('count completed migrations after replay', 'scrolith_migrator', `SELECT count(*)::text FROM public."_prisma_migrations" WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL;`);
    assert.equal(migrationCount, '143');

    const kycMigrationUrl = makeDatabaseUrl('scrolith_kyc_acceptance_migrator_login',
      'scrolith_kyc_acceptance_test', 'localhost', {
        sslmode: 'verify-full',
        sslaccept: 'strict',
        sslcert: trustedCaPath,
        options: '-c role=scrolith_kyc_acceptance_migrator'
      });
    const kycMigrationEnv = { ...isolatedEnv, DATABASE_URL: kycMigrationUrl };
    run('apply all Prisma migrations to the candidate inspection database as its dedicated migrator login/group', process.execPath, migrationArgs, {
      cwd: backendRoot, env: kycMigrationEnv, timeout: 600000
    });
    const candidateMigrationCount = query(
      'verify candidate migration login owns and can inspect all 143 completed migrations',
      'scrolith_kyc_acceptance_migrator_login',
      `SELECT count(*)::text FROM public."_prisma_migrations" WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL;`,
      'scrolith_kyc_acceptance_test',
      'scrolith_kyc_acceptance_migrator'
    );
    assert.equal(candidateMigrationCount, '143');

    const runtimeLedgerRead = docker(
      'confirm candidate runtime cannot read the protected migration ledger',
      psqlArgs('scrolith_kyc_acceptance_runtime_login', 'scrolith_kyc_acceptance_test', ['-A', '-t']),
      { input: `SELECT count(*) FROM public."_prisma_migrations";\n`, expectFailure: true }
    );
    assert.match(runtimeLedgerRead.output, /permission denied for table _prisma_migrations/i);

    const migratedKycInspection = docker(
      'run actual KYC inspection as the candidate migrator login against the migrated PostgreSQL 17 database with ON_ERROR_STOP',
      psqlArgs('scrolith_kyc_acceptance_migrator_login', 'scrolith_kyc_acceptance_test', ['-A', '-t', '-F', '|'], 'scrolith_kyc_acceptance_migrator'),
      { input: kycInspectSql }
    );
    assert.match(migratedKycInspection.output, /migration_ledger\|present\|143\|143\|0\|0/);
    assertKycInspectionIdentityAndTls(migratedKycInspection.output, 'migrated-database inspection');
    assert.doesNotMatch(migratedKycInspection.output, /ERROR:/i);

    docker('create a malformed ledger only in the task-owned KYC database to prove unrelated SQL errors are not hidden', psqlArgs('postgres', 'scrolith_kyc_acceptance_test'), {
      input: 'DROP TABLE public."_prisma_migrations";\nCREATE TABLE public."_prisma_migrations" (id text);\nALTER TABLE public."_prisma_migrations" OWNER TO scrolith_kyc_acceptance_migrator;\n'
    });
    const malformedKycInspection = docker(
      'confirm KYC inspection stops on a malformed present ledger under ON_ERROR_STOP',
      psqlArgs('scrolith_kyc_acceptance_migrator_login', 'scrolith_kyc_acceptance_test', ['-A', '-t', '-F', '|'], 'scrolith_kyc_acceptance_migrator'),
      { input: kycInspectSql, expectFailure: true }
    );
    assert.match(malformedKycInspection.output, /column .*finished_at.* does not exist/i);
    assert.doesNotMatch(malformedKycInspection.output, /migration_ledger\|absent\|/);
    docker('drop the task-owned KYC inspection database after fresh, migrated, and malformed-ledger checks', psqlArgs('postgres', 'postgres'), {
      input: 'DROP DATABASE scrolith_kyc_acceptance_test;\n'
    });

    const handoff = psqlFile('ownership handoff and 143-migration ledger verification', 'scrolith_migrator', `${normalDir}/scrolith-production-role-handoff.sql`, [['bootstrap_admin_role', 'synthetic_bootstrap_admin']]);
    assert.doesNotMatch(handoff.output, /no privileges could be revoked[^\n]*public|public[^\n]*no privileges could be revoked/i,
      'ownership handoff should not issue a no-op PUBLIC revoke');
    const failedFinalizerDir = await makeSqlCopy('role-sql-fail-finalizer', {
      file: 'scrolith-production-runtime-finalize.sql',
      apply: (contents) => {
        const marker = '\nDO $verify_policy$';
        assert.ok(contents.includes(marker), 'failure injection point is present in the temporary test copy');
        return contents.replace(marker, '\nSELECT 1 / 0; -- test-only failure after role grants\nDO $verify_policy$');
      }
    });
    const failedFinalizer = await run('inject temporary mid-finalizer failure after grants and verify whole-transaction rollback', 'docker', psqlArgs('scrolith_migrator', 'scrolith', [
      '-v', 'bootstrap_admin_role=synthetic_bootstrap_admin',
      '-f', `${failedFinalizerDir}/scrolith-production-runtime-finalize.sql`
    ]), { expectFailure: true });
    assert.match(failedFinalizer.output, /division by zero/i);
    states = query('verify finalizer failure leaves runtime NOLOGIN and marker pending', 'synthetic_bootstrap_admin', `SELECT (SELECT CASE WHEN rolcanlogin THEN 'LOGIN' ELSE 'NOLOGIN' END FROM pg_roles WHERE rolname='scrolith_runtime') || ':' || (SELECT finalized::text FROM public.scrolith_runtime_policy_state WHERE singleton);`);
    assert.equal(states, 'NOLOGIN:false');
    const grantAfterFailure = query('verify column grants from failed finalizer did not persist', 'synthetic_bootstrap_admin', `SELECT has_column_privilege('scrolith_runtime','public."Wallet"','balance','UPDATE')::text;`);
    assert.equal(grantAfterFailure, 'false');

    const normalFinalizer = psqlFile('retry normal finalizer; capture public ACL warning behavior', 'scrolith_migrator', `${normalDir}/scrolith-production-runtime-finalize.sql`, [['bootstrap_admin_role', 'synthetic_bootstrap_admin']]);
    assert.doesNotMatch(normalFinalizer.output, /no privileges could be revoked/i,
      'conditional ACL revokes should avoid the harmless empty-ACL NOTICE on the tested PG17 baseline');
    resultSummary.publicAclNoOpNotice = 'not observed in bootstrap, handoff, or finalizer; PUBLIC revokes are conditional on an extant ACL';
    const markerAfterFinalize = query('verify finalizer marker committed while runtime stays NOLOGIN', 'synthetic_bootstrap_admin', `SELECT (SELECT CASE WHEN rolcanlogin THEN 'LOGIN' ELSE 'NOLOGIN' END FROM pg_roles WHERE rolname='scrolith_runtime') || ':' || (SELECT finalized::text FROM public.scrolith_runtime_policy_state WHERE singleton);`);
    assert.equal(markerAfterFinalize, 'NOLOGIN:true');

    const failedEnableDir = await makeSqlCopy('role-sql-fail-enable', {
      file: 'scrolith-production-runtime-enable.sql',
      apply: (contents) => {
        const marker = '\nCOMMIT;';
        assert.ok(contents.includes(marker), 'runtime enable transaction commit marker exists in test copy');
        return contents.replace(marker, '\nSELECT 1 / 0; -- test-only failure before commit\nCOMMIT;');
      }
    });
    const failedEnable = await run('inject separate runtime-enable transaction failure and verify login changes roll back', 'docker', psqlArgs('synthetic_bootstrap_admin', 'scrolith', [
      '-f', `${failedEnableDir}/scrolith-production-runtime-enable.sql`
    ]), { expectFailure: true });
    assert.match(failedEnable.output, /division by zero/i);
    states = query('verify failed enable left migrator LOGIN and runtime NOLOGIN', 'synthetic_bootstrap_admin', `SELECT string_agg(rolname || ':' || CASE WHEN rolcanlogin THEN 'LOGIN' ELSE 'NOLOGIN' END, ',' ORDER BY rolname) FROM pg_roles WHERE rolname IN ('scrolith_runtime','scrolith_migrator','scrolith_backup');`);
    assert.equal(states, 'scrolith_backup:NOLOGIN,scrolith_migrator:LOGIN,scrolith_runtime:NOLOGIN');

    psqlFile('enable runtime only after finalized marker and all checks pass', 'synthetic_bootstrap_admin', `${normalDir}/scrolith-production-runtime-enable.sql`);
    states = query('verify final login handoff', 'synthetic_bootstrap_admin', `SELECT string_agg(rolname || ':' || CASE WHEN rolcanlogin THEN 'LOGIN' ELSE 'NOLOGIN' END, ',' ORDER BY rolname) FROM pg_roles WHERE rolname IN ('scrolith_runtime','scrolith_migrator','scrolith_backup');`);
    assert.equal(states, 'scrolith_backup:NOLOGIN,scrolith_migrator:NOLOGIN,scrolith_runtime:LOGIN');

    const privilegeCounts = query('compare effective table grants to reviewed matrix totals', 'synthetic_bootstrap_admin', `
      SELECT 'select=' || count(*) FILTER (WHERE has_table_privilege('scrolith_runtime', c.oid, 'SELECT')) ||
             ',insert=' || count(*) FILTER (WHERE has_table_privilege('scrolith_runtime', c.oid, 'INSERT')) ||
             ',delete=' || count(*) FILTER (WHERE has_table_privilege('scrolith_runtime', c.oid, 'DELETE')) ||
             ',table_update=' || count(*) FILTER (WHERE has_table_privilege('scrolith_runtime', c.oid, 'UPDATE'))
        FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
       WHERE n.nspname='public' AND c.relkind IN ('r','p','v','m','f')
         AND c.relname NOT IN ('_prisma_migrations','scrolith_runtime_policy_state');
    `);
    resultSummary.effectiveGrantCounts = privilegeCounts;
    const columnUpdateTableCount = query('count tables with explicit runtime column UPDATE grants', 'synthetic_bootstrap_admin', `
      SELECT count(DISTINCT a.attrelid)::text
        FROM pg_attribute a
        JOIN pg_class c ON c.oid=a.attrelid
        JOIN pg_namespace n ON n.oid=c.relnamespace
        CROSS JOIN LATERAL aclexplode(a.attacl) x
       WHERE n.nspname='public' AND a.attnum>0 AND NOT a.attisdropped
         AND x.grantee=(SELECT oid FROM pg_roles WHERE rolname='scrolith_runtime')
         AND x.privilege_type='UPDATE';
    `);
    assert.equal(columnUpdateTableCount, '227');
    resultSummary.columnUpdateTables = Number(columnUpdateTableCount);

    const cascadeRisks = query('inventory runtime-deletable parents with destructive FKs into protected history', 'synthetic_bootstrap_admin', `
      WITH protected(name) AS (VALUES
        ('User'),('Order'),('Wallet'),('Transaction'),('WalletFundingIntent'),('PaymentSettlement'),
        ('OrderPaymentIntent'),('OrderPaymentSettlement'),('AdPayment'),('GcoinEarningEvent'),
        ('GcoinWallet'),('GcoinTransaction'),('GcoinConversionRequest'),('WithdrawalRequest'),('Escrow'),('FxLock'),
        ('FoundingPartnerProgram'),('FoundingPartner'),('FoundingPartnerEnrollmentPayment'),
        ('FoundingPartnerProfitPeriod'),('FoundingPartnerProfitSource'),('FoundingPartnerDistributionRun'),
        ('FoundingPartnerDistribution'),('FoundingPartnerAuditLog'))
      SELECT count(*)::text
        FROM pg_constraint fk
        JOIN pg_class child ON child.oid=fk.conrelid JOIN pg_namespace child_ns ON child_ns.oid=child.relnamespace
        JOIN pg_class parent ON parent.oid=fk.confrelid JOIN pg_namespace parent_ns ON parent_ns.oid=parent.relnamespace
        JOIN protected p ON p.name=child.relname
       WHERE fk.contype='f' AND child_ns.nspname='public' AND parent_ns.nspname='public'
         AND fk.confdeltype IN ('c','n','d')
         AND has_table_privilege('scrolith_runtime',parent.oid,'DELETE');
    `);
    assert.equal(cascadeRisks, '0', 'no runtime-deletable parent may cascade or rewrite protected history');
    resultSummary.destructiveHistoryCascadeCount = Number(cascadeRisks);

    const publicGrants = query('verify no explicit PUBLIC object or column ACL remains in public schema', 'synthetic_bootstrap_admin', `
      SELECT ((
        SELECT count(*) FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
        CROSS JOIN LATERAL aclexplode(COALESCE(c.relacl, acldefault(CASE WHEN c.relkind='S' THEN 'S'::"char" ELSE 'r'::"char" END,c.relowner))) a
        LEFT JOIN pg_depend e ON e.classid='pg_class'::regclass AND e.objid=c.oid AND e.deptype='e'
        WHERE n.nspname='public' AND e.objid IS NULL AND a.grantee=0
      ) + (
        SELECT count(*) FROM pg_attribute a JOIN pg_class c ON c.oid=a.attrelid JOIN pg_namespace n ON n.oid=c.relnamespace
        CROSS JOIN LATERAL aclexplode(a.attacl) x
        WHERE n.nspname='public' AND a.attnum>0 AND NOT a.attisdropped AND x.grantee=0
      ))::text;
    `);
    assert.equal(publicGrants, '0');

    const setupSql = `
      INSERT INTO public."User" ("id","email","followOnboardingRequired","createdAt","updatedAt") VALUES
        ('role-test-user-1','role-test-1@local.invalid',true,now(),now()),
        ('role-test-user-2','role-test-2@local.invalid',false,now(),now());
      INSERT INTO public."Gig" ("id","title","slug","description","price","deliveryTime","userId","createdAt","updatedAt") VALUES
        ('role-test-linked-gig','Synthetic linked gig','role-test-linked-gig','Disposable role test gig',10,2,'role-test-user-1',now(),now()),
        ('role-test-unlinked-gig','Synthetic unlinked gig','role-test-unlinked-gig','Disposable role test gig',10,2,'role-test-user-1',now(),now());
      INSERT INTO public."Order" ("id","gigId","clientId","freelancerId","amount","createdAt","updatedAt") VALUES
        ('role-test-order-1','role-test-linked-gig','role-test-user-2','role-test-user-1',10,now(),now());
      INSERT INTO public."Wallet" ("id","userId","updatedAt") VALUES
        ('role-test-wallet-1','role-test-user-1',now());
      INSERT INTO public."Transaction" ("id","walletId","userId","type","amount","currency","createdAt","updatedAt") VALUES
        ('role-test-transaction-1','role-test-wallet-1','role-test-user-1','DEPOSIT',1,'USD',now(),now());
      INSERT INTO public."CommunityAd" ("id","creatorId","title","body","placement","createdAt","updatedAt") VALUES
        ('role-test-paid-ad','role-test-user-1','Synthetic ad','Local permission test','feed',now(),now()),
        ('role-test-unpaid-ad','role-test-user-1','Synthetic unpaid ad','Local permission test','feed',now(),now());
      INSERT INTO public."AdPayment" ("id","adId","amount","currency","status")
        VALUES ('role-test-ad-payment-1','role-test-paid-ad',12.50,'USD','completed');
      INSERT INTO public."WalletFundingIntent" ("id","userId","walletId","provider","amount","currency","status","createdAt","updatedAt")
        VALUES ('role-test-funding-intent-1','role-test-user-1','role-test-wallet-1','synthetic',5,'USD','SUCCEEDED',now(),now());
      INSERT INTO public."PaymentSettlement" ("id","provider","providerReferenceId","intentId")
        VALUES ('role-test-settlement-1','synthetic','role-test-provider-ref','role-test-funding-intent-1');
      INSERT INTO public."WithdrawalRequest" ("id","userId","amount","method","details","updatedAt")
        VALUES ('role-test-withdrawal-1','role-test-user-1',1,'synthetic','{"case":"local"}'::jsonb,now());
      INSERT INTO public."GcoinWallet" ("id","userId","recipientId","updatedAt")
        VALUES ('role-test-gcoin-wallet-1','role-test-user-2','role-test-user-2',now());
      INSERT INTO public."GcoinTransaction" ("id","userId","type","amount")
        VALUES ('role-test-gcoin-transaction-1','role-test-user-2','synthetic',1);
    `;
    psql('runtime inserts supported synthetic account and representative financial rows', 'scrolith_runtime', 'scrolith', setupSql);

    psql('runtime can execute supported balance, status, FX/provider, withdrawal-detail, Gcoin, AdPayment, language-preference, and onboarding updates', 'scrolith_runtime', 'scrolith', `
      UPDATE public."Wallet" SET "balance"="balance"+1 WHERE "id"='role-test-wallet-1';
      UPDATE public."Transaction" SET "status"='COMPLETED', "description"='synthetic status update' WHERE "id"='role-test-transaction-1';
      UPDATE public."WalletFundingIntent" SET "status"="status", "fxLockId"=NULL WHERE "id"='role-test-funding-intent-1';
      UPDATE public."WithdrawalRequest" SET "details"="details", "status"="status" WHERE "id"='role-test-withdrawal-1';
      UPDATE public."GcoinWallet" SET "balance"="balance"+1 WHERE "id"='role-test-gcoin-wallet-1';
      UPDATE public."AdPayment" SET "amount"="amount", "currency"="currency", "status"="status" WHERE "id"='role-test-ad-payment-1';
      UPDATE public."User" SET "understoodLanguages"=ARRAY['en'], "languagePreferencesConfirmed"=true, "languagePreferencesUpdatedAt"=now(), "updatedAt"=now() WHERE "id"='role-test-user-1';
      UPDATE public."User" SET "followOnboardingRequired"=false, "followOnboardingCompletedAt"=now(), "updatedAt"=now() WHERE "id"='role-test-user-1';
      UPDATE public."OrderPaymentIntent" SET "status"="status", "fxLockId"="fxLockId" WHERE false;
      UPDATE public."GcoinEarningEvent" SET "reactionActive"="reactionActive", "reversalCount"="reversalCount" WHERE false;
    `);

    const onboardingWrite = query('verify language preference and onboarding values persisted under runtime role', 'scrolith_runtime', `
      SELECT array_to_string("understoodLanguages", ',') || ':' || "languagePreferencesConfirmed"::text || ':' ||
             ("languagePreferencesUpdatedAt" IS NOT NULL)::text || ':' || "followOnboardingRequired"::text || ':' ||
             ("followOnboardingCompletedAt" IS NOT NULL)::text
        FROM public."User" WHERE "id"='role-test-user-1';
    `);
    assert.equal(onboardingWrite, 'en:true:true:false:true');
    const onboardingPrivilegeState = query('assert exact User onboarding columns and no table-wide UPDATE', 'synthetic_bootstrap_admin', `
      SELECT has_table_privilege('scrolith_runtime','public."User"','UPDATE')::text || ':' ||
             has_column_privilege('scrolith_runtime','public."User"','understoodLanguages','UPDATE')::text || ':' ||
             has_column_privilege('scrolith_runtime','public."User"','languagePreferencesConfirmed','UPDATE')::text || ':' ||
             has_column_privilege('scrolith_runtime','public."User"','languagePreferencesUpdatedAt','UPDATE')::text || ':' ||
             has_column_privilege('scrolith_runtime','public."User"','followOnboardingRequired','UPDATE')::text || ':' ||
             has_column_privilege('scrolith_runtime','public."User"','followOnboardingCompletedAt','UPDATE')::text || ':' ||
             has_column_privilege('scrolith_runtime','public."User"','updatedAt','UPDATE')::text || ':' ||
             has_column_privilege('scrolith_runtime','public."User"','twoFactorSecret','UPDATE')::text;
    `);
    assert.equal(onboardingPrivilegeState, 'false:true:true:true:true:true:true:false');

    const linkedGigDelete = expectDenied('runtime cannot delete an order-linked gig or detach order history', `DELETE FROM public."Gig" WHERE "id"='role-test-linked-gig'`, /violates foreign key constraint|still referenced/i);
    assert.match(linkedGigDelete.output, /Order_gigId_fkey/i);
    const preservedGigLink = query('verify linked order still references its original gig', 'scrolith_runtime', `SELECT "gigId" FROM public."Order" WHERE "id"='role-test-order-1';`);
    assert.equal(preservedGigLink, 'role-test-linked-gig');
    psql('runtime can hard-delete an unreferenced gig', 'scrolith_runtime', 'scrolith', `DELETE FROM public."Gig" WHERE "id"='role-test-unlinked-gig';`);

    const paidAdDelete = expectDenied('paid CommunityAd delete is stopped by restrictive AdPayment FK and does not erase history', `DELETE FROM public."CommunityAd" WHERE "id"='role-test-paid-ad'`, /violates foreign key constraint|still referenced/i);
    assert.match(paidAdDelete.output, /AdPayment/i);
    psql('runtime can delete an unpaid CommunityAd through supported cleanup path', 'scrolith_runtime', 'scrolith', `DELETE FROM public."CommunityAd" WHERE "id"='role-test-unpaid-ad';`);

    for (const [label, sql, expected] of [
      ['Wallet identity or currency update is denied', `UPDATE public."Wallet" SET "currency"="currency" WHERE false`, /permission denied/i],
      ['Transaction amount update is denied', `UPDATE public."Transaction" SET "amount"="amount" WHERE false`, /permission denied/i],
      ['Transaction currency update is denied', `UPDATE public."Transaction" SET "currency"="currency" WHERE false`, /permission denied/i],
      ['Funding intent amount update is denied', `UPDATE public."WalletFundingIntent" SET "amount"="amount" WHERE false`, /permission denied/i],
      ['Funding intent currency update is denied', `UPDATE public."WalletFundingIntent" SET "currency"="currency" WHERE false`, /permission denied/i],
      ['unapproved User security-field update is denied while narrow preference updates are allowed', `UPDATE public."User" SET "twoFactorSecret"=NULL WHERE "id"='role-test-user-1'`, /permission denied/i],
      ['Withdrawal amount update is denied', `UPDATE public."WithdrawalRequest" SET "amount"="amount" WHERE false`, /permission denied/i],
      ['Withdrawal owner update is denied', `UPDATE public."WithdrawalRequest" SET "userId"="userId" WHERE false`, /permission denied/i],
      ['Gcoin wallet owner update is denied', `UPDATE public."GcoinWallet" SET "userId"="userId" WHERE false`, /permission denied/i],
      ['AdPayment foreign-key update is denied', `UPDATE public."AdPayment" SET "adId"="adId" WHERE false`, /permission denied/i],
      ['Transaction delete is denied', `DELETE FROM public."Transaction" WHERE "id"='role-test-transaction-1'`, /permission denied/i],
      ['settlement delete is denied', `DELETE FROM public."PaymentSettlement" WHERE "id"='role-test-settlement-1'`, /permission denied/i],
      ['AdPayment delete is denied', `DELETE FROM public."AdPayment" WHERE "id"='role-test-ad-payment-1'`, /permission denied/i],
      ['OrderPaymentIntent delete is denied', `DELETE FROM public."OrderPaymentIntent" WHERE false`, /permission denied/i],
      ['Gcoin transaction delete is denied', `DELETE FROM public."GcoinTransaction" WHERE "id"='role-test-gcoin-transaction-1'`, /permission denied/i],
      ['Gcoin wallet delete is denied', `DELETE FROM public."GcoinWallet" WHERE "id"='role-test-gcoin-wallet-1'`, /permission denied/i],
      ['user parent delete is denied before any account cascade', `DELETE FROM public."User" WHERE "id"='role-test-user-1'`, /permission denied/i],
      ['wallet delete is denied', `DELETE FROM public."Wallet" WHERE "id"='role-test-wallet-1'`, /permission denied/i],
      ['financial table truncate is denied', `TRUNCATE public."Wallet"`, /permission denied/i],
      ['runtime cannot write Prisma migration history', `UPDATE public."_prisma_migrations" SET migration_name=migration_name WHERE false`, /permission denied/i],
      ['runtime cannot create schema objects', `CREATE TABLE public.role_test_forbidden (id integer)`, /permission denied/i],
      ['runtime cannot become the migrator', `SET ROLE scrolith_migrator`, /permission denied|cannot set role/i]
    ]) expectDenied(label, sql, expected);

    psql('clone the finalized schema to a test-named database for actual authenticated HTTP regression', 'synthetic_bootstrap_admin', 'postgres', `
      CREATE DATABASE scrolith_role_e2e TEMPLATE scrolith OWNER synthetic_bootstrap_admin;
    `);
    const httpEnv = {
      ...isolatedEnv,
      DATABASE_URL: `postgresql://scrolith_runtime@127.0.0.1:${hostPort}/scrolith_role_e2e?sslmode=disable`,
      NODE_ENV: 'test',
      APP_RUNTIME: 'test',
      SCROLITH_ROLE_HTTP_TEST_APPROVED: 'true',
      TEST_DB_PORT: String(hostPort),
      TEST_DB_PROJECT: 'local-only',
      TEST_DB_NAME: 'scrolith_role_e2e',
      REDIS_TEST_MODE: 'local',
      REDIS_RATE_LIMIT_FAIL_CLOSED: 'true',
      ALLOW_DEV_AUTH_BYPASS: 'false',
      ALLOW_DEV_ADMIN_BYPASS: 'false',
      DISABLE_BACKGROUND_WORKERS: 'true',
      SCROLITH_MONEY_MOVEMENT_ENABLED: 'false',
      EXTERNAL_PLATFORM_API_ENABLED: 'false',
      SCROLITHA_PROVIDER: 'disabled',
      UPLOAD_DRIVER: 'local',
      JWT_SECRET: randomBytes(48).toString('base64url'),
      STRIPE_WEBHOOK_SECRET: `whsec_local_synthetic_${randomBytes(32).toString('base64url')}`
    };
    const profileRuntimeRun = run('authenticated language-preference save, onboarding completion, reload, and denied-column HTTP regression on disposable cloned PG17 under scrolith_runtime', process.execPath, [
      resolve(backendRoot, 'node_modules', 'jest', 'bin', 'jest.js'),
      '--config', 'jest.config.cjs', '--runInBand', '--runTestsByPath',
      'src/__tests__/profile.runtime-role.integration.test.ts', '--testTimeout=60000'
    ], { cwd: backendRoot, env: httpEnv, timeout: 180000 });
    const profileRuntimeCounts = parseJestSummary(profileRuntimeRun.output, 'guarded Profile runtime-role HTTP suite');
    assert.equal(profileRuntimeCounts.testCount, 2, 'both guarded Profile runtime-role HTTP cases must execute');
    assert.equal(profileRuntimeCounts.passed, 2, 'both guarded Profile runtime-role HTTP cases must pass');
    resultSummary.guardedHttpSuites ??= {};
    resultSummary.guardedHttpSuites.profileRuntimeRole = profileRuntimeCounts;

    const financialHistoryRun = run('authenticated financial-history HTTP regressions on disposable cloned PG17 under scrolith_runtime', process.execPath, [
      resolve(backendRoot, 'node_modules', 'jest', 'bin', 'jest.js'),
      '--config', 'jest.config.cjs', '--runInBand', '--runTestsByPath',
      'src/__tests__/community.financial-history.runtime.integration.test.ts', '--testTimeout=180000'
    ], { cwd: backendRoot, env: httpEnv, timeout: 360000 });
    const financialHistoryCounts = parseJestSummary(financialHistoryRun.output, 'guarded financial-history HTTP suite');
    assert.equal(financialHistoryCounts.passed, 9, 'all nine guarded financial-history HTTP cases must pass');
    assert.equal(financialHistoryCounts.testCount, 9, 'all nine guarded financial-history cases must be reported');
    resultSummary.guardedHttpSuites.financialHistory = financialHistoryCounts;

    const finalMigrationState = query('record exact migration count, marker state, and effective roles', 'synthetic_bootstrap_admin', `
      SELECT (SELECT count(*)::text FROM public."_prisma_migrations" WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL) || ':' ||
             (SELECT finalized::text FROM public.scrolith_runtime_policy_state WHERE singleton) || ':' ||
             (SELECT string_agg(rolname || '=' || CASE WHEN rolcanlogin THEN 'LOGIN' ELSE 'NOLOGIN' END, ',' ORDER BY rolname)
                FROM pg_roles WHERE rolname IN ('scrolith_runtime','scrolith_migrator','scrolith_backup'));
    `);
    assert.equal(finalMigrationState, '143:true:scrolith_backup=NOLOGIN,scrolith_migrator=NOLOGIN,scrolith_runtime=LOGIN');
    resultSummary.finalState = finalMigrationState;
    resultSummary.runtimeOperations = 'synthetic inserts, guarded financial-history HTTP cases, Profile language preference and follow-onboarding updates/reloads, exact User allowlist, forbidden security-column update, financial field denial, direct and cascading-delete protection including restrictive Order-to-Gig retention, DDL/ledger denial passed';

    psql('temporarily enable migrator only inside disposable existing-database permission test', 'synthetic_bootstrap_admin', 'scrolith', 'ALTER ROLE scrolith_migrator LOGIN;');

    const profileUpdateStateSql = `
      SELECT COALESCE(array_to_string(ARRAY(
        SELECT attribute.attname::text
          FROM pg_attribute attribute
         WHERE attribute.attrelid='public."Profile"'::regclass
           AND attribute.attnum > 0 AND NOT attribute.attisdropped
           AND has_column_privilege('scrolith_runtime','public."Profile"',attribute.attname,'UPDATE')
         ORDER BY attribute.attname
      ), ','), '');
    `;
    const profileTableAclStateSql = `
      SELECT has_table_privilege('scrolith_runtime','public."Profile"','UPDATE')::text || ':' ||
             has_table_privilege('scrolith_runtime','public."Profile"','DELETE')::text || ':' ||
             has_table_privilege('scrolith_runtime','public."Profile"','TRUNCATE')::text || ':' ||
             has_column_privilege('scrolith_runtime','public."Profile"','updatedAt','UPDATE')::text;
    `;
    const profileAclFingerprintSql = `
      SELECT md5(
        COALESCE((
          SELECT string_agg(acl.grantee::text || ':' || acl.grantor::text || ':' ||
                   acl.privilege_type || ':' || acl.is_grantable::text, '|'
                   ORDER BY acl.grantee, acl.grantor, acl.privilege_type, acl.is_grantable)
            FROM pg_class obj
            CROSS JOIN LATERAL aclexplode(COALESCE(
              obj.relacl,
              CASE WHEN obj.relkind='S' THEN acldefault('S', obj.relowner)
                   ELSE acldefault('r', obj.relowner) END
            )) acl
           WHERE obj.oid='public."Profile"'::regclass
        ), '') || '/' || COALESCE((
          SELECT string_agg(att.attnum::text || ':' || att.attname::text || ':' ||
                   acl.grantee::text || ':' || acl.grantor::text || ':' ||
                   acl.privilege_type || ':' || acl.is_grantable::text, '|'
                   ORDER BY att.attnum, acl.grantee, acl.grantor, acl.privilege_type, acl.is_grantable)
            FROM pg_attribute att
            CROSS JOIN LATERAL aclexplode(
              CASE WHEN COALESCE(cardinality(att.attacl), 0) > 0 THEN att.attacl END
            ) acl
           WHERE att.attrelid='public."Profile"'::regclass
             AND att.attnum > 0 AND NOT att.attisdropped
        ), '')
      );
    `;
    const profilePreservedAclFingerprintSql = `
      SELECT md5(
        COALESCE((
          SELECT string_agg(ns.nspname || ':' || COALESCE(ns.nspacl::text, '<null>'), '|'
                   ORDER BY ns.nspname)
            FROM pg_namespace ns
           WHERE ns.nspname='public'
        ), '') || '/' || COALESCE((
          SELECT string_agg(obj.relname || ':' || acl.grantee::text || ':' || acl.grantor::text || ':' ||
                   acl.privilege_type || ':' || acl.is_grantable::text, '|'
                   ORDER BY obj.relname, acl.grantee, acl.grantor, acl.privilege_type, acl.is_grantable)
            FROM pg_class obj
            JOIN pg_namespace ns ON ns.oid=obj.relnamespace
            CROSS JOIN LATERAL aclexplode(COALESCE(
              obj.relacl,
              CASE WHEN obj.relkind='S' THEN acldefault('S', obj.relowner)
                   ELSE acldefault('r', obj.relowner) END
            )) acl
           WHERE ns.nspname='public' AND obj.relname <> 'Profile'
        ), '') || '/' || COALESCE((
          SELECT string_agg(obj.relname || '.' || att.attname || ':' || acl.grantee::text || ':' ||
                   acl.grantor::text || ':' || acl.privilege_type || ':' || acl.is_grantable::text,
                   '|' ORDER BY obj.relname, att.attnum, acl.grantee, acl.grantor, acl.privilege_type, acl.is_grantable)
            FROM pg_class obj
            JOIN pg_namespace ns ON ns.oid=obj.relnamespace
            JOIN pg_attribute att ON att.attrelid=obj.oid
            CROSS JOIN LATERAL aclexplode(
              CASE WHEN COALESCE(cardinality(att.attacl), 0) > 0 THEN att.attacl END
            ) acl
           WHERE ns.nspname='public'
             AND att.attnum > 0 AND NOT att.attisdropped
             AND NOT (obj.relname='Profile' AND att.attname::text = ANY(${profileRollbackArray}))
        ), '')
      );
    `;
    const initialProfileUpdateColumns = query('verify Profile has the complete reviewed pre-rollback UPDATE allowlist', 'synthetic_bootstrap_admin', profileUpdateStateSql);
    assert.equal(initialProfileUpdateColumns, [...profileGrantedColumns].sort().join(','));
    const initialProfileTableState = query('verify Profile table-level UPDATE/DELETE/TRUNCATE are denied and updatedAt remains allowed before rollback', 'synthetic_bootstrap_admin', profileTableAclStateSql);
    assert.equal(initialProfileTableState, 'false:false:false:true');
    const initialProfileAcl = query('capture canonical disposable Profile ACL before rollback', 'synthetic_bootstrap_admin', profileAclFingerprintSql);
    const preservedAclBeforeProfileRollback = query('capture User and all non-target Profile/public ACLs before rollback', 'synthetic_bootstrap_admin', profilePreservedAclFingerprintSql);

    const wrongProfileRelease = sourceSha === 'f'.repeat(40) ? 'e'.repeat(40) : 'f'.repeat(40);
    const wrongMarkerRollback = docker('reject Profile rollback with release SHA different from the finalized marker', psqlArgs('scrolith_migrator', 'scrolith', [
      '-v', `expected_source_commit=${wrongProfileRelease}`,
      '-f', `${normalDir}/scrolith-production-profile-update-rollback.sql`
    ]), { expectFailure: true });
    assert.match(wrongMarkerRollback.output, /Profile rollback requires the finalized policy created by the declared release/);
    assert.equal(query('verify mismatched Profile marker rejection made no Profile ACL changes', 'synthetic_bootstrap_admin', profileAclFingerprintSql), initialProfileAcl);
    assert.equal(query('verify mismatched Profile marker rejection preserved all unrelated privileges', 'synthetic_bootstrap_admin', profilePreservedAclFingerprintSql), preservedAclBeforeProfileRollback);

    psql('inject an unexpected Profile table-wide UPDATE grant into the disposable database', 'scrolith_migrator', 'scrolith', `
      GRANT UPDATE ON TABLE public."Profile" TO scrolith_runtime;
    `);
    const unexpectedTableGrantAcl = query('capture unexpected Profile table-wide ACL before rejected rollback', 'synthetic_bootstrap_admin', profileAclFingerprintSql);
    const preservedAclDuringUnexpectedTableGrant = query('capture unrelated raw ACL state while the synthetic table grant is present', 'synthetic_bootstrap_admin', profilePreservedAclFingerprintSql);
    const unexpectedTableGrantRollback = docker('reject Profile rollback when table-wide UPDATE remains after its column revokes', psqlArgs('scrolith_migrator', 'scrolith', [
      '-f', `${normalDir}/scrolith-production-profile-update-rollback.sql`
    ]), { expectFailure: true });
    assert.match(unexpectedTableGrantRollback.output, /Profile rollback did not restore the prior narrowly scoped UPDATE state/);
    assert.equal(query('verify failed table-wide ACL rollback made no partial Profile ACL changes', 'synthetic_bootstrap_admin', profileAclFingerprintSql), unexpectedTableGrantAcl);
    assert.equal(query('verify failed table-wide ACL rollback preserved User and unrelated ACLs', 'synthetic_bootstrap_admin', profilePreservedAclFingerprintSql), preservedAclDuringUnexpectedTableGrant);
    psql('remove only the injected table-wide Profile UPDATE grant from the disposable database', 'scrolith_migrator', 'scrolith', `
      REVOKE UPDATE ON TABLE public."Profile" FROM scrolith_runtime;
    `);
    psql('restore only the reviewed Profile column allowlist after disposable grant cleanup', 'scrolith_migrator', 'scrolith', `
      GRANT UPDATE (${profileIdentifierList}) ON TABLE public."Profile" TO scrolith_runtime;
    `);
    assert.equal(query('verify table-wide Profile grant cleanup restored the exact UPDATE-column allowlist', 'synthetic_bootstrap_admin', profileUpdateStateSql), [...profileGrantedColumns].sort().join(','));
    assert.equal(query('verify table-wide Profile grant cleanup restored denied table privileges and retained updatedAt', 'synthetic_bootstrap_admin', profileTableAclStateSql), 'false:false:false:true');
    assert.equal(query('verify table-wide Profile grant cleanup preserved User and non-target ACLs', 'synthetic_bootstrap_admin', profilePreservedAclFingerprintSql), preservedAclBeforeProfileRollback);

    psql('inject a partial unexpected PUBLIC Profile UPDATE grant on the rollback assertion column', 'scrolith_migrator', 'scrolith', `
      GRANT UPDATE ("${rollbackAssertionColumn}") ON TABLE public."Profile" TO PUBLIC;
    `);
    const partialPublicProfileAcl = query('capture partial unexpected PUBLIC Profile ACL before rejected rollback', 'synthetic_bootstrap_admin', profileAclFingerprintSql);
    const partialAclRollback = docker('reject Profile rollback when an unexpected partial PUBLIC column grant would survive', psqlArgs('scrolith_migrator', 'scrolith', [
      '-f', `${normalDir}/scrolith-production-profile-update-rollback.sql`
    ]), { expectFailure: true });
    assert.match(partialAclRollback.output, /Profile rollback did not restore the prior narrowly scoped UPDATE state/);
    assert.equal(query('verify rejected partial-ACL rollback made no partial Profile ACL changes', 'synthetic_bootstrap_admin', profileAclFingerprintSql), partialPublicProfileAcl);
    assert.equal(query('verify rejected partial-ACL rollback preserved User and all unrelated ACLs', 'synthetic_bootstrap_admin', profilePreservedAclFingerprintSql), preservedAclBeforeProfileRollback);
    psql('remove only the injected PUBLIC Profile column grant from the disposable database', 'scrolith_migrator', 'scrolith', `
      REVOKE UPDATE ("${rollbackAssertionColumn}") ON TABLE public."Profile" FROM PUBLIC;
    `);
    assert.equal(query('verify partial PUBLIC grant cleanup restored the exact Profile UPDATE-column allowlist', 'synthetic_bootstrap_admin', profileUpdateStateSql), [...profileGrantedColumns].sort().join(','));
    assert.equal(query('verify partial PUBLIC grant cleanup restored denied table privileges and retained updatedAt', 'synthetic_bootstrap_admin', profileTableAclStateSql), 'false:false:false:true');
    assert.equal(query('verify partial PUBLIC grant cleanup preserved User and non-target ACLs', 'synthetic_bootstrap_admin', profilePreservedAclFingerprintSql), preservedAclBeforeProfileRollback);

    psqlFile('execute the actual guarded Profile rollback on disposable PostgreSQL 17', 'scrolith_migrator', `${normalDir}/scrolith-production-profile-update-rollback.sql`, [
      ['expected_source_commit', sourceSha]
    ]);
    const rolledBackProfileColumns = query('verify Profile rollback revoked exactly its SQL-derived UPDATE columns', 'synthetic_bootstrap_admin', profileUpdateStateSql);
    assert.equal(rolledBackProfileColumns, 'updatedAt');
    assert.equal(query('verify Profile table-level UPDATE/DELETE/TRUNCATE remain denied and updatedAt remains allowed', 'synthetic_bootstrap_admin', profileTableAclStateSql), 'false:false:false:true');
    assert.equal(query('verify successful Profile rollback preserves User and all non-target public ACLs', 'synthetic_bootstrap_admin', profilePreservedAclFingerprintSql), preservedAclBeforeProfileRollback);

    psql('restore only the existing Profile column allowlist in the disposable database for subsequent role tests', 'scrolith_migrator', 'scrolith', `
      GRANT UPDATE (${profileIdentifierList}) ON TABLE public."Profile" TO scrolith_runtime;
    `);
    assert.equal(query('verify Profile ACL was restored exactly after the disposable rollback test', 'synthetic_bootstrap_admin', profileUpdateStateSql), [...profileGrantedColumns].sort().join(','));
    assert.equal(query('verify Profile ACL state was restored exactly after the disposable rollback test', 'synthetic_bootstrap_admin', profileAclFingerprintSql), initialProfileAcl);
    resultSummary.profileRollback = 'the SQL-derived Profile allowlist was granted; wrong marker SHA, table-wide UPDATE, and an unexpected partial PUBLIC column grant were rejected with ACL transaction rollback; the actual guarded rollback revoked only the grant inventory minus updatedAt; User, updatedAt, and other public ACLs were unchanged; disposable Profile grants were restored';

    const repeatedFinalizer = docker('confirm first-launch full finalizer rejects an already initialized active database', psqlArgs('scrolith_migrator', 'scrolith', [
      '-v', 'bootstrap_admin_role=synthetic_bootstrap_admin',
      '-f', `${normalDir}/scrolith-production-runtime-finalize.sql`
    ]), { expectFailure: true });
    assert.match(repeatedFinalizer.output, /runtime remains NOLOGIN/);

    psql('simulate recorded existing-database ACL state by removing only the three missing language columns', 'scrolith_migrator', 'scrolith', `
      REVOKE UPDATE ("languagePreferencesConfirmed", "languagePreferencesUpdatedAt", "understoodLanguages")
        ON TABLE public."User" FROM scrolith_runtime;
    `);
    const baselineUserState = query('verify disposable existing state has only the three missing User UPDATE columns', 'synthetic_bootstrap_admin', `
      SELECT has_table_privilege('scrolith_runtime','public."User"','UPDATE')::text || ':' ||
             has_column_privilege('scrolith_runtime','public."User"','languagePreferencesConfirmed','UPDATE')::text || ':' ||
             has_column_privilege('scrolith_runtime','public."User"','languagePreferencesUpdatedAt','UPDATE')::text || ':' ||
             has_column_privilege('scrolith_runtime','public."User"','understoodLanguages','UPDATE')::text || ':' ||
             has_column_privilege('scrolith_runtime','public."User"','followOnboardingRequired','UPDATE')::text || ':' ||
             has_column_privilege('scrolith_runtime','public."User"','followOnboardingCompletedAt','UPDATE')::text || ':' ||
             has_column_privilege('scrolith_runtime','public."User"','updatedAt','UPDATE')::text || ':' ||
             has_table_privilege('scrolith_runtime','public."User"','DELETE')::text || ':' ||
             has_table_privilege('scrolith_runtime','public."User"','TRUNCATE')::text;
    `);
    assert.equal(baselineUserState, 'false:false:false:false:true:true:true:false:false');

    const effectiveAclFingerprintSql = `
      SELECT md5(
        COALESCE((
          SELECT string_agg(c.relname || ':' || p.privilege || ':' ||
                   has_table_privilege('scrolith_runtime', c.oid, p.privilege)::text,
                   '|' ORDER BY c.relname, p.privilege)
            FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
            CROSS JOIN unnest(ARRAY['SELECT','INSERT','UPDATE','DELETE','TRUNCATE','REFERENCES','TRIGGER']) p(privilege)
           WHERE n.nspname='public' AND c.relkind IN ('r','p','v','m','f')
        ), '') || '/' || COALESCE((
          SELECT string_agg(c.relname || '.' || a.attname || ':' || p.privilege || ':' ||
                   has_column_privilege('scrolith_runtime', c.oid, a.attnum, p.privilege)::text,
                   '|' ORDER BY c.relname, a.attnum, p.privilege)
            FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
            JOIN pg_attribute a ON a.attrelid=c.oid
            CROSS JOIN unnest(ARRAY['SELECT','INSERT','UPDATE','REFERENCES']) p(privilege)
           WHERE n.nspname='public' AND c.relkind IN ('r','p','v','m','f')
             AND a.attnum > 0 AND NOT a.attisdropped
             AND NOT (c.relname='User' AND a.attname = ANY(ARRAY[
               'languagePreferencesConfirmed','languagePreferencesUpdatedAt','understoodLanguages'
             ]))
        ), '')
      );
    `;
    const aclFingerprintBefore = query('capture effective public-schema privileges before the incremental procedure', 'synthetic_bootstrap_admin', effectiveAclFingerprintSql);

    const readOnlyInspection = docker('run prepared read-only existing-database role, marker, ownership, and ACL inspection on disposable PG17', psqlArgs('synthetic_bootstrap_admin', 'scrolith', [
      '-A', '-t', '-f', `${normalDir}/scrolith-production-user-language-preferences-inspect.sql`
    ]));
    assert.match(readOnlyInspection.output, /Connection and target facts/);
    assert.ok(readOnlyInspection.output.includes(sourceSha));
    assert.match(readOnlyInspection.output, /143/);
    assert.match(readOnlyInspection.output, /understoodLanguages/);
    assert.equal(query('verify read-only inspection did not change effective runtime ACLs', 'synthetic_bootstrap_admin', effectiveAclFingerprintSql), aclFingerprintBefore);
    const wrongMarkerApply = docker('reject incremental grant when the declared existing policy marker SHA is wrong', psqlArgs('scrolith_migrator', 'scrolith', [
      '-v', `expected_source_commit=${incrementalReleaseSha}`,
      '-v', `expected_policy_source_commit=${'0'.repeat(40)}`,
      '-f', `${normalDir}/scrolith-production-user-language-preferences-apply.sql`
    ]), { expectFailure: true });
    assert.match(wrongMarkerApply.output, /existing finalized policy marker does not match/);
    psql('create a test-only PUBLIC ACL drift to verify fail-closed handling', 'scrolith_migrator', 'scrolith',
      'GRANT SELECT ON TABLE public."User" TO PUBLIC;');
    const publicAclApply = docker('reject an existing database with PUBLIC privileges on User', psqlArgs('scrolith_migrator', 'scrolith', [
      '-v', 'expected_source_commit=' + incrementalReleaseSha,
      '-v', 'expected_policy_source_commit=' + sourceSha,
      '-f', normalDir + '/scrolith-production-user-language-preferences-apply.sql'
    ]), { expectFailure: true });
    assert.match(publicAclApply.output, /PUBLIC retains unexpected User table or column privileges/);
    assert.equal(query('verify PUBLIC ACL rejection changed no target User updates', 'synthetic_bootstrap_admin',
      "SELECT has_column_privilege('scrolith_runtime','public.\"User\"','languagePreferencesConfirmed','UPDATE')::text || ':' || " +
      "has_column_privilege('scrolith_runtime','public.\"User\"','languagePreferencesUpdatedAt','UPDATE')::text || ':' || " +
      "has_column_privilege('scrolith_runtime','public.\"User\"','understoodLanguages','UPDATE')::text;"), 'false:false:false');
    psql('remove only the synthetic PUBLIC ACL drift after its rejection test', 'scrolith_migrator', 'scrolith',
      'REVOKE SELECT ON TABLE public."User" FROM PUBLIC;');
    assert.equal(query('verify baseline effective ACL restored after PUBLIC drift test', 'synthetic_bootstrap_admin', effectiveAclFingerprintSql), aclFingerprintBefore);
    assert.equal(query('verify wrong marker attempt changed no User privileges', 'synthetic_bootstrap_admin', `
      SELECT has_column_privilege('scrolith_runtime','public."User"','languagePreferencesConfirmed','UPDATE')::text || ':' ||
             has_column_privilege('scrolith_runtime','public."User"','languagePreferencesUpdatedAt','UPDATE')::text || ':' ||
             has_column_privilege('scrolith_runtime','public."User"','understoodLanguages','UPDATE')::text;
    `), 'false:false:false');

    psql('create a partial target-column state to verify fail-closed handling', 'scrolith_migrator', 'scrolith', `
      GRANT UPDATE ("languagePreferencesConfirmed")
        ON TABLE public."User" TO scrolith_runtime;
    `);
    const partialGrantApply = docker('reject an existing database with a partial language-column grant', psqlArgs('scrolith_migrator', 'scrolith', [
      '-v', `expected_source_commit=${incrementalReleaseSha}`,
      '-v', `expected_policy_source_commit=${sourceSha}`,
      '-f', `${normalDir}/scrolith-production-user-language-preferences-apply.sql`
    ]), { expectFailure: true });
    assert.match(partialGrantApply.output, /language-preference UPDATE columns are partially granted/);
    assert.equal(query('verify partial-grant guard leaves the original partial ACL unchanged', 'synthetic_bootstrap_admin', `
      SELECT has_column_privilege('scrolith_runtime','public."User"','languagePreferencesConfirmed','UPDATE')::text || ':' ||
             has_column_privilege('scrolith_runtime','public."User"','languagePreferencesUpdatedAt','UPDATE')::text || ':' ||
             has_column_privilege('scrolith_runtime','public."User"','understoodLanguages','UPDATE')::text;
    `), 'true:false:false');
    assert.equal(query('verify partial-grant guard preserves all non-target public ACLs', 'synthetic_bootstrap_admin', effectiveAclFingerprintSql), aclFingerprintBefore);
    psql('restore the synthetic pre-procedure ACL after partial-state assertion', 'scrolith_migrator', 'scrolith', `
      REVOKE UPDATE ("languagePreferencesConfirmed")
        ON TABLE public."User" FROM scrolith_runtime;
    `);
    assert.equal(query('verify partial-state setup was fully rolled back to the baseline ACL', 'synthetic_bootstrap_admin', `
      SELECT has_column_privilege('scrolith_runtime','public."User"','languagePreferencesConfirmed','UPDATE')::text || ':' ||
             has_column_privilege('scrolith_runtime','public."User"','languagePreferencesUpdatedAt','UPDATE')::text || ':' ||
             has_column_privilege('scrolith_runtime','public."User"','understoodLanguages','UPDATE')::text;
    `), 'false:false:false');

    psqlFile('apply guarded three-column permission increment to a disposable initialized PostgreSQL 17 state', 'scrolith_migrator', `${normalDir}/scrolith-production-user-language-preferences-apply.sql`, [
      ['expected_source_commit', incrementalReleaseSha],
      ['expected_policy_source_commit', sourceSha]
    ]);
    const appliedState = query('assert incremental grant preserves exact User allowlist and active role state', 'synthetic_bootstrap_admin', `
      SELECT has_table_privilege('scrolith_runtime','public."User"','UPDATE')::text || ':' ||
             has_column_privilege('scrolith_runtime','public."User"','languagePreferencesConfirmed','UPDATE')::text || ':' ||
             has_column_privilege('scrolith_runtime','public."User"','languagePreferencesUpdatedAt','UPDATE')::text || ':' ||
             has_column_privilege('scrolith_runtime','public."User"','understoodLanguages','UPDATE')::text || ':' ||
             has_column_privilege('scrolith_runtime','public."User"','followOnboardingRequired','UPDATE')::text || ':' ||
             has_column_privilege('scrolith_runtime','public."User"','followOnboardingCompletedAt','UPDATE')::text || ':' ||
             has_column_privilege('scrolith_runtime','public."User"','updatedAt','UPDATE')::text || ':' ||
             has_table_privilege('scrolith_runtime','public."User"','DELETE')::text || ':' ||
             has_table_privilege('scrolith_runtime','public."User"','TRUNCATE')::text || ':' ||
             (SELECT string_agg(rolname || '=' || CASE WHEN rolcanlogin THEN 'LOGIN' ELSE 'NOLOGIN' END, ',' ORDER BY rolname)
                FROM pg_roles WHERE rolname IN ('scrolith_runtime','scrolith_migrator','scrolith_backup'));
    `);
    assert.equal(appliedState, 'false:true:true:true:true:true:true:false:false:scrolith_backup=NOLOGIN,scrolith_migrator=LOGIN,scrolith_runtime=LOGIN');
    assert.equal(query('verify existing effective privileges outside the three approved columns were preserved', 'synthetic_bootstrap_admin', effectiveAclFingerprintSql), aclFingerprintBefore);

    psqlFile('retry incremental grant idempotently on the same initialized state', 'scrolith_migrator', `${normalDir}/scrolith-production-user-language-preferences-apply.sql`, [
      ['expected_source_commit', incrementalReleaseSha],
      ['expected_policy_source_commit', sourceSha]
    ]);
    assert.equal(query('verify idempotent retry preserves the applied ACL', 'synthetic_bootstrap_admin', `
      SELECT has_column_privilege('scrolith_runtime','public."User"','languagePreferencesConfirmed','UPDATE')::text || ':' ||
             has_column_privilege('scrolith_runtime','public."User"','languagePreferencesUpdatedAt','UPDATE')::text || ':' ||
             has_column_privilege('scrolith_runtime','public."User"','understoodLanguages','UPDATE')::text;
    `), 'true:true:true');

    psqlFile('execute focused existing-database rollback on disposable PostgreSQL 17', 'scrolith_migrator', `${normalDir}/scrolith-production-user-language-preferences-rollback.sql`, [
      ['expected_source_commit', incrementalReleaseSha],
      ['expected_policy_source_commit', sourceSha]
    ]);
    const rollbackState = query('verify focused rollback removes only the three increment columns', 'synthetic_bootstrap_admin', `
      SELECT has_table_privilege('scrolith_runtime','public."User"','UPDATE')::text || ':' ||
             has_column_privilege('scrolith_runtime','public."User"','understoodLanguages','UPDATE')::text || ':' ||
             has_column_privilege('scrolith_runtime','public."User"','languagePreferencesConfirmed','UPDATE')::text || ':' ||
             has_column_privilege('scrolith_runtime','public."User"','languagePreferencesUpdatedAt','UPDATE')::text || ':' ||
             has_column_privilege('scrolith_runtime','public."User"','followOnboardingRequired','UPDATE')::text || ':' ||
             has_column_privilege('scrolith_runtime','public."User"','followOnboardingCompletedAt','UPDATE')::text || ':' ||
             has_column_privilege('scrolith_runtime','public."User"','updatedAt','UPDATE')::text || ':' ||
             has_table_privilege('scrolith_runtime','public."User"','DELETE')::text || ':' ||
             has_table_privilege('scrolith_runtime','public."User"','TRUNCATE')::text;
    `);
    assert.equal(rollbackState, 'false:false:false:false:true:true:true:false:false');
    assert.equal(query('verify focused rollback preserves every other effective public-schema privilege', 'synthetic_bootstrap_admin', effectiveAclFingerprintSql), aclFingerprintBefore);
    resultSummary.rollbackState = rollbackState;
    resultSummary.rollbackOperations = 'existing-state marker mismatch rejected without ACL changes; exact three-column grant applied and safely retried; focused rollback removed only the three added columns, preserving onboarding, updatedAt, all other effective public-schema privileges, runtime login, and migration ownership';

    psqlFile('restore the tested incremental grant as the final disposable candidate state', 'scrolith_migrator', `${normalDir}/scrolith-production-user-language-preferences-apply.sql`, [
      ['expected_source_commit', incrementalReleaseSha],
      ['expected_policy_source_commit', sourceSha]
    ]);
    psql('set migrator NOLOGIN before disposable temporary-session test', 'synthetic_bootstrap_admin', 'scrolith', 'ALTER ROLE scrolith_migrator NOLOGIN;');
    assert.equal(query('verify session test starts from the expected NOLOGIN baseline', 'synthetic_bootstrap_admin', `SELECT rolcanlogin::text FROM pg_roles WHERE rolname='scrolith_migrator';`), 'false');
    psqlFile('open a temporary direct migrator login with the guarded admin session script', 'synthetic_bootstrap_admin', `${normalDir}/scrolith-production-migrator-session-open.sql`, [
      ['expected_policy_source_commit', sourceSha]
    ]);
    assert.equal(query('verify only the migrator login flag changed after open', 'synthetic_bootstrap_admin', `
      SELECT string_agg(rolname || '=' || CASE WHEN rolcanlogin THEN 'LOGIN' ELSE 'NOLOGIN' END, ',' ORDER BY rolname)
        FROM pg_roles WHERE rolname IN ('scrolith_runtime','scrolith_migrator','scrolith_backup');
    `), 'scrolith_backup=NOLOGIN,scrolith_migrator=LOGIN,scrolith_runtime=LOGIN');
    const duplicateOpen = docker('reject opening a second temporary migrator login window', psqlArgs('synthetic_bootstrap_admin', 'scrolith', [
      '-v', `expected_policy_source_commit=${sourceSha}`,
      '-f', `${normalDir}/scrolith-production-migrator-session-open.sql`
    ]), { expectFailure: true });
    assert.match(duplicateOpen.output, /migrator role state differs from the expected NOLOGIN baseline/);
    assert.equal(query('verify rejected duplicate open keeps the existing LOGIN state unchanged', 'synthetic_bootstrap_admin', `SELECT rolcanlogin::text FROM pg_roles WHERE rolname='scrolith_migrator';`), 'true');
    psqlFile('restore migrator NOLOGIN and verify zero sessions with the guarded close script', 'synthetic_bootstrap_admin', `${normalDir}/scrolith-production-migrator-session-close.sql`, [
      ['expected_policy_source_commit', sourceSha]
    ]);
    assert.equal(query('verify the close script restored migrator NOLOGIN', 'synthetic_bootstrap_admin', `SELECT rolcanlogin::text FROM pg_roles WHERE rolname='scrolith_migrator';`), 'false');
    resultSummary.migratorSessionTransition = 'guarded open changed only migrator LOGIN; duplicate open was rejected; guarded close committed NOLOGIN and verified zero remaining migrator sessions';
    psql('runtime can update exactly the three language-preference fields after the increment', 'scrolith_runtime', 'scrolith', `
      UPDATE public."User" SET "understoodLanguages"="understoodLanguages",
        "languagePreferencesConfirmed"="languagePreferencesConfirmed",
        "languagePreferencesUpdatedAt"="languagePreferencesUpdatedAt" WHERE false;
    `);
    psql('incremental grant preserves onboarding and updatedAt UPDATE operations', 'scrolith_runtime', 'scrolith', `
      UPDATE public."User" SET "followOnboardingRequired"="followOnboardingRequired",
        "followOnboardingCompletedAt"="followOnboardingCompletedAt", "updatedAt"="updatedAt" WHERE false;
    `);
    assert.equal(query('verify final incremental state keeps application roles at original login state', 'synthetic_bootstrap_admin', `
      SELECT string_agg(rolname || '=' || CASE WHEN rolcanlogin THEN 'LOGIN' ELSE 'NOLOGIN' END, ',' ORDER BY rolname)
        FROM pg_roles WHERE rolname IN ('scrolith_runtime','scrolith_migrator','scrolith_backup');
    `), 'scrolith_backup=NOLOGIN,scrolith_migrator=NOLOGIN,scrolith_runtime=LOGIN');
    resultSummary.incrementalState = 'User targeted columns granted; all pre-existing User and public-schema runtime privileges preserved; runtime LOGIN/migrator NOLOGIN/backup NOLOGIN';
    const currentContainer = docker('verify task container label and image before cleanup', ['inspect', containerName, '--format', '{{index .Config.Labels "com.scrolith.validation.owner"}} {{.Image}}']);
    assert.match(currentContainer.output, /^production-db-role-pg17-20261121\s+sha256:/);
    validationComplete = true;
  } finally {
    const exists = spawnSync('docker', ['inspect', containerName], { encoding: 'utf8', windowsHide: true, timeout: 10000 });
    if (exists.status === 0) {
      const labels = spawnSync('docker', ['inspect', containerName, '--format', '{{index .Config.Labels "com.scrolith.validation.owner"}}'], { encoding: 'utf8', windowsHide: true, timeout: 10000 });
      if (labels.status === 0 && labels.stdout.trim() === 'production-db-role-pg17-20261121') {
        const removed = spawnSync('docker', ['rm', '-f', containerName], { encoding: 'utf8', windowsHide: true, timeout: 30000 });
        logLines.push(`## remove task-owned disposable PostgreSQL container\nexit=${removed.status ?? 1}\n${redact(`${removed.stdout ?? ''}${removed.stderr ?? ''}`).trim()}\n`);
        if (removed.status !== 0) resultSummary.cleanupFailure = redact(`${removed.stdout ?? ''}${removed.stderr ?? ''}`);
      } else {
        resultSummary.cleanupFailure = 'container existed but task ownership label did not match; left untouched';
      }
    }
    if (mismatchHostsEntryAdded && mismatchHostsEntry) {
      const removeHostsEntry = spawnSync('sudo', ['python3', '-c', [
        'import pathlib, sys',
        'path = pathlib.Path("/etc/hosts")',
        'address, alias = sys.argv[1].split()',
        'lines = path.read_text().splitlines(keepends=True)',
        'def is_added_alias(line):',
        '    fields = line.partition("#")[0].split()',
        '    return len(fields) >= 2 and fields[0] == address and alias in fields[1:]',
        'filtered = [line for line in lines if not is_added_alias(line)]',
        'if filtered != lines: path.write_text("".join(filtered))',
        'remaining = any(is_added_alias(line) for line in path.read_text().splitlines())',
        'sys.exit(1 if remaining else 0)'
      ].join('\n'), mismatchHostsEntry], { encoding: 'utf8', windowsHide: true, timeout: 10000 });
      if (removeHostsEntry.status !== 0) {
        const outcome = removeHostsEntry.status === null
          ? `signal=${removeHostsEntry.signal ?? 'unknown'}`
          : `exit=${removeHostsEntry.status}`;
        resultSummary.cleanupFailure ??= `temporary TLS mismatch hostname cleanup verification failed (${outcome})`;
      }
    }
    await rm(tempRoot, { recursive: true, force: true });
    const logPath = join(evidenceRoot, `pg17-role-validation-${runId}.log`);
    const summaryPath = join(evidenceRoot, `pg17-role-validation-${runId}.json`);
    const safeSummaryPath = join(evidenceRoot, `pg17-role-validation-summary-${runId}.json`);
    await writeFile(logPath, logLines.join('\n'), 'utf8');
    await writeFile(summaryPath, `${JSON.stringify(resultSummary, null, 2)}\n`, 'utf8');
    const safeSummary = {
      schemaVersion: 1,
      sourceSha,
      clientVersions: resultSummary.clientVersions ?? null,
      status: validationComplete && !resultSummary.cleanupFailure ? 'passed' : 'incomplete',
      migrationCount: resultSummary.finalState?.split(':')[0] ?? null,
      runtimeRoles: resultSummary.finalState?.split(':').slice(2).join(':') ?? null,
      guardedHttpSuites: resultSummary.guardedHttpSuites ?? {},
      profileRollbackVerified: Boolean(resultSummary.profileRollback),
      incrementalRollbackVerified: Boolean(resultSummary.rollbackState),
      cleanupSucceeded: !resultSummary.cleanupFailure,
      steps: resultSummary.steps.map(({ label, exitCode, durationMs }) => ({ label, exitCode, durationMs }))
    };
    await writeFile(safeSummaryPath, `${JSON.stringify(safeSummary, null, 2)}\n`, 'utf8');
    console.log(`Disposable PostgreSQL 17 validation evidence: ${basename(logPath)} / ${basename(summaryPath)}`);
    console.log(`Sanitized PostgreSQL 17 summary: ${basename(safeSummaryPath)}`);
  }

  assert.equal(containerStarted, true, 'task-owned local PostgreSQL container was created for the run');
  assert.equal(resultSummary.cleanupFailure, undefined, 'task-owned disposable resources must be cleaned up');
});
