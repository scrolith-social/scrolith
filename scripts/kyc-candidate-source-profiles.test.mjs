import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { SOURCE_PROFILES, resolveSourceProfile } from './kyc-candidate-source-profiles.mjs';

const APPROVED_ROOT = 'c45ae40c8f054abd35c8698f838056be9122663d';
const APPROVED_FRONTEND = '4ba640f1ce7eb5fd6eda81030d4567e0ca4feb9e';
const FINAL_ROOT = '6515a054661325da7ae2f82be5973229e8fd33ed';
const PREVIOUS_FINAL_ROOT = '2889c62614f9456ef7f3d9cc8420f104ec2ad665';
const FINAL_FRONTEND = '97a00403fc2c95ca560731fa1bd8038b704ca391';

test('source profiles bind approved publisher and final scan-only inputs without changing the publisher pin', () => {
  assert.equal(SOURCE_PROFILES['approved-release'].rootCommit, APPROVED_ROOT);
  assert.equal(SOURCE_PROFILES['approved-release'].frontendGitlink, APPROVED_FRONTEND);
  assert.equal(SOURCE_PROFILES['approved-release'].publisherEligibleSource, true);
  assert.equal(SOURCE_PROFILES['approved-release'].archiveSuffix, '');
  assert.equal(SOURCE_PROFILES['final-source-scan-only'].rootCommit, FINAL_ROOT);
  assert.equal(SOURCE_PROFILES['final-source-scan-only'].frontendGitlink, FINAL_FRONTEND);
  assert.equal(SOURCE_PROFILES['final-source-scan-only'].publisherEligibleSource, false);
  assert.equal(SOURCE_PROFILES['final-source-scan-only'].artifactDestination, 'local-oci-archive');
  assert.equal(SOURCE_PROFILES['final-source-scan-only'].archiveSuffix, '-6515a054');
  assert.ok(SOURCE_PROFILES['final-source-scan-only'].requiredRootAncestors.includes(APPROVED_ROOT));
  assert.ok(SOURCE_PROFILES['final-source-scan-only'].requiredRootAncestors.includes(PREVIOUS_FINAL_ROOT));
  assert.ok(SOURCE_PROFILES['final-source-scan-only'].requiredRootAncestors.includes(
    '4443d68e78064dcb03af64f622bb8503bcd8c52b',
  ));
  assert.deepEqual(SOURCE_PROFILES['final-source-scan-only'].requiredFrontendAncestors, [APPROVED_FRONTEND]);
});

test('profile resolver and CLI reject mutable or unknown source pins', () => {
  assert.throws(() => resolveSourceProfile(FINAL_ROOT), /unknown fixed/);
  assert.throws(() => resolveSourceProfile('arbitrary'), /unknown fixed/);
  const result = spawnSync(process.execPath, [
    fileURLToPath(new URL('./kyc-candidate-source-profiles.mjs', import.meta.url)),
    FINAL_ROOT,
  ], { encoding: 'utf8' });
  assert.equal(result.status, 2);
  assert.equal(result.stdout, '');
  assert.equal(result.stderr, 'Unknown fixed KYC source profile.\n');
});
