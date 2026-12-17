import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import {
  KYC_CANDIDATE_ACR,
  KYC_CANDIDATE_READER_CONDITION,
  KYC_CANDIDATE_READER_CONDITION_SHA256,
  KYC_CANDIDATE_REPOSITORIES,
  KYC_CANDIDATE_WRITER_CONDITION,
  KYC_CANDIDATE_WRITER_CONDITION_SHA256,
  validateCandidateAcrPolicy,
  validatePublisherAzureAccount
} from './kyc-candidate-acr-policy.mjs';

const assignmentRoleId = (id) =>
  `/subscriptions/${KYC_CANDIDATE_ACR.subscriptionId}/providers/Microsoft.Authorization/roleDefinitions/${id}`;

function validAssignments() {
  return [
    {
      name: KYC_CANDIDATE_ACR.pullAssignmentId,
      principalId: KYC_CANDIDATE_ACR.pullPrincipalId,
      roleDefinitionId: assignmentRoleId(KYC_CANDIDATE_ACR.repositoryReaderRoleId),
      scope: KYC_CANDIDATE_ACR.resourceId,
      condition: KYC_CANDIDATE_READER_CONDITION,
      conditionVersion: '2.0',
      roleDefinitionName: 'Container Registry Repository Reader'
    },
    {
      name: KYC_CANDIDATE_ACR.writerAssignmentId,
      principalId: KYC_CANDIDATE_ACR.publisherPrincipalId,
      roleDefinitionId: assignmentRoleId(KYC_CANDIDATE_ACR.repositoryWriterRoleId),
      scope: KYC_CANDIDATE_ACR.resourceId,
      condition: KYC_CANDIDATE_WRITER_CONDITION,
      conditionVersion: '2.0',
      roleDefinitionName: 'Container Registry Repository Writer'
    },
    {
      name: 'a69e9b0f-7c95-4a6b-94e6-119de45719be',
      principalId: KYC_CANDIDATE_ACR.publisherPrincipalId,
      roleDefinitionId: assignmentRoleId(KYC_CANDIDATE_ACR.armReaderRoleId),
      scope: KYC_CANDIDATE_ACR.resourceId,
      condition: null,
      conditionVersion: null,
      roleDefinitionName: 'Reader'
    }
  ];
}

test('source-pinned account and ACR policy accept only the candidate publisher, exact ACR and six repository conditions', () => {
  assert.equal(validatePublisherAzureAccount({
    id: KYC_CANDIDATE_ACR.subscriptionId,
    tenantId: '3d2dc6a0-4ad4-4fa4-8c11-7a26b6bc99e5',
    user: { name: KYC_CANDIDATE_ACR.publisherClientId, type: 'servicePrincipal' }
  }), true);
  const policy = validateCandidateAcrPolicy({
    registry: { id: KYC_CANDIDATE_ACR.resourceId, roleAssignmentMode: 'AbacRepositoryPermissions' },
    assignments: validAssignments()
  });
  assert.deepEqual(policy.repositories, [...KYC_CANDIDATE_REPOSITORIES]);
  assert.match(policy.readerConditionSha256, /^[a-f0-9]{64}$/);
  assert.match(policy.writerConditionSha256, /^[a-f0-9]{64}$/);
  assert.equal(policy.readerConditionSha256, KYC_CANDIDATE_READER_CONDITION_SHA256);
  assert.equal(policy.writerConditionSha256, KYC_CANDIDATE_WRITER_CONDITION_SHA256);
  assert.doesNotMatch(KYC_CANDIDATE_WRITER_CONDITION, /content\/delete|metadata\/delete/i);
});

