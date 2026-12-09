import http from 'node:http';
import { isIP } from 'node:net';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const DEFAULT_LISTEN_HOST = '127.0.0.1';
const DEFAULT_LISTEN_PORT = 4173;
const DEFAULT_PREVIEW_HOST = '127.0.0.1';
const DEFAULT_PREVIEW_PORT = 4174;
const EXECUTE_PATH = '/api/scrolitha/execute';

const isLoopback = (host) => host === 'localhost' || (isIP(host) === 4 && host.startsWith('127.')) || host === '::1';

export function createIsolatedProxyServer({
  listenHost = DEFAULT_LISTEN_HOST,
  listenPort = DEFAULT_LISTEN_PORT,
  previewHost = DEFAULT_PREVIEW_HOST,
  previewPort = DEFAULT_PREVIEW_PORT,
} = {}) {
  if (!isLoopback(listenHost) || !isLoopback(previewHost)) {
    throw new TypeError('isolated Cypress proxy endpoints must use loopback hosts');
  }
  if (!Number.isInteger(listenPort) || listenPort < 0 || listenPort > 65535) {
    throw new TypeError('isolated Cypress proxy listen port is invalid');
  }
  if (!Number.isInteger(previewPort) || previewPort < 1 || previewPort > 65535) {
    throw new TypeError('isolated Cypress preview port is invalid');
  }

  const server = http.createServer((request, response) => {
    const pathname = new URL(request.url || '/', `http://${DEFAULT_LISTEN_HOST}:${DEFAULT_LISTEN_PORT}`).pathname;
    if (pathname.startsWith('/api/')) {
      request.resume();
      response.setHeader('content-type', 'application/json; charset=utf-8');
      if (request.method === 'POST' && pathname === EXECUTE_PATH) {
        response.writeHead(400);
        response.end(JSON.stringify({
          success: false,
          message: 'Scrolitha execution failed',
          error: 'Tool scope mismatch.',
        }));
        return;
      }
      response.writeHead(404);
      response.end(JSON.stringify({ success: false, message: 'Synthetic local API route not found.' }));
      return;
    }

    const headers = { ...request.headers, host: `${previewHost}:${previewPort}` };
    delete headers.authorization;
    delete headers.cookie;
    delete headers['proxy-authorization'];
    const upstream = http.request({
      host: previewHost,
      port: previewPort,
      method: request.method,
      path: request.url,
      headers,
    }, (upstreamResponse) => {
      const responseHeaders = { ...upstreamResponse.headers };
      delete responseHeaders['set-cookie'];
      response.writeHead(upstreamResponse.statusCode || 502, responseHeaders);
      upstreamResponse.pipe(response);
    });
    upstream.on('error', () => {
      if (!response.headersSent) response.writeHead(502);
      response.end();
    });
    request.pipe(upstream);
  });
  server.requestTimeout = 5_000;
  server.headersTimeout = 5_000;
  return server;
}

const invokedPath = process.argv[1] ? resolve(process.argv[1]) : '';
if (invokedPath && fileURLToPath(import.meta.url) === invokedPath) {
  const server = createIsolatedProxyServer();
  server.on('error', () => {
    process.exitCode = 1;
  });
  server.listen(DEFAULT_LISTEN_PORT, DEFAULT_LISTEN_HOST);
}
