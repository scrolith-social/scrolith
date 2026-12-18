import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
import test from 'node:test';

const repositoryRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const workflow = readFileSync(
  resolve(repositoryRoot, '.github/workflows/backend-pr-verification.yml'),
  'utf8'
);
const integrationWorkflow = readFileSync(
  resolve(repositoryRoot, '.github/workflows/integration.yml'),
  'utf8'
);

function assertBackendMainPushTrigger(source, workflowName) {
  const push = source.match(/^  push:\r?\n([\s\S]*?)(?=^  [a-z_]+:|^permissions:)/m)?.[1];
  assert.ok(push, `${workflowName} must run on push`);
  assert.match(push, /^\s+branches:\r?\n\s+- backend\/main\s*$/m);
  assert.doesNotMatch(push, /^\s+- (?!backend\/main\b)[^\s#]+/m,
    `${workflowName} push scope must remain backend/main only`);
}

test('backend verification and integration run after merges to backend/main only', () => {
  assertBackendMainPushTrigger(workflow, 'backend verification');
  assertBackendMainPushTrigger(integrationWorkflow, 'integration workflow');
});

test('backend verification runs for backend/main and the exact KYC candidate base branch', () => {
  const pullRequest = workflow.match(/^  pull_request:\r?\n([\s\S]*?)(?=^  [a-z_]+:|^permissions:)/m)?.[1];
  assert.ok(pullRequest, 'pull_request trigger must be present');
  const branches = [...pullRequest.matchAll(/^\s+- ([^\s#]+)\s*$/gm)].map((match) => match[1]);
  assert.deepEqual(branches, ['backend/main', 'codex/image-upload-persistence-20261201']);
});

test('candidate validation checks out the exact PR head without a writable checkout credential', () => {
  assert.match(workflow, /Checkout PR source[\s\S]*?persist-credentials: false[\s\S]*?ref: \$\{\{ github\.event\.pull_request\.head\.sha \|\| github\.sha \}\}[\s\S]*?submodules: true/);
  assert.match(workflow, /Checkout base workflow contract for exact-source CI[\s\S]*?ref: \$\{\{ github\.event\.pull_request\.base\.sha \|\| github\.event\.before \|\| github\.sha \}\}[\s\S]*?persist-credentials: false[\s\S]*?submodules: false/);
  assert.match(workflow, /SCROLITH_ROLE_TEST_SOURCE_SHA: \$\{\{ github\.event\.pull_request\.head\.sha \|\| github\.sha \}\}/);
  assert.match(workflow, /migration_statuses=.*github\.event\.pull_request\.base\.sha \|\| github\.event\.before \|\| github\.sha/);
  assert.match(workflow, /git diff --check .*github\.event\.pull_request\.base\.sha \|\| github\.event\.before \|\| github\.sha/);
  assert.match(workflow, /Checkout exact PR source[\s\S]*?ref: \$\{\{ github\.event\.pull_request\.head\.sha \|\| github\.sha \}\}/);
  assert.match(integrationWorkflow, /PR_BASE_SHA: \$\{\{ github\.event\.pull_request\.base\.sha \|\| github\.event\.before \|\| github\.sha \}\}/);
  assert.match(integrationWorkflow, /PR_HEAD_SHA: \$\{\{ github\.event\.pull_request\.head\.sha \|\| github\.sha \}\}/);
});

test('workflow stays credential-free and runs the full disposable backend validation gates', () => {
  assert.match(workflow, /^permissions:\r?\n  contents: read\s*$/m);
  assert.doesNotMatch(workflow, /id-token:\s*write|secrets\./);
  assert.match(workflow, /image: postgres:17\.12-bookworm@sha256:/);
  assert.match(workflow, /image: redis:7-alpine@sha256:/);
  assert.match(workflow, /npm run test:full/);
  assert.match(workflow, /npm run build:prod/);
  assert.match(workflow, /npm audit --registry=https:\/\/registry\.npmjs\.org --omit=dev --audit-level=high/);
  assert.match(workflow, /production-role-postgres17\.test\.mjs/);
  assert.match(workflow, /hashFiles\('geezle-backend\/scripts\/migrator-image\.contract\.test\.mjs'\)/);
  assert.match(workflow, /contract_test="\$GITHUB_WORKSPACE\/\.workflow-contract-base\/geezle-backend\/scripts\/backend-pr-verification-workflow\.contract\.test\.mjs"/);
  assert.match(workflow, /if \[\[ ! -f "\$contract_test" \]\]; then/);
  assert.match(workflow, /contract_test="\$GITHUB_WORKSPACE\/geezle-backend\/scripts\/backend-pr-verification-workflow\.contract\.test\.mjs"/);
});

test('both merge-validation workflows stay read-only and contain no release or cloud path', () => {
  for (const [name, source] of [['backend verification', workflow], ['integration', integrationWorkflow]]) {
    assert.match(source, /^permissions:\r?\n  contents: read\s*$/m, `${name} permissions must be read-only`);
    assert.doesNotMatch(source, /id-token:\s*write|secrets\.|az login|docker push|publish_images|deploy_to_production_api/,
      `${name} must not gain cloud authentication, publication, or deployment behavior`);
  }
});

test('PG17 role-test artifact uploads only the sanitized summary on success or failure', () => {
  const upload = workflow.match(
    /^      - name: Upload sanitized PostgreSQL 17 role-test summary\r?\n([\s\S]*?)(?=^      - name: |^    [a-z])/m
  )?.[1];
  assert.ok(upload, 'the PG17 role summary upload must be present');
  assert.match(upload, /^        if: always\(\)\s*$/m);
  assert.match(upload, /actions\/upload-artifact@b4b15b8c7c6ac21ea08fcf65892d2ee8f75cf882/);
  assert.match(upload, /pg17-role-validation-summary-\*\.json/);
  assert.doesNotMatch(upload, /pg17-role-validation-\*\.log|pg17-role-validation-\*\.json/,
    'detailed runner logs and the internal summary are not uploaded');
  assert.match(upload, /retention-days: 14/);
  assert.doesNotMatch(workflow, /id-token:\s*write|secrets\./);
});

test('dependency remediation runs standard Node 22 installation, full audits, and cross-platform checks', () => {
  const job = workflow.match(/^  dependency-remediation-compatibility:\r?\n([\s\S]*)$/m)?.[1] ?? '';
  assert.notEqual(job, '', 'the exact-PR compatibility job must exist');
  assert.match(job, /matrix:\r?\n\s+os: \[ubuntu-24\.04, windows-2022\]/);
  assert.match(job, /node-version: '22\.18\.0'/);
  assert.match(job, /npm ci[^\r\n]*--no-audit --no-fund/);
  assert.doesNotMatch(job, /npm ci[^\r\n]*--ignore-scripts/);
  assert.match(job, /npm run prisma:generate/);
  assert.match(job, /npm audit --registry=https:\/\/registry\.npmjs\.org --audit-level=low/);
  assert.match(job, /npm audit --registry=https:\/\/registry\.npmjs\.org --omit=dev --audit-level=low/);
  assert.match(job, /npm ls --all glob jest ts-jest tsx test-exclude minimatch/);
  assert.match(job, /npm explain glob[\s\S]*npm explain tsx[\s\S]*npm explain test-exclude/);
  assert.match(job, /test-exclude-compatibility\.test\.mjs/);
  assert.match(job, /tsx-watch-lifecycle\.test\.mjs/);
  assert.match(job, /safeObjectKey\.test\.ts src\/utils\/security\/requiredSecret\.test\.ts/);
  assert.doesNotMatch(job, /secrets\.|id-token:\s*write|az login|docker push|publish_images/);
});

test('candidate Bicep templates compile from the repository root', () => {
  const bicepStep = workflow.match(
    /^      - name: Compile candidate KYC Bicep templates\r?\n([\s\S]*?)(?=^      - name: |^    [a-z])/m
  )?.[1];
  assert.ok(bicepStep, 'candidate Bicep compilation step must be present');
  assert.match(bicepStep, /^        working-directory: \.\s*$/m);
  assert.match(bicepStep, /az bicep build[\s\S]*?--file deploy\/azure\/kyc-candidate-acceptance\.bicep/);
  assert.match(bicepStep, /az bicep build[\s\S]*?--file deploy\/azure\/kyc-candidate-acceptance-resources\.bicep/);
});
