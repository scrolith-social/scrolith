import { APPROVED_PUBLICATION, TARGET } from './contract.mjs';
import { REQUIRED_RUNTIME_PIN_KEYS } from './runtime-pins.mjs';

const COMPONENTS = new Set(['control-api', 'preparation-worker', 'execution-worker']);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const HEX_40 = /^[0-9a-f]{40}$/;
const OIDC_SUBJECT = /^repo:scrolith-social(?:@343295105)?\/scrolith(?:@1154699949)?:environment:(production-api-prepare|production-api-promotion|production-api-status)$/;
const SENSITIVE_ENV = /(?:^|_)(?:TOKEN|SECRET|PASSWORD|PASSWD|PRIVATE_KEY|CONNECTION_STRING|STORAGE_KEY|DATABASE_URL|GITHUB_APP_KEY)(?:$|_)/i;
const DYNAMIC_SECURITY_CONFIG = new Set([
  'BROKER_STORAGE_URL', 'BROKER_BLOB_URL', 'BROKER_TABLE_URL', 'BROKER_QUEUE_URL',
  'BROKER_KEY_VAULT_URL', 'BROKER_GITHUB_WORKFLOW_SHA', 'BROKER_APPROVER_IDS',
  'BROKER_APPROVAL_KEY', 'BROKER_INGRESS', 'AZURE_CLIENT_ID', 'AZURE_TENANT_ID',
  'AZURE_CLIENT_SECRET', 'AZURE_FEDERATED_TOKEN_FILE', 'NODE_OPTIONS',
]);
const ALLOWED_BROKER_ENV = new Set(['BROKER_COMPONENT', 'BROKER_MANAGED_IDENTITY_CLIENT_ID']);
const REQUIRED_TABLES = new Set(['operations', 'replay']);
const REQUIRED_QUEUES = new Set(['preparation', 'execution']);

function versionedSecretUri(value, vaultOrigin) {
  let uri;
  try { uri = new URL(value); } catch { return false; }
  return uri.origin === vaultOrigin && /^\/secrets\/[A-Za-z0-9-]{1,127}\/[A-Za-z0-9-]{1,64}$/.test(uri.pathname) &&
    !uri.search && !uri.hash;
}

function secretObjectName(value) {
  try { return new URL(value).pathname.split('/')[2] ?? null; }
  catch { return null; }
}

function storageResource(pins) {
  const match = /^\/subscriptions\/([0-9a-f-]{36})\/resourceGroups\/([A-Za-z0-9_.()-]{1,90})\/providers\/Microsoft\.Storage\/storageAccounts\/([a-z0-9]{3,24})$/i.exec(pins.storageResourceId ?? '');
  if (!match || !UUID.test(match[1])) return null;
  return { subscriptionId: match[1].toLowerCase(), account: match[3].toLowerCase() };
}

function canonicalServiceUrl(value, account, suffix) {
  let url;
  try { url = new URL(value); } catch { return false; }
  return url.protocol === 'https:' && url.hostname === `${account}${suffix}` &&
    !url.username && !url.password && !url.port && url.pathname === '/' && !url.search && !url.hash;
}

function sourceString(value, max) {
  return typeof value === 'string' && value.length > 0 && value.length <= max && !/[\r\n\0]/.test(value);
}

function exactRouteSubject(value, environment) {
  return typeof value === 'string' && value.length <= 256 && OIDC_SUBJECT.exec(value)?.[1] === environment;
}

function boundedPolicyInteger(value, min, max) {
  return Number.isSafeInteger(value) && value >= min && value <= max;
}

