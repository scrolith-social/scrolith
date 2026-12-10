import assert from 'node:assert/strict';
import test from 'node:test';
import {
  EXPECTED_CANDIDATE_INTEGRATION_SHA,
  EXPECTED_CANDIDATE_FRONTEND_SHA,
  EXPECTED_HARNESS_BLOB_SHA,
  EXPECTED_CMS_AUTH_TEST_BLOB_SHA,
  extendRoleHarness,
  extendAdminAuthorizationSuite,
  CMS_AUTH_TEST_RELATIVE_PATH,
  HARNESS_RELATIVE_PATH,
} from './extend-candidate-runtime-role-harness.mjs';

const original = `  runNode(
    [
      resolve(repoRoot, 'node_modules', 'jest', 'bin', 'jest.js'),
      '--config', 'jest.config.cjs', '--runInBand', '--runTestsByPath',
      'src/__tests__/community.financial-history.runtime.integration.test.ts',
      '--testTimeout=180000'
    ],
    repoRoot,
    httpTestEnv,
    'Actual-server financial-history HTTP regression under scrolith_runtime',
    15 * 60 * 1000
  );`;

test('only appends the Profile HTTP suite to the pinned disposable runtime-role harness', () => {
  const patched = extendRoleHarness(original);
  assert.match(patched, /community\.financial-history\.runtime\.integration\.test\.ts',[\s\S]*profile\.runtime-role\.integration\.test\.ts/);
  assert.match(patched, /Actual-server admin authorization, Profile, and financial-history HTTP regressions under scrolith_runtime/);
  assert.equal((patched.match(/profile\.runtime-role\.integration\.test\.ts/g) || []).length, 1);
  assert.equal((patched.match(/cms\.follow-onboarding\.http\.authorization\.integration\.test\.ts/g) || []).length, 1);
  assert.equal(EXPECTED_CANDIDATE_INTEGRATION_SHA, '4443d68e78064dcb03af64f622bb8503bcd8c52b');
  assert.equal(EXPECTED_CANDIDATE_FRONTEND_SHA, '4ba640f1ce7eb5fd6eda81030d4567e0ca4feb9e');
  assert.equal(EXPECTED_HARNESS_BLOB_SHA, '24ebebe5fa428fa300bbc9dc0a95e7ce55db838d');
  assert.equal(EXPECTED_CMS_AUTH_TEST_BLOB_SHA, '3c6ef51c242e4e62115b957550d18141c40610dc');
  assert.equal(HARNESS_RELATIVE_PATH, 'geezle-backend/scripts/test-populated-auth-session-upgrade.mjs');
  assert.equal(CMS_AUTH_TEST_RELATIVE_PATH, 'geezle-backend/src/__tests__/integration/cms.follow-onboarding.http.authorization.integration.test.ts');
});

const authorizationSuite = [
  "    const cmsRoutes = require('../../routes/cms').default;",
  "    const { adminMiddleware: realAdminMiddleware } = require('../../middleware/admin.middleware');",
  '    app = express();',
  "    app.get('/test/admin-bypass', realAdminMiddleware, (_req, res) => res.status(204).end());",
  "  test.each(['Finance Admin', 'staff_admin', 'not_admin'])(",
  "  test.each(['development', 'test'])('Azure-managed runtime rejects %s-mode auth and administrator bypasses', async (nodeEnv) => {",
  '    expect(adminBypassResponse.status).toBe(403);',
].join('\n');

test('candidate CMS suite exercises the real authentication-before-administration middleware chain', () => {
  const patched = extendAdminAuthorizationSuite(authorizationSuite);
  assert.match(patched, /authMiddleware: realAuthMiddleware/);
  assert.match(patched, /app\.get\('\/test\/admin-bypass', realAuthMiddleware, realAdminMiddleware/);
  assert.match(patched, /every authoritative administrative role is accepted/);
  assert.match(patched, /SUPERADMIN', 'SUPER_ADMIN', 'PLATFORM_ADMIN', 'PLATFORMADMIN', 'OWNER/);
  assert.match(patched, /forged role claims, malformed bearer tokens, and missing roles fail closed/);
  assert.match(patched, /staff Owner enters the authenticated admin shell/);
  assert.match(patched, /Support Staff/);
  assert.match(patched, /not_admin/);
  assert.match(patched, /test\.each\(\['development', 'test', 'production'\]\)/);
  assert.match(patched, /expect\(adminBypassResponse\.status\)\.toBe\(401\)/);
});

test('candidate CMS overlay refuses stale, partial, or duplicate authorization anchors', () => {
  assert.throws(() => extendAdminAuthorizationSuite(`${authorizationSuite}\n${authorizationSuite}`), /anchors/);
  assert.throws(() => extendAdminAuthorizationSuite(authorizationSuite.replace('adminMiddleware: realAdminMiddleware', 'other middleware')), /anchors/);
  assert.throws(() => extendAdminAuthorizationSuite('unrelated test source'), /anchors/);
});

test('refuses changed, duplicate, or missing harness anchors', () => {
  assert.throws(() => extendRoleHarness(`${original}\n${original}`), /anchors/);
  assert.throws(() => extendRoleHarness(original.replace('community.financial-history', 'different.suite')), /anchors/);
  assert.throws(() => extendRoleHarness('unrelated test harness'), /anchors/);
});
