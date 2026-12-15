import test from 'node:test';
import assert from 'node:assert/strict';
import { createOfflineReferenceRuntime } from '../src/offline-reference-runtime.mjs';

function fixtures() {
  const calls = [];
  const service = {
    async prepare(context, input) { calls.push({ operation: 'prepare', context, input }); return { status: 202, requestId: 'offline-request' }; },
    async execute(context, input) { calls.push({ operation: 'execute', context, input }); return { status: 202, requestId: input.requestId }; },
    async status(context, id) { calls.push({ operation: 'status', context, id }); return { requestId: id, state: 'AWAITING_APPROVAL' }; },
  };
  const tokens = [
    { token: 'offline-fixture-token-prepare', route: 'prepare', context: { principal: 'synthetic-reviewer' } },
    { token: 'offline-fixture-token-status', route: 'status', context: { principal: 'synthetic-reviewer' } },
  ];
  return { calls, service, tokens };
}

test('offline reference runtime is explicit, fixture-only, and loopback-bound', async () => {
  const { calls, service, tokens } = fixtures();
  assert.throws(() => createOfflineReferenceRuntime({ mode: 'production', service, fixtures: tokens }), /offline-test mode/);
  await assert.rejects(
    createOfflineReferenceRuntime({ mode: 'offline-test', service, fixtures: tokens }).listen({ host: '0.0.0.0' }),
    /loopback only/,
  );

  const runtime = createOfflineReferenceRuntime({ mode: 'offline-test', service, fixtures: tokens });
  const address = await runtime.listen();
  assert.equal(address.host, '127.0.0.1');
  try {
    const health = await fetch(`http://${address.host}:${address.port}/healthz`);
    assert.equal(health.status, 200);
    assert.deepEqual(await health.json(), { status: 'ok' });

    const accepted = await fetch(`http://${address.host}:${address.port}/v1/prepare`, {
      method: 'POST',
      headers: { authorization: 'Bearer offline-fixture-token-prepare', 'content-type': 'application/json' },
      body: '{"synthetic":true}',
    });
    assert.equal(accepted.status, 202);
    assert.equal(calls[0].operation, 'prepare');
    assert.deepEqual(calls[0].context, { principal: 'synthetic-reviewer' });
    assert.deepEqual({ ...calls[0].input }, { synthetic: true });

    const rejected = await fetch(`http://${address.host}:${address.port}/v1/prepare`, {
      method: 'POST',
      headers: { authorization: 'Bearer unregistered-offline-token', 'content-type': 'application/json' },
      body: '{}',
    });
    assert.equal(rejected.status, 403);
    assert.deepEqual(await rejected.json(), { error: 'REQUEST_REJECTED' });
    assert.equal(calls.length, 1);
  } finally {
    await runtime.close();
  }
});

test('offline runtime rejects malformed, duplicated, and cross-route fixtures', async () => {
  const { service, tokens } = fixtures();
  assert.throws(() => createOfflineReferenceRuntime({ mode: 'offline-test', service, fixtures: [{ ...tokens[0], token: 'short' }] }), /invalid/);
  assert.throws(() => createOfflineReferenceRuntime({ mode: 'offline-test', service, fixtures: [tokens[0], tokens[0]] }), /duplicated/);

  const runtime = createOfflineReferenceRuntime({ mode: 'offline-test', service, fixtures: tokens });
  const address = await runtime.listen();
  try {
    const response = await fetch(`http://${address.host}:${address.port}/v1/prepare`, {
      method: 'POST',
      headers: { authorization: 'Bearer offline-fixture-token-status', 'content-type': 'application/json' },
      body: '{}',
    });
    assert.equal(response.status, 403);
  } finally {
    await runtime.close();
  }
});