function validatePins(pins) {
  const account = storageResource(pins);
  let keyVault;
  let apiHealth;
  try {
    keyVault = new URL(pins.keyVaultUrl);
    apiHealth = new URL(pins.apiHealthEndpoint);
  } catch { throw new Error('Broker endpoint source pins are invalid'); }

  const identityNames = ['controlManagedIdentityClientId', 'preparationManagedIdentityClientId',
    'executionManagedIdentityClientId', 'imagePullManagedIdentityClientId'];
  const valid = account && account.subscriptionId === String(pins.productionSubscriptionId ?? '').toLowerCase() &&
    identityNames.every(key => UUID.test(pins[key] ?? '')) &&
    pins.productionSubscriptionId === TARGET.resourceId.split('/')[2] &&
    /^[1-9][0-9]{0,17}$/.test(pins.githubAppId ?? '') &&
    /^[1-9][0-9]{0,17}$/.test(pins.githubAppInstallationId ?? '') &&
    HEX_40.test(pins.expectedPromotionWorkflowSha ?? '') &&
    HEX_40.test(pins.controlWorkflowSha ?? '') &&
    pins.controlWorkflowSha === APPROVED_PUBLICATION.controlWorkflowSha &&
    exactRouteSubject(pins.prepareOidcSubject, 'production-api-prepare') &&
    exactRouteSubject(pins.executeOidcSubject, 'production-api-promotion') &&
    exactRouteSubject(pins.statusOidcSubject, 'production-api-status') &&
    ['prepare', 'execute', 'status'].every(route => {
      const workflowRef = pins[route + 'OidcWorkflowRef'];
      return workflowRef === 'scrolith-social/scrolith/.github/workflows/api-promotion.yml@refs/heads/main';
    }) &&
    ['productionEnvironmentId', 'prepareEnvironmentId', 'statusEnvironmentId'].every(key => /^[1-9][0-9]{0,17}$/.test(pins[key] ?? '')) &&
    REQUIRED_TABLES.has(pins.operationsTableName) && pins.operationsTableName === 'operations' &&
    REQUIRED_TABLES.has(pins.replayTableName) && pins.replayTableName === 'replay' &&
    REQUIRED_QUEUES.has(pins.preparationQueueName) && pins.preparationQueueName === 'preparation' &&
    REQUIRED_QUEUES.has(pins.executionQueueName) && pins.executionQueueName === 'execution' &&
    pins.auditContainerName === 'promotion-audit' &&
    canonicalServiceUrl(pins.blobServiceUrl, account.account, '.blob.core.windows.net') &&
    canonicalServiceUrl(pins.tableServiceUrl, account.account, '.table.core.windows.net') &&
    canonicalServiceUrl(pins.queueServiceUrl, account.account, '.queue.core.windows.net') &&
    keyVault.protocol === 'https:' && /^[a-z0-9-]{3,24}\.vault\.azure\.net$/i.test(keyVault.hostname) &&
    !keyVault.username && !keyVault.password && !keyVault.port && keyVault.pathname === '/' && !keyVault.search && !keyVault.hash &&
    versionedSecretUri(pins.githubAppCredentialVersionUri, keyVault.origin) &&
    versionedSecretUri(pins.requestApprovalVerificationKeyVersionUri, keyVault.origin) &&
    secretObjectName(pins.githubAppCredentialVersionUri) !== secretObjectName(pins.requestApprovalVerificationKeyVersionUri) &&
    /^[A-Za-z0-9._:-]{1,128}$/.test(pins.requestApprovalVerificationKeyId ?? '') &&
    /^[1-9][0-9]{0,5}$/.test(pins.auditRetentionDays ?? '') && Number(pins.auditRetentionDays) <= 36500 &&
    /^scrolithprodsea2026\.azurecr\.io\/scrolith-tools\/api-promotion-broker@sha256:[0-9a-f]{64}$/.test(pins.brokerImageDigest ?? '') &&
    ['internal-private-runner', 'public-https-strict-oidc'].includes(pins.productionIngressDecision) &&
    /^https:\/\/[^/?#]+\/api\/readyz$/.test(pins.apiHealthEndpoint ?? '') &&
    apiHealth.protocol === 'https:' && !apiHealth.username && !apiHealth.password && !apiHealth.port &&
    apiHealth.pathname === '/api/readyz' && !apiHealth.search && !apiHealth.hash && apiHealth.hostname !== 'scrolith.com' &&
    sourceString(pins.securityReleaseBoundary, 512) &&
    sourceString(pins.requestApprovalEvidenceProvider, 256) &&
    sourceString(pins.requestApprovalAttestationSchema, 128) &&
    pins.requestApprovalEvidenceProvider === 'security-owner-signed-request-attestation-v1' &&
    pins.requestApprovalAttestationSchema === 'scrolith-api-promotion-approval/v1' &&
    boundedPolicyInteger(pins.requestLifetimeMs, 60_000, 10 * 60_000) &&
    boundedPolicyInteger(pins.workerLeaseMs, 5_000, 5 * 60_000) &&
    boundedPolicyInteger(pins.armOperationTimeoutMs, 30_000, 30 * 60_000) &&
    sourceString(pins.prepareOidcSubject, 256) && sourceString(pins.executeOidcSubject, 256) && sourceString(pins.statusOidcSubject, 256) &&
    Array.isArray(pins.reviewerIds) && pins.reviewerIds.length > 0 &&
    pins.reviewerIds.every(id => /^[1-9][0-9]{0,17}$/.test(String(id))) &&
    new Set(pins.reviewerIds.map(String)).size === pins.reviewerIds.length;
  if (!valid) throw new Error('Broker runtime source pin schema or values are invalid');
}

export function unverifiedRuntimePins(pins) {
  if (!pins || typeof pins !== 'object' || Array.isArray(pins)) return [...REQUIRED_RUNTIME_PIN_KEYS];
  return REQUIRED_RUNTIME_PIN_KEYS.filter(key => {
    const value = pins[key];
    if (key === 'reviewerIds') return !Array.isArray(value) || value.length === 0 || value.some(id => !/^[1-9][0-9]{0,17}$/.test(String(id)));
    if (['requestLifetimeMs', 'workerLeaseMs', 'armOperationTimeoutMs'].includes(key)) return !Number.isSafeInteger(value);
    return typeof value !== 'string' || value.length === 0 || value === 'UNVERIFIED';
  });
}

/**
 * Validate configuration against immutable source pins. Runtime variables can
 * select only a service component, its already-pinned managed identity, and a
 * port; they cannot provide endpoints, credentials, workflow policy, or roles.
 */
export function loadRuntimeConfig({ env = process.env, pins } = {}) {
  const unresolved = unverifiedRuntimePins(pins);
  if (unresolved.length) {
    const error = new Error('Broker runtime source pins are unresolved');
    error.code = 'RUNTIME_PINS_UNVERIFIED';
    error.pinNames = unresolved;
    throw error;
  }
  validatePins(pins);

  const component = env.BROKER_COMPONENT;
  if (!COMPONENTS.has(component)) throw new Error('Broker component is invalid');
  const identityPinKey = component === 'control-api' ? 'controlManagedIdentityClientId' :
    component === 'preparation-worker' ? 'preparationManagedIdentityClientId' : 'executionManagedIdentityClientId';
  const identityClientId = env.BROKER_MANAGED_IDENTITY_CLIENT_ID;
  if (!UUID.test(identityClientId ?? '') || identityClientId !== pins[identityPinKey]) {
    throw new Error('Broker managed identity does not match its source pin');
  }
  for (const key of Object.keys(env)) {
    if (SENSITIVE_ENV.test(key) || DYNAMIC_SECURITY_CONFIG.has(key) ||
        (key.startsWith('BROKER_') && !ALLOWED_BROKER_ENV.has(key))) {
      throw new Error('Broker runtime rejects secret-bearing and unpinned configuration');
    }
  }
  if (env.NODE_ENV !== undefined && env.NODE_ENV !== 'production') throw new Error('Broker runtime requires production mode');
  const port = Number(env.PORT ?? '8080');
  if (!Number.isSafeInteger(port) || port < 1024 || port > 65535) throw new Error('Broker port is invalid');

  const frozenPins = Object.freeze({ ...pins, reviewerIds: Object.freeze(pins.reviewerIds.map(String)) });
  return Object.freeze({
    component,
    identityClientId,
    port,
    pins: frozenPins,
    policy: Object.freeze({
      expectedPromotionWorkflowSha: pins.expectedPromotionWorkflowSha,
      expectedPromotionEnvironmentId: pins.productionEnvironmentId,
      expectedPrepareEnvironmentId: pins.prepareEnvironmentId,
      expectedStatusEnvironmentId: pins.statusEnvironmentId,
      allowedReviewerIds: frozenPins.reviewerIds,
      requestApprovalVerificationKeyId: pins.requestApprovalVerificationKeyId,
      requestApprovalAttestationSchema: pins.requestApprovalAttestationSchema,
      requestLifetimeMs: pins.requestLifetimeMs,
      workerLeaseMs: pins.workerLeaseMs,
      armOperationTimeoutMs: pins.armOperationTimeoutMs,
    }),
  });
}
