import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { parseBuildkitVersion } from './kyc-candidate-buildkit-version.mjs';
import { evaluateTrivyImagePolicy } from './kyc-candidate-scan-policy.mjs';

const read = (path) => readFile(new URL(path, import.meta.url), 'utf8');
const ROOT_SHA = 'c45ae40c8f054abd35c8698f838056be9122663d';
const ESTABLISHED_CANDIDATE_ROOT_SHA = '18b574e454f6d48e4eb7c79656a87d822bef3c5b';
const PREVIOUS_ROOT_SHA = 'eee4fa18f3a84d554aadea5ac0b2073f0dd51efb';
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
const sourceProfiles = (await read('./kyc-candidate-source-profiles.mjs')).replace(/\r\n/g, '\n');
const acceptanceWrapper = await read('../deploy/azure/kyc-candidate-acceptance.bicep');
const ociArchiveValidator = await read('./kyc-candidate-oci-archive.py');
const ociLayoutValidator = await read('./kyc-candidate-oci-layout.mjs');
const ociHandoff = await read('./kyc-candidate-oci-handoff.mjs');
const buildxDiagnostics = await read('./kyc-candidate-buildx-diagnostics.mjs');
const buildxDiagnosticsTests = await read('./kyc-candidate-buildx-diagnostics.test.mjs');
const publisher = (await read('./publish-kyc-candidate-images.sh')).replace(/\r\n/g, '\n');
const ci = (await read('../.github/workflows/ci-secrets.yml')).replace(/\r\n/g, '\n');
const runbook = await read('../docs/KYC_CANDIDATE_ACCEPTANCE_RUNBOOK.md');

test('the acceptance wrapper pins the same reviewed root source as the six-image candidate builds', () => {
  assert.match(acceptanceWrapper, new RegExp(`'${ROOT_SHA}'`));
  assert.doesNotMatch(acceptanceWrapper, new RegExp(`'${PREVIOUS_ROOT_SHA}'`));
});

test('PR and manual branch validation are credential-free; publication stays manual, main-only and opt-in', () => {
  assert.match(workflow, /^on:\n  pull_request:\n    branches: \[main\]/m);
  assert.match(workflow, /workflow_dispatch:[\s\S]*publish_images:[\s\S]*required: true\n\s+default: false/);
  assert.match(workflow, /test "\$GITHUB_REPOSITORY" = 'scrolith-social\/scrolith'/);
  assert.match(workflow, /PUBLISH_IMAGES: \$\{\{ inputs\.publish_images \}\}/);
  assert.match(workflow, /GITHUB_EVENT_NAME.*workflow_dispatch[\s\S]*GITHUB_REF.*refs\/heads\/main/);
  assert.match(workflow, /if \[\[ "\$GITHUB_REF" != 'refs\/heads\/main' \]\]; then\s+test "\$\{PUBLISH_IMAGES:-false\}" = 'false'/);
  assert.match(workflow, /GITHUB_EVENT_NAME.*pull_request[\s\S]*GITHUB_BASE_REF.*main/);
  assert.match(workflow, /kyc-candidate-pr210-gate\.mjs/);
  assert.match(workflow, /needs: require-reviewed-frontend-source/);
  const publisherJob = workflow.slice(workflow.indexOf('  publish-candidate-images:\n'));
  assert.match(publisherJob, /github\.event_name == 'workflow_dispatch'/);
  assert.match(publisherJob, /github\.ref == 'refs\/heads\/main'/);
  assert.match(publisherJob, /inputs\.publish_images == true/);
  assert.match(publisherJob, /environment:\n      name: kyc-candidate-image/);
  assert.match(publisherJob, /permissions:\n      contents: read\n      id-token: write/);
  assert.doesNotMatch(workflow, /^  (push|schedule):/m);
});

