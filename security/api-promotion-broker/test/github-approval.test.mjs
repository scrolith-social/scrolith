import test from 'node:test';
import assert from 'node:assert/strict';
import { verifyExecutionApproval } from '../src/github-approval.mjs';
import { makeRequest, makeContext, PROMOTION_WORKFLOW_SHA, WORKFLOW_REF } from './fixtures.mjs';

const requestObject = makeRequest();
const stored = { request: requestObject, requestSha256: requestObject.requestSha256 };
const reviewerId = '12345';
const environmentId = '98765';

function makeGithub(overrides = {}) {
  return {
    async getRunAttempt() { return { id: 60000000001, run_attempt: 1, event: 'workflow_dispatch', head_branch: 'main', path: '.github/workflows/api-promotion.yml', head_sha: PROMOTION_WORKFLOW_SHA, repository: { id: 1154699949, full_name: 'scrolith-social/scrolith' }, status: 'in_progress', actor: { id: 55667 }, ...overrides.run }; },
    async listRunJobs() { return [{ name: 'execute-api-promotion', status: 'in_progress', conclusion: null, check_run_url: 'https://api.github.com/repos/scrolith-social/scrolith/check-runs/70000000002', ...overrides.job }]; },
    async listRunApprovals() { return [{ state: 'approved', user: { id: Number(reviewerId) }, comment: 'approve:' + requestObject.requestSha256, environments: [{ id: Number(environmentId), name: 'production-api-promotion' }], ...overrides.approval }]; },
    async getEnvironment() { return { id: Number(environmentId), name: 'production-api-promotion', ...overrides.environment }; },
  };
}
function args(overrides = {}) {
  return {
    context: makeContext('execute', { workflowSha: PROMOTION_WORKFLOW_SHA, workflowRef: WORKFLOW_REF }),
    request: stored,
    github: makeGithub(overrides),
    allowedReviewerIds: [reviewerId],
    expectedWorkflowPath: '.github/workflows/api-promotion.yml',
    expectedWorkflowSha: PROMOTION_WORKFLOW_SHA,
    expectedEnvironmentId: environmentId,
  };
}

test('accepts one exact, independent approval for the current run/job/environment/request hash', async () => {
  const result = await verifyExecutionApproval(args());
  assert.equal(result.reviewerId, reviewerId);
  assert.equal(result.requestSha256, requestObject.requestSha256);
  assert.equal(result.actorId, '55667');
  assert.equal(Object.hasOwn(result, 'approvalUpdatedAt'), false);
});

test('rejects an unverified reviewer pin and a mismatched environment ID', async () => {
  await assert.rejects(verifyExecutionApproval({ ...args(), allowedReviewerIds: ['UNVERIFIED'] }), /not pinned/);
  await assert.rejects(verifyExecutionApproval({ ...args(), expectedEnvironmentId: 'UNVERIFIED' }), /not independently pinned/);
  await assert.rejects(verifyExecutionApproval(args({ environment: { id: 4 } })), /environment identity/);
});

test('rejects wrong reviewer, self-review, wrong comment, and rejected approval', async () => {
  await assert.rejects(verifyExecutionApproval(args({ approval: { user: { id: 888 } } })), /No unique/);
  await assert.rejects(verifyExecutionApproval(args({ approval: { user: { id: 55667 } } })), /No unique/);
  await assert.rejects(verifyExecutionApproval(args({ approval: { comment: 'approved' } })), /No unique/);
  await assert.rejects(verifyExecutionApproval(args({ approval: { state: 'rejected' } })), /rejected/);
});

test('rejects approval for another environment or nonmatching run/job attempt', async () => {
  await assert.rejects(verifyExecutionApproval(args({ approval: { environments: [{ id: 1, name: 'staging' }] } })), /No unique/);
  await assert.rejects(verifyExecutionApproval(args({ run: { run_attempt: 2 } })), /metadata/);
  await assert.rejects(verifyExecutionApproval(args({ job: { check_run_url: 'https://api.github.com/repos/scrolith-social/scrolith/check-runs/1' } })), /job/);
  await assert.rejects(verifyExecutionApproval({ ...args(), context: makeContext('execute', { runAttempt: 2 }) }), /workflow identity/);
});

test('rejects multiple matching approvals and changed request hash', async () => {
  const github = makeGithub();
  const first = (await github.listRunApprovals())[0];
  github.listRunApprovals = async () => [first, { ...first, user: { id: 12346 } }];
  await assert.rejects(verifyExecutionApproval({ ...args(), github }), /No unique/);
  await assert.rejects(verifyExecutionApproval({ ...args(), request: { ...stored, requestSha256: '0'.repeat(64) } }), /hash/);
});
