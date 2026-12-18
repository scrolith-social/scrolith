import { createPublicKey, createVerify } from 'node:crypto';
import { parseStrictJson } from './canonical-json.mjs';

export const ROUTE_AUDIENCES = Object.freeze({
  prepare: 'api://scrolith/api-promotion/prepare',
  execute: 'api://scrolith/api-promotion/execute',
  status: 'api://scrolith/api-promotion/status',
});

export const ROUTE_POLICIES = Object.freeze({
  prepare: { audience: ROUTE_AUDIENCES.prepare, environment: 'production-api-prepare' },
  execute: { audience: ROUTE_AUDIENCES.execute, environment: 'production-api-promotion' },
  status: { audience: ROUTE_AUDIENCES.status, environment: 'production-api-status' },
});

const ISSUER = 'https://token.actions.githubusercontent.com';
const REPOSITORY = 'scrolith-social/scrolith';
const REPOSITORY_ID = '1154699949';
const OWNER_ID = '343295105';
const MAX_TOKEN_BYTES = 16 * 1024;
const RUN_ID = /^[1-9][0-9]{0,19}$/;
const SHA40 = /^[0-9a-f]{40}$/;

function decodeSegment(segment) {
  if (typeof segment !== 'string' || !/^[A-Za-z0-9_-]+$/.test(segment)) throw new Error('Malformed bearer token');
  return Buffer.from(segment, 'base64url').toString('utf8');
}

function exactPolicyValue(value) {
  return typeof value === 'string' && value.length > 0 && value !== 'UNVERIFIED';
}

