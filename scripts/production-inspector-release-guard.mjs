import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

// These values are reviewed source controls. Never derive the expected identity
// or target from the same mutable GitHub variable supplied to azure/login.
export const PRODUCTION_TARGET = Object.freeze({
  tenantId: '3d2dc6a0-4ad4-4fa4-8c11-7a26b6bc99e5',
  subscriptionId: 'd256e51d-950a-4141-9209-462302844a14',
  registryResourceId: '/subscriptions/d256e51d-950a-4141-9209-462302844a14/resourceGroups/rg-scrolith-sea-prod/providers/Microsoft.ContainerRegistry/registries/scrolithprodsea2026',
  roleAssignmentMode: 'AbacRepositoryPermissions',
});

// The production publisher app/client ID has not been independently verified.
// Keep publication blocked until a reviewed source change replaces this sentinel.
export const APPROVED_PRODUCTION_CLIENT_ID = '2d9c3f95-74d6-4de9-83ce-c5b20596e3ec';

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function requireUuid(label, value) {
  if (typeof value !== 'string' || !UUID_PATTERN.test(value)) {
    throw new Error(`${label} is missing or is not a valid UUID.`);
  }
}

function requireEqual(label, actual, expected) {
  if (typeof actual !== 'string' || actual.toLowerCase() !== expected.toLowerCase()) {
    throw new Error(`${label} does not match the source-pinned production value.`);
  }
}

function requireApprovedClientId(approvedClientId) {
  if (typeof approvedClientId !== 'string' || !UUID_PATTERN.test(approvedClientId)) {
    throw new Error('The dedicated production publisher client ID is not independently verified and pinned.');
  }
}

export function validatePreLogin({
  clientId,
  tenantId,
  subscriptionId,
  approvedClientId = APPROVED_PRODUCTION_CLIENT_ID,
} = {}) {
  requireUuid('Production client ID', clientId);
  requireUuid('Production tenant ID', tenantId);
  requireUuid('Production subscription ID', subscriptionId);
  requireEqual('Production tenant ID', tenantId, PRODUCTION_TARGET.tenantId);
  requireEqual('Production subscription ID', subscriptionId, PRODUCTION_TARGET.subscriptionId);
  requireApprovedClientId(approvedClientId);
  requireEqual('Production client ID', clientId, approvedClientId);
}

export function validateAuthenticatedIdentity({
  clientId,
  tenantId,
  subscriptionId,
  approvedClientId = APPROVED_PRODUCTION_CLIENT_ID,
  account,
} = {}) {
  validatePreLogin({ clientId, tenantId, subscriptionId, approvedClientId });

  if (!account || typeof account !== 'object') {
    throw new Error('Azure CLI account identity is missing or malformed.');
  }
  requireEqual('Authenticated tenant ID', account.tenantId, PRODUCTION_TARGET.tenantId);
  requireEqual('Authenticated subscription ID', account.id, PRODUCTION_TARGET.subscriptionId);
  if (account.user?.type !== 'servicePrincipal') {
    throw new Error('Azure CLI is not authenticated as a service principal.');
  }
  requireEqual('Authenticated service-principal client ID', account.user?.name, approvedClientId);
}

export function validateRegistryMetadata(registry) {
  if (!registry || typeof registry !== 'object') {
    throw new Error('Azure Container Registry metadata is missing or malformed.');
  }
  requireEqual('Azure Container Registry resource ID', registry.id, PRODUCTION_TARGET.registryResourceId);
  if (registry.roleAssignmentMode !== PRODUCTION_TARGET.roleAssignmentMode) {
    throw new Error('Azure Container Registry is not using RBAC Registry + ABAC Repository Permissions.');
  }
}

export function validateAuthenticatedTarget(options = {}) {
  validateAuthenticatedIdentity(options);
  validateRegistryMetadata(options.registry);
}

function readOption(args, name) {
  const index = args.indexOf(name);
  if (index < 0 || !args[index + 1]) throw new Error(`Required option ${name} is missing.`);
  return args[index + 1];
}

async function readJson(path) {
  try {
    return JSON.parse(await readFile(path, 'utf8'));
  } catch {
    throw new Error('Azure identity or registry metadata is missing or invalid JSON.');
  }
}

async function main() {
  try {
    const [phase, ...args] = process.argv.slice(2);
    const inputs = {
      clientId: process.env.AZURE_CLIENT_ID,
      tenantId: process.env.AZURE_TENANT_ID,
      subscriptionId: process.env.AZURE_SUBSCRIPTION_ID,
    };

    if (phase === 'pre-login') {
      validatePreLogin(inputs);
      console.log('Production OIDC inputs match the independently pinned target.');
      return;
    }

    if (phase === 'post-login-identity') {
      const account = await readJson(readOption(args, '--account'));
      validateAuthenticatedIdentity({ ...inputs, account });
      console.log('Authenticated service principal, tenant, and subscription verified.');
      return;
    }

    if (phase === 'post-login-registry') {
      const registry = await readJson(readOption(args, '--registry'));
      validateRegistryMetadata(registry);
      console.log('Exact ACR resource and ABAC repository permission mode verified.');
      return;
    }

    throw new Error('Expected pre-login, post-login-identity, or post-login-registry validation phase.');
  } catch (error) {
    console.error(`Production inspector release blocked: ${error.message}`);
    process.exitCode = 1;
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  await main();
}
