targetScope = 'resourceGroup'

param registryName string
param principalId string
param roleAssignmentName string

resource registry 'Microsoft.ContainerRegistry/registries@2023-07-01' existing = {
  name: registryName
}

var repositoryReaderRoleDefinitionId = subscriptionResourceId(
  'Microsoft.Authorization/roleDefinitions',
  'b93aa761-3e63-49ed-ac28-beffa264f7ac'
)

// ACA needs image read access only. The role is scoped to the exact registry,
// and its condition limits repository reads to the six candidate images.
var repositoryReaderCondition = '((!(ActionMatches{\'Microsoft.ContainerRegistry/registries/repositories/content/read\'}) AND !(ActionMatches{\'Microsoft.ContainerRegistry/registries/repositories/metadata/read\'})) OR (@Request[Microsoft.ContainerRegistry/registries/repositories:name] StringEqualsIgnoreCase \'scrolith/kyc-api\' OR @Request[Microsoft.ContainerRegistry/registries/repositories:name] StringEqualsIgnoreCase \'scrolith/kyc-migrator\' OR @Request[Microsoft.ContainerRegistry/registries/repositories:name] StringEqualsIgnoreCase \'scrolith/kyc-frontend-candidate\' OR @Request[Microsoft.ContainerRegistry/registries/repositories:name] StringEqualsIgnoreCase \'scrolith/clamav\' OR @Request[Microsoft.ContainerRegistry/registries/repositories:name] StringEqualsIgnoreCase \'scrolith/clamav-tls-bridge\' OR @Request[Microsoft.ContainerRegistry/registries/repositories:name] StringEqualsIgnoreCase \'scrolith/kyc-redis\'))'

resource candidateAcrReader 'Microsoft.Authorization/roleAssignments@2022-04-01' = {
  scope: registry
  name: roleAssignmentName
  properties: {
    roleDefinitionId: repositoryReaderRoleDefinitionId
    principalId: principalId
    principalType: 'ServicePrincipal'
    condition: repositoryReaderCondition
    conditionVersion: '2.0'
    description: 'KYC candidate ACA image pull only for the six reviewed candidate repositories.'
  }
}

output roleAssignmentId string = candidateAcrReader.id
output repositoryCondition string = repositoryReaderCondition
