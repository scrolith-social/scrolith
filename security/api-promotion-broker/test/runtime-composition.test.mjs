import test from 'node:test';
import assert from 'node:assert/strict';
import { createBrokerRuntime, startBrokerRuntime } from '../src/runtime-composition.mjs';
import { makeRuntimeConfig, makeRuntimePins } from './runtime-fixtures.mjs';
import { RUNTIME_PINS } from '../src/runtime-pins.mjs';

function clients(component) {
  const queue = {
    async receiveMessages() { return { receivedMessageItems: [] }; },
    async sendMessage() {},
    async close() {},
  };
  return {
    component,
    credential: {},
    tables: { operations: {}, ...(component === 'control-api' ? { replay: {} } : {}) },
    queues: component === 'control-api' ? { preparation: queue, execution: queue } :
      { [component === 'preparation-worker' ? 'preparation' : 'execution']: queue },
    auditContainer: {},
    keyVault: component === 'execution-worker' ? null : {},
    async close() {},
  };
}

test('startup with source pins unresolved fails before client construction or secret reads', async () => {
  let clientsCreated = 0;
  await assert.rejects(startBrokerRuntime({
    env: { NODE_ENV: 'production', BROKER_COMPONENT: 'control-api', BROKER_MANAGED_IDENTITY_CLIENT_ID: '11111111-1111-4111-8111-111111111111' },
    pins: RUNTIME_PINS,
    async createClients() { clientsCreated++; throw new Error('must not run'); },
  }), error => error.code === 'RUNTIME_PINS_UNVERIFIED');
  assert.equal(clientsCreated, 0);
});

test('composition revalidates a config object before reading Key Vault', async () => {
  let reads = 0;
  const config = makeRuntimeConfig('control-api');
  await assert.rejects(createBrokerRuntime({ ...config, identityClientId: '99999999-9999-4999-8999-999999999999' }, {
    clients: clients('control-api'),
    async secretReader() { reads++; return 'synthetic'; },
  }), /managed identity/);
  assert.equal(reads, 0);
});

test('control API composition reads only pinned Key Vault versions and creates route-bearing service', async () => {
  const config = makeRuntimeConfig('control-api');
  const requested = [];
  const githubClients = [];
  class GithubClient {
    constructor(options) { githubClients.push(options); }
    async getEnvironment(_repo, name) { return { name, id: name === 'production-api-prepare' ? '10002' : name === 'production-api-promotion' ? '10001' : '10003' }; }
    async getRunAttempt() { return {}; }
    async listRunJobs() { return []; }
    async listWorkflowArtifacts() { return []; }
    async downloadArtifactZip() { return Buffer.alloc(0); }
  }
  class ArmClient {
    constructor(options) { assert.equal(options.subscriptionId, config.pins.productionSubscriptionId); }
    async getApiApp() { throw new Error('not called before start'); }
  }
  const runtime = await createBrokerRuntime(config, {
    clients: clients('control-api'),
    async secretReader(_client, uri, vault) { requested.push([uri, vault]); return uri.includes('github-app-key') ? 'private-material' : 'public-key-material'; },
    GithubClient,
    ArmClient,
    fetchImpl: async () => ({ status: 200, headers: new Headers({ 'cache-control': 'max-age=300' }), async json() { return { keys: [] }; } }),
    logger: { info() {}, warn() {} },
  });
  assert.deepEqual(requested, [
    [config.pins.githubAppCredentialVersionUri, config.pins.keyVaultUrl],
    [config.pins.requestApprovalVerificationKeyVersionUri, config.pins.keyVaultUrl],
  ]);
  assert.equal(githubClients.length, 1);
  assert.equal(githubClients[0].privateKeyPem, 'private-material');
  assert.equal(typeof runtime.service.prepare, 'function');
  assert.equal(typeof runtime.service.execute, 'function');
  assert.equal(typeof runtime.service.status, 'function');
  assert.equal(typeof runtime.service.rollback, 'undefined');
  assert.equal(runtime.worker.component, 'control-outbox');
  assert.equal(runtime.server.listening, false);
});

test('execution-worker composition has no GitHub or Key Vault capability', async () => {
  const config = makeRuntimeConfig('execution-worker');
  let secrets = 0;
  let github = 0;
  class GithubClient { constructor() { github++; } }
  const runtime = await createBrokerRuntime(config, {
    clients: clients('execution-worker'),
    async secretReader() { secrets++; return 'unused'; },
    GithubClient,
    ArmClient: class { async getApiApp() { throw new Error('not called before start'); } },
    logger: { info() {}, warn() {} },
  });
  assert.equal(secrets, 0);
  assert.equal(github, 0);
  assert.equal(runtime.worker.component, 'execution-worker');
  assert.equal(runtime.server.listening, false);
});

test('source pin identity binding is specific to the component selected by the runtime', () => {
  const pins = makeRuntimePins();
  assert.equal(pins.controlManagedIdentityClientId, '11111111-1111-4111-8111-111111111111');
  assert.equal(pins.preparationManagedIdentityClientId, '22222222-2222-4222-8222-222222222222');
  assert.equal(pins.executionManagedIdentityClientId, '33333333-3333-4333-8333-333333333333');
  assert.equal(Object.values(RUNTIME_PINS).includes('UNVERIFIED'), true);
});
