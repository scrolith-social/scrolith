import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const workflow = readFileSync(new URL('../.github/workflows/scrolitha-core-image-build-scan.yml', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const runbook = readFileSync(new URL('../docs/SCROLITHA_CORE_CANDIDATE_IMAGE.md', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const expectedSource = 'b592a147814420b5a0ebc9055699bf5e389c2e18';
const expectedManifest = '500a1f067a9f782620b40bee6f7b0c89e17ae61f686b92c24933e4ca4b2b8b41';

function mustMatch(actual, expression, label = String(expression)) {
  assert.ok(expression.test(actual), `missing workflow contract: ${label}`);
}

function mustNotMatch(actual, expression, label = String(expression)) {
  assert.ok(!expression.test(actual), `unexpected workflow behavior: ${label}`);
}

test('workflow triggers only on a scoped main PR or manual dispatch and requires the full source SHA', () => {
  mustMatch(workflow, /^on:\n  pull_request:[\s\S]*?branches: \[main\][\s\S]*?workflow_dispatch:/m);
  mustMatch(workflow, /source_sha:[\s\S]*?required: true[\s\S]*?type: string/);
  mustMatch(workflow, new RegExp(`APPROVED_SOURCE_SHA: ${expectedSource}`));
  mustMatch(workflow, /\[\[ "\$SOURCE_SHA" =~ \^\[0-9a-f\]\{40\}\$ \]\]/);
  mustMatch(workflow, /test "\$SOURCE_SHA" = "\$APPROVED_SOURCE_SHA"/);
  mustMatch(workflow, /test "\$\(git rev-parse HEAD\)" = "\$APPROVED_SOURCE_SHA"/);
  mustMatch(workflow, /github\.ref == 'refs\/heads\/main'/);
  mustMatch(workflow, /if \[\[ "\$GITHUB_EVENT_NAME" == workflow_dispatch \]\]; then[\s\S]*?test "\$GITHUB_REF" = refs\/heads\/main/);
});

test('build is read-only, candidate-only and cannot authenticate or publish', () => {
  mustMatch(workflow, /^permissions:\n  contents: read\n/m);
  mustMatch(workflow, /build-and-scan:[\s\S]*?permissions:\n      contents: read/);
  mustNotMatch(workflow, /id-token:\s*write|azure\/login@|docker login|az acr|acr login|--push|publish-candidate|secrets\./i);
  mustMatch(workflow, /persist-credentials: false/);
  mustMatch(runbook, /no OIDC permission, Azure login, registry credentials, image push/);
  mustMatch(runbook, /LegacyRegistryPermissions/);
});

test('build uses pinned Core Git context, Qwen manifest, OCI output, provenance, and SBOM', () => {
  mustMatch(workflow, new RegExp(`APPROVED_QWEN_MANIFEST_SHA256: ${expectedManifest}`));
  mustMatch(workflow, /scrolith-social\/scrolith\.git#\$\{SOURCE_SHA\}:geezle-backend\/infra\/scrolitha-core/);
  mustMatch(workflow, /--platform linux\/amd64/);
  mustMatch(workflow, /--provenance=mode=max/);
  mustMatch(workflow, /--sbom=true/);
  mustMatch(workflow, /--output "type=oci,dest=\$\{OCI_ARCHIVE\}"/);
  mustNotMatch(workflow, /--load/);
  mustMatch(workflow, /scrolitha_core_oci_evidence\.py[\s\S]*?--metadata-file[\s\S]*?--source-sha/);
  mustMatch(workflow, /source\/deploy\/postgres\/extract-inspector-oci-layout\.py/);
  mustMatch(workflow, /runs-on: ubuntu-latest-8-cores/);
  mustMatch(workflow, /Initialize private evidence paths[\s\S]*?evidence_dir="\$RUNNER_TEMP\/scrolitha-core-evidence"[\s\S]*?\$GITHUB_ENV/);
  mustMatch(workflow, /mkdir -p "\$evidence_dir"[\s\S]*?chmod 700 "\$evidence_dir"[\s\S]*?\{[\s\S]*?\} >> "\$GITHUB_ENV"/);
  const buildJobHeader = workflow.split('  build-and-scan:\n')[1].split('    steps:\n')[0];
  mustNotMatch(buildJobHeader, /\$\{\{ runner\.temp \}\}/);
  mustMatch(workflow, /required=\$\(\(80 \* 1024 \* 1024 \* 1024\)\)/);
  mustMatch(workflow, /docker buildx version/);
});

test('fresh pinned Trivy scans the exact OCI artifact without suppression and fails on any severity', () => {
  mustMatch(workflow, /TRIVY_VERSION: 0\.77\.0/);
  mustMatch(workflow, /TRIVY_CHECKSUMS_SHA256: [0-9a-f]{64}/);
  mustMatch(workflow, /--download-db-only/);
  mustMatch(workflow, /--input "\$OCI_LAYOUT"/);
  mustMatch(workflow, /--scanners vuln,secret/);
  mustMatch(workflow, /--severity UNKNOWN,LOW,MEDIUM,HIGH,CRITICAL/);
  mustMatch(workflow, /--exit-code 1/);
  mustMatch(workflow, /--ignorefile=/);
  mustMatch(workflow, /"\$trivy" config[\s\S]*?source\/geezle-backend\/infra\/scrolitha-core\/Dockerfile/);
  mustMatch(workflow, /Fail closed unless build, provenance, refreshed database, and every scan passed[\s\S]*?IMAGE_SCAN_RC[\s\S]*?DOCKERFILE_SCAN_RC/);
});

test('archive, digest, source provenance, embedded SBOM, and reports are retained for review', () => {
  mustMatch(workflow, /actions\/upload-artifact@[0-9a-f]{40}/);
  mustMatch(workflow, /scrolitha-core\.oci\.tar/);
  mustMatch(workflow, /image-identity\.json/);
  mustMatch(workflow, /build-provenance\.json/);
  mustMatch(workflow, /sbom\.spdx\.json/);
  mustMatch(workflow, /trivy-image\.json/);
  mustMatch(workflow, /trivy-dockerfile\.json/);
  mustMatch(workflow, /retention-days: 14/);
  mustMatch(workflow, /test -s "\$EVIDENCE_DIR\/build-provenance\.json"/);
  mustMatch(workflow, /Add bounded evidence summary[\s\S]*?python3 - <<'PY'[\s\S]*?scan-summary\.json/);
  mustMatch(runbook, /The runbook does not claim a scan pass unless both image and Dockerfile scans complete with zero findings/);
});

test('runbook keeps publication, cost alert, and candidate runtime setup blocked pending owner action', () => {
  mustMatch(runbook, /PR #177 remains open, draft, and unmerged/);
  mustMatch(runbook, /no dedicated `scrolitha-core-candidate` protected environment/);
  mustMatch(runbook, /no repository-scoped `Container Registry Repository Writer` assignment/);
  mustMatch(runbook, /not an approved `\$25` pilot alert/);
  mustMatch(runbook, /not a spending stop/);
  mustMatch(runbook, /No candidate workload has been started/);
  mustMatch(runbook, /first billable Azure resource is created or started/);
  mustMatch(runbook, /two hours/);
  mustMatch(runbook, /30 minutes/);
});
