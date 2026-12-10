import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { validateCandidateParameters } from './validate-kyc-candidate-params.mjs';

const read = (path) => readFile(new URL(path, import.meta.url), 'utf8');
const FE_DIGEST = '00e028b491ebf5befc62c480739db4f6884956a282f6d05e8870030bbd5daf6f';
const FE_SOURCE_COMMIT = '4ba640f1ce7eb5fd6eda81030d4567e0ca4feb9e';
const API_HOST = 'ca-kyc-pr179-api-cand.greenstone-a48e47cf.southeastasia.azurecontainerapps.io';

const completeWorkloadParameters = () => {
  const parameters = {
    deployWorkloads: { value: true },
    workloadApproval: { value: 'DEPLOY_KYC_CANDIDATE_WORKLOADS' },
    externalAcrScopeApproval: { value: 'ALLOW_KYC_CANDIDATE_ACR_PULL_CROSS_RESOURCE_GROUP' },
    apiVaultName: { value: 'kv-kyc-api-acceptance' },
    scannerVaultName: { value: 'kv-kyc-scan-acceptance' },
    migratorVaultName: { value: 'kv-kyc-mig-accept' },
    frontendSourceCommit: { value: FE_SOURCE_COMMIT }
  };
  for (const key of ['apiImageDigestHex', 'migratorImageDigestHex', 'frontendImageDigestHex', 'clamAvImageDigestHex', 'scannerBridgeImageDigestHex', 'redisImageDigestHex']) {
    parameters[key] = { value: 'a'.repeat(64) };
  }
  const apiVaultSecrets = new Set([
    'runtimeDatabaseUrlSecretUri', 'apiPostgresCaBundleSecretUri', 'jwtSecretUri', 'scannerClientCaSecretUri',
    'scannerClientCertificateSecretUri', 'scannerClientPrivateKeySecretUri'
  ]);
  const scannerVaultSecrets = new Set([
    'scannerServerCertificateSecretUri', 'scannerServerPrivateKeySecretUri',
    'scannerClientAuthoritySecretUri'
  ]);
  for (const [index, key] of [
    'runtimeDatabaseUrlSecretUri', 'apiPostgresCaBundleSecretUri', 'jwtSecretUri', 'scannerClientCaSecretUri',
    'scannerClientCertificateSecretUri', 'scannerClientPrivateKeySecretUri',
    'scannerServerCertificateSecretUri', 'scannerServerPrivateKeySecretUri',
    'scannerClientAuthoritySecretUri', 'migratorDatabaseUrlSecretUri',
    'migratorPostgresCaBundleSecretUri'
  ].entries()) {
    const vaultName = apiVaultSecrets.has(key)
      ? 'kv-kyc-api-acceptance'
      : scannerVaultSecrets.has(key) ? 'kv-kyc-scan-acceptance' : 'kv-kyc-mig-accept';
    parameters[key] = { value: `https://${vaultName}.vault.azure.net/secrets/secret-${index}/version-${index}` };
  }
  return parameters;
};

test('deployment defaults to infrastructure-only and requires the PR #201 frontend source and immutable digest', async () => {
  const wrapper = await read('../deploy/azure/kyc-candidate-acceptance.bicep');
  const resources = await read('../deploy/azure/kyc-candidate-acceptance-resources.bicep');
  assert.match(wrapper, /targetScope = 'subscription'/);
  assert.match(wrapper, /param deployWorkloads bool = false/);
  assert.match(wrapper, /param externalAcrScopeApproval string = ''/);
  assert.match(wrapper, /rg-scrolith-kyc-pr179-candidate-20261127/);
  assert.match(wrapper, /scope: resourceGroup\(candidateResourceGroupName\)/);
  assert.match(resources, /var frontendImage = '\$\{acrLoginServer\}\/scrolith\/kyc-frontend-candidate@sha256:\$\{frontendImageDigestHex\}'/);
  assert.match(resources, new RegExp(`expectedFrontendSourceCommit = '${FE_SOURCE_COMMIT}'`));
  assert.match(wrapper, /frontendImageDigestHex: frontendImageDigestHex/);
  assert.match(wrapper, /frontendSourceCommit: frontendSourceCommit/);
  assert.match(wrapper, /externalAcrScopeApproval: externalAcrScopeApproval/);
  assert.match(resources, /frontendSourceCommit == expectedFrontendSourceCommit/);
  assert.doesNotMatch(resources, new RegExp(FE_DIGEST));
  assert.match(resources, /workloadApproval == 'DEPLOY_KYC_CANDIDATE_WORKLOADS'/);
  assert.match(resources, /externalAcrScopeApprovalRequired = 'ALLOW_KYC_CANDIDATE_ACR_PULL_CROSS_RESOURCE_GROUP'/);
  assert.match(resources, /externalAcrScopeApproved = externalAcrScopeApproval == externalAcrScopeApprovalRequired/);
  assert.match(resources, /workloadDeploymentEnabled = deployWorkloads[\s\S]*externalAcrScopeApproved/);
  assert.match(resources, /module candidateAcrPull 'kyc-candidate-acr-pull\.bicep' = if \(workloadDeploymentEnabled && externalAcrScopeApproved\)/);
  assert.equal((resources.match(/scope: resourceGroup\(candidateAcrResourceGroupName\)/g) || []).length, 1);
  assert.equal((resources.match(/resourceGroup\(candidateAcrResourceGroupName\)/g) || []).length, 1,
    'the external resource group may be referenced only by the gated role-assignment module');
  assert.match(resources, /output workloadDeploymentEnabled bool = workloadDeploymentEnabled/);
});

