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
  assert.match(reusable, /EVIDENCE_DIR:\s*\$\{\{\s*steps\.paths\.outputs\.evidence_dir\s*\}\}/);
  assert.doesNotMatch(reusable, /(?:EVIDENCE_DIR|OCI_ARCHIVE|OCI_LAYOUT|TRIVY_CACHE):\s*\$\{\{\s*runner\.temp/);
  assert.match(reusable, /uses:\s*actions\/checkout@11bd71901bbe5b1630ceea73d27597364c9af683[\s\S]*?ref:\s*\$\{\{\s*inputs\.source_sha\s*\}\}[\s\S]*?persist-credentials:\s*false[\s\S]*?submodules:\s*false/);
  assert.match(reusable, /git rev-parse HEAD/);
  assert.doesNotMatch(reusable, /id-token:\s*write|azure\/login|az\s+login|docker\/login|secrets\.|secrets:|publish|deploy|--push|--load/i);
  assert.match(caller, /working-directory:\s*security\/api-promotion-broker\s*\n\s*run:\s*python3 test\/test_container_oci\.py/);
  assert.match(caller, /permissions:\s*\n\s+contents:\s+read/);
});

test('container build pins the exact source, architecture, builder, OCI output, provenance, and SBOM', async () => {
  const workflow = await read('.github/workflows/api-promotion-broker-container-validation.yml');
  const dockerfile = await read('security/api-promotion-broker/Dockerfile');
  assert.match(workflow, /\^\[0-9a-f\]\{40\}\$/);
  assert.match(workflow, /\?ref=\$\{SOURCE_SHA\}&checksum=\$\{SOURCE_SHA\}&subdir=security\/api-promotion-broker/);
  assert.match(workflow, /--platform linux\/amd64/);
  assert.match(workflow, /--provenance=mode=max/);
  assert.match(workflow, /--sbom=true/);
  assert.match(workflow, /--output "type=oci,dest=\$OCI_ARCHIVE"/);
  assert.match(workflow, /--build-arg "VCS_REF=\$\{SOURCE_SHA\}"/);
  assert.match(workflow, /verify_container_oci\.py/);
  assert.match(dockerfile, /^USER node$/m);
  assert.match(dockerfile, /org\.opencontainers\.image\.revision/);
  assert.match(dockerfile, /da84d761a68a1237f1305159c7230fb84b9b8f9c1ad14b59be8042c853902a40/);
});

