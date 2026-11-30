import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import {
  APPROVED_PRODUCTION_CLIENT_ID,
  PRODUCTION_TARGET,
  validateAuthenticatedIdentity,
  validateAuthenticatedTarget,
  validatePreLogin,
  validateRegistryMetadata,
} from './production-inspector-release-guard.mjs';

const clientId = '11111111-2222-3333-4444-555555555555';
const approvedClientId = clientId;
const inputs = {
  clientId,
  approvedClientId,
  tenantId: PRODUCTION_TARGET.tenantId,
  subscriptionId: PRODUCTION_TARGET.subscriptionId,
};
const account = {
  id: PRODUCTION_TARGET.subscriptionId,
  tenantId: PRODUCTION_TARGET.tenantId,
  user: { name: clientId, type: 'servicePrincipal' },
};
const registry = {
  id: PRODUCTION_TARGET.registryResourceId,
  roleAssignmentMode: PRODUCTION_TARGET.roleAssignmentMode,
};

test('pre-login accepts the exact independently pinned test identity', () => {
  assert.doesNotThrow(() => validatePreLogin(inputs));
});

test('pre-login rejects a missing client ID', () => {
  assert.throws(() => validatePreLogin({ ...inputs, clientId: '' }), /client ID is missing/i);
});

test('pre-login rejects an unverified or wrong client ID', () => {
  assert.throws(() => validatePreLogin({ ...inputs, approvedClientId: 'UNVERIFIED' }), /not independently verified/i);
  assert.throws(() => validatePreLogin({ ...inputs, clientId: 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa' }), /does not match/i);
});

test('pre-login rejects missing or wrong tenant', () => {
  assert.throws(() => validatePreLogin({ ...inputs, tenantId: '' }), /tenant ID is missing/i);
  assert.throws(() => validatePreLogin({ ...inputs, tenantId: 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa' }), /does not match/i);
});

test('pre-login rejects missing or wrong subscription', () => {
  assert.throws(() => validatePreLogin({ ...inputs, subscriptionId: '' }), /subscription ID is missing/i);
  assert.throws(() => validatePreLogin({ ...inputs, subscriptionId: 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa' }), /does not match/i);
});

test('post-login identity check verifies tenant, subscription, and service-principal type and client ID', () => {
  assert.doesNotThrow(() => validateAuthenticatedTarget({ ...inputs, account, registry }));
  assert.doesNotThrow(() => validateAuthenticatedIdentity({ ...inputs, account }));
  assert.throws(() => validateAuthenticatedIdentity({ ...inputs, account: { ...account, tenantId: 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa' } }), /tenant ID does not match/i);
  assert.throws(() => validateAuthenticatedIdentity({ ...inputs, account: { ...account, id: 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa' } }), /subscription ID does not match/i);
  assert.throws(() => validateAuthenticatedIdentity({ ...inputs, account: { ...account, user: { ...account.user, type: 'user' } } }), /not authenticated as a service principal/i);
  assert.throws(() => validateAuthenticatedIdentity({ ...inputs, account: { ...account, user: { ...account.user, name: 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa' } } }), /client ID does not match/i);
});

test('post-login rejects a mismatched registry resource ID', () => {
  assert.throws(() => validateRegistryMetadata({ ...registry, id: '/subscriptions/wrong' }), /resource ID does not match/i);
});

test('post-login rejects legacy and missing ACR role-assignment modes', () => {
  assert.throws(() => validateRegistryMetadata({ ...registry, roleAssignmentMode: 'LegacyRegistryPermissions' }), /not using RBAC Registry \+ ABAC/i);
  assert.throws(() => validateRegistryMetadata({ id: registry.id }), /not using RBAC Registry \+ ABAC/i);
});

test('publisher has fail-closed gates before login, registry auth, and push', async () => {
  const workflow = (await readFile(new URL('../.github/workflows/production-inspector-release.yml', import.meta.url), 'utf8')).replaceAll('\r\n', '\n');
  const publisher = workflow.slice(workflow.indexOf('  publish-production-acr:'));
  const preLogin = publisher.indexOf('node scripts/production-inspector-release-guard.mjs pre-login');
  const azureLogin = publisher.indexOf('uses: azure/login@');
  const accountGuard = publisher.indexOf('node scripts/production-inspector-release-guard.mjs post-login-identity');
  const accountShow = publisher.indexOf('az account show');
  const registryShow = publisher.indexOf('az acr show');
  const registryGuard = publisher.indexOf('node scripts/production-inspector-release-guard.mjs post-login-registry');
  const registryAuth = publisher.indexOf('node scripts/production-inspector-acr-auth.mjs');
  const push = publisher.indexOf('skopeo copy --all --preserve-digests');

  assert.ok(preLogin >= 0 && preLogin < azureLogin, 'pre-login guard must precede Azure login');
  assert.ok(azureLogin < accountShow && accountShow < accountGuard, 'account identity must be retrieved then checked');
  assert.ok(accountGuard < registryShow && registryShow < registryGuard, 'identity must pass before querying and checking ACR metadata');
  assert.ok(registryGuard < registryAuth, 'ACR mode and resource checks must precede ACR authentication');
  assert.ok(registryAuth < push, 'direct ACR OAuth authentication must precede push');
  assert.doesNotMatch(publisher, /az acr login(?:\s|$)/, 'publisher must not use the broad Azure CLI registry-login path');
  assert.doesNotMatch(publisher, /az acr repository show/, 'post-push verification must use the repository data plane');
  const authStart = publisher.indexOf('      - name: Exchange an ACR-scoped Entra token for a registry refresh token');
  const authEnd = publisher.indexOf('      - name: Push only the verified OCI artifact');
  const authStep = publisher.slice(authStart, authEnd);
  assert.match(authStep, /set \+x/);
  assert.match(authStep, /az account get-access-token[\s\S]*--resource "\$ACR_AAD_RESOURCE"[\s\S]*> "\$token_file" 2>\/dev\/null/);
  assert.match(authStep, /trap 'rm -f -- "\$token_file"' EXIT/);
  assert.match(authStep, /ACR_AUTH_FILE="\$DOCKER_CONFIG\/config\.json"/);
  assert.doesNotMatch(authStep, /tee|GITHUB_OUTPUT.*(?:token|refresh)/i);
  const cleanupStart = publisher.indexOf('- name: Remove temporary registry credentials and Azure CLI session');
  const cleanupStep = publisher.slice(cleanupStart);
  assert.match(cleanupStep, /if: always\(\)/);
  assert.match(cleanupStep, /rm -f -- "\$RUNNER_TEMP\/acr-access-token" "\$auth_dir\/config\.json"/);
  assert.doesNotMatch(publisher, /set -x/, 'publisher steps must not enable shell tracing');
  assert.match(publisher, /skopeo copy --all --preserve-digests[\s\S]*>\/dev\/null 2>&1/);
  const evidenceStart = publisher.indexOf('      - name: Upload publication digest and post-push scan evidence');
  const evidenceEnd = publisher.indexOf('      - name: Remove temporary registry credentials and Azure CLI session');
  const evidenceUpload = publisher.slice(evidenceStart, evidenceEnd);
  assert.doesNotMatch(evidenceUpload, /DOCKER_CONFIG|acr-access-token|config\.json/);
  assert.match(workflow.slice(0, workflow.indexOf('jobs:')), /publish_to_production_acr:[\s\S]*default:\s*false/);
  assert.match(publisher, /github\.event_name == 'workflow_dispatch'[\s\S]*inputs\.publish_to_production_acr[\s\S]*github\.ref == 'refs\/heads\/main'/);
  assert.match(publisher, /environment:\s*\n      name:\s*production/);
  assert.match(publisher, /permissions:\s*\n      contents:\s*read\n      id-token:\s*write/);
  assert.doesNotMatch(publisher, /EXPECTED_SUBSCRIPTION_ID:\s*\$\{\{\s*vars\.AZURE_SUBSCRIPTION_ID/);
});

test('production target and owner-reported publisher client ID are source-pinned', () => {
  assert.equal(PRODUCTION_TARGET.tenantId, '3d2dc6a0-4ad4-4fa4-8c11-7a26b6bc99e5');
  assert.equal(PRODUCTION_TARGET.subscriptionId, 'd256e51d-950a-4141-9209-462302844a14');
  assert.equal(PRODUCTION_TARGET.registryResourceId, '/subscriptions/d256e51d-950a-4141-9209-462302844a14/resourceGroups/rg-scrolith-sea-prod/providers/Microsoft.ContainerRegistry/registries/scrolithprodsea2026');
  assert.equal(PRODUCTION_TARGET.roleAssignmentMode, 'AbacRepositoryPermissions');
  assert.equal(APPROVED_PRODUCTION_CLIENT_ID, '2d9c3f95-74d6-4de9-83ce-c5b20596e3ec');
});
