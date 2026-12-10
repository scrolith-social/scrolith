import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

const load = async (path) => readFile(new URL(path, import.meta.url), 'utf8');
const ci = await load('../.github/workflows/ci.yml');
const secretsCi = await load('../.github/workflows/ci-secrets.yml');
const backend = await load('../.github/workflows/backend-candidate-validation.yml');
const remoteValidation = await load('../.github/workflows/scrolith-authorized-remote-validation.yml');
const auditRunner = await load('./run-npm-audit-scopes.mjs');

function jobBlock(workflow, name) {
  const lines = workflow.split(/\r?\n/);
  const start = lines.findIndex((line) => line === `  ${name}:`);
  assert.notEqual(start, -1, `job ${name} must exist`);
  let end = lines.findIndex((line, index) => index > start && /^  [A-Za-z0-9_-]+:\s*$/.test(line));
  if (end === -1) end = lines.length;
  return lines.slice(start, end).join('\n');
}

test('general CI uses supported pinned Node LTS and checks lockfile engines strictly', () => {
  const validate = jobBlock(ci, 'validate');
  assert.match(validate, /node:\s*\['24\.23\.0',\s*'26\.14\.0'\]/);
  assert.match(validate, /npm ci --engine-strict/);
  assert.doesNotMatch(validate, /node-version:\s*['"]?18|node-version:\s*['"]?20/);
});

test('PR validation is read-only, credential-free, and checks the pinned test-source snapshot', () => {
  const validate = jobBlock(ci, 'validate');
  assert.match(ci, /permissions:\s*\n  contents:\s*read/);
  assert.match(validate, /permissions:\s*\n      contents:\s*read/);
  assert.doesNotMatch(validate, /\$\{\{\s*secrets\./);
  assert.doesNotMatch(validate, /(?:id-token|contents|packages|actions):\s*write|write-all/);
  assert.doesNotMatch(validate, /azure\/login|ACTIONS_ID_TOKEN_REQUEST_TOKEN/);
  assert.match(validate, /persist-credentials:\s*false/);
  assert.match(validate, /4443d68e78064dcb03af64f622bb8503bcd8c52b/);
  assert.match(validate, /4ba640f1ce7eb5fd6eda81030d4567e0ca4feb9e/);
  assert.match(validate, /merge-base --is-ancestor c45ae40c8f054abd35c8698f838056be9122663d/);
  assert.match(validate, /SCROLITH_TEST_BACKEND_ROOT/);
  assert.match(validate, /SCROLITH_TEST_MOBILE_ROOT/);
});

test('general CI runs explicit nonempty suites and a production build', () => {
  const validate = jobBlock(ci, 'validate');
  for (const script of ['test:assets:unit', 'test:cert:unit', 'test:mobile:unit']) assert.ok(validate.includes(script));
  assert.match(validate, /require-test-summary\.mjs[\s\S]*node/);
  const typecheck = validate.match(/- name: Capture and enforce redacted frontend TypeScript diagnostics[\s\S]*?(?=\n      - name:|$)/)?.[0] ?? '';
  assert.match(typecheck, /typescript-diagnostic-summary\.mjs capture/);
  assert.match(typecheck, /typescript-diagnostic-summary\.mjs require-clean/);
  assert.doesNotMatch(typecheck, /tee|cat \S+\.log/);
  const frontendBuild = validate.match(/- name: Build production frontend against inert backend URL[\s\S]*?(?=\n      - name:|$)/)?.[0] ?? '';
  assert.match(frontendBuild, /id: frontend_build/);
  assert.match(frontendBuild, /steps\.install_dependencies\.outcome == 'success'/);
  assert.match(frontendBuild, /npm run build/);
  assert.doesNotMatch(frontendBuild, /tsc --noEmit|typescript-diagnostic-summary/);
  assert.match(validate, /Record nondeployable frontend build provenance\r?\n\s+if:.*steps\.frontend_build\.outcome == 'success'/);
  assert.match(validate, /Upload nondeployable frontend build artifact\r?\n\s+if:.*steps\.frontend_build\.outcome == 'success'/);
  assert.match(validate, /typescript-diagnostic-summary\.test\.mjs/);
  assert.match(validate, /npm run build/);
  assert.doesNotMatch(validate, /--if-present/);
  assert.doesNotMatch(validate, /cypress run|run_e2e/);
});

test('frontend CI retains provenance-bearing build output as nondeployable evidence', () => {
  const validate = jobBlock(ci, 'validate');
  const provenance = validate.match(/- name: Record nondeployable frontend build provenance[\s\S]*?(?=\n      - name:|$)/)?.[0] ?? '';
  const upload = validate.match(/- name: Upload nondeployable frontend build artifact[\s\S]*?(?=\n      - name:|$)/)?.[0] ?? '';
  assert.match(provenance, /sourceCommit:\s*source/);
  assert.match(provenance, /packageLockSha256:\s*lockHash/);
  assert.match(provenance, /deploymentEligible:\s*false/);
  assert.match(upload, /actions\/upload-artifact@cf430e030ddbb5b0abf93d22962f4752f3646cd9/);
  assert.match(upload, /retention-days:\s*7/);
  assert.doesNotMatch(jobBlock(ci, 'deploy'), /download-artifact|frontend-dist-node-/);
});

test('dependency audits fail closed for production and high/critical full-tree findings', () => {
  const audit = jobBlock(ci, 'dependency-audit');
  const validate = jobBlock(ci, 'validate');
  assert.match(audit, /run-npm-audit-scopes\.mjs root/);
  assert.match(auditRunner, /check-npm-audit-report\.mjs/);
  assert.match(auditRunner, /root-production/);
  assert.match(auditRunner, /root-full/);
  assert.match(audit, /if:\s*always\(\)/);
  assert.match(audit, /scrolith-root-audits\/\*\.json/);
  assert.match(audit, /retention-days:\s*7/);
  assert.match(audit, /permissions:\s*\n      contents:\s*read/);
  assert.doesNotMatch(audit, /\$\{\{\s*secrets\.|id-token:\s*write|azure\/login|packages:\s*write/);
  assert.doesNotMatch(validate, /npm audit --package-lock-only|npm-audit-report\.mjs/);
  assert.doesNotMatch(audit, /rm -f.*audit.*\.json/);
  assert.match(validate, /ci-quality-workflows\.test\.mjs/);
  assert.match(validate, /run-npm-audit-scopes\.test\.mjs/);
});

test('production build and deploy remain behind manual main-only protected approval', () => {
  const deploy = jobBlock(ci, 'deploy');
  assert.match(ci, /deploy_production:[\s\S]*default: false/);
  assert.match(deploy, /github\.event_name == 'workflow_dispatch'/);
  assert.match(deploy, /github\.ref == 'refs\/heads\/main'/);
  assert.match(deploy, /inputs\.deploy_production == true/);
  assert.match(deploy, /environment:\s*\n      name:\s*production/);
  const buildStep = deploy.match(/- name: Build frontend for production[\s\S]*?(?=\n      - name:|$)/)?.[0] ?? '';
  assert.match(buildStep, /BACKEND_URL:\s*\$\{\{\s*secrets\.BACKEND_URL\s*\}\}/);
  assert.doesNotMatch(jobBlock(ci, 'validate'), /\$\{\{\s*secrets\.BACKEND_URL/);
  assert.doesNotMatch(buildStep, /backend\.invalid/);
  assert.match(deploy, /aws s3 sync[\s\S]*--delete/);
  assert.match(deploy, /aws cloudfront create-invalidation/);
});

test('optional browser suite is manual, main-only, loopback-only, and credential-free', () => {
  const browser = jobBlock(ci, 'isolated-browser');
  assert.match(ci, /run_isolated_browser:[\s\S]*default: false/);
  assert.match(browser, /github\.event_name == 'workflow_dispatch'/);
  assert.match(browser, /github\.ref == 'refs\/heads\/main'/);
  assert.match(browser, /inputs\.run_isolated_browser == true/);
  assert.doesNotMatch(browser, /^\s+needs:\s/m, 'manual browser validation runs independently of the dependency-audit gate');
  assert.match(browser, /permissions:\s*\n      contents:\s*read/);
  assert.doesNotMatch(browser, /\$\{\{\s*secrets\./);
  assert.doesNotMatch(browser, /(?:id-token|contents|packages|actions):\s*write|write-all/);
  assert.match(browser, /127\.0\.0\.1:4173/);
  assert.match(browser, /--host 127\.0\.0\.1 --port 4174/);
  assert.match(browser, /isolated-cypress-proxy\.mjs/);
  assert.match(browser, /scrolitha_workflows\.cy\.ts/);
  assert.doesNotMatch(browser, /https:\/\/scrolith\.com|production|Azure\/login/i);
});

test('release-control CI does not falsely install or test an absent backend package', () => {
  const build = jobBlock(secretsCi, 'build');
  assert.match(build, /ci-quality-workflows\.test\.mjs/);
  assert.match(build, /npm-audit-report\.test\.mjs/);
  assert.match(build, /require-test-summary\.test\.mjs/);
  assert.doesNotMatch(build, /cd geezle-backend[\s\S]*npm ci/);
  assert.doesNotMatch(build, /npm run (?:build|test) --if-present/);
  assert.match(build, /persist-credentials:\s*false/);
  assert.match(secretsCi, /node-version:\s*'24\.23\.0'/);
});

test('legacy backend production deployment fails closed before any secret-bearing deployment step', () => {
  const preflight = jobBlock(secretsCi, 'backend-release-preflight');
  const deploy = jobBlock(secretsCi, 'deploy');
  assert.match(preflight, /github\.event_name == 'workflow_dispatch'/);
  assert.match(preflight, /github\.ref == 'refs\/heads\/main'/);
  assert.match(preflight, /inputs\.deploy_production == true/);
  assert.match(preflight, /contents:\s*read/);
  assert.match(preflight, /EXPECTED_BACKEND_RELEASE_SHA:\s*UNVERIFIED/);
  assert.match(preflight, /geezle-backend\/package\.json/);
  assert.match(preflight, /geezle-backend\/package-lock\.json/);
  assert.match(preflight, /pkg\.scripts\?\.start/);
  assert.match(preflight, /pkg\.scripts\?\.test/);
  assert.doesNotMatch(preflight, /\$\{\{\s*secrets\.|id-token:\s*write|azure\/login/);
  assert.match(deploy, /needs:\s*\[build,\s*backend-release-preflight\]/);
  assert.match(deploy, /needs\.backend-release-preflight\.result == 'success'/);
  assert.doesNotMatch(deploy.slice(0, deploy.indexOf('- name: Validate deployment configuration')), /\$\{\{\s*secrets\./);
});

test('backend application validation is explicit, disposable, and bound to reviewed source', () => {
  const backendAudit = jobBlock(backend, 'dependency-audit');
  assert.match(backend, /workflow_dispatch:/);
  assert.doesNotMatch(backend, /^\s+pull_request:/m);
  assert.match(backend, /github\.ref == 'refs\/heads\/main'/);
  assert.match(backend, /4443d68e78064dcb03af64f622bb8503bcd8c52b/);
  assert.match(backend, /4ba640f1ce7eb5fd6eda81030d4567e0ca4feb9e/);
  assert.match(backend, /c45ae40c8f054abd35c8698f838056be9122663d/);
  assert.match(backend, /eee4fa18f3a84d554aadea5ac0b2073f0dd51efb/);
  assert.match(backend, /image:\s*postgres:17\.12@sha256:97fb53376be3e4fb1a8a61421daa69dcc3bf2fa39bda3259f5245f9a455af1a9/);
  assert.match(backend, /127\.0\.0\.1:55432:5432/);
  assert.match(backend, /image:\s*redis:7\.4\.12-alpine3\.22@sha256:7f7d30b7fdd09467bac58198a1f166dd69789d348d4fe859cccb20e0cf287fbe/);
  assert.match(backend, /127\.0\.0\.1:56379:6379/);
  assert.match(backend, /test:db:prepare/);
  assert.match(backend, /test:db:seed/);
  assert.match(backend, /test:full/);
  assert.match(backend, /test:node/);
  assert.match(backend, /build:prod/);
  assert.match(backend, /prisma validate/);
  assert.match(backend, /require-test-summary\.mjs[\s\S]*jest/);
  assert.match(backend, /require-test-summary\.mjs[\s\S]*node/);
  assert.doesNotMatch(backend, /\$\{\{\s*secrets\./);
  assert.doesNotMatch(backend, /(?:id-token|contents|packages|actions):\s*write|write-all/);
  assert.match(backend, /npm ci --engine-strict/);
  assert.match(backend, /node-version:\s*['"]22\.23\.5['"]/);
  assert.doesNotMatch(backend, /npm audit --package-lock-only/);
  assert.match(backendAudit, /run-npm-audit-scopes\.mjs candidate-backend/);
  assert.match(backendAudit, /if:\s*always\(\)/);
  assert.match(backendAudit, /scrolith-backend-audits\/\*\.json/);
  assert.match(backendAudit, /retention-days:\s*7/);
  assert.match(backendAudit, /4443d68e78064dcb03af64f622bb8503bcd8c52b/);
  assert.match(backendAudit, /4ba640f1ce7eb5fd6eda81030d4567e0ca4feb9e/);
  assert.doesNotMatch(backendAudit, /\$\{\{\s*secrets\.|id-token:\s*write|azure\/login|packages:\s*write/);
});

test('authorized remote validation is dedicated-branch, read-only, and credential-free', async () => {
  const contractJob = jobBlock(remoteValidation, 'workflow-contracts');
  const contractCheckout = contractJob.match(/- name: Checkout source without persisted credentials[\s\S]*?(?=\n      - name:|$)/)?.[0] ?? '';
  assert.match(contractCheckout, /fetch-depth:\s*0/);
  assert.match(contractCheckout, /persist-credentials:\s*false/);
  assert.ok(/push:\s*\n\s+branches:\s*\n\s+- codex\/scrolith-remote-validation-combined-20261209/.test(remoteValidation), 'push is limited to the dedicated validation branch');
  assert.ok(/pull_request:\s*\n\s+branches:\s*\n\s+- main/.test(remoteValidation), 'PR checks target main');
  assert.ok(!/pull_request_target|workflow_dispatch|schedule:/.test(remoteValidation));
  assert.match(remoteValidation, /permissions:\s*\n  contents:\s*read/);
  assert.doesNotMatch(remoteValidation, /(?:id-token|contents|packages|actions|deployments):\s*write|write-all/);
  assert.doesNotMatch(remoteValidation, /\$\{\{\s*secrets\.|azure\/login|aws-actions|ACTIONS_ID_TOKEN_REQUEST_TOKEN|az acr|docker push/);
  assert.doesNotMatch(remoteValidation, /runs-on:\s*['"]?[^\n]*(?:large|\+|\d+xl)/i);
  const externalActions = [...remoteValidation.matchAll(/^\s+uses:\s+([^\s]+)(.*)$/gm)];
  assert.ok(externalActions.length > 0);
  for (const [, action, comment] of externalActions) {
    assert.match(action, /@[0-9a-f]{40}$/, `${action} must use a full pinned commit SHA`);
    assert.match(comment, /^\s+#\s+v\d/, `${action} needs a version comment`);
  }
  assert.match(remoteValidation, /mobile\/package-lock\.json/);
  assert.match(remoteValidation, /require-test-summary\.mjs[\s\S]*jest/);
  assert.match(remoteValidation, /require-test-summary\.mjs[\s\S]*node/);
  assert.match(remoteValidation, /typescript-diagnostic-summary\.test\.mjs/);
  assert.match(contractJob, /Open3\.capture2\("git", "ls-files", "-z"/);
  assert.match(contractJob, /abort "no tracked workflow YAML files found"/);
  assert.match(contractJob, /node --test scripts\/probe-loopback-redis\.test\.mjs/);
  assert.match(contractJob, /scripts\/windows-desktop-startup-smoke\.test\.mjs/);
  assert.match(contractJob, /scripts\/runner-storage-monitor\.test\.mjs/);
  for (const name of [
    'workflow-contracts', 'source-provenance', 'integration-tree-contracts', 'root-audits',
    'candidate-backend-audits', 'candidate-frontend-audits', 'candidate-frontend-artifact',
    'frontend-validation', 'isolated-cypress', 'windows-desktop-packaging',
    'backend-disposable-validation', 'mobile-android-debug-validation', 'ios-platform-availability',
  ]) {
    const block = jobBlock(remoteValidation, name);
    assert.ok(/permissions:\s*\n\s+contents: read/.test(block), `${name} must use read-only contents permission`);
    assert.ok(!/\$\{\{\s*secrets\.|id-token:\s*write|packages:\s*write|deployments:\s*write/.test(block), `${name} must not receive credentials or privileged tokens`);
  }
  assert.ok(!/persist-credentials:\s*true|--if-present/.test(remoteValidation));
  assert.ok(/node --test[\s\S]*scripts\/windows-desktop-startup-smoke\.test\.mjs[\s\S]*scripts\/runner-storage-monitor\.test\.mjs[\s\S]*scripts\/probe-loopback-redis\.test\.mjs/.test(remoteValidation), 'integration-tree test command covers all workflow contracts');
  for (const marker of ['before audit installs', 'before backend audit installs', 'before frontend audit install', 'before Cypress install', 'before backend install', 'before mobile builds']) {
    assert.ok(remoteValidation.includes(marker), `storage measurement is present: ${marker}`);
  }
  const storageJobs = [
    ['root-audits', 'runner-storage-root-audit.json'],
    ['candidate-backend-audits', 'runner-storage-candidate-backend-audit.json'],
    ['candidate-frontend-audits', 'runner-storage-candidate-frontend-audit.json'],
    ['candidate-frontend-artifact', 'runner-storage-candidate-frontend-artifact.json'],
    ['frontend-validation', 'runner-storage-frontend-validation.json'],
    ['isolated-cypress', 'runner-storage-cypress-validation.json'],
    ['windows-desktop-packaging', 'runner-storage-windows-desktop.json'],
    ['backend-disposable-validation', 'runner-storage-backend-validation.json'],
    ['mobile-android-debug-validation', 'runner-storage-android-validation.json'],
  ];
  for (const [name, report] of storageJobs) {
    const block = jobBlock(remoteValidation, name);
    assert.match(block, /runner-storage-monitor\.mjs start/, `${name} starts disk sampling`);
    assert.match(block, /Stop runner storage sampling[\s\S]*if: always\(\) && steps\.storage_start\.outcome == 'success'/, `${name} stops disk sampling on success or failure`);
    assert.match(block, /runner-storage-monitor\.mjs stop/, `${name} records disk samples`);
    assert.match(block, new RegExp(report.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')), `${name} uses a unique report`);
    assert.match(block, /Upload runner storage measurement[\s\S]*retention-days:\s*7/, `${name} retains only short-lived measurement`);
  }
  const unitStep = remoteValidation.match(/- name: Run assets, certification, and mobile unit tests[\s\S]*?(?=\n      - name:|$)/)?.[0] ?? '';
  for (const script of ['test:assets:unit', 'test:cert:unit', 'test:mobile:unit']) {
    assert.match(unitStep, new RegExp(`command='${script}'`));
  }
  assert.match(unitStep, /npm run "\$command"[\s\S]*require-test-summary\.mjs/);
  const buildStep = remoteValidation.match(/- name: Build production frontend with inert backend origin[\s\S]*?(?=\n      - name:|$)/)?.[0] ?? '';
  assert.match(buildStep, /id: frontend_build/);
  assert.match(buildStep, /steps\.install_dependencies\.outcome == 'success'/);
  assert.match(buildStep, /npm run build/);
  assert.doesNotMatch(buildStep, /tsc --noEmit|typescript-diagnostic-summary/);
  const typecheckStep = remoteValidation.match(/- name: Capture and enforce redacted frontend TypeScript diagnostics[\s\S]*?(?=\n      - name:|$)/)?.[0] ?? '';
  assert.match(typecheckStep, /typescript-diagnostic-summary\.mjs capture/);
  assert.match(typecheckStep, /typescript-diagnostic-summary\.mjs require-clean/);
  assert.doesNotMatch(typecheckStep, /continue-on-error|tee|cat \S+\.log/);
  const baseCheckout = remoteValidation.match(/- name: Checkout exact PR base for TypeScript comparison[\s\S]*?(?=\n      - name:|$)/)?.[0] ?? '';
  assert.match(baseCheckout, /ref: \$\{\{ github\.event\.pull_request\.base\.sha \}\}/);
  assert.match(baseCheckout, /path: \.ci-main-typescript-baseline/);
  assert.match(baseCheckout, /persist-credentials:\s*false/);
  assert.match(baseCheckout, /submodules:\s*false/);
  const baseVerify = remoteValidation.match(/- name: Verify exact PR base checkout[\s\S]*?(?=\n      - name:|$)/)?.[0] ?? '';
  assert.match(baseVerify, /BASE_SOURCE_SHA: \$\{\{ github\.event\.pull_request\.base\.sha \|\| '' \}\}/);
  assert.match(baseVerify, /git -C \.ci-main-typescript-baseline rev-parse HEAD/);
  assert.match(baseVerify, /test "\$\(git -C \.ci-main-typescript-baseline rev-parse HEAD\)" = "\$BASE_SOURCE_SHA"/);
  const baselineTypes = remoteValidation.match(/- name: Capture exact-base TypeScript diagnostics with candidate lockfile toolchain[\s\S]*?(?=\n      - name:|$)/)?.[0] ?? '';
  assert.match(baselineTypes, /typescript-diagnostic-summary\.mjs capture/);
  assert.match(baselineTypes, /BASE_SOURCE_SHA/);
  assert.match(baselineTypes, /\.ci-main-typescript-baseline\/tsconfig\.json/);
  assert.match(baselineTypes, /steps\.install_dependencies\.outcome == 'success'/);
  assert.doesNotMatch(baselineTypes, /steps\.frontend_unit_tests\.outcome/,
    'baseline diagnostics remain available when unrelated frontend unit tests fail');
  const compareTypes = remoteValidation.match(/- name: Compare exact-base and PR TypeScript diagnostics[\s\S]*?(?=\n      - name:|$)/)?.[0] ?? '';
  assert.match(compareTypes, /always\(\)/);
  assert.match(compareTypes, /typescript-diagnostic-summary\.mjs compare/);
  assert.match(compareTypes, /typescript-comparison-node-/);
  const releaseControlSuiteStep = remoteValidation.match(/- name: Run all release-control and workflow policy regression suites[\s\S]*?(?=\n      - name:|\n  [a-z0-9_-]+:|$)/)?.[0] ?? '';
  assert.equal([...releaseControlSuiteStep.matchAll(/scripts\/windows-build-diagnostic-summary\.test\.mjs/g)].length, 1,
    'the Windows diagnostic test runs once in the release-control group');
  assert.match(remoteValidation, /Hash emitted frontend production assets\r?\n\s+if:.*steps\.frontend_build\.outcome == 'success'/);
  const candidateFrontend = jobBlock(remoteValidation, 'candidate-frontend-artifact');
  assert.match(candidateFrontend, /4443d68e78064dcb03af64f622bb8503bcd8c52b/);
  assert.match(candidateFrontend, /4ba640f1ce7eb5fd6eda81030d4567e0ca4feb9e/);
  assert.match(candidateFrontend, /npm ci --engine-strict/);
  assert.match(candidateFrontend, /npm ls socket\.io-client engine\.io-client ws --all/);
  assert.match(candidateFrontend, /npm explain socket\.io-client engine\.io-client ws/);
  assert.match(candidateFrontend, /npm sbom --package-lock-only --sbom-format=spdx/);
  assert.match(candidateFrontend, /npm run typecheck:production/);
  assert.match(candidateFrontend, /npm run build -- --manifest/);
  assert.match(candidateFrontend, /realtime-b24c/);
  assert.match(candidateFrontend, /retention-days:\s*7/);
  assert.doesNotMatch(candidateFrontend, /\$\{\{\s*secrets\.|azure\/login|id-token:\s*write|docker push/);
  assert.match(remoteValidation, /node scripts\/probe-loopback-redis\.mjs --host 127\.0\.0\.1 --port 56379/);
  assert.doesNotMatch(remoteValidation, /redis-cli -h 127\.0\.0\.1/);
  const backendDisposable = jobBlock(remoteValidation, 'backend-disposable-validation');
  const prismaGenerate = backendDisposable.match(/- name: Generate Prisma client before backend test imports[\s\S]*?(?=\n      - name:|$)/)?.[0] ?? '';
  assert.match(prismaGenerate, /working-directory: test-dependencies\/candidate-integration\/geezle-backend/);
  assert.match(prismaGenerate, /run: npx prisma generate/);
  assert.match(prismaGenerate, /DATABASE_URL: postgresql:\/\/scrolith_test:local_test_password@127\.0\.0\.1:5432\/scrolith_test/);
  assert.doesNotMatch(prismaGenerate, /(?:azure|postgres\.database\.azure\.com|production|secrets\.)/i);
  assert.ok(
    backendDisposable.indexOf('Install exact backend dependencies') < backendDisposable.indexOf('Generate Prisma client before backend test imports') &&
      backendDisposable.indexOf('Generate Prisma client before backend test imports') < backendDisposable.indexOf('Run populated migration, admin authorization, Profile, and financial-history HTTP tests') &&
      backendDisposable.indexOf('Generate Prisma client before backend test imports') < backendDisposable.indexOf('Capture exact guarded runtime-role suite disposition'),
    'Prisma client generation runs after installation and before every backend test that imports it'
  );
  assert.match(backendDisposable, /127\.0\.0\.1:5432:5432/);
  assert.doesNotMatch(backendDisposable, /55432/);
  const populatedRoleStep = backendDisposable.match(/- name: Run populated migration, admin authorization, Profile, and financial-history HTTP tests on disposable PostgreSQL[\s\S]*?(?=\n      - name:|$)/)?.[0] ?? '';
  assert.match(populatedRoleStep, /node scripts\/test-populated-auth-session-upgrade\.mjs/);
  for (const [key, value] of Object.entries({
    DATABASE_URL: '127\.0\.0\.1:5432\/scrolith_test',
    PG_ADMIN_URL: '127\.0\.0\.1:5432\/postgres',
    TEST_DB_KIND: 'local-disposable',
    TEST_DB_PROJECT: 'local-only',
    TEST_DB_INSTANCE: 'local-disposable-postgres-test',
    SCROLITH_MONEY_MOVEMENT_ENABLED: 'false',
  })) assert.match(populatedRoleStep, new RegExp(`${key}:.*${value}`), `${key} remains explicitly disposable and fail-closed`);
  assert.ok(populatedRoleStep.includes('ALLOW_DEV_AUTH_BYPASS:') && populatedRoleStep.includes('ALLOW_DEV_ADMIN_BYPASS:'));
  assert.ok(
    backendDisposable.indexOf('node scripts/test-populated-auth-session-upgrade.mjs') < backendDisposable.indexOf('Run full backend Jest, Node, and production build checks'),
    'populated role route validation executes independently before the full backend aggregate'
  );

  const cypressStep = remoteValidation.match(/- name: Run the isolated local Cypress spec[\s\S]*?(?=\n  windows-desktop-packaging:)/)?.[0] ?? '';
  assert.match(cypressStep, /VITE_BACKEND_URL: http:\/\/127\.0\.0\.1:4173/);
  assert.match(cypressStep, /BACKEND_URL: http:\/\/127\.0\.0\.1:4173/);
  assert.doesNotMatch(cypressStep, /https:\/\/backend\.invalid|\$\{\{\s*secrets\./);
  assert.match(cypressStep, /curl --connect-timeout 1 --max-time 1 --silent --output \/dev\/null --write-out '%\{http_code\}'/);
  assert.match(cypressStep, /if \[\[ "\$status" =~ \^\[0-9\]\{3\}\$ \]\]; then printf '%s' "\$status"; else printf '000'; fi/);
  assert.match(cypressStep, /previewHttpStatus":"%s"/);
  assert.match(cypressStep, /proxyHttpStatus":"%s"/);
  assert.match(cypressStep, /http:\/\/127\.0\.0\.1:4173\//);
  assert.match(cypressStep, /http:\/\/127\.0\.0\.1:4174\//);
  assert.match(cypressStep, /cypress_readiness proxy_http_status=.*preview_http_status=.*proxy_alive=.*preview_alive=/);
  assert.ok(cypressStep.indexOf('cypress_readiness') < cypressStep.indexOf('npx cypress run'));
  assert.match(cypressStep, /if npx cypress run[\s\S]*?cypress_exit_code=0[\s\S]*?else[\s\S]*?cypress_exit_code=\$\?[\s\S]*?fi/,
    'a failing Cypress process must not exit the shell before sanitized diagnostics are written');
  assert.ok(cypressStep.indexOf('if npx cypress run') < cypressStep.indexOf('node scripts/cypress-diagnostic-summary.mjs'));
  assert.ok(/scrolitha_workflows\.cy\.ts,cypress\/e2e\/composer_drafts\.cy\.ts/.test(cypressStep), 'the current and new browser specs both run');
  assert.match(cypressStep, /--reporter junit[\s\S]*--reporter-options "mochaFile=\$cypress_junit_dir\/cypress-\[hash\]\.xml,toConsole=false"/);
  assert.match(cypressStep, /cypress-diagnostic-summary\.mjs[\s\S]*"\$cypress_junit_dir"/);
  assert.ok(cypressStep.indexOf('node scripts/cypress-diagnostic-summary.mjs') < cypressStep.lastIndexOf('rm -f "$preview_log" "$proxy_log" "$cypress_log"'), 'raw logs are deleted only after redaction');
  assert.ok(cypressStep.indexOf('redaction_succeeded=true') < cypressStep.indexOf('rm -f "$cypress_junit_dir"/*.xml'), 'private JUnit reports are deleted only after validated redaction');
  assert.match(cypressStep, /schemaVersion!==3/);
  assert.match(cypressStep, /reportStatus/);
  assert.match(cypressStep, /Array\.isArray\(s\.cypress\.failedTests\)/);
  assert.match(cypressStep, /validIds\.has\(t\.id\)/);
  assert.match(cypressStep, /t\.location!==null/);
  assert.match(cypressStep, /type-error.*reference-error.*cypress-error.*cypress-command/);
  assert.ok(/if \[\[ "\$redaction_succeeded" == true \]\]; then\s+rm -f/.test(cypressStep));
  assert.ok(!/cat "?\$?(?:preview|proxy|cypress)_log|tee.*(?:preview|proxy|cypress)_log/.test(cypressStep));
  const cypressUpload = remoteValidation.match(/- name: Upload sanitized Cypress startup and test summary only[\s\S]*?(?=\n  [A-Za-z0-9_-]+:|$)/)?.[0] ?? '';
  assert.ok(/cypress-diagnostic-summary\.json/.test(cypressUpload));
  assert.ok(!/preview\.log|proxy\.log|cypress-private\.log/.test(cypressUpload));
  const cypressDiagnostics = await load('./cypress-diagnostic-summary.mjs');
  assert.match(cypressDiagnostics, /normalizeHttpStatus/);

  const windows = jobBlock(remoteValidation, 'windows-desktop-packaging');
  assert.ok(/ref: \$\{\{ github\.event\.pull_request\.head\.sha \|\| github\.sha \}\}/.test(windows));
  assert.ok(/CSC_IDENTITY_AUTO_DISCOVERY:\s*'false'/.test(windows));
  assert.ok(/--publish never/.test(windows));
  assert.ok(/make-windows-validation-icon\.ps1/.test(windows) && /windows-validation-icon\.mjs validate/.test(windows));
  const iconGenerator = await load('./make-windows-validation-icon.ps1');
  assert.match(iconGenerator, /LongLength -gt \[long\]\(\[uint32\]::MaxValue\)/);
  assert.ok(/windows-desktop-startup-smoke\.mjs/.test(windows));
  assert.ok(/Get-AuthenticodeSignature[\s\S]*NotSigned/.test(windows));
  assert.ok(/windows-desktop-build-manifest\.json/.test(windows));
  assert.ok(!/signingCertificate|CSC_LINK|CSC_KEY_PASSWORD|secrets\./i.test(windows));
  const windowsDiagnosticInit = windows.match(/- name: Initialize safe Windows diagnostic state[\s\S]*?(?=\n      - name:|$)/)?.[0] ?? '';
  assert.match(windowsDiagnosticInit, /source SHA is invalid/);
  assert.match(windowsDiagnosticInit, /windows-build-private/);
  assert.match(windowsDiagnosticInit, /native-rebuild.*nsis-package.*portable-package/);
  assert.match(windowsDiagnosticInit, /exitCode = \$null/);
  const windowsBuild = windows.match(/- name: Build unsigned NSIS and portable packages without publishing[\s\S]*?(?=\n      - name:|$)/)?.[0] ?? '';
  assert.match(windowsBuild, /id: windows_build/);
  assert.match(windowsBuild, /\*> \$logPath/);
  assert.match(windowsBuild, /catch \{\s+\$launchFailure = \$true\s+\}/);
  assert.match(windowsBuild, /launchFailure = \$launchFailure/);
  assert.match(windowsBuild, /phases = @\(\$phases\)[\s\S]*ConvertTo-Json -Depth 5\s+Set-Content -LiteralPath \$inputTempPath/,
    'phase status is checkpointed after each command so a later summary error does not erase completed phase results');
  assert.match(windowsBuild, /Move-Item -LiteralPath \$inputTempPath -Destination \$inputPath -Force/,
    'diagnostic snapshots replace the prior valid status atomically');
  assert.ok(windowsBuild.indexOf('Set-Content -LiteralPath $inputTempPath') < windowsBuild.indexOf("$summaryPath = Join-Path"),
    'private phase input is persisted before summary generation begins');
  assert.match(windowsBuild, /windows-build-diagnostic-summary\.mjs/);
  assert.match(windowsBuild, /--fallback \$inputPath \$summaryPath/);
  assert.match(windowsBuild, /diagnostic summary and status-only fallback are unavailable/);
  assert.match(windowsBuild, /the unclassified fallback is uploaded and private logs remain on the ephemeral runner/);
  assert.ok(windowsBuild.indexOf('if ($summaryFallback)') < windowsBuild.indexOf('Remove-Item -LiteralPath $logDirectory'),
    'fallback diagnostics retain private raw logs until runner disposal');
  assert.ok(windowsBuild.indexOf('windows-build-diagnostic-summary.mjs') < windowsBuild.indexOf('Remove-Item -LiteralPath $logDirectory'),
    'private build logs are removed only after the safe summary is generated');
  assert.ok(windowsBuild.indexOf('Remove-Item -LiteralPath $logDirectory') < windowsBuild.indexOf('if ($failed) { throw'),
    'successful redaction occurs before the build failure is returned');
  const windowsDiagnosticsFinalize = windows.match(/- name: Ensure sanitized Windows diagnostic summary exists[\s\S]*?(?=\n      - name:|$)/)?.[0] ?? '';
  assert.match(windowsDiagnosticsFinalize, /if: always\(\) && steps\.windows_build\.outcome != 'skipped'/);
  assert.match(windowsDiagnosticsFinalize, /--fallback \$inputPath \$summaryPath/,
    'the finalizer retains safe phase exit status when the primary summary cannot be generated');
  assert.match(windowsDiagnosticsFinalize, /diagnosticStatus -eq 'fallback_unclassified'/);
  assert.match(windowsDiagnosticsFinalize, /--fallback-source \$env:VALIDATION_HEAD_SHA \$summaryPath/);
  assert.ok(windowsDiagnosticsFinalize.indexOf('--fallback $inputPath $summaryPath') < windowsDiagnosticsFinalize.indexOf('--fallback-source'),
    'the finalizer uses source-only fallback only after private phase status cannot be validated');
  assert.match(windowsDiagnosticsFinalize, /Properties\.Name -contains 'logPath'/,
    'a generated summary with private log paths is rejected before artifact upload');
  assert.match(windowsDiagnosticsFinalize, /status-only fallback source or phase structure is invalid/);
  assert.ok(windows.indexOf('Ensure sanitized Windows diagnostic summary exists') < windows.indexOf('Upload sanitized Windows build diagnostics only'));
  const windowsDiagnosticsUpload = windows.match(/- name: Upload sanitized Windows build diagnostics only[\s\S]*?(?=\n      - name:|\n  [A-Za-z0-9_-]+:|$)/)?.[0] ?? '';
  assert.match(windowsDiagnosticsUpload, /if: always\(\) && steps\.windows_build\.outcome != 'skipped'/);
  assert.match(windowsDiagnosticsUpload, /windows-build-diagnostic-summary\.json/);
  assert.match(windowsDiagnosticsUpload, /if-no-files-found: error/);
  assert.match(windowsDiagnosticsUpload, /retention-days: 7/);
  assert.doesNotMatch(windowsDiagnosticsUpload, /windows-build-private|\.log/);
  const windowsDiagnostics = await load('./windows-build-diagnostic-summary.mjs');
  assert.match(windowsDiagnostics, /schemaVersion: 1/);
  assert.match(windowsDiagnostics, /allowedPhases/);
  assert.match(windowsDiagnostics, /safeClassifications/);
  assert.match(windowsDiagnostics, /unclassified/);
  assert.match(windowsDiagnostics, /fallbackWindowsBuildSummary/);
  assert.match(windowsDiagnostics, /fallbackWindowsBuildSummaryForSource/);
  assert.match(windowsDiagnostics, /fallback_unclassified/);
  assert.match(windowsDiagnostics, /process-launch-failure/);

  const android = jobBlock(remoteValidation, 'mobile-android-debug-validation');
  assert.match(android, /uses: actions\/setup-java@d1374f8ac74474200d16ef8ecee22c7ae7a51880 # v6\.3\.0/);
  assert.match(android, /distribution: temurin[\s\S]*java-version: '21'/,
    'candidate Java source level 21 requires a JDK 21 compiler; Gradle 8.14.3 supports running on JDK 21');
  assert.match(android, /VITE_SCROLITH_ENV: ci/);
  assert.match(android, /VITE_API_URL: http:\/\/127\.0\.0\.1:4173\/api/);
  assert.match(android, /VITE_BACKEND_URL: http:\/\/127\.0\.0\.1:4173\/api/);
  assert.doesNotMatch(android, /https:\/\/backend\.invalid/);
  assert.match(android, /Checkout validation control source for storage sampler[\s\S]*path: workflow-tools[\s\S]*persist-credentials:\s*false/);
  assert.match(android, /node workflow-tools\/scripts\/runner-storage-monitor\.mjs start/);
  assert.match(android, /node workflow-tools\/scripts\/runner-storage-monitor\.mjs stop/);
  for (const value of ['4443d68e78064dcb03af64f622bb8503bcd8c52b', '4ba640f1ce7eb5fd6eda81030d4567e0ca4feb9e', 'npm ci --engine-strict', 'npx cap sync android', 'bash ./gradlew testDebugUnitTest assembleDebug --no-daemon', 'find "$sdk_root/build-tools"', '"$apksigner_path" verify']) {
    assert.ok(android.includes(value), `Android candidate validation must include ${value}`);
  }
  assert.doesNotMatch(android, /run: \.\/gradlew/);
  assert.ok(/debug-signed-android-test-/.test(android));
  assert.ok(/android-debug-build-manifest\.json/.test(android));
  assert.ok(!/bundleRelease|assembleRelease|PLAY_STORE|ANDROID_KEYSTORE|production signing secret/i.test(android));
  const ios = jobBlock(remoteValidation, 'ios-platform-availability');
  assert.ok(/ios_validation_status=unsupported/.test(ios));
  assert.ok(/no_committed_ios_project_in_pinned_candidate/.test(ios));
  assert.ok(!/ios_validation_status=pass/.test(ios));
  assert.ok(/root-frontend-build-manifest\.json/.test(remoteValidation));
  assert.ok(/candidate-backend-build-manifest\.json/.test(remoteValidation));

  const desktopSmoke = await load('./windows-desktop-startup-smoke.mjs');
  assert.ok(/MAP scrolith\.com 127\.0\.0\.1, MAP \* ~NOTFOUND/.test(desktopSmoke));
  assert.ok(/SCROLITH_DESKTOP_URL: `http:\/\/scrolith\.com:\$\{port\}\//.test(desktopSmoke));
  assert.ok(/SCROLITH_DISABLE_AUTO_UPDATE: '1'/.test(desktopSmoke));
  assert.ok(/rootChildren > 0/.test(desktopSmoke) && /scriptCount > 0/.test(desktopSmoke));
  assert.ok(/localScripts/.test(desktopSmoke) && /localStyles/.test(desktopSmoke));
  assert.ok(/taskkill\.exe/.test(desktopSmoke));
  assert.ok(/if \(appStopped\) await rm\(profile/.test(desktopSmoke));
});

test('Cypress startup diagnostics use actual child exit status and retain only sanitized evidence', async () => {
  const cypressStep = remoteValidation.match(/- name: Run the isolated local Cypress spec[\s\S]*?(?=\n  windows-desktop-packaging:)/)?.[0] ?? '';
  assert.match(cypressStep, /node \.\/node_modules\/vite\/bin\/vite\.js --version/);
  assert.match(cypressStep, /npm ls vite --depth=0/);
  assert.match(cypressStep, /process_running\(\)/);
  assert.match(cypressStep, /ps -o stat= -p/);
  assert.match(cypressStep, /wait "\$preview_pid" \|\| preview_exit_code=\$\?/);
  assert.match(cypressStep, /wait "\$proxy_pid" \|\| proxy_exit_code=\$\?/);
  assert.doesNotMatch(cypressStep, /preview_exit_code=1|proxy_exit_code=1/);
  assert.ok(cypressStep.indexOf('node scripts/cypress-diagnostic-summary.mjs') < cypressStep.lastIndexOf('rm -f "$preview_log" "$proxy_log" "$cypress_log"'));
  assert.ok(cypressStep.indexOf('redaction_succeeded=true') < cypressStep.indexOf('rm -f "$cypress_junit_dir"/*.xml'));
  assert.match(cypressStep, /--reporter junit/);
  assert.match(cypressStep, /if npx cypress run[\s\S]*?else\s+cypress_exit_code=\$\?[\s\S]*?fi/,
    'the shell must capture a nonzero Cypress exit and still create the redacted summary');
  assert.ok(/if \[\[ "\$redaction_succeeded" == true \]\]; then\s+rm -f/.test(cypressStep));
  const diagnostic = await load('./cypress-diagnostic-summary.mjs');
  assert.match(diagnostic, /preview-startup-failure/);
  assert.match(diagnostic, /exitCode !== 0 && httpStatus !== 200/);
  assert.match(diagnostic, /proxy-process-exit/);
  assert.match(diagnostic, /readCypressJUnitReports/);
  assert.match(diagnostic, /cypress-report-invalid/);
  assert.match(diagnostic, /failedTests/);
  assert.match(diagnostic, /safeFailureLocation/);
  assert.doesNotMatch(cypressStep, /cat .*\.log|tee .*\.log|upload-artifact[\s\S]*preview\.log/);
});

test('admin authorization, Profile, and financial-history HTTP suites execute under the disposable role harness', async () => {
  const backendDisposable = jobBlock(remoteValidation, 'backend-disposable-validation');
  const installStep = backendDisposable.match(/- name: Install exact backend dependencies[\s\S]*?(?=\n      - name:|$)/)?.[0] ?? '';
  const overlayStep = backendDisposable.match(/- name: Add the pinned admin authorization and Profile suites to the disposable runtime-role harness[\s\S]*?(?=\n      - name:|$)/)?.[0] ?? '';
  const roleStep = backendDisposable.match(/- name: Run populated migration, admin authorization, Profile, and financial-history HTTP tests on disposable PostgreSQL[\s\S]*?(?=\n      - name:|$)/)?.[0] ?? '';
  const guardDispositionStep = backendDisposable.match(/- name: Capture exact guarded runtime-role suite disposition[\s\S]*?(?=\n      - name:|$)/)?.[0] ?? '';
  const databasePrepareStep = backendDisposable.match(/- name: Validate Prisma schema and prepare disposable database[\s\S]*?(?=\n      - name:|$)/)?.[0] ?? '';
  const fullValidationStep = backendDisposable.match(/- name: Run full backend Jest, Node, and production build checks[\s\S]*?(?=\n      - name:|$)/)?.[0] ?? '';
  const pg17RoleStep = backendDisposable.match(/- name: Run disposable PostgreSQL 17 runtime-role and migration harness[\s\S]*?(?=\n      - name:|$)/)?.[0] ?? '';
  assert.match(installStep, /id: backend_dependencies/);
  assert.match(overlayStep, /node scripts\/extend-candidate-runtime-role-harness\.mjs/);
  assert.match(overlayStep, /id: runtime_role_harness_overlay/);
  assert.match(overlayStep, /candidate-integration/);
  assert.match(overlayStep, /candidate-runtime-role-harness-overlay\.json/);
  assert.ok(backendDisposable.indexOf('extend-candidate-runtime-role-harness.mjs') < backendDisposable.indexOf('node scripts/test-populated-auth-session-upgrade.mjs'));
  assert.match(roleStep, /node scripts\/test-populated-auth-session-upgrade\.mjs/);
  assert.match(roleStep, /ALLOW_DEV_AUTH_BYPASS: 'false'/);
  assert.match(roleStep, /ALLOW_DEV_ADMIN_BYPASS: 'false'/);
  assert.match(roleStep, /SCROLITH_MONEY_MOVEMENT_ENABLED: 'false'/);
  assert.match(backendDisposable, /candidate-runtime-role-harness-overlay\.json/);
  assert.match(guardDispositionStep, /if:\s*\$\{\{\s*always\(\)\s*&&\s*!cancelled\(\)[\s\S]*steps\.backend_dependencies\.outcome == 'success'[\s\S]*steps\.runtime_role_harness_overlay\.outcome == 'success'[\s\S]*\}\}/);
  assert.match(databasePrepareStep, /id: database_prepare/);
  assert.match(databasePrepareStep, /if:\s*\$\{\{\s*always\(\)\s*&&\s*!cancelled\(\)[\s\S]*steps\.backend_dependencies\.outcome == 'success'[\s\S]*steps\.runtime_role_harness_overlay\.outcome == 'success'[\s\S]*\}\}/);
  assert.match(fullValidationStep, /if:\s*\$\{\{\s*always\(\)\s*&&\s*!cancelled\(\)[\s\S]*steps\.database_prepare\.outcome == 'success'[\s\S]*\}\}/);
  assert.match(pg17RoleStep, /if:\s*\$\{\{\s*always\(\)\s*&&\s*!cancelled\(\)[\s\S]*steps\.database_prepare\.outcome == 'success'[\s\S]*\}\}/);
  assert.match(fullValidationStep, /npm run test:full[\s\S]*npm run test:node[\s\S]*npm run build:prod/);
  assert.match(pg17RoleStep, /SCROLITH_RUN_PRODUCTION_ROLE_PG17: '1'[\s\S]*node --test scripts\/production-role-postgres17\.test\.mjs/);
  const helper = await load('./extend-candidate-runtime-role-harness.mjs');
  assert.match(helper, /EXPECTED_CANDIDATE_INTEGRATION_SHA/);
  assert.match(helper, /EXPECTED_CANDIDATE_FRONTEND_SHA/);
  assert.match(helper, /EXPECTED_HARNESS_BLOB_SHA/);
  assert.match(helper, /EXPECTED_CMS_AUTH_TEST_BLOB_SHA/);
  assert.match(helper, /profile\.runtime-role\.integration\.test\.ts/);
  assert.match(helper, /cms\.follow-onboarding\.http\.authorization\.integration\.test\.ts/);
  assert.match(helper, /applicationSourceChanged: false/);
});
