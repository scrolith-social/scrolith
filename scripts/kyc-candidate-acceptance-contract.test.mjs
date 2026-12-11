import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { validateCandidateParameters } from './validate-kyc-candidate-params.mjs';

const read = (path) => readFile(new URL(path, import.meta.url), 'utf8');
const FE_SOURCE_COMMIT = '4ba640f1ce7eb5fd6eda81030d4567e0ca4feb9e';
const ROOT_SOURCE_COMMIT = 'c45ae40c8f054abd35c8698f838056be9122663d';
const ACR_LOGIN_SERVER = 'scrolithkycpr179cand20261203.azurecr.io';
const API_HOST = 'ca-kyc-pr179-api-cand.greenstone-a48e47cf.southeastasia.azurecontainerapps.io';
const ENVIRONMENT_DOMAIN = 'greenstone-a48e47cf.southeastasia.azurecontainerapps.io';
const ACR_ROLE_ACK = 'UPDATE_KYC_CANDIDATE_ACR_ABAC';
const WORKLOAD_ACR_PULL_ACK = 'USE_VERIFIED_KYC_WORKLOAD_ACR_PULL';
const POSTGRES_TLS_ACK = 'VERIFY_FULL_CANDIDATE_POSTGRES_TLS';

const completeWorkloadParameters = () => {
  const parameters = {
    deployWorkloads: { value: true },
    workloadApproval: { value: 'DEPLOY_KYC_CANDIDATE_WORKLOADS' },
    configureCandidateAcrRepositoryAccess: { value: false },
    workloadAcrPullAccessApproval: { value: WORKLOAD_ACR_PULL_ACK },
    postgresTlsVerificationApproval: { value: POSTGRES_TLS_ACK },
    candidateEnvironmentDomain: { value: ENVIRONMENT_DOMAIN },
    apiVaultName: { value: 'kv-kyc-api-acceptance' },
    scannerVaultName: { value: 'kv-kyc-scan-acceptance' },
    migratorVaultName: { value: 'kv-kyc-mig-accept' },
    frontendSourceCommit: { value: FE_SOURCE_COMMIT },
    rootSourceCommit: { value: ROOT_SOURCE_COMMIT }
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
    'scannerClientAuthoritySecretUri', 'migratorDatabaseUrlSecretUri', 'migratorPostgresCaBundleSecretUri'
  ].entries()) {
    const vaultName = apiVaultSecrets.has(key)
      ? 'kv-kyc-api-acceptance'
      : scannerVaultSecrets.has(key) ? 'kv-kyc-scan-acceptance' : 'kv-kyc-mig-accept';
    parameters[key] = { value: `https://${vaultName}.vault.azure.net/secrets/secret-${index}/version-${index}` };
  }
  return parameters;
};