test('Trivy scans all severities without suppression files and only sanitized evidence is retained', async () => {
  const workflow = await read('.github/workflows/api-promotion-broker-container-validation.yml');
  const summarizer = await read('security/api-promotion-broker/scripts/summarize_trivy.py');
  const verifier = await read('security/api-promotion-broker/scripts/verify_container_oci.py');
  const failureClassifier = await read('security/api-promotion-broker/scripts/classify_trivy_failure.py');
  const sbomValidator = await read('security/api-promotion-broker/scripts/validate_cyclonedx.py');
  assert.match(workflow, /--input "\$OCI_LAYOUT" --platform linux\/amd64/);
  assert.match(workflow, /OCI_LAYOUT:\s*\$\{\{\s*steps\.paths\.outputs\.oci_layout\s*\}\}/);
  assert.match(workflow, /oci_layout="\$RUNNER_TEMP\/[^\"]+"/);
  assert.doesNotMatch(workflow, /--input "\$OCI_ARCHIVE"/);
  assert.ok(workflow.indexOf('verify_container_oci.py') < workflow.indexOf('Scan the verified OCI layout extracted from the exact archive'));
  assert.ok(workflow.indexOf('verify_container_oci.py') < workflow.indexOf('Generate CycloneDX SBOM from the verified OCI layout'));
  assert.match(workflow, /--config= --ignorefile= --secret-config=/);
  assert.match(workflow, /--scanners vuln,misconfig,secret/);
  assert.match(workflow, /--severity UNKNOWN,LOW,MEDIUM,HIGH,CRITICAL/);
  assert.match(workflow, /--download-db-only/);
  assert.match(workflow, /TRIVY_VERSION: 0\.77\.0/);
  assert.match(workflow, /TRIVY_CHECKSUMS_SHA256: 8bae635124385ea8e63dfbf5308ea30df8de6326a01be38368360b67de65977a/);
  assert.match(workflow, /trivy-db-metadata\.json/);
  assert.match(workflow, /scan_status=failed_no_report/);
  assert.match(workflow, /scan_tool_version=%s/);
  assert.match(workflow, /scan_duration_seconds=%s/);
  assert.match(workflow, /scan_report_present=%s/);
  assert.match(workflow, /sbom_tool_version=%s/);
  assert.match(workflow, /sbom_duration_seconds=%s/);
  assert.match(workflow, /sbom_report_present=%s/);
  assert.match(workflow, /sbom_validation_exit_code=%s/);
  assert.match(workflow, /sbom_validation_duration_seconds=%s/);
  assert.match(workflow, /classify_trivy_failure\.py/);
  assert.match(workflow, /scan_failure_class=%s/);
  assert.match(workflow, /sbom_failure_class=%s/);
  assert.match(workflow, /trivy-scan-diagnostic\.json/);
  assert.match(workflow, /trivy-sbom-diagnostic\.json/);
  assert.match(workflow, /validate_cyclonedx\.py[\s\S]*?\$SOURCE_SHA[\s\S]*?sbom-validation\.json/);
  assert.match(workflow, /sbom_status=validated/);
  assert.match(sbomValidator, /bomFormat/);
  assert.match(sbomValidator, /source != expected_source/);
  assert.match(sbomValidator, /componentCount/);
  assert.match(failureClassifier, /unclassified_scanner_failure/);
  assert.match(failureClassifier, /MAX_LOG_BYTES = 64 \* 1024/);
  assert.match(failureClassifier, /oci_archive_input_not_layout_directory/);
  assert.match(failureClassifier, /No allowlisted Trivy error signature matched/);
  assert.doesNotMatch(workflow, /cat\s+"?\$RUNNER_TEMP\/trivy-scan-private\.log|cat\s+"?\$RUNNER_TEMP\/trivy-sbom-private\.log/);
  assert.match(workflow, /"\$\{failure_type:-unclassified\}"/);
  assert.doesNotMatch(workflow, /\\\$\{failure_type:-unclassified\}/);
  assert.match(workflow, /summarize_trivy\.py/);
  assert.match(workflow, /"\$SOURCE_SHA" "\$TRIVY_VERSION" "\$scan_rc" "\$EVIDENCE_DIR\/image-identity\.json"/);
  assert.match(summarizer, /"ociIndexDigest": identity\["ociIndexDigest"\]/);
  assert.match(workflow, /path: \$\{\{ runner\.temp \}\}\/api-promotion-broker-evidence/);
  assert.match(workflow, /RUNNER_TEMP\/trivy-raw\.json/);
  assert.match(workflow, /RUNNER_TEMP\/trivy-scan-private\.log/);
  assert.match(workflow, /RUNNER_TEMP\/broker-build-private\.log/);
  assert.match(workflow, /retention-days: 14/);
  assert.match(workflow, /failure_class=buildx_nonzero_exit/);
  assert.match(workflow, /identity_failure_class=%s/);
  assert.match(verifier, /OCI verification failed: \{safe_failure_code\(error\)\}/);
  assert.doesNotMatch(summarizer, /"Match"|get\("Code"\)|matchContent/);
});

test('OCI artifact upload is gated by successful build, provenance validation, and no-finding scan', async () => {
  const workflow = await read('.github/workflows/api-promotion-broker-container-validation.yml');
  assert.match(workflow, /if:\s*success\(\)\s*&&\s*steps\.scan\.outcome\s*==\s*'success'/);
  assert.match(workflow, /trivy-summary\.json/);
  assert.match(workflow, /image-identity\.json/);
  assert.match(workflow, /name: api-promotion-broker-oci-/);
});

test('image remains fail-closed until runtime pins are verified and offline coverage stays in CI', async () => {
  const workflow = await read('.github/workflows/api-promotion-broker-validation.yml');
  const packageTest = await read('security/api-promotion-broker/test/container-package.test.mjs');
  const runtimeTest = await read('security/api-promotion-broker/test/runtime-composition.test.mjs');
  assert.match(workflow, /node-version:\s*\['24\.24\.0',\s*'26\.15\.0'\]/);
  assert.match(packageTest, /records its source revision/);
  assert.match(runtimeTest, /startup with source pins unresolved fails before client construction or secret reads/);
  assert.match(workflow, /container-validation:[\s\S]*?needs:\s*offline-validation/);
});
