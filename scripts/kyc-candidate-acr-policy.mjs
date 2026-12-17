#!/usr/bin/env node

import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createHash } from 'node:crypto';

export const KYC_CANDIDATE_ACR = Object.freeze({
  name: 'scrolithkycpr179cand20261203',
  host: 'scrolithkycpr179cand20261203.azurecr.io',
  resourceGroup: 'rg-scrolith-kyc-pr179-candidate-20261127',
  subscriptionId: 'd256e51d-950a-4141-9209-462302844a14',
  resourceId: '/subscriptions/d256e51d-950a-4141-9209-462302844a14/resourceGroups/rg-scrolith-kyc-pr179-candidate-20261127/providers/Microsoft.ContainerRegistry/registries/scrolithkycpr179cand20261203',
  roleAssignmentMode: 'AbacRepositoryPermissions',
  publisherClientId: '761db167-7467-4f7b-9a21-94714f222a2d',
  publisherPrincipalId: '02506bba-1855-46e7-b0c1-211f786afd53',
  pullPrincipalId: '3a197359-d05d-41dc-ad08-e58252335c44',
  writerAssignmentId: '072266c5-81ea-48df-a3c8-3796ab269c8e',
  pullAssignmentId: '5ac71366-017e-4d4b-8bd3-b9a139a2d651',
  repositoryReaderRoleId: 'b93aa761-3e63-49ed-ac28-beffa264f7ac',
  repositoryWriterRoleId: '2a1e307c-b015-4ebd-883e-5b7698a07328',
  armReaderRoleId: 'acdd72a7-3385-48ef-bd42-f606fba81ae7'
});

export const KYC_CANDIDATE_REPOSITORIES = Object.freeze([
  'scrolith/kyc-api',
  'scrolith/kyc-migrator',
  'scrolith/kyc-frontend-candidate',
  'scrolith/clamav',
  'scrolith/clamav-tls-bridge',
  'scrolith/kyc-redis'
]);

const REPOSITORY_ATTRIBUTE = '@Request[Microsoft.ContainerRegistry/registries/repositories:name]';
const READER_ACTIONS = Object.freeze([
  'Microsoft.ContainerRegistry/registries/repositories/content/read',
  'Microsoft.ContainerRegistry/registries/repositories/metadata/read'
]);
const WRITER_ACTIONS = Object.freeze([
  ...READER_ACTIONS,
  'Microsoft.ContainerRegistry/registries/repositories/content/write',
  'Microsoft.ContainerRegistry/registries/repositories/metadata/write'
]);

function repositoryCondition(actions) {
  const actionsOutsideRepository = actions.map((action) => `!(ActionMatches{'${action}'})`).join(' AND ');
  const allowedRepositories = KYC_CANDIDATE_REPOSITORIES
    .map((repository) => `${REPOSITORY_ATTRIBUTE} StringEqualsIgnoreCase '${repository}'`)
    .join(' OR ');
  return `((${actionsOutsideRepository}) OR (${allowedRepositories}))`;
}

export const KYC_CANDIDATE_READER_CONDITION = repositoryCondition(READER_ACTIONS);
export const KYC_CANDIDATE_WRITER_CONDITION = repositoryCondition(WRITER_ACTIONS);
export const KYC_CANDIDATE_READER_CONDITION_SHA256 = createHash('sha256')
  .update(KYC_CANDIDATE_READER_CONDITION, 'utf8').digest('hex');
export const KYC_CANDIDATE_WRITER_CONDITION_SHA256 = createHash('sha256')
  .update(KYC_CANDIDATE_WRITER_CONDITION, 'utf8').digest('hex');

const assignmentRoleId = (roleId) =>
  `/subscriptions/${KYC_CANDIDATE_ACR.subscriptionId}/providers/Microsoft.Authorization/roleDefinitions/${roleId}`.toLowerCase();
const normalizeId = (value) => typeof value === 'string' ? value.toLowerCase() : '';

function fail() {
  throw new Error('Candidate ACR identity, resource, or repository permission preflight failed.');
}

export function validatePublisherAzureAccount(account) {
  if (!account ||
      normalizeId(account.id) !== normalizeId(KYC_CANDIDATE_ACR.subscriptionId) ||
      normalizeId(account.tenantId) !== '3d2dc6a0-4ad4-4fa4-8c11-7a26b6bc99e5' ||
      normalizeId(account.user?.name) !== normalizeId(KYC_CANDIDATE_ACR.publisherClientId) ||
      account.user?.type !== 'servicePrincipal') {
    fail();
  }
  return true;
}

