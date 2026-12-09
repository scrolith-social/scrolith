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
  const frontendBuild = validate.match(/- name: Build production frontend against inert backend URL[\s\S]*?(?=\n      - name:|$)/)?.[0] ?? '';
  assert.match(frontendBuild, /\.\/node_modules\/\.bin\/tsc --noEmit[\s\S]*npm run build/);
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

test('authorized remote validation is limited to the two named branches and uses no credentials or publishing authority', () => {
  const contractJob = jobBlock(remoteValidation, 'workflow-contracts');
  const contractCheckout = contractJob.match(/- name: Checkout source without persisted credentials[\s\S]*?(?=\n      - name:|$)/)?.[0] ?? '';
  assert.match(contractCheckout, /fetch-depth:\s*0/);
  assert.match(contractCheckout, /persist-credentials:\s*false/);
  assert.match(remoteValidation, /push:[\s\S]*codex\/scrolith-dependency-remote-validation-20261209[\s\S]*codex\/scrolith-ci-quality-remote-validation-20261209/);
  assert.match(remoteValidation, /pull_request:[\s\S]*codex\/scrolith-main-dependency-security-20261208[\s\S]*codex\/scrolith-ci-quality-gates-20261208/);
  assert.doesNotMatch(remoteValidation, /pull_request_target|workflow_dispatch|schedule:/);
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
  assert.match(remoteValidation, /BLOCKED: candidate mobile\/package\.json has no committed package-lock\.json/);
  assert.match(remoteValidation, /require-test-summary\.mjs[\s\S]*jest/);
  assert.match(remoteValidation, /require-test-summary\.mjs[\s\S]*node/);
  assert.match(contractJob, /Open3\.capture2\("git", "ls-files", "-z"/);
  assert.match(contractJob, /abort "no tracked workflow YAML files found"/);
  assert.match(contractJob, /node --test scripts\/probe-loopback-redis\.test\.mjs/);
  const unitStep = remoteValidation.match(/- name: Run assets, certification, and mobile unit tests[\s\S]*?(?=\n      - name:|$)/)?.[0] ?? '';
  for (const script of ['test:assets:unit', 'test:cert:unit', 'test:mobile:unit']) {
    assert.match(unitStep, new RegExp(`command='${script}'`));
  }
  assert.match(unitStep, /npm run "\$command"[\s\S]*require-test-summary\.mjs/);
  const buildStep = remoteValidation.match(/- name: Build production frontend with inert backend origin[\s\S]*?(?=\n      - name:|$)/)?.[0] ?? '';
  assert.match(buildStep, /tsc --noEmit[\s\S]*npm run build/);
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

  const cypressStep = remoteValidation.match(/- name: Run the isolated local Cypress spec[\s\S]*?(?=\n  windows-desktop-packaging:)/)?.[0] ?? '';
  assert.match(cypressStep, /curl --connect-timeout 1 --max-time 1 --silent --output \/dev\/null --write-out '%\{http_code\}'/);
  assert.match(cypressStep, /if \[\[ "\$status" =~ \^\[0-9\]\{3\}\$ \]\]; then printf '%s' "\$status"; else printf '000'; fi/);
  assert.match(cypressStep, /http:\/\/127\.0\.0\.1:4173\//);
  assert.match(cypressStep, /http:\/\/127\.0\.0\.1:4174\//);
  assert.match(cypressStep, /cypress_readiness proxy_http_status=.*preview_http_status=.*proxy_alive=.*preview_alive=/);
  assert.ok(cypressStep.indexOf('cypress_readiness') < cypressStep.indexOf('npx cypress run'));
  assert.match(cypressStep, /rm -f "\$preview_log" "\$proxy_log"/);
  assert.doesNotMatch(cypressStep, /cat "?\$?(?:preview|proxy)_log|tee.*(?:preview|proxy)_log/);
});
