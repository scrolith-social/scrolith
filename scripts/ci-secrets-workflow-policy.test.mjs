import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

const workflowUrl = new URL('../.github/workflows/ci-secrets.yml', import.meta.url);
const workflow = await readFile(workflowUrl, 'utf8');
const frontendWorkflow = await readFile(new URL('../.github/workflows/ci.yml', import.meta.url), 'utf8');
const lines = workflow.split(/\r?\n/);
const frontendLines = frontendWorkflow.split(/\r?\n/);

function topLevelJobRange(jobName) {
  const start = lines.findIndex((line) => line === `  ${jobName}:`);
  assert.notEqual(start, -1, `workflow must define the ${jobName} job`);

  let end = lines.findIndex((line, index) => index > start && /^  [A-Za-z0-9_-]+:\s*$/.test(line));
  if (end === -1) end = lines.length;
  return lines.slice(start, end).join('\n');
}

const buildJob = topLevelJobRange('build');
const deployJob = topLevelJobRange('deploy');
function frontendJobRange(jobName) {
  const start = frontendLines.findIndex((line) => line === `  ${jobName}:`);
  assert.notEqual(start, -1, `frontend workflow must define the ${jobName} job`);
  let end = frontendLines.findIndex((line, index) => index > start && /^  [A-Za-z0-9_-]+:\s*$/.test(line));
  if (end === -1) end = frontendLines.length;
  return frontendLines.slice(start, end).join('\n');
}
const frontendValidateJob = frontendJobRange('validate');
const frontendDeployJob = frontendJobRange('deploy');
const jobsStart = lines.findIndex((line) => line === 'jobs:');
assert.notEqual(jobsStart, -1, 'workflow must define jobs');
const beforeJobs = lines.slice(0, jobsStart).join('\n');
const secretRefs = [...workflow.matchAll(/\$\{\{\s*secrets\.([A-Z0-9_]+)\s*\}\}/g)].map((match) => match[1]);

