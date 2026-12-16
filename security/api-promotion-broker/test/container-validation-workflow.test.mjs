import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const read = path => readFile(resolve(root, path), 'utf8');

test('container validation is called only by credential-free pull request validation', async () => {
  const caller = await read('.github/workflows/api-promotion-broker-validation.yml');
  const reusable = await read('.github/workflows/api-promotion-broker-container-validation.yml');
  assert.match(caller, /container-validation:[\s\S]*?if:\s*\$\{\{\s*github\.event_name\s*==\s*'pull_request'\s*\}\}[\s\S]*?permissions:\s*\n\s+contents:\s*read[\s\S]*?uses:\s*\.\/\.github\/workflows\/api-promotion-broker-container-validation\.yml[\s\S]*?source_sha:\s*\$\{\{\s*github\.event\.pull_request\.head\.sha\s*\}\}/);
  assert.match(reusable, /^on:\s*\n\s+workflow_call:/m);
  assert.doesNotMatch(reusable, /^\s+(?:pull_request_target|workflow_dispatch|push|schedule):/m);
  assert.match(reusable, /permissions:\s*\n\s+contents:\s+read/);
  assert.match(reusable, /id: paths[\s\S]*?evidence_dir="\$RUNNER_TEMP\/[^"]+"[\s\S]*?>> "\$GITHUB_OUTPUT"/);
  assert.match(reusable, /OCI_ARCHIVE: \$\{\{ steps\.paths\.outputs\.oci_archive \}\}/);
  assert.match(reusable, /OCI_LAYOUT: \$\{\{ steps\.paths\.outputs\.oci_layout \}\}/);
  assert.match(reusable, /RUNTIME_ARCHIVE: \$\{\{ steps\.paths\.outputs\.runtime_archive \}\}/);
  assert.match(reusable, /uses: actions\/checkout@11bd71901bbe5b1630ceea73d27597364c9af683[\s\S]*?ref: \$\{\{ inputs\.source_sha \}\}[\s\S]*?persist-credentials: false[\s\S]*?submodules: false/);
  assert.match(reusable, /git rev-parse HEAD/);
  assert.doesNotMatch(reusable, /id-token:\s*write|azure\/login|az\s+login|docker\/login|secrets\.|secrets:|--push|--load/i);
  assert.match(caller, /working-directory:\s*security\/api-promotion-broker\s*\n\s*run:\s*python3 test\/test_container_oci\.py/);
  assert.match(caller, /run:\s*npm run check/);
  const packageJson = JSON.parse(await read('security/api-promotion-broker/package.json'));
  const syntaxAndTestRunner = await read('security/api-promotion-broker/scripts/check.mjs');
  assert.equal(packageJson.scripts.check, 'node scripts/check.mjs');
  assert.match(syntaxAndTestRunner, /\['src', 'test', 'scripts'\]/);
  assert.match(syntaxAndTestRunner, /testFiles = files\.filter\(file => file\.startsWith\(testDirectory\) && file\.endsWith\('\.test\.mjs'\)\)/);
  assert.match(caller, /permissions:\s*\n\s+contents:\s+read/);
});

test('the pinned Debian bookworm, Trixie builder, and Distroless bases are compared by exact digest', async () => {
  const workflow = await read('.github/workflows/api-promotion-broker-container-validation.yml');
  assert.match(workflow, /node:26\.15\.0-bookworm-slim@sha256:da84d761a68a1237f1305159c7230fb84b9b8f9c1ad14b59be8042c853902a40/);
  assert.match(workflow, /node:26\.15\.0-trixie-slim@sha256:d1bc497dd8ceb2b022365a924f667bca16d1cfe64079911ede70f426a8346818/);
  assert.match(workflow, /gcr\.io\/distroless\/nodejs26-debian13:nonroot@sha256:98f3e55809fbef854a14bbcfc7a83e70906ff818643b60ff1c997a1c9ff49ac9/);
  assert.match(workflow, /cosign verify[\s\S]*?certificate-oidc-issuer https:\/\/accounts\.google\.com[\s\S]*?keyless@distroless\.iam\.gserviceaccount\.com/);
  assert.match(workflow, /summarize_trivy\.py\s+\\\s*--base-image/);
  assert.match(workflow, /base-comparison-status\.txt/);
  const baseSummarizer = await read('security/api-promotion-broker/scripts/summarize_trivy.py');
  assert.match(baseSummarizer, /comparisonOnly/);
  assert.match(workflow, /--scanners vuln,misconfig,secret/);
  assert.match(workflow, /--severity UNKNOWN,LOW,MEDIUM,HIGH,CRITICAL/);
  assert.match(workflow, /base-image-summary-bookworm\.json/);
  assert.match(workflow, /base-image-summary-trixie-builder\.json/);
  assert.match(workflow, /base-image-summary-distroless\.json/);
  assert.match(baseSummarizer, /Base-image comparison context only; not the final broker-image security gate/);
});

