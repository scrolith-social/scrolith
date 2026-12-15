import test from 'node:test';
import assert from 'node:assert/strict';
import { createWorkerHealthServer } from '../src/health-server.mjs';

async function withServer(readiness, run) {
  const server = createWorkerHealthServer({ readiness });
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
  try { await run('http://127.0.0.1:' + server.address().port); }
  finally { await new Promise(resolve => server.close(resolve)); }
}

test('worker listener exposes only generic liveness/readiness probes', async () => {
  await withServer(async () => true, async base => {
    const health = await fetch(base + '/healthz');
    const ready = await fetch(base + '/readyz');
    const api = await fetch(base + '/v1/execute', { method: 'POST' });
    assert.equal(health.status, 200);
    assert.deepEqual(await health.json(), { status: 'ok' });
    assert.equal(ready.status, 200);
    assert.deepEqual(await ready.json(), { status: 'ready' });
    assert.equal(api.status, 404);
    assert.deepEqual(await api.json(), { error: 'NOT_FOUND' });
  });
});

test('worker readiness maps probe exceptions to a generic 503', async () => {
  await withServer(async () => { throw new Error('sensitive detail'); }, async base => {
    const ready = await fetch(base + '/readyz');
    assert.equal(ready.status, 503);
    assert.deepEqual(await ready.json(), { status: 'not-ready' });
  });
});
