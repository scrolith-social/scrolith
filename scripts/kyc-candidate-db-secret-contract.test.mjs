import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { validateCandidateParameters } from './validate-kyc-candidate-params.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const sqlDir = resolve(root, 'deploy/postgres/kyc-candidate-acceptance');
const read = (path) => readFileSync(resolve(root, path), 'utf8');
const sql = (name) => readFileSync(resolve(sqlDir, name), 'utf8');
const stripSqlComments = (value) => value
  .replace(/\/\*[\s\S]*?\*\//g, '')
  .replace(/^\s*--.*$/gm, '');
const mutationStatementAtLineStart = /^\s*(?:INSERT\s+INTO|UPDATE\s+|DELETE\s+FROM|TRUNCATE\s+|GRANT\s+|REVOKE\s+|ALTER\s+|CREATE\s+|DROP\s+)/im;
const withoutSqlStrings = (value) => value.replace(/'(?:''|[^'])*'/g, "''");

const uriParameters = {
  runtimeDatabaseUrlSecretUri: 'api',
  apiPostgresCaBundleSecretUri: 'api',
  jwtSecretUri: 'api',
  scannerClientCaSecretUri: 'api',
  scannerClientCertificateSecretUri: 'api',
  scannerClientPrivateKeySecretUri: 'api',
  scannerServerCertificateSecretUri: 'scanner',
  scannerServerPrivateKeySecretUri: 'scanner',
  scannerClientAuthoritySecretUri: 'scanner',
  migratorDatabaseUrlSecretUri: 'migrator',
  migratorPostgresCaBundleSecretUri: 'migrator'
};
const vaultParameters = {
  api: 'kv-candidate-api',
  scanner: 'kv-candidate-scanner',
  migrator: 'kv-candidate-migrator'
};

function validWorkloadParameters() {
  const parameters = {
    deployWorkloads: { value: true },
    workloadApproval: { value: 'DEPLOY_KYC_CANDIDATE_WORKLOADS' },
    workloadAcrPullAccessApproval: { value: 'USE_VERIFIED_KYC_WORKLOAD_ACR_PULL' },
    postgresTlsVerificationApproval: { value: 'VERIFY_FULL_CANDIDATE_POSTGRES_TLS' },
    candidateEnvironmentDomain: { value: 'greenstone-a48e47cf.southeastasia.azurecontainerapps.io' },
    frontendSourceCommit: { value: '4ba640f1ce7eb5fd6eda81030d4567e0ca4feb9e' },
    rootSourceCommit: { value: 'c45ae40c8f054abd35c8698f838056be9122663d' },
    apiVaultName: { value: vaultParameters.api },
    scannerVaultName: { value: vaultParameters.scanner },
    migratorVaultName: { value: vaultParameters.migrator }
  };
  for (const key of [
    'apiImageDigestHex', 'migratorImageDigestHex', 'frontendImageDigestHex',
    'clamAvImageDigestHex', 'scannerBridgeImageDigestHex', 'redisImageDigestHex'
  ]) parameters[key] = { value: 'a'.repeat(64) };
  for (const [key, group] of Object.entries(uriParameters)) {
    const vault = vaultParameters[group];
    parameters[key] = {
      value: `https://${vault}.vault.azure.net/secrets/${key}/0123456789abcdef0123456789abcdef`
    };
  }
  return { parameters };
}