test('frontend image stages postinstall helper and patch before npm ci', async () => {
  const dockerfile = await read('../deploy/docker/frontend.Dockerfile');
  const dockerignore = await read('../.dockerignore');
  const packageManifest = JSON.parse(await read('../geezle/package.json'));
  const patchFile = await read('../geezle/patches/temp+0.9.4.patch');
  const installIndex = dockerfile.indexOf('RUN npm ci');
  const helperCopyIndex = dockerfile.indexOf('COPY geezle/scripts/applyDependencyPatches.cjs ./scripts/');
  const patchCopyIndex = dockerfile.indexOf('COPY geezle/patches/temp+0.9.4.patch ./patches/');
  const fullSourceCopyIndex = dockerfile.indexOf('COPY geezle/ ./');

  assert.equal(packageManifest.scripts.postinstall, 'node scripts/applyDependencyPatches.cjs');
  assert.ok(helperCopyIndex >= 0 && helperCopyIndex < installIndex,
    'the postinstall helper must be available before npm ci runs package lifecycle scripts');
  assert.ok(patchCopyIndex >= 0 && patchCopyIndex < installIndex,
    'the patch-package payload must be available before the postinstall helper runs');
  assert.match(dockerignore, /^!geezle\/patches\/\r?\n!geezle\/patches\/temp\+0\.9\.4\.patch$/m,
    'the build context must include the patch directory and exact patch payload');
  assert.ok(patchFile.includes('diff --git a/node_modules/temp/lib/temp.js'));
  assert.ok(fullSourceCopyIndex > installIndex,
    'the complete frontend source remains copied after dependency installation');
});

test('candidate API hostname matches the exact frontend-baked private API host', async () => {
  const frontend = await read('../geezle/src/utils/apiBasePolicy.ts');
  const resources = await read('../deploy/azure/kyc-candidate-acceptance-resources.bicep');
  assert.ok(frontend.includes(API_HOST));
  assert.match(resources, /var apiAppName = 'ca-kyc-pr179-api-cand'/);
  assert.match(resources, /var candidateEnvironmentName = 'cae-kyc-pr179-cand-20261127'/);
  assert.ok(resources.includes("var apiOrigin = 'https://${apiAppName}.${environment.properties.defaultDomain}'"));
  assert.match(resources, /candidateApi 'Microsoft\.App\/containerApps@[\d-]+' = if \(workloadDeploymentEnabled\)/);
});

test('API and frontend ingress stay inside the internal candidate VNet and allow only the browser subnet', async () => {
  const resources = await read('../deploy/azure/kyc-candidate-acceptance-resources.bicep');
  assert.match(resources, /name: 'owner-browser-vm'/);
  assert.equal((resources.match(/ipAddressRange: browserSubnet\.properties\.addressPrefix/g) || []).length, 2);
  assert.equal((resources.match(/action: 'Allow'/g) || []).length, 2);
  assert.match(resources, /external: true[\s\S]{0,500}candidate-browser-subnet-only/);
  assert.match(resources, /external: false\s+targetPort: 13310[\s\S]{0,80}transport: 'tcp'/);
  assert.doesNotMatch(resources, /api\.scrolith\.com|scrolith-sea-prod|ca-scrolith-api-sea-prod/);
});

