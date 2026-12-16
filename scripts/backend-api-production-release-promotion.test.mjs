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
const identityRunbook = readFileSync(
  fileURLToPath(new URL('../docs/PRODUCTION_API_RELEASE_IDENTITIES.md', import.meta.url)),
  'utf8',
);
const identityTemplate = readFileSync(
  fileURLToPath(new URL('../infra/production-api-release-identities.bicep', import.meta.url)),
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
  assert.match(validation, /Install the pinned Bicep CLI[\s\S]*az bicep install --version v0\.49\.2/);
  assert.match(validation, /Compile production identity template without Azure credentials[\s\S]*az bicep build --file infra\/production-api-release-identities\.bicep/);
  assert.match(workflow.slice(0, workflow.indexOf('workflow_dispatch:')), /infra\/production-api-release-identities\.bicep/);
  assert.match(workflow.slice(0, workflow.indexOf('workflow_dispatch:')), /docs\/PRODUCTION_API_RELEASE_IDENTITIES\.md/);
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

test('verified publisher pins and protected deployment gates preserve fail-closed deployer pins', () => {
  for (const pin of [
    'EXPECTED_API_PUBLISHER_CLIENT_ID: 18aac7ff-1d9d-438a-bb3d-69f65309b7c7',
    'EXPECTED_API_PUBLISHER_OBJECT_ID: e4a91cc1-ef8e-4e8f-8872-362bd2b032a6',
    'EXPECTED_API_WRITER_CONDITION_SHA256: 6f7d627348c6a615cf00184d1ca5c6373bcaa3889baf99bad21e2e4f917973ce',
    'EXPECTED_API_DEPLOYER_CLIENT_ID: UNVERIFIED',
    'EXPECTED_API_DEPLOYER_OBJECT_ID: UNVERIFIED',
    'EXPECTED_API_DEPLOYER_ROLE_DEFINITION_ID: UNVERIFIED',
  ]) assert.ok(workflow.includes(pin), `missing fail-closed pin: ${pin}`);
  assert.match(identityRunbook, /\| Client ID \| `18aac7ff-1d9d-438a-bb3d-69f65309b7c7` \|/);
  assert.match(identityRunbook, /\| Service-principal object ID \| `e4a91cc1-ef8e-4e8f-8872-362bd2b032a6` \|/);
  assert.ok(identityRunbook.includes('6f7d627348c6a615cf00184d1ca5c6373bcaa3889baf99bad21e2e4f917973ce'));
  const publisher = section('  publish-production-acr:', '  deploy-production-api:');
  const deployer = section('  deploy-production-api:');
  assert.match(publisher, /environment:\s*\n\s+name: production/);
  assert.match(deployer, /environment:\s*\n\s+name: production/);
  assert.match(publisher, /Fail closed before Azure login/);
  assert.match(deployer, /Fail closed before Azure login/);
  assert.doesNotMatch(workflow, /vars\.AZURE_CLIENT_ID|vars\.AZURE_TENANT_ID|vars\.AZURE_SUBSCRIPTION_ID/);
});

test('identity template proposes only the dedicated production publisher trust', () => {
  assert.match(identityTemplate, /name: 'id-scrolith-api-publisher-sea-prod'/);
  assert.match(identityTemplate, /var githubIssuer = 'https:\/\/token\.actions\.githubusercontent\.com'/);
  assert.match(identityTemplate, /audiences: \[githubAudience\]/);
  assert.equal((identityTemplate.match(/repo:scrolith-social@343295105\/scrolith@1154699949:environment:production/g) || []).length, 1);
  assert.match(identityTemplate, /resource apiPublisherFederatedCredential[\s\S]*parent: apiPublisherIdentity/);
  assert.doesNotMatch(identityTemplate, /apiDeployer|deployer|Microsoft\.App\/containerApps|resource \w+ 'Microsoft\.Authorization\/roleDefinitions@/);
  assert.doesNotMatch(identityTemplate, /inspector|kyc|scrolitha/i);
  assert.doesNotMatch(identityTemplate, /subject:.*\*/);
});

test('publisher permissions are registry-read plus repository-conditioned writer without delete or catalog access', () => {
  assert.match(identityTemplate, /name: 'scrolithprodsea2026'/);
  assert.match(identityTemplate, /var publisherRepository = 'scrolith-backend-runtime'/);
  assert.match(identityTemplate, /acrReaderRoleDefinitionGuid = 'acdd72a7-3385-48ef-bd42-f606fba81ae7'/);
  assert.match(identityTemplate, /acrRepositoryWriterRoleDefinitionGuid = '2a1e307c-b015-4ebd-883e-5b7698a07328'/);
  for (const action of [
    'Microsoft.ContainerRegistry/registries/repositories/content/read',
    'Microsoft.ContainerRegistry/registries/repositories/metadata/read',
    'Microsoft.ContainerRegistry/registries/repositories/content/write',
    'Microsoft.ContainerRegistry/registries/repositories/metadata/write',
  ]) assert.ok(identityTemplate.includes(action), `missing repository condition action ${action}`);
  assert.match(identityTemplate, /@Request\[Microsoft\.ContainerRegistry\/registries\/repositories:name\] StringEqualsIgnoreCase 'scrolith-backend-runtime'/);
  assert.match(identityTemplate, /conditionVersion: '2\.0'/);
  assert.doesNotMatch(identityTemplate, /repositories\/(?:content|metadata)\/delete|Catalog Lister|AcrPush|Container Registry Repository Contributor/);
  assert.match(identityTemplate, /scope: productionRegistry[\s\S]*roleDefinitionId: subscriptionResourceId\('Microsoft\.Authorization\/roleDefinitions', acrReaderRoleDefinitionGuid\)/);
  assert.match(identityTemplate, /scope: productionRegistry[\s\S]*roleDefinitionId: subscriptionResourceId\('Microsoft\.Authorization\/roleDefinitions', acrRepositoryWriterRoleDefinitionGuid\)[\s\S]*condition: publisherRepositoryCondition/);
  assert.match(identityTemplate, /resource apiPublisherRegistryReader[\s\S]*principalId: apiPublisherIdentity\.properties\.principalId/);
  assert.match(identityTemplate, /resource apiPublisherRepositoryWriter[\s\S]*principalId: apiPublisherIdentity\.properties\.principalId/);
});

test('legacy build-and-publish deployment remains fail-closed while the separate identity proposal is explicit', () => {
  assert.doesNotMatch(identityTemplate, /apiDeployer|deployer|Microsoft\.App\/containerApps|resource \w+ 'Microsoft\.Authorization\/roleDefinitions@/);
  assert.match(identityRunbook, /infra\/production-api-deployer\.bicep` proposes a dedicated/);
  assert.match(identityRunbook, /has not been applied/);
  assert.match(identityRunbook, /pins remain `UNVERIFIED`/);
  assert.match(identityRunbook, /PRODUCTION_API_DEPLOYER_CLIENT_ID/);
  assert.match(identityRunbook, /PRODUCTION_API_DB_PREFLIGHT_SHA256/);
  assert.match(identityRunbook, /Azure RBAC does not provide a property-level permission/);
  const deployer = section('  deploy-production-api:');
  const gate = deployer.indexOf('Fail closed before Azure login unless the deploy identity is pinned');
  const login = deployer.indexOf('Authenticate deployment identity through protected production OIDC');
  assert.ok(gate >= 0 && gate < login);
  assert.ok(deployer.includes('"$EXPECTED_API_DEPLOYER_CLIENT_ID" == UNVERIFIED'));
  assert.ok(deployer.includes('"$EXPECTED_API_DEPLOYER_OBJECT_ID" == UNVERIFIED'));
  assert.ok(deployer.includes('"$EXPECTED_API_DEPLOYER_ROLE_DEFINITION_ID" == UNVERIFIED'));
  assert.match(identityRunbook, /PRODUCTION_API_PUBLISHER_CLIENT_ID/);
  assert.doesNotMatch(identityRunbook, /az identity show[^\n]*id-scrolith-api-deployer|az identity federated-credential list[^\n]*id-scrolith-api-deployer/);
  for (const pin of [
    'EXPECTED_API_PUBLISHER_CLIENT_ID',
    'EXPECTED_API_PUBLISHER_OBJECT_ID',
    'EXPECTED_API_WRITER_CONDITION_SHA256',
    'EXPECTED_API_DEPLOYER_CLIENT_ID',
    'EXPECTED_API_DEPLOYER_OBJECT_ID',
    'EXPECTED_API_DEPLOYER_ROLE_DEFINITION_ID',
  ]) assert.ok(identityRunbook.includes(`\`${pin}\``), `runbook omits fail-closed pin ${pin}`);
});
