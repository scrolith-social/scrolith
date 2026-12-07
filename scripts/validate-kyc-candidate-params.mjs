#!/usr/bin/env node

import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const WORKLOAD_ACK = 'DEPLOY_KYC_CANDIDATE_WORKLOADS';
const WORKLOAD_ACR_PULL_ACK = 'USE_VERIFIED_KYC_WORKLOAD_ACR_PULL';
const POSTGRES_TLS_ACK = 'VERIFY_FULL_CANDIDATE_POSTGRES_TLS';
const ACR_ACCESS_ACK = 'UPDATE_KYC_CANDIDATE_ACR_ABAC';
const EXPECTED_FRONTEND_SOURCE_COMMIT = '4ba640f1ce7eb5fd6eda81030d4567e0ca4feb9e';
const EXPECTED_ROOT_SOURCE_COMMIT = 'c45ae40c8f054abd35c8698f838056be9122663d';
const EXPECTED_CANDIDATE_ENVIRONMENT_DOMAIN = 'greenstone-a48e47cf.southeastasia.azurecontainerapps.io';
const DIGEST_KEYS = [
  'apiImageDigestHex',
  'migratorImageDigestHex',
  'frontendImageDigestHex',
  'clamAvImageDigestHex',
  'scannerBridgeImageDigestHex',
  'redisImageDigestHex'
];
const SECRET_URI_KEYS = [
  'runtimeDatabaseUrlSecretUri',
  'apiPostgresCaBundleSecretUri',
  'jwtSecretUri',
  'scannerClientCaSecretUri',
  'scannerClientCertificateSecretUri',
  'scannerClientPrivateKeySecretUri',
  'scannerServerCertificateSecretUri',
  'scannerServerPrivateKeySecretUri',
  'scannerClientAuthoritySecretUri',
  'migratorDatabaseUrlSecretUri',
  'migratorPostgresCaBundleSecretUri'
];
const VAULT_URI_GROUPS = [
  {
    vaultKey: 'apiVaultName',
    uriKeys: [
      'runtimeDatabaseUrlSecretUri', 'apiPostgresCaBundleSecretUri', 'jwtSecretUri', 'scannerClientCaSecretUri',
      'scannerClientCertificateSecretUri', 'scannerClientPrivateKeySecretUri'
    ]
  },
  {
    vaultKey: 'scannerVaultName',
    uriKeys: [
      'scannerServerCertificateSecretUri', 'scannerServerPrivateKeySecretUri',
      'scannerClientAuthoritySecretUri'
    ]
  },
  { vaultKey: 'migratorVaultName', uriKeys: ['migratorDatabaseUrlSecretUri', 'migratorPostgresCaBundleSecretUri'] }
];
const ALLOWED_KEYS = new Set([
  'deployWorkloads', 'workloadApproval', 'workloadAcrPullAccessApproval', 'postgresTlsVerificationApproval',
  'configureCandidateAcrRepositoryAccess', 'acrRepositoryAccessApproval',
  'candidateEnvironmentDomain',
  'apiVaultName', 'scannerVaultName', 'migratorVaultName',
  'frontendSourceCommit',
  'rootSourceCommit',
  ...DIGEST_KEYS,
  ...SECRET_URI_KEYS
]);

function paramValue(parameters, name) {
  const entry = parameters[name];
  if (!entry || typeof entry !== 'object' || !Object.hasOwn(entry, 'value')) {
    return undefined;
  }
  return entry.value;
}

function isVersionedKeyVaultSecretUri(value) {
  if (typeof value !== 'string' || value.length > 2048) return false;
  try {
    const url = new URL(value);
    const path = url.pathname.split('/').filter(Boolean);
    return url.protocol === 'https:' &&
      /^[a-z0-9-]+\.vault\.azure\.net$/i.test(url.hostname) &&
      !url.username && !url.password && !url.port && !url.search && !url.hash &&
      path.length === 3 && path[0] === 'secrets' &&
      /^[A-Za-z0-9-]+$/.test(path[1]) && /^[A-Za-z0-9-]+$/.test(path[2]);
  } catch {
    return false;
  }
}

