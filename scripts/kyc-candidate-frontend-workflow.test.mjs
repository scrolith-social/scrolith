import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { summarizeTrivyReport } from './kyc-candidate-trivy-report.mjs';

const workflow = readFileSync(new URL('../.github/workflows/kyc-candidate-frontend-image.yml', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const ciSecretsWorkflow = readFileSync(new URL('../.github/workflows/ci-secrets.yml', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const buildStart = ciSecretsWorkflow.indexOf('  build:\n');
const deployStart = ciSecretsWorkflow.indexOf('  deploy:\n');
assert.ok(buildStart !== -1 && deployStart > buildStart, 'secret-hardening workflow must retain separate build and deploy jobs');
const prBuildJob = ciSecretsWorkflow.slice(buildStart, deployStart);

test('candidate image workflow is manual, main-only, protected, and uses read-only OIDC permissions', () => {
  assert.match(workflow, /^on:\n  workflow_dispatch:\s*$/m);
  assert.doesNotMatch(workflow, /^  (pull_request|push):/m);
  assert.match(workflow, /if: github\.repository == 'scrolith-social\/scrolith' && github\.ref == 'refs\/heads\/main'/);
  assert.match(workflow, /environment:\n\s+name: kyc-candidate-image/);
  assert.match(workflow, /permissions:\n  contents: read\n  id-token: write/);
  assert.doesNotMatch(workflow, /\$\{\{\s*secrets\./);
  assert.doesNotMatch(workflow, /scrolithprodsea2026|acrscrolithstaging8098/);
});

test('workflow checks out the exact PR #179 source and its pinned frontend gitlink', () => {
  assert.match(workflow, /SOURCE_ROOT_SHA: e97a565914263981dc838ca33462a8165399090f/);
  assert.match(workflow, /SOURCE_FRONTEND_SHA: 48d807666e4d59477e931c5452dd6f80a8f9740f/);
  assert.match(workflow, /ref: e97a565914263981dc838ca33462a8165399090f/);
  assert.match(workflow, /gitlink="\$\(git ls-tree/);
  assert.match(workflow, /git submodule update --init --depth 1 geezle/);
  assert.match(workflow, /actual_frontend="\$\(git -C geezle rev-parse HEAD\)"/);
  assert.match(workflow, /persist-credentials: false/);
});

test('workflow checks out its own pinned report helper separately from candidate source', () => {
  const checkout = workflow.match(/- name: Check out workflow tools for scan report redaction([\s\S]*?)(?=\n      - name:)/)?.[1];
  assert.ok(checkout, 'workflow-tool checkout step must exist');
  assert.match(checkout, /ref: \$\{\{ github\.sha \}\}/);
  assert.match(checkout, /path: workflow-tools/);
  assert.match(checkout, /submodules: false/);
  assert.match(checkout, /persist-credentials: false/);
  assert.match(workflow, /path: source/);
  assert.doesNotMatch(workflow, /\$GITHUB_WORKSPACE\/scripts\/kyc-candidate-trivy-report\.mjs/);
  assert.equal((workflow.match(/\$GITHUB_WORKSPACE\/workflow-tools\/scripts\/kyc-candidate-trivy-report\.mjs/g) ?? []).length, 3);
});

test('candidate build and manifest verification share one unique, pin-derived tag', () => {
  assert.match(workflow, /REGISTRY: scrolithkyccand20261126\.azurecr\.io/);
  assert.match(workflow, /IMAGE_REPOSITORY: scrolith\/kyc-frontend-candidate/);
  assert.match(workflow, /source_short="\$\{SOURCE_ROOT_SHA:0:8\}"/);
  assert.match(workflow, /kyc-\$\{GITHUB_RUN_ID\}-\$\{GITHUB_RUN_ATTEMPT\}-\$\{source_short\}/);
  assert.match(workflow, /context: \.\/source/);
  assert.match(workflow, /file: \.\/source\/deploy\/docker\/frontend\.Dockerfile/);
  assert.match(workflow, /platforms: linux\/amd64/);
  assert.match(workflow, /no-cache: true/);
  assert.match(workflow, /id: source/);
  assert.match(workflow, /printf 'image_tag=%s\\n' "\$image_tag" >> "\$GITHUB_OUTPUT"/);
  assert.match(workflow, /tags: \$\{\{ steps\.source\.outputs\.image_tag \}\}/);
  assert.match(workflow, /IMAGE_TAG: \$\{\{ steps\.source\.outputs\.image_tag \}\}/);
  assert.doesNotMatch(workflow, /a54e57f7|8d3db0a5/);
  assert.match(workflow, /test "\$registry_digest" = "\$BUILD_DIGEST"/);
  assert.match(workflow, /image_ref="\$REGISTRY\/\$IMAGE_REPOSITORY@\$registry_digest"/);
});

test('vulnerability, image and Dockerfile misconfiguration, and source-secret scans are unsuppressed', () => {
  assert.match(workflow, /trivy --cache-dir "\$TRIVY_CACHE_DIR" image/);
  assert.match(workflow, /--scanners vuln,misconfig,secret/);
  assert.match(workflow, /--image-config-scanners misconfig,secret/);
  assert.match(workflow, /trivy --cache-dir "\$TRIVY_CACHE_DIR" config/);
  assert.match(workflow, /trivy --cache-dir "\$TRIVY_CACHE_DIR" fs/);
  assert.match(workflow, /--scanners secret/);
  assert.match(workflow, /--skip-dirs \.git/);
  assert.match(workflow, /--ignorefile \/dev\/null/);
  assert.match(workflow, /--severity UNKNOWN,LOW,MEDIUM,HIGH,CRITICAL/);
  assert.match(workflow, /--exit-code 1/);
  assert.match(workflow, /trivy --cache-dir "\$TRIVY_CACHE_DIR" image --download-db-only/);
  assert.match(workflow, /Enforce all scan results/);
  assert.match(workflow, /IMAGE_SCAN_EXIT/);
  assert.match(workflow, /SOURCE_SECRET_SCAN_EXIT/);
});

test('secret-bearing raw scan reports stay private and artifacts contain redacted summaries only', () => {
  assert.match(workflow, /private_scan_dir="\$\(mktemp -d "\$RUNNER_TEMP\/kyc-candidate-private-scan\./);
  assert.match(workflow, /chmod 700 "\$private_scan_dir"/);
  assert.match(workflow, /\.raw\.json/);
  assert.match(workflow, /kyc-candidate-trivy-report\.mjs/);
  assert.match(workflow, /rm -f -- "\$PRIVATE_SCAN_DIR\/image-scan\.raw\.json"/);
  assert.match(workflow, /path: \$\{\{ runner\.temp \}\}\/kyc-candidate-evidence\//);
  assert.match(workflow, /PRIVATE_SCAN_DIR.*kyc-candidate-private-scan/);
});

test('each scan fails closed on redaction errors and deletes raw files only after success', () => {
  const scanSteps = [
    { name: 'Scan the verified immutable image without suppressions', raw: 'image-scan.raw.json', log: 'image-scan.log', redaction: 'image-scan-redaction.log', summary: 'image-scan-redacted.json', evidence: 'image-scan-redacted.json' },
    { name: 'Scan the pinned frontend Dockerfile for misconfiguration', raw: 'dockerfile-config.raw.json', log: 'dockerfile-config.log', redaction: 'dockerfile-config-redaction.log', summary: 'dockerfile-config-scan-redacted.json', evidence: 'dockerfile-config-scan-redacted.json' },
    { name: 'Scan the exact pinned source for secrets', raw: 'source-secrets.raw.json', log: 'source-secrets.log', redaction: 'source-secrets-redaction.log', summary: 'source-secret-scan-redacted.json', evidence: 'source-secret-scan-redacted.json' }
  ];

  for (const { name, raw, log, redaction, summary, evidence } of scanSteps) {
    const start = workflow.indexOf(`      - name: ${name}\n`);
    assert.notEqual(start, -1, `${name} step must exist`);
    const end = workflow.indexOf('\n      - name:', start + 1);
    const step = workflow.slice(start, end === -1 ? workflow.length : end);
    const redactAt = step.indexOf('if node "$GITHUB_WORKSPACE/workflow-tools/scripts/kyc-candidate-trivy-report.mjs"');
    const removeAt = step.indexOf(`rm -f -- "$PRIVATE_SCAN_DIR/${raw}" "$PRIVATE_SCAN_DIR/${log}" "$PRIVATE_SCAN_DIR/${redaction}"`);
    assert.notEqual(redactAt, -1, `${name} must call the workflow-commit helper`);
    assert.notEqual(removeAt, -1, `${name} must clean private files after redaction`);
    const redactionElseAt = step.indexOf('\n            else\n', redactAt);
    assert.ok(removeAt > redactAt && redactionElseAt > removeAt, `${name} must remove raw files only in the successful redaction branch`);
    const redactionBlock = step.slice(redactAt, redactionElseAt);
    assert.match(redactionBlock, new RegExp(`"\\$PRIVATE_SCAN_DIR/${summary}"`));
    assert.match(redactionBlock, new RegExp(`mv -- "\\$PRIVATE_SCAN_DIR/${summary}" "\\$EVIDENCE_DIR/${evidence}"`));
    assert.match(redactionBlock, /redaction\.log/);
    assert.doesNotMatch(step.slice(0, redactAt), new RegExp(`rm -f -- "\\$PRIVATE_SCAN_DIR/${raw}"`));

    const failureEnd = step.indexOf('\n            fi\n', redactionElseAt);
    const redactionFailure = step.slice(redactionElseAt, failureEnd);
    assert.match(redactionFailure, /KYC_SCAN_PRIVATE_FILES_RETAINED=true/);
    assert.match(redactionFailure, /exit 1/);

    const noReportAt = step.indexOf('\n          else\n', failureEnd);
    const noReportBranch = step.slice(noReportAt);
    assert.match(noReportBranch, /KYC_SCAN_PRIVATE_FILES_RETAINED=true/);
    assert.match(noReportBranch, /exit 1/);
  }

  const cleanupStart = workflow.indexOf('      - name: Remove temporary registry login\n');
  const cleanup = workflow.slice(cleanupStart);
  const retainGuardAt = cleanup.indexOf('if [[ "${KYC_SCAN_PRIVATE_FILES_RETAINED:-false}" != "true" ]]; then');
  const cleanupFilesAt = cleanup.indexOf('rm -f -- "$PRIVATE_SCAN_DIR"/*', retainGuardAt);
  const retainElseAt = cleanup.indexOf('\n            else\n', cleanupFilesAt);
  assert.ok(retainGuardAt !== -1 && cleanupFilesAt > retainGuardAt && retainElseAt > cleanupFilesAt);
  assert.match(cleanup.slice(retainElseAt), /remain private on the ephemeral runner/);
});

test('candidate contract tests run in PR-safe CI without weakening PR #184 protections', () => {
  assert.match(ciSecretsWorkflow, /permissions:\n  contents: read/);
  assert.match(ciSecretsWorkflow, /persist-credentials: false/);
  assert.match(ciSecretsWorkflow, /node --test scripts\/ci-secrets-workflow-policy\.test\.mjs[\s\S]*scripts\/kyc-candidate-frontend-workflow\.test\.mjs/);
  assert.doesNotMatch(ciSecretsWorkflow, /id-token:\s*write/);
  assert.doesNotMatch(prBuildJob, /\$\{\{\s*(secrets|vars)\./);
  assert.match(ciSecretsWorkflow, /environment:\n\s+name: production/);
});

test('scan report summary retains useful findings while removing secret matches and code', () => {
  const sentinel = 'synthetic-secret-value-must-never-appear';
  const input = Buffer.from(JSON.stringify({
    SchemaVersion: 2,
    ArtifactName: 'candidate@sha256:abc',
    ArtifactType: 'container_image',
    Results: [{
      Target: 'candidate',
      Type: 'alpine',
      Vulnerabilities: [{
        VulnerabilityID: 'CVE-2099-0001', PkgName: 'example', InstalledVersion: '1.0',
        FixedVersion: '1.1', Severity: 'HIGH', Title: 'Synthetic advisory', PrimaryURL: 'https://example.invalid'
      }],
      Misconfigurations: [{ ID: 'AVD-DS-0001', Type: 'Dockerfile', Title: 'Use non-root', Severity: 'HIGH', Resolution: 'Set USER' }],
      Secrets: [{
        RuleID: 'generic-secret', Category: 'Synthetic', Severity: 'HIGH', Title: 'Synthetic secret',
        StartLine: 7, EndLine: 7, Match: sentinel, Code: { Lines: [{ Content: sentinel }] }
      }]
    }]
  }));
  const summary = summarizeTrivyReport(JSON.parse(input.toString('utf8')), input);
  const serialized = JSON.stringify(summary);
  assert.equal(summary.findingCounts.vulnerabilities, 1);
  assert.equal(summary.findingCounts.misconfigurations, 1);
  assert.equal(summary.findingCounts.secrets, 1);
  assert.equal(summary.results[0].Vulnerabilities[0].VulnerabilityID, 'CVE-2099-0001');
  assert.equal(summary.results[0].Secrets[0].Match, '[REDACTED]');
  assert.equal(summary.results[0].Secrets[0].Code, '[REDACTED]');
  assert.equal(serialized.includes(sentinel), false);
  assert.match(summary.sourceReportSha256, /^[a-f0-9]{64}$/);
  assert.throws(() => summarizeTrivyReport({}, Buffer.from('{}')), /no Results array/);
});
