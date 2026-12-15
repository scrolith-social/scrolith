import { createServer } from 'node:http';
import { decodeUtf8Strict, parseStrictJson } from './canonical-json.mjs';

const MAX_BODY = 64 * 1024;
const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const STATUS_PREFIX = '/v1/status/';

function safeLogMethod(method) {
  return ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS'].includes(method) ? method : 'OTHER';
}

function bearer(request) {
  const value = request.headers.authorization;
  if (typeof value !== 'string' || !/^Bearer [A-Za-z0-9._~-]+$/.test(value)) throw new Error('AUTH_REQUIRED');
  return value.slice(7);
}

async function bodyJson(request) {
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > MAX_BODY) throw new Error('BODY_TOO_LARGE');
    chunks.push(chunk);
  }
  return parseStrictJson(decodeUtf8Strict(Buffer.concat(chunks)), { maxBytes: MAX_BODY });
}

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

export function createBrokerHttpServer({ service, oidcVerifier, readiness = async () => true, logger = { warn() {} } }) {
  return createServer(async (request, response) => {
    let routeLabel = 'unmatched';
    try {
      const url = new URL(request.url ?? '/', 'http://broker.invalid');
      const path = url.pathname;
      if (url.username || url.password || url.search || url.hash) return send(response, 400, { error: 'REQUEST_REJECTED' });

      if (request.method === 'GET' && path === '/healthz') return send(response, 200, { status: 'ok' });
      if (request.method === 'GET' && path === '/readyz') {
        try {
          const ready = await readiness();
          return send(response, ready ? 200 : 503, { status: ready ? 'ready' : 'not-ready' });
        } catch {
          return send(response, 503, { status: 'not-ready' });
        }
      }

      let route;
      if (request.method === 'POST' && path === '/v1/prepare') route = 'prepare';
      else if (request.method === 'POST' && path === '/v1/execute') route = 'execute';
      else if (request.method === 'GET' && path.startsWith(STATUS_PREFIX) && UUID_V4.test(path.slice(STATUS_PREFIX.length))) route = 'status';
      else return send(response, 404, { error: 'NOT_FOUND' });
      routeLabel = route === 'status' ? '/v1/status/:id' : '/v1/' + route;

      // A dependency outage blocks privileged route work before OIDC replay
      // consumption, request parsing, durable reservation, or queue submission.
      let ready = false;
      try { ready = await readiness(); } catch { ready = false; }
      if (!ready) return send(response, 503, { error: 'SERVICE_UNAVAILABLE' });

      if (route !== 'status' && request.headers['content-type']?.split(';')[0].trim().toLowerCase() !== 'application/json') {
        return send(response, 415, { error: 'UNSUPPORTED_MEDIA_TYPE' });
      }
      const context = await oidcVerifier(bearer(request), route);
      let result;
      if (route === 'status') {
        result = await service.status(context, path.slice(STATUS_PREFIX.length));
        return result ? send(response, 200, result) : send(response, 404, { error: 'NOT_FOUND' });
      }
      const input = await bodyJson(request);
      result = route === 'prepare' ? await service.prepare(context, input) : await service.execute(context, input);
      return send(response, result.status ?? 200, result);
    } catch (error) {
      const code = error?.message === 'BODY_TOO_LARGE' ? 'BODY_TOO_LARGE' :
        error?.message === 'AUTH_REQUIRED' ? 'AUTH_REQUIRED' : 'REQUEST_REJECTED';
      // Never log headers, bodies, claims, tokens, exception strings, or URLs.
      try {
        logger.warn({ event: 'broker_request_rejected', method: safeLogMethod(request.method), route: routeLabel, code });
      } catch { /* telemetry failure must not change the generic response */ }
      if (!response.headersSent) {
        return send(response, code === 'BODY_TOO_LARGE' ? 413 : code === 'AUTH_REQUIRED' ? 401 : 403, { error: code });
      }
      response.destroy();
    }
  });
}
