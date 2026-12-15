import test from 'node:test';
import assert from 'node:assert/strict';
import { createBrokerHttpServer } from '../src/http-server.mjs';

async function withServer(options, run) {
  const server = createBrokerHttpServer(options);
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  try { await run('http://127.0.0.1:' + server.address().port); }
  finally { await new Promise(resolve => server.close(resolve)); }
}

test('health/readiness are generic and failed readiness returns 503', async () => {
  await withServer({ service: {}, oidcVerifier: async () => { throw new Error('unused'); }, readiness: async () => { throw new Error('private detail'); } }, async base => {
    const health = await fetch(base + '/healthz');
    assert.equal(health.status, 200);
    assert.deepEqual(await health.json(), { status: 'ok' });
    const readiness = await fetch(base + '/readyz');
    assert.equal(readiness.status, 503);
    assert.deepEqual(await readiness.json(), { status: 'not-ready' });
  });
});

test('all privileged routes fail closed before authentication, replay, parsing, or service work when dependencies are not ready', async () => {
  let oidcCalls = 0;
  let serviceCalls = 0;
  await withServer({
    service: { async status() { serviceCalls++; }, async prepare() { serviceCalls++; }, async execute() { serviceCalls++; } },
    oidcVerifier: async () => { oidcCalls++; return {}; },
    readiness: async () => false,
  }, async base => {
    const prepare = await fetch(base + '/v1/prepare', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
    const status = await fetch(base + '/v1/status/4a1e66d5-8d41-46f3-9564-438e19a862a1');
    assert.equal(prepare.status, 503);
    assert.equal(status.status, 503);
    assert.deepEqual(await prepare.json(), { error: 'SERVICE_UNAVAILABLE' });
    assert.deepEqual(await status.json(), { error: 'SERVICE_UNAVAILABLE' });
    assert.equal(oidcCalls, 0);
    assert.equal(serviceCalls, 0);
  });
});

test('failure response and structured log contain no token, URL, or exception text', async () => {
  const logs = [];
  await withServer({
    service: {},
    oidcVerifier: async (token, route) => {
      assert.equal(token, 'synthetic.jwt.value');
      assert.equal(route, 'prepare');
      throw new Error('sensitive-exception-text');
    },
    logger: { warn(value) { logs.push(value); } },
  }, async base => {
    const response = await fetch(base + '/v1/prepare', {
      method: 'POST',
      headers: { authorization: 'Bearer synthetic.jwt.value', 'content-type': 'application/json' },
      body: '{}',
    });
    assert.equal(response.status, 403);
    assert.deepEqual(await response.json(), { error: 'REQUEST_REJECTED' });
    assert.deepEqual(logs, [{
      event: 'broker_request_rejected', method: 'POST', route: '/v1/prepare', code: 'REQUEST_REJECTED',
    }]);
    assert.equal(JSON.stringify(logs).includes('sensitive-exception-text'), false);
    assert.equal(JSON.stringify(logs).includes('synthetic.jwt.value'), false);
  });
});

test('status route accepts only UUIDv4 and passes the normalized ID', async () => {
  const observed = [];
  await withServer({
    service: { async status(_context, id) { observed.push(id); return { requestId: id, state: 'COMPLETE' }; } },
    oidcVerifier: async (_token, route) => ({ route }),
  }, async base => {
    const id = '4a1e66d5-8d41-46f3-9564-438e19a862a1';
    const ok = await fetch(base + '/v1/status/' + id, { headers: { authorization: 'Bearer a.b.c' } });
    assert.equal(ok.status, 200);
    assert.deepEqual(observed, [id]);
    const invalid = await fetch(base + '/v1/status/11111111-1111-1111-1111-111111111111', { headers: { authorization: 'Bearer a.b.c' } });
    assert.equal(invalid.status, 404);
  });
});

test('rollback is not an exposed endpoint or service capability', async () => {
  const service = {
    async prepare() { throw new Error('unexpected'); },
    async execute() { throw new Error('unexpected'); },
    async status() { throw new Error('unexpected'); },
  };
  await withServer({ service, oidcVerifier: async () => { throw new Error('unexpected'); } }, async base => {
    const response = await fetch(base + '/v1/rollback', { method: 'POST' });
    assert.equal(response.status, 404);
    assert.equal(typeof service.rollback, 'undefined');
  });
});
