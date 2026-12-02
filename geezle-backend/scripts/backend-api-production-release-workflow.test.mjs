import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const workflowPath = fileURLToPath(new URL('../../.github/workflows/backend-api-production-release.yml', import.meta.url));
const workflow = readFileSync(workflowPath, 'utf8');
const runbookPath = fileURLToPath(new URL('../../docs/BACKEND_API_PRODUCTION_RELEASE.md', import.meta.url));
const runbook = readFileSync(runbookPath, 'utf8');
const ociHelperPath = fileURLToPath(new URL('./backend_api_oci_metadata.py', import.meta.url));
const ociHelper = readFileSync(ociHelperPath, 'utf8');

function section(start, end) {
  const from = workflow.indexOf(start);
  assert.notEqual(from, -1, `missing section marker: ${start}`);
  if (!end) return workflow.slice(from);
  const to = workflow.indexOf(end, from + start.length);
  assert.notEqual(to, -1, `missing section marker: ${end}`);
  return workflow.slice(from, to);
}

test('PR validation is read-only and has no cloud identity or publication path', () => {
  assert.match(workflow, /pull_request:\s*\n\s+branches: \[backend\/main\]/);
  assert.match(workflow, /permissions:\s*\n\s+contents: read\s*\n\s*concurrency:/);
  const build = section('  build-and-scan:', '  publish-production-acr:');
  assert.match(build, /permissions:\s*\n\s+contents: read/);
  assert.doesNotMatch(build, /id-token:\s*write|azure\/login@|az acr login|skopeo copy/);
  assert.match(workflow, /publish_to_production_acr:[\s\S]*?default: false/);
  assert.match(workflow, /deploy_to_production_api:[\s\S]*?default: false/);
  assert.match(workflow, /workflow_dispatch:/);
});

