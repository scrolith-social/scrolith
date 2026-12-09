import { createHash } from 'node:crypto';
import { readFile, realpath, writeFile } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

export const EXPECTED_CANDIDATE_INTEGRATION_SHA = '4443d68e78064dcb03af64f622bb8503bcd8c52b';
export const EXPECTED_CANDIDATE_FRONTEND_SHA = '4ba640f1ce7eb5fd6eda81030d4567e0ca4feb9e';
export const EXPECTED_HARNESS_BLOB_SHA = '24ebebe5fa428fa300bbc9dc0a95e7ce55db838d';
export const EXPECTED_CMS_AUTH_TEST_BLOB_SHA = '3c6ef51c242e4e62115b957550d18141c40610dc';
export const HARNESS_RELATIVE_PATH = 'geezle-backend/scripts/test-populated-auth-session-upgrade.mjs';
export const CMS_AUTH_TEST_RELATIVE_PATH = 'geezle-backend/src/__tests__/integration/cms.follow-onboarding.http.authorization.integration.test.ts';

const oldInvocation = `      'src/__tests__/community.financial-history.runtime.integration.test.ts',
      '--testTimeout=180000'`;
const newInvocation = `      'src/__tests__/community.financial-history.runtime.integration.test.ts',
      'src/__tests__/profile.runtime-role.integration.test.ts',
      'src/__tests__/integration/cms.follow-onboarding.http.authorization.integration.test.ts',
      '--testTimeout=180000'`;
const oldLabel = 'Actual-server financial-history HTTP regression under scrolith_runtime';
const newLabel = 'Actual-server admin authorization, Profile, and financial-history HTTP regressions under scrolith_runtime';
const oldAdminImport = "    const { adminMiddleware: realAdminMiddleware } = require('../../middleware/admin.middleware');";
const newAdminImport = `${oldAdminImport}\n    const { authMiddleware: realAuthMiddleware } = require('../../middleware/auth.middleware');`;
const oldAdminRoute = "    app.get('/test/admin-bypass', realAdminMiddleware, (_req, res) => res.status(204).end());";
const newAdminRoute = "    app.get('/test/admin-bypass', realAuthMiddleware, realAdminMiddleware, (_req, res) => res.status(204).end());";
const oldRoleCases = "  test.each(['Finance Admin', 'staff_admin', 'not_admin'])(";
const oldBypassCases = "  test.each(['development', 'test'])('Azure-managed runtime rejects %s-mode auth and administrator bypasses', async (nodeEnv) => {";
const newBypassCases = "  test.each(['development', 'test', 'production'])('managed runtime rejects %s-mode auth and administrator bypasses', async (nodeEnv) => {";
const oldBypassStatus = '    expect(adminBypassResponse.status).toBe(403);';
const newBypassStatus = '    expect(adminBypassResponse.status).toBe(401);';
const ownerBehaviorTest = [
  "  test('every authoritative administrative role is accepted from the authenticated user record', async () => {",
  "    for (const role of ['ADMIN', 'SUPERADMIN', 'SUPER_ADMIN', 'PLATFORM_ADMIN', 'PLATFORMADMIN', 'OWNER']) {",
  "      const suffix = role.toLowerCase().replace(/[^a-z0-9]+/g, '-');",
  "      const user: SyntheticUser = { id: `authoritative-${suffix}`, email: `${suffix}@example.invalid`, role, isActive: true };",
  '      seedUser(user);',
  "      const response = await request(app).get('/test/admin-bypass').set(await authorizationHeader(user));",
  '      expect(response.status).toBe(204);',
  '    }',
  '  });',
  '',
  "  test('forged role claims, malformed bearer tokens, and missing roles fail closed', async () => {",
  "    const jwt = require('jsonwebtoken');",
  "    const ordinary: SyntheticUser = { id: 'ordinary-role-claim', email: 'ordinary-role-claim@example.invalid', role: 'USER', isActive: true };",
  '    seedUser(ordinary);',
  '    const token = await issueAuthSessionToken(ordinary.id);',
  '    const claims = jwt.decode(token);',
  "    const forgedRole = jwt.sign({ ...claims, role: 'ADMIN' }, JWT_SECRET, { algorithm: 'HS256' });",
  "    const forgedResponse = await request(app).get('/test/admin-bypass').set({ Authorization: `Bearer ${forgedRole}` });",
  "    const malformedResponse = await request(app).get('/test/admin-bypass').set({ Authorization: 'Bearer not-a-jwt' });",
  "    const missingRoleToken = jwt.sign({ id: 'missing-role', email: 'missing-role@example.invalid', sid: 'A'.repeat(43), sv: 0 }, JWT_SECRET, { expiresIn: '1h' });",
  "    const missingRoleResponse = await request(app).get('/test/admin-bypass').set({ Authorization: `Bearer ${missingRoleToken}` });",
  '    expect(forgedResponse.status).toBe(403);',
  '    expect(malformedResponse.status).toBe(401);',
  '    expect(missingRoleResponse.status).toBe(401);',
  '  });',
  '',
  "  test('staff Owner enters the authenticated admin shell while unprivileged staff remain denied', async () => {",
  '    const owner: SyntheticUser = { id: \'staff-owner-shell\', email: \'owner-shell@example.invalid\', role: \'USER\', isActive: true };',
  '    const unprivilegedStaff: SyntheticUser = { id: \'staff-empty-shell\', email: \'staff-empty@example.invalid\', role: \'USER\', isActive: true };',
  "    seedUser(owner, staff('Owner', []));",
  "    seedUser(unprivilegedStaff, staff('Support Staff', []));",
  '',
  "    const ownerResponse = await request(app).get('/test/admin-bypass').set(await authorizationHeader(owner));",
  "    const staffResponse = await request(app).get('/test/admin-bypass').set(await authorizationHeader(unprivilegedStaff));",
  '    expect(ownerResponse.status).toBe(204);',
  '    expect(staffResponse.status).toBe(403);',
  '  });',
  '',
].join('\n');