export function validateCandidateParameters(document) {
  const parameters = document?.parameters;
  if (!parameters || typeof parameters !== 'object' || Array.isArray(parameters)) {
    throw new Error('Parameter document must contain an object named parameters.');
  }

  for (const key of Object.keys(parameters)) {
    if (!ALLOWED_KEYS.has(key)) {
      throw new Error('Parameter document contains an unapproved parameter name.');
    }
  }

  const vaultNames = ['apiVaultName', 'scannerVaultName', 'migratorVaultName']
    .map((key) => paramValue(parameters, key));
  if (vaultNames.some((value) => typeof value !== 'string' || !/^[A-Za-z][A-Za-z0-9-]{1,22}[A-Za-z0-9]$/.test(value)) ||
      new Set(vaultNames).size !== vaultNames.length) {
    throw new Error('Three distinct valid candidate Key Vault names are required.');
  }

  const deployWorkloads = paramValue(parameters, 'deployWorkloads') ?? false;
  if (typeof deployWorkloads !== 'boolean') {
    throw new Error('deployWorkloads must be a boolean.');
  }
  const configureAcrAccess = paramValue(parameters, 'configureCandidateAcrRepositoryAccess') ?? false;
  if (typeof configureAcrAccess !== 'boolean') {
    throw new Error('configureCandidateAcrRepositoryAccess must be a boolean.');
  }
  if (configureAcrAccess && paramValue(parameters, 'acrRepositoryAccessApproval') !== ACR_ACCESS_ACK) {
    throw new Error('The separate candidate ACR repository-access acknowledgment is missing.');
  }
  if (!deployWorkloads) {
    return configureAcrAccess
      ? { workloadDeploymentReady: false, acrRepositoryAccessReady: true }
      : { workloadDeploymentReady: false };
  }

  if (paramValue(parameters, 'workloadApproval') !== WORKLOAD_ACK) {
    throw new Error('Workload deployment acknowledgment is missing.');
  }

  if (paramValue(parameters, 'workloadAcrPullAccessApproval') !== WORKLOAD_ACR_PULL_ACK) {
    throw new Error('The existing workload ACR pull-access acknowledgment is missing.');
  }

  if (paramValue(parameters, 'postgresTlsVerificationApproval') !== POSTGRES_TLS_ACK) {
    throw new Error('The strict candidate PostgreSQL TLS verification acknowledgment is missing.');
  }

  if (paramValue(parameters, 'frontendSourceCommit') !== EXPECTED_FRONTEND_SOURCE_COMMIT) {
    throw new Error('The frontend source commit must match the reviewed candidate frontend pin.');
  }

  if (paramValue(parameters, 'rootSourceCommit') !== EXPECTED_ROOT_SOURCE_COMMIT) {
    throw new Error('The root source commit must match the reviewed candidate root pin.');
  }

  if (paramValue(parameters, 'candidateEnvironmentDomain') !== EXPECTED_CANDIDATE_ENVIRONMENT_DOMAIN) {
    throw new Error('The candidate environment domain must match the verified frontend API host pin.');
  }

  for (const key of DIGEST_KEYS) {
    const value = paramValue(parameters, key);
    if (typeof value !== 'string' || !/^[a-f0-9]{64}$/.test(value)) {
      throw new Error(`A lowercase SHA-256 image digest is required for ${key}.`);
    }
  }

  for (const key of SECRET_URI_KEYS) {
    if (!isVersionedKeyVaultSecretUri(paramValue(parameters, key))) {
      throw new Error(`A versioned Azure Key Vault secret URI is required for ${key}.`);
    }
  }

  for (const group of VAULT_URI_GROUPS) {
    const expectedHost = `${paramValue(parameters, group.vaultKey)}.vault.azure.net`.toLowerCase();
    for (const key of group.uriKeys) {
      const actualHost = new URL(paramValue(parameters, key)).hostname.toLowerCase();
      if (actualHost !== expectedHost) {
        throw new Error(`The Key Vault reference for ${key} must target its configured component vault.`);
      }
    }
  }

  return { workloadDeploymentReady: true };
}

async function main() {
  const file = process.argv[2];
  if (!file) {
    process.stderr.write('Usage: node scripts/validate-kyc-candidate-params.mjs <protected-parameters.json>\n');
    process.exitCode = 64;
    return;
  }

  let document;
  try {
    const { readFile } = await import('node:fs/promises');
    document = JSON.parse(await readFile(file, 'utf8'));
  } catch {
    process.stderr.write('Candidate parameter file could not be read or parsed.\n');
    process.exitCode = 65;
    return;
  }

  try {
    const result = validateCandidateParameters(document);
    process.stdout.write(result.workloadDeploymentReady
      ? 'Candidate workload inputs validated.\n'
      : 'Infrastructure-only inputs validated; workload deployment remains disabled.\n');
  } catch (error) {
    process.stderr.write(`${error.message}\n`);
    process.exitCode = 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  await main();
}
