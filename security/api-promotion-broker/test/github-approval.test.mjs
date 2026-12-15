import test from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync, sign } from 'node:crypto';
import { canonicalize } from '../src/canonical-json.mjs';
import { APPROVAL_ATTESTATION_SCHEMA, verifyExecutionApproval } from '../src/github-approval.mjs';
import { makeRequest, makeContext, PROMOTION_WORKFLOW_SHA, WORKFLOW_REF } from './fixtures.mjs';

const requestObject = makeRequest();
const stored = { request: requestObject, requestSha256: requestObject.requestSha256 };
const reviewerId = '12345';
const actorId = '55667';
const environmentId = '98765';
const keyId = 'security-owner-ed25519-2026-01';
const { publicKey, privateKey } = generateKeyPairSync('ed25519');
const publicKeyPem = publicKey.export({ type: 'spki', format: 'pem' });
const now = Date.parse('2026-12-15T08:00:00.000Z');

function payload(overrides = {}) {
  const promotion = requestObject.promotion;
  return {
    schema: APPROVAL_ATTESTATION_SCHEMA,
    keyId,
    decision: 'approve',
    requestSha256: requestObject.requestSha256,
    preparationRunId: String(promotion.runId),
    preparationRunAttempt: promotion.runAttempt,
    preparationCheckRunId: String(promotion.checkRunId),
    executionRunId: '60000000001',
    executionRunAttempt: 1,
    executionCheckRunId: '70000000002',
    executionWorkflowRef: WORKFLOW_REF,
    executionWorkflowSha: PROMOTION_WORKFLOW_SHA,
    environment: 'production-api-promotion',
    environmentId,
    actorId,
    reviewerId,
    issuedAt: new Date(now - 30_000).toISOString(),
    expiresAt: new Date(now + 4 * 60_000).toISOString(),
    ...overrides,
  };
}

function signed(payloadValue = payload(), key = privateKey) {
  return {
    payload: payloadValue,
    signature: sign(null, Buffer.from(canonicalize(payloadValue)), key).toString('base64url'),
  };
}

function makeGithub(overrides = {}) {
  return {
    async getRunAttempt() {
      return {
        id: 60000000001,
        run_attempt: 1,
        event: 'workflow_dispatch',
        head_branch: 'main',
        path: '.github/workflows/api-promotion.yml',
        head_sha: PROMOTION_WORKFLOW_SHA,
        repository: { id: 1154699949, full_name: 'scrolith-social/scrolith' },
        status: 'in_progress',
        actor: { id: Number(actorId) },
        ...overrides.run,
      };
    },
    async listRunJobs() {
      return [{
        name: 'execute-api-promotion',
        status: 'in_progress',
        conclusion: null,
        check_run_url: 'https://api.github.com/repos/scrolith-social/scrolith/check-runs/70000000002',
        ...overrides.job,
      }];
    },
    async getEnvironment() {
      return { id: Number(environmentId), name: 'production-api-promotion', ...overrides.environment };
    },
  };
}

function args(overrides = {}) {
  return {
    context: makeContext('execute', { workflowSha: PROMOTION_WORKFLOW_SHA, workflowRef: WORKFLOW_REF }),
    request: stored,
    approvalAttestation: signed(),
    github: makeGithub(),
    allowedReviewerIds: [reviewerId],
    expectedWorkflowPath: '.github/workflows/api-promotion.yml',
    expectedWorkflowSha: PROMOTION_WORKFLOW_SHA,
    expectedEnvironmentId: environmentId,
    attestationPublicKeyPem: publicKeyPem,
    attestationKeyId: keyId,
    now,
    ...overrides,
  };
}

test('accepts a verified independent signature bound to the exact request and execution run', async () => {
  const result = await verifyExecutionApproval(args());
  assert.equal(result.reviewerId, reviewerId);
  assert.equal(result.requestSha256, requestObject.requestSha256);
  assert.equal(result.actorId, actorId);
  assert.match(result.attestationSha256, /^[0-9a-f]{64}$/);
  assert.equal(Object.hasOwn(result, 'signature'), false);
  assert.equal(Object.hasOwn(result, 'approvalUpdatedAt'), false);
});