test('inspect and first-launch preflight are read-only and exact-target guarded', () => {
  for (const name of ['inspect.sql', 'preflight.sql']) {
    const body = stripSqlComments(sql(name));
    assert.match(body, /current_database\(\)\s*<>\s*'scrolith_kyc_acceptance_test'/i);
    assert.match(body, /server_version_num/i);
    assert.match(body, /pg_stat_ssl/i);
    assert.doesNotMatch(body, mutationStatementAtLineStart);
  }
  const inspectBody = stripSqlComments(sql('inspect.sql'));
  assert.doesNotMatch(inspectBody, /pg_authid|rolpassword|DATABASE_URL|JWT_SECRET/i);
  assert.doesNotMatch(sql('inspect.sql'), /SELECT\s+\*\s+FROM\s+public\./i);
  assert.match(sql('inspect.sql'), /^\\set ON_ERROR_STOP on/m);
  assert.match(sql('inspect.sql'), /to_regclass\('public\."_prisma_migrations"'\)[\s\S]*AS kyc_migration_ledger_present \\gset/i);
  assert.match(sql('inspect.sql'), /\\if :kyc_migration_ledger_present[\s\S]*FROM public\."_prisma_migrations"[\s\S]*\\else[\s\S]*'absent'[\s\S]*\\endif/);
  assert.doesNotMatch(inspectBody, /WHEN\s+OTHERS|EXCEPTION\s+WHEN/i, 'inspection must not swallow unrelated SQL errors');
  assert.match(sql('inspect.sql'), /session_user\s*<>\s*'scrolith_kyc_acceptance_migrator_login'[\s\S]*current_user\s*<>\s*'scrolith_kyc_acceptance_migrator'/i);
  assert.match(sql('inspect.sql'), /SET ROLE NONE;[\s\S]*pg_stat_ssl[\s\S]*AS kyc_tls_active \\gset[\s\S]*\\if :kyc_tls_active[\s\S]*\\quit 3[\s\S]*SET ROLE scrolith_kyc_acceptance_migrator;/i,
    'TLS must be captured as the authenticated login, fail closed, then restore the NOLOGIN migrator role');
  assert.match(sql('inspect.sql'), /:'kyc_tls_active'::boolean AS tls_active/i);
  const roleCatalogInspection = sql('inspect.sql').split('SET ROLE scrolith_kyc_acceptance_migrator;')[1];
  assert.doesNotMatch(roleCatalogInspection, /pg_stat_ssl/i,
    'do not query the login-only TLS statistics row after SET ROLE hides it');
  assert.doesNotMatch(sql('bootstrap-roles.sql'), /GRANT\s+(?:pg_read_all_stats|pg_monitor)\b/i,
    'TLS verification must not broaden catalog visibility with PostgreSQL monitoring roles');
});

test('PG17 CI executes inspect on fresh and migrated databases and proves malformed-ledger SQL errors fail', () => {
  const harness = read('geezle-backend/scripts/production-role-postgres17.test.mjs');
  assert.match(harness, /kycCandidateSql[\s\S]*bootstrap-roles\.sql[\s\S]*inspect\.sql/);
  assert.match(harness, /run actual KYC inspection as the candidate migrator login against a fresh pre-migration database with ON_ERROR_STOP/);
  assert.match(harness, /migration_ledger\\\|absent\\\|/);
  assert.match(harness, /apply all Prisma migrations to the candidate inspection database as its dedicated migrator login\/group/);
  assert.match(harness, /PGOPTIONS=-c role=\$\{startupRole\}/);
  assert.match(harness, /confirm candidate runtime cannot read the protected migration ledger/);
  assert.match(harness, /permission denied for table _prisma_migrations/i);
  assert.match(harness, /run actual KYC inspection as the candidate migrator login against the migrated PostgreSQL 17 database with ON_ERROR_STOP/);
  assert.match(harness, /migration_ledger\\\|present\\\|143\\\|143\\\|0\\\|0/);
  assert.match(harness, /confirm KYC inspection stops on a malformed present ledger under ON_ERROR_STOP/);
  assert.match(harness, /expectFailure:\s*true/);
  assert.ok(harness.includes('column .*finished_at.* does not exist'),
    'malformed-ledger regression must assert the underlying SQL error is reported');
  const workflow = read('.github/workflows/backend-pr-verification.yml');
  assert.match(workflow, /SCROLITH_RUN_PRODUCTION_ROLE_PG17:\s*'1'/);
  assert.match(workflow, /scripts\/production-role-postgres17\.test\.mjs/);
});

