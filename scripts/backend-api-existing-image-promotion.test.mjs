import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const read = (relative) => readFileSync(fileURLToPath(new URL(relative, import.meta.url)), 'utf8').replaceAll('\r\n', '\n');
const workflow = read('../.github/workflows/backend-api-existing-image-promotion.yml');
const deployer = read('../infra/production-api-deployer.bicep').replaceAll('\r\n', '\n');
const deployerResourceGroup = read('../infra/production-api-deployer-resource-group.bicep').replaceAll('\r\n', '\n');
const deployerTemplate = `${deployer}\n${deployerResourceGroup}`;
const verifier = read('./verify_backend_api_existing_release.py');
const releaseDocs = read('../docs/BACKEND_API_EXISTING_IMAGE_PROMOTION.md');
const identityDocs = read('../docs/PRODUCTION_API_RELEASE_IDENTITIES.md');
const adrIndex = read('../docs/adr/README.md');
const adr = read('../docs/adr/ADR-API-PROMOTION-001.md');

function between(start, end) {
  const from = workflow.indexOf(start);
  assert.notEqual(from, -1, `missing section: ${start}`);
  const to = end ? workflow.indexOf(end, from + start.length) : workflow.length;
  assert.ok(!end || to !== -1, `missing section: ${end}`);
  return workflow.slice(from, to < 0 ? undefined : to);
}

test('workflow is manually dispatched only, serialized, protected, and read-only by default', () => {
  assert.match(workflow, /^on:\s*\n\s+workflow_dispatch:/m);
  assert.doesNotMatch(workflow, /^\s+(pull_request|push|schedule):/m);
  assert.match(workflow, /permissions:\s*\n\s+contents: read\s*\n\s*concurrency:/);
  assert.match(workflow, /group: scrolith-production-api-image-promotion\s*\n\s+cancel-in-progress: false/);
  assert.equal((workflow.match(/^  [a-z][a-z0-9-]*:\s*$/gm) ?? []).length, 1, 'only one gated promotion job is defined');
  assert.match(workflow, /environment:\s*\n\s+name: production/);
  assert.match(workflow, /permissions:\s*\n\s+actions: read\s*\n\s+contents: read\s*\n\s+id-token: write/);
  assert.match(workflow, /EXPECTED_API_DEPLOYER_CLIENT_ID: UNVERIFIED/);
  assert.match(workflow, /EXPECTED_API_DEPLOYER_OBJECT_ID: UNVERIFIED/);
  assert.match(workflow, /EXPECTED_API_DEPLOYER_ROLE_DEFINITION_ID: UNVERIFIED/);
  assert.match(workflow, /PRODUCTION_API_DB_PREFLIGHT_SHA256/);
});

test('dispatch inputs are confirmation-only and immutable production targets are source pinned', () => {
  assert.match(workflow, /source_sha:[\s\S]*?required: true[\s\S]*?image_digest:[\s\S]*?required: true/);
  assert.match(workflow, /database_preflight_sha256:[\s\S]*?required: true/);
  assert.match(workflow, /APPROVED_SOURCE_SHA: ab145b9bdf6902f8d1b19d7d5f06843ab580d355/);
  assert.match(workflow, /APPROVED_FRONTEND_GITLINK: 97a00403fc2c95ca560731fa1bd8038b704ca391/);
  assert.match(workflow, /APPROVED_IMAGE_DIGEST: sha256:53fd94a7d55dec31e9e23d2a5ba8f6981d854750db70a9e4bf1aba5f1dd7fb63/);
  assert.match(workflow, /REGISTRY_HOST: scrolithprodsea2026\.azurecr\.io/);
  assert.match(workflow, /REGISTRY_REPOSITORY: scrolith-backend-runtime/);
  assert.match(workflow, /API_RESOURCE_ID: \/subscriptions\/d256e51d-950a-4141-9209-462302844a14\/resourceGroups\/rg-scrolith-sea-prod\/providers\/Microsoft\.App\/containerApps\/ca-scrolith-api-sea-prod/);
  assert.doesNotMatch(workflow, /inputs\.(registry|repository|resource_group|app_name|image_ref)/);
  assert.doesNotMatch(workflow, /docker buildx build|docker push|az acr import/);
  const sourceCheck = between('      - name: Verify manual dispatch inputs and source ancestry', '      - name: Verify the exact successful source build');
  assert.ok(sourceCheck.includes('git -C source merge-base --is-ancestor "$APPROVED_SOURCE_SHA" refs/remotes/origin/backend/main'));
  assert.ok(sourceCheck.includes('git -C source ls-tree'));
  assert.match(sourceCheck, /refs\/heads\/main/);
});

