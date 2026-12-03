import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

const read = (path) => readFile(new URL(path, import.meta.url), 'utf8');
const ROOT_SHA = 'eee4fa18f3a84d554aadea5ac0b2073f0dd51efb';
const FRONTEND_SHA = '4ba640f1ce7eb5fd6eda81030d4567e0ca4feb9e';
const ACR = 'scrolithkycpr179cand20261203.azurecr.io';
const repositories = [
  'scrolith/kyc-api',
  'scrolith/kyc-migrator',
  'scrolith/kyc-frontend-candidate',
  'scrolith/clamav',
  'scrolith/clamav-tls-bridge',
  'scrolith/kyc-redis',
];

const workflow = (await read('../.github/workflows/kyc-candidate-six-image-release.yml')).replace(/\r\n/g, '\n');
const builder = (await read('./build-kyc-candidate-images.sh')).replace(/\r\n/g, '\n');
const publisher = (await read('./publish-kyc-candidate-images.sh')).replace(/\r\n/g, '\n');
const ci = (await read('../.github/workflows/ci-secrets.yml')).replace(/\r\n/g, '\n');
const runbook = await read('../docs/KYC_CANDIDATE_ACCEPTANCE_RUNBOOK.md');

test('manual dispatch is main-only, publishing defaults off, and PR 210 approval gates all build work', () => {
  assert.match(workflow, /^on:\n  workflow_dispatch:/m);
  assert.match(workflow, /publish_images:[\s\S]*required: true\n\s+default: false/);
  assert.match(workflow, /test "\$GITHUB_REPOSITORY" = 'scrolith-social\/scrolith'/);
  assert.match(workflow, /test "\$GITHUB_REF" = 'refs\/heads\/main'/);
  assert.match(workflow, /kyc-candidate-pr210-gate\.mjs/);
  assert.match(workflow, /needs: require-reviewed-frontend-source/);
  assert.doesNotMatch(workflow, /^  (push|pull_request|schedule):/m);
});

test('the build checks out the exact PR 201 root and frontend pin with checkout credentials disabled', () => {
  assert.match(workflow, new RegExp(`SOURCE_ROOT_SHA: ${ROOT_SHA}`));
  assert.match(workflow, new RegExp(`SOURCE_FRONTEND_SHA: ${FRONTEND_SHA}`));
  assert.match(workflow, new RegExp(`ref: ${ROOT_SHA}`));
  assert.match(workflow, /git ls-tree "\$SOURCE_ROOT_SHA" geezle/);
  assert.match(workflow, /git submodule update --init --depth 1 geezle/);
  assert.match(workflow, /test "\$\(git -C geezle rev-parse HEAD\)" = "\$SOURCE_FRONTEND_SHA"/);
  assert.equal((workflow.match(/persist-credentials: false/g) ?? []).length, 4);
  assert.match(workflow, /build-kyc-candidate-images\.sh/);
  assert.match(builder, /--platform linux\/amd64 --pull --no-cache/);
  assert.match(builder, /--provenance=mode=max/);
  assert.match(builder, /local_config_digest/);
  assert.match(builder, /source-image-provenance\.json/);
});

