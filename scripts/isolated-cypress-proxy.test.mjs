import assert from 'node:assert/strict';
import http from 'node:http';
import test from 'node:test';
import { createIsolatedProxyServer } from './isolated-cypress-proxy.mjs';

const listen = async (server) => {
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  return server.address().port;
};

const close = async (server) => {
  if (!server.listening) return;
  await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
};

test('isolated Cypress proxy forwards only static requests to loopback and stubs API calls locally', async (t) => {
  let previewRequests = 0;
  let previewHeaders;
  const preview = http.createServer((request, response) => {
    previewRequests += 1;
    previewHeaders = request.headers;
    response.setHeader('set-cookie', 'must-not-be-forwarded=1');
    response.end('synthetic-preview');
  });
  const previewPort = await listen(preview);
  const proxy = createIsolatedProxyServer({ listenPort: 0, previewPort });
  await listen(proxy);
  t.after(async () => {
    await close(proxy);
    await close(preview);
  });

  const proxyPort = proxy.address().port;
  const staticResponse = await fetch(`http://127.0.0.1:${proxyPort}/`, {
    headers: { authorization: 'synthetic-auth-placeholder', cookie: 'synthetic-cookie=1' },
  });
  assert.equal(staticResponse.status, 200);
  assert.equal(await staticResponse.text(), 'synthetic-preview');
  assert.equal(previewRequests, 1);
  assert.equal(previewHeaders.authorization, undefined);
  assert.equal(previewHeaders.cookie, undefined);
  assert.equal(staticResponse.headers.get('set-cookie'), null);

  const apiResponse = await fetch(`http://127.0.0.1:${proxyPort}/api/test`, { method: 'GET' });
  assert.equal(apiResponse.status, 404);
  assert.match((await apiResponse.json()).message, /Synthetic local API/);
  const executeResponse = await fetch(`http://127.0.0.1:${proxyPort}/api/scrolitha/execute`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ synthetic: true }),
  });
  assert.equal(executeResponse.status, 400);
  assert.equal((await executeResponse.json()).error, 'Tool scope mismatch.');
  assert.equal(previewRequests, 1, 'API and Scrolitha execution calls never reach the preview server');
});

test('isolated Cypress proxy rejects non-loopback endpoints', () => {
  assert.throws(() => createIsolatedProxyServer({ previewHost: 'example.invalid' }), /loopback/);
  assert.throws(() => createIsolatedProxyServer({ listenHost: '0.0.0.0' }), /loopback/);
});
