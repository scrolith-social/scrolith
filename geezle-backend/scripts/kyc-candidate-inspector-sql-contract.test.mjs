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
  assert.match(inspect, /^BEGIN READ ONLY;/m);
  assert.match(inspect, /SET LOCAL statement_timeout = '30s'/);
  assert.match(inspect, /SET LOCAL lock_timeout = '5s'/);
  assert.match(inspect, /\nCOMMIT;\s*$/);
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
  assert.match(setup, /CREATE ROLE scrolith_kyc_acceptance_inspector_login NOLOGIN INHERIT CONNECTION LIMIT 1/);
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
  assert.match(enable, /inspector_valid_until is required/);
  assert.match(enable, /interval '5 minutes'/);
  assert.match(enable, /interval '2 hours'/);
  assert.match(enable, /LOGIN CONNECTION LIMIT 1 VALID UNTIL :'inspector_valid_until'/);
  assert.match(enable, /rolvaliduntil/);
  assert.match(enable, /ledger_columns <> ARRAY\['finished_at', 'migration_name', 'rolled_back_at'\]/);
  assert.match(enable, /has_column_privilege\(login_oid, c\.oid, a\.attnum/);
  assert.match(enable, /has_sequence_privilege\(login_oid/);
  assert.match(enable, /has_function_privilege\(login_oid/);
  assert.match(disable, /ALTER ROLE scrolith_kyc_acceptance_inspector_login NOLOGIN VALID UNTIL 'epoch'/);
  assert.match(disable, /inspector_sessions_remaining/);
  assert.doesNotMatch(disable, /pg_terminate_backend/);
  assert.match(cleanup, /both candidate inspector roles must be NOLOGIN/);
  assert.match(cleanup, /revoke the reviewed migration-ledger grant before role cleanup/);
  assert.match(cleanup, /DROP ROLE scrolith_kyc_acceptance_inspector_login/);
  assert.doesNotMatch(enable + disable + cleanup, /PASSWORD\s*['"]|DROP OWNED/i);
  const loginHarness = await read(resolve(backendRoot, 'scripts/kyc-candidate-inspector-postgres17.test.mjs'));
  assert.match(loginHarness, /set ephemeral SCRAM password/);
  assert.match(loginHarness, /reject an incorrect synthetic SCRAM password/);
  assert.match(loginHarness, /reject an expired synthetic SCRAM password/);
  assert.match(loginHarness, /sqlState, '28P01'/);
  assert.match(loginHarness, /enforce one-connection limit while an inspector session is active/);
  assert.match(loginHarness, /sqlState, '53300'/);
  assert.match(loginHarness, /existing bounded inspector session exits without forced termination/);
  assert.match(loginHarness, /await waitForInspectorSession\(psqlPath, postgresDb, steps, 0\)/);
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
  assert.match(workflow, /sanitize-trivy-report\.test\.mjs/);
  assert.match(workflow, /SCROLITH_RUN_KYC_CANDIDATE_INSPECTOR_PG17: '1'/);
  assert.match(workflow, /kyc-candidate-inspector-postgres17\.test\.mjs/);
  assert.match(workflow, /- name: Build exact-source inspector OCI image and record provenance\n\s+id: image\n\s+if: \$\{\{ !cancelled\(\) \}\}/);
  assert.match(workflow, /- name: Install verified Trivy 0\.76\.2 and refresh vulnerability database\n\s+id: trivy\n\s+if: \$\{\{ !cancelled\(\) && steps\.image\.outcome == 'success' \}\}/);
  assert.match(workflow, /- name: Scan exact OCI image manifest without suppressions\n\s+id: scan\n\s+if: \$\{\{ !cancelled\(\) && steps\.image\.outcome == 'success' && steps\.trivy\.outcome == 'success' \}\}/);
  assert.match(workflow, /CREATE ROLE azure_pg_admin NOLOGIN[\s\S]*GRANT azure_pg_admin TO synthetic_inspector_admin/);
  assert.match(workflow, /POSTGRES_HOST_AUTH_METHOD=trust/);
  assert.match(workflow, /127\.0\.0\.1:55432:5432/);
  assert.match(workflow, /pg_isready -h 127\.0\.0\.1 -p 55432/);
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
  assert.match(workflow, /docker network create \\\s*--label com\.scrolith\.task=kyc-candidate-inspector-pg17/);
  assert.match(workflow, /--network "\$network_name"/);
  assert.match(workflow, /docker inspect --format[\s\S]*postgres-container-metadata\.json/);
  assert.match(workflow, /postgres-network-metadata\.json/);
  assert.match(workflow, /probe_expected network_driver bridge docker network inspect/);
  assert.match(workflow, /probe_expected network_internal false docker network inspect/);
  assert.match(workflow, /probe_expected loopback_host_port_binding 127\.0\.0\.1:55432/);
  assert.match(workflow, /probe_expected docker_port_mapping 127\.0\.0\.1:55432/);
  assert.match(workflow, /probe_expected server_settings "\*\|5432\|\$expected_ssl"/);
  assert.match(workflow, /probe_expected host_tls_verify_full TLS_VERIFY_FULL=true/);
  assert.match(workflow, /probe_expected postgres_process postgres/);
  assert.match(workflow, /probe_expected container_running true/);
  assert.match(workflow, /Refusing cleanup because task ownership labels do not match/);
  assert.match(workflow, /Task-owned PostgreSQL container remains after cleanup/);
  assert.doesNotMatch(workflow, /--network\s+host|--publish\s+(?!127\.0\.0\.1:)[0-9]+:/);
  assert.doesNotMatch(workflow, /postgres-container\.log|docker logs "\$\(cat/);
  assert.match(workflow, /--publish 127\.0\.0\.1:55432:5432[\s\S]*POSTGRES_HOST_AUTH_METHOD=trust/);
  assert.match(workflow, /--tmpfs \/var\/lib\/postgresql\/data:[^\n]*size=1g/);
  assert.match(workflow, /docker rm --force --volumes "\$container_name"/);
  assert.match(workflow, /unexpected_task_owned_mount_will_be_removed[\s\S]*docker rm --force --volumes "\$container_name"/);
  assert.match(workflow, /postgres-attached-volume-cleanup\.txt/);
  assert.match(workflow, /state="\$\(docker inspect --format '\{\{\.State\.Health\.Status\}\}' "\$container_name" 2>\/dev\/null \|\| true\)"/);
  assert.match(workflow, /postgres-effective-server-settings\.txt/);
  assert.match(workflow, /postgres-server-certificate-file-ownership\.txt/);
  assert.match(workflow, /postgres-ssl-file-settings-before-restart\.txt/);
  assert.match(workflow, /postgres-ssl-file-settings-after-restart\.txt/);
  assert.match(workflow, /FROM pg_file_settings WHERE name IN \('ssl', 'ssl_cert_file', 'ssl_key_file'\)/);
  assert.match(workflow, /docker exec --interactive --user postgres "\$container_name"[\s\\\n]*sh -c 'umask 022; cat > \/var\/lib\/postgresql\/data\/server\.crt'/);
  assert.match(workflow, /docker exec --interactive --user postgres "\$container_name"[\s\\\n]*sh -c 'umask 077; cat > \/var\/lib\/postgresql\/data\/server\.key'/);
  assert.doesNotMatch(workflow, /docker cp .*server\.(?:crt|key).*\/var\/lib\/postgresql\/data|chown postgres:postgres \/var\/lib\/postgresql\/data/,
    'PG17 TLS files must be created as postgres without root ownership changes');
  assert.match(workflow, /hostssl all scrolith_kyc_acceptance_inspector_login 0\.0\.0\.0\/0 scram-sha-256/);
  assert.match(workflow, /ALTER SYSTEM SET password_encryption = 'scram-sha-256'/);
  assert.equal((workflow.match(/PGSSLROOTCERT: .*test-ca\.crt/g) || []).length, 2);
  const clientInstallPosition = workflow.indexOf('Install PostgreSQL client for bounded host-side probes');
  const topologyComparePosition = workflow.indexOf('Compare disposable PostgreSQL internal and bridge loopback topologies');
  assert.ok(clientInstallPosition >= 0 && topologyComparePosition > clientInstallPosition, 'host psql probes run after the client is installed');
  const networkDiagnostic = await read(resolve(backendRoot, 'scripts/kyc-candidate-inspector-network-diagnostic.sh'));
  const topologyBody = networkDiagnostic.match(/probe_topology\(\) \{([\s\S]*?)\n\}/)?.[1];
  assert.ok(topologyBody, 'network comparison must retain its topology probe function');
  assert.match(topologyBody, /local mode=\$1\n\s*local port=\$2\n\s*local network container\n\s*network="scrolith-pg-netdiag-\$\{mode\}-\$\{run_id\}-\$\{attempt\}"\n\s*container="scrolith-pg-netdiag-\$\{mode\}-\$\{run_id\}-\$\{attempt\}"/,
    'variables must be assigned before dependent expansions under set -u');
  assert.match(networkDiagnostic, /\[\[ "\$mode" == internal \]\] && extra\+=\(--internal\)/);
  assert.match(networkDiagnostic, /--publish "127\.0\.0\.1:\$\{port\}:5432"/);
  assert.match(networkDiagnostic, /--tmpfs \/var\/lib\/postgresql\/data/);
  assert.match(networkDiagnostic, /data_tmpfs_configured\(\)[\s\S]*HostConfig\.Tmpfs/);
  assert.match(networkDiagnostic, /data_tmpfs_mounted\(\)[\s\S]*\/proc\/mounts/);
  assert.match(networkDiagnostic, /data_directory_has_persistent_mount\(\)[\s\S]*volume\|bind/);
  assert.match(networkDiagnostic, /record_data_storage\(\)[\s\S]*%s_tmpfs_configured_%s[\s\S]*%s_tmpfs_mounted_%s[\s\S]*%s_no_persistent_data_mount_%s/);
  assert.doesNotMatch(networkDiagnostic, /grep -q '\^tmpfs@\/var\/lib\/postgresql\/data;'/,
    'Docker .Mounts must not be treated as the source of tmpfs configuration');
  assert.match(networkDiagnostic, /run_tls_command\(\)[\s\S]*failed_exit_%s/);
  assert.match(networkDiagnostic, /classify_safe_command_failure\(\)[\s\S]*permission_denied[\s\S]*target_missing[\s\S]*identity_missing[\s\S]*read_only_filesystem[\s\S]*storage_exhausted[\s\S]*unclassified/);
  const tlsCommandBody = networkDiagnostic.match(/run_tls_command\(\) \{([\s\S]*?)\n\}/)?.[1];
  assert.ok(tlsCommandBody, 'TLS command wrapper must remain explicit and reviewable');
  assert.match(tlsCommandBody, /error_file="\$private_tmp\/\$\{mode\}-\$\{category\}\.stderr"/);
  assert.match(tlsCommandBody, /timeout 10s "\$@" >\/dev\/null 2>"\$error_file"/);
  assert.match(tlsCommandBody, /classify_safe_command_failure "\$error_file"/);
  assert.match(tlsCommandBody, /rm -f -- "\$error_file"[\s\S]*failed_exit_%s_class_%s/);
  assert.doesNotMatch(tlsCommandBody, /cat "\$error_file"|cp .*error_file|tee .*error_file/,
    'raw TLS command errors must not enter CI logs or uploaded evidence');
  for (const category of [
    'certificate_copy', 'private_key_copy', 'enable_ssl', 'set_certificate_path', 'set_private_key_path'
  ]) assert.match(networkDiagnostic, new RegExp(`run_tls_command "\\$mode" ${category}`));
  assert.ok(topologyBody.includes("sh -c 'umask 022; cat > /var/lib/postgresql/data/server.crt' < \"$private_tmp/server.crt\""));
  assert.ok(topologyBody.includes("sh -c 'umask 077; cat > /var/lib/postgresql/data/server.key' < \"$private_tmp/server.key\""));
  assert.match(topologyBody, /docker exec --interactive --user postgres/);
  assert.doesNotMatch(topologyBody, /docker cp|chown postgres:postgres|chmod (?:644|600).*\/var\/lib\/postgresql\/data/,
    'TLS files must be created by postgres with the intended modes');
  assert.match(networkDiagnostic, /tls_file_metadata=passed/);
  assert.doesNotMatch(networkDiagnostic, /tls_config=failed/,
    'TLS setup failures must identify the allowlisted command category');
  assert.match(networkDiagnostic, /sslmode=verify-full/);
  assert.match(networkDiagnostic, /test-ca\.crt/);
  assert.match(networkDiagnostic, /serverAuth/);
  assert.match(networkDiagnostic, /subjectAltName=DNS:localhost,IP:127\.0\.0\.1/);
  assert.match(networkDiagnostic, /record_expected "\$\{mode\}_container_running_before_tls" true/);
  assert.match(networkDiagnostic, /record_expected "\$\{mode\}_network_driver_before_tls" bridge/);
  assert.match(networkDiagnostic, /record_expected "\$\{mode\}_network_internal_before_tls" "\$expected_internal"/);
  assert.match(networkDiagnostic, /record_expected "\$\{mode\}_loopback_host_port_binding_before_tls" "127\.0\.0\.1:\$port"/);
  assert.match(networkDiagnostic, /record_expected "\$\{mode\}_docker_port_before_tls" "127\.0\.0\.1:\$port"/);
  assert.match(networkDiagnostic, /record_server_settings "\$mode" before-tls "\$container" off/);
  assert.match(networkDiagnostic, /record_server_settings "\$mode" after-tls "\$container" on/);
  assert.match(networkDiagnostic, /record_ssl_file_settings\(\)[\s\S]*error IS NOT NULL[\s\S]*FROM pg_file_settings WHERE name IN \('ssl', 'ssl_cert_file', 'ssl_key_file'\)/);
  assert.match(networkDiagnostic, /record_ssl_file_settings "\$mode" before-restart "\$container"[\s\S]*record_ssl_file_settings "\$mode" after-restart "\$container"/);
  assert.match(networkDiagnostic, /\[\[ "\$output" == 'TLS_VERIFY_FULL=true' \]\]/);
  assert.match(networkDiagnostic, /bridge_host_protocol_after_tls bridge_docker_port_after_tls/);
  assert.match(networkDiagnostic, /bridge_server_settings_after-tls bridge_tls_verify_full_query/);
  for (const probe of [
    'bridge_tmpfs_configured_before_tls', 'bridge_tmpfs_mounted_before_tls', 'bridge_no_persistent_data_mount_before_tls',
    'bridge_tmpfs_configured_after_tls', 'bridge_tmpfs_mounted_after_tls', 'bridge_no_persistent_data_mount_after_tls'
  ]) assert.ok(networkDiagnostic.includes(probe), `required ephemeral-storage probe ${probe} must be asserted`);
  assert.match(networkDiagnostic, /anonymous_volume_count=/);
  assert.match(networkDiagnostic, /anonymous_volumes_removed=true/);
  assert.match(networkDiagnostic, /docker volume inspect "\$volume_name"/);
  assert.match(networkDiagnostic, /docker rm --force --volumes/);
  assert.doesNotMatch(networkDiagnostic, /--network\s+host|set -x|docker logs|printenv|env\s*\|/);
  const workflowCandidateBuild = workflow.slice(workflow.indexOf('- name: Build candidate inspector image as immutable OCI archive'),
    workflow.indexOf('- name: Install verified Trivy and refresh vulnerability database'));
  assert.match(workflowCandidateBuild, /layout_index_sha256 = 'sha256:' \+ hashlib\.sha256\(layout_index_bytes\)\.hexdigest\(\)/);
  assert.match(workflowCandidateBuild, /layout_descriptor\.get\('digest'\) != image_digest/);
  assert.match(workflowCandidateBuild, /metadata_descriptor\.get\('digest'\) != image_digest/);
  assert.match(workflowCandidateBuild, /image_index = json\.loads\(blob_for\(image_digest\)\)/);
  assert.match(workflowCandidateBuild, /visit\(image_index\)/);
  assert.match(workflowCandidateBuild, /'ociIndexDigest': image_digest, 'ociLayoutIndexSha256': layout_index_sha256/);
  assert.doesNotMatch(workflowCandidateBuild, /calculated_index != image_digest/,
    'Buildx image digest is the descriptor digest, not the hash of the OCI transport index.json');
  assert.match(workflow, /capture_postgres_phase before-tls-ready/);
  assert.match(workflow, /capture_postgres_phase after-tls-ready/);
  assert.match(workflow, /assert_postgres_phase\(\) \{[\s\S]*awk -F= 'NF != 2 \|\| \$2 !~ \/\^0\$\//);
  assert.match(workflow, /capture_postgres_phase before-tls-ready\s+assert_postgres_phase before-tls-ready/);
  assert.match(workflow, /capture_postgres_phase after-tls-ready\s+assert_postgres_phase after-tls-ready/);
  assert.match(workflow, /postgres_process_restart_completed=true/);
  assert.match(workflow, /StartedAt[\s\S]*docker restart "\$container_name"[\s\S]*StartedAt[\s\S]*cmp -s/);
  assert.match(workflow, /probe_expected\(\) \{[\s\S]*container_running true/);
  assert.match(workflow, /probe_expected network_driver bridge docker network inspect/);
  assert.match(workflow, /probe_expected network_internal false docker network inspect/);
  assert.match(workflow, /probe_expected loopback_host_port_binding 127\.0\.0\.1:55432/);
  assert.match(workflow, /probe_expected host_tls_verify_full TLS_VERIFY_FULL=true/);
  assert.match(workflow, /probe_expected postgres_data_tmpfs_configured true docker inspect --format '\{\{if index \.HostConfig\.Tmpfs/);
  assert.match(workflow, /probe_expected postgres_data_tmpfs_mounted true docker exec[\s\S]*\/proc\/mounts/);
  assert.match(workflow, /postgres_data_no_persistent_mount true printf '%s' "\$data_mount_safe"/);
  assert.match(workflow, /expected_count=15[\s\S]*after-tls\*\) expected_count=16/);
  assert.ok(workflow.includes('actual_count="$(wc -l < "$probes" | tr -d \' \')"'));
  assert.match(workflow, /expected_ssl=off[\s\S]*case "\$phase" in after-tls\*\) expected_ssl=on/);
  assert.match(workflow, /state="\$\(docker inspect --format '\{\{\.State\.Health\.Status\}\}' "\$container_name" 2>\/dev\/null \|\| true\)"/);
  assert.doesNotMatch(workflow, /for attempt in \$\(seq 1 90\); do\s+if pg_isready --host 127\.0\.0\.1 --port 55432/);
  assert.match(workflow, /tmpfs_configured="\$\(docker inspect --format '\{\{if index \.HostConfig\.Tmpfs/);
  assert.match(workflow, /tmpfs_mounted=true[\s\S]*data_mount_safe=true[\s\S]*expected_tmpfs_no_docker_volume/);
  assert.match(workflow, /unexpected_task_owned_mount_will_be_removed/);
  assert.ok(workflow.indexOf('docker rm --force --volumes "$container_name"') > workflow.indexOf('unexpected_task_owned_mount_will_be_removed'));
  assert.match(workflow, /pg_isready -h 127\.0\.0\.1 -p 5432/);
  assert.match(workflow, /host_ipv4_tcp timeout 5s bash -c 'exec 3<>\/dev\/tcp\/127\.0\.0\.1\/55432'/);
  assert.match(workflow, /host_postgres_protocol_ready pg_isready/);
  assert.match(workflow, /openssl verify -CAfile/);
  assert.match(workflow, /cmp -s .*cert-public-key\.sha256/);
  assert.match(workflow, /certificate_eku=serverAuth/);
  assert.match(workflow, /network_removed=true/);
  assert.match(workflow, /- name: Remove task-owned PostgreSQL test CA and leaf key material\n\s+if: always\(\)/);
  assert.match(workflow, /private_tls_files_removed=true/);
  assert.ok(workflow.includes('rm -f -- "$RUNNER_TEMP/inspector-pg17-started-at-before-tls-restart.txt" \\\n            "$RUNNER_TEMP/inspector-pg17-started-at-after-tls-restart.txt"'));
  assert.match(workflow, /server\.csr.*server\.ext.*test-ca\.srl/);
  assert.match(workflow, /startup_log="\$RUNNER_TEMP\/inspector-pg17-startup\.log"[\s\S]*rm -f -- "\$startup_log"/);
  assert.match(workflow, /Private TLS temporary directory contains unexpected files; refusing recursive cleanup/);
  assert.match(workflow, /az bicep build[\s\S]*kyc-candidate-inspector-job\.bicep/);
  assert.match(workflow, /PGSSLMODE: verify-full/);

  const productionScanStart = workflow.indexOf('- name: Scan exact OCI image manifest without suppressions');
  const productionScanEnd = workflow.indexOf('- name: Record exact source diff and whitespace check', productionScanStart);
  assert.ok(productionScanStart >= 0 && productionScanEnd > productionScanStart);
  const productionScan = workflow.slice(productionScanStart, productionScanEnd);
  assert.match(productionScan, /--scanners vuln,misconfig,secret/);
  assert.match(productionScan, /raw_dir="\$RUNNER_TEMP\/production-inspector-trivy-private"/);
  assert.match(productionScan, /2>"\$raw_stderr"/);
  assert.match(productionScan, /sanitize-trivy-report\.mjs[\s\S]*"\$raw_report"/);
  assert.ok(productionScan.indexOf('sanitize-trivy-report.mjs') < productionScan.indexOf('rm -f -- "$raw_report" "$raw_stderr"'));
  assert.match(productionScan, /\[ "\$scan_rc" -eq 0 \] && \[ "\$finding_count" -ne 0 \]; then scan_rc=1/);
  assert.doesNotMatch(productionScan, /tee\s+"\$EVIDENCE_DIR\/trivy-scan\.stderr\.log"/);
  assert.match(productionScan, /"\$EVIDENCE_DIR\/scan-result\.json"/);
  assert.match(workflow, /path: \$\{\{ runner\.temp \}\}\/production-inspector-evidence/);
  assert.doesNotMatch(workflow, /path:[^\n]*trivy-report\.json/);

  const candidateScanStart = workflow.indexOf('- name: Scan exact candidate OCI artifact and create a secret-safe SBOM\/report');
  const candidateScanEnd = workflow.indexOf('- name: Upload candidate inspector OCI', candidateScanStart);
  assert.ok(candidateScanStart >= 0 && candidateScanEnd > candidateScanStart);
  const candidateScan = workflow.slice(candidateScanStart, candidateScanEnd);
  assert.match(candidateScan, /"\$trivy_bin" image[\s\S]*--format cyclonedx/);
  assert.doesNotMatch(candidateScan, /(?:^|\n)\s*trivy_bin image/);
  assert.match(candidateScan, /--scanners vuln,misconfig,secret/);
  assert.match(candidateScan, /sanitize-trivy-report\.mjs/);
  assert.ok(candidateScan.indexOf('sanitize-trivy-report.mjs') < candidateScan.indexOf('rm -f "$raw_report" "$raw_stderr"'));
  assert.match(candidateScan, /\[ "\$scan_rc" -eq 0 \] && \[ "\$finding_count" -ne 0 \]; then scan_rc=1/);
  assert.doesNotMatch(candidateScan, /path:[^\n]*raw_report|path:[^\n]*stderr\.log/);
  assert.match(candidateScan, /mkdir -m 700 -p "\$raw_dir"/);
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