export async function verifyGithubActionsToken(token, route, options) {
  const { policy, jwksProvider, replayStore, environmentVerifier, now = Date.now() } = options ?? {};
  if (typeof token !== 'string' || Buffer.byteLength(token, 'utf8') > MAX_TOKEN_BYTES) throw new Error('Invalid bearer token');
  const parts = token.split('.');
  if (parts.length !== 3) throw new Error('Invalid bearer token');

  let header;
  let claims;
  try {
    header = parseStrictJson(decodeSegment(parts[0]), { maxBytes: 2048 });
    claims = parseStrictJson(decodeSegment(parts[1]), { maxBytes: 8192 });
  } catch {
    throw new Error('Malformed bearer token');
  }
  if (!header || header.alg !== 'RS256' || header.typ !== 'JWT' ||
      typeof header.kid !== 'string' || header.kid.length < 1 || header.kid.length > 256 ||
      Object.hasOwn(header, 'crit') || Object.hasOwn(header, 'jku') || Object.hasOwn(header, 'x5u')) {
    throw new Error('Unsupported OIDC token header');
  }

  const routePolicy = ROUTE_POLICIES[route];
  if (!routePolicy || !policy || typeof jwksProvider !== 'function' ||
      typeof replayStore?.consume !== 'function' || typeof environmentVerifier !== 'function') throw new Error('OIDC route is not configured');
  if (!exactPolicyValue(policy.expectedSubject) ||
      !exactPolicyValue(policy.expectedWorkflowRef) ||
      !exactPolicyValue(policy.expectedWorkflowSha) ||
      !exactPolicyValue(policy.expectedEnvironmentId) ||
      policy.expectedAudience !== routePolicy.audience ||
      policy.expectedEnvironment !== routePolicy.environment) {
    throw new Error('OIDC route policy is not independently pinned');
  }

  const nowSeconds = Math.floor(now / 1000);
  if (claims.iss !== ISSUER || claims.aud !== routePolicy.audience ||
      !Number.isSafeInteger(claims.exp) || claims.exp <= nowSeconds || claims.exp > nowSeconds + 600 ||
      !Number.isSafeInteger(claims.iat) || claims.iat > nowSeconds + 60 || nowSeconds - claims.iat > 600 ||
      (claims.nbf !== undefined && (!Number.isSafeInteger(claims.nbf) || claims.nbf > nowSeconds + 60))) {
    throw new Error('OIDC time, issuer, or route audience rejected');
  }
  if (typeof claims.jti !== 'string' || claims.jti.length < 16 || claims.jti.length > 200 ||
      !/^[A-Za-z0-9._:-]+$/.test(claims.jti)) throw new Error('OIDC replay identifier is invalid');

  const required = {
    sub: policy.expectedSubject,
    repository: REPOSITORY,
    repository_id: REPOSITORY_ID,
    repository_owner_id: OWNER_ID,
    workflow_ref: policy.expectedWorkflowRef,
    workflow_sha: policy.expectedWorkflowSha,
    ref: 'refs/heads/main',
    ref_type: 'branch',
    event_name: 'workflow_dispatch',
    environment: routePolicy.environment,
  };
  for (const [key, expected] of Object.entries(required)) {
    if (claims[key] !== expected) throw new Error('OIDC claim policy mismatch: ' + key);
  }

  if (!RUN_ID.test(String(claims.run_id ?? '')) ||
      !Number.isSafeInteger(Number(claims.run_attempt)) || Number(claims.run_attempt) !== 1 ||
      !RUN_ID.test(String(claims.check_run_id ?? '')) ||
      !SHA40.test(claims.workflow_sha) ||
      claims.run_number !== undefined && !RUN_ID.test(String(claims.run_number)) ||
      claims.runner_environment !== undefined && !['github-hosted', 'self-hosted'].includes(claims.runner_environment)) {
    throw new Error('OIDC run identity is invalid');
  }

  const jwks = await jwksProvider();
  const jwk = jwks?.keys?.find(item =>
    item.kid === header.kid && item.kty === 'RSA' && item.use === 'sig' &&
    (!item.alg || item.alg === 'RS256') && (!item.key_ops || item.key_ops.includes('verify')));
  if (!jwk) throw new Error('OIDC signing key is unavailable');

  let verified = false;
  try {
    const publicKey = createPublicKey({ key: jwk, format: 'jwk' });
    const verifier = createVerify('RSA-SHA256');
    verifier.update(parts[0] + '.' + parts[1], 'ascii');
    verifier.end();
    const signature = Buffer.from(parts[2], 'base64url');
    verified = signature.length > 0 && verifier.verify(publicKey, signature);
  } catch {
    verified = false;
  }
  if (!verified) throw new Error('OIDC signature invalid');

  const observedEnvironment = await environmentVerifier(routePolicy.environment);
  if (String(observedEnvironment?.id ?? '') !== String(policy.expectedEnvironmentId) || observedEnvironment?.name !== routePolicy.environment) throw new Error('OIDC environment identity mismatch');
  await replayStore.consume({ route, jti: claims.jti, expiresAt: claims.exp });
  return Object.freeze({
    repository: REPOSITORY,
    repositoryId: REPOSITORY_ID,
    ownerId: OWNER_ID,
    workflowSha: claims.workflow_sha,
    workflowRef: claims.workflow_ref,
    runId: String(claims.run_id),
    runAttempt: 1,
    checkRunId: String(claims.check_run_id),
    jti: claims.jti,
    ref: claims.ref,
    event: claims.event_name,
    environment: claims.environment,
    route,
  });
}

export function createGithubJwksProvider({ fetchImpl = fetch, clock = Date.now, maxAgeMs = 60 * 60_000 } = {}) {
  let cached;
  return async () => {
    if (cached && cached.expiresAt > clock()) return cached.jwks;
    const response = await fetchImpl(ISSUER + '/.well-known/jwks', {
      method: 'GET', redirect: 'error', signal: AbortSignal.timeout(5000),
      headers: { accept: 'application/json' },
    });
    if (!response.ok) throw new Error('OIDC key service unavailable');
    const jwks = await response.json();
    if (!Array.isArray(jwks.keys) || jwks.keys.length === 0) throw new Error('OIDC key set malformed');
    const maxAge = Number(/max-age=(\d+)/i.exec(response.headers.get('cache-control') ?? '')?.[1] ?? 300) * 1000;
    cached = { jwks, expiresAt: clock() + Math.min(maxAge, maxAgeMs) };
    return jwks;
  };
}
