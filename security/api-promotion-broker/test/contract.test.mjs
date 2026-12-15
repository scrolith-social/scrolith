import test from 'node:test';
import assert from 'node:assert/strict';
import { validatePromotionRequest } from '../src/contract.mjs';
import { requestSha256 } from '../src/canonical-json.mjs';
import { makeRequest, PROMOTION_WORKFLOW_SHA } from './fixtures.mjs';

const now = Date.now();
function changed(mutator) {
  const value = structuredClone(makeRequest(undefined, now));
  mutator(value);
  value.requestSha256 = requestSha256(value);
  return value;
}
function reject(mutator, pattern) {
  const value = changed(mutator);
  assert.throws(() => validatePromotionRequest(value, { now, allowedPromotionWorkflowSha: PROMOTION_WORKFLOW_SHA }), pattern);
}

test('accepts the complete immutable, source-bound request shape', () => {
  const request = makeRequest(undefined, now);
  const result = validatePromotionRequest(request, { now, allowedPromotionWorkflowSha: PROMOTION_WORKFLOW_SHA });
  assert.equal(result.requestSha256, request.requestSha256);
  assert.equal(result.targetKey.includes('ca-scrolith-api-sea-prod'), true);
});

test('rejects missing and unknown request fields and an invalid request hash', () => {
  reject(value => { delete value.source.ownerId; }, /missing or unknown/);
  reject(value => { value.extra = 'x'; }, /missing or unknown/);
  const request = makeRequest(undefined, now);
  request.requestSha256 = '0'.repeat(64);
  assert.throws(() => validatePromotionRequest(request, { now, allowedPromotionWorkflowSha: PROMOTION_WORKFLOW_SHA }), /hash mismatch/);
});

test('rejects non-approved application source, frontend gitlink, or control workflow', () => {
  reject(value => { value.source.commit = '0'.repeat(40); }, /approved source commit/);
  reject(value => { value.source.frontendGitlink = '0'.repeat(40); }, /approved frontend gitlink/);
  reject(value => { value.source.controlWorkflowSha = '0'.repeat(40); }, /approved control workflow/);
});

test('rejects changed artifact identity and malformed artifact checksums', () => {
  reject(value => { value.publication.artifactId = '1'; }, /approved publication artifactId/);
  reject(value => { value.publication.archiveSha256 = 'not-a-digest'; }, /archiveSha256/);
  reject(value => { value.publication.artifactName = 'mutable-latest'; }, /artifact name/);
});

test('rejects stale, suppressed, non-vulnerability-only, or nonzero scan evidence', () => {
  reject(value => { value.publication.scan.scope = 'all-scans'; }, /scan scope/);
  reject(value => { value.publication.scan.suppressions = 1; }, /suppressions/);
  reject(value => { value.publication.scan.severityCounts.HIGH = 1; }, /severity count/);
  reject(value => { value.publication.scan.findingCount = 1; }, /finding count/);
  reject(value => { value.publication.scan.scanner = 'Trivy latest'; }, /scanner version/);
  reject(value => { value.publication.scan.databaseUpdatedAt = 'UNAVAILABLE'; value.publication.scan.databaseFreshness = 'recorded'; }, /database freshness/);
});

test('rejects any non-exact registry repository, manifest digest, or platform manifest', () => {
  reject(value => { value.publication.image.registry = 'other.azurecr.io'; }, /registry/);
  reject(value => { value.publication.image.repository = 'other/repository'; }, /repository/);
  reject(value => { value.publication.image.indexDigest = 'sha256:latest'; }, /OCI index digest/);
  reject(value => { value.publication.image.platformDigest = 'sha256:' + '0'.repeat(64); }, /approved platform digest/);
});

test('rejects promotion from an unapproved workflow, run, event, attempt, or job', () => {
  reject(value => { value.promotion.workflowSha = '0'.repeat(40); }, /promotion workflow SHA/);
  reject(value => { value.promotion.workflowRef = 'refs/heads/feature'; }, /workflow ref/);
  reject(value => { value.promotion.runAttempt = 101; }, /run attempt/);
  reject(value => { value.promotion.event = 'push'; }, /promotion event/);
  reject(value => { value.promotion.jobName = 'arbitrary-job'; }, /preparation job/);
});

test('rejects production target changes, tags, and arbitrary patch fields', () => {
  reject(value => { value.target.resourceId = '/subscriptions/other'; }, /target resource/);
  reject(value => { value.target.containerName = 'sidecar'; }, /target container/);
  reject(value => { value.mutation.imageRef = 'scrolithprodsea2026.azurecr.io/scrolith-backend-runtime:latest'; }, /mutation image/);
  reject(value => { value.mutation.script = 'az resource update'; }, /missing or unknown/);
});

test('request expiry is short-lived and future issuance is rejected', () => {
  reject(value => { value.expiresAt = new Date(Date.parse(value.issuedAt) + 31 * 60_000).toISOString(); }, /time window/);
  reject(value => { value.issuedAt = new Date(now + 2 * 60_000).toISOString(); value.expiresAt = new Date(now + 3 * 60_000).toISOString(); }, /time window/);
});
