import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join, resolve } from 'node:path';
import test from 'node:test';

const workflowPath = fileURLToPath(new URL('../.github/workflows/backend-api-production-release.yml', import.meta.url));
const workflow = readFileSync(workflowPath, 'utf8').replaceAll('\r\n', '\n');
const backendSourceRoot = process.env.BACKEND_SOURCE_DIR;
assert.ok(backendSourceRoot, 'BACKEND_SOURCE_DIR must identify the exact checked-out backend source');
const backendSourcePath = (relativePath) => join(resolve(backendSourceRoot), relativePath);
const dockerfilePath = backendSourcePath('deploy/docker/backend.Dockerfile');
const dockerfile = readFileSync(dockerfilePath, 'utf8');
const backendPackagePath = backendSourcePath('geezle-backend/package.json');
const backendPackage = JSON.parse(readFileSync(backendPackagePath, 'utf8'));
const backendLockPath = backendSourcePath('geezle-backend/package-lock.json');
const backendLock = JSON.parse(readFileSync(backendLockPath, 'utf8'));
const runbookPath = fileURLToPath(new URL('../docs/BACKEND_API_PRODUCTION_RELEASE.md', import.meta.url));
const runbook = readFileSync(runbookPath, 'utf8');
const identityTemplatePath = fileURLToPath(new URL('../infra/production-api-release-identities.bicep', import.meta.url));
const identityTemplate = readFileSync(identityTemplatePath, 'utf8').replaceAll('\\r\\n', '\\n');
const publisherIdentityDocPath = fileURLToPath(new URL('../docs/PRODUCTION_API_RELEASE_IDENTITIES.md', import.meta.url));
const publisherIdentityDoc = readFileSync(publisherIdentityDocPath, 'utf8');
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

test('main PR validation is read-only while publishing and deployment remain manual', () => {
  assert.match(workflow, /pull_request:\s*\n\s+branches: \[main\]/);
  assert.match(workflow, /permissions:\s*\n\s+contents: read\s*\n\s*concurrency:/);
  const validation = section('  validate-main-workflow:', '  build-and-scan:');
  assert.match(validation, /permissions:\s*\n\s+contents: read/);
  assert.match(validation, /persist-credentials: false/);
  assert.doesNotMatch(validation, /id-token:\s*write|azure\/login@|secrets\./);
  const build = section('  build-and-scan:', '  publish-production-acr:');
  assert.match(build, /if: \$\{\{ github\.event_name == 'workflow_dispatch' \}\}/);
  assert.match(build, /permissions:\s*\n\s+contents: read/);
  assert.doesNotMatch(build, /id-token:\s*write|azure\/login@|az acr login|skopeo copy/);
  assert.match(workflow, /publish_to_production_acr:[\s\S]*?default: false/);
  assert.match(workflow, /deploy_to_production_api:[\s\S]*?default: false/);
  assert.match(workflow, /workflow_dispatch:/);
});

test('manual dispatch selects only a full source commit reachable from backend/main', () => {
  const sourceCheck = section('      - name: Verify selected source is a full commit merged into backend/main', '      - name: Check release workflow contract against the selected backend source');
  assert.match(workflow, /source_sha:[\s\S]*?required: true[\s\S]*?type: string/);
  assert.match(workflow, /ref: \$\{\{ inputs\.source_sha \}\}/);
  assert.ok(sourceCheck.includes('test "$GITHUB_EVENT_NAME" = workflow_dispatch'));
  assert.ok(sourceCheck.includes('test "$GITHUB_REF" = refs/heads/main'));
  assert.ok(sourceCheck.includes('[[ "$SOURCE_SHA" =~ ^[0-9a-f]{40}$ ]]'));
  assert.ok(sourceCheck.includes('actual_sha="$(git rev-parse HEAD)"'));
  assert.ok(sourceCheck.includes('test "$actual_sha" = "$SOURCE_SHA"'));
  assert.ok(sourceCheck.includes("git fetch --no-tags origin '+refs/heads/backend/main:refs/remotes/origin/backend/main'"));
  assert.ok(sourceCheck.includes('git merge-base --is-ancestor "$SOURCE_SHA" refs/remotes/origin/backend/main'));
  assert.match(sourceCheck, /f37f6195b35e0d2083e64b826fd2bffb03114db6/);
  assert.match(sourceCheck, /48d807666e4d59477e931c5452dd6f80a8f9740f/);
  assert.match(runbook, /workflow_dispatch[\s\S]*default branch/i);
  assert.match(runbook, /full commit SHA[\s\S]*backend\/main/i);
});