test('scanner uses the project mTLS bridge, strict TLS client settings, bounded streams and health probes', async () => {
  const resources = await read('../deploy/azure/kyc-candidate-acceptance-resources.bicep');
  assert.match(resources, /CLAMAV_MODE', value: 'tcp_tls'/);
  assert.match(resources, /CLAMAV_FAIL_OPEN', value: 'false'/);
  assert.match(resources, /CLAMAV_TLS_CLIENT_KEY_B64', secretRef: 'scanner-client-private-key'/);
  assert.match(resources, /BRIDGE_MAX_CLIENTS', value: '2'/);
  assert.match(resources, /BRIDGE_MAX_INSTREAM_BYTES', value: '10485760'/);
  assert.match(resources, /type: 'Startup'[\s\S]*path: '\/startupz'/);
  assert.match(resources, /type: 'Readiness'[\s\S]*path: '\/readyz'/);
  assert.match(resources, /type: 'Liveness'[\s\S]*path: '\/healthz'/);
  assert.match(resources, /CLAMD_CONF_TCPAddr', value: '127\.0\.0\.1'/);
});

test('identities and data roles are separated and scoped to the candidate vaults/container/registry', async () => {
  const resources = await read('../deploy/azure/kyc-candidate-acceptance-resources.bicep');
  const acrPullModule = await read('../deploy/azure/kyc-candidate-acr-pull.bicep');
  assert.match(resources, /scope: apiVault[\s\S]*principalId: apiIdentity\.properties\.principalId/);
  assert.match(resources, /scope: scannerVault[\s\S]*principalId: scannerIdentity\.properties\.principalId/);
  assert.match(resources, /scope: migratorVault[\s\S]*principalId: migratorIdentity\.properties\.principalId/);
  assert.match(resources, /scope: candidateBlobContainer[\s\S]*principalId: apiIdentity\.properties\.principalId/);
  assert.match(resources, /module candidateAcrPull 'kyc-candidate-acr-pull\.bicep'/);
  assert.match(acrPullModule, /Microsoft\.ContainerRegistry\/registries/);
  assert.match(acrPullModule, /var acrPullRoleDefinitionId = subscriptionResourceId\([\s\S]*'7f951dda-4ed3-4680-a7ca-43fe172d538d'/);
  assert.match(acrPullModule, /scope: registry[\s\S]*roleDefinitionId: acrPullRoleDefinitionId/);
  assert.doesNotMatch(resources, /AcrPush|Container Registry Repository Writer|scrolithprodsea2026/);
  assert.match(resources, /publicNetworkAccess: 'Disabled'/);
  assert.match(resources, /publicAccess: 'None'/);
});

test('migrator job is manual and all workload images use immutable digest references', async () => {
  const resources = await read('../deploy/azure/kyc-candidate-acceptance-resources.bicep');
  assert.match(resources, /triggerType: 'Manual'/);
  assert.match(resources, /replicaRetryLimit: 0/);
  for (const image of ['apiImage', 'migratorImage', 'frontendImage', 'clamAvImage', 'scannerBridgeImage', 'redisImage']) {
    assert.match(resources, new RegExp(`image: ${image}`));
    const imageLine = resources.split(/\r?\n/).find((line) => line.startsWith(`var ${image} = `));
    if (image === 'frontendImage') {
      assert.ok(imageLine?.includes('@sha256:${frontendImageDigestHex}'), `${image} must use its candidate digest input`);
    } else {
      assert.ok(imageLine?.includes('@sha256:${'), `${image} must use a digest input`);
    }
  }
});

test('parameter validation accepts the disabled infrastructure phase without workload secrets', () => {
  const parameters = {
    deployWorkloads: { value: false },
    apiVaultName: { value: 'kv-kyc-api-acceptance' },
    scannerVaultName: { value: 'kv-kyc-scan-acceptance' },
    migratorVaultName: { value: 'kv-kyc-mig-accept' }
  };
  assert.equal(Object.hasOwn(parameters, 'externalAcrScopeApproval'), false,
    'infrastructure-only parameters do not carry external-scope approval');
  assert.deepEqual(validateCandidateParameters({ parameters }), { workloadDeploymentReady: false });
});

test('workload parameters fail closed unless the external candidate ACR scope is explicitly acknowledged', () => {
  const parameters = completeWorkloadParameters();
  delete parameters.externalAcrScopeApproval;
  assert.throws(() => validateCandidateParameters({ parameters }), /explicit cross-resource-group candidate ACR scope approval/i);
  parameters.externalAcrScopeApproval = { value: 'ALLOW' };
  assert.throws(() => validateCandidateParameters({ parameters }), /explicit cross-resource-group candidate ACR scope approval/i);
  parameters.externalAcrScopeApproval.value = 'ALLOW_KYC_CANDIDATE_ACR_PULL_CROSS_RESOURCE_GROUP';
  assert.deepEqual(validateCandidateParameters({ parameters }), { workloadDeploymentReady: true });
});

test('candidate PR validation compiles both Bicep entrypoints without cloud credentials', async () => {
  const workflow = await read('../.github/workflows/backend-pr-verification.yml');
  assert.match(workflow, /pull_request:/);
  assert.match(workflow, /permissions:\s+contents:\s+read/);
  assert.match(workflow, /name: Compile candidate KYC Bicep templates[\s\S]*?az bicep build[\s\S]*?kyc-candidate-acceptance\.bicep[\s\S]*?az bicep build[\s\S]*?kyc-candidate-acceptance-resources\.bicep/);
  assert.doesNotMatch(workflow, /azure\/login|id-token:\s*write/);
});

test('parameter validation requires six immutable digests, the exact frontend source, and versioned candidate Key Vault references', () => {
  const parameters = completeWorkloadParameters();
  assert.deepEqual(validateCandidateParameters({ parameters }), { workloadDeploymentReady: true });
  parameters.apiImageDigestHex.value = 'latest';
  assert.throws(() => validateCandidateParameters({ parameters }), /lowercase SHA-256 image digest/);
  parameters.apiImageDigestHex.value = 'a'.repeat(64);
  parameters.frontendImageDigestHex.value = 'latest';
  assert.throws(() => validateCandidateParameters({ parameters }), /lowercase SHA-256 image digest is required for frontendImageDigestHex/);
  parameters.frontendImageDigestHex.value = 'b'.repeat(64);
  delete parameters.frontendSourceCommit;
  assert.throws(() => validateCandidateParameters({ parameters }), /reviewed PR #201 frontend pin/);
  parameters.frontendSourceCommit = { value: FE_SOURCE_COMMIT };
  parameters.frontendSourceCommit.value = '0'.repeat(40);
  assert.throws(() => validateCandidateParameters({ parameters }), /reviewed PR #201 frontend pin/);
  parameters.frontendSourceCommit.value = FE_SOURCE_COMMIT;
  parameters.runtimeDatabaseUrlSecretUri.value = 'https://kv-kyc-acceptance.vault.azure.net/secrets/db';
  assert.throws(() => validateCandidateParameters({ parameters }), /versioned Azure Key Vault secret URI/);
  parameters.runtimeDatabaseUrlSecretUri.value = 'https://kv-kyc-scan-acceptance.vault.azure.net/secrets/db/version-1';
  assert.throws(() => validateCandidateParameters({ parameters }), /configured component vault/);
});

test('parameter validation rejects secret-like unknown inputs without echoing their values', () => {
  const parameters = completeWorkloadParameters();
  parameters.databasePassword = { value: 'synthetic-secret-never-print' };
  assert.throws(() => validateCandidateParameters({ parameters }), (error) => {
    assert.match(error.message, /unapproved parameter name/);
    assert.equal(error.message.includes('synthetic-secret-never-print'), false);
    return true;
  });
});

test('runbook states actual source retention behavior and does not claim acceptance passed', async () => {
  const runbook = await read('../docs/KYC_CANDIDATE_ACCEPTANCE_RUNBOOK.md');
  assert.match(runbook, /ca-kyc-pr179-api-cand/);
  assert.match(runbook, /approved application root is `c45ae40c8f054abd35c8698f838056be9122663d`/);
  assert.match(runbook, /frontend gitlink is `4ba640f1ce7eb5fd6eda81030d4567e0ca4feb9e`/);
  assert.match(runbook, /candidate integration tip is `4443d68e78064dcb03af64f622bb8503bcd8c52b`/);
  assert.match(runbook, /vm-kyc-pr179-browser-20261205/);
  assert.match(runbook, /infrastructure-only what-if[\s\S]*no resource changes in the ACR's\s+resource group/i);
  assert.match(runbook, /read-only subscription what-if[\s\S]*46 entries: 25 `Ignore`,\s*15 `Deploy`, and 6 `Create`/i);
  assert.match(runbook, /synthetic validation-only Key Vault names[\s\S]*not a deployable what-if/i);
  assert.match(runbook, /no resource change targeted[\s\S]*rg-scrolith-kyc-private-candidate-20261126/i);
  assert.match(runbook, /OCI archives[\s\S]*were not pushed to[\s\S]*no ACR manifest\s+digest/i);
  assert.match(runbook, /candidate DNS\s+resolution and TCP 5432 connectivity remain \*\*unverified\*\*/);
  assert.doesNotMatch(runbook, /No VM\/runner was found|The browser runner\s+does not currently exist/i);
  assert.match(runbook, /scan validated bytes[\s\S]*before creating a KYC document row or writing any Blob/i);
  assert.match(runbook, /kyc\/rejected/);
  assert.match(runbook, /candidate HTTP\/Blob\/database acceptance not run/);
  assert.match(runbook, /NO-GO/);
  assert.match(runbook, new RegExp(FE_DIGEST));
});