test('deployment defaults to infrastructure-only and requires the exact candidate root/frontend sources and immutable digests', async () => {
  const wrapper = await read('../deploy/azure/kyc-candidate-acceptance.bicep');
  const resources = await read('../deploy/azure/kyc-candidate-acceptance-resources.bicep');
  assert.match(wrapper, /targetScope = 'subscription'/);
  assert.match(wrapper, /param deployWorkloads bool = false/);
  assert.match(wrapper, /param configureCandidateAcrRepositoryAccess bool = false/);
  assert.match(wrapper, new RegExp(`param candidateEnvironmentDomain string = '${ENVIRONMENT_DOMAIN.replaceAll('.', '\\.')}'`));
  assert.match(resources, /param configureCandidateAcrRepositoryAccess bool = false/);
  assert.match(wrapper, /param workloadAcrPullAccessApproval string = ''/);
  assert.match(wrapper, /param postgresTlsVerificationApproval string = ''/);
  assert.match(wrapper, /postgresTlsVerificationApproval: postgresTlsVerificationApproval/);
  assert.match(wrapper, /rg-scrolith-kyc-pr179-candidate-20261127/);
  assert.match(wrapper, /scope: resourceGroup\(candidateResourceGroupName\)/);
  assert.match(resources, /var frontendImage = '\$\{workloadAcrLoginServer\}\/scrolith\/kyc-frontend-candidate@sha256:\$\{frontendImageDigestHex\}'/);
  assert.match(resources, new RegExp(`expectedFrontendSourceCommit = '${FE_SOURCE_COMMIT}'`));
  assert.match(wrapper, new RegExp(`'${ROOT_SOURCE_COMMIT}'`));
  assert.match(resources, new RegExp(`expectedRootSourceCommit = '${ROOT_SOURCE_COMMIT}'`));
  assert.match(wrapper, /rootSourceCommit: rootSourceCommit/);
  assert.match(resources, /rootSourceCommit == expectedRootSourceCommit/);
  assert.match(wrapper, /frontendImageDigestHex: frontendImageDigestHex/);
  assert.match(wrapper, /frontendSourceCommit: frontendSourceCommit/);
  assert.match(resources, /frontendSourceCommit == expectedFrontendSourceCommit/);
  assert.match(resources, /workloadApproval == 'DEPLOY_KYC_CANDIDATE_WORKLOADS'/);
  assert.match(resources, /workloadAcrPullAccessApproval == 'USE_VERIFIED_KYC_WORKLOAD_ACR_PULL'/);
  assert.match(resources, /&& workloadAcrPullAccessApproved/);
  assert.match(resources, /postgresTlsVerificationApproval == 'VERIFY_FULL_CANDIDATE_POSTGRES_TLS'/);
  assert.match(resources, /&& postgresTlsVerificationApproved/);
  assert.doesNotMatch(resources.match(/var workloadDeploymentEnabled = [^\r\n]+/)?.[0] ?? '', /acrRepositoryAccessChangeEnabled/);
  assert.match(wrapper, /configureCandidateAcrRepositoryAccess: configureCandidateAcrRepositoryAccess/);
  assert.match(wrapper, /workloadAcrPullAccessApproval: workloadAcrPullAccessApproval/);
  assert.match(wrapper, /candidateEnvironmentDomain: candidateEnvironmentDomain/);
  assert.match(resources, /output workloadDeploymentEnabled bool = workloadDeploymentEnabled/);
});

