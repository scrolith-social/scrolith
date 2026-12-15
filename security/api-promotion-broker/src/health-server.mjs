import { createServer } from 'node:http';

function send(response, status, value) {
  const bytes = Buffer.from(JSON.stringify(value));
  response.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': bytes.length,
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
    'referrer-policy': 'no-referrer',
  });
  response.end(bytes);
}

/** Worker-only probe listener; no promotion or status routes are registered. */
export function createWorkerHealthServer({ readiness = async () => false } = {}) {
  return createServer(async (request, response) => {
    const url = new URL(request.url ?? '/', 'http://worker.invalid');
    if (url.search || url.hash || url.username || url.password || request.method !== 'GET') {
      return send(response, 404, { error: 'NOT_FOUND' });
    }
    if (url.pathname === '/healthz') return send(response, 200, { status: 'ok' });
    if (url.pathname === '/readyz') {
      let ready = false;
      try { ready = await readiness(); } catch { ready = false; }
      return send(response, ready ? 200 : 503, { status: ready ? 'ready' : 'not-ready' });
    }
    return send(response, 404, { error: 'NOT_FOUND' });
  });
}
