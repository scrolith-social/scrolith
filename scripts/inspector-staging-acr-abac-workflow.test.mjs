import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

const workflow = await readFile(
  new URL('../.github/workflows/inspector-staging-acr-abac-rehearsal.yml', import.meta.url),
  'utf8',
);
const ciWorkflow = await readFile(new URL('../.github/workflows/ci-secrets.yml', import.meta.url), 'utf8');

test('staging rehearsal is manually dispatched from main only in the protected staging environment', () => {
  assert.match(workflow, /^on:\r?\n  workflow_dispatch:\r?\n/m);
  assert.doesNotMatch(workflow, /^  (?:push|pull_request|schedule):/m);
  assert.match(workflow, /if: github\.event_name == 'workflow_dispatch' && github\.ref == 'refs\/heads\/main'/);
  assert.match(workflow, /environment:\r?\n      name: inspector-staging/);
  assert.match(workflow, /cancel-in-progress: false/);
  assert.match(workflow, /timeout-minutes: 25/);
  assert.match(workflow, /permissions:\r?\n  contents: read/);
  assert.match(workflow, /permissions:\r?\n      contents: read\r?\n      id-token: write/);
});

test('staging subscription, tenant, registry, resource ID, and repositories are source-pinned', () => {
  assert.match(workflow, /EXPECTED_STAGING_TENANT_ID: 3d2dc6a0-4ad4-4fa4-8c11-7a26b6bc99e5/);
  assert.match(workflow, /EXPECTED_STAGING_SUBSCRIPTION_ID: d256e51d-950a-4141-9209-462302844a14/);
  assert.match(workflow, /EXPECTED_STAGING_REGISTRY: scrolithinspstg20261129\.azurecr\.io/);
  assert.match(workflow, /EXPECTED_STAGING_RESOURCE_GROUP: rg-scrolith-inspector-staging-20261129/);
  assert.match(workflow, /EXPECTED_STAGING_REGISTRY_ID: \/subscriptions\/d256e51d-950a-4141-9209-462302844a14\/resourceGroups\/rg-scrolith-inspector-staging-20261129\/providers\/Microsoft\.ContainerRegistry\/registries\/scrolithinspstg20261129/);
  assert.match(workflow, /ALLOWED_REPOSITORY: scrolith-tools\/inspector-auth-rehearsal/);
  assert.match(workflow, /DENIED_REPOSITORY: scrolith-tools\/inspector-auth-denied/);
  assert.doesNotMatch(workflow, /inputs\.(?:registry|tenant|subscription|repository)|github\.event\.inputs\.(?:registry|tenant|subscription|repository)/i);
  assert.doesNotMatch(workflow, /acrscrolithstaging8098|scrolithprodsea2026|scrolithkyccand|ollama/i);
});

test('Azure login requires the verified staging client pin and dedicated environment identifiers', () => {
  assert.match(workflow, /EXPECTED_STAGING_CLIENT_ID: 70e83181-e856-4948-a5d3-255c75e79046/);
  assert.match(workflow, /vars\.INSPECTOR_STAGING_AZURE_CLIENT_ID/);
  assert.match(workflow, /vars\.INSPECTOR_STAGING_AZURE_TENANT_ID/);
  assert.match(workflow, /vars\.INSPECTOR_STAGING_AZURE_SUBSCRIPTION_ID/);
  assert.doesNotMatch(workflow, /vars\.AZURE_CLIENT_ID|vars\.AZURE_TENANT_ID|vars\.AZURE_SUBSCRIPTION_ID/);
  assert.doesNotMatch(workflow, /secrets\./);
  assert.ok(
    workflow.indexOf('Verify pinned staging OIDC identifiers before login')
      < workflow.indexOf('Authenticate to the isolated staging subscription with GitHub OIDC'),
    'identity gate must run before azure/login',
  );
  assert.match(workflow, /"\$EXPECTED_STAGING_CLIENT_ID" == "UNVERIFIED"/);
  assert.match(workflow, /"\$INSPECTOR_STAGING_AZURE_CLIENT_ID" != "\$EXPECTED_STAGING_CLIENT_ID"/);
  assert.match(workflow, /"\$INSPECTOR_STAGING_AZURE_TENANT_ID" != "\$EXPECTED_STAGING_TENANT_ID"/);
  assert.match(workflow, /"\$INSPECTOR_STAGING_AZURE_SUBSCRIPTION_ID" != "\$EXPECTED_STAGING_SUBSCRIPTION_ID"/);
  assert.match(workflow, /Staging OIDC identifiers do not match independent source pins; Azure login blocked/);
  assert.match(workflow, /uses: azure\/login@a457da9ea143d694b1b9c7c869ebb04ebe844ef5 # v2\.3\.0/);
  assert.match(workflow, /uses: actions\/checkout@11bd71901bbe5b1630ceea73d27597364c9af683 # v4\.2\.2/);
  assert.match(workflow, /uses: actions\/setup-node@49933ea5288caeca8642d1e84afbd3f7d6820020 # v4\.4\.0/);
});

test('only a tiny scratch image is built from the generated temporary context', () => {
  assert.match(workflow, /FROM scratch[\s\S]*COPY payload\.txt \/payload\.txt/);
  assert.match(workflow, /Synthetic ACR auth rehearsal image\. No application data\./);
  assert.match(workflow, /docker buildx build --platform linux\/amd64 --no-cache --load[\s\S]*"\$image_dir"/);
  assert.doesNotMatch(workflow, /geezle-backend|deploy\/postgres|production-inspector-release\.yml/);
});

test('direct OAuth helper uses file-backed credentials, redacted diagnostics, and cleanup', () => {
  assert.match(workflow, /set \+x/);
  assert.match(workflow, /umask 077/);
  assert.match(workflow, /az account get-access-token[\s\S]*--resource "\$ACR_AAD_RESOURCE"[\s\S]*> "\$token_file" 2>\/dev\/null/);
  assert.match(workflow, /REGISTRY_HOST="\$EXPECTED_STAGING_REGISTRY"[\s\S]*node scripts\/production-inspector-acr-auth\.mjs/);
  assert.doesNotMatch(workflow, /az acr login|--expose-token|set -x|GITHUB_OUTPUT.*(?:token|refresh)/i);
  assert.match(workflow, /Remove local credentials and runner files\r?\n        if: always\(\)/);
  assert.match(workflow, /az logout[\s\S]*az account clear[\s\S]*rm -rf -- "\$run_dir" "\$azure_dir"/);
  assert.doesNotMatch(workflow, /upload-artifact|actions\/cache/);
});

test('allowed push/read and out-of-scope write/delete denial checks are mandatory', () => {
  assert.match(workflow, /skopeo copy --all --dest-authfile/);
  assert.match(workflow, /skopeo inspect --raw --authfile/);
  assert.match(workflow, /served_digest.*pushed_digest/);
  assert.match(workflow, /Verify write access to another repository is denied/);
  assert.match(workflow, /\$DENIED_REPOSITORY/);
  assert.match(workflow, /Verify delete access is denied/);
  assert.match(workflow, /skopeo delete --authfile/);
  assert.match(workflow, /insufficient\[_ -\]scope/);
  assert.doesNotMatch(workflow, /Container Registry Repository Contributor|AcrDelete|AcrPush|Catalog Lister/);
});

test('the repository CI policy job runs this workflow contract test', () => {
  assert.match(ciWorkflow, /scripts\/inspector-staging-acr-abac-workflow\.test\.mjs/);
});
