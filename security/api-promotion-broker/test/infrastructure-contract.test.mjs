import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
import test from 'node:test';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
const read = (relative) => readFile(resolve(root, relative), 'utf8');

test('broker resource template remains explicitly closed and creates no ungated resources', async () => {
  const source = await read('infra/api-promotion-broker.bicep');
  assert.match(source, /@allowed\(\[\s*'UNVERIFIED'\s*\]\)\s*@description[\s\S]*?param deploymentGate string = 'UNVERIFIED'/);
  assert.match(source, /var deploymentGateOpen = deploymentGate == 'AUTHORIZED'/);
  assert.match(source, /var deployEnabled = deploymentGateOpen &&/);
  for (const line of source.split(/\r?\n/).filter((line) => /^\s*(resource|module)\s+/.test(line))) {
    assert.match(line, /= if \(deployEnabled\) \{\s*$/, `resource/module declaration is not gated: ${line.trim()}`);
  }
  assert.match(source, /expectedResourceGroupName != 'UNVERIFIED' && resourceGroup\(\)\.name == expectedResourceGroupName/);
});

test('authorization template verifies fixed API and exact ACR IDs before its closed deployment gate', async () => {
  const source = await read('infra/api-promotion-broker-authorization.bicep');
  assert.match(source, /@allowed\(\['UNVERIFIED'\]\)\s*param deploymentGate string = 'UNVERIFIED'/);
  assert.match(source, /productionApiName == 'ca-scrolith-api-sea-prod'/);
  assert.match(source, /toLower\(productionApi\.id\) == toLower\(expectedApiResourceId\)/);
  assert.match(source, /toLower\(brokerAcr\.id\) == toLower\(expectedAcrResourceId\)/);
  assert.match(source, /param expectedBrokerSubscriptionId string = 'UNVERIFIED'/);
  assert.match(source, /subscription\(\)\.subscriptionId == expectedBrokerSubscriptionId/);
  assert.match(source, /var credentialScopeInputsVerified = brokerKeyVaultName != 'UNVERIFIED' && githubAppCredentialSecretName != 'UNVERIFIED' && requestApprovalVerificationKeySecretName != 'UNVERIFIED'/);
  assert.match(source, /identityNamesVerified && credentialScopeInputsVerified/);
  assert.match(source, /var deployEnabled = deploymentGateOpen &&/);
  for (const line of source.split(/\r?\n/).filter((line) => /^\s*(resource|module)\s+/.test(line) && !/\sexisting\s*=/.test(line))) {
    assert.match(line, /= if \(deployEnabled\) \{\s*$/, `role/module declaration is not gated: ${line.trim()}`);
  }
});

test('broker network and data scaffolds deny public access and shared keys', async () => {
  const source = await read('infra/api-promotion-broker.bicep');
  assert.match(source, /allowSharedKeyAccess: false/);
  assert.match(source, /defaultToOAuthAuthentication: true/);
  assert.match(source, /publicNetworkAccess: 'Disabled'/);
  assert.match(source, /minimumTlsVersion: 'TLS1_2'/);
  assert.match(source, /external: false/);
  assert.match(source, /brokerImageDigest string = 'UNVERIFIED'/);
  assert.match(source, /var credentialUriPartsSafe = length\(credentialUriParts\) == 6 \? credentialUriParts : split\('https:\/\/unverified\$\{environment\(\)\.suffixes\.keyvaultDns\}\/secrets\/unverified\/unverified', '\/'\)/);
  assert.match(source, /toLower\(credentialUriPartsSafe\[2\]\) == toLower\('\$\{keyVaultName\}\$\{environment\(\)\.suffixes\.keyvaultDns\}'\)/);
  assert.match(source, /toLower\(credentialUriPartsSafe\[4\]\) == toLower\(githubAppCredentialSecretName\)/);
  assert.match(source, /credentialUriPartsSafe\[5\] != ''/);
  assert.match(source, /!contains\(credentialUriPartsSafe\[5\], '\?'/);
  assert.match(source, /!contains\(credentialUriPartsSafe\[5\], '#'/);
  assert.match(source, /githubAppCredentialSecretName string = 'UNVERIFIED'/);
  assert.match(source, /requestApprovalVerificationKeyVersionUri string = 'UNVERIFIED'/);
  assert.match(source, /requestApprovalVerificationKeySecretName string = 'UNVERIFIED'/);
  assert.match(source, /approvalKeyUriMatchesDedicatedSecret/);
  assert.doesNotMatch(source, /configuration:\s*\{[^}]*secrets:/s);
  assert.doesNotMatch(source, /GITHUB_APP_PRIVATE_KEY|secretRef:/);
  assert.match(source, /BROKER_MANAGED_IDENTITY_CLIENT_ID', value: controlIdentity!\.properties\.clientId/);
  assert.match(source, /BROKER_MANAGED_IDENTITY_CLIENT_ID', value: preparationIdentity!\.properties\.clientId/);
  assert.match(source, /BROKER_MANAGED_IDENTITY_CLIENT_ID', value: executionIdentity!\.properties\.clientId/);
  assert.equal((source.match(/type: 'Startup'/g) ?? []).length, 3);
  assert.equal((source.match(/type: 'Liveness'/g) ?? []).length, 3);
  assert.equal((source.match(/type: 'Readiness'/g) ?? []).length, 3);
  assert.match(source, /keyVaultSoftDeleteRetentionDays/);
});

test('authorization modules expose only scoped, non-delete role actions and repository-conditioned image read', async () => {
  const files = [
    'infra/api-promotion-broker-authorization.bicep',
    'infra/modules/api-promotion-broker-broker-rg-assignments.bicep',
    'infra/modules/api-promotion-broker-api-rg-assignments.bicep',
    'infra/modules/api-promotion-broker-acr-assignment.bicep',
  ];
  const sources = await Promise.all(files.map(read));
  const source = sources.join('\n');
  assert.doesNotMatch(source, /Microsoft\.Authorization\/roleDefinitions[^\n]*\*|AcrPush|Owner|Contributor/);
  assert.doesNotMatch(source, /(?:notDataActions|dataActions|actions|notActions):\s*\[[^\]]*(?:delete|purge|write\*|\*)/i);
  assert.match(source, /Microsoft\.Storage\/storageAccounts\/tableServices\/tables\/entities\/read/);
  assert.match(source, /Microsoft\.Storage\/storageAccounts\/tableServices\/tables\/entities\/add\/action/);
  assert.match(source, /Microsoft\.Storage\/storageAccounts\/blobServices\/containers\/blobs\/add\/action/);
  assert.match(source, /Microsoft\.App\/containerApps\/write/);
  const acrModule = sources.at(-1);
  assert.match(acrModule, /var exactRegistry = toLower\(acr\.id\) == toLower\(expectedAcrResourceId\)/);
  assert.match(acrModule, /conditionVersion: '2\.0'/);
  assert.match(acrModule, /@Request\[Microsoft\.ContainerRegistry\/registries\/repositories:name\] StringEqualsIgnoreCase/);
  const brokerAssignments = sources[1];
  assert.match(brokerAssignments, /resource githubAppCredential 'Microsoft\.KeyVault\/vaults\/secrets@2023-07-01' existing/);
  assert.match(brokerAssignments, /resource requestApprovalVerificationKey 'Microsoft\.KeyVault\/vaults\/secrets@2023-07-01' existing/);
  assert.match(brokerAssignments, /scope: githubAppCredential/);
  assert.match(brokerAssignments, /scope: requestApprovalVerificationKey/);
  assert.match(brokerAssignments, /name: guid\(requestApprovalVerificationKey\.id, controlPrincipalId, keyVaultSecretsUserRoleId\)/);
  assert.doesNotMatch(brokerAssignments, /scope: vault\s*\r?\n\s*properties: \{ roleDefinitionId: keyVaultSecretsUserRoleId/);
  assert.doesNotMatch(brokerAssignments, /name: guid\(requestApprovalVerificationKey\.id, preparationPrincipalId/);
  assert.match(source, /githubAppCredentialSecretName: githubAppCredentialSecretName/);
  assert.match(source, /requestApprovalVerificationKeySecretName: requestApprovalVerificationKeySecretName/);
});

test('broker validation workflow is PR-only, read-only, and has no cloud credentials or release steps', async () => {
  const workflow = await read('.github/workflows/api-promotion-broker-validation.yml');
  assert.match(workflow, /^on:\s*\r?\n\s+pull_request:/m);
  assert.doesNotMatch(workflow, /^\s+(?:push|workflow_dispatch|workflow_run):/m);
  assert.match(workflow, /permissions:\s*\r?\n\s+contents:\s*read/m);
  assert.doesNotMatch(workflow, /id-token:\s*write|secrets\.|azure\/login|az login|acr login|docker push|az deployment|production-api|deploy_to_production_api/i);
  assert.match(workflow, /persist-credentials:\s*false/);
  assert.match(workflow, /npm run check/);
  assert.match(workflow, /npm audit --omit=dev --audit-level=high/);
  assert.match(workflow, /az bicep build/);
});
