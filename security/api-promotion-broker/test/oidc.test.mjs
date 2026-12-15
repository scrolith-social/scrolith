import test from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync, createSign } from 'node:crypto';
import { ROUTE_POLICIES, ROUTE_AUDIENCES, verifyGithubActionsToken } from '../src/oidc.mjs';

const now = 1_800_000_000_000;
const seconds = Math.floor(now / 1000);
const pair = generateKeyPairSync('rsa', { modulusLength: 2048 });
const jwk = { ...pair.publicKey.export({ format: 'jwk' }), kid: 'test-key', use: 'sig', alg: 'RS256', key_ops: ['verify'] };

function encode(value) { return Buffer.from(JSON.stringify(value)).toString('base64url'); }
function token(overrides = {}) {
  const claims = {
    iss: 'https://token.actions.githubusercontent.com',
    aud: ROUTE_AUDIENCES.prepare,
    sub: 'repo:scrolith-social/scrolith:environment:production-api-prepare',
    repository: 'scrolith-social/scrolith',
    repository_id: '1154699949',
    repository_owner_id: '343295105',
    workflow_ref: 'scrolith-social/scrolith/.github/workflows/api-promotion.yml@refs/heads/main',
    workflow_sha: 'a'.repeat(40),
    ref: 'refs/heads/main',
    ref_type: 'branch',
    event_name: 'workflow_dispatch',
    environment: 'production-api-prepare',
    run_id: '60000000001',
    run_attempt: 1,
    check_run_id: '70000000001',
    jti: 'jti-unique-00000000000000000000001',
    iat: seconds,
    exp: seconds + 300,
    ...overrides,
  };
  const first = encode({ alg: 'RS256', typ: 'JWT', kid: 'test-key' });
  const second = encode(claims);
  const signer = createSign('RSA-SHA256');
  signer.update(first + '.' + second);
  signer.end();
  return first + '.' + second + '.' + signer.sign(pair.privateKey).toString('base64url');
}
function policy(route = 'prepare') {
  const routePolicy = ROUTE_POLICIES[route];
  return {
    expectedSubject: 'repo:scrolith-social/scrolith:environment:' + routePolicy.environment,
    expectedWorkflowRef: 'scrolith-social/scrolith/.github/workflows/api-promotion.yml@refs/heads/main',
    expectedWorkflowSha: 'a'.repeat(40),
    expectedEnvironmentId: 'env-' + route + '-1',
    expectedAudience: routePolicy.audience,
    expectedEnvironment: routePolicy.environment,
  };
}
function options(replay = new Set(), route = 'prepare') {
  const routePolicy = ROUTE_POLICIES[route];
  return {
    policy: policy(route),
    jwksProvider: async () => ({ keys: [jwk] }),
    environmentVerifier: async name => ({ name, id: 'env-' + route + '-1' }),
    replayStore: { async consume({ route, jti }) {
      const key = route + ':' + jti;
      if (replay.has(key)) throw new Error('duplicate replay');
      replay.add(key);
    } },
    now,
  };
}

test('accepts verified exact repository, workflow, branch, event, environment and run-attempt claims', async () => {
  const context = await verifyGithubActionsToken(token(), 'prepare', options());
  assert.equal(context.repositoryId, '1154699949');
  assert.equal(context.runAttempt, 1);
  assert.equal(context.environment, 'production-api-prepare');
});

for (const [label, change] of [
  ['wrong issuer', { iss: 'https://attacker.invalid' }],
  ['wrong audience', { aud: ROUTE_AUDIENCES.execute }],
  ['wrong repository', { repository: 'other/repo' }],
  ['wrong repository id', { repository_id: '1' }],
  ['wrong owner id', { repository_owner_id: '2' }],
  ['wrong workflow ref', { workflow_ref: 'other/.github/workflows/api-promotion.yml@refs/heads/main' }],
  ['wrong workflow SHA', { workflow_sha: 'b'.repeat(40) }],
  ['wrong branch', { ref: 'refs/heads/feature' }],
  ['wrong event', { event_name: 'push' }],
  ['wrong environment', { environment: 'production-api-status' }],
  ['rerun attempt', { run_attempt: 2 }],
  ['expired token', { exp: seconds - 1 }],
]) {
  test('rejects ' + label, async () => {
    await assert.rejects(verifyGithubActionsToken(token(change), 'prepare', options()));
  });
}

test('route audience prevents preparation token use on execute and status', async () => {
  await assert.rejects(verifyGithubActionsToken(token(), 'execute', options(new Set(), 'execute')), /audience/);
  await assert.rejects(verifyGithubActionsToken(token(), 'status', options(new Set(), 'status')), /audience/);
});

test('UNVERIFIED workflow, subject, or environment pins fail before environment lookup', async () => {
  for (const field of ['expectedSubject', 'expectedWorkflowRef', 'expectedWorkflowSha', 'expectedEnvironmentId']) {
    const p = { ...policy(), [field]: 'UNVERIFIED' };
    let read = false;
    await assert.rejects(verifyGithubActionsToken(token(), 'prepare', { ...options(), policy: p, environmentVerifier: async () => { read = true; return { id: 'x', name: 'production-api-prepare' }; } }));
    assert.equal(read, false);
  }
});

test('environment numeric identity is independently checked against repository metadata', async () => {
  await assert.rejects(verifyGithubActionsToken(token(), 'prepare', {
    ...options(), environmentVerifier: async () => ({ id: 'renamed-env', name: 'production-api-prepare' }),
  }), /environment identity/);
});

test('JTI replay storage is consumed only after successful signature and policy verification', async () => {
  const seen = new Set();
  const opts = options(seen);
  await verifyGithubActionsToken(token(), 'prepare', opts);
  await assert.rejects(verifyGithubActionsToken(token(), 'prepare', opts), /duplicate replay/);
  assert.equal(seen.size, 1);
});

test('invalid signature and unsupported JWT header are rejected', async () => {
  const parts = token().split('.');
  const bad = parts[0] + '.' + parts[1] + '.' + Buffer.from('not-a-signature').toString('base64url');
  await assert.rejects(verifyGithubActionsToken(bad, 'prepare', options()), /signature/);
  const badHeader = encode({ alg: 'none', typ: 'JWT', kid: 'test-key' }) + '.' + parts[1] + '.' + parts[2];
  await assert.rejects(verifyGithubActionsToken(badHeader, 'prepare', options()), /header/);
});

test('route policies use distinct audiences and named environments', () => {
  assert.equal(new Set(Object.values(ROUTE_AUDIENCES)).size, 3);
  assert.equal(ROUTE_POLICIES.prepare.environment, 'production-api-prepare');
  assert.equal(ROUTE_POLICIES.execute.environment, 'production-api-promotion');
  assert.equal(ROUTE_POLICIES.status.environment, 'production-api-status');
});
