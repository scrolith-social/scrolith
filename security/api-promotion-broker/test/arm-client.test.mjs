import test from 'node:test';
import assert from 'node:assert/strict';
import { ArmContainerAppClient } from '../src/arm-client.mjs';
import { TARGET } from '../src/contract.mjs';
import { appBaseline, buildImageOnlyPatch } from '../src/image-update.mjs';
import { makeApp } from './fixtures.mjs';

const uuid = '4a1e66d5-8d41-46f3-9564-438e19a862a1';

test('preflight reads the fixed resource and submits one image-only merge PATCH', async () => {
  const app = makeApp();
  const baseline = appBaseline(app);
  const image = TARGET.registry + '/' + TARGET.repository + '@sha256:' + '3'.repeat(64);
  const patch = buildImageOnlyPatch(app, image, baseline.sha256);
  const calls = [];
  const client = new ArmContainerAppClient({
    credential: { async getToken(scope) { assert.equal(scope, 'https://management.azure.com/.default'); return { token: 'synthetic-arm-token' }; } },
    fetchImpl: async (url, options) => {
      calls.push({ url, options });
      if (options.method === 'GET') return new Response(JSON.stringify(app), { status: 200, headers: { etag: 'W/"v1"' } });
      return new Response('{}', { status: 202, headers: { 'azure-asyncoperation': 'https://management.azure.com/subscriptions/d256e51d-950a-4141-9209-462302844a14/providers/Microsoft.App/locations/southeastasia/containerAppOperationStatuses/op-1?api-version=2025-07-01' } });
    },
  });
  const result = await client.patchApiImageOnce({ patch, requestId: uuid, expectedBaselineSha256: baseline.sha256 });
  assert.equal(result.status, 'accepted');
  assert.equal(calls.filter(call => call.options.method === 'PATCH').length, 1);
  assert.equal(calls[0].url, 'https://management.azure.com' + TARGET.resourceId + '?api-version=2025-07-01');
  assert.equal(calls.at(-1).options.headers['x-ms-client-request-id'], uuid);
  assert.deepEqual(JSON.parse(calls.at(-1).options.body), patch);
});

test('invalid request identity and stale baseline stop before PATCH', async () => {
  const app = makeApp();
  const baseline = appBaseline(app);
  let patches = 0;
  const client = new ArmContainerAppClient({
    credential: { async getToken() { return { token: 'synthetic-token' }; } },
    fetchImpl: async (_url, options) => {
      if (options.method === 'PATCH') patches++;
      return new Response(JSON.stringify(app), { status: 200, headers: { etag: 'W/"v1"' } });
    },
  });
  const image = TARGET.registry + '/' + TARGET.repository + '@sha256:' + '3'.repeat(64);
  const patch = buildImageOnlyPatch(app, image, baseline.sha256);
  await assert.rejects(client.patchApiImageOnce({ patch, requestId: 'not-a-uuid', expectedBaselineSha256: baseline.sha256 }), /request identity/);
  await assert.rejects(client.patchApiImageOnce({ patch, requestId: uuid, expectedBaselineSha256: '0'.repeat(64) }), /baseline changed/);
  assert.equal(patches, 0);
});

test('operation URL must remain on the exact ARM authority and subscription after patch', async () => {
  const app = makeApp();
  const baseline = appBaseline(app);
  let patches = 0;
  const client = new ArmContainerAppClient({
    credential: { async getToken() { return { token: 'synthetic-token' }; } },
    fetchImpl: async (_url, options) => {
      if (options.method === 'PATCH') {
        patches++;
        return new Response('{}', { status: 202, headers: { location: 'https://attacker.invalid/op' } });
      }
      return new Response(JSON.stringify(app), { status: 200, headers: { etag: 'W/"v1"' } });
    },
  });
  const image = TARGET.registry + '/' + TARGET.repository + '@sha256:' + '3'.repeat(64);
  await assert.rejects(client.patchApiImageOnce({
    patch: buildImageOnlyPatch(app, image, baseline.sha256), requestId: uuid, expectedBaselineSha256: baseline.sha256,
  }), /untrusted operation URL/);
  assert.equal(patches, 1);
});
