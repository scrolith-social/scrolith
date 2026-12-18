import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { validateReleasePlan } from './new-account-release-preflight.mjs';

const sample = {
  tenantId: '11111111-1111-4111-8111-111111111111',
  subscriptionId: '22222222-2222-4222-8222-222222222222',
  resourceGroup: 'synthetic-test-rg',
  registryName: 'syntheticregistry',
  apiAppName: 'synthetic-api',
  publisherClientId: '33333333-3333-4333-8333-333333333333',
  deployerClientId: '44444444-4444-4444-8444-444444444444',
  apiImage: 'syntheticregistry.azurecr.io/scrolith-backend-runtime@sha256:' + 'a'.repeat(64),
  sourceCommit: 'b'.repeat(40),
  dataDecision: {
    mode: 'restore',
    ownerDecisionReference: 'synthetic-decision',
    recoveryAssessmentReference: 'synthetic-assessment',
    restoreEvidenceReference: 'synthetic-backup-check'
  }
};

test('requires an explicit validated-shape plan for restore and new empty data', () => {
  assert.equal(validateReleasePlan(sample), true);
  assert.equal(validateReleasePlan({ ...sample, dataDecision: { ...sample.dataDecision, mode: 'new-empty', restoreEvidenceReference: '' } }), true);
  const example = JSON.parse(readFileSync(new URL('../infra/new-account/release-plan.example.json', import.meta.url)));
  assert.equal(validateReleasePlan(example), false);
});

test('rejects mutable images, malformed identifiers, missing decisions and credentials', () => {
  for (const change of [
    { tenantId: 'UNVERIFIED' },
    { subscriptionId: sample.tenantId },
    { deployerClientId: sample.publisherClientId },
    { apiImage: 'syntheticregistry.azurecr.io/scrolith-backend-runtime:latest' },
    { apiImage: 'other.azurecr.io/scrolith-backend-runtime@sha256:' + 'a'.repeat(64) },
    { sourceCommit: 'branch-name' },
    { dataDecision: { ...sample.dataDecision, restoreEvidenceReference: '' } },
    { dataDecision: { ...sample.dataDecision, ownerDecisionReference: 'UNVERIFIED' } },
    { password: 'synthetic-sensitive-value' }
  ]) assert.equal(validateReleasePlan({ ...sample, ...change }), false);
});

test('CLI fails closed without printing supplied input or credentials', () => {
  const script = fileURLToPath(new URL('./new-account-release-preflight.mjs', import.meta.url));
  const example = fileURLToPath(new URL('../infra/new-account/release-plan.example.json', import.meta.url));
  const result = spawnSync(process.execPath, [script, example], { encoding: 'utf8' });
  assert.equal(result.status, 1);
  assert.equal(result.stdout, '');
  assert.equal(result.stderr, 'Release plan validation failed. No resources were inspected or changed.\n');
});
