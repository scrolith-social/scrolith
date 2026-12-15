import { TARGET } from './contract.mjs';

function fixedReadyEndpoint(value) {
  let url;
  try { url = new URL(value); } catch { throw new Error('API readiness endpoint is invalid'); }
  if (url.protocol !== 'https:' || !url.hostname || url.username || url.password || url.port ||
      url.pathname !== '/api/readyz' || url.search || url.hash || url.hostname === 'scrolith.com') {
    throw new Error('API readiness endpoint is not source-pinned');
  }
  if (url.toString() !== value) throw new Error('API readiness endpoint is not canonical');
  return url.toString();
}

/** HTTP 200 on the fixed API readiness endpoint is the health contract. */
export function createApiHealthVerifier({ endpoint, fetchImpl = fetch } = {}) {
  const url = fixedReadyEndpoint(endpoint);
  return Object.freeze({
    async verify({ resourceId, revisionName, imageRef }) {
      if (resourceId?.toLowerCase() !== TARGET.resourceId.toLowerCase() ||
          typeof revisionName !== 'string' || !/^[A-Za-z0-9-]{1,63}$/.test(revisionName) ||
          !new RegExp('^' + TARGET.registry.replaceAll('.', '\\.') + '/' + TARGET.repository + '@sha256:[0-9a-f]{64}$').test(imageRef ?? '')) {
        return { ready: false, healthy: false };
      }
      let response;
      try {
        response = await fetchImpl(url, {
          method: 'GET',
          redirect: 'error',
          signal: AbortSignal.timeout(10_000),
          headers: { accept: 'application/json' },
        });
      } catch {
        return { ready: false, healthy: false };
      }
      try { await response.body?.cancel(); } catch { /* response body is never inspected or logged */ }
      if (response.status !== 200) return { ready: false, healthy: false };
      return { ready: true, healthy: true, imageRef };
    },
  });
}

export { fixedReadyEndpoint };