test('original run and evidence artifacts are verified before their download and before Azure login', () => {
  const metadata = between('      - name: Verify the exact successful source build', '      - name: Download the exact retained build-and-scan artifact');
  assert.match(metadata, /gh api .*actions\/runs\/\$APPROVED_BUILD_RUN_ID/);
  assert.match(metadata, /head_sha.*d8c6a4b050a86eda3724fe036630d31168054481/);
  assert.match(metadata, /16740618420/);
  assert.match(metadata, /16743018394/);
  assert.match(metadata, /96320ffe6dee8e84f54c53e199b4c71e7a73163cec5c912eeaddd9b03f76b8cd/);
  assert.match(metadata, /c52d6379da54dc8bc920257c94bf4a2125e007132131edf95b6828fd9c9c8eba/);
  assert.match(workflow, /artifact-ids: \$\{\{ env\.APPROVED_BUILD_ARTIFACT_ID \}\}/);
  assert.match(workflow, /artifact-ids: \$\{\{ env\.APPROVED_PUBLICATION_ARTIFACT_ID \}\}/);
  const beforeLogin = workflow.slice(0, workflow.indexOf('      - name: Authenticate the dedicated deployer'));
  assert.ok(beforeLogin.indexOf('Verify retained source, OCI archive, Buildx attestations, SBOM, publication and prior scans') > 0);
  assert.ok(beforeLogin.indexOf('Fail closed before Azure login') > beforeLogin.indexOf('Verify retained source'));
  assert.match(beforeLogin, /UNVERIFIED[\s\S]*?Azure login is blocked/);
  assert.match(beforeLogin, /database preflight hash does not match|Database preflight hash does not match/);
});