test('runtime dependencies and Dockerfile pin scanner-fixed versions without weakening package verification', () => {
  const pinnedPackages = [
    ['libssl3-3.5.10-r0.apk', 'AAABF6A796C42EBE151492B1AC122A839CDDB44B5C499BDAAEBBB6E9AB11AD744AD43559CD3BE9B8FF57C0A97328819447253B16E1CC7E1F6E7473A24533D616', 'libssl3', '3.5.10-r0'],
    ['libcrypto3-3.5.10-r0.apk', '120BF59132E9C31A55BB04CA520621D1A521F3F3936AAA5CCECE9DE4ED43B7E71326DB91B2E5B4CC359E9486B7A526AE0B56BB9971C210CA0371DE8AC7F78E17', 'libcrypto3', '3.5.10-r0'],
    ['busybox-1.37.0-r32.apk', '4879E4E5DA49448FB75283DBC78CAE3B02457ED66D662C1BE86DA322F6059288496D0F7EE8F04B2C6CEA2A821E7CBD2F748C68B77B9049856134997DAF1FF203', 'busybox', '1.37.0-r32'],
    ['busybox-binsh-1.37.0-r32.apk', '2B01D3E21109D73AC5DDB718CA6CBB7A1C92F82128E09DB711B63CA076CA374CEBDD2DD38881198D61BA13BCE7612F4ECBD25E050BBEFFE5FD9005465A18E6F6', 'busybox-binsh', '1.37.0-r32'],
    ['ssl_client-1.37.0-r32.apk', '00BC11C55E69C16C7BCF2738AC3D69B6F0C65FF70B898E8CE2BCDC6AAD0705DFE5342290729D66E896295D55A4BFC0CFB31BD5ECC979A9A23654B95EFA5A941F', 'ssl_client', '1.37.0-r32'],
  ];

  assert.match(dockerfile, /apk --repositories-file \/dev\/null add --no-cache/);
  assert.doesNotMatch(dockerfile, /--allow-untrusted|apk upgrade/);
  for (const [archive, sha512, packageName, version] of pinnedPackages) {
    assert.ok(dockerfile.includes(`/v3.24/main/x86_64/${archive} /tmp/${archive}`), `${archive} has an official version-pinned URL`);
    assert.ok(dockerfile.includes(`${sha512}  /tmp/${archive}`), `${archive} has its pinned SHA-512`);
    assert.ok(dockerfile.includes(`apk list -I | grep -F '${packageName}-${version} '`), `${packageName} installed version is asserted`);
  }
  assert.doesNotMatch(dockerfile, /lib(?:ssl|crypto)3-3\.5\.9-r[12]|(?:busybox|busybox-binsh|ssl_client)-1\.37\.0-r31/);
  assert.equal(backendPackage.overrides['fast-xml-parser'], '^5.12.1');
  assert.equal(backendLock.packages['node_modules/fast-xml-parser'].version, '5.12.1');
  assert.match(backendLock.packages['node_modules/fast-xml-parser'].resolved, /fast-xml-parser-5\.12\.1\.tgz$/);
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
  assert.match(build, /workflow-tools\/scripts\/backend_api_oci_metadata\.py[\s\S]*--archive "\$OCI_ARCHIVE"/);
  assert.match(workflow, /name: Test OCI metadata verification[\s\S]*python3 scripts\/test_backend_api_oci_metadata\.py/);
  assert.match(workflow, /workflow-tools\/scripts\/backend_api_oci_metadata\.py/);
  assert.match(workflow, /python3 scripts\/test_backend_api_oci_metadata\.py/);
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

test('publisher condition pin matches Bicep source including Azure trailing LF and both release documents', () => {\n  const conditionMatch = identityTemplate.match(/^var publisherRepositoryCondition = '''\\n([\\s\\S]*?)\\n'''$/m);\n  assert.ok(conditionMatch, 'Bicep publisher condition must remain a triple-quoted multiline string');\n  const azureCondition = `${conditionMatch[1]}\\n`;\n  const conditionHash = createHash('sha256').update(azureCondition, 'utf8').digest('hex');\n  const workflowPin = workflow.match(/^\\s*EXPECTED_API_WRITER_CONDITION_SHA256:\\s*([0-9a-f]{64})\\s*$/m)?.[1];\n  assert.ok(workflowPin, 'workflow must contain one full publisher condition hash');\n  assert.equal(workflowPin, conditionHash, 'workflow pin must hash the exact Bicep condition with Azure’s trailing LF');\n  for (const [label, document] of [['production identity guide', publisherIdentityDoc], ['API release runbook', runbook]]) {\n    const documentedPins = [...document.matchAll(/`EXPECTED_API_WRITER_CONDITION_SHA256`\\s*\\|\\s*`([0-9a-f]{64})`/g)].map((match) => match[1]);\n    assert.ok(documentedPins.length > 0, `${label} must document the condition pin`);\n    assert.ok(documentedPins.every((pin) => pin === conditionHash), `${label} must use the exact Bicep/Azure condition hash`);\n  }\n});\n\ntest('publisher pins the verified identity and exact repository grant while retaining the pre-login gate', () => {
  assert.match(workflow, /EXPECTED_API_PUBLISHER_CLIENT_ID: 18aac7ff-1d9d-438a-bb3d-69f65309b7c7/);
  assert.match(workflow, /EXPECTED_API_PUBLISHER_OBJECT_ID: e4a91cc1-ef8e-4e8f-8872-362bd2b032a6/);
  assert.match(workflow, /EXPECTED_API_WRITER_CONDITION_SHA256: 6f7d627348c6a615cf00184d1ca5c6373bcaa3889baf99bad21e2e4f917973ce/);
  assert.match(workflow, /EXPECTED_API_DEPLOYER_CLIENT_ID: UNVERIFIED/);
  assert.match(workflow, /EXPECTED_API_DEPLOYER_OBJECT_ID: UNVERIFIED/);
  assert.match(workflow, /EXPECTED_API_DEPLOYER_ROLE_DEFINITION_ID: UNVERIFIED/);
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
