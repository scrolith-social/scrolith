import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import test from 'node:test';

const workflow = readFileSync(new URL('../.github/workflows/kyc-final-source-six-image-scan.yml', import.meta.url), 'utf8')
  .replace(/\r\n/g, '\n');
const builder = readFileSync(new URL('./build-kyc-candidate-images.sh', import.meta.url), 'utf8')
  .replace(/\r\n/g, '\n');
const handoff = readFileSync(new URL('./kyc-candidate-oci-handoff.mjs', import.meta.url), 'utf8')
  .replace(/\r\n/g, '\n');
const publisher = readFileSync(new URL('./publish-kyc-candidate-images.sh', import.meta.url), 'utf8')
  .replace(/\r\n/g, '\n');

test('scan workflow is PR-only, pinned to the exact release-control base and has read-only permissions', () => {
  assert.match(workflow, /^on:\n  pull_request:/m);
  assert.match(workflow, /branches:\n\s+- codex\/kyc-go-bridge-release-20261210/);
  assert.match(workflow, /RELEASE_CONTROL_SHA: 333d3f6a6b487a95ca57884f0b3f7e25dc9f291c/);
  assert.match(workflow, /test "\$PR_BASE_SHA" = "\$RELEASE_CONTROL_SHA"/);
  assert.match(workflow, /merge-base --is-ancestor "\$RELEASE_CONTROL_SHA" "\$PR_HEAD_SHA"/);
  assert.match(workflow, /permissions:\n  contents: read\n\nconcurrency:/);
  assert.match(workflow, /permissions:\n      contents: read\n    defaults:/);
  assert.doesNotMatch(workflow, /workflow_dispatch|pull_request_target|repository_dispatch|schedule:|^\s+push:/m);
  assert.doesNotMatch(workflow, /id-token:\s*write|azure\/login|\$\{\{\s*secrets\.|AZURE_|DATABASE_URL|publish-candidate|deploy:/i);
  assert.match(workflow, /runs-on: ubuntu-24\.04/);
  assert.doesNotMatch(workflow, /runs-on: self-hosted/);
});

test('workflow pins proposed root and frontend, verifies history and selects only the fixed scan-only source profile', () => {
  assert.match(workflow, /SOURCE_ROOT_SHA: 6515a054661325da7ae2f82be5973229e8fd33ed/);
  assert.match(workflow, /SOURCE_FRONTEND_SHA: 97a00403fc2c95ca560731fa1bd8038b704ca391/);
  assert.match(workflow, /ref: 6515a054661325da7ae2f82be5973229e8fd33ed/);
  assert.match(workflow, /git ls-tree "\$SOURCE_ROOT_SHA" geezle/);
  assert.match(workflow, /2889c62614f9456ef7f3d9cc8420f104ec2ad665; do/);
  assert.match(workflow, /git submodule update --init geezle/);
  assert.doesNotMatch(workflow, /submodule update --init --depth/);
  assert.match(workflow, /test "\$\(git -C geezle rev-parse HEAD\)" = "\$SOURCE_FRONTEND_SHA"/);
  assert.match(workflow, /git -C geezle merge-base --is-ancestor/);
  assert.match(workflow, /KYC_SOURCE_PROFILE: final-source-scan-only/);
  assert.match(builder, /source_profile_name="\$\{KYC_SOURCE_PROFILE:-approved-release\}"/);
  assert.match(builder, /requiredRootAncestors/);
  assert.match(builder, /requiredFrontendAncestors/);
});

test('all six real OCI archives are built, unsuppressed scans and SBOMs are source-bound, and handoff gates artifact upload', () => {
  assert.match(workflow, /Build six exact proposed-source images and run unsuppressed scans/);
  assert.match(workflow, /Run source-profile, handoff, and release-control contract tests/);
  assert.match(workflow, /kyc-candidate-oci-handoff\.mjs[\s\S]*--final-source-scan-only/);
  assert.match(workflow, /Upload exact scanned local OCI archives for review only[\s\S]*steps\.build-scan\.outcome == 'success' && steps\.validate-handoff\.outcome == 'success'/);
  assert.match(workflow, /retention-days: 7/);
  assert.match(workflow, /retention-days: 14/);
  assert.match(builder, /--scanners vuln,misconfig,secret/);
  assert.match(builder, /--severity UNKNOWN,LOW,MEDIUM,HIGH,CRITICAL/);
  assert.match(builder, /--ignorefile \/dev\/null/);
  assert.match(builder, /--format cyclonedx/);
  assert.match(builder, /scrolith\.source\.rootCommit/);
  assert.match(builder, /source_profile_name/);
  assert.match(builder, /local_tag="kyc-candidate-local:\$\{key\}-\$\{run_id\}-\$\{run_attempt\}-\$\{expected_root_sha:0:8\}"/);
  assert.match(builder, /artifact_destination=local-oci-archive/);
  assert.match(handoff, /validateFinalSourceScanOnlyHandoff/);
  assert.match(handoff, /sourceProfile\.rootCommit/);
  assert.match(handoff, /sourceProfile\.frontendGitlink/);
  assert.match(handoff, /validated_scanned_oci_handoffs=6/);
});

test('final source scan evidence cannot enter the approved publisher path', () => {
  assert.match(handoff, /export async function validateHandoff\(evidenceDir, archiveDir\)[\s\S]*resolveSourceProfile\('approved-release'\)/);
  assert.match(handoff, /args\.length === 3 && args\[2\] === '--final-source-scan-only'/);
  assert.match(publisher, /node "\$tools_dir\/scripts\/kyc-candidate-oci-handoff\.mjs" "\$evidence_dir" "\$archive_dir"/);
  assert.doesNotMatch(publisher, /final-source-scan-only/);
});

test('reviewed frontend patch is exercised by the actual Docker build and no existing workflow targets the stacked PR base', () => {
  assert.ok(process.env.SOURCE_DIR, 'SOURCE_DIR must refer to the exact checked-out application source');
  const sourceRoot = process.env.SOURCE_DIR;
  const dockerfile = readFileSync(resolve(sourceRoot, 'deploy/docker/frontend.Dockerfile'), 'utf8')
    .replace(/\r\n/g, '\n');
  const packageJson = JSON.parse(readFileSync(resolve(sourceRoot, 'geezle/package.json'), 'utf8'));
  assert.equal(packageJson.scripts.postinstall, 'node scripts/applyDependencyPatches.cjs');
  assert.match(dockerfile, /COPY geezle\/scripts\/applyDependencyPatches\.cjs/);
  assert.match(dockerfile, /COPY geezle\/patches\/temp\+0\.9\.4\.patch/);
  assert.match(dockerfile, /RUN npm ci[\s\S]*--fetch-retries=5/);
  assert.match(dockerfile, /COPY geezle\/ \.\//);

  for (const file of [
    '../.github/workflows/ci.yml',
    '../.github/workflows/ci-secrets.yml',
    '../.github/workflows/kyc-candidate-six-image-release.yml',
    '../.github/workflows/backend-api-production-release.yml',
  ]) {
    const text = readFileSync(new URL(file, import.meta.url), 'utf8').replace(/\r\n/g, '\n');
    const pullRequest = text.match(/^  pull_request:\n([\s\S]*?)(?=^  [a-z_]+:|^permissions:|^jobs:)/m)?.[1] ?? '';
    assert.doesNotMatch(pullRequest, /codex\/kyc-go-bridge-release-20261210/);
  }
});
