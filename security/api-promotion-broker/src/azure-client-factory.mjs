import { loadRuntimeConfig } from './runtime-config.mjs';

function canonicalHttpsEndpoint(value, label, suffix) {
  let url;
  try { url = new URL(value); } catch { throw new Error(label + ' is invalid'); }
  if (url.protocol !== 'https:' || !url.hostname.endsWith(suffix) || url.username || url.password || url.port ||
      url.pathname !== '/' || url.search || url.hash) {
    throw new Error(label + ' is not a canonical HTTPS endpoint');
  }
  return url.origin;
}

function assertVerifiedConfig(config) {
  if (!config || !['control-api', 'preparation-worker', 'execution-worker'].includes(config.component) ||
      !config.pins) {
    throw new Error('Azure runtime configuration is not source-pinned');
  }
  const verified = loadRuntimeConfig({
    env: {
      NODE_ENV: 'production',
      PORT: String(config.port),
      BROKER_COMPONENT: config.component,
      BROKER_MANAGED_IDENTITY_CLIENT_ID: config.identityClientId,
    },
    pins: config.pins,
  });
  if (verified.identityClientId !== config.identityClientId) throw new Error('Azure runtime identity differs from its source pin');
}

/** Create OAuth-only SDK clients for one explicitly pinned user-assigned identity. */
export async function createAzureClientBundle(config, { sdk } = {}) {
  assertVerifiedConfig(config);
  const modules = sdk ?? {
    identity: await import('@azure/identity'),
    tables: await import('@azure/data-tables'),
    queues: await import('@azure/storage-queue'),
    blobs: await import('@azure/storage-blob'),
    ...(config.component === 'execution-worker' ? {} : { keyVault: await import('@azure/keyvault-secrets') }),
  };
  const { ManagedIdentityCredential } = modules.identity ?? {};
  const { TableClient } = modules.tables ?? {};
  const { QueueClient } = modules.queues ?? {};
  const { BlobServiceClient } = modules.blobs ?? {};
  const { SecretClient } = modules.keyVault ?? {};
  if (![ManagedIdentityCredential, TableClient, QueueClient, BlobServiceClient].every(value => typeof value === 'function') ||
      config.component !== 'execution-worker' && typeof SecretClient !== 'function') {
    throw new Error('Azure SDK runtime adapters are unavailable');
  }

  const p = config.pins;
  const blobUrl = canonicalHttpsEndpoint(p.blobServiceUrl, 'Blob endpoint', '.blob.core.windows.net');
  const tableUrl = canonicalHttpsEndpoint(p.tableServiceUrl, 'Table endpoint', '.table.core.windows.net');
  const queueUrl = canonicalHttpsEndpoint(p.queueServiceUrl, 'Queue endpoint', '.queue.core.windows.net');
  const vaultUrl = canonicalHttpsEndpoint(p.keyVaultUrl, 'Key Vault endpoint', '.vault.azure.net');
  if (p.operationsTableName !== 'operations' || p.replayTableName !== 'replay' ||
      p.preparationQueueName !== 'preparation' || p.executionQueueName !== 'execution' ||
      p.auditContainerName !== 'promotion-audit') {
    throw new Error('Broker storage object names differ from the reviewed contract');
  }

  const credential = new ManagedIdentityCredential({ clientId: config.identityClientId });
  const resources = [];
  let closed = false;
  try {
    const blobs = new BlobServiceClient(blobUrl, credential);
    resources.push(blobs);
    const operations = new TableClient(tableUrl, p.operationsTableName, credential);
    resources.push(operations);
    const tables = { operations };
    if (config.component === 'control-api') {
      tables.replay = new TableClient(tableUrl, p.replayTableName, credential);
      resources.push(tables.replay);
    }
    const queues = {};
    const queueNames = config.component === 'control-api' ? ['preparation', 'execution'] :
      [config.component === 'preparation-worker' ? 'preparation' : 'execution'];
    for (const kind of queueNames) {
      const queueName = kind === 'preparation' ? p.preparationQueueName : p.executionQueueName;
      queues[kind] = new QueueClient(queueUrl + '/' + queueName, credential);
      resources.push(queues[kind]);
    }
    const keyVault = config.component === 'execution-worker' ? null : new SecretClient(vaultUrl, credential);
    if (keyVault) resources.push(keyVault);
    return Object.freeze({
      component: config.component,
      credential,
      tables: Object.freeze(tables),
      queues: Object.freeze(queues),
      auditContainer: blobs.getContainerClient(p.auditContainerName),
      keyVault,
      async close() {
        if (closed) return;
        closed = true;
        await Promise.allSettled([...resources.reverse().map(client => client.close?.()), credential.close?.()]);
      },
    });
  } catch {
    await Promise.allSettled([...resources.map(client => client.close?.()), credential.close?.()]);
    throw new Error('Azure client initialization failed');
  }
}

/** Read exactly one versioned Key Vault secret; never include values in errors. */
export async function readPinnedSecret(secretClient, versionedSecretUri, expectedVaultUrl) {
  let uri;
  try { uri = new URL(versionedSecretUri); } catch { throw new Error('Versioned secret reference is invalid'); }
  const vault = canonicalHttpsEndpoint(expectedVaultUrl, 'Key Vault endpoint', '.vault.azure.net');
  const match = /^\/secrets\/([A-Za-z0-9-]{1,127})\/([A-Za-z0-9-]{1,64})$/.exec(uri.pathname);
  if (uri.origin !== vault || !match || uri.search || uri.hash || !secretClient?.getSecret) {
    throw new Error('Versioned secret reference does not match the pinned vault');
  }
  let secret;
  try { secret = await secretClient.getSecret(match[1], { version: match[2] }); }
  catch { throw new Error('Pinned secret reference could not be resolved'); }
  if (typeof secret?.value !== 'string' || secret.value.length === 0 || secret.id !== versionedSecretUri) {
    throw new Error('Pinned secret response did not match its versioned reference');
  }
  return secret.value;
}