test('the build checks out the exact candidate root and frontend pin with both ancestry guards preserved', () => {
  assert.match(workflow, new RegExp(`SOURCE_ROOT_SHA: ${ROOT_SHA}`));
  assert.match(workflow, new RegExp(`SOURCE_FRONTEND_SHA: ${FRONTEND_SHA}`));
  assert.ok(workflow.includes("KYC_SOURCE_PROFILE: ${{ github.event_name == 'pull_request' && 'final-source-scan-only' || 'approved-release' }}"));
  assert.ok(workflow.includes("SOURCE_ROOT_SHA: ${{ github.event_name == 'pull_request' && '4121a4cca87aa60adaf021f0d538243a03d48d31' || 'c45ae40c8f054abd35c8698f838056be9122663d' }}"));
  assert.ok(workflow.includes("SOURCE_FRONTEND_SHA: ${{ github.event_name == 'pull_request' && '97a00403fc2c95ca560731fa1bd8038b704ca391' || '4ba640f1ce7eb5fd6eda81030d4567e0ca4feb9e' }}"));
  assert.match(workflow, /ref: \$\{\{ env\.SOURCE_ROOT_SHA \}\}\s+path: source\s+fetch-depth: 0/);
  assert.match(workflow, /args\+=\(--final-source-scan-only\)/);
  assert.ok(workflow.includes("steps.validate-oci-handoff.outcome == 'success' && github.event_name == 'workflow_dispatch' && env.KYC_SOURCE_PROFILE == 'approved-release'"));
  assert.match(workflow, /git ls-tree "\$SOURCE_ROOT_SHA" geezle/);
  assert.match(workflow, /git submodule update --init geezle/);
  assert.match(workflow, /test "\$\(git -C geezle rev-parse HEAD\)" = "\$SOURCE_FRONTEND_SHA"/);
  assert.equal((workflow.match(/persist-credentials: false/g) ?? []).length, 4);
  assert.match(workflow, /build-kyc-candidate-images\.sh/);
  assert.match(builder, /--platform linux\/amd64 --pull --no-cache/);
  assert.match(builder, /--provenance=mode=max/);
  assert.match(builder, /--output "type=oci,dest=\$output_archive"/);
  const imageBuild = builder.slice(builder.indexOf('build_and_scan_image()'), builder.indexOf('build_and_scan_image api'));
  assert.doesNotMatch(imageBuild, /--load/);
  assert.match(imageBuild, /kyc-candidate-oci-archive\.py/);
  assert.match(imageBuild, /kyc-candidate-oci-layout\.mjs/);
  assert.match(imageBuild, /kyc-candidate-oci-failure-summary\.mjs/);
  assert.match(workflow, /'scripts\/kyc-candidate-oci-layout\.mjs'/);
  assert.match(workflow, /'scripts\/kyc-candidate-oci-layout\.test\.mjs'/);
  assert.match(builder, /config_digest/);
  assert.match(builder, /source-image-provenance\.json/);
  assert.match(builder, /source_profile_name="\$\{KYC_SOURCE_PROFILE:-approved-release\}"/);
  assert.match(builder, /kyc-candidate-source-profiles\.mjs/);
  assert.match(builder, /requiredRootAncestors/);
  assert.match(builder, /requiredFrontendAncestors/);
  assert.match(builder, /rootCommit: process\.env\.ROOT_COMMIT/);
  assert.match(builder, /frontendGitlink: process\.env\.FRONTEND_GITLINK/);
  assert.match(builder, /sourceProfile: process\.env\.SOURCE_PROFILE/);
  assert.match(sourceProfiles, new RegExp(`rootCommit: APPROVED_ROOT`));
  assert.match(sourceProfiles, new RegExp(`frontendGitlink: APPROVED_FRONTEND`));
  assert.match(sourceProfiles, new RegExp(`'18b574e454f6d48e4eb7c79656a87d822bef3c5b'`));
  assert.match(sourceProfiles, new RegExp(`'${PREVIOUS_ROOT_SHA}'`));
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

test('credential-free build validates all actual scanned OCI archives before publisher artifact upload', () => {
  const buildStart = workflow.indexOf('  build-and-scan:\n');
  const publishStart = workflow.indexOf('  publish-candidate-images:\n', buildStart);
  assert.ok(buildStart >= 0 && publishStart > buildStart);
  const buildJob = workflow.slice(buildStart, publishStart);
  const buildStep = buildJob.indexOf('      - name: Build six pinned images and run unsuppressed scans\n');
  const handoffStep = buildJob.indexOf('      - name: Validate all six scanned OCI handoffs before publisher artifact upload\n');
  const diagnosticsStep = buildJob.indexOf('      - name: Print only allowlisted Buildx diagnostic summaries\n');
  const evidenceUpload = buildJob.indexOf('      - name: Upload redacted build, SBOM, scan and provenance evidence\n');
  const archivesUpload = buildJob.indexOf('      - name: Upload exact scanned OCI archives for the separately approved publisher\n');
  assert.ok(buildStep >= 0 && handoffStep > buildStep && diagnosticsStep > handoffStep,
    'actual handoff validation immediately follows the build-and-scan step');
  assert.ok(evidenceUpload > handoffStep && archivesUpload > evidenceUpload);

  const validation = buildJob.slice(handoffStep, diagnosticsStep);
  assert.match(validation, /id: validate-oci-handoff/);
  assert.match(validation, /if: steps\.build-scan\.outcome == 'success'/);
  assert.match(validation, /set -euo pipefail[\s\S]*node workflow-tools\/scripts\/kyc-candidate-oci-handoff\.mjs \\\s+"\$EVIDENCE_DIR" \\\s+"\$IMAGE_ARCHIVE_DIR"/);
  assert.match(validation, /failure_class=oci_handoff_validation_failed/);
  assert.match(validation, /oci-handoff-validation-diagnostic\.txt/);
  assert.doesNotMatch(validation, /id-token:\s*write|azure\/login|\$\{\{\s*secrets\.|validated_scanned_oci_handoffs=6/);
  assert.match(ociHandoff, /validated_scanned_oci_handoffs=6/,
    'the success marker must come from the validator, not the workflow');

  const uploadEvidenceStep = buildJob.slice(evidenceUpload, archivesUpload);
  assert.match(uploadEvidenceStep, /if: always\(\)/);
  assert.match(uploadEvidenceStep, /kyc-candidate-build-evidence/);
  assert.match(uploadEvidenceStep, /retention-days: 14/);

  const archiveUploadStep = buildJob.slice(archivesUpload);
  assert.match(archiveUploadStep,
    /if: steps\.build-scan\.outcome == 'success' && steps\.validate-oci-handoff\.outcome == 'success'/);
  assert.match(archiveUploadStep, /kyc-candidate-six-image-oci-archives-/);
  assert.match(archiveUploadStep, /if-no-files-found: error/);

  assert.match(buildJob, /permissions:\n      contents: read/);
  assert.doesNotMatch(buildJob, /id-token:\s*write|azure\/login|\$\{\{\s*secrets\./);

  const publisherJob = workflow.slice(publishStart);
  assert.match(publisherJob, /github\.event_name == 'workflow_dispatch'/);
  assert.match(publisherJob, /github\.ref == 'refs\/heads\/main'/);
  assert.match(publisherJob, /inputs\.publish_images == true/);
  assert.match(publisherJob, /environment:\n      name: kyc-candidate-image/);
  assert.match(publisherJob, /permissions:\n      contents: read\n      id-token: write/);
  assert.doesNotMatch(workflow, /^  (deploy|deploy-production):/m,
    'the candidate image workflow has no production deployment job');
});

test('the credential-free build records the exporter canary and builds release images as OCI archives', () => {
  assert.match(builder, /docker version --format 'client=\{\{\.Client\.Version\}\} server=\{\{\.Server\.Version\}\}' > "\$private_dir\/docker-version\.raw"/);
  assert.match(builder, /docker buildx version > "\$private_dir\/buildx-version\.raw"/);
  assert.match(builder, /docker info --format '\{\{\.Driver\}\}\|\{\{json \.DriverStatus\}\}' > "\$private_dir\/image-store\.raw"/);
  assert.match(builder, /docker buildx inspect --bootstrap > "\$private_dir\/buildx-inspect\.log"/);
  assert.match(builder, /kyc-candidate-buildx-diagnostics\.mjs/);
  assert.match(builder, /FROM --platform=linux\/amd64 alpine:3\.24\.4@sha256:0f49f331d9212aff11b932863be4eb01cdf962969aa86dab7d1ee21ac6f5f52b/);
  assert.match(builder, /run_buildx_comparison load_provenance_max load-provenance-max/);
  assert.match(builder, /run_buildx_comparison load_provenance_false load-provenance-false/);
  assert.match(builder, /run_buildx_comparison oci_provenance_max oci-provenance-max/);
  assert.match(builder, /--load --provenance=mode=max/);
  assert.match(builder, /--load --provenance=false/);
  assert.equal((builder.match(/--provenance=false/g) ?? []).length, 1, 'provenance-disabled mode is canary-only');
  assert.match(builder, /local -a build_args=\(buildx build --platform linux\/amd64 --pull --no-cache --provenance=mode=max[\s\\\n]+--metadata-file "\$metadata" --output "type=oci,dest=\$output_archive"\)/);
  assert.doesNotMatch(builder.slice(builder.indexOf('build_and_scan_image()'), builder.indexOf('build_and_scan_image api')), /--load/);
  assert.match(builder, /skopeo copy --preserve-digests --override-os linux --override-arch amd64[\s\S]*"oci-archive:\$output_archive:\$oci_tag" "oci:\$scan_layout:\$oci_tag"/);
  assert.match(builder, /kyc-candidate-oci-layout\.mjs"[\s\\\n]+"\$scan_layout" "\$oci_tag" "\$platform_manifest_digest" "\$archive_sha256"/);
  assert.match(ociLayoutValidator, /org\.opencontainers\.image\.ref\.name/);
  assert.match(ociLayoutValidator, /descriptor\.digest !== expectedManifestDigest/);
  assert.match(ociLayoutValidator, /manifestBytes\.length !== descriptor\.size/);
  assert.match(ociLayoutValidator, /imageLayoutVersion !== '1\.0\.0'/);
  assert.match(ociLayoutValidator, /await validateBlob\(layoutDirectory, manifest\.config\)/);
  assert.match(ociLayoutValidator, /for \(const layer of manifest\.layers\) await validateBlob/);
  assert.match(ociLayoutValidator, /hash\.digest\('hex'\).*descriptor\.digest/);
  assert.match(ociLayoutValidator, /scanInputManifestDigest: descriptor\.digest/);
  assert.match(builder, /trivy --cache-dir "\$cache_dir" image --input "\$scan_input" --skip-db-update[\s\S]*--output "\$raw_report"/);
  assert.match(builder, /trivy --cache-dir "\$cache_dir" image --input "\$scan_input" --skip-db-update[\s\S]*--format cyclonedx --output "\$sbom_path"/);
  assert.doesNotMatch(builder, /trivy --cache-dir "\$cache_dir" image --input "\$output_archive"/);
  assert.match(builder, /"oci-archive:\$output_archive:\$oci_tag" "docker-daemon:\$local_tag"/);
  assert.match(builder, /loaded_config_digest.*config_digest/);
  const canaryRunner = builder.slice(builder.indexOf('run_buildx_comparison()'), builder.indexOf('scan_report()'));
  assert.doesNotMatch(canaryRunner, /if \[\[ "\$status" -ne 0 \]\]; then\s+failures=1/,
    'diagnostic exporter failures must not gate the actual OCI builds');
  assert.match(builder, /skopeo --version > "\$evidence_dir\/skopeo-version\.txt"/);
  assert.match(builder, /--format cyclonedx --output "\$sbom_path"/);
  assert.match(builder, /--output "type=oci,dest=\$output_archive" --provenance=mode=max/);
  assert.match(builder, /timeout 90s docker "\$\{args\[@\]\}" > "\$log" 2>&1/);
  assert.match(builder, /rm -f -- "\$output_archive" "\$metadata"/);
  assert.match(builder, /buildx-diagnostics\/comparison-matrix\.json/);
  assert.ok(builder.indexOf('run_buildx_comparison load_provenance_max') < builder.indexOf('build_and_scan_image api'));
  assert.match(workflow, /Upload allowlisted Buildx comparison evidence[\s\S]*buildx-diagnostics\/[\s\S]*retention-days: 14/);
  assert.match(workflow, /Print only allowlisted Buildx diagnostic summaries[\s\S]*runner-diagnostics\.json[\s\S]*load_provenance_max\.json[\s\S]*load_provenance_false\.json[\s\S]*oci_provenance_max\.json[\s\S]*comparison-matrix\.json/);
  assert.doesNotMatch(workflow.slice(workflow.indexOf('Print only allowlisted Buildx diagnostic summaries'), workflow.indexOf('Upload allowlisted Buildx comparison evidence')), /docker info|buildx-inspect\.log|\.raw|private-scan/);
  assert.match(workflow, /'scripts\/kyc-candidate-buildx-diagnostics\.mjs'/);
  assert.match(workflow, /'scripts\/kyc-candidate-buildx-diagnostics\.test\.mjs'/);
  assert.match(buildxDiagnosticsTests, /runner report contains only allowlisted versions/);
  assert.match(buildxDiagnosticsTests, /comparison results retain each exact option set and provide only fixed safe error excerpts/);
});

test('BuildKit version evidence accepts runner indentation and rejects malformed versions', () => {
  assert.equal(
    parseBuildkitVersion('Name: builder\nBuildKit version:     v0.35.1\nEndpoint: private-runner\n'),
    'v0.35.1',
  );
  assert.equal(parseBuildkitVersion('BuildKit version: unavailable detail'), null);
  assert.equal(parseBuildkitVersion(undefined), null);
});

test('BuildKit version CLI writes only the allowlisted version to public evidence', () => {
  const tempDir = mkdtempSync(join(tmpdir(), 'kyc-buildkit-version-'));
  const inputPath = join(tempDir, 'private-inspect.log');
  const outputPath = join(tempDir, 'version-evidence.txt');
  const scriptPath = fileURLToPath(new URL('./kyc-candidate-buildkit-version.mjs', import.meta.url));

  try {
    writeFileSync(inputPath, 'Name: synthetic-private-builder\nBuildKit version:     v0.35.1\nEndpoint: synthetic-private-endpoint\n');
    execFileSync(process.execPath, [scriptPath, inputPath, outputPath], { stdio: 'pipe' });
    assert.equal(readFileSync(outputPath, 'utf8'), 'buildkit_version=v0.35.1\n');
  } finally {
    rmSync(tempDir, { recursive: true, force: true });
  }
});
test('build-and-scan has no cloud identity or secrets and retains redacted scan evidence and exact-run OCI archives', () => {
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
  assert.match(builder, /workflow-tools-secrets/);
  assert.match(builder, /kyc-candidate-build-failure-summary\.mjs/);
  assert.match(builder, /Raw diagnostics remain private on the ephemeral runner/);
  assert.match(builder, /--no-cache --provenance=mode=max[\s\\\n]+--metadata-file "\$metadata" --output "type=oci,dest=\$output_archive"/);
  assert.doesNotMatch(builder.slice(builder.indexOf('build_and_scan_image()'), builder.indexOf('build_and_scan_image api')), /--load/);
  assert.match(builder, /local_tag="kyc-candidate-local:\$\{key\}-\$\{run_id\}-\$\{run_attempt\}-\$\{expected_root_sha:0:8\}"[\s\S]*metadata="\$evidence_dir\/\$\{key\}-buildx-metadata\.json"/);
  assert.doesNotMatch(builder, /cp "\$metadata" "\$evidence_dir\/\$\{key\}-buildx-metadata\.json"/);
  assert.match(builder, /archiveSha256/);
  assert.match(builder, /indexDigest/);
  assert.match(builder, /platformManifestDigest/);
  assert.match(builder, /write_image_phase\(\)/);
  assert.match(builder, /phase-status\.txt/);
  assert.match(builder, /build_started\|build_failed\|build_completed/);
  assert.match(builder, /archive_validation_started\|archive_validation_failed\|archive_validated/);
  assert.match(builder, /image_scan_started\|image_scan_failed\|image_scan_passed/);
  assert.match(builder, /sbom_started\|sbom_failed\|sbom_generated/);
  assert.doesNotMatch(builder, /BASH_COMMAND|CURRENT_COMMAND|raw_command/);
  assert.match(workflow, /redacted build, SBOM, scan and provenance evidence[\s\S]*retention-days: 14/);
  assert.match(workflow, /Upload exact scanned OCI archives[\s\S]*kyc-candidate-six-image-oci-archives[\s\S]*retention-days: 1[\s\S]*compression-level: 0/);
  assert.match(workflow, /Install Skopeo for exact OCI archive smoke import/);
  assert.match(workflow, /Install Skopeo for digest-preserving OCI publication/);
  assert.match(workflow, /if: steps\.build-scan\.outcome == 'success'/);
});

test('Redis is rebuilt from a pinned official Redis 7.4.12 source with fixed signed APKs, non-root user and health check', () => {
  const redisDockerfile = readFileSync(new URL('../deploy/docker/kyc-candidate-redis.Dockerfile', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
  assert.match(builder, /redis:7\.4\.12-alpine3\.22@sha256:e4ee3e03ce8f75471f40937a7c6b2b0e500390b6812fcdf5cb32c01295ded446/);
  assert.match(builder, /kyc-candidate-redis\.Dockerfile/);
  assert.match(redisDockerfile, /redis:7\.4\.12-alpine3\.22@sha256:e4ee3e03ce8f75471f40937a7c6b2b0e500390b6812fcdf5cb32c01295ded446/);
  for (const version of ['libssl3-3.5.10-r0', 'libcrypto3-3.5.10-r0', 'busybox-1.37.0-r34', 'busybox-binsh-1.37.0-r34', 'ssl_client-1.37.0-r34', 'zlib-1.4-r0']) {
    assert.ok(redisDockerfile.includes(version), version);
  }
  assert.match(redisDockerfile, /sha512sum -c -/);
  assert.match(redisDockerfile, /apk --repositories-file \/dev\/null add --no-cache/);
  assert.match(redisDockerfile, /USER 999:1000/);
  assert.match(redisDockerfile, /HEALTHCHECK[\s\S]*redis-cli[\s\S]*PING/);
  assert.match(redisDockerfile, /REDIS_VERSION=7\.4\.12/);
  assert.match(runbook, /Redis 7\.4\.12/);
});

test('the TLS bridge image uses a tested scanner-aware health check and the exact pinned bridge source', () => {
  const bridgeDockerfile = readFileSync(new URL('../deploy/docker/kyc-candidate-clamav-tlsbridge.Dockerfile', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
  const healthMain = readFileSync(new URL('../deploy/docker/clamav-tlsbridge-healthcheck/main.go', import.meta.url), 'utf8');
  const healthTest = readFileSync(new URL('../deploy/docker/clamav-tlsbridge-healthcheck/main_test.go', import.meta.url), 'utf8');
  const bridgeSource = 'golang:1.27.5-alpine3.24@sha256:36cfc34f83827376c65008785f9be4be7928cfc9ac6c211f891b5380c15e4f5c';
  assert.match(builder, /kyc-candidate-clamav-tlsbridge\.Dockerfile/);
  assert.match(builder, /tlsbridge\/go\.mod/);
  assert.match(builder, /tlsbridge\/main\.go/);
  assert.ok(bridgeDockerfile.includes(bridgeSource));
  assert.ok(builder.includes(`source_record_image='${bridgeSource}'`));
  assert.ok(publisher.includes(`clamav-tls-bridge:${bridgeSource})`));
  assert.match(bridgeDockerfile, /go version \| grep -F 'go1\.27\.5'/);
  assert.match(bridgeDockerfile, /go test -count=1 \.\/\.\.\./);
  assert.match(bridgeDockerfile, /FROM scratch AS runtime/);
  assert.match(bridgeDockerfile, /USER 65532:65532/);
  assert.match(bridgeDockerfile, /HEALTHCHECK[\s\S]*clamav-readyz-healthcheck/);
  assert.match(healthMain, /127\.0\.0\.1:8080\/readyz/);
  assert.match(healthMain, /response\.StatusCode == http\.StatusOK/);
  assert.match(healthTest, /scanner unavailable/);
  assert.match(healthTest, /redirect is not followed/);
  assert.match(healthTest, /FailsClosedOnTimeout/);
  assert.match(runbook, /scanner-aware `\/readyz` health check/);
  assert.match(builder, /skopeo copy --override-os linux --override-arch amd64/);
  assert.match(builder, /loaded_config_digest.*config_digest/);
  assert.match(builder, /redis-container-smoke\.txt/);
  assert.match(builder, /container-smoke/);
});

test('failed-build evidence contains only an allowlisted classifier and never raw log text', async () => {
  const helper = await read('./kyc-candidate-build-failure-summary.mjs');
  const helperTests = await read('./kyc-candidate-build-failure-summary.test.mjs');
  assert.match(helper, /const images = new Set\(/);
  assert.match(helper, /const commandCategories = new Set\(/);
  assert.match(helper, /classification,/);
  assert.match(helperTests, /never copies build-log text/);
  assert.match(helperTests, /SYNTHETIC_PRIVATE_BUILD_DETAIL/);
  assert.match(helperTests, /unclassified-build-failure/);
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

test('publisher verifies and publishes the exact scanned OCI archives, then scans each immutable digest', () => {
  assert.match(publisher, /test "\$\(awk -F= '\$1 == "root_commit"/);
  for (const repository of repositories) assert.ok(publisher.includes(repository), repository);
  assert.match(publisher, /transferred_archive_sha256.*archive_sha256/);
  assert.match(publisher, /kyc-candidate-oci-handoff\.mjs/);
  assert.match(publisher, /sbom_sha256.*scan_summary_sha256/);
  assert.match(publisher, /scan_input_identity_sha256/);
  assert.match(publisher, /expected_scan_reference="\$\{local_tag#\*:\}"/);
  assert.match(publisher, /\.reference == \$reference/);
  assert.match(publisher, /scanInputManifestDigest == \$platform/);
  assert.match(publisher, /kyc-candidate-oci-archive\.py/);
  assert.match(publisher, /skopeo copy --all --preserve-digests --dest-authfile/);
  assert.match(publisher, /oci-archive:\$archive:\$archive_tag/);
  assert.match(publisher, /docker:\/\/\$image_tag/);
  assert.match(publisher, /sha256:\$\(sha256sum "\$manifest_file"/);
  assert.match(publisher, /registry_digest.*index_digest/);
  assert.match(publisher, /registry_config_digest.*config_digest/);
  assert.doesNotMatch(publisher, /docker load|docker push|docker tag/);
  assert.match(publisher, /image --skip-db-update --timeout 45m/);
  assert.match(publisher, /--ignorefile \/dev\/null/);
  assert.match(publisher, /--severity UNKNOWN,LOW,MEDIUM,HIGH,CRITICAL/);
  assert.match(publisher, /--scanners vuln,misconfig,secret/);
  assert.match(publisher, /\$registry\/\$repository@\$registry_digest/);
  assert.match(publisher, /trap cleanup_credentials EXIT/);
  assert.match(publisher, /rm -f -- "\$acr_auth_file" "\$entra_token_file"/);
  assert.doesNotMatch(publisher, /delete|remove.*repository/i);
});

test('publisher validates downloaded archive evidence before Azure login and again before copy', () => {
  const publishJob = workflow.slice(workflow.indexOf('  publish-candidate-images:\n'));
  const handoffCheck = publishJob.indexOf('Verify the scanned OCI archives and evidence before Azure login');
  const azureLogin = publishJob.indexOf('uses: azure/login@');
  const directAcrOAuth = publishJob.indexOf('Create a restricted Docker auth file through direct ACR OAuth exchange');
  const publisherInvocation = publishJob.indexOf('bash workflow-tools/scripts/publish-kyc-candidate-images.sh');
  assert.ok(handoffCheck >= 0 && azureLogin > handoffCheck && directAcrOAuth > azureLogin && publisherInvocation > directAcrOAuth);
  assert.match(publishJob.slice(handoffCheck, azureLogin), /kyc-candidate-oci-handoff\.mjs/);
  assert.match(publisher, /node "\$tools_dir\/scripts\/kyc-candidate-oci-handoff\.mjs" "\$evidence_dir" "\$archive_dir"/);
  assert.match(publisher, /validated_root_sha="\$\(awk -F= '\$1 == "root_commit" \{print \$2\}' "\$source_file"\)"/);
  assert.match(publisher, /source_tag_suffix="\$\{validated_root_sha:0:8\}"/);
  assert.match(publisher, /kyc-candidate-local:\$\{key\}-\$\{run_id\}-\$\{run_attempt\}-\$\{source_tag_suffix\}/);
  assert.match(publisher, /readonly_tag="kyc-\$\{run_id\}-\$\{run_attempt\}-\$\{key\}-\$\{source_tag_suffix\}"/);
  assert.doesNotMatch(publisher, /readonly_tag=.*18b574e4/);
  assert.match(ociHandoff, /sourceImageLocalTag\(expectedKey, localTagParts\[2\], localTagParts\[3\], sourceProfile\.rootCommit\)/);
  assert.doesNotMatch(ociHandoff, /local_tag.*18b574e4/);
  assert.match(ociHandoff, /scan_summary_sha256/);
  assert.match(ociHandoff, /scan_input_identity_sha256/);
  assert.match(ociHandoff, /scanInputManifestDigest/);
  assert.match(ociHandoff, /scanInput\?\.reference !== row\.local_tag\.slice/);
  assert.match(ociHandoff, /findingCounts/);
  assert.match(ociHandoff, /ociArchiveSha256/);
});

test('OCI archive validation derives the platform from verified config and binds Buildx provenance', () => {
  assert.match(ociArchiveValidator, /image_config\.get\("os"\)/);
  assert.match(ociArchiveValidator, /image_config\.get\("architecture"\)/);
  assert.match(ociArchiveValidator, /descriptor_config_platform_mismatch/);
  assert.match(ociArchiveValidator, /oci_platform_image_count_invalid/);
  assert.match(ociArchiveValidator, /buildx_attestation_descriptor_missing/);
  assert.match(ociArchiveValidator, /application\/vnd\.docker\.attestation\.manifest\.v1\+json/);
  assert.match(ociArchiveValidator, /buildx_attestation_subject_mismatch/);
  assert.match(ociArchiveValidator, /descriptor_blob_integrity_mismatch/);
  assert.match(ociArchiveValidator, /buildx_config_digest is not None and buildx_config_digest != config_digest/);
  assert.match(ociArchiveValidator, /buildx_descriptor is not None/);
  assert.match(ociArchiveValidator, /classification=\{error\.classification\}/);
  assert.match(ociArchiveValidator, /descriptor_media=\{media_type_class/);
  assert.match(ociArchiveValidator, /manifest_artifact=\{artifact_type_class/);
  assert.match(ociArchiveValidator, /shape=\{shape\}/);
  assert.match(ociArchiveValidator, /MAX_INDEX_DEPTH = 4/);
  assert.match(ociArchiveValidator, /oci_index_cycle_detected/);
  assert.match(ociArchiveValidator, /collect_image_and_attestations/);
  assert.match(workflow, /scripts\/kyc-candidate-oci-failure-summary\.mjs/);
  assert.match(builder, /kyc-candidate-oci-failure-summary\.mjs[\s\S]{0,250}oci-archive-validation\.log/);
  assert.match(builder, /OCI archive validation failed \(\$validation_classification\); details remain private/);
  assert.match(ociArchiveValidator, /archiveSha256/);
  assert.match(ociArchiveValidator, /configDigest/);
});

test('candidate Bicep, permissions, workflow and stop gates are recorded in the runbook', () => {
  assert.match(runbook, new RegExp(ROOT_SHA));
  assert.match(runbook, new RegExp(FRONTEND_SHA));
  assert.match(runbook, new RegExp(ACR.replaceAll('.', '\\.')));
  assert.match(runbook, /Container Registry Repository Writer/);
  assert.match(runbook, /Container Registry Repository Reader/);
  assert.match(runbook, /built-in\s+`Reader` at the exact candidate ACR scope/);
  assert.match(runbook, /No registry-wide `AcrPush`/);
  assert.match(runbook, /PR #210 was approved and merged/);
  assert.match(runbook, /47008701805/);
  assert.match(runbook, /#232 at `44c5de943af6ebbf9f525ec643c0677e85a390fe`/);
  assert.match(runbook, /#229 at `c16e4a1a1a6b7cb132adb39b618b440418dec754`/);
  assert.match(runbook, /47813318370/);
  assert.match(runbook, /#231 at `4443d68e78064dcb03af64f622bb8503bcd8c52b`/);
  assert.match(runbook, /47829922305/);
  assert.match(runbook, /PR #230 remains open and draft at reviewed head `469603a49277a4e41196d45b0f818f307c6fe4a3`/);
  assert.match(runbook, /image tag suffixes are derived from the full validated root SHA/i);
  assert.match(runbook, /the integration branch corrects these regressions/i);
  assert.match(runbook, /No c45 image was published or deployed/);
  assert.match(runbook, /local OCI artifact digest/i);
  assert.match(runbook, /publication ACR digest/i);
  assert.match(runbook, /private workload ACR digest/i);
  assert.match(runbook, /deployed workload revision/i);
  assert.match(runbook, /LegacyRegistryPermissions/);
  assert.match(runbook, /AbacRepositoryPermissions/);
  assert.match(runbook, /189be753cfab23bab53b9c70101d772c9d1188a3ec24e378045194f9b5d2388b/);
  assert.match(runbook, /2d8f3e59aebadfcd41936cfac6478459f36d2af339d8e91e81df43c52ee7371d/);
  assert.match(runbook, /Bicep registry routing discrepancy and required correction/);
  assert.match(runbook, /47062208591/);
  assert.match(runbook, /47080551740/);
  assert.match(runbook, /47084314845/);
  assert.match(runbook, /47085737043/);
  assert.match(runbook, /47088508302/);
  assert.match(runbook, /OCI layout inspection follow-up — run 47099424719/);
  assert.match(runbook, /reason\s+for that command failure is unknown/);
  assert.match(runbook, /OCI layout validation and six-image scan — run 47103300850/);
  assert.match(runbook, /194 \(3 CRITICAL, 50 HIGH, 63 MEDIUM, 77 LOW, 1 UNKNOWN\)/);
  assert.match(runbook, /no image was published, no registry digest was created/);
  assert.match(runbook, /Exact-head rerun after OCI exporter correction.*47105789807/);
  assert.match(runbook, /sha256:e3c70e57b7a05c0bdeddb953cedd74bbdfff2c0e5b314176e2d3fcf3203d5066/);
  assert.match(runbook, /sha256:597c8ccdcd3b778cfc7838b654676b6d2011aaf3018546cef54149f22150dbfd/);
  assert.match(runbook, /no image was pushed, no registry digest was produced/);
  assert.match(runbook, /oci_platform_descriptor_count_invalid/);
  assert.match(runbook, /buildx_attestation_descriptor_missing/);
  assert.match(runbook, /descriptor\s+media type, artifact type, annotation category, shape category, and subject/);
  assert.match(runbook, /fixed maximum\s+index depth and cycle rejection/);
  assert.match(runbook, /artifactType/);
  assert.match(runbook, /load-and-max-provenance-interaction/);
  assert.match(runbook, /type=oci,dest=/);
  assert.match(runbook, /exact OCI archive/);
  assert.match(runbook, /27 vulnerabilities/);
  assert.match(runbook, /exact causes of those\s+five failures are \*\*not established\*\*/);
  assert.match(runbook, /USD \$200\s+total incremental spend for a 24-hour acceptance window/);
  assert.match(runbook, /2026-12-10\s+23:59 Singapore time/);
  assert.match(runbook, /account-specific estimate/);
  assert.match(runbook, /private browser\s+runner/);
  assert.match(runbook, /No authenticated candidate acceptance has passed/);
});

test('focused workflow contract suite is included in PR-safe repository CI', () => {
  assert.match(ci, /scripts\/kyc-candidate-six-image-workflow\.test\.mjs/);
  assert.match(ci, /scripts\/kyc-candidate-oci-archive\.test\.mjs/);
  assert.match(ci, /scripts\/kyc-candidate-oci-handoff\.test\.mjs/);
  assert.match(ci, /scripts\/kyc-candidate-oci-layout\.test\.mjs/);
  assert.match(ci, /scripts\/kyc-candidate-build-failure-summary\.test\.mjs/);
  assert.match(ci, /scripts\/kyc-candidate-buildx-diagnostics\.test\.mjs/);
  assert.match(ci, /permissions:\n  contents: read/);
  assert.doesNotMatch(ci, /id-token:\s*write/);
});

test('Buildx diagnostic artifacts contain sanitized evidence only and never raw logs or image output', () => {
  const buildJobStart = workflow.indexOf('  build-and-scan:\n');
  const publishStart = workflow.indexOf('  publish-candidate-images:\n', buildJobStart);
  const buildJob = workflow.slice(buildJobStart, publishStart);
  assert.match(buildJob, /permissions:\n      contents: read/);
  assert.doesNotMatch(buildJob, /id-token:\s*write|azure\/login|\$\{\{\s*secrets\./);
  assert.match(builder, /docker info --format '\{\{\.Driver\}\}\|\{\{json \.DriverStatus\}\}'/);
  assert.match(builder, /buildx-diagnostics\/runner-diagnostics\.json/);
  assert.match(buildxDiagnostics, /dockerClientVersion/);
  assert.match(buildxDiagnostics, /builderDriver/);
  assert.match(buildxDiagnostics, /imageStoreType/);
  assert.match(buildxDiagnostics, /safeErrorExcerpt/);
  assert.match(builder, /Raw diagnostics remain private on the ephemeral runner/);
  assert.match(builder, /docker image rm "\$local_tag"/);
  assert.match(builder, /rm -f -- "\$output_archive" "\$metadata"/);
  assert.doesNotMatch(buildJob, /path:.*private-scan|path:.*private_dir|buildx-canary\.log/);
});

const policyImages = ['api', 'migrator', 'frontend', 'clamav', 'clamav-tls-bridge', 'redis'];
const migratorDS0026 = {
  ID: 'DS-0026',
  Type: 'Dockerfile Security Check',
  Title: 'No HEALTHCHECK defined',
  Severity: 'LOW',
  Resolution: 'Add HEALTHCHECK instruction in Dockerfile',
};

function makePolicyReport(image, { vulnerabilities = [], misconfigurations = [], secrets = [] } = {}) {
  const artifactName = '/runner/private/' + image + '-scan-oci-layout:' + image + '-47211340455-1-fbb4741f';
  const results = [];
  if (vulnerabilities.length) results.push({ Target: 'Node.js', Vulnerabilities: vulnerabilities });
  if (misconfigurations.length) results.push({ Target: artifactName, Misconfigurations: misconfigurations });
  if (secrets.length) results.push({ Target: artifactName, Secrets: secrets });
  return {
    artifactName,
    artifactType: 'container_image',
    findingCounts: {
      vulnerabilities: vulnerabilities.length,
      misconfigurations: misconfigurations.length,
      secrets: secrets.length,
    },
    results,
  };
}

test('candidate image scan policy passes all six clean OCI image reports', () => {
  for (const image of policyImages) {
    const result = evaluateTrivyImagePolicy(makePolicyReport(image), image, { today: '2026-12-04' });
    assert.equal(result.decision, 'pass');
    assert.equal(result.disposition, 'no_findings');
  }
});

test('candidate image scan policy records only the expiring one-shot migrator DS-0026 disposition', () => {
  const result = evaluateTrivyImagePolicy(
    makePolicyReport('migrator', { misconfigurations: [migratorDS0026] }),
    'migrator',
    { today: '2026-12-04' },
  );
  assert.equal(result.decision, 'pass');
  assert.equal(result.disposition, 'accepted_one_shot_migrator_DS-0026');
  assert.deepEqual(result.acceptedFinding, { id: 'DS-0026', type: 'Dockerfile Security Check', severity: 'LOW', title: 'No HEALTHCHECK defined' });
  assert.equal(result.reviewBy, '2027-03-04');
  assert.match(result.rationale, /one-shot migration job/);
});

test('candidate image scan policy rejects every additional, different, or expired finding', () => {
  const extraMisconfiguration = { ID: 'DS-0025', Title: 'apk add is missing --no-cache', Severity: 'HIGH' };
  const cases = [
    [makePolicyReport('migrator', { vulnerabilities: [{ VulnerabilityID: 'CVE-2026-12345', Severity: 'LOW' }] }), 'migrator', '2026-12-04'],
    [makePolicyReport('migrator', { secrets: [{ RuleID: 'synthetic', Severity: 'LOW' }] }), 'migrator', '2026-12-04'],
    [makePolicyReport('migrator', { misconfigurations: [{ ...migratorDS0026, Severity: 'HIGH' }] }), 'migrator', '2026-12-04'],
    [makePolicyReport('migrator', { misconfigurations: [{ ...migratorDS0026, Type: 'Different check' }] }), 'migrator', '2026-12-04'],
    [makePolicyReport('migrator', { misconfigurations: [extraMisconfiguration] }), 'migrator', '2026-12-04'],
    [makePolicyReport('migrator', { misconfigurations: [migratorDS0026, extraMisconfiguration] }), 'migrator', '2026-12-04'],
    [makePolicyReport('clamav', { misconfigurations: [migratorDS0026] }), 'clamav', '2026-12-04'],
    [makePolicyReport('migrator', { misconfigurations: [migratorDS0026] }), 'migrator', '2027-03-05'],
  ];
  for (const [report, image, today] of cases) {
    assert.equal(evaluateTrivyImagePolicy(report, image, { today }).decision, 'fail');
  }
});

test('candidate image scan policy rejects identity and finding-count mismatches', () => {
  const wrongIdentity = makePolicyReport('migrator', { misconfigurations: [migratorDS0026] });
  wrongIdentity.artifactName = wrongIdentity.artifactName.replace('migrator-47211340455-1-', 'api-47211340455-1-');
  assert.equal(evaluateTrivyImagePolicy(wrongIdentity, 'migrator', { today: '2026-12-04' }).decision, 'fail');

  const wrongCounts = makePolicyReport('migrator', { misconfigurations: [migratorDS0026] });
  wrongCounts.findingCounts.misconfigurations = 0;
  assert.equal(evaluateTrivyImagePolicy(wrongCounts, 'migrator', { today: '2026-12-04' }).decision, 'fail');
});

test('image scan policy keeps full unsuppressed Trivy results and only allows the exact migrator disposition', () => {
  assert.match(builder, /--scanners vuln,misconfig,secret/);
  assert.match(builder, /--severity UNKNOWN,LOW,MEDIUM,HIGH,CRITICAL --exit-code 0/);
  assert.match(builder, /kyc-candidate-scan-policy\.mjs/);
  assert.match(builder, /policy-disposition\.json/);
  assert.match(workflow, /'scripts\/kyc-candidate-scan-policy\.mjs'/);
  assert.match(runbook, /DS-0026/);
  assert.match(runbook, /2027-03-04/);
  assert.match(runbook, /Docker HEALTHCHECK would not provide a useful job outcome/i);
});

test('ClamAV candidate image runs a bounded runtime and EICAR smoke against its exact OCI archive', () => {
  assert.match(builder, /if \[\[ "\$key" == 'clamav' \]\]; then[\s\S]*clamav-container-smoke\.txt/);
  assert.match(builder, /--network bridge --memory=4g --cpus=2/);
  assert.match(builder, /seq 1 720/);
  assert.match(builder, /clamdscan --no-summary \/tmp\/kyc-eicar-test\.com/);
  assert.match(builder, /runtime_smoke_passed/);
  assert.match(builder, /healthcheck_last_exit_code=%s/);
  assert.match(builder, /healthcheck_output_class=%s/);
  assert.match(builder, /runtime_log_class=%s/);
  assert.match(builder, /clamav-healthcheck-log\.json/);
  assert.match(builder, /localhost_probe_result=%s/);
  assert.match(builder, /ipv4_loopback_probe_result=%s/);
  assert.match(builder, /ipv6_loopback_probe_result=%s/);
  assert.match(builder, /nc -w 3 localhost 3310/);
  assert.match(builder, /nc -w 3 127\.0\.0\.1 3310/);
  assert.match(builder, /nc -w 3 ::1 3310/);
  assert.match(builder, /healthcheck_output_lc/);
});