test('build job passes the evidence directory variable required by the image builder', () => {
  const start = workflow.indexOf('  build-and-scan:\n');
  const end = workflow.indexOf('  publish-candidate-images:\n', start);
  assert.ok(start >= 0 && end > start);
  const buildJob = workflow.slice(start, end);
  assert.ok(buildJob.includes('EVIDENCE_DIR=%s'));
  assert.ok(buildJob.includes('>> "$GITHUB_ENV"'));
  assert.ok(!buildJob.includes('BUILD_EVIDENCE_DIR=%s'));
  assert.ok(builder.includes('${EVIDENCE_DIR:?EVIDENCE_DIR is required}'));
});
test('build-and-scan has no cloud identity or secrets and retains redacted scan evidence and exact-run image archives', () => {
  const start = workflow.indexOf('  build-and-scan:\n');
  const end = workflow.indexOf('  publish-candidate-images:\n', start);
  assert.ok(start >= 0 && end > start);
  const buildJob = workflow.slice(start, end);
  assert.match(buildJob, /permissions:\n      contents: read/);
  assert.doesNotMatch(buildJob, /id-token:\s*write|azure\/login|\$\{\{\s*secrets\./);
  assert.match(builder, /--ignorefile \/dev\/null/);
  assert.match(builder, /--severity UNKNOWN,LOW,MEDIUM,HIGH,CRITICAL/);
  assert.match(builder, /--scanners vuln,misconfig,secret/);
  assert.match(builder, /trivy .* config --timeout 45m/s);
  assert.match(builder, /source-secrets/);
  assert.match(workflow, /redacted build, SBOM, scan and provenance evidence[\s\S]*retention-days: 14/);
  assert.match(workflow, /Upload scanned image archives[\s\S]*retention-days: 1[\s\S]*compression-level: 0/);
  assert.match(workflow, /if: steps\.build-scan\.outcome == 'success'/);
});

test('publisher is opt-in, protected by the named environment, and uses only pinned candidate identity and destination', () => {
  const start = workflow.indexOf('  publish-candidate-images:\n');
  assert.ok(start >= 0);
  const publishJob = workflow.slice(start);
  assert.match(publishJob, /inputs\.publish_images == true/);
  assert.match(publishJob, /environment:\n      name: kyc-candidate-image/);
  assert.match(publishJob, /permissions:\n      contents: read\n      id-token: write/);
  assert.match(publishJob, /set \+x\s+umask 077\s+private=/);
  assert.match(workflow, /AZURE_CLIENT_ID_EXPECTED: 761db167-7467-4f7b-9a21-94714f222a2d/);
  assert.match(workflow, /AZURE_TENANT_ID_EXPECTED: 3d2dc6a0-4ad4-4fa4-8c11-7a26b6bc99e5/);
  assert.match(workflow, /AZURE_SUBSCRIPTION_ID_EXPECTED: d256e51d-950a-4141-9209-462302844a14/);
  assert.match(publishJob, /test "\$AZURE_CLIENT_ID" = "\$AZURE_CLIENT_ID_EXPECTED"/);
  assert.match(publishJob, /test "\$AZURE_TENANT_ID" = "\$AZURE_TENANT_ID_EXPECTED"/);
  assert.match(publishJob, /test "\$AZURE_SUBSCRIPTION_ID" = "\$AZURE_SUBSCRIPTION_ID_EXPECTED"/);
  assert.match(publishJob, /uses: azure\/login@a641126d1b8aa4d1fa005f4f92df94a3a4c4c906/);
  assert.match(workflow, /REGISTRY_RESOURCE_ID: \/subscriptions\/d256e51d-950a-4141-9209-462302844a14\/resourceGroups\/rg-scrolith-kyc-pr179-candidate-20261127\/providers\/Microsoft\.ContainerRegistry\/registries\/scrolithkycpr179cand20261203/);
  assert.match(publishJob, /kyc-candidate-acr-policy\.mjs/);
  assert.match(publishJob, /production-inspector-acr-auth\.mjs/);
  assert.match(publishJob, /publish-kyc-candidate-images\.sh/);
  assert.doesNotMatch(workflow, /scrolithkyccand20261126|acrscrolithstaging8098|scrolithprodsea2026/);
  assert.doesNotMatch(workflow, /AcrPush|Container Registry Contributor|az acr login --expose-token/);
});

test('publication verifies repository digests and scans each exact pushed digest without suppressions', () => {
  assert.match(publisher, /test "\$\(awk -F= '\$1 == "root_commit"/);
  for (const repository of repositories) assert.ok(publisher.includes(repository), repository);
  assert.match(publisher, /docker push "\$image_tag"/);
  assert.match(publisher, /docker buildx imagetools inspect --raw "\$image_ref"/);
  assert.match(publisher, /registry_config_digest.*local_config_digest/);
  assert.match(publisher, /image --skip-db-update --timeout 45m/);
  assert.match(publisher, /--ignorefile \/dev\/null/);
  assert.match(publisher, /--severity UNKNOWN,LOW,MEDIUM,HIGH,CRITICAL/);
  assert.match(publisher, /--scanners vuln,misconfig,secret/);
  assert.match(publisher, /\$registry\/\$repository@\$registry_digest/);
  assert.match(publisher, /trap cleanup_credentials EXIT/);
  assert.match(publisher, /rm -f -- "\$acr_auth_file" "\$entra_token_file"/);
  assert.doesNotMatch(publisher, /delete|remove.*repository/i);
});

test('candidate Bicep, permissions, workflow and stop gates are recorded in the runbook', () => {
  assert.match(runbook, new RegExp(ROOT_SHA));
  assert.match(runbook, new RegExp(FRONTEND_SHA));
  assert.match(runbook, new RegExp(ACR.replaceAll('.', '\\.')));
  assert.match(runbook, /Container Registry Repository Writer/);
  assert.match(runbook, /Container Registry Repository Reader/);
  assert.match(runbook, /built-in `Reader` at the exact candidate ACR scope/);
  assert.match(runbook, /No registry-wide `AcrPush`/);
  assert.match(runbook, /PR #210\s+is open without an\s+independent approval and has not merged/);
  assert.match(runbook, /USD \$200\s+total incremental spend for a 24-hour acceptance window/);
  assert.match(runbook, /2026-12-10\s+23:59 Singapore time/);
  assert.match(runbook, /account-specific estimate/);
  assert.match(runbook, /private browser\s+runner/);
  assert.match(runbook, /No authenticated candidate acceptance has passed/);
});

test('focused workflow contract suite is included in PR-safe repository CI', () => {
  assert.match(ci, /scripts\/kyc-candidate-six-image-workflow\.test\.mjs/);
  assert.match(ci, /permissions:\n  contents: read/);
  assert.doesNotMatch(ci, /id-token:\s*write/);
});