test('policy rejects wrong account, registry, permission mode, principal, scope, role, condition or version', () => {
  assert.throws(() => validatePublisherAzureAccount({
    id: KYC_CANDIDATE_ACR.subscriptionId,
    tenantId: '00000000-0000-0000-0000-000000000000',
    user: { name: KYC_CANDIDATE_ACR.publisherClientId, type: 'servicePrincipal' }
  }));

  const validRegistry = { id: KYC_CANDIDATE_ACR.resourceId, roleAssignmentMode: 'AbacRepositoryPermissions' };
  assert.throws(() => validateCandidateAcrPolicy({ registry: { ...validRegistry, id: `${validRegistry.id}/wrong` }, assignments: validAssignments() }));
  assert.throws(() => validateCandidateAcrPolicy({ registry: { ...validRegistry, roleAssignmentMode: 'LegacyRegistryPermissions' }, assignments: validAssignments() }));

  const mutations = [
    (items) => { items[1].principalId = '00000000-0000-0000-0000-000000000000'; },
    (items) => { items[1].scope += '/repositories/scrolith/kyc-api'; },
    (items) => { items[1].roleDefinitionId = assignmentRoleId(KYC_CANDIDATE_ACR.armReaderRoleId); },
    (items) => { items[1].condition += ' '; },
    (items) => { items[1].conditionVersion = '1.0'; },
    (items) => { items[2].condition = 'true'; },
    (items) => { items.push({ ...items[1], name: 'broad', roleDefinitionName: 'AcrPush' }); }
  ];
  for (const mutate of mutations) {
    const assignments = structuredClone(validAssignments());
    mutate(assignments);
    assert.throws(() => validateCandidateAcrPolicy({ registry: validRegistry, assignments }));
  }

  const extraPullRole = [...validAssignments(), {
    name: 'other-pull-role',
    principalId: KYC_CANDIDATE_ACR.pullPrincipalId,
    roleDefinitionId: assignmentRoleId(KYC_CANDIDATE_ACR.armReaderRoleId),
    scope: KYC_CANDIDATE_ACR.resourceId,
    condition: null,
    roleDefinitionName: 'Reader'
  }];
  assert.throws(() => validateCandidateAcrPolicy({ registry: validRegistry, assignments: extraPullRole }));
});

test('Bicep Reader and Writer conditions match the runtime preflight byte-for-byte', async () => {
  const reader = await readFile(new URL('../deploy/azure/kyc-candidate-acr-reader.bicep', import.meta.url), 'utf8');
  const writer = await readFile(new URL('../deploy/azure/kyc-candidate-acr-writer.bicep', import.meta.url), 'utf8');
  const resources = await readFile(new URL('../deploy/azure/kyc-candidate-acceptance-resources.bicep', import.meta.url), 'utf8');
  const metadataReader = await readFile(new URL('../deploy/azure/kyc-candidate-acr-metadata-reader.bicep', import.meta.url), 'utf8');

  function readLiteral(source, variable) {
    const prefix = `var ${variable} = '`;
    const start = source.indexOf(prefix);
    assert.notEqual(start, -1, `${variable} must be declared`);
    let value = '';
    for (let index = start + prefix.length; index < source.length; index += 1) {
      const char = source[index];
      if (char === '\\' && source[index + 1] === "'") {
        value += "'";
        index += 1;
      } else if (char === "'") {
        return value;
      } else {
        value += char;
      }
    }
    assert.fail(`${variable} Bicep literal was not terminated`);
  }

  assert.equal(readLiteral(reader, 'repositoryReaderCondition'), KYC_CANDIDATE_READER_CONDITION);
  assert.equal(readLiteral(writer, 'repositoryWriterCondition'), KYC_CANDIDATE_WRITER_CONDITION);
  assert.equal((reader.match(/StringEqualsIgnoreCase \\'scrolith\//g) ?? []).length, 6);
  assert.equal((writer.match(/StringEqualsIgnoreCase \\'scrolith\//g) ?? []).length, 6);
  assert.match(resources, /module candidateAcrPublisherMetadataReader 'kyc-candidate-acr-metadata-reader\.bicep' = if \(acrRepositoryAccessChangeEnabled\)/);
  assert.match(metadataReader, /scope: registry/);
  assert.match(metadataReader, /acdd72a7-3385-48ef-bd42-f606fba81ae7/);
  assert.match(metadataReader, /description: 'Read candidate ACR metadata and scoped role assignments; no repository data access\.'/);
});
