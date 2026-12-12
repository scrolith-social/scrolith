import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const backendRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const repositoryRoot = resolve(backendRoot, '..');
const inspectorRoot = resolve(repositoryRoot, 'deploy/postgres/kyc-candidate-acceptance/inspector');
const read = (path) => readFile(path, 'utf8');

test('candidate inspector scripts pin database, PostgreSQL 17, and TLS without using application data', async () => {
  const [preflight, inspect, grant, migrationReadiness] = await Promise.all([
    read(resolve(inspectorRoot, 'preflight.sql')),
    read(resolve(inspectorRoot, 'inspect.sql')),
    read(resolve(inspectorRoot, 'grant-ledger.sql')),
    read(resolve(repositoryRoot, 'deploy/postgres/kyc-candidate-acceptance/inspect.sql'))
  ]);

  for (const sql of [preflight, inspect, grant]) {
    assert.match(sql, /scrolith_kyc_acceptance_test/);
    assert.match(sql, /server_version_num/);
    assert.match(sql, /pg_stat_ssl/);
    assert.match(sql, /ON_ERROR_STOP/);
  }
  assert.match(preflight, /to_regrole\('scrolith_kyc_acceptance_inspector'\)/);
  assert.match(preflight, /COALESCE\(pg_catalog\.has_database_privilege/);
  assert.match(inspect, /scrolith_kyc_acceptance_inspector_login/);
  assert.doesNotMatch(inspect, /SET ROLE scrolith_kyc_acceptance_migrator/);
  assert.doesNotMatch(inspect, /SELECT\s+[^;]*\s+FROM\s+public\."(?:User|KYCDocument)"/is);
  assert.match(inspect, /count\(migration_name\)/);
  assert.match(migrationReadiness, /session_user <> 'scrolith_kyc_acceptance_migrator_login'/);
  assert.match(migrationReadiness, /current_user <> 'scrolith_kyc_acceptance_migrator'/);
  assert.match(migrationReadiness, /SET ROLE NONE;/);
  assert.match(migrationReadiness, /SET ROLE scrolith_kyc_acceptance_migrator;/);
  assert.match(migrationReadiness, /to_regclass\('public\."_prisma_migrations"'\)/);
  assert.match(migrationReadiness, /'absent' AS state/);
  assert.match(grant, /GRANT SELECT \(migration_name, finished_at, rolled_back_at\)/);
  assert.doesNotMatch(grant, /GRANT SELECT ON TABLE/i);
});

test('candidate setup creates only disabled, non-login catalog-inspector roles and rejects PUBLIC row access', async () => {
  const setup = await read(resolve(inspectorRoot, 'setup.sql'));
  assert.match(setup, /CREATE ROLE scrolith_kyc_acceptance_inspector NOLOGIN NOINHERIT/);
  assert.match(setup, /CREATE ROLE scrolith_kyc_acceptance_inspector_login NOLOGIN INHERIT/);
  assert.match(setup, /WITH INHERIT TRUE, SET FALSE, ADMIN FALSE/);
  assert.match(setup, /acldefault\('n'/);
  assert.match(setup, /PUBLIC can read a public-schema relation or column/);
  assert.match(setup, /SECURITY DEFINER/);
  assert.match(setup, /acl\.privilege_type = 'CREATE'/);
  assert.doesNotMatch(setup, /PASSWORD\s*['"]|GRANT\s+ALL|GRANT\s+SELECT\s+ON\s+ALL/i);
});

test('ledger grant and rollback are exact, guarded, and transactional', async () => {
  const [grant, rollback] = await Promise.all([
    read(resolve(inspectorRoot, 'grant-ledger.sql')),
    read(resolve(inspectorRoot, 'rollback-ledger.sql'))
  ]);
  assert.match(grant, /current_user <> 'scrolith_kyc_acceptance_migrator'/);
  assert.ok(grant.indexOf('BEGIN;') < grant.indexOf('DO $guard$'), 'grant target and ACL guards must share the atomic transaction');
  assert.match(grant, /WHERE oid = ledger_oid\) <> migrator_oid/);
  assert.match(grant, /has_column_privilege\(inspector_login_oid, c\.oid, a\.attnum, 'SELECT,INSERT,UPDATE,REFERENCES'\)/);
  assert.match(grant, /has_sequence_privilege\(inspector_login_oid/);
  assert.match(grant, /pg_auth_members/);
  assert.match(grant, /GRANT SELECT \(migration_name, finished_at, rolled_back_at\)/);
  assert.match(grant, /COMMIT;/);
  assert.ok(rollback.indexOf('BEGIN;') < rollback.indexOf('DO $guard$'), 'rollback ACL checks and mutation must share the atomic transaction');
  assert.match(rollback, /actual <> expected/);
  assert.match(rollback, /login_actual <> expected/);
  assert.match(rollback, /REVOKE SELECT \(migration_name, finished_at, rolled_back_at\)/);
  assert.match(rollback, /BEGIN;/);
  assert.match(rollback, /COMMIT;/);
  assert.doesNotMatch(rollback, /^\s*(?:DROP TABLE|DELETE FROM|TRUNCATE)\b/im);
});

test('credential enablement is separate and disablement does not terminate sessions', async () => {
  const [enable, disable, cleanup] = await Promise.all([
    read(resolve(inspectorRoot, 'enable-login.sql')),
    read(resolve(inspectorRoot, 'disable-login.sql')),
    read(resolve(inspectorRoot, 'cleanup-roles.sql'))
  ]);
  assert.match(enable, /ALTER ROLE scrolith_kyc_acceptance_inspector_login LOGIN/);
  assert.match(enable, /ledger_columns <> ARRAY\['finished_at', 'migration_name', 'rolled_back_at'\]/);
  assert.match(enable, /has_column_privilege\(login_oid, c\.oid, a\.attnum/);
  assert.match(enable, /has_sequence_privilege\(login_oid/);
  assert.match(enable, /has_function_privilege\(login_oid/);
  assert.match(disable, /ALTER ROLE scrolith_kyc_acceptance_inspector_login NOLOGIN/);
  assert.match(disable, /inspector_sessions_remaining/);
  assert.doesNotMatch(disable, /pg_terminate_backend/);
  assert.match(cleanup, /both candidate inspector roles must be NOLOGIN/);
  assert.match(cleanup, /revoke the reviewed migration-ledger grant before role cleanup/);
  assert.match(cleanup, /DROP ROLE scrolith_kyc_acceptance_inspector_login/);
  assert.doesNotMatch(enable + disable + cleanup, /PASSWORD\s*['"]|DROP OWNED/i);
});

test('candidate wrapper pins TLS-verified target and emits only a complete successful report', async () => {
  const wrapper = await read(resolve(inspectorRoot, 'run-inspector.sh'));
  assert.match(wrapper, /set -eu/);
  assert.match(wrapper, /umask 077/);
  assert.match(wrapper, /scrolithkycpg179sea27\.postgres\.database\.azure\.com/);
  assert.match(wrapper, /scrolith_kyc_acceptance_test/);
  assert.match(wrapper, /PGSSLMODE:-.*verify-full/);
  assert.match(wrapper, /PGSSLROOTCERT/);
  assert.match(wrapper, /mktemp/);
  assert.match(wrapper, /psql .*--file=\/opt\/scrolith\/inspect\.sql >"\$report_file" 2>\/dev\/null/);
  assert.match(wrapper, /cat "\$report_file"/);
  assert.doesNotMatch(wrapper, /set -x|env\s*\||printenv|echo .*PGPASSWORD|DATABASE_URL/);
});

test('candidate job is disabled by default, private, digest-pinned, and creates no identity or grant', async () => {
  const bicep = await read(resolve(repositoryRoot, 'deploy/azure/kyc-candidate-inspector-job.bicep'));
  assert.match(bicep, /param enableCandidateInspector bool = false/);
  assert.match(bicep, /toLower\(resourceGroup\(\)\.id\) == toLower\(candidateResourceGroupId\)/);
  assert.match(bicep, /registryIdentityIdIsExact/);
  assert.match(bicep, /keyVaultIdentityIdIsExact/);
  assert.match(bicep, /toLower\(registryPullIdentityResourceId\) != toLower\(keyVaultIdentityResourceId\)/);
  assert.match(bicep, /if \(enableCandidateInspector && candidateInputsPass\)/);
  assert.match(bicep, /output candidatePreflightPassed bool = candidateInputsPass/);
  assert.match(bicep, /scrolithkycpr179cand20261203\.azurecr\.io/);
  assert.match(bicep, /scrolith-tools\/kyc-candidate-inspector/);
  assert.match(bicep, /var registryServer = 'scrolithkycpr179cand20261203\.azurecr\.io'/);
  assert.match(bicep, /imageReference/);
  assert.match(bicep, /triggerType: 'Manual'/);
  assert.match(bicep, /PGSSLMODE.*verify-full/);
  assert.match(bicep, /scrolithkycpg179sea27\.postgres\.database\.azure\.com/);
  assert.doesNotMatch(bicep, /Microsoft\.ContainerRegistry\/registries@|Microsoft\.Authorization\/roleAssignments|Microsoft\.ManagedIdentity\/userAssignedIdentities@/);
  assert.doesNotMatch(bicep, /ingress:/);
});

test('candidate Bicep secret reference is versioned and maps only to the inspector secret name', async () => {
  const bicep = await read(resolve(repositoryRoot, 'deploy/azure/kyc-candidate-inspector-job.bicep'));
  assert.match(bicep, /param inspectorPasswordSecretVersion string/);
  assert.match(bicep, /@minLength\(32\)[\s\S]*@maxLength\(32\)[\s\S]*param inspectorPasswordSecretVersion/);
  assert.match(bicep, /https:\/\/kv-scrolith-kyc-mig-1201\.\$\{az\.environment\(\)\.suffixes\.keyvaultDns\}\/secrets\/kyc-inspector-password\//);
  assert.match(bicep, /inspectorPasswordSecretVersionUri/);
  assert.match(bicep, /name: passwordSecretName[\s\S]*keyVaultUrl: inspectorPasswordSecretVersionUri/);
  assert.match(bicep, /name: 'PGPASSWORD', secretRef: passwordSecretName/);
  assert.doesNotMatch(bicep, /password\s*[:=]\s*['"][^'"]+['"]/i);
  assert.doesNotMatch(bicep, /Microsoft\.KeyVault\/vaults\/secrets@/);
});

test('PR validation executes candidate inspector checks only on credential-free disposable PostgreSQL', async () => {
  const workflow = await read(resolve(repositoryRoot, '.github/workflows/production-inspector-pr.yml'));
  assert.match(workflow, /pull_request:[\s\S]*branches:[\s\S]*- backend\/main/);
  assert.match(workflow, /permissions:\s*\n\s+contents: read/);
  assert.doesNotMatch(workflow, /id-token:\s*write|azure\/login|az login|acr login/i);
  assert.doesNotMatch(workflow, /secrets\.[A-Z0-9_]+/);
  assert.match(workflow, /kyc-candidate-inspector-sql-contract\.test\.mjs/);
  assert.match(workflow, /kyc-candidate-inspector-startup-diagnostic\.mjs/);
  assert.match(workflow, /postgres-container-startup-diagnostic\.json/);
  assert.match(workflow, /inspector-pg17-startup\.log/);
  assert.match(workflow, /docker logs "\$container_name" > "\$RUNNER_TEMP\/inspector-pg17-startup\.log"[\s\S]*kyc-candidate-inspector-startup-diagnostic\.mjs/);
  assert.doesNotMatch(workflow, /path:\s*\$RUNNER_TEMP\/inspector-pg17-startup\.log/);
  assert.match(workflow, /kyc-candidate-inspector-startup-diagnostic\.test\.mjs/);
  assert.match(workflow, /SCROLITH_RUN_KYC_CANDIDATE_INSPECTOR_PG17: '1'/);
  assert.match(workflow, /kyc-candidate-inspector-postgres17\.test\.mjs/);
  assert.match(workflow, /CREATE ROLE azure_pg_admin NOLOGIN[\s\S]*GRANT azure_pg_admin TO synthetic_inspector_admin/);
  assert.match(workflow, /POSTGRES_HOST_AUTH_METHOD=trust/);
  assert.match(workflow, /127\.0\.0\.1:55432:5432/);
  assert.match(workflow, /pg_isready --host 127\.0\.0\.1 --port 55432/);
  assert.equal((workflow.match(/PGHOSTADDR: 127\.0\.0\.1/g) || []).length, 2);
  assert.match(workflow, /host=localhost hostaddr=127\.0\.0\.1[\s\S]*sslmode=verify-full/);
  assert.doesNotMatch(workflow, /pg_isready --host localhost|host=localhost port=55432/);
  const productionHarness = await read(resolve(backendRoot, 'scripts/production-inspector-postgres17.test.mjs'));
  const candidateHarness = await read(resolve(backendRoot, 'scripts/kyc-candidate-inspector-postgres17.test.mjs'));
  assert.match(productionHarness, /env\.PGHOSTADDR = process\.env\.PGHOSTADDR/);
  assert.match(candidateHarness, /PGHOSTADDR: process\.env\.PGHOSTADDR/);
  assert.match(productionHarness, /PGHOSTADDR, '127\.0\.0\.1'/);
  assert.match(candidateHarness, /PGHOSTADDR, '127\.0\.0\.1'/);
  assert.match(workflow, /--label com\.scrolith\.task=kyc-candidate-inspector-pg17/);
  assert.match(workflow, /com\.scrolith\.workflow-run=\$GITHUB_RUN_ID/);
  assert.match(workflow, /docker network create[\s\S]*com\.scrolith\.task=kyc-candidate-inspector-pg17/);
  assert.match(workflow, /docker network create \\\s*--internal/);
  assert.match(workflow, /--network "\$network_name"/);
  assert.match(workflow, /docker inspect --format[\s\S]*postgres-container-metadata\.json/);
  assert.match(workflow, /postgres-network-metadata\.json/);
  assert.match(workflow, /Refusing cleanup because task ownership labels do not match/);
  assert.match(workflow, /Task-owned PostgreSQL container remains after cleanup/);
  assert.doesNotMatch(workflow, /--network\s+host|--publish\s+(?!127\.0\.0\.1:)[0-9]+:/);
  assert.doesNotMatch(workflow, /postgres-container\.log|docker logs "\$\(cat/);
  assert.match(workflow, /--publish 127\.0\.0\.1:55432:5432[\s\S]*POSTGRES_HOST_AUTH_METHOD=trust/);
  assert.match(workflow, /network_removed=true/);
  assert.match(workflow, /az bicep build[\s\S]*kyc-candidate-inspector-job\.bicep/);
  assert.match(workflow, /PGSSLMODE: verify-full/);
});

test('PostgreSQL 17 harness proves no app/KYC data access, writes, role assumption, or ACL changes', async () => {
  const harness = await read(resolve(backendRoot, 'scripts/kyc-candidate-inspector-postgres17.test.mjs'));
  assert.match(harness, /public\."KYCDocument"/);
  assert.match(harness, /deny protected KYC-record access/);
  assert.match(harness, /deny KYC document content access/);
  assert.match(harness, /deny assumption of runtime role/);
  assert.match(harness, /deny assumption of migrator role/);
  assert.match(harness, /deny assumption of Azure administrator role/);
  assert.match(harness, /deny migration-ledger write/);
  assert.match(harness, /deny ACL modification/);
  assert.match(harness, /reject direct application-column ACL before ledger grant/);
  assert.match(harness, /reject login enablement while private KYC-column ACL exists/);
  assert.match(harness, /reject ledger rollback while inspector login retains direct KYC access/);
  assert.match(harness, /verify rejected rollback preserved all intended ledger grants/);
  assert.ok(harness.includes('summary.cleanup = cleanup'));
  assert.ok(harness.includes("cleanup.database = exitCode === 0 ? 'passed' : 'failed'"));
  assert.ok(harness.includes("cleanup.roles = exitCode === 0 ? 'passed' : 'failed'"));
  assert.ok(harness.includes('if (testFailure) throw testFailure'));
  assert.ok(harness.includes('await rm(tempRoot, { recursive: true, force: true })'));
});
