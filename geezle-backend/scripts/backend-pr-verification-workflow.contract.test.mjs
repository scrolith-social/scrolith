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

test('backend verification runs for backend/main and the exact KYC candidate base branch', () => {
  const pullRequest = workflow.match(/^  pull_request:\r?\n([\s\S]*?)(?=^  [a-z_]+:|^permissions:)/m)?.[1];
  assert.ok(pullRequest, 'pull_request trigger must be present');
  const branches = [...pullRequest.matchAll(/^\s+- ([^\s#]+)\s*$/gm)].map((match) => match[1]);
  assert.deepEqual(branches, ['backend/main', 'codex/image-upload-persistence-20261201']);
});

test('candidate validation checks out the exact PR head without a writable checkout credential', () => {
  assert.match(workflow, /Checkout PR source[\s\S]*?persist-credentials: false[\s\S]*?ref: \$\{\{ github\.event\.pull_request\.head\.sha \}\}[\s\S]*?submodules: true/);
  assert.match(workflow, /Checkout base workflow contract for exact-source CI[\s\S]*?ref: \$\{\{ github\.event\.pull_request\.base\.sha \}\}[\s\S]*?persist-credentials: false[\s\S]*?submodules: false/);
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

test('candidate Bicep templates compile from the repository root', () => {
  const bicepStep = workflow.match(
    /^      - name: Compile candidate KYC Bicep templates\r?\n([\s\S]*?)(?=^      - name: |^    [a-z])/m
  )?.[1];
  assert.ok(bicepStep, 'candidate Bicep compilation step must be present');
  assert.match(bicepStep, /^        working-directory: \.\s*$/m);
  assert.match(bicepStep, /az bicep build[\s\S]*?--file deploy\/azure\/kyc-candidate-acceptance\.bicep/);
  assert.match(bicepStep, /az bicep build[\s\S]*?--file deploy\/azure\/kyc-candidate-acceptance-resources\.bicep/);
});