test('Azure identity is verified by tenant, subscription, application and principal claims without printing tokens', () => {
  const identity = between('      - name: Verify OIDC tenant, subscription and service-principal identity', '      - name: Exchange Entra identity');
  assert.match(identity, /\.tenantId == \$tenant and \.id == \$subscription and \.user\.type == "servicePrincipal"/);
  assert.match(identity, /claims\.get\('tid'\) != tenant/);
  assert.match(identity, /claims\.get\('oid'\) != principal/);
  assert.match(identity, /claims\.get\('appid'\) or claims\.get\('azp'\)/);
  assert.match(identity, /set \+x/);
  assert.match(identity, /chmod 600/);
  assert.match(identity, /rm -f -- "\$claims_file"/);
  assert.doesNotMatch(identity, /(?:echo|printf|GITHUB_OUTPUT)[^\n]*\$\{?token/i);
});

test('only direct ACR OAuth is used and the exact published OCI digest is pulled and checked', () => {
  assert.match(workflow, /production-inspector-acr-auth\.mjs/);
  assert.match(workflow, /ACR_ENTRA_TOKEN_FILE/);
  assert.match(workflow, /chmod 600 "\$token_file"/);
  assert.match(workflow, /skopeo inspect --raw --authfile/);
  assert.match(workflow, /served_digest="sha256:\$\(sha256sum "\$registry_manifest"/);
  assert.match(workflow, /skopeo copy --all --preserve-digests/);
  assert.match(workflow, /verify_backend_api_existing_release\.py[\s\S]*--registry-archive/);
  assert.doesNotMatch(workflow, /az acr login|--expose-token/);
  assert.match(verifier, /Pulled registry OCI archive does not match the approved image and platform/);
});

test('fresh scan uses the exact pulled digest, refreshed Trivy database, full severity range, and no suppressions', () => {
  const install = between('      - name: Install checksum-verified Trivy', '      - name: Extract and scan the exact registry-pulled');
  const scan = between('      - name: Extract and scan the exact registry-pulled', '      - name: Capture and validate the current production baseline');
  assert.match(install, /TRIVY_CHECKSUMS_SHA256/);
  assert.match(install, /--download-db-only/);
  assert.match(install, /db info/);
  assert.match(scan, /--scanners vuln --severity UNKNOWN,LOW,MEDIUM,HIGH,CRITICAL/);
  assert.match(scan, /--config= --ignorefile= --secret-config=/);
  assert.match(scan, /--exit-code 1/);
  assert.match(scan, /findingCount.*!= 0/);
  assert.match(scan, /noSuppressions': True/);
  assert.match(scan, /APPROVED_IMAGE_DIGEST/);
  assert.match(scan, /fresh-trivy-report\.json/);
  assert.match(scan, /fresh-trivy-summary\.json/);
  assert.match(releaseDocs, /vulnerability-only/i);
  assert.match(releaseDocs, /does not establish secret/i);
  assert.match(releaseDocs, /misconfiguration-scan/i);
});

test('baseline must be healthy and current before only-image update; failed health triggers rollback', () => {
  const baseline = between('      - name: Capture and validate the current production baseline', '      - name: Update only the API image digest');
  assert.match(baseline, /state.*Succeeded/);
  assert.match(baseline, /latestRevision.*readyRevision/);
  assert.match(baseline, /ingress\.get\('traffic'\) != \[\{'latestRevision': True, 'weight': 100\}\]/);
  assert.match(baseline, /azurecontainerapps\\\.io/);
  assert.match(baseline, /\/api\/health/);
  assert.match(baseline, /\/api\/readyz/);
  assert.match(baseline, /rollback_image/);
  const update = between('      - name: Update only the API image digest', '      - name: Verify the target revision');
  assert.match(update, /az containerapp update[\s\S]*--image "\$IMAGE_REF"/);
  assert.doesNotMatch(update, /--set-env-vars|--replace-env-vars|--min-replicas|--max-replicas|--traffic-weight|--revision-suffix/);
  const verification = between('      - name: Verify the target revision', '      - name: Restore the captured immutable rollback image');
  assert.match(verification, /continue-on-error: true/);
  assert.match(verification, /\$latest" == "\$ready"/);
  assert.match(verification, /\$image" == "\$IMAGE_REF"/);
  const rollback = between('      - name: Restore the captured immutable rollback image');
  assert.match(rollback, /if: \$\{\{ steps\.verify-target\.outcome == 'failure' \}\}/);
  assert.match(rollback, /az containerapp update[\s\S]*--image "\$ROLLBACK_IMAGE"/);
});

test('deployer proposal grants only app read/write at the exact app and repository-conditioned ACR read', () => {
  assert.match(deployer, /targetScope = 'subscription'/);
  assert.match(deployer, /@allowed\(\['rg-scrolith-sea-prod'\]\)/);
  assert.match(deployerTemplate, /@allowed\(\['ca-scrolith-api-sea-prod'\]\)/);
  assert.match(deployerTemplate, /@allowed\(\['scrolithprodsea2026'\]\)/);
  assert.match(deployer, /Microsoft\.App\/containerApps\/read/);
  assert.match(deployer, /Microsoft\.App\/containerApps\/write/);
  assert.doesNotMatch(deployerTemplate, /Microsoft\.App\/containerApps\/delete|roleAssignments\/write|Microsoft\.ContainerRegistry\/registries\/write/);
  assert.match(deployer, /module deployerResources 'production-api-deployer-resource-group\.bicep'/);
  assert.match(deployer, /scope: resourceGroup\(productionResourceGroupName\)/);
  assert.match(deployerResourceGroup, /targetScope = 'resourceGroup'/);
  assert.match(deployerResourceGroup, /scope: productionApi/);
  assert.match(deployerResourceGroup, /acrRepositoryReaderRoleGuid = 'b93aa761-3e63-49ed-ac28-beffa264f7ac'/);
  assert.match(deployerResourceGroup, /scope: productionRegistry/);
  assert.match(deployerResourceGroup, /scrolith-backend-runtime/);
  assert.match(deployerResourceGroup, /conditionVersion: '2\.0'/);
  assert.match(deployerTemplate, /can modify other properties on this one app/);
  assert.match(identityDocs, /deployer identity and assignment have not been provisioned/i);
  assert.match(identityDocs, /PRODUCTION_API_DEPLOYER_CLIENT_ID/);
});

test('evidence is retained without credential files and ADR register records the approved architecture with conditions', () => {
  assert.match(workflow, /retention-days: 90/);
  assert.match(workflow, /Remove temporary ACR credentials[\s\S]*if: always\(\)/);
  assert.match(workflow, /backend-api-existing-image-promotion-\$\{\{ github\.run_id \}\}/);
  assert.match(workflow, /path: \$\{\{ runner\.temp \}\}\/backend-api-promotion-evidence/);
  assert.match(workflow, /api-deployer-acr-auth\/config\.json/);
  assert.doesNotMatch(workflow.slice(workflow.indexOf('      - name: Upload promotion and rollback evidence')), /api-deployer-acr-auth|entra-token|config\.json/);
  assert.match(adrIndex, /architecture decision register/i);
  assert.match(adrIndex, /Project Owner also serves as Service Owner and Register Custodian/);
  assert.match(adr, /APPROVED WITH CONDITIONS/);
  assert.match(adr, /9fe3920dbf891e27e5e74d2c1288d26ec27767d4057a174d3c5c3ebaad48525c/);
  assert.match(adr, /53fd94a7d55dec31e9e23d2a5ba8f6981d854750db70a9e4bf1aba5f1dd7fb63/);
  assert.match(adr, /does not claim an independent security-owner approval/);
  assert.match(adr, /without rebuilding it/);
});
