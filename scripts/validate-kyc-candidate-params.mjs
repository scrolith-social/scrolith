#!/usr/bin/env node

import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const WORKLOAD_ACK = 'DEPLOY_KYC_CANDIDATE_WORKLOADS';
const EXTERNAL_ACR_SCOPE_ACK = 'ALLOW_KYC_CANDIDATE_ACR_PULL_CROSS_RESOURCE_GROUP';
const EXPECTED_FRONTEND_SOURCE_COMMIT = '4ba640f1ce7eb5fd6eda81030d4567e0ca4feb9e';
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
  'deployWorkloads', 'workloadApproval', 'externalAcrScopeApproval',
  'apiVaultName', 'scannerVaultName', 'migratorVaultName',
  'frontendSourceCommit',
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
  if (!deployWorkloads) return { workloadDeploymentReady: false };

  if (paramValue(parameters, 'workloadApproval') !== WORKLOAD_ACK) {
    throw new Error('Workload deployment acknowledgment is missing.');
  }

  if (paramValue(parameters, 'externalAcrScopeApproval') !== EXTERNAL_ACR_SCOPE_ACK) {
    throw new Error('Explicit cross-resource-group candidate ACR scope approval is required.');
  }

  if (paramValue(parameters, 'frontendSourceCommit') !== EXPECTED_FRONTEND_SOURCE_COMMIT) {
    throw new Error('The frontend source commit must match the reviewed PR #201 frontend pin.');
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