test('pull-request build has no secret-bearing environment or secret references', () => {
  assert.doesNotMatch(beforeJobs, /^env:\s*$/m, 'workflow-level env can leak secrets to every job');
  assert.doesNotMatch(buildJob, /\$\{\{\s*secrets\./, 'build and PR-controlled scripts must receive no secrets');
  assert.doesNotMatch(buildJob, /\$\{\{\s*vars\./, 'build must not receive deployment configuration variables');
  assert.deepEqual(
    [...deployJob.matchAll(/\$\{\{\s*secrets\.([A-Z0-9_]+)\s*\}\}/g)].map((match) => match[1]).sort(),
    ['BACKEND_URL', 'DEPLOY_HOST', 'DEPLOY_HOST', 'DEPLOY_PATH', 'DEPLOY_PATH', 'DEPLOY_SSH_KEY', 'DEPLOY_USER', 'DEPLOY_USER'],
    'deployment secrets must be scoped to the protected deploy job',
  );
  assert.doesNotMatch(workflow, /\$\{\{\s*secrets\.EMAIL_HOST\s*\}\}/, 'email reporting secret must not be exposed');
  assert.deepEqual(secretRefs.sort(), [
    'BACKEND_URL',
    'DEPLOY_HOST', 'DEPLOY_HOST',
    'DEPLOY_PATH', 'DEPLOY_PATH',
    'DEPLOY_SSH_KEY',
    'DEPLOY_USER', 'DEPLOY_USER',
  ]);
  assert.doesNotMatch(workflow, /pull_request_target:/, 'privileged pull_request_target is not allowed');
});

test('workflow and jobs grant read-only repository access without cloud identity', () => {
  assert.match(beforeJobs, /^permissions:\s*\n  contents:\s*read\s*$/m);
  assert.match(buildJob, /permissions:\s*\n      contents:\s*read/);
  assert.match(deployJob, /permissions:\s*\n      contents:\s*read/);
  assert.doesNotMatch(workflow, /(?:id-token|contents|packages|actions):\s*write|write-all/);
  assert.doesNotMatch(workflow, /azure\/login|ACTIONS_ID_TOKEN_REQUEST_TOKEN/);
});

test('checkout credentials are not persisted for code-executing jobs', () => {
  const checkoutUses = lines
    .map((line, index) => ({ line, index }))
    .filter(({ line }) => /uses:\s*actions\/checkout@/.test(line));

  assert.equal(checkoutUses.length, 3, 'expected build, preflight, and deploy checkout steps');
  for (const { index } of checkoutUses) {
    const nextStep = lines.findIndex((line, candidate) => candidate > index && /^      - name:/.test(line));
    const step = lines.slice(index, nextStep === -1 ? lines.length : nextStep).join('\n');
    assert.match(step, /persist-credentials:\s*false/);
  }
});

test('deployment is restricted to manually authorized main runs and the protected environment', () => {
  assert.match(deployJob, /github\.event_name == 'workflow_dispatch'/);
  assert.match(deployJob, /github\.ref == 'refs\/heads\/main'/);
  assert.match(deployJob, /inputs\.deploy_production == true/);
  assert.match(deployJob, /environment:\s*\n      name:\s*production/);
  assert.doesNotMatch(buildJob, /\$\{\{\s*secrets\./);
});

test('legacy backend deployment requires a successful secret-free source preflight', () => {
  const start = lines.findIndex((line) => line === '  backend-release-preflight:');
  assert.notEqual(start, -1);
  const end = lines.findIndex((line, index) => index > start && /^  [A-Za-z0-9_-]+:\s*$/.test(line));
  const preflight = lines.slice(start, end < 0 ? lines.length : end).join('\n');
  assert.match(preflight, /EXPECTED_BACKEND_RELEASE_SHA:\s*UNVERIFIED/);
  assert.match(preflight, /geezle-backend\/package\.json/);
  assert.match(preflight, /geezle-backend\/package-lock\.json/);
  assert.doesNotMatch(preflight, /\$\{\{\s*secrets\.|id-token:\s*write/);
  assert.match(deployJob, /needs:\s*\[build,\s*backend-release-preflight\]/);
  assert.match(deployJob, /needs\.backend-release-preflight\.result == 'success'/);
  assert.doesNotMatch(deployJob.slice(0, deployJob.indexOf('- name: Validate deployment configuration')), /\$\{\{\s*secrets\./);
});

test('frontend CI uses an inert URL and production builds use the protected deployment URL', () => {
  assert.match(frontendValidateJob, /VITE_BACKEND_URL:\s*https:\/\/backend\.invalid/);
  assert.match(frontendValidateJob, /BACKEND_URL:\s*https:\/\/backend\.invalid/);
  assert.doesNotMatch(frontendValidateJob, /\$\{\{\s*secrets\./);
  const productionBuild = frontendDeployJob.match(/- name: Build frontend for production[\s\S]*?(?=\n      - name:|$)/)?.[0] ?? '';
  assert.match(productionBuild, /BACKEND_URL:\s*\$\{\{\s*secrets\.BACKEND_URL\s*\}\}/);
  assert.match(productionBuild, /npm run build/);
  const artifactStep = frontendValidateJob.match(/- name: Upload nondeployable frontend build artifact[\s\S]*?(?=\n      - name:|$)/)?.[0] ?? '';
  assert.match(artifactStep, /uses:\s*actions\/upload-artifact@cf430e030ddbb5b0abf93d22962f4752f3646cd9\s+# v7\.0\.2/);
  assert.match(artifactStep, /name:\s*frontend-dist-node-\$\{\{\s*matrix\.node\s*\}\}/);
  assert.match(artifactStep, /retention-days:\s*7/);
  assert.match(frontendValidateJob, /deploymentEligible:\s*false/);
  assert.match(frontendValidateJob, /backendUrlClass:\s*'inert-backend\.invalid'/);
  assert.doesNotMatch(frontendDeployJob, /download-artifact/);
  assert.doesNotMatch(frontendDeployJob, /frontend-dist-node-/);
  // Backend deployment still synchronizes the backend source after protected approval.
  assert.match(deployJob, /BACKEND_URL:\s*\$\{\{\s*secrets\.BACKEND_URL\s*\}\}/);
  assert.match(deployJob, /rsync[\s\S]*\.\/geezle-backend\//);
  assert.match(deployJob, /npm ci --omit=dev/);
  assert.doesNotMatch(deployJob, /npm run build/);
});

test('SSH deployment action is pinned to its verified upstream full commit SHA', () => {
  assert.match(
    deployJob,
    /uses:\s*webfactory\/ssh-agent@e83874834305fe9a4a2997156cb26c5de65a8555\s+# v0\.10\.0/,
  );
  assert.doesNotMatch(deployJob, /uses:\s*webfactory\/ssh-agent@v/);
});