test('OCI release and Docker smoke archives are separate reproducible builds and verified for byte-level rootfs parity', async () => {
  const workflow = await read('.github/workflows/api-promotion-broker-container-validation.yml');
  const verifier = await read('security/api-promotion-broker/scripts/verify_container_oci.py');
  assert.equal((workflow.match(/docker buildx build/g) ?? []).length, 3);
  assert.equal((workflow.match(/--output type=cacheonly/g) ?? []).length, 1);
  assert.ok(workflow.includes('source="https://github.com/scrolith-social/scrolith.git?ref=$SOURCE_SHA&checksum=$SOURCE_SHA&subdir=security/api-promotion-broker"'));
  assert.match(workflow, /SOURCE_DATE_EPOCH="\$\(git show -s --format=%ct "\$SOURCE_SHA"\)"/);
  assert.match(workflow, /--platform linux\/amd64/);
  assert.match(workflow, /--provenance=mode=max/);
  assert.match(workflow, /--sbom=true/);
  assert.match(workflow, /type=oci,dest=\$OCI_ARCHIVE/);
  assert.match(workflow, /type=docker,dest=\$RUNTIME_ARCHIVE/);
  assert.match(workflow, /--provenance=false/);
  assert.match(workflow, /--sbom=false/);
  assert.match(workflow, /--runtime-archive "\$RUNTIME_ARCHIVE" --runtime-tag "\$IMAGE_TAG"/);
  assert.match(verifier, /verify_docker_runtime_archive/);
  assert.match(verifier, /Docker archive config differs from the OCI archive/);
  assert.match(verifier, /Docker archive layer differs from the OCI rootfs/);
  assert.match(verifier, /runtimeCmd/);
  assert.match(workflow, /docker image load --input "\$RUNTIME_ARCHIVE" --platform linux\/amd64/);
  assert.match(workflow, /sbom_report_present=true[\s\S]*sbom_report_bytes=%s/);
  assert.doesNotMatch(workflow, /--load\b/);
  assert.doesNotMatch(workflow, /--output[^\n]*type=oci[\s\S]{0,250}--output[^\n]*type=docker/);
});