test('migration source inventory remains exactly 143 and needs no sequence privilege', () => {
  const migrationRoot = resolve(root, 'geezle-backend/prisma/migrations');
  const migrations = readdirSync(migrationRoot, { withFileTypes: true })
    .filter((entry) => entry.isDirectory());
  assert.equal(migrations.length, 143);
  for (const migration of migrations) {
    const path = resolve(migrationRoot, migration.name, 'migration.sql');
    let body;
    try { body = readFileSync(path, 'utf8'); } catch { continue; }
    assert.doesNotMatch(body, /\b(CREATE\s+EXTENSION|CREATE\s+SEQUENCE|CREATE\s+ROLE|CREATE\s+DATABASE|nextval\s*\(|SERIAL\b|GENERATED\s+(ALWAYS|BY\s+DEFAULT)\s+AS\s+IDENTITY)\b/i, migration.name);
  }
});

test('role bootstrap separates login principals from non-login permission groups', () => {
  const body = stripSqlComments(sql('bootstrap-roles.sql'));
  assert.match(body, /CREATE ROLE scrolith_kyc_acceptance_runtime NOLOGIN INHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS/i);
  assert.match(body, /CREATE ROLE scrolith_kyc_acceptance_migrator NOLOGIN INHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS/i);
  assert.match(body, /CREATE ROLE scrolith_kyc_acceptance_runtime_login LOGIN INHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS/i);
  assert.match(body, /CREATE ROLE scrolith_kyc_acceptance_migrator_login LOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS/i);
  assert.match(body, /candidate roles already exist; stop for separate role-state review/i);
  assert.match(body, /GRANT scrolith_kyc_acceptance_runtime TO scrolith_kyc_acceptance_runtime_login\s+WITH INHERIT TRUE, SET FALSE/i);
  assert.match(body, /GRANT scrolith_kyc_acceptance_migrator TO scrolith_kyc_acceptance_migrator_login\s+WITH INHERIT FALSE, SET TRUE/i);
  assert.match(body, /GRANT CONNECT ON DATABASE scrolith_kyc_acceptance_test/i);
  assert.match(body, /GRANT CONNECT ON DATABASE scrolith_kyc_acceptance_test\s+TO scrolith_kyc_acceptance_migrator_login/i);
  assert.match(body, /GRANT USAGE, CREATE ON SCHEMA public TO scrolith_kyc_acceptance_migrator/i);
  assert.doesNotMatch(body, /\bPASSWORD\b/i);
  const executableText = withoutSqlStrings(body);
  assert.doesNotMatch(executableText, /\bALTER\s+ROLE\b|\bPASSWORD\b|\bCREATEDB\b|\bCREATEROLE\b|\bSUPERUSER\b/i);
  assert.equal((body.match(/\bGRANT\b/gi) ?? []).length, 6);
  assert.equal((executableText.match(/\bREVOKE\b/gi) ?? []).length, 1);
  assert.match(body, /REVOKE CREATE ON SCHEMA public FROM PUBLIC/i);
  assert.doesNotMatch(body, /GRANT\s+(?:ALL|[A-Z, ]+\s+ON\s+ALL\s+)/i);
});

test('runtime grants are explicit and protect user/KYC/file history from delete and truncate', () => {
  const body = stripSqlComments(sql('apply.sql'));
  assert.match(body, /session_user\s*<>\s*'scrolith_kyc_acceptance_migrator_login'/i);
  assert.match(body, /current_user\s*<>\s*'scrolith_kyc_acceptance_migrator'/i);
  assert.match(body, /m\.inherit_option\s+AND\s+NOT m\.set_option\s+AND\s+NOT m\.admin_option/i);
  assert.match(body, /NOT m\.inherit_option\s+AND m\.set_option\s+AND\s+NOT m\.admin_option/i);
  assert.match(body, /count\(\*\).*<>\s*143/s);
  assert.match(body, /public\."User".*"avatar".*"profilePhotoFileId".*"updatedAt"/s);
  assert.match(body, /public\."KYCDocument"/);
  assert.doesNotMatch(body, /GRANT\s+ALL\b|ON\s+ALL\s+TABLES|ON\s+ALL\s+SEQUENCES/i);
  assert.doesNotMatch(body, /GRANT\s+DELETE\s+ON\s+TABLE\s+public\."(?:User|KYCSubmission|KYCDocument|KYCConsent|KYCAuditEvent|files)"/i);
  assert.doesNotMatch(body, /GRANT\s+TRUNCATE\b/i);
  for (const roleName of ['scrolith_kyc_acceptance_runtime', 'scrolith_kyc_acceptance_migrator']) {
    assert.ok(body.includes(roleName));
  }
});

test('rollback revokes the same candidate runtime surface and does not remove data or schema', () => {
  const body = stripSqlComments(sql('rollback.sql'));
  assert.match(body, /current_database\(\)\s*<>\s*'scrolith_kyc_acceptance_test'/i);
  assert.match(body, /runtime must be NOLOGIN/i);
  assert.match(body, /REVOKE SELECT ON TABLE[\s\S]*public\."KYCAuditEvent"[\s\S]*public\."AppSetting"/i);
  assert.match(body, /REVOKE UPDATE \("visibility"\) ON TABLE public\."files"/i);
  assert.doesNotMatch(body, /\b(DROP|DELETE\s+FROM|TRUNCATE|GRANT)\b/i);
  assert.doesNotMatch(body, /REVOKE\s+CREATE\s+ON\s+SCHEMA|REVOKE\s+CONNECT\s+ON\s+DATABASE/i);
});

test('all eleven secret URIs map to the intended component vault and require pinned versions', () => {
  const parameters = validWorkloadParameters();
  assert.deepEqual(validateCandidateParameters(parameters), { workloadDeploymentReady: true });

  const noVersion = structuredClone(parameters);
  noVersion.parameters.runtimeDatabaseUrlSecretUri.value =
    `https://${vaultParameters.api}.vault.azure.net/secrets/runtime-database-url`;
  assert.throws(() => validateCandidateParameters(noVersion), /versioned Azure Key Vault secret URI/);

  const wrongVault = structuredClone(parameters);
  wrongVault.parameters.scannerServerPrivateKeySecretUri.value =
    `https://${vaultParameters.api}.vault.azure.net/secrets/server-key/0123456789abcdef0123456789abcdef`;
  assert.throws(() => validateCandidateParameters(wrongVault), /configured component vault/);

  const bicep = read('deploy/azure/kyc-candidate-acceptance-resources.bicep');
  const secretBindings = [
    ['runtime-database-url', 'runtimeDatabaseUrlSecretUri', 'apiIdentity.id'],
    ['postgres-ca-bundle', 'apiPostgresCaBundleSecretUri', 'apiIdentity.id'],
    ['jwt-signing-secret', 'jwtSecretUri', 'apiIdentity.id'],
    ['scanner-client-ca', 'scannerClientCaSecretUri', 'apiIdentity.id'],
    ['scanner-client-certificate', 'scannerClientCertificateSecretUri', 'apiIdentity.id'],
    ['scanner-client-private-key', 'scannerClientPrivateKeySecretUri', 'apiIdentity.id'],
    ['scanner-server-certificate', 'scannerServerCertificateSecretUri', 'scannerIdentity.id'],
    ['scanner-server-private-key', 'scannerServerPrivateKeySecretUri', 'scannerIdentity.id'],
    ['scanner-client-authority', 'scannerClientAuthoritySecretUri', 'scannerIdentity.id'],
    ['migrator-database-url', 'migratorDatabaseUrlSecretUri', 'migratorIdentity.id'],
    ['postgres-ca-bundle', 'migratorPostgresCaBundleSecretUri', 'migratorIdentity.id']
  ];
  for (const [secretName, uriParameter, identity] of secretBindings) {
    const escaped = secretName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    assert.match(bicep, new RegExp(`name:\\s*'${escaped}'[\\s\\S]{0,180}keyVaultUrl:\\s*${uriParameter}[\\s\\S]{0,120}identity:\\s*${identity}`));
  }
  assert.equal(bicep.split("volumeName: 'postgres-ca-bundle'").length - 1, 2);
  assert.equal(bicep.split("storageType: 'Secret'").length - 1, 2);
  assert.equal(bicep.split("mountPath: '/mnt/kyc-postgres-ca'").length - 1, 2);
  assert.equal(bicep.split("path: 'ca-bundle.pem'").length - 1, 2);
  assert.ok(new RegExp("name: 'api'[\\s\\S]*?volumeMounts:[\\s\\S]*?mountPath: '/mnt/kyc-postgres-ca'").test(bicep));
  assert.ok(new RegExp("name: 'migrator'[\\s\\S]*?volumeMounts:[\\s\\S]*?mountPath: '/mnt/kyc-postgres-ca'").test(bicep));
});

test('DATABASE_URL references use distinct login principals and preserve migrator group ownership', () => {
  const bicep = read('deploy/azure/kyc-candidate-acceptance-resources.bicep');
  const bootstrap = stripSqlComments(sql('bootstrap-roles.sql'));
  const apply = stripSqlComments(sql('apply.sql'));
  const rollback = stripSqlComments(sql('rollback.sql'));
  const docs = read('docs/KYC_CANDIDATE_DATABASE_SECRET_READINESS.md');
  const prismaConfig = read('geezle-backend/prisma.config.ts');

  assert.match(bicep, /name: 'DATABASE_URL', secretRef: 'runtime-database-url'/);
  assert.match(bicep, /name: 'DATABASE_URL', secretRef: 'migrator-database-url'/);
  assert.match(bootstrap, /runtime_login LOGIN INHERIT/);
  assert.match(bootstrap, /migrator_login LOGIN NOINHERIT/);
  assert.match(bootstrap, /runtime_login\s+WITH INHERIT TRUE, SET FALSE/);
  assert.match(bootstrap, /migrator_login\s+WITH INHERIT FALSE, SET TRUE/);
  assert.match(apply, /session_user\s*<>\s*'scrolith_kyc_acceptance_migrator_login'/);
  assert.match(apply, /current_user\s*<>\s*'scrolith_kyc_acceptance_migrator'/);
  assert.match(rollback, /session_user\s*<>\s*'scrolith_kyc_acceptance_migrator_login'/);
  assert.match(rollback, /current_user\s*<>\s*'scrolith_kyc_acceptance_migrator'/);
  assert.match(docs, /options=-c%20role%3Dscrolith_kyc_acceptance_migrator/);
  assert.match(docs, /sslmode=verify-full/);
  assert.match(docs, /runtimeDatabaseUrlSecretUri[^\n]*sslrootcert/);
  assert.match(docs, /apiPostgresCaBundleSecretUri[^\n]*postgres-ca-bundle/);
  assert.match(docs, /migratorPostgresCaBundleSecretUri[^\n]*postgres-ca-bundle/);
  assert.match(docs, /\/mnt\/kyc-postgres-ca\/ca-bundle\.pem/);
  assert.match(docs, /migratorDatabaseUrlSecretUri[^\n]*sslcert/);
  assert.match(prismaConfig, /url:\s*env\('DATABASE_URL'\)/);
  assert.doesNotMatch(`${bootstrap}\n${apply}\n${rollback}`, /\bPASSWORD\s+['"]/i);
});

test('the readiness guide separates LOGIN principals and documents the local TLS evidence limits', () => {
  const docs = read('docs/KYC_CANDIDATE_DATABASE_SECRET_READINESS.md');
  const acceptance = read('docs/KYC_CANDIDATE_ACCEPTANCE_RUNBOOK.md');
  assert.match(docs, /runtime uses\s+`scrolith_kyc_acceptance_runtime_login`/);
  assert.match(docs, /job uses\s+`scrolith_kyc_acceptance_migrator_login`/);
  assert.match(docs, /corresponding group roles remain\s+`NOLOGIN`/);
  assert.match(docs, /Prisma CLI 7\.10\.0 ran all 143/);
  assert.match(docs, /CLI URL must include `sslmode=verify-full`,\s+`sslaccept=strict`, an absolute mounted `sslcert` CA path/);
  assert.match(docs, /runtime[\s\S]*?uses\s+`sslmode=verify-full` and `sslrootcert`/);
  assert.match(docs, /Node `pg` `8\.16\.3` runtime[\s\S]*?uses\s+`sslmode=verify-full` and `sslrootcert`/);
  assert.match(docs, /missing-`sslrootcert`, unrelated-`sslrootcert`/);
  assert.match(docs, /trusted custom CA supplied only as `sslrootcert` is\s+not trusted by the schema engine/);
  assert.match(docs, /local role\s+tests used host `trust`, not password auth/);
  assert.match(docs, /do not establish candidate Azure certificate\s+deployment or password authentication/);
  assert.match(acceptance, /owner additionally reports successful\s+libpq `verify-full` validation/);
  assert.match(acceptance, /candidate DNS\s+resolution and TCP 5432 connectivity remain \*\*unverified\*\*/);
});

test('the PostgreSQL 17 TLS matrix pins and exercises the requested Prisma and node-postgres clients', () => {
  const manifest = JSON.parse(read('geezle-backend/package.json'));
  const lock = JSON.parse(read('geezle-backend/package-lock.json'));
  const integration = read('geezle-backend/scripts/production-role-postgres17.test.mjs');
  const runtimeProbe = read('geezle-backend/scripts/production-postgres-runtime-tls-probe.mjs');

  assert.equal(manifest.dependencies.pg, '8.16.3');
  assert.equal(lock.packages['node_modules/pg'].version, '8.16.3');
  assert.equal(lock.packages['node_modules/prisma'].version, '7.10.0');
  assert.equal(lock.packages['node_modules/@prisma/adapter-pg'].version, '7.10.0');
  assert.match(integration, /sslmode: 'verify-full'/);
  assert.match(integration, /sslaccept: 'strict'/);
  assert.match(integration, /sslrootcert: caPath/);
  assert.match(integration, /sslcert: trustedCaPath/);
  assert.match(integration, /function runPrismaTlsFailure\(label, hostname, caPath, caParameter = 'sslrootcert', expectedTlsError\)/);
  assert.match(integration, /unrelated CA supplied through sslcert/);
  assert.match(integration, /trusted custom CA supplied only as sslrootcert/);
  assert.match(integration, /an unrelated sslrootcert with sslaccept=strict/);
  assert.match(integration, /runPrismaTlsFailure\([^\n]*missing sslrootcert/);
  assert.match(integration, /hostname mismatch with a trusted CA/);
  assert.match(integration, /const mismatchHostname = `scrolith-pg17-mismatch-/);
  assert.match(integration, /mismatchHostsEntry = `127\.0\.0\.1 \$\{mismatchHostname\}`/);
  assert.match(integration, /spawnSync\('sudo', \['tee', '-a', '\/etc\/hosts'\]/,
    'the negative hostname must be a unique ephemeral loopback alias on the test runner');
  assert.match(integration, /getent', \['ahostsv4', mismatchHostname\]/);
  assert.match(integration, /assert\.deepEqual\(resolvedAddresses, \['127\.0\.0\.1'\]/);
  assert.match(integration, /'PGHOSTADDR=127\.0\.0\.1'/,
    'libpq must connect over loopback while retaining the wrong DNS hostname for verify-full');
  assert.match(integration, /runPrismaTlsFailure\([^\n]*hostname mismatch with a trusted CA[^\n]*\n\s*mismatchHostname/);
  assert.match(integration, /\['runtime Pool to PrismaPg rejects a DNS hostname mismatch before authentication', mismatchHostname/);
  assert.match(integration, /address, alias = sys\.argv\[1\]\.split\(\)[\s\S]*?filtered = \[line for line in lines if not is_added_alias\(line\)\][\s\S]*?remaining = any\(is_added_alias\(line\) for line in path\.read_text\(\)\.splitlines\(\)\)[\s\S]*?sys\.exit\(1 if remaining else 0\)/,
    'cleanup must remove only the unique loopback alias and verify it is absent');
  assert.doesNotMatch(integration, /remainingHostsEntry/,
    'cleanup must not depend on grep status or fragile whole-line matching');
  assert.match(integration, /resultSummary\.cleanupFailure, undefined/,
    'the PostgreSQL harness must fail if disposable resources or its host alias are not cleaned up');
  assert.match(integration, /assertTlsFailureBeforeAuthentication/);
  assert.match(integration, /assertMigrationLedgerAbsent/);
  assert.match(integration, /let hostPort;/);
  assert.match(integration, /const makeDatabaseUrl = \(principal, database, hostname, parameters\) =>/);
  assert.match(integration, /hostPort = Number\(portMatch\[1\]\)/);
  assert.doesNotMatch(integration, /const hostPort = Number\(portMatch\[1\]\)/,
    'the ephemeral port used by URL fixtures must be declared in the same scope as the URL helper');
  const certificateWaitIndex = integration.indexOf('const certificateWaitStarted = Date.now()');
  const trustedCaCopyIndex = integration.indexOf('copy only the disposable public CA certificates out of the task-owned PostgreSQL container');
  assert.ok(certificateWaitIndex >= 0 && trustedCaCopyIndex > certificateWaitIndex,
    'the harness must wait for generated TLS certificates before copying them from the async container');
  assert.match(integration, /test -s \/tmp\/pg-tls\/root\.crt && test -s \/tmp\/pg-tls\/untrusted-root\.crt/);
  assert.match(integration, /certificateWaitStarted < 60000/);
  assert.match(runtimeProbe, /new pg\.Pool\(\{ connectionString/);
  assert.match(runtimeProbe, /new PrismaPg\(pool\)/);
  assert.match(runtimeProbe, /new PrismaClient\(\{ adapter/);
  assert.match(runtimeProbe, /SELECT current_database\(\) AS database_name/);
  assert.doesNotMatch(runtimeProbe, /console\.(?:log|error)\(.*(?:error|DATABASE_URL)/i);
});

test('scanner bridge and API require mutual TLS with the configured internal DNS name', () => {
  const bicep = read('deploy/azure/kyc-candidate-acceptance-resources.bicep');
  const api = read('geezle-backend/src/services/kyc/kyc.clamav.service.ts');
  const bridge = read('geezle-backend/deploy/clamav/tlsbridge/main.go');
  assert.match(bicep, /var scannerTlsServerName = '\$\{scannerAppName\}\.internal\.\$\{candidateEnvironmentDomain\}'/);
  assert.match(bicep, /candidateEnvironmentDomain == expectedCandidateEnvironmentDomain/);
  assert.match(bicep, /name: 'CLAMAV_MODE', value: 'tcp_tls'/);
  assert.match(bicep, /name: 'CLAMAV_FAIL_OPEN', value: 'false'/);
  assert.match(api, /servername,[\s\S]*rejectUnauthorized:\s*true/);
  assert.match(api, /minVersion:\s*'TLSv1\.2'/);
  assert.match(bridge, /ClientAuth:\s*tls\.RequireAndVerifyClientCert/);
  assert.match(bridge, /MinVersion:\s*tls\.VersionTLS12/);
});
