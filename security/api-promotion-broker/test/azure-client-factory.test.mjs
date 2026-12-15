import test from 'node:test';
import assert from 'node:assert/strict';
import { createAzureClientBundle, readPinnedSecret } from '../src/azure-client-factory.mjs';
import { makeRuntimeConfig } from './runtime-fixtures.mjs';
import { RUNTIME_PINS } from '../src/runtime-pins.mjs';

function fakeSdk() {
  const calls = [];
  class ManagedIdentityCredential {
    constructor(options) { calls.push(['credential', options]); }
    async close() { calls.push(['credential-close']); }
  }
  class TableClient {
    constructor(...args) { calls.push(['table', ...args]); }
    async close() { calls.push(['table-close']); }
  }
  class QueueClient {
    constructor(...args) { calls.push(['queue', ...args]); }
    async close() { calls.push(['queue-close']); }
  }
  class BlobServiceClient {
    constructor(...args) { calls.push(['blob', ...args]); }
    getContainerClient(name) { calls.push(['container', name]); return { name }; }
    async close() { calls.push(['blob-close']); }
  }
  class SecretClient {
    constructor(...args) { calls.push(['vault', ...args]); }
    async close() { calls.push(['vault-close']); }
  }
  return { calls, sdk: { identity: { ManagedIdentityCredential }, tables: { TableClient }, queues: { QueueClient }, blobs: { BlobServiceClient }, keyVault: { SecretClient } } };
}

test('builds separate OAuth-only clients for source-pinned service endpoints and identity', async () => {
  const { calls, sdk } = fakeSdk();
  const config = makeRuntimeConfig('control-api');
  const bundle = await createAzureClientBundle(config, { sdk });
  assert.deepEqual(calls[0], ['credential', { clientId: config.identityClientId }]);
  assert.deepEqual(calls.find(call => call[0] === 'table').slice(1), [new URL(config.pins.tableServiceUrl).origin, 'operations', bundle.credential]);
  assert.deepEqual(calls.find(call => call[0] === 'queue').slice(1), [new URL(config.pins.queueServiceUrl).origin + '/preparation', bundle.credential]);
  assert.deepEqual(calls.find(call => call[0] === 'container'), ['container', 'promotion-audit']);
  assert.equal(bundle.keyVault !== null, true);
  await bundle.close();
  assert.equal(calls.some(call => call[0] === 'credential-close'), true);
});

test('execution worker receives no Key Vault client and remains on its own identity', async () => {
  const { calls, sdk } = fakeSdk();
  const config = makeRuntimeConfig('execution-worker');
  const bundle = await createAzureClientBundle(config, { sdk });
  assert.equal(bundle.keyVault, null);
  assert.deepEqual(calls[0], ['credential', { clientId: config.identityClientId }]);
});

test('rejects unresolved or altered runtime pins before constructing any cloud client', async () => {
  const { calls, sdk } = fakeSdk();
  await assert.rejects(createAzureClientBundle({ component: 'control-api', identityClientId: '11111111-1111-4111-8111-111111111111', port: 8080, pins: RUNTIME_PINS }, { sdk }), /pins are unresolved/);
  assert.equal(calls.length, 0);
  const config = makeRuntimeConfig();
  await assert.rejects(createAzureClientBundle({ ...config, identityClientId: '99999999-9999-4999-8999-999999999999' }, { sdk }), /managed identity/);
  assert.equal(calls.length, 0);
});

test('reads only the exact source-pinned Key Vault secret version and returns no secret in failures', async () => {
  const uri = 'https://broker-test.vault.azure.net/secrets/key/aaaaaaaaaaaaaaaaaaaaaaaa';
  let request;
  const client = { async getSecret(name, options) { request = [name, options]; return { id: uri, value: 'synthetic-private-key' }; } };
  assert.equal(await readPinnedSecret(client, uri, 'https://broker-test.vault.azure.net/'), 'synthetic-private-key');
  assert.deepEqual(request, ['key', { version: 'aaaaaaaaaaaaaaaaaaaaaaaa' }]);
  await assert.rejects(readPinnedSecret(client, 'https://other.vault.azure.net/secrets/key/aaaaaaaaaaaaaaaaaaaaaaaa', 'https://broker-test.vault.azure.net/'), /does not match/);
  await assert.rejects(readPinnedSecret(client, uri + '?version=latest', 'https://broker-test.vault.azure.net/'), /does not match/);
  await assert.rejects(readPinnedSecret({ async getSecret() { throw new Error('synthetic-private-key'); } }, uri, 'https://broker-test.vault.azure.net/'), error => {
    assert.equal(error.message.includes('synthetic-private-key'), false);
    return /could not be resolved/.test(error.message);
  });
});