test('candidate API hostname is recorded as historical evidence and Bicep pins its environment domain', async () => {
  const gitlink = execFileSync('git', ['ls-tree', ROOT_SOURCE_COMMIT, 'geezle'], { encoding: 'utf8' }).trim();
  assert.match(gitlink, new RegExp(`^160000 commit ${FE_SOURCE_COMMIT}\\s+geezle$`));
  const resources = await read('../deploy/azure/kyc-candidate-acceptance-resources.bicep');
  const frontend = await read('../docs/KYC_CANDIDATE_ACCEPTANCE_RUNBOOK.md');
  assert.ok(frontend.includes(API_HOST)); // Historical hostname is retained with its dated DNS caveat.
  assert.match(resources, new RegExp(`expectedCandidateEnvironmentDomain = '${ENVIRONMENT_DOMAIN.replaceAll('.', '\\.')}'`));
  assert.match(resources, /candidateEnvironmentDomain == expectedCandidateEnvironmentDomain/);
  assert.match(resources, /frontendOrigin = 'https:\/\/\$\{frontendAppName\}\.\$\{candidateEnvironmentDomain\}'/);
  assert.match(resources, /apiOrigin = 'https:\/\/\$\{apiAppName\}\.\$\{candidateEnvironmentDomain\}'/);
  assert.match(resources, /var apiAppName = 'ca-kyc-pr179-api-cand'/);
  assert.match(resources, /var candidateEnvironmentName = 'cae-kyc-pr179-cand-20261127'/);
  assert.ok(resources.includes("var apiOrigin = 'https://${apiAppName}.${candidateEnvironmentDomain}'"));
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
  const acrReaderModule = await read('../deploy/azure/kyc-candidate-acr-reader.bicep');
  const acrWriterModule = await read('../deploy/azure/kyc-candidate-acr-writer.bicep');
  assert.match(resources, /scope: apiVault[\s\S]*principalId: apiIdentity\.properties\.principalId/);
  assert.match(resources, /scope: scannerVault[\s\S]*principalId: scannerIdentity\.properties\.principalId/);
  assert.match(resources, /scope: migratorVault[\s\S]*principalId: migratorIdentity\.properties\.principalId/);
  assert.match(resources, /scope: candidateBlobContainer[\s\S]*principalId: apiIdentity\.properties\.principalId/);
  assert.match(resources, /candidatePublicationAcrName = 'scrolithkycpr179cand20261203'/);
  assert.match(resources, /candidatePublicationAcrResourceGroupName = candidateResourceGroupName/);
  assert.match(resources, /candidateWorkloadAcrName = 'scrolithkyccand20261126'/);
  assert.match(resources, /candidateWorkloadAcrResourceGroupName = 'rg-scrolith-kyc-private-candidate-20261126'/);
  assert.match(resources, /candidateWorkloadAcr 'Microsoft\.ContainerRegistry\/registries@[\d-]+' existing =/);
  assert.match(resources, /var workloadAcrLoginServer = candidateWorkloadAcr\.properties\.loginServer/);
  assert.match(resources, /module candidateAcrReader 'kyc-candidate-acr-reader\.bicep' = if \(acrRepositoryAccessChangeEnabled\)/);
  assert.match(resources, /module candidateAcrPublisherWriter 'kyc-candidate-acr-writer\.bicep'/);
  assert.match(acrReaderModule, /Microsoft\.ContainerRegistry\/registries/);
  assert.match(acrReaderModule, /'b93aa761-3e63-49ed-ac28-beffa264f7ac'/);
  assert.match(acrReaderModule, /conditionVersion: '2\.0'/);
  assert.match(acrReaderModule, /name: roleAssignmentName/);
  assert.match(resources, /roleAssignmentName: '5ac71366-017e-4d4b-8bd3-b9a139a2d651'/);
  assert.match(acrWriterModule, /'2a1e307c-b015-4ebd-883e-5b7698a07328'/);
  assert.match(acrWriterModule, /conditionVersion: '2\.0'/);
  assert.match(acrWriterModule, /name: roleAssignmentName/);
  assert.match(resources, /roleAssignmentName: '072266c5-81ea-48df-a3c8-3796ab269c8e'/);
  const expectedRepos = [
    'scrolith/kyc-api', 'scrolith/kyc-migrator', 'scrolith/kyc-frontend-candidate',
    'scrolith/clamav', 'scrolith/clamav-tls-bridge', 'scrolith/kyc-redis'
  ];
  for (const repository of expectedRepos) {
    assert.ok(acrReaderModule.includes(`StringEqualsIgnoreCase \\'${repository}\\'`), `pull role must allow only ${repository}`);
    assert.ok(acrWriterModule.includes(`StringEqualsIgnoreCase \\'${repository}\\'`), `publisher role must allow only ${repository}`);
  }
  assert.match(acrWriterModule, /content\/write/);
  assert.match(acrWriterModule, /metadata\/write/);
  assert.doesNotMatch(acrWriterModule, /content\/delete|metadata\/delete|Repository Contributor/);
  assert.doesNotMatch(resources, /roleDefinitionName:\s*'Acr(?:Pull|Push)'|scrolithprodsea2026/);
  assert.doesNotMatch(resources, /scope: resourceGroup\(candidateWorkloadAcrResourceGroupName\)[\s\S]{0,300}roleAssignments/);
  assert.doesNotMatch(resources, /module candidateAcr(?:Reader|PublisherWriter) '.*' = \{/);
  assert.match(resources, /publicNetworkAccess: 'Disabled'/);
  assert.match(resources, /publicAccess: 'None'/);
});

test('all six workload image references use the existing workload ACR while ABAC role changes stay on publication ACR', async () => {
  const resources = await read('../deploy/azure/kyc-candidate-acceptance-resources.bicep');
  assert.match(resources, /candidatePublicationAcrName = 'scrolithkycpr179cand20261203'/);
  assert.match(resources, /candidatePublicationAcrResourceGroupName = candidateResourceGroupName/);
  assert.match(resources, /candidateWorkloadAcrName = 'scrolithkyccand20261126'/);
  assert.match(resources, /candidateWorkloadAcrResourceGroupName = 'rg-scrolith-kyc-private-candidate-20261126'/);
  assert.match(resources, /resource candidateWorkloadAcr '[^']+' existing = \{\s+name: candidateWorkloadAcrName\s+scope: resourceGroup\(candidateWorkloadAcrResourceGroupName\)/);
  assert.match(resources, /var workloadAcrLoginServer = candidateWorkloadAcr\.properties\.loginServer/);
  for (const repository of [
    'scrolith/kyc-api', 'scrolith/kyc-migrator', 'scrolith/kyc-frontend-candidate',
    'scrolith/clamav', 'scrolith/clamav-tls-bridge', 'scrolith/kyc-redis'
  ]) {
    assert.ok(resources.includes('${workloadAcrLoginServer}/' + repository + '@sha256:'), `${repository} must deploy from workload ACR`);
  }
  const publicationRoleModules = resources.slice(resources.indexOf("module candidateAcrReader"), resources.indexOf("resource candidateApi"));
  assert.equal((publicationRoleModules.match(/scope: resourceGroup\(candidatePublicationAcrResourceGroupName\)/g) || []).length, 3);
  assert.doesNotMatch(publicationRoleModules, /candidateWorkloadAcrResourceGroupName|candidateWorkloadAcrName/);
  assert.match(resources, /resource workloadAcrPullIdentity '[^']+' existing =/);
  assert.doesNotMatch(resources, /resource workloadAcrPullIdentity '[^']+' =/);
  assert.match(resources, /workloadAcrPullAccessApproval == 'USE_VERIFIED_KYC_WORKLOAD_ACR_PULL'/);
  assert.doesNotMatch(resources.match(/var workloadDeploymentEnabled = [^\r\n]+/)?.[0] ?? '', /acrRepositoryAccessChangeEnabled/);
  assert.doesNotMatch(resources, /roleDefinitionName:\s*'Acr(?:Pull|Push)'/);
});

test('API and migrator retain versioned PostgreSQL CA secret references and CA-bundle mounts', async () => {
  const wrapper = await read('../deploy/azure/kyc-candidate-acceptance.bicep');
  const resources = await read('../deploy/azure/kyc-candidate-acceptance-resources.bicep');
  assert.match(wrapper, /param apiPostgresCaBundleSecretUri string = ''/);
  assert.match(wrapper, /param migratorPostgresCaBundleSecretUri string = ''/);
  assert.match(wrapper, /apiPostgresCaBundleSecretUri: apiPostgresCaBundleSecretUri/);
  assert.match(wrapper, /migratorPostgresCaBundleSecretUri: migratorPostgresCaBundleSecretUri/);
  assert.match(resources, /name: 'postgres-ca-bundle'\s+keyVaultUrl: apiPostgresCaBundleSecretUri\s+identity: apiIdentity\.id/);
  assert.match(resources, /name: 'postgres-ca-bundle'\s+keyVaultUrl: migratorPostgresCaBundleSecretUri\s+identity: migratorIdentity\.id/);
  assert.equal((resources.match(/mountPath: '\/mnt\/kyc-postgres-ca'/g) || []).length, 2);
  assert.equal((resources.match(/secretRef: 'postgres-ca-bundle'\s+path: 'ca-bundle\.pem'/g) || []).length, 2);
  const runbook = await read('../docs/KYC_CANDIDATE_ACCEPTANCE_RUNBOOK.md');
  assert.match(runbook, /sslmode=verify-full/);
  assert.match(runbook, /sslrootcert/);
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
  assert.deepEqual(validateCandidateParameters({ parameters: {
    deployWorkloads: { value: false },
    apiVaultName: { value: 'kv-kyc-api-acceptance' },
    scannerVaultName: { value: 'kv-kyc-scan-acceptance' },
    migratorVaultName: { value: 'kv-kyc-mig-accept' }
  } }), { workloadDeploymentReady: false });
});

test('ACR role-condition update is separately acknowledged and remains disabled by default', () => {
  const base = {
    deployWorkloads: { value: false },
    apiVaultName: { value: 'kv-kyc-api-acceptance' },
    scannerVaultName: { value: 'kv-kyc-scan-acceptance' },
    migratorVaultName: { value: 'kv-kyc-mig-accept' }
  };
  assert.deepEqual(validateCandidateParameters({ parameters: base }), { workloadDeploymentReady: false });
  base.configureCandidateAcrRepositoryAccess = { value: true };
  assert.throws(() => validateCandidateParameters({ parameters: base }), /separate candidate ACR repository-access acknowledgment/);
  base.acrRepositoryAccessApproval = { value: ACR_ROLE_ACK };
  assert.deepEqual(validateCandidateParameters({ parameters: base }), {
    workloadDeploymentReady: false,
    acrRepositoryAccessReady: true
  });
});

test('parameter validation requires six immutable digests, exact root/frontend source pins, and versioned candidate Key Vault references', () => {
  const parameters = completeWorkloadParameters();
  assert.deepEqual(validateCandidateParameters({ parameters }), { workloadDeploymentReady: true });
  parameters.apiImageDigestHex.value = 'latest';
  assert.throws(() => validateCandidateParameters({ parameters }), /lowercase SHA-256 image digest/);
  parameters.apiImageDigestHex.value = 'a'.repeat(64);
  parameters.frontendImageDigestHex.value = 'latest';
  assert.throws(() => validateCandidateParameters({ parameters }), /lowercase SHA-256 image digest is required for frontendImageDigestHex/);
  parameters.frontendImageDigestHex.value = 'b'.repeat(64);
  delete parameters.frontendSourceCommit;
  assert.throws(() => validateCandidateParameters({ parameters }), /reviewed candidate frontend pin/);
  parameters.frontendSourceCommit = { value: FE_SOURCE_COMMIT };
  parameters.frontendSourceCommit.value = '0'.repeat(40);
  assert.throws(() => validateCandidateParameters({ parameters }), /reviewed candidate frontend pin/);
  parameters.frontendSourceCommit.value = FE_SOURCE_COMMIT;
  parameters.candidateEnvironmentDomain.value = 'wrong.example';
  assert.throws(() => validateCandidateParameters({ parameters }), /verified frontend API host pin/);
  parameters.candidateEnvironmentDomain.value = ENVIRONMENT_DOMAIN;
  parameters.rootSourceCommit.value = '0'.repeat(40);
  assert.throws(() => validateCandidateParameters({ parameters }), /reviewed candidate root pin/);
  parameters.rootSourceCommit.value = ROOT_SOURCE_COMMIT;
  parameters.runtimeDatabaseUrlSecretUri.value = 'https://kv-kyc-acceptance.vault.azure.net/secrets/db';
  assert.throws(() => validateCandidateParameters({ parameters }), /versioned Azure Key Vault secret URI/);
  parameters.runtimeDatabaseUrlSecretUri.value = 'https://kv-kyc-scan-acceptance.vault.azure.net/secrets/db/version-1';
  assert.throws(() => validateCandidateParameters({ parameters }), /configured component vault/);
});

test('workload deployment requires the existing workload ACR pull acknowledgment but not publication role changes', () => {
  const parameters = completeWorkloadParameters();
  assert.equal(parameters.configureCandidateAcrRepositoryAccess.value, false);
  assert.deepEqual(validateCandidateParameters({ parameters }), { workloadDeploymentReady: true });
  delete parameters.workloadAcrPullAccessApproval;
  assert.throws(() => validateCandidateParameters({ parameters }), /existing workload ACR pull-access acknowledgment/);
  parameters.workloadAcrPullAccessApproval = { value: WORKLOAD_ACR_PULL_ACK };
  delete parameters.postgresTlsVerificationApproval;
  assert.throws(() => validateCandidateParameters({ parameters }), /strict candidate PostgreSQL TLS verification acknowledgment/);
});

test('CA references must be versioned and remain in their corresponding API or migrator vault', () => {
  const parameters = completeWorkloadParameters();
  parameters.apiPostgresCaBundleSecretUri.value = 'https://kv-kyc-api-acceptance.vault.azure.net/secrets/ca';
  assert.throws(() => validateCandidateParameters({ parameters }), /versioned Azure Key Vault secret URI/);
  parameters.apiPostgresCaBundleSecretUri.value = 'https://kv-kyc-scan-acceptance.vault.azure.net/secrets/ca/version-1';
  assert.throws(() => validateCandidateParameters({ parameters }), /configured component vault/);
  parameters.apiPostgresCaBundleSecretUri.value = 'https://kv-kyc-api-acceptance.vault.azure.net/secrets/ca/version-1';
  parameters.migratorPostgresCaBundleSecretUri.value = 'https://kv-kyc-api-acceptance.vault.azure.net/secrets/ca/version-1';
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
  assert.match(runbook, /scan validated bytes[\s\S]*before creating a KYC document row or writing any Blob/i);
  assert.match(runbook, /No authenticated candidate acceptance has passed/);
  assert.match(runbook, /NO-GO/);
  assert.match(runbook, new RegExp(ROOT_SOURCE_COMMIT));
  assert.match(runbook, new RegExp(FE_SOURCE_COMMIT));
  assert.match(runbook, new RegExp(ACR_LOGIN_SERVER.replaceAll('.', '\\.')));
  assert.match(runbook, /scrolithkyccand20261126/);
  assert.match(runbook, /No image from root[\s\S]*was published to either ACR or deployed/i);
});

test('PR 244 frontend commit and lockfiles are fixed while deployment pin remains approved', async () => {
  const proposedFrontend = '97a00403fc2c95ca560731fa1bd8038b704ca391';
  const packageBytes = execFileSync('git', ['-C', 'geezle', 'show', `${proposedFrontend}:package.json`]);
  const lockBytes = execFileSync('git', ['-C', 'geezle', 'show', `${proposedFrontend}:package-lock.json`]);
  const packageHash = createHash('sha256').update(packageBytes).digest('hex').toUpperCase();
  const lockHash = createHash('sha256').update(lockBytes).digest('hex').toUpperCase();
  const gitlink = execFileSync('git', ['ls-tree', 'HEAD', 'geezle'], { encoding: 'utf8' }).trim();
  assert.match(gitlink, new RegExp(`^160000 commit ${proposedFrontend}\\s+geezle$`));
  assert.equal(packageHash, '4ADDF6B7841B61B2614B6A84C79ECBD78ED2B8F745B4ADB0A6309DBC146C8A47');
  assert.equal(lockHash, 'DB7EB4AAAC642E1688939119C000E41A47ADD20F39CAD1A3D18F863E330D0CF1');
  const wrapper = await read('../deploy/azure/kyc-candidate-acceptance.bicep');
  const resources = await read('../deploy/azure/kyc-candidate-acceptance-resources.bicep');
  const runbook = await read('../docs/KYC_CANDIDATE_ACCEPTANCE_RUNBOOK.md');
  assert.match(wrapper, new RegExp(`'${ROOT_SOURCE_COMMIT}'`));
  assert.match(wrapper, new RegExp(`'${FE_SOURCE_COMMIT}'`));
  assert.match(resources, new RegExp(`expectedFrontendSourceCommit = '${FE_SOURCE_COMMIT}'`));
  assert.doesNotMatch(resources, new RegExp(proposedFrontend));
  assert.match(runbook, new RegExp(proposedFrontend));
  assert.match(runbook, /Do not deploy 97a until PR #241 receives exact-head independent review/i);
  assert.match(runbook, /No independent approval is recorded on 97a/i);
});

test('frontend Docker build includes the postinstall helper and exact patch before npm ci', async () => {
  const dockerfile = await read('../deploy/docker/frontend.Dockerfile');
  const dockerignore = await read('../.dockerignore');
  const manifest = JSON.parse(await read('../geezle/package.json'));
  const patch = await read('../geezle/patches/temp+0.9.4.patch');
  const install = dockerfile.indexOf('RUN npm ci');
  assert.equal(manifest.scripts.postinstall, 'node scripts/applyDependencyPatches.cjs');
  assert.ok(dockerfile.indexOf('COPY geezle/scripts/applyDependencyPatches.cjs ./scripts/') < install);
  assert.ok(dockerfile.indexOf('COPY geezle/patches/temp+0.9.4.patch ./patches/') < install);
  assert.match(dockerignore, /^!geezle\/patches\/\r?\n!geezle\/patches\/temp\+0\.9\.4\.patch$/m);
  assert.ok(patch.includes('diff --git a/node_modules/temp/lib/temp.js'));
  assert.ok(dockerfile.indexOf('COPY geezle/ ./') > install);
});

test('backend PR workflow compiles both Bicep entrypoints without cloud credentials', async () => {
  const workflow = await read('../.github/workflows/backend-pr-verification.yml');
  assert.match(workflow, /pull_request:/);
  assert.match(workflow, /permissions:\s+contents:\s+read/);
  assert.match(workflow, /name: Compile candidate KYC Bicep templates[\s\S]*?az bicep build[\s\S]*?kyc-candidate-acceptance\.bicep[\s\S]*?az bicep build[\s\S]*?kyc-candidate-acceptance-resources\.bicep/);
  assert.doesNotMatch(workflow, /azure\/login|id-token:\s*write/);
});

test('runbook separates the current checkpoint from historical scan and Azure evidence', async () => {
  const runbook = await read('../docs/KYC_CANDIDATE_ACCEPTANCE_RUNBOOK.md');
  const current = runbook.match(/## Current verified checkpoint[^\n]*\n([\s\S]*?)\n## Historical checkpoint/);
  assert.ok(current, 'current checkpoint must precede the preserved historical snapshot');
  assert.match(runbook, /^## Current verified checkpoint.*2026-12-11 UTC$/m);
  assert.match(current[1], /PR #244[\s\S]{0,500}6515a054661325da7ae2f82be5973229e8fd33ed/);
  assert.match(current[1], /tested[\s\S]{0,100}370d7f32b534a3465504e69260c72149f4388b3f/);
  assert.match(current[1], /97a00403fc2c95ca560731fa1bd8038b704ca391/);
  assert.match(current[1], /Backend PR Verification #48743111184/);
  assert.match(current[1], /1,491 passed, 0 failed, 12 pending/);
  assert.match(current[1], /Financial-history actual-server HTTP suite[\s\S]*9 passed/);
  assert.match(current[1], /Profile runtime-role integration suite[\s\S]*2[\s\S]*passed/);
  assert.match(current[1], /One explicit placeholder remains skipped/);
  assert.match(current[1], /21 Moderate[\s\S]*glob@7\.2\.3[\s\S]*CVE-2026-144291/);
  assert.match(current[1], /Security-owner disposition is[\s\S]*required/);
  assert.match(current[1], /Five images had zero vulnerabilities[\s\S]*one LOW DS-0026/);
  assert.match(current[1], /validated_scanned_oci_handoffs=6/);
  assert.match(current[1], /OCI index digest[\s\S]*Platform manifest digest[\s\S]*Archive SHA-256/);
  assert.match(current[1], /16487268338[\s\S]*2026-12-25T04:35:08Z/);
  assert.match(current[1], /16487910188[\s\S]*2026-12-18T04:35:09Z/);
  assert.match(current[1], /externalIngress=true[\s\S]*do not call\s+it internet-public/);
  assert.match(current[1], /existing \$200[\s\S]*alert-only, not an\s+incremental cap/);
  assert.match(current[1], /#245:[\s\S]*scan-only run #48713652952 passed/);
  assert.match(current[1], /No submitted\s+approval exists on the exact current head/);
  assert.match(current[1], /unconditioned registry-wide[\s\S]*AcrPush/);
  assert.match(current[1], /Reviewed\/merged proposed pair: none/);
  assert.match(current[1], /Publisher-eligible: no/);
  assert.match(current[1], /Registry-published: no/);
  assert.match(current[1], /Deployed from this source: no/);
  assert.doesNotMatch(current[1], /b3a06fdbb62185e66485d8f3ce90e541ef0f64ae|48637500343|ActivationFailed/);

  assert.match(runbook, /Historical checkpoint.*2026-12-11 Asia\/Singapore \(superseded\)/);
  assert.match(runbook, /b3a06fdbb62185e66485d8f3ce90e541ef0f64ae/);
  assert.match(runbook, /PR #241[\s\S]{0,200}97a00403fc2c95ca560731fa1bd8038b704ca391/);
  assert.match(runbook, /48631972830/);
  assert.match(runbook, /48637500343/);
  assert.match(runbook, /48542965057/);
  assert.match(runbook, /1,488 Jest passed/);
  assert.match(runbook, /12 guarded tests pending/);
  assert.match(runbook, /candidate acceptance NO-GO; production release NO-GO/);
});

test('runbook gives an ancestry-safe review sequence without reapplying superseded patches', async () => {
  const runbook = await read('../docs/KYC_CANDIDATE_ACCEPTANCE_RUNBOOK.md');
  assert.match(runbook, /Proposed PR and source reconciliation order — not executed/);
  assert.match(runbook, /6f9dcbd050a59bf6c4a3f4537f5728267816b411[\s\S]*29 commits ahead and zero behind/);
  assert.match(runbook, /PR #201[\s\S]*conflicting[\s\S]*approvals refer to older commits/);
  assert.match(runbook, /PRs #240 and #242[\s\S]*Do not cherry-pick or reapply/);
  assert.match(runbook, /PR #241[\s\S]*no approval on that exact[\s\S]*source-pin transition/);
  assert.match(runbook, /No PR was retargeted, merged, closed, or approved/);
});