export function validateCandidateAcrPolicy({ registry, assignments }) {
  if (!registry ||
      normalizeId(registry.id) !== normalizeId(KYC_CANDIDATE_ACR.resourceId) ||
      registry.roleAssignmentMode !== KYC_CANDIDATE_ACR.roleAssignmentMode ||
      !Array.isArray(assignments)) {
    fail();
  }

  const normalizedAssignments = assignments.map((assignment) => ({
    ...assignment,
    _name: normalizeId(assignment.name),
    _principal: normalizeId(assignment.principalId),
    _role: normalizeId(assignment.roleDefinitionId),
    _scope: normalizeId(assignment.scope),
    _condition: typeof assignment.condition === 'string' ? assignment.condition : null
  }));
  const exactScope = normalizeId(KYC_CANDIDATE_ACR.resourceId);

  function one({ name, principalId, roleId, condition, conditionVersion, allowNullCondition = false }) {
    const matches = normalizedAssignments.filter((assignment) =>
      assignment._name === normalizeId(name) &&
      assignment._principal === normalizeId(principalId) &&
      assignment._role === assignmentRoleId(roleId) &&
      assignment._scope === exactScope);
    if (matches.length !== 1) fail();
    const match = matches[0];
    if (condition === null) {
      if (!allowNullCondition || match._condition !== null) fail();
    } else if (match._condition !== condition || match.conditionVersion !== conditionVersion) {
      fail();
    }
    return match;
  }

  one({
    name: KYC_CANDIDATE_ACR.pullAssignmentId,
    principalId: KYC_CANDIDATE_ACR.pullPrincipalId,
    roleId: KYC_CANDIDATE_ACR.repositoryReaderRoleId,
    condition: KYC_CANDIDATE_READER_CONDITION,
    conditionVersion: '2.0'
  });
  one({
    name: KYC_CANDIDATE_ACR.writerAssignmentId,
    principalId: KYC_CANDIDATE_ACR.publisherPrincipalId,
    roleId: KYC_CANDIDATE_ACR.repositoryWriterRoleId,
    condition: KYC_CANDIDATE_WRITER_CONDITION,
    conditionVersion: '2.0'
  });

  const publisherAssignments = normalizedAssignments.filter((assignment) =>
    assignment._principal === normalizeId(KYC_CANDIDATE_ACR.publisherPrincipalId));
  const pullAssignments = normalizedAssignments.filter((assignment) =>
    assignment._principal === normalizeId(KYC_CANDIDATE_ACR.pullPrincipalId));
  const expectedMetadataReader = publisherAssignments.filter((assignment) =>
    assignment._role === assignmentRoleId(KYC_CANDIDATE_ACR.armReaderRoleId) &&
    assignment._scope === exactScope && assignment._condition === null);
  const writerAssignments = publisherAssignments.filter((assignment) =>
    assignment._role === assignmentRoleId(KYC_CANDIDATE_ACR.repositoryWriterRoleId));
  const broadWriter = publisherAssignments.some((assignment) =>
    /acrpush|container registry contributor|data access configuration administrator/i.test(assignment.roleDefinitionName ?? '') ||
    (assignment._role === assignmentRoleId(KYC_CANDIDATE_ACR.repositoryWriterRoleId) &&
      (assignment._scope !== exactScope || assignment._condition !== KYC_CANDIDATE_WRITER_CONDITION || assignment.conditionVersion !== '2.0')));

  if (expectedMetadataReader.length !== 1 || writerAssignments.length !== 1 || broadWriter ||
      publisherAssignments.length !== 2 || pullAssignments.length !== 1) {
    fail();
  }
  return {
    registry: KYC_CANDIDATE_ACR.resourceId,
    roleAssignmentMode: KYC_CANDIDATE_ACR.roleAssignmentMode,
    repositories: [...KYC_CANDIDATE_REPOSITORIES],
    readerConditionSha256: KYC_CANDIDATE_READER_CONDITION_SHA256,
    writerConditionSha256: KYC_CANDIDATE_WRITER_CONDITION_SHA256
  };
}

async function readJson(filePath) {
  try {
    return JSON.parse(await readFile(filePath, 'utf8'));
  } catch {
    throw new Error('Candidate ACR preflight metadata could not be read.');
  }
}

async function main() {
  const [accountPath, registryPath, assignmentsPath] = process.argv.slice(2);
  if (!accountPath || !registryPath || !assignmentsPath) {
    process.stderr.write('Usage: node kyc-candidate-acr-policy.mjs <account.json> <registry.json> <role-assignments.json>\n');
    process.exitCode = 64;
    return;
  }
  try {
    const [account, registry, assignments] = await Promise.all([
      readJson(accountPath), readJson(registryPath), readJson(assignmentsPath)
    ]);
    validatePublisherAzureAccount(account);
    const report = validateCandidateAcrPolicy({ registry, assignments });
    process.stdout.write(`Candidate publisher preflight passed: exact ACR scope, ABAC mode, six repository conditions; reader=${report.readerConditionSha256}; writer=${report.writerConditionSha256}.\n`);
  } catch {
    process.stderr.write('Candidate ACR identity, resource, or repository permission preflight failed; publishing is blocked.\n');
    process.exitCode = 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  await main();
}
