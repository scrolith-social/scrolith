import test from 'node:test';
import assert from 'node:assert/strict';
import { createBrokerReadiness } from '../src/runtime-readiness.mjs';
import { CURRENT_IMAGE, makeApp } from './fixtures.mjs';

function table() {
  let queries = 0;
  return {
    get queries() { return queries; },
    async *listEntities(options) {
      queries++;
      assert.equal(options.queryOptions.filter, "PartitionKey eq '__broker_readiness__' and RowKey eq '__not_a_record__'");
    },
  };
}

function dependencies({ component = 'control-api', app = makeApp(), environmentIds = { prepare: '1', execute: '2', status: '3' },
  failTable = false, mismatchEnvironment = false } = {}) {
  const calls = [];
  const operations = table();
  const replay = table();
  const auditWriter = { async verifyLockedRetentionPolicy() { calls.push('audit'); } };
  const queues = { a: { async getProperties() { calls.push('queue'); } } };
  const github = {
    async getEnvironment(_repository, name) {
      calls.push('env:' + name);
      const expected = name === 'production-api-prepare' ? environmentIds.prepare :
        name === 'production-api-promotion' ? environmentIds.execute : environmentIds.status;
      return { name, id: mismatchEnvironment && name === 'production-api-promotion' ? '999' : expected };
    },
  };
  if (failTable) operations.listEntities = async function* () { const error = new Error('table missing'); error.statusCode = 404; throw error; };
  const arm = { async getApiApp() { calls.push('arm'); return app; } };
  const apiHealth = { async verify(input) { calls.push('health'); assert.equal(input.resourceId, app.id); assert.equal(input.revisionName, 'api--current'); assert.equal(input.imageRef, CURRENT_IMAGE); return { ready: true, healthy: true, imageRef: CURRENT_IMAGE }; } };
  const readiness = createBrokerReadiness({ component, auditWriter, tables: { operations, replay }, queues,
    github, environmentIds, githubProbe: async () => true, arm, apiHealth,
    logger: { warn(event) { calls.push(event.event); } } });
  return { readiness, calls, operations, replay };
}

test('readiness performs bounded read-only dependency checks and verifies every control environment identity', async () => {
  const state = dependencies();
  assert.equal(await state.readiness(), true);
  assert.equal(state.operations.queries, 1);
  assert.equal(state.replay.queries, 1);
  assert.deepEqual(state.calls, ['audit', 'queue', 'env:production-api-prepare', 'env:production-api-promotion',
    'env:production-api-status', 'arm', 'health']);
});

test('readiness rejects a missing or unstable API revision before calling the external health endpoint', async () => {
  const state = dependencies({ app: makeApp({ properties: { latestReadyRevisionName: null } }) });
  assert.equal(await state.readiness(), false);
  assert.equal(state.calls.includes('health'), false);
  assert.equal(state.calls.includes('broker_dependency_readiness_failed'), true);
});

test('a 404 from table enumeration is not mistaken for an absent sentinel row', async () => {
  const state = dependencies({ failTable: true });
  assert.equal(await state.readiness(), false);
  assert.equal(state.calls.includes('arm'), false);
});

test('readiness rejects a changed protected GitHub environment ID', async () => {
  const state = dependencies({ mismatchEnvironment: true });
  assert.equal(await state.readiness(), false);
  assert.equal(state.calls.includes('arm'), false);
});

test('preparation-worker checks its pinned publication read path without requiring GitHub environment access', async () => {
  const state = dependencies({ component: 'preparation-worker' });
  assert.equal(await state.readiness(), true);
  assert.equal(state.calls.filter(item => String(item).startsWith('env:')).length, 0);
});
