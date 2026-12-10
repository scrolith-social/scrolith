import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import {
  APPROVED_APP_SHA,
  CANDIDATE_ANCESTOR_SHA,
  CANDIDATE_ROOT_SHA,
  FRONTEND_SHA,
  validationContextFromEnvironment,
  validateProvenanceBindings,
} from './write-validation-provenance.mjs';

const context = {
  expectedCheckoutSha: 'a'.repeat(40),
  pullRequestHeadSha: 'a'.repeat(40),
  pullRequestBaseSha: 'b'.repeat(40),
};
const identity = {
  checkoutSha: 'a'.repeat(40),
  candidateSha: CANDIDATE_ROOT_SHA,
  frontendGitlinkSha: FRONTEND_SHA,
  frontendHeadSha: FRONTEND_SHA,
};

test('provenance accepts exact event head and immutable candidate source pins', () => {
  assert.doesNotThrow(() => validateProvenanceBindings({ ...identity, context }));
  assert.equal(CANDIDATE_ANCESTOR_SHA, 'eee4fa18f3a84d554aadea5ac0b2073f0dd51efb');
  assert.equal(APPROVED_APP_SHA, 'c45ae40c8f054abd35c8698f838056be9122663d');
});
test('provenance metadata explicitly identifies itself as unsigned and not an attestation', async () => {
  const source = await readFile(new URL('./write-validation-provenance.mjs', import.meta.url), 'utf8');
  assert.match(source, /kind: 'unsigned-validation-metadata'/);
  assert.match(source, /signedAttestation: false/);
  assert.match(source, /signed_attestation=\$\{output\.provenance\.signedAttestation\}/);
});

test('provenance rejects synthetic merge checkout, wrong candidate pins, and malformed base SHA', () => {
  assert.throws(() => validateProvenanceBindings({ ...identity, checkoutSha: 'c'.repeat(40), context }), /event head/);
  assert.throws(() => validateProvenanceBindings({ ...identity, candidateSha: 'd'.repeat(40), context }), /candidate root/);
  assert.throws(() => validateProvenanceBindings({ ...identity, frontendHeadSha: 'd'.repeat(40), context }), /candidate root/);
  assert.throws(() => validateProvenanceBindings({ ...identity, context: { ...context, pullRequestHeadSha: 'e'.repeat(40) } }), /exact head/);
  assert.throws(() => validateProvenanceBindings({ ...identity, context: { ...context, pullRequestBaseSha: 'not-a-sha' } }), /base SHA/);
});

test('provenance reads workflow-provided, non-reserved PR metadata variables', () => {
  const context = validationContextFromEnvironment({
    GITHUB_EVENT_NAME: 'pull_request',
    GITHUB_REF: 'refs/pull/239/merge',
    GITHUB_SHA: 'f'.repeat(40),
    GITHUB_HEAD_REF: 'codex/validation',
    GITHUB_BASE_REF: 'main',
    VALIDATION_HEAD_SHA: 'a'.repeat(40),
    PR_HEAD_SHA: 'a'.repeat(40),
    PR_BASE_SHA: 'b'.repeat(40),
    PR_BASE_REF: 'main',
    PR_NUMBER: '239',
    GITHUB_RUN_ID: '1234',
    GITHUB_RUN_ATTEMPT: '2',
    RUNNER_OS: 'Linux',
  });
  assert.equal(context.expectedCheckoutSha, 'a'.repeat(40));
  assert.equal(context.pullRequestHeadSha, 'a'.repeat(40));
  assert.equal(context.pullRequestBaseSha, 'b'.repeat(40));
  assert.equal(context.pullRequestBaseRef, 'main');
  assert.equal(context.pullRequestNumber, '239');
  assert.equal(context.branch, 'codex/validation');
  assert.equal(context.runId, '1234');
});

test('provenance falls back to push event SHA and leaves pull request metadata absent', () => {
  const context = validationContextFromEnvironment({
    GITHUB_EVENT_NAME: 'push',
    GITHUB_SHA: 'c'.repeat(40),
    GITHUB_REF: 'refs/heads/codex/validation',
    GITHUB_REF_NAME: 'codex/validation',
  });
  assert.equal(context.expectedCheckoutSha, 'c'.repeat(40));
  assert.equal(context.pullRequestHeadSha, '');
  assert.equal(context.pullRequestBaseSha, '');
  assert.equal(context.pullRequestNumber, '');
});
