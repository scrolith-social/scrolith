import test from 'node:test';
import assert from 'node:assert/strict';
import { createApiHealthVerifier, fixedReadyEndpoint } from '../src/health-adapters.mjs';
import { TARGET } from '../src/contract.mjs';

const imageRef = TARGET.registry + '/' + TARGET.repository + '@sha256:' + 'a'.repeat(64);

test('health verifier uses only the fixed HTTPS ready endpoint and exact app/image identities', async () => {
  const calls = [];
  const verifier = createApiHealthVerifier({ endpoint: 'https://api.private.example/api/readyz', fetchImpl: async (url, options) => {
    calls.push([url, options]);
    return { status: 200, body: { cancel: async () => {} } };
  } });
  const result = await verifier.verify({ resourceId: TARGET.resourceId, revisionName: 'api--abc', imageRef });
  assert.deepEqual(result, { ready: true, healthy: true, imageRef });
  assert.equal(calls.length, 1);
  assert.equal(calls[0][0], 'https://api.private.example/api/readyz');
  assert.equal(calls[0][1].method, 'GET');
  assert.equal(calls[0][1].redirect, 'error');
  assert.equal(calls[0][1].headers.accept, 'application/json');
});

test('health verifier rejects wrong target, mutable image, failed status, and network errors', async () => {
  const verifier = createApiHealthVerifier({ endpoint: 'https://api.private.example/api/readyz', fetchImpl: async () => ({ status: 503 }) });
  assert.deepEqual(await verifier.verify({ resourceId: '/wrong', revisionName: 'api--abc', imageRef }), { ready: false, healthy: false });
  assert.deepEqual(await verifier.verify({ resourceId: TARGET.resourceId, revisionName: 'api--abc', imageRef: 'repo:latest' }), { ready: false, healthy: false });
  assert.deepEqual(await verifier.verify({ resourceId: TARGET.resourceId, revisionName: 'api--abc', imageRef }), { ready: false, healthy: false });
  const failed = createApiHealthVerifier({ endpoint: 'https://api.private.example/api/readyz', fetchImpl: async () => { throw new Error('sensitive'); } });
  assert.deepEqual(await failed.verify({ resourceId: TARGET.resourceId, revisionName: 'api--abc', imageRef }), { ready: false, healthy: false });
});

test('ready endpoint parser rejects public production host and URL substitutions', () => {
  assert.equal(fixedReadyEndpoint('https://api.private.example/api/readyz'), 'https://api.private.example/api/readyz');
  for (const value of ['http://api.private.example/api/readyz', 'https://scrolith.com/api/readyz',
    'https://user@api.private.example/api/readyz', 'https://api.private.example:443/api/readyz',
    'https://api.private.example/api/readyz?x=1', 'https://api.private.example/other']) {
    assert.throws(() => fixedReadyEndpoint(value));
  }
});
