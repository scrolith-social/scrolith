import assert from 'node:assert/strict';
import { accessSync, constants, existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';

assert.equal(process.versions.node.split('.')[0], '26', 'Distroless runtime must provide Node 26');
assert.equal(process.getuid?.(), 65532, 'runtime must execute as the pinned non-root UID');
assert.equal(process.getgid?.(), 65532, 'runtime must execute as the pinned non-root GID');
accessSync('/etc/ssl/certs/ca-certificates.crt', constants.R_OK);
for (const prefix of ['/usr', '/usr/local', '/nodejs', '/app']) {
  for (const tool of ['npm', 'npx', 'corepack', 'node-gyp', 'make', 'gcc', 'g++']) {
    assert.equal(existsSync(prefix + '/bin/' + tool), false, 'build tool found in runtime');
  }
  for (const path of ['/lib/node_modules/npm', '/node_modules/npm']) {
    assert.equal(existsSync(prefix + path), false, 'npm CLI tooling must not ship in runtime');
  }
}
const requireFromApp = createRequire('/app/package.json');
for (const name of [
  '@azure/data-tables',
  '@azure/identity',
  '@azure/keyvault-secrets',
  '@azure/storage-blob',
  '@azure/storage-queue',
]) {
  const resolved = requireFromApp.resolve(name);
  await import(pathToFileURL(resolved).href);
}

const { createBrokerHttpServer } = await import(pathToFileURL('/app/src/http-server.mjs').href);
let ready = true;
let oidcCalls = 0;
const server = createBrokerHttpServer({
  service: {
    async prepare() { return { status: 202, operationId: 'synthetic' }; },
    async execute() { return { status: 202, operationId: 'synthetic' }; },
    async status() { return { status: 'synthetic' }; },
  },
  async oidcVerifier(token, route) {
    assert.equal(token, 'synthetic-token');
    assert.equal(route, 'prepare');
    oidcCalls += 1;
    return { subject: 'synthetic' };
  },
  async readiness() { return ready; },
  logger: { warn() {} },
});
await new Promise((resolve, reject) => {
  server.once('error', reject);
  server.listen(0, '127.0.0.1', resolve);
});
const address = server.address();
assert.ok(address && typeof address === 'object' && address.port > 0);
const endpoint = 'http://127.0.0.1:' + address.port;
try {
  const health = await fetch(endpoint + '/healthz');
  assert.equal(health.status, 200);
  assert.deepEqual(await health.json(), { status: 'ok' });
  const readyResponse = await fetch(endpoint + '/readyz');
  assert.equal(readyResponse.status, 200);

  ready = false;
  const unavailable = await fetch(endpoint + '/v1/prepare', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}',
  });
  assert.equal(unavailable.status, 503);
  assert.deepEqual(await unavailable.json(), { error: 'SERVICE_UNAVAILABLE' });
  assert.equal(oidcCalls, 0, 'unready service must reject before OIDC or handler work');

  ready = true;
  const unauthorized = await fetch(endpoint + '/v1/prepare', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}',
  });
  assert.equal(unauthorized.status, 401);
  assert.deepEqual(await unauthorized.json(), { error: 'AUTH_REQUIRED' });
  const authorized = await fetch(endpoint + '/v1/prepare', {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: 'Bearer synthetic-token' },
    body: '{}',
  });
  assert.equal(authorized.status, 202);
  assert.deepEqual(await authorized.json(), { status: 202, operationId: 'synthetic' });
  assert.equal(oidcCalls, 1);
} finally {
  await new Promise(resolve => server.close(resolve));
}
console.log('runtime_smoke=passed; node=' + process.versions.node + '; uid=65532; gid=65532; ca_bundle=readable; azure_sdk_imports=5; healthz=200; readyz=200; fail_closed_unready=503; unauthenticated=401; synthetic_authorized=202');