test('PR builds the exact requested merge commit and manual dispatch is main-only and backend/main-contained', () => {
  const sourceCheck = section('      - name: Verify selected source belongs to backend/main', '      - name: Set up Buildx');
  assert.match(workflow, /github\.event_name == 'pull_request' && 'f37f6195b35e0d2083e64b826fd2bffb03114db6'/);
  assert.match(sourceCheck, /GITHUB_REF" = refs\/heads\/main/);
  assert.match(sourceCheck, /git fetch --no-tags origin '\+refs\/heads\/backend\/main:refs\/remotes\/origin\/backend\/main'/);
  assert.match(sourceCheck, /git merge-base --is-ancestor "\$SOURCE_SHA" refs\/remotes\/origin\/backend\/main/);
  assert.match(sourceCheck, /PR_BASE_REF" = backend\/main/);
  assert.match(sourceCheck, /f37f6195b35e0d2083e64b826fd2bffb03114db6/);
  assert.match(sourceCheck, /48d807666e4d59477e931c5452dd6f80a8f9740f/);
  assert.match(runbook, /workflow_dispatch[\s\S]*default branch/i);
});

test('runtime image build uses exact source, repository root, amd64, no cache, provenance, and SBOM', () => {
  const build = section('      - name: Build immutable linux/amd64 runtime OCI image', '      - name: Install verified Trivy');
  assert.match(build, /docker buildx build[\s\S]*?--pull --no-cache/);
  assert.match(build, /--platform linux\/amd64/);
  assert.match(build, /--target runtime/);
  assert.match(build, /--provenance=mode=max/);
  assert.match(build, /--sbom=true/);
  assert.match(build, /--file deploy\/docker\/backend\.Dockerfile \\\s+\./);
  assert.match(build, /type=oci,dest=\$OCI_ARCHIVE/);
  assert.match(build, /workflow-tools\/geezle-backend\/scripts\/backend_api_oci_metadata\.py[\s\S]*--archive "\$OCI_ARCHIVE"/);
  assert.match(workflow, /name: Test OCI metadata verification[\s\S]*python3 geezle-backend\/scripts\/test_backend_api_oci_metadata\.py/);
  assert.match(workflow, /geezle-backend\/scripts\/backend_api_oci_metadata\.py/);
  assert.match(workflow, /geezle-backend\/scripts\/test_backend_api_oci_metadata\.py/);
  assert.match(ociHelper, /root_descriptor\.get\("digest"\) != digest/);
  assert.match(ociHelper, /manifests = _platform_manifests\([\s\S]*root_manifests/);
  assert.match(ociHelper, /config\.get\("os"\) != "linux" or config\.get\("architecture"\) != "amd64"/);
  assert.match(ociHelper, /platformManifestDigest/);
  assert.match(ociHelper, /dockerfileSha256/);
  assert.match(ociHelper, /ociArchiveSha256/);
});

test('Trivy binary is verified, DB is refreshed, and the exact image scan has full severity coverage without suppressions', () => {
  const install = section('      - name: Install verified Trivy and refresh vulnerability database', '      - name: Generate CycloneDX SBOM');
  const scan = section('      - name: Scan the exact OCI image', '      - name: Upload OCI image');
  assert.match(install, /TRIVY_CHECKSUMS_SHA256/);
  assert.match(install, /--download-db-only/);
  assert.match(scan, /--config= --ignorefile= --secret-config=/);
  assert.match(scan, /--severity UNKNOWN,LOW,MEDIUM,HIGH,CRITICAL/);
  assert.match(scan, /--exit-code 1/);
  assert.match(workflow, /image-sbom\.cdx\.json/);
  assert.match(scan, /trivy-report\.json/);
  assert.match(scan, /noSuppressions': True/);
  assert.match(scan, /scan_rc=\$\{PIPESTATUS\[0\]\}/);
  assert.match(workflow, /retention-days: 90/);
});

test('publisher fails before Azure login until dedicated identity and exact repository grant are verified', () => {
  assert.match(workflow, /EXPECTED_API_PUBLISHER_CLIENT_ID: UNVERIFIED/);
  assert.match(workflow, /EXPECTED_API_PUBLISHER_OBJECT_ID: UNVERIFIED/);
  assert.match(workflow, /EXPECTED_API_WRITER_CONDITION_SHA256: UNVERIFIED/);
  const publisher = section('  publish-production-acr:', '  deploy-production-api:');
  const login = publisher.indexOf('Authenticate to Azure using the approved production OIDC identity');
  const idGate = publisher.indexOf('Fail closed before Azure login unless tenant, subscription, and identity pins match');
  const roleCheck = publisher.indexOf('Verify OIDC principal, exact ACR, ABAC mode, and repository Writer condition');
  const registryLogin = publisher.indexOf('az acr login --name');
  assert.ok(idGate >= 0 && idGate < login);
  assert.ok(login < roleCheck && roleCheck < registryLogin);
  assert.match(publisher, /Container Registry Repository Writer/);
  assert.match(publisher, /exactly one control-plane Reader assignment at the exact ACR resource/);
  assert.match(publisher, /EXPECTED_API_WRITER_CONDITION_SHA256/);
  assert.match(publisher, /AbacRepositoryPermissions/);
  assert.match(publisher, /PRODUCTION_API_PUBLISHER_CLIENT_ID/);
  assert.match(publisher, /name: production/);
  assert.match(publisher, /Install verified Trivy and refresh the post-push scan database[\s\S]*--download-db-only/);
  assert.match(publisher, /post-push-trivy-report\.json/);
  assert.match(publisher, /post-push-trivy-summary\.json/);
  assert.match(publisher, /--scanners vuln --severity UNKNOWN,LOW,MEDIUM,HIGH,CRITICAL/);
  assert.match(publisher, /"\$\{REGISTRY\}\/\$\{REPOSITORY\}@\$\{served_digest\}"/);
  assert.match(publisher, /github\.event_name == 'workflow_dispatch'[\s\S]*?inputs\.publish_to_production_acr[\s\S]*?refs\/heads\/main/);
});

test('publisher credentials are temporary, non-traced, and excluded from outputs and artifacts', () => {
  const publisher = section('  publish-production-acr:', '  deploy-production-api:');
  const credentialsCleanupStart = publisher.indexOf('      - name: Upload publication and post-push scan evidence');
  assert.ok(credentialsCleanupStart > 0);
  const credentialsFlow = publisher.slice(0, credentialsCleanupStart);
  assert.match(publisher, /set \+x/);
  assert.match(publisher, /umask 077/);
  assert.match(credentialsFlow, /chmod\(0o600\)/);
  assert.match(credentialsFlow, /stat -c '%a'[\s\S]*= 600/);
  assert.match(publisher, /trap 'rm -f "\$token_file" "\$error_file"' EXIT/);
  assert.match(publisher, /diagnostic output withheld/);
  assert.match(credentialsFlow, /      - name: Remove temporary registry credentials\n        if: always\(\)[\s\S]*backend-api-acr-auth\/config\.json/);
  assert.doesNotMatch(credentialsFlow, /echo[^\n]*\$token|printf[^\n]*\$token|GITHUB_OUTPUT[^\n]*token/i);
  assert.doesNotMatch(publisher, /path:[^\n]*config\.json/);
});

test('deployment has its own protected gate and updates only the immutable API image', () => {
  assert.match(workflow, /EXPECTED_API_DEPLOYER_CLIENT_ID: UNVERIFIED/);
  assert.match(workflow, /EXPECTED_API_DEPLOYER_ROLE_DEFINITION_ID: UNVERIFIED/);
  const deployment = section('  deploy-production-api:');
  assert.match(deployment, /needs: \[build-and-scan, publish-production-acr\]/);
  assert.match(deployment, /environment:\s*\n\s+name: production/);
  assert.match(deployment, /id-token: write/);
  assert.match(deployment, /Fail closed before Azure login unless the deploy identity is pinned[\s\S]*?azure\/login@/);
  assert.match(deployment, /az containerapp update[\s\S]*?--image "\$IMAGE_REF"[\s\S]*?--output none/);
  assert.doesNotMatch(deployment, /--set-env-vars|--replace-env-vars|--min-replicas|--max-replicas|--traffic-weight|--revision-suffix/);
  assert.match(deployment, /rollback_image/);
  assert.match(deployment, /latestRevision.*readyRevision/);
  assert.match(deployment, /traffic remains 100 percent to latest/i);
  assert.match(deployment, /github\.event_name == 'workflow_dispatch'[\s\S]*?inputs\.deploy_to_production_api[\s\S]*?refs\/heads\/main/);
});

test('workflow does not define an alternate readiness job or use unverified repository-level identities', () => {
  assert.doesNotMatch(workflow, /publisher-identity-readiness|deploy-identity-readiness/);
  assert.doesNotMatch(workflow, /vars\.AZURE_CLIENT_ID|vars\.AZURE_TENANT_ID|vars\.AZURE_SUBSCRIPTION_ID/);
  assert.match(workflow, /EXPECTED_TENANT_ID: 3d2dc6a0-4ad4-4fa4-8c11-7a26b6bc99e5/);
  assert.match(workflow, /EXPECTED_SUBSCRIPTION_ID: d256e51d-950a-4141-9209-462302844a14/);
});