export function extendRoleHarness(source) {
  const invocationCount = source.split(oldInvocation).length - 1;
  const labelCount = source.split(oldLabel).length - 1;
  if (invocationCount !== 1 || labelCount !== 1) {
    throw new Error('candidate runtime-role harness no longer matches the reviewed patch anchors');
  }
  return source.replace(oldInvocation, newInvocation).replace(oldLabel, newLabel);
}

export function extendAdminAuthorizationSuite(source) {
  const importCount = source.split(oldAdminImport).length - 1;
  const routeCount = source.split(oldAdminRoute).length - 1;
  const roleAnchorCount = source.split(oldRoleCases).length - 1;
  const bypassCasesCount = source.split(oldBypassCases).length - 1;
  const bypassStatusCount = source.split(oldBypassStatus).length - 1;
  if (importCount !== 1 || routeCount !== 1 || roleAnchorCount !== 1 || bypassCasesCount !== 1 || bypassStatusCount !== 1) {
    throw new Error('candidate admin authorization suite no longer matches the reviewed behavior-test anchors');
  }
  return source
    .replace(oldAdminImport, newAdminImport)
    .replace(oldAdminRoute, newAdminRoute)
    .replace(oldRoleCases, `${ownerBehaviorTest}${oldRoleCases}`)
    .replace(oldBypassCases, newBypassCases)
    .replace(oldBypassStatus, newBypassStatus);
}

function git(repo, ...args) {
  return execFileSync('git', ['-c', 'gc.auto=0', '-c', 'maintenance.auto=false', '-C', repo, ...args], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'ignore'],
  }).trim();
}

