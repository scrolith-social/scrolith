import assert from 'node:assert/strict';
import test from 'node:test';
import {
  bindRuntimeRoleGuardReport,
  EXPECTED_CANDIDATE_ROOT_SHA,
  EXPECTED_FRONTEND_GITLINK_SHA,
} from './bind-runtime-role-guard-report.mjs';

test('binds the machine-readable guard report to exact candidate root and frontend gitlink', () => {
  const jest = { testResults: [] };
  const bound = bindRuntimeRoleGuardReport(jest, {
    rootSha: EXPECTED_CANDIDATE_ROOT_SHA,
    frontendGitlinkSha: EXPECTED_FRONTEND_GITLINK_SHA,
    frontendHeadSha: EXPECTED_FRONTEND_GITLINK_SHA,
  });
  assert.equal(bound.schemaVersion, 1);
  assert.equal(bound.jest, jest);
  assert.equal(bound.source.rootSha, EXPECTED_CANDIDATE_ROOT_SHA);
  assert.equal(bound.source.frontendGitlinkSha, EXPECTED_FRONTEND_GITLINK_SHA);
  assert.doesNotMatch(JSON.stringify(bound), /password|token|DATABASE_URL|secret/i);
});

test('rejects reports without source identities and any source or gitlink mismatch', () => {
  const jest = { testResults: [] };
  const base = {
    rootSha: EXPECTED_CANDIDATE_ROOT_SHA,
    frontendGitlinkSha: EXPECTED_FRONTEND_GITLINK_SHA,
    frontendHeadSha: EXPECTED_FRONTEND_GITLINK_SHA,
  };
  assert.throws(() => bindRuntimeRoleGuardReport(null, base), /Jest report/);
  assert.throws(() => bindRuntimeRoleGuardReport(jest, {}), /backend source pin/);
  assert.throws(() => bindRuntimeRoleGuardReport(jest, { ...base, rootSha: '0'.repeat(40) }), /backend source pin/);
  assert.throws(() => bindRuntimeRoleGuardReport(jest, { ...base, frontendGitlinkSha: '0'.repeat(40) }), /frontend source pin/);
  assert.throws(() => bindRuntimeRoleGuardReport(jest, { ...base, frontendHeadSha: '0'.repeat(40) }), /frontend source pin/);
});
