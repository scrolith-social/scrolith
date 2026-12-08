import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

const load = async (path) => readFile(new URL(path, import.meta.url), 'utf8');
const ci = await load('../.github/workflows/ci.yml');
const secretsCi = await load('../.github/workflows/ci-secrets.yml');
const backend = await load('../.github/workflows/backend-candidate-validation.yml');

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
  for (const script of ['test:cert:unit', 'test:mobile:unit']) assert.ok(validate.includes(script));
  assert.match(validate, /require-test-summary\.mjs[\s\S]*node/);
  assert.match(validate, /npm run build/);
  assert.doesNotMatch(validate, /--if-present/);
  assert.doesNotMatch(validate, /cypress run|run_e2e/);
});

test('dependency audits fail closed for production and high/critical full-tree findings', () => {
  const validate = jobBlock(ci, 'validate');
  assert.match(validate, /npm audit --package-lock-only --omit=dev --json/);
  assert.match(validate, /npm audit --package-lock-only --json/);
  assert.match(validate, /check-npm-audit-report\.mjs[\s\S]*production/);
  assert.match(validate, /check-npm-audit-report\.mjs[\s\S]*full/);
  assert.match(validate, /RUNNER_TEMP\/npm-audit-production\.json/);
  assert.match(validate, /rm -f.*prod_report|rm -f.*prod_report/s);
  assert.match(validate, /ci-quality-workflows\.test\.mjs/);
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

test('backend application validation is explicit, disposable, and bound to reviewed source', () => {
  assert.match(backend, /workflow_dispatch:/);
  assert.doesNotMatch(backend, /^\s+pull_request:/m);
  assert.match(backend, /github\.ref == 'refs\/heads\/main'/);
  assert.match(backend, /4443d68e78064dcb03af64f622bb8503bcd8c52b/);
  assert.match(backend, /4ba640f1ce7eb5fd6eda81030d4567e0ca4feb9e/);
  assert.match(backend, /c45ae40c8f054abd35c8698f838056be9122663d/);
  assert.match(backend, /eee4fa18f3a84d554aadea5ac0b2073f0dd51efb/);
  assert.match(backend, /image:\s*postgres:17/);
  assert.match(backend, /127\.0\.0\.1:55432:5432/);
  assert.match(backend, /image:\s*redis:7/);
  assert.match(backend, /127\.0\.0\.1:56379:6379/);
  assert.match(backend, /test:db:prepare/);
  assert.match(backend, /test:db:seed/);
  assert.match(backend, /test:full/);
  assert.match(backend, /test:node/);
  assert.match(backend, /build:prod/);
  assert.match(backend, /prisma validate/);
  assert.match(backend, /require-test-summary\.mjs[\s\S]*jest/);
  assert.doesNotMatch(backend, /\$\{\{\s*secrets\./);
  assert.doesNotMatch(backend, /(?:id-token|contents|packages|actions):\s*write|write-all/);
  assert.match(backend, /npm ci --engine-strict/);
  assert.match(backend, /node-version:\s*['"]22\.23\.5['"]/);
});