test('rejects an absent key, wrong key ID, malformed key, or invalid signature', async () => {
  await assert.rejects(verifyExecutionApproval({ ...args(), attestationPublicKeyPem: undefined }), /attestation is not configured/);
  await assert.rejects(verifyExecutionApproval({ ...args(), attestationKeyId: 'wrong-key-id' }), /attestation is malformed/);
  await assert.rejects(verifyExecutionApproval({ ...args(), attestationPublicKeyPem: 'not a key' }), /attestation is not configured/);
  const invalid = args();
  invalid.approvalAttestation.signature = 'A'.repeat(86);
  await assert.rejects(verifyExecutionApproval(invalid), /signature is invalid/);
});

test('rejects wrong schema, decision, request hash, run binding, environment, and reviewer', async () => {
  for (const change of [
    { schema: 'other/v1' },
    { decision: 'deny' },
    { requestSha256: '0'.repeat(64) },
    { preparationRunId: '60000000002' },
    { preparationCheckRunId: '70000000000' },
    { executionRunId: '60000000002' },
    { executionCheckRunId: '70000000003' },
    { environmentId: '11111' },
    { reviewerId: '888' },
    { reviewerId: actorId },
  ]) {
    const errorPattern = ['schema', 'decision'].some(key => Object.hasOwn(change, key))
      ? /malformed/
      : /does not match/;
    await assert.rejects(verifyExecutionApproval(args({ approvalAttestation: signed(payload(change)) })), errorPattern);
  }
});

test('rejects extra attestation members and approval from a non-allowlisted key', async () => {
  const extra = payload(); extra.unreviewed = true;
  await assert.rejects(verifyExecutionApproval(args({ approvalAttestation: signed(extra) })), /not configured/);
  await assert.rejects(verifyExecutionApproval(args({ allowedReviewerIds: ['99999'] })), /does not match/);
});

test('rejects expired, future, stale, or overlong approval attestations', async () => {
  const expired = payload({ issuedAt: new Date(now - 12 * 60_000).toISOString(), expiresAt: new Date(now - 60_000).toISOString() });
  const future = payload({ issuedAt: new Date(now + 60_000).toISOString() });
  const long = payload({ expiresAt: new Date(now + 11 * 60_000).toISOString() });
  for (const item of [expired, future, long]) {
    await assert.rejects(verifyExecutionApproval(args({ approvalAttestation: signed(item) })), /does not match/);
  }
});

test('checks live environment, run, and active execute job after signature validation', async () => {
  await assert.rejects(verifyExecutionApproval(args({ github: makeGithub({ environment: { id: 4 } }) })), /environment identity/);
  await assert.rejects(verifyExecutionApproval(args({ github: makeGithub({ run: { run_attempt: 2 } }) })), /run metadata/);
  await assert.rejects(verifyExecutionApproval(args({ github: makeGithub({ job: { check_run_url: 'https://api.github.com/repos/scrolith-social/scrolith/check-runs/1' } }) })), /job is not active/);
  await assert.rejects(verifyExecutionApproval({ ...args(), context: makeContext('execute', { runAttempt: 2 }) }), /workflow identity/);
});

test('rejects unpinned approver and mismatched request hash before reservation', async () => {
  await assert.rejects(verifyExecutionApproval({ ...args(), allowedReviewerIds: ['UNVERIFIED'] }), /not pinned/);
  await assert.rejects(verifyExecutionApproval({ ...args(), expectedEnvironmentId: 'UNVERIFIED' }), /environment ID/);
  const changed = { ...stored, requestSha256: '0'.repeat(64) };
  await assert.rejects(verifyExecutionApproval({ ...args(), request: changed }), /request or GitHub evidence reader/);
});