export async function patchCandidateRoleHarness(candidateRoot, provenancePath) {
  const root = await realpath(candidateRoot);
  if (git(root, 'rev-parse', 'HEAD') !== EXPECTED_CANDIDATE_INTEGRATION_SHA) {
    throw new Error('candidate integration source pin mismatch');
  }
  if (git(root, 'rev-parse', 'HEAD:geezle') !== EXPECTED_CANDIDATE_FRONTEND_SHA ||
      git(resolve(root, 'geezle'), 'rev-parse', 'HEAD') !== EXPECTED_CANDIDATE_FRONTEND_SHA) {
    throw new Error('candidate frontend gitlink or checkout differs from the approved source pin');
  }
  const targets = [
    { path: HARNESS_RELATIVE_PATH, blob: EXPECTED_HARNESS_BLOB_SHA, transform: extendRoleHarness },
    { path: CMS_AUTH_TEST_RELATIVE_PATH, blob: EXPECTED_CMS_AUTH_TEST_BLOB_SHA, transform: extendAdminAuthorizationSuite },
  ];
  const updates = [];
  for (const target of targets) {
    const expectedFile = resolve(root, target.path);
    const actualFile = await realpath(expectedFile);
    if (actualFile !== expectedFile || !actualFile.startsWith(`${root}${sep}`)) {
      throw new Error(`candidate test path escaped the pinned source checkout: ${target.path}`);
    }
    if (git(root, 'rev-parse', `HEAD:${target.path}`) !== target.blob) {
      throw new Error(`candidate test blob differs from the reviewed source: ${target.path}`);
    }
    if (git(root, 'diff', '--quiet', '--', target.path) !== '' ||
        git(root, 'diff', '--cached', '--quiet', '--', target.path) !== '') {
      throw new Error(`candidate test already has unreviewed changes: ${target.path}`);
    }
    const original = await readFile(expectedFile, 'utf8');
    updates.push({ path: target.path, file: expectedFile, original, updated: target.transform(original), blob: target.blob });
  }
  const resolvedProvenancePath = resolve(provenancePath);
  if (resolvedProvenancePath.startsWith(`${root}${sep}`)) {
    throw new Error('candidate overlay provenance must be stored outside the source checkout');
  }
  const sha256 = (value) => createHash('sha256').update(value).digest('hex');
  try {
    for (const update of updates) {
      await writeFile(update.file, update.updated, { encoding: 'utf8', flag: 'w' });
    }
  } catch (error) {
    for (const update of updates) await writeFile(update.file, update.original, { encoding: 'utf8', flag: 'w' });
    throw error;
  }
  const evidence = {
    schemaVersion: 1,
    purpose: 'run pinned CMS admin authorization, Profile, and financial-history HTTP regressions against disposable PostgreSQL under scrolith_runtime',
    candidateIntegrationCommit: EXPECTED_CANDIDATE_INTEGRATION_SHA,
    candidateFrontendCommit: EXPECTED_CANDIDATE_FRONTEND_SHA,
    modifiedFiles: updates.map((update) => ({
      path: update.path,
      originalBlob: update.blob,
      originalSha256: sha256(update.original),
      patchedSha256: sha256(update.updated),
    })),
    applicationSourceChanged: false,
  };
  try {
    await writeFile(resolvedProvenancePath, `${JSON.stringify(evidence, null, 2)}\n`, { encoding: 'utf8', mode: 0o600, flag: 'wx' });
  } catch (error) {
    for (const update of updates) await writeFile(update.file, update.original, { encoding: 'utf8', flag: 'w' });
    throw error;
  }
  return evidence;
}

async function main() {
  const [candidateRoot, provenancePath] = process.argv.slice(2);
  if (!candidateRoot || !provenancePath || process.env.GITHUB_ACTIONS !== 'true' || process.env.CI !== 'true') {
    throw new Error('expected the pinned candidate root and runner-temp evidence path inside GitHub Actions');
  }
  const evidence = await patchCandidateRoleHarness(candidateRoot, provenancePath);
  console.log(`candidate_runtime_role_harness_overlay=pass source=${evidence.candidateIntegrationCommit} files=${evidence.modifiedFiles.length} application_source_changed=false`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error(`candidate role harness preparation rejected: ${error.message}`);
    process.exitCode = 1;
  });
}
