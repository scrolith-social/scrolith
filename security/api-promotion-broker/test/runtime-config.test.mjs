import test from 'node:test';
import assert from 'node:assert/strict';
import { RUNTIME_PINS, REQUIRED_RUNTIME_PIN_KEYS } from '../src/runtime-pins.mjs';
import { loadRuntimeConfig, unverifiedRuntimePins } from '../src/runtime-config.mjs';

const id = '11111111-1111-4111-8111-111111111111';

function pins() {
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
    controlManagedIdentityClientId: id,
    preparationManagedIdentityClientId: '22222222-2222-4222-8222-222222222222',
    executionManagedIdentityClientId: '33333333-3333-4333-8333-333333333333',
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

function env(component = 'control-api', identity = pins().controlManagedIdentityClientId, extra = {}) {
  return { NODE_ENV: 'production', PORT: '8080', BROKER_COMPONENT: component,
    BROKER_MANAGED_IDENTITY_CLIENT_ID: identity, ...extra };
}

test('the checked-in production source pins remain closed and enumerate every required pin', () => {
  assert.deepEqual(unverifiedRuntimePins(RUNTIME_PINS), REQUIRED_RUNTIME_PIN_KEYS);
  assert.ok(REQUIRED_RUNTIME_PIN_KEYS.includes('productionSubscriptionId'));
  assert.ok(REQUIRED_RUNTIME_PIN_KEYS.includes('requestApprovalAttestationSchema'));
});

test('validates each runtime component against its own immutable managed identity pin', () => {
  const pin = pins();
  for (const [component, identity] of [
    ['control-api', pin.controlManagedIdentityClientId],
    ['preparation-worker', pin.preparationManagedIdentityClientId],
    ['execution-worker', pin.executionManagedIdentityClientId],
  ]) {
    const config = loadRuntimeConfig({ env: env(component, identity), pins: pin });
    assert.equal(config.component, component);
    assert.equal(config.identityClientId, identity);
    assert.equal(config.port, 8080);
    assert.equal(config.policy.expectedPromotionEnvironmentId, pin.productionEnvironmentId);
    assert.equal(Object.isFrozen(config.pins.reviewerIds), true);
  }
});

test('rejects any missing pin before identity creation or network initialization', () => {
  const pin = pins();
  delete pin.queueServiceUrl;
  assert.throws(() => loadRuntimeConfig({ env: env(), pins: pin }), error =>
    error.code === 'RUNTIME_PINS_UNVERIFIED' && error.pinNames.includes('queueServiceUrl'));
});

test('rejects identity mismatch, unknown components, and invalid port', () => {
  const pin = pins();
  assert.throws(() => loadRuntimeConfig({ env: env('execution-worker'), pins: pin }), /managed identity/);
  assert.throws(() => loadRuntimeConfig({ env: env('admin'), pins: pin }), /component is invalid/);
  assert.throws(() => loadRuntimeConfig({ env: env('control-api', id, { PORT: '80' }), pins: pin }), /port is invalid/);
});

test('binds each OIDC subject to its named environment and fixed workflow', () => {
  const valid = pins();
  valid.prepareOidcSubject = 'repo:scrolith-social@343295105/scrolith@1154699949:environment:production-api-prepare';
  assert.doesNotThrow(() => loadRuntimeConfig({ env: env(), pins: valid }));
  assert.throws(() => loadRuntimeConfig({ env: env(), pins: { ...pins(), prepareOidcSubject: 'repo:scrolith-social/scrolith:environment:production-api-promotion' } }), /source pin schema or values are invalid/);
  assert.throws(() => loadRuntimeConfig({ env: env(), pins: { ...pins(), executeOidcWorkflowRef: 'attacker/workflow@main' } }), /source pin schema or values are invalid/);
});

test('rejects endpoint substitution, cross-account endpoints, and noncanonical URLs', () => {
  for (const change of [
    { blobServiceUrl: 'https://other.blob.core.windows.net/' },
    { tableServiceUrl: 'http://scrolithbroker123.table.core.windows.net/' },
    { queueServiceUrl: 'https://scrolithbroker123.queue.core.windows.net/path' },
    { keyVaultUrl: 'https://broker-test.vault.azure.net.evil.example/' },
    { storageResourceId: '/subscriptions/00000000-0000-4000-8000-000000000000/resourceGroups/rg/providers/Microsoft.Storage/storageAccounts/scrolithbroker123' },
  ]) assert.throws(() => loadRuntimeConfig({ env: env(), pins: { ...pins(), ...change } }), /source pin schema or values are invalid/);
  const crossSubscription = pins();
  crossSubscription.storageResourceId = '/subscriptions/00000000-0000-4000-8000-000000000000/resourceGroups/rg-broker-test/providers/Microsoft.Storage/storageAccounts/scrolithbroker123';
  assert.throws(() => loadRuntimeConfig({ env: env(), pins: crossSubscription }), /source pin schema or values are invalid/);
});

test('requires separately scoped GitHub App and approval-verification secret objects', () => {
  const pin = pins();
  pin.requestApprovalVerificationKeyVersionUri = 'https://broker-test.vault.azure.net/secrets/github-app-key/cccccccccccccccccccccccc';
  assert.throws(() => loadRuntimeConfig({ env: env(), pins: pin }), /source pin schema or values are invalid/);
});

test('rejects wrong target subscription, workflow refs, environment IDs, or unsafe resource names', () => {
  for (const change of [
    { productionSubscriptionId: id },
    { prepareOidcWorkflowRef: 'attacker/workflow@main' },
    { statusEnvironmentId: '0' },
    { auditContainerName: 'other-container' },
    { brokerImageDigest: 'tagged-image:latest' },
    { apiHealthEndpoint: 'https://scrolith.com/api/readyz' },
  ]) assert.throws(() => loadRuntimeConfig({ env: env(), pins: { ...pins(), ...change } }), /source pin schema or values are invalid/);
});

test('rejects runtime secrets and mutable security overrides without echoing names or values', () => {
  for (const key of ['DATABASE_URL', 'GITHUB_APP_PRIVATE_KEY', 'BROKER_APPROVER_IDS', 'AZURE_CLIENT_ID', 'NODE_OPTIONS']) {
    assert.throws(() => loadRuntimeConfig({ env: env('control-api', id, { [key]: 'never-log-this-value' }), pins: pins() }), error => {
      assert.doesNotMatch(error.message, /never-log-this-value|DATABASE_URL|GITHUB_APP_PRIVATE_KEY/);
      return /rejects secret-bearing/.test(error.message);
    });
  }
});
