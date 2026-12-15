import { RUNTIME_PINS } from '../src/runtime-pins.mjs';
import { loadRuntimeConfig } from '../src/runtime-config.mjs';

const controlId = '11111111-1111-4111-8111-111111111111';
const preparationId = '22222222-2222-4222-8222-222222222222';
const executionId = '33333333-3333-4333-8333-333333333333';

export function makeRuntimePins() {
  return {
    ...RUNTIME_PINS,
    securityReleaseBoundary: 'https://github.com/scrolith-social/scrolith/security/broker-release-boundary',
    productionIngressDecision: 'internal-private-runner',
    productionEnvironmentId: '10001',
    productionSubscriptionId: 'd256e51d-950a-4141-9209-462302844a14',
    prepareEnvironmentId: '10002',
    statusEnvironmentId: '10003',
    expectedPromotionWorkflowSha: 'a'.repeat(40),
    controlWorkflowSha: 'd8c6a4b050a86eda3724fe036630d31168054481',
    prepareOidcSubject: 'repo:scrolith-social/scrolith:environment:production-api-prepare',
    executeOidcSubject: 'repo:scrolith-social/scrolith:environment:production-api-promotion',
    statusOidcSubject: 'repo:scrolith-social/scrolith:environment:production-api-status',
    prepareOidcWorkflowRef: 'scrolith-social/scrolith/.github/workflows/api-promotion.yml@refs/heads/main',
    executeOidcWorkflowRef: 'scrolith-social/scrolith/.github/workflows/api-promotion.yml@refs/heads/main',
    statusOidcWorkflowRef: 'scrolith-social/scrolith/.github/workflows/api-promotion.yml@refs/heads/main',
    controlManagedIdentityClientId: controlId,
    preparationManagedIdentityClientId: preparationId,
    executionManagedIdentityClientId: executionId,
    imagePullManagedIdentityClientId: '44444444-4444-4444-8444-444444444444',
    storageResourceId: '/subscriptions/d256e51d-950a-4141-9209-462302844a14/resourceGroups/rg-broker-test/providers/Microsoft.Storage/storageAccounts/scrolithbroker123',
    blobServiceUrl: 'https://scrolithbroker123.blob.core.windows.net/',
    tableServiceUrl: 'https://scrolithbroker123.table.core.windows.net/',
    queueServiceUrl: 'https://scrolithbroker123.queue.core.windows.net/',
    keyVaultUrl: 'https://broker-test.vault.azure.net/',
    operationsTableName: 'operations',
    replayTableName: 'replay',
    preparationQueueName: 'preparation',
    executionQueueName: 'execution',
    auditContainerName: 'promotion-audit',
    githubAppId: '100000',
    githubAppInstallationId: '200000',
    githubAppCredentialVersionUri: 'https://broker-test.vault.azure.net/secrets/github-app-key/aaaaaaaaaaaaaaaaaaaaaaaa',
    requestApprovalEvidenceProvider: 'security-owner-signed-request-attestation-v1',
    requestApprovalAttestationSchema: 'scrolith-api-promotion-approval/v1',
    requestApprovalVerificationKeyId: 'security-owner-ed25519-2026-01',
    requestApprovalVerificationKeyVersionUri: 'https://broker-test.vault.azure.net/secrets/approval-public-key/bbbbbbbbbbbbbbbbbbbbbbbb',
    requestLifetimeMs: 10 * 60_000,
    workerLeaseMs: 30_000,
    armOperationTimeoutMs: 10 * 60_000,
    apiHealthEndpoint: 'https://api-private.example.net/api/readyz',
    auditRetentionDays: '365',
    brokerImageDigest: 'scrolithprodsea2026.azurecr.io/scrolith-tools/api-promotion-broker@sha256:' + 'a'.repeat(64),
    reviewerIds: ['123456'],
  };
}

export function makeRuntimeConfig(component = 'control-api') {
  const pin = makeRuntimePins();
  const identityClientId = component === 'control-api' ? pin.controlManagedIdentityClientId :
    component === 'preparation-worker' ? pin.preparationManagedIdentityClientId : pin.executionManagedIdentityClientId;
  return loadRuntimeConfig({
    pins: pin,
    env: {
      NODE_ENV: 'production', PORT: '8080', BROKER_COMPONENT: component,
      BROKER_MANAGED_IDENTITY_CLIENT_ID: identityClientId,
    },
  });
}
