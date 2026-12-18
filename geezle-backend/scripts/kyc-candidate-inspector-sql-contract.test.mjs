import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { classifyCandidateInspectorGuard } from './kyc-candidate-inspector-guard-diagnostic.mjs';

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
  assert.match(inspect, /\\if :kyc_tls_active[\s\S]*?DO \$tls_required\$[\s\S]*?RAISE EXCEPTION 'candidate inspection requires a TLS connection'/);
  assert.doesNotMatch(inspect, /\\quit\s+\d/);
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
  const [setup, bootstrap] = await Promise.all([
    read(resolve(inspectorRoot, 'setup.sql')),
    read(resolve(repositoryRoot, 'deploy/postgres/kyc-candidate-acceptance/bootstrap-roles.sql'))
  ]);
  assert.match(bootstrap, /CREATE ROLE scrolith_kyc_acceptance_runtime NOLOGIN INHERIT/);
  const runtimeRoleGuard = setup.match(/IF \(SELECT ([\s\S]*?) FROM pg_catalog\.pg_roles WHERE oid = runtime_oid\)/);
  assert.ok(runtimeRoleGuard, 'inspector setup must validate the runtime group role attributes');
  assert.match(runtimeRoleGuard[1], /OR NOT rolinherit/,
    'inspector setup must accept the INHERIT runtime group created by candidate bootstrap');
  assert.match(setup, /CREATE ROLE scrolith_kyc_acceptance_inspector NOLOGIN NOINHERIT/);
  assert.match(setup, /CREATE ROLE scrolith_kyc_acceptance_inspector_login NOLOGIN INHERIT CONNECTION LIMIT 1/);
  assert.match(setup, /WITH INHERIT TRUE, SET FALSE, ADMIN FALSE/);
  assert.match(setup, /acldefault\('n'/);
  assert.match(setup, /PUBLIC can read a public-schema relation or column/);
  assert.match(setup, /SECURITY DEFINER/);
  assert.match(setup, /acl\.privilege_type = 'CREATE'/);
  assert.match(setup, /CASE WHEN c\.relkind = 'S' THEN 'S'::"char" ELSE 'r'::"char" END/,
    'the PostgreSQL acldefault catalog kind must have its required one-byte type');
  assert.ok(setup.includes(`COALESCE(p.proacl, pg_catalog.acldefault('f'::"char", p.proowner))`));
  assert.match(setup, /acl\.grantee IN \(inspector_oid, login_oid\)/);
  assert.match(setup, /acl\.privilege_type = 'EXECUTE'/,
    'security-definer access is checked through its ACL without applying a function-only helper to generic catalog rows');
  assert.ok(setup.includes(`COALESCE(c.relacl, pg_catalog.acldefault('s'::"char", c.relowner))`));
  assert.match(setup, /c\.relkind = 'S'/,
    'sequence access is checked from sequence ACLs with the catalog object-kind code');
  assert.doesNotMatch(setup, /has_function_privilege|has_sequence_privilege/,
    'type-specific privilege helpers must not be evaluated while scanning mixed catalog objects');
  assert.equal((setup.match(/IF pg_catalog\.pg_has_role\((?:login_oid|inspector_oid), '(?:scrolith_kyc_acceptance_runtime|scrolith_kyc_acceptance_migrator|azure_pg_admin)', 'MEMBER'\) THEN/g) ?? []).length, 6,
    'each forbidden runtime, migrator, and Azure administrator membership path must remain a separate fail-closed assertion');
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
  assert.match(rollback, /n\.nspname = 'public' AND c\.oid <> ledger_oid[\s\S]*?has_table_privilege\(inspector_oid, c\.oid/,
    'rollback must reject relation-level access outside the migration ledger before revoking the ledger grant');
  assert.match(rollback, /n\.nspname = 'public' AND c\.oid <> ledger_oid[\s\S]*?has_column_privilege\(inspector_oid, c\.oid/,
    'rollback must reject direct or inherited application-column access before revoking the ledger grant');
  assert.match(rollback, /has_column_privilege\('scrolith_kyc_acceptance_inspector_login', c\.oid/,
    'rollback must evaluate effective access for the actual login principal too');
  assert.match(rollback, /has_sequence_privilege[\s\S]*?has_function_privilege[\s\S]*?has_database_privilege[\s\S]*?has_schema_privilege/,
    'rollback must reject other public-object access paths before changing the ledger ACL');
  assert.match(rollback, /REVOKE SELECT \(migration_name, finished_at, rolled_back_at\)/);
  assert.match(rollback, /BEGIN;/);
  assert.match(rollback, /COMMIT;/);
  assert.doesNotMatch(rollback, /^\s*(?:DROP TABLE|DELETE FROM|TRUNCATE)\b/im);
});

test('candidate rollback rejection preserves unexpected KYC and intended ledger ACLs', async () => {
  const [rollback, harness] = await Promise.all([
    read(resolve(inspectorRoot, 'rollback-ledger.sql')),
    read(resolve(backendRoot, 'scripts/kyc-candidate-inspector-postgres17.test.mjs'))
  ]);
  assert.match(rollback, /candidate inspector ledger ACL is partial or unexpected; no rollback was applied/);
  assert.match(harness, /reject ledger rollback while inspector login retains direct KYC access[\s\S]*?rollback_acl_state_rejected[\s\S]*?verify rejected rollback leaves unexpected KYC access untouched[\s\S]*?assert\.equal\(unexpectedKycAccessPreserved, 'true'\)[\s\S]*?verify rejected rollback preserved all intended ledger grants[\s\S]*?assert\.equal\(grantStillIntact, 'true\|true\|true'\)/,
    'the disposable PG17 case must prove a rejected rollback changes neither the unexpected app ACL nor the ledger grant');
});

test('ledger grant and rollback validate the dedicated login then activate the NOLOGIN group', async () => {
  const [grant, rollback, harness] = await Promise.all([
    read(resolve(inspectorRoot, 'grant-ledger.sql')),
    read(resolve(inspectorRoot, 'rollback-ledger.sql')),
    read(resolve(backendRoot, 'scripts/kyc-candidate-inspector-postgres17.test.mjs'))
  ]);
  for (const [name, sql] of [['grant', grant], ['rollback', rollback]]) {
    assert.match(sql, /DO \$login_identity\$[\s\S]*?session_user <> 'scrolith_kyc_acceptance_migrator_login'[\s\S]*?\$login_identity\$;/,
      `${name} must reject sessions not authenticated as the dedicated migrator login`);
    assert.ok(sql.indexOf('DO $login_identity$') < sql.indexOf('SET ROLE scrolith_kyc_acceptance_migrator;'));
    assert.ok(sql.indexOf('SET ROLE scrolith_kyc_acceptance_migrator;') < sql.indexOf('BEGIN;'),
      `${name} must activate the group before its mutation transaction`);
    assert.ok(sql.indexOf('pg_stat_ssl') < sql.indexOf('SET ROLE scrolith_kyc_acceptance_migrator;'),
      `${name} must verify TLS as the authenticated login before changing current_user`);
  }
  assert.match(harness, /function migratorRoleArgs\(extra\)[\s\S]*?return \['-c', 'SET ROLE scrolith_kyc_acceptance_migrator', \.\.\.extra\]/);
  assert.match(harness, /parseCandidateInspectorIdentityContext\(migratorLoginContext, 5\)[\s\S]*summary\.migratorSession = migratorDatabase === undefined[\s\S]*assert\.equal\(migratorDatabase, database\)[\s\S]*assert\.equal\(migratorTls, 'true'\)/,
    'the sanitized live database, login, and TLS state must be retained before target assertions run');
  assert.doesNotMatch(harness, /PGOPTIONS:\s*['"]-c role=scrolith_kyc_acceptance_migrator/,
    'the startup option must not be used to select the group role');
  const migratorCalls = harness.split(/\r?\n/).filter((line) => line.includes('runPsql(psqlPath,') && line.includes('migratorEnv'));
  assert.ok(migratorCalls.length > 0);
  assert.ok(migratorCalls.every((line) => (
    line.includes('migratorRoleArgs([') ||
    line.includes('verify migrator login database, server, authenticated role, and TLS before ledger grant') ||
    line.includes("['-f', resolve(inspectorRoot, 'grant-ledger.sql')") ||
    line.includes("['-f', resolve(inspectorRoot, 'rollback-ledger.sql')")
  )),
    'standalone migrator operations activate the group and guarded scripts self-activate after login verification');
  for (const sqlFile of ['grant-ledger.sql', 'rollback-ledger.sql']) {
    assert.match(harness, new RegExp(`\\['-f', resolve\\(inspectorRoot, '${sqlFile}'\\)\\]`),
      `${sqlFile} must be executed by the dedicated migrator login`);
  }
  assert.match(rollback, /current_user <> 'scrolith_kyc_acceptance_migrator'/,
    'rollback must retain its current-role guard');
});

test('candidate inspector uses an inherit-only NOLOGIN group without SET ROLE capability', async () => {
  const [setup, harness] = await Promise.all([
    read(resolve(inspectorRoot, 'setup.sql')),
    read(resolve(backendRoot, 'scripts/kyc-candidate-inspector-postgres17.test.mjs'))
  ]);
  assert.match(setup, /CREATE ROLE scrolith_kyc_acceptance_inspector NOLOGIN NOINHERIT/);
  assert.match(setup, /GRANT scrolith_kyc_acceptance_inspector TO scrolith_kyc_acceptance_inspector_login\s+WITH INHERIT TRUE, SET FALSE, ADMIN FALSE/);
  assert.match(setup, /candidate inspector login must not be a runtime member/);
  assert.match(setup, /candidate inspector login must not be a migrator member/);
  assert.match(harness, /deny assumption of runtime role/);
  assert.match(harness, /deny assumption of migrator role/);
  assert.match(harness, /deny assumption of Azure administrator role/);
  assert.match(harness, /assert\.match\(reportOutput, \/transaction_read_only\\\|on\//);
});

test('candidate PG17 diagnostics expose only fixed allowlisted SQL guard categories', () => {
  assert.equal(
    classifyCandidateInspectorGuard('ERROR: P0001: candidate ledger grant requires the named PostgreSQL 17 database'),
    'grant_database_or_server_version'
  );
  assert.equal(
    classifyCandidateInspectorGuard('ERROR: P0001: candidate inspector has unexpected relation privileges before the ledger grant'),
    'grant_inspector_privilege_drift'
  );
  const marker = 'PRIVATE_SQL_ERROR_TEXT_MUST_NOT_ESCAPE';
  assert.equal(classifyCandidateInspectorGuard(`ERROR: P0001: ${marker}`), null);
  assert.equal(JSON.stringify(classifyCandidateInspectorGuard(`ERROR: P0001: ${marker}`)).includes(marker), false);
});

test('candidate PG17 harness verifies the exact migrator target and both role identities before grant SQL', async () => {
  const harness = await read(resolve(backendRoot, 'scripts/kyc-candidate-inspector-postgres17.test.mjs'));
  assert.match(harness, /verify migrator login database, server, authenticated role, and TLS before ledger grant/);
  assert.match(harness, /verify psql role transition on the same authenticated session/);
  assert.match(harness, /parseCandidateInspectorIdentityContext\(migratorGroupContext, 4\)[\s\S]*summary\.migratorRoleTransition = roleDatabase === undefined[\s\S]*assert\.equal\(roleDatabase, database\)[\s\S]*assert\.equal\(roleSessionUser, 'scrolith_kyc_acceptance_migrator_login'\)[\s\S]*assert\.equal\(roleCurrentUser, 'scrolith_kyc_acceptance_migrator'\)/,
    'the verified same-session group transition must be summarized before its assertions can fail');
  assert.match(harness, /sqlGuard, connectionFailure/);
});

test('credential enablement is separate and disablement does not terminate sessions', async () => {
  const [enable, disable, cleanup, setup] = await Promise.all([
    read(resolve(inspectorRoot, 'enable-login.sql')),
    read(resolve(inspectorRoot, 'disable-login.sql')),
    read(resolve(inspectorRoot, 'cleanup-roles.sql')),
    read(resolve(inspectorRoot, 'setup.sql'))
  ]);
  assert.match(enable, /ALTER ROLE scrolith_kyc_acceptance_inspector_login LOGIN/);
  assert.match(enable, /inspector_valid_until is required/);
  assert.match(enable, /\\if :\{\?inspector_valid_until\}[\s\S]*?DO \$missing_parameter\$[\s\S]*?RAISE EXCEPTION 'inspector_valid_until is required/);
  assert.match(enable, /interval '5 minutes'/);
  assert.match(enable, /interval '2 hours'/);
  assert.match(enable, /DO \$invalid_validity\$[\s\S]*?RAISE EXCEPTION 'inspector_valid_until is outside/);
  assert.doesNotMatch(enable, /\\quit\s+\d/);
  assert.match(enable, /LOGIN CONNECTION LIMIT 1 VALID UNTIL :'inspector_valid_until'/);
  assert.match(enable, /IF \(SELECT rolcanlogin OR rolsuper[\s\S]*?FROM pg_catalog\.pg_roles WHERE oid = group_oid\)[\s\S]*?candidate inspector group has unexpected role attributes/);
  assert.match(enable, /IF \(SELECT rolcanlogin OR rolconnlimit <> 1 OR rolsuper[\s\S]*?FROM pg_catalog\.pg_roles WHERE oid = login_oid\)[\s\S]*?candidate inspector login has unexpected attributes or connection limit/);
  assert.doesNotMatch(enable, /rolconnlimit <> 1[^;]*FROM pg_catalog\.pg_roles WHERE oid = group_oid/,
    'the one-connection limit belongs to the LOGIN principal; the NOLOGIN group has no connection to constrain');
  assert.match(setup, /CREATE ROLE scrolith_kyc_acceptance_inspector_login NOLOGIN INHERIT CONNECTION LIMIT 1/);
  assert.match(enable, /rolvaliduntil/);
  assert.match(enable, /IF NOT \(SELECT rolcanlogin AND rolconnlimit = 1 AND rolvaliduntil > clock_timestamp\(\)[\s\S]*?FROM pg_catalog\.pg_roles\s+WHERE rolname = 'scrolith_kyc_acceptance_inspector_login'\)/,
    'the post-enable role assertion must query the role catalog explicitly');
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
  assert.match(loginHarness, /steps\?\.push\(\{ label, exitCode, expectedFailure: Boolean\(expectFailure\), sqlState, sqlContextLine: sqlContext\?\.line \?\? null, sqlContextOperation: sqlContext\?\.operation \?\? null, undefinedFunction, sqlPhase, sqlGuard, connectionFailure \}\)/,
    'the disposable PostgreSQL harness must record the declared expected-failure option without referencing an undefined variable');
  assert.match(loginHarness, /function safeSqlContext\(stderr\)[\s\S]*?return match \? \{ line: Number\(match\[1\]\), operation: match\[2\] \} : null/,
    'the harness may retain only an allowlisted PL/pgSQL operation and numeric line for a safe SQL failure location');
  assert.match(loginHarness, /RAISE\|IF\|SQL statement\|assignment\|PERFORM\|EXECUTE\|RETURN/);
  assert.match(loginHarness, /function safeSqlPhase\(stdout\)[\s\S]*?SCROLITH_INSPECTOR_PHASE preflight[\s\S]*?privilege-assertions/,
    'the harness may retain only a fixed allowlisted setup phase marker');
  assert.match(loginHarness, /function safeConnectionFailure\(stderr\)[\s\S]*?role_login_disabled[\s\S]*?: null/,
    'connection diagnostics must be reduced to a fixed safe classification');
  assert.equal((loginHarness.match(/assert\.ok\(\['role_login_disabled', 'password_authentication_rejected'\]\.includes\(steps\.at\(-1\)\.connectionFailure\)\)/g) || []).length, 2,
    'both NOLOGIN connection checks must verify a safe authentication denial while the database role state is asserted separately');
  for (const phase of ['preflight', 'role-creation', 'base-grants', 'privilege-assertions']) {
    assert.ok(setup.includes(`\\echo SCROLITH_INSPECTOR_PHASE ${phase}`), `setup must emit the fixed ${phase} diagnostic marker`);
  }
  assert.match(loginHarness, /function safeUndefinedFunction\(stderr, sqlState\)[\s\S]*?return match \? match\[1\] : null/,
    'the harness may retain only a strictly parsed undefined-function identifier for SQLSTATE 42883');
  assert.match(loginHarness, /sqlState !== '42883'/);
  assert.doesNotMatch(loginHarness, /stderr\s*:\s*result\.stderr|console\.(?:log|error)\([^\n]*stderr/,
    'server diagnostics must not be copied to test evidence or console output');
  assert.match(loginHarness, /VERBOSITY=verbose/);
  assert.match(loginHarness, /PL\/pgSQL \$\{sqlContext\.operation\} line \$\{sqlContext\.line\}/);
  assert.doesNotMatch(loginHarness, /stderr\s*:\s*result\.stderr|console\.(?:log|error)\([^\n]*stderr/,
    'server diagnostics must not be copied to test evidence or console output');
  assert.match(loginHarness, /set ephemeral SCRAM password/);
  assert.match(loginHarness, /reject an incorrect synthetic SCRAM password/);
  assert.match(loginHarness, /reject an expired synthetic SCRAM password/);
  assert.match(loginHarness, /reject an incorrect synthetic SCRAM password'[\s\S]*?connectionFailure, 'password_authentication_rejected'/);
  assert.match(loginHarness, /reject an expired synthetic SCRAM password'[\s\S]*?connectionFailure, 'password_authentication_rejected'/);
  assert.match(loginHarness, /enforce one-connection limit while an inspector session is active/);
  assert.match(loginHarness, /verify only the inspector LOGIN role has the one-connection limit/);
  assert.match(loginHarness, /reject login enablement when the LOGIN role exceeds one connection/);
  assert.match(loginHarness, /enable_login_role_attributes/);
  assert.match(loginHarness, /enforce one-connection limit while an inspector session is active'[\s\S]*?connectionFailure, 'role_connection_limit_reached'/);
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
  assert.match(workflow, /probe_expected server_settings "\*\|5432\|\$expected_ssl\|\$expected_ssl_source"/);
  assert.match(workflow, /probe_expected host_tls_verify_full TLS_VERIFY_FULL=true/);
  assert.match(workflow, /probe_expected postgres_process postgres/);
  assert.match(workflow, /probe_expected container_running true/);
  assert.match(workflow, /Refusing cleanup because task ownership labels do not match/);
  assert.match(workflow, /Task-owned PostgreSQL container remains after cleanup/);
  assert.doesNotMatch(workflow, /--network\s+host|--publish\s+(?!127\.0\.0\.1:)[0-9]+:/);
  assert.doesNotMatch(workflow, /postgres-container\.log|docker logs "\$\(cat/);
  assert.match(workflow, /--publish 127\.0\.0\.1:55432:5432[\s\S]*POSTGRES_HOST_AUTH_METHOD=trust/);
  assert.doesNotMatch(workflow, /--tmpfs \/var\/lib\/postgresql\/data/);
  assert.match(workflow, /data_mount_type=volume[\s\S]*data_volume_id=%s/);
  assert.ok(workflow.includes("mapfile -t attached_volume_names < <(sed '/^$/d' \"$RUNNER_TEMP/inspector-pg17-anonymous-volume-names\")"),
    'volume count validation must ignore only blank lines added by formatted Docker output');
  assert.equal((workflow.match(/mapfile -t attached_volume_names < <\(sed '\/\^\$\/d' "\$volume_file"\)/g) || []).length, 2,
    'container and volume cleanup must use the same blank-line normalization');
  assert.ok(workflow.includes('[ "${#attached_volume_names[@]}" -eq 1 ]'));
  assert.ok(workflow.includes('[ "${attached_volume_names[0]}" = "$data_volume_name" ]'));
  assert.match(workflow, /docker rm --force "\$container_name"[\s\S]*docker volume rm "\$expected_data_volume"/);
  assert.match(workflow, /volume_users="\$\(docker container ls --all --quiet --filter "volume=\$expected_data_volume"\)"[\s\S]*Refusing to remove a volume still attached to a container/);
  assert.match(workflow, /postgres-attached-volume-cleanup\.txt/);
  assert.match(workflow, /state="\$\(docker inspect --format '\{\{\.State\.Health\.Status\}\}' "\$container_name" 2>\/dev\/null \|\| true\)"/);
  assert.match(workflow, /postgres-effective-server-settings\.txt/);
  assert.match(workflow, /postgres-server-certificate-file-ownership\.txt/);
  assert.match(workflow, /postgres-tls-startup-check\.txt/);
  assert.match(workflow, /SELECT current_setting\('listen_addresses'\)[\s\S]*pg_settings WHERE name='ssl'[\s\S]*postgres-listen-config-\$phase\.txt/);
  assert.match(workflow, /ALTER SYSTEM SET ssl = 'on'[\s\S]*count\(\*\)=3 AND bool_and\(applied\) AND bool_and\(error IS NULL\)[\s\S]*FROM pg_file_settings[\s\S]*docker restart "\$container_name"/);
  assert.match(workflow, /--command="ALTER SYSTEM SET ssl = 'on'"\s+docker exec[\s\S]*--command="ALTER SYSTEM SET ssl_cert_file = 'server\.crt'"\s+docker exec[\s\S]*--command="ALTER SYSTEM SET ssl_key_file = 'server\.key'/);
  assert.doesNotMatch(workflow, /ALTER SYSTEM SET ssl = 'on'; ALTER SYSTEM/,
    'each ALTER SYSTEM statement must be sent in a separate PostgreSQL request');
  assert.match(workflow, /postgres_process_restart_completed=true/);
  assert.match(workflow, /inspector-pg17-postmaster-start-before\.txt[\s\S]*inspector-pg17-postmaster-start-after\.txt/);
  assert.match(workflow, /pg_settings WHERE name='ssl'/);
  assert.match(workflow, /--interactive --user postgres "\$container_name"[\s\S]*cat > \/var\/lib\/postgresql\/data\/server\.crt[\s\S]*cat > \/var\/lib\/postgresql\/data\/server\.key/);
  assert.match(workflow, /hostssl all scrolith_kyc_acceptance_inspector_login 0\.0\.0\.0\/0 scram-sha-256/);
  assert.match(workflow, /ALTER SYSTEM SET password_encryption = 'scram-sha-256'/);
  assert.match(workflow, /SELECT pg_reload_conf\(\)" \| grep -qx t/,
    'configuration reload must fail closed on the boolean result without a constant-foldable division-by-zero sentinel');
  assert.doesNotMatch(workflow, /pg_reload_conf\(\) THEN 1 ELSE 1\/0/,
    'reload validation must not use an unreachable literal division by zero');
  assert.equal((workflow.match(/PGSSLROOTCERT: .*test-ca\.crt/g) || []).length, 2);
  const clientInstallPosition = workflow.indexOf('Install PostgreSQL client for bounded host-side probes');
  const topologyComparePosition = workflow.indexOf('Compare disposable PostgreSQL internal and bridge loopback topologies');
  assert.ok(clientInstallPosition >= 0 && topologyComparePosition > clientInstallPosition, 'host psql probes run after the client is installed');
  const networkDiagnostic = await read(resolve(backendRoot, 'scripts/kyc-candidate-inspector-network-diagnostic.sh'));
  const topologyBody = networkDiagnostic.match(/probe_topology\(\) \{([\s\S]*?)\n\}/)?.[1];
  assert.ok(topologyBody, 'network comparison must retain its topology probe function');
  assert.match(topologyBody, /local mode=\$1 port=\$2 network container[\s\S]*network="scrolith-pg-netdiag-\$\{mode\}-\$\{run_id\}-\$\{attempt\}"\n\s*container="scrolith-pg-netdiag-\$\{mode\}-\$\{run_id\}-\$\{attempt\}"/,
    'variables must be assigned before dependent expansions under set -u');
  assert.match(networkDiagnostic, /\[\[ "\$mode" == internal \]\] && extra\+=\(--internal\)/);
  assert.match(networkDiagnostic, /printf '%s_network_create=0\\n' "\$mode"[\s\S]*printf '%s_container_create=0\\n' "\$mode"[\s\S]*printf '%s_data_volume_identity=0\\n' "\$mode"/,
    'successful setup layers must be recorded so first-failure diagnostics identify the actual failing connection layer');
  assert.match(networkDiagnostic, /--publish "127\.0\.0\.1:\$\{port\}:5432"/);
  assert.doesNotMatch(networkDiagnostic, /--tmpfs \/var\/lib\/postgresql\/data/);
  assert.match(networkDiagnostic, /data_mount=.*Destination "\/var\/lib\/postgresql\/data"[\s\S]*data-volume/);
  assert.match(networkDiagnostic, /docker restart[\s\S]*postmaster-before[\s\S]*postmaster-after/);
  assert.match(networkDiagnostic, /run_safe_command\(\)[\s\S]*failure_class=\$\(classify_safe_command_failure/);
  assert.match(networkDiagnostic, /classify_safe_command_failure\(\)[\s\S]*permission_denied[\s\S]*target_missing[\s\S]*identity_missing[\s\S]*read_only_filesystem[\s\S]*storage_exhausted[\s\S]*unclassified/);
  const safeCommandBody = networkDiagnostic.match(/run_safe_command\(\) \{([\s\S]*?)\n\}/)?.[1];
  assert.ok(safeCommandBody, 'TLS command wrapper must remain explicit and reviewable');
  assert.match(safeCommandBody, /error_file="\$private_tmp\/\$\{mode\}-\$\{category\}\.stderr"/);
  assert.match(safeCommandBody, /timeout 10s "\$@" >\/dev\/null 2>"\$error_file"/);
  assert.match(safeCommandBody, /classify_safe_command_failure "\$error_file"/);
  assert.match(safeCommandBody, /rm -f -- "\$error_file"[\s\S]*_%s_class=%s/);
  assert.doesNotMatch(safeCommandBody, /cat "\$error_file"|cp .*error_file|tee .*error_file/,
    'raw TLS command errors must not enter CI logs or uploaded evidence');
  for (const category of ['certificate_hostname', 'certificate_ip', 'certificate_trust']) {
    assert.match(networkDiagnostic, new RegExp(`run_safe_command "\\$mode" ${category}`));
  }
  assert.match(networkDiagnostic, /bridge_certificate_trust=0/);
  assert.match(topologyBody, /--interactive --user postgres "\$container"[\s\S]*cat > \/var\/lib\/postgresql\/data\/server\.crt[\s\S]*cat > \/var\/lib\/postgresql\/data\/server\.key/);
  assert.match(topologyBody, /stat -c '%U:%G:%a' \/var\/lib\/postgresql\/data\/server\.crt \/var\/lib\/postgresql\/data\/server\.key/);
  assert.doesNotMatch(networkDiagnostic, /tls_config=failed/,
    'TLS setup failures must identify the allowlisted command category');
  assert.match(networkDiagnostic, /sslmode=verify-full/);
  assert.match(networkDiagnostic, /test-ca\.crt/);
  assert.match(networkDiagnostic, /serverAuth/);
  assert.match(networkDiagnostic, /subjectAltName=DNS:localhost,IP:127\.0\.0\.1/);
  assert.match(networkDiagnostic, /record_expected "\$\{mode\}_container_running_before_tls" true/);
  assert.match(networkDiagnostic, /record_expected "\$\{mode\}_network_driver_before_tls" bridge/);
  assert.ok(networkDiagnostic.includes('network_internal_before_tls'));
  assert.ok(networkDiagnostic.includes('internal_expected'));
  assert.match(networkDiagnostic, /record_expected "\$\{mode\}_loopback_host_binding_requested_before_tls" "127\.0\.0\.1:\$port"/);
  assert.match(networkDiagnostic, /record_expected "\$\{mode\}_docker_port_before_tls" "127\.0\.0\.1:\$port"/);
  assert.match(networkDiagnostic, /record_server_settings "\$mode" before-tls "\$container" off/);
  assert.match(networkDiagnostic, /record_server_settings "\$mode" after-tls "\$container" on/);
  assert.match(networkDiagnostic, /ALTER SYSTEM SET ssl='on'[\s\S]*docker restart "\$container"/);
  assert.match(networkDiagnostic, /record_expected "\$\{mode\}_ssl_configuration_applied" t[\s\S]*count\(\*\)=3 AND bool_and\(applied\) AND bool_and\(error IS NULL\) AND bool_and\(CASE name WHEN 'ssl' THEN setting='on' WHEN 'ssl_cert_file' THEN setting='server\.crt' WHEN 'ssl_key_file' THEN setting='server\.key' ELSE false END\) FROM pg_file_settings/);
  assert.doesNotMatch(networkDiagnostic, /ssl_pending_restart|ssl_pre_restart_state|pending_restart/);
  assert.match(networkDiagnostic, /process_restart_proven=0/);
  assert.match(networkDiagnostic, /\[\[ "\$output" == TLS_VERIFY_FULL=true \]\]/);
  assert.ok(networkDiagnostic.includes('bridge_host_protocol_after_tls'));
  assert.ok(networkDiagnostic.includes('bridge_docker_port_after_tls'));
  assert.match(networkDiagnostic, /first_failed_probe\(\)/);
  assert.match(networkDiagnostic, /first_failed_layer_before_tls=%s\\n%s_first_failed_layer_after_tls=%s/);
  const preTlsSummary = networkDiagnostic.slice(
    networkDiagnostic.indexOf('pre_tls_first=$(first_failed_probe'),
    networkDiagnostic.indexOf('post_tls_first=$(first_failed_probe')
  );
  const bindingLabel = preTlsSummary.indexOf('"${mode}_loopback_host_binding_requested_before_tls"');
  const publishedPortLabel = preTlsSummary.indexOf('"${mode}_docker_port_before_tls"');
  const hostTcpLabel = preTlsSummary.indexOf('"${mode}_host_tcp_before_tls"');
  assert.ok(bindingLabel >= 0 && publishedPortLabel > bindingLabel && hostTcpLabel > publishedPortLabel,
    'the first-failure summary must use emitted probe labels and test requested binding, published port, then host TCP');
  assert.doesNotMatch(preTlsSummary, /loopback_host_port_binding_requested_before_tls/,
    'a misspelled label must not hide the first failing network layer');
  const networkProbeOrder = networkDiagnostic.slice(
    networkDiagnostic.indexOf('record_expected "${mode}_docker_port_before_tls"'),
    networkDiagnostic.indexOf('record_server_settings "$mode" before-tls')
  );
  assert.ok(networkProbeOrder.indexOf('docker port "$container" 5432/tcp')
    < networkProbeOrder.indexOf('record_probe "${mode}_host_tcp_before_tls"'),
  'actual Docker publication must be recorded before the dependent host TCP probe');
  assert.match(networkDiagnostic, /run_safe_command\(\)[\s\S]*classify_safe_command_failure[\s\S]*rm -f -- "\$error_file"[\s\S]*_class=%s/);
  assert.match(networkDiagnostic, /run_safe_command "\$mode" pg_hba_tls_rule docker exec --user root/);
  assert.match(networkDiagnostic, /run_safe_command "\$mode" set_ssl docker exec --user postgres[\s\S]*-c "ALTER SYSTEM SET ssl='on'"/);
  assert.match(networkDiagnostic, /run_safe_command "\$mode" set_ssl_cert_file docker exec --user postgres[\s\S]*-c "ALTER SYSTEM SET ssl_cert_file='server\.crt'"/);
  assert.match(networkDiagnostic, /run_safe_command "\$mode" set_ssl_key_file docker exec --user postgres[\s\S]*-c "ALTER SYSTEM SET ssl_key_file='server\.key'"/);
  const postTlsSummary = networkDiagnostic.slice(networkDiagnostic.indexOf('post_tls_first=$(first_failed_probe'));
  const hbaFailurePosition = postTlsSummary.indexOf('"${mode}_pg_hba_tls_rule"');
  const postTlsHealthPosition = postTlsSummary.indexOf('"${mode}_container_healthy_after_tls"');
  assert.notEqual(postTlsSummary.indexOf('"${mode}_set_ssl"'), -1);
  assert.notEqual(postTlsSummary.indexOf('"${mode}_set_ssl_cert_file"'), -1);
  assert.notEqual(postTlsSummary.indexOf('"${mode}_set_ssl_key_file"'), -1);
  assert.notEqual(hbaFailurePosition, -1);
  assert.notEqual(postTlsHealthPosition, -1);
  assert.ok(hbaFailurePosition < postTlsHealthPosition);
  assert.match(networkDiagnostic, /bridge_tls_verify_full_query=0/);
  assert.match(networkDiagnostic, /anonymous_volume_removed=/);
  assert.match(networkDiagnostic, /docker volume inspect "\$volume_name"/);
  assert.match(networkDiagnostic, /docker volume rm "\$volume_name"/);
  assert.match(networkDiagnostic, /containers_removed=/);
  assert.match(networkDiagnostic, /networks_removed=/);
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
  assert.match(workflow, /tls_configuration_file_values_verified=true/);
  assert.match(workflow, /count\(\*\)=3 AND bool_and\(applied\) AND bool_and\(error IS NULL\) AND bool_and\(CASE name WHEN 'ssl' THEN setting='on' WHEN 'ssl_cert_file' THEN setting='server\.crt' WHEN 'ssl_key_file' THEN setting='server\.key' ELSE false END\)/);
  assert.doesNotMatch(workflow, /pending_restart|pre_restart_ssl_state|postgres-tls-pre-restart-state\.txt/);
  assert.match(workflow, /docker restart "\$container_name"[\s\S]*cmp -s "\$RUNNER_TEMP\/inspector-pg17-container-start-before\.txt"[\s\S]*cmp -s "\$RUNNER_TEMP\/inspector-pg17-postmaster-start-before\.txt"[\s\S]*postgres_process_restart_completed=true/);
  assert.doesNotMatch(workflow, /postgres_tls_enabled_at_process_start=true|--tmpfs \/var\/lib\/postgresql\/data/);
  assert.match(workflow, /probe_expected\(\) \{[\s\S]*container_running true/);
  assert.match(workflow, /probe_expected network_driver bridge docker network inspect/);
  assert.match(workflow, /probe_expected network_internal false docker network inspect/);
  assert.match(workflow, /probe_expected loopback_host_port_binding 127\.0\.0\.1:55432/);
  assert.match(workflow, /probe_expected host_tls_verify_full TLS_VERIFY_FULL=true/);
  assert.match(workflow, /probe_expected postgres_data_volume_type volume docker inspect/);
  assert.match(workflow, /probe_expected postgres_data_volume_id "\$data_volume_name" docker inspect/);
  assert.match(workflow, /probe_expected postgres_data_volume_exists "\$data_volume_name" docker volume inspect/);
  assert.match(workflow, /expected_count=15[\s\S]*after-tls\*\) expected_count=16/);
  assert.ok(workflow.includes('actual_count="$(wc -l < "$probes" | tr -d \' \')"'));
  assert.match(workflow, /expected_ssl=off[\s\S]*case "\$phase" in after-tls\*\) expected_ssl=on/);
  assert.match(workflow, /state="\$\(docker inspect --format '\{\{\.State\.Health\.Status\}\}' "\$container_name" 2>\/dev\/null \|\| true\)"/);
  assert.doesNotMatch(workflow, /for attempt in \$\(seq 1 90\); do\s+if pg_isready --host 127\.0\.0\.1 --port 55432/);
  assert.match(workflow, /expected_data_volume="\$\(cat "\$RUNNER_TEMP\/inspector-pg17-data-volume-name"\)"[\s\S]*docker rm --force "\$container_name"[\s\S]*docker volume rm "\$expected_data_volume"/);
  assert.match(workflow, /Refusing cleanup because the task container has an unexpected attached volume set/);
  assert.match(workflow, /pg_isready -h 127\.0\.0\.1 -p 5432/);
  assert.match(workflow, /host_ipv4_tcp timeout 5s bash -c 'exec 3<>\/dev\/tcp\/127\.0\.0\.1\/55432'/);
  assert.match(workflow, /host_postgres_protocol_ready pg_isready/);
  assert.match(workflow, /openssl verify -CAfile/);
  assert.match(workflow, /cmp -s .*cert-public-key\.sha256/);
  assert.match(workflow, /certificate_eku=serverAuth/);
  assert.match(workflow, /network_removed=true/);
  assert.match(workflow, /- name: Remove task-owned PostgreSQL test CA and leaf key material\n\s+if: always\(\)/);
  assert.match(workflow, /private_tls_files_removed=true/);
  assert.match(workflow, /server_files="\$tls_dir\/server-files"[\s\S]*rm -f -- "\$server_files\/server\.crt" "\$server_files\/server\.key"[\s\S]*rmdir -- "\$server_files"/);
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


test('candidate inspector Dockerfile pins signed Alpine r35 BusyBox packages by SHA-512', async () => {
  const dockerfile = await read(resolve(repositoryRoot, 'deploy/postgres/kyc-candidate-acceptance/inspector/Dockerfile'));
  const packageHashes = {
    busybox_sha512: 'df847edccc5161e004e9253ee97d001ab8e8b5c41436cbb6de997f6b85bc091a624328e01a6b5b85176d1a77187aa7ff67f4e4565b5357c805cd57ace5413fea',
    busybox_binsh_sha512: '5f07a57e45edbcbf7dd59c6430189e43f10952965be10122187e9f5230192569750ac815bf0459f1f677fa64655d0ca00202977923fa64b207da9bc94ca32cbc',
    ssl_client_sha512: '40baa2d935b9e6be083e14d1d7f42fee55f5fd618c3852272ca8da049e6ca4d5693dfffe9231d01b7dcf4083327fe8a1d0c1bdbe1118976e65974dbffb3b4705'
  };

  assert.match(dockerfile, /FROM alpine:3\.24\.4@sha256:[a-f0-9]{64}/);
  assert.match(dockerfile, /package_repository='https:\/\/dl-cdn\.alpinelinux\.org\/alpine\/v3\.24\/main\/x86_64'/);
  assert.match(dockerfile, /busybox_version='1\.37\.0-r35'/);
  for (const [name, sha512] of Object.entries(packageHashes)) {
    assert.match(dockerfile, new RegExp(`\\b${name}='${sha512}'`));
    assert.match(dockerfile, new RegExp(`printf '%s  %s\\\\n' "\\$${name}"`));
  }

  const packageInstall = dockerfile.match(/apk add --no-cache "postgresql17-client=[\\s\\S]*?;/)?.[0];
  assert.ok(packageInstall, 'the candidate client package install must be present');
  for (const packagePath of ['busybox.apk', 'busybox-binsh.apk', 'ssl_client.apk']) {
    assert.ok(packageInstall.includes(`"$apk_dir/${packagePath}"`), `package install must include ${packagePath}`);
  }
  assert.doesNotMatch(dockerfile, /--allow-untrusted|--no-check-certificate/);
  for (const packageName of ['busybox', 'busybox-binsh', 'ssl_client']) {
    assert.match(dockerfile, new RegExp(`assert_apk_version ${packageName} "\\$busybox_version"`));
  }
});
