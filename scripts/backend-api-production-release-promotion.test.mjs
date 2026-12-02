import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const workflow = readFileSync(
  fileURLToPath(new URL('../.github/workflows/backend-api-production-release.yml', import.meta.url)),
  'utf8',
);
const runbook = readFileSync(
  fileURLToPath(new URL('../docs/BACKEND_API_PRODUCTION_RELEASE.md', import.meta.url)),
  'utf8',
);

function section(start, end) {
  const from = workflow.indexOf(start);
  assert.notEqual(from, -1, `missing workflow section: ${start}`);
  if (!end) return workflow.slice(from);
  const to = workflow.indexOf(end, from + start.length);
  assert.notEqual(to, -1, `missing workflow section: ${end}`);
  return workflow.slice(from, to);
}

test('main PR contract job is read-only and has no cloud identity or secrets', () => {
  const validation = section('  validate-main-workflow:', '  build-and-scan:');
  assert.match(validation, /if: \$\{\{ github\.event_name == 'pull_request' \}\}/);
  assert.match(validation, /permissions:\s*\n\s+contents: read/);
  assert.match(validation, /persist-credentials: false/);
  assert.match(validation, /ref: backend\/main[\s\S]*path: backend-source/);
  assert.match(validation, /BACKEND_SOURCE_DIR: \$\{\{ github\.workspace \}\}\/backend-source/);
  assert.match(validation, /backend-api-production-release-workflow\.test\.mjs/);
  assert.match(validation, /backend-api-production-release-promotion\.test\.mjs/);
  assert.match(validation, /test_backend_api_oci_metadata\.py/);
  assert.doesNotMatch(validation, /id-token:\s*write|azure\/login@|secrets\./);
  const build = section('  build-and-scan:', '  publish-production-acr:');
  assert.match(build, /if: \$\{\{ github\.event_name == 'workflow_dispatch' \}\}/);
});

test('release source selection requires manual dispatch from protected main and an exact backend/main ancestor', () => {
  assert.match(workflow, /workflow_dispatch:[\s\S]*?source_sha:[\s\S]*?required: true[\s\S]*?type: string/);
  assert.match(workflow, /publish_to_production_acr:[\s\S]*?default: false/);
  assert.match(workflow, /deploy_to_production_api:[\s\S]*?default: false/);
  const source = section('      - name: Verify selected source is a full commit merged into backend/main', '      - name: Check release workflow contract against the selected backend source');
  assert.ok(source.includes('test "$GITHUB_EVENT_NAME" = workflow_dispatch'));
  assert.ok(source.includes('test "$GITHUB_REF" = refs/heads/main'));
  assert.ok(source.includes('[[ "$SOURCE_SHA" =~ ^[0-9a-f]{40}$ ]]'));
  assert.ok(source.includes('test "$actual_sha" = "$SOURCE_SHA"'));
  assert.ok(source.includes("git fetch --no-tags origin '+refs/heads/backend/main:refs/remotes/origin/backend/main'"));
  assert.ok(source.includes('git merge-base --is-ancestor "$SOURCE_SHA" refs/remotes/origin/backend/main'));
  assert.match(runbook, /manual dispatch[\s\S]*full commit SHA[\s\S]*already merged into `backend\/main`/i);
});

test('production publisher and deployer retain protected approvals and fail-closed identity pins', () => {
  for (const pin of [
    'EXPECTED_API_PUBLISHER_CLIENT_ID: UNVERIFIED',
    'EXPECTED_API_PUBLISHER_OBJECT_ID: UNVERIFIED',
    'EXPECTED_API_WRITER_CONDITION_SHA256: UNVERIFIED',
    'EXPECTED_API_DEPLOYER_CLIENT_ID: UNVERIFIED',
    'EXPECTED_API_DEPLOYER_OBJECT_ID: UNVERIFIED',
    'EXPECTED_API_DEPLOYER_ROLE_DEFINITION_ID: UNVERIFIED',
  ]) assert.ok(workflow.includes(pin), `missing fail-closed pin: ${pin}`);
  const publisher = section('  publish-production-acr:', '  deploy-production-api:');
  const deployer = section('  deploy-production-api:');
  assert.match(publisher, /environment:\s*\n\s+name: production/);
  assert.match(deployer, /environment:\s*\n\s+name: production/);
  assert.match(publisher, /Fail closed before Azure login/);
  assert.match(deployer, /Fail closed before Azure login/);
  assert.doesNotMatch(workflow, /vars\.AZURE_CLIENT_ID|vars\.AZURE_TENANT_ID|vars\.AZURE_SUBSCRIPTION_ID/);
});
