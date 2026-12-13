targetScope = 'resourceGroup'

param registryName string
param principalId string
param roleAssignmentName string

resource registry 'Microsoft.ContainerRegistry/registries@2023-07-01' existing = {
  name: registryName
}

var repositoryWriterRoleDefinitionId = subscriptionResourceId(
  'Microsoft.Authorization/roleDefinitions',
  '2a1e307c-b015-4ebd-883e-5b7698a07328'
)

// The GitHub publisher can push and update but cannot delete. All four data
// actions are repository-conditioned; the first branch allows only actions
// outside the role's repository data-action set.
var repositoryWriterCondition = '((!(ActionMatches{\'Microsoft.ContainerRegistry/registries/repositories/content/read\'}) AND !(ActionMatches{\'Microsoft.ContainerRegistry/registries/repositories/metadata/read\'}) AND !(ActionMatches{\'Microsoft.ContainerRegistry/registries/repositories/content/write\'}) AND !(ActionMatches{\'Microsoft.ContainerRegistry/registries/repositories/metadata/write\'})) OR (@Request[Microsoft.ContainerRegistry/registries/repositories:name] StringEqualsIgnoreCase \'scrolith/kyc-api\' OR @Request[Microsoft.ContainerRegistry/registries/repositories:name] StringEqualsIgnoreCase \'scrolith/kyc-migrator\' OR @Request[Microsoft.ContainerRegistry/registries/repositories:name] StringEqualsIgnoreCase \'scrolith/kyc-frontend-candidate\' OR @Request[Microsoft.ContainerRegistry/registries/repositories:name] StringEqualsIgnoreCase \'scrolith/clamav\' OR @Request[Microsoft.ContainerRegistry/registries/repositories:name] StringEqualsIgnoreCase \'scrolith/clamav-tls-bridge\' OR @Request[Microsoft.ContainerRegistry/registries/repositories:name] StringEqualsIgnoreCase \'scrolith/kyc-redis\'))'

resource candidateAcrWriter 'Microsoft.Authorization/roleAssignments@2022-04-01' = {
  scope: registry
  name: roleAssignmentName
  properties: {
    roleDefinitionId: repositoryWriterRoleDefinitionId
    principalId: principalId
    principalType: 'ServicePrincipal'
    condition: repositoryWriterCondition
    conditionVersion: '2.0'
    description: 'KYC candidate GitHub publisher write access only for the six reviewed candidate repositories; delete is not granted.'
  }
}

output roleAssignmentId string = candidateAcrWriter.id
output repositoryCondition string = repositoryWriterCondition