test('Trivy scans exact OCI content at every severity with no suppressions and retains redacted baseline comparison evidence', async () => {
  const workflow = await read('.github/workflows/api-promotion-broker-container-validation.yml');
  const summarizer = await read('security/api-promotion-broker/scripts/summarize_trivy.py');
  const classifier = await read('security/api-promotion-broker/scripts/classify_trivy_failure.py');
  assert.match(workflow, /--input "\$OCI_LAYOUT" --platform linux\/amd64 --list-all-pkgs/);
  assert.match(workflow, /--config= --ignorefile= --secret-config=/);
  assert.match(workflow, /--scanners vuln,misconfig,secret/);
  assert.match(workflow, /--severity UNKNOWN,LOW,MEDIUM,HIGH,CRITICAL/);
  assert.match(workflow, /--exit-code 1/);
  assert.match(workflow, /trivy-db-metadata\.json/);
  assert.match(workflow, /scan_status=failed_no_report/);
  assert.match(workflow, /scan_failure_class=%s/);
  assert.match(workflow, /scan_duration_seconds=%s/);
  assert.match(workflow, /scan_report_present=%s/);
  assert.match(workflow, /summarize_trivy\.py\s+\\\s*--base-image/);
  assert.match(summarizer, /advisorySource/);
  assert.match(summarizer, /affectedRangeEvidence/);
  assert.match(summarizer, /runtimeExposure/);
  assert.match(summarizer, /safe_package_path/);
  assert.match(classifier, /MAX_LOG_BYTES = 64 \* 1024/);
  assert.doesNotMatch(summarizer, /"Match"|get\("Code"\)|matchContent/);
  assert.doesNotMatch(workflow, /cat\s+"?\$RUNNER_TEMP\/trivy-(?:scan|sbom)-private\.log/);
});

test('CycloneDX and safe failure summaries are source and digest bound without runner paths', async () => {
  const workflow = await read('.github/workflows/api-promotion-broker-container-validation.yml');
  const validator = await read('security/api-promotion-broker/scripts/validate_cyclonedx.py');
  assert.match(workflow, /sanitize_cyclonedx\.py/);
  const sanitizer = await read('security/api-promotion-broker/scripts/sanitize_cyclonedx.py');
  assert.match(sanitizer, /component\["name"\] = f"api-promotion-broker@\{digest\}"/);
  assert.match(workflow, /validate_cyclonedx\.py[\s\S]*?\$SOURCE_SHA[\s\S]*?sbom-validation\.json/);
  assert.match(validator, /ociIndexDigest/);
  assert.match(validator, /sbomSha256/);
  assert.match(workflow, /sbom_failure_class=%s/);
  assert.match(workflow, /trivy-sbom-diagnostic\.json/);
  assert.match(workflow, /path: \$\{\{ runner\.temp \}\}\/api-promotion-broker-evidence/);
});

test('OCI artifact upload is blocked on any identity, parity, runtime, scan, or SBOM failure', async () => {
  const workflow = await read('.github/workflows/api-promotion-broker-container-validation.yml');
  const step = workflow.slice(workflow.indexOf('name: Upload the exact OCI image'));
  assert.match(step, /if: success\(\) && steps\.identity\.outcome == 'success' && steps\.runtime-smoke\.outcome == 'success' && steps\.scan\.outcome == 'success' && steps\.sbom\.outcome == 'success'/);
  assert.match(step, /name: api-promotion-broker-oci-/);
  assert.match(step, /path: \$\{\{ runner\.temp \}\}\/api-promotion-broker\.oci\.tar/);
});

test('Buildx failures retain bounded redacted evidence while preserving the original failed status', async () => {
  const reusable = await read('.github/workflows/api-promotion-broker-container-validation.yml');
  const caller = await read('.github/workflows/api-promotion-broker-validation.yml');
  const classifier = await read('security/api-promotion-broker/scripts/classify_build_failure.py');
  const start = reusable.indexOf('      - name: Build source-bound OCI release archive and separate Docker runtime-smoke archive');
  const end = reusable.indexOf('      - name: Verify OCI and Docker archive identity', start);
  assert.ok(start >= 0 && end > start, 'bounded diagnostic block must be present');
  const buildStep = reusable.slice(start, end);
  assert.equal((buildStep.match(/classify_build_failure\.py/g) ?? []).length, 2);
  for (const phase of ['oci', 'runtime']) {
    assert.match(buildStep, new RegExp('broker-' + phase + '-build-private\\.log'));
    assert.match(buildStep, new RegExp(phase + '-build-diagnostic\\.json'));
    assert.match(buildStep, new RegExp('--prefix ' + phase));
  }
  assert.match(buildStep, /umask 077/);
  assert.match(buildStep, /buildx-version\.txt/);
  assert.match(buildStep, /--exit-code "\$oci_rc"/);
  assert.match(buildStep, /--duration-seconds "\$oci_duration"/);
  assert.match(buildStep, /--output-path "\$OCI_ARCHIVE"/);
  assert.match(buildStep, /--summary-file "\$EVIDENCE_DIR\/build-summary\.txt"/);
  assert.match(buildStep, /exit "\$oci_rc"/);
  assert.match(buildStep, /exit "\$runtime_rc"/);
  assert.doesNotMatch(buildStep, /set -x/);
  assert.doesNotMatch(buildStep, /cat\s+"?\$RUNNER_TEMP\/broker-(?:oci|runtime)-build-private\.log/);
  assert.match(buildStep, /--duration-seconds "\$oci_duration" 2>\/dev\/null/);
  assert.match(buildStep, /--duration-seconds "\$runtime_duration" 2>\/dev\/null/);
  assert.doesNotMatch(buildStep, /> \/dev\/null 2>&1/);
  assert.match(classifier, /def format_console_summary\(/);
  assert.match(classifier, /console = format_console_summary\(result, args\.prefix\)[\s\S]*?args\.output\.write_text[\s\S]*?print\(console, flush=True\)/);
  assert.match(classifier, /diagnostic_by_code/);
  assert.match(classifier, /rawLogIncluded/);
  assert.match(classifier, /MAX_LOG_BYTES = 64 \* 1024/);
  assert.match(classifier, /safeExcerpt/);
  assert.match(caller, /python3 test\/test_container_oci\.py/);
  assert.match(reusable, /path: \$\{\{ runner\.temp \}\}\/api-promotion-broker-evidence/);
  assert.doesNotMatch(reusable, /path:.*broker-(?:oci|runtime)-build-private\.log/);
});

test('production boundary remains absent and the broker stays fail-closed', async () => {
  const workflow = await read('.github/workflows/api-promotion-broker-container-validation.yml');
  const caller = await read('.github/workflows/api-promotion-broker-validation.yml');
  const pkg = JSON.parse(await read('security/api-promotion-broker/package.json'));
  assert.match(caller, /node-version:\s*\['24\.24\.0',\s*'26\.15\.0'\]/);
  assert.match(pkg.engines.node, />=24 <25 \|\| >=26 <27/);
  assert.match(workflow, /on:[\s\S]*workflow_call/);
  assert.match(workflow, /permissions:\s*\n\s+contents:\s+read/);
  assert.match(workflow, /broker_runtime_start_failed/);
  assert.match(workflow, /if: success\(\) && steps\.identity\.outcome == 'success' && steps\.runtime-smoke\.outcome == 'success' && steps\.scan\.outcome == 'success' && steps\.sbom\.outcome == 'success'/);
  assert.doesNotMatch(workflow, /id-token:\s*write|azure\/login|docker\/login|secrets\.|--push|publish|deploy|runtime pins verified/i);
});
