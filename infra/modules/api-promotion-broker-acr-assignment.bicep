targetScope = 'resourceGroup'

param acrName string
param expectedAcrResourceId string
param brokerImageRepository string
param repositoryReaderRoleDefinitionId string
param imagePullPrincipalId string

resource acr 'Microsoft.ContainerRegistry/registries@2023-07-01' existing = {
  name: acrName
}

var exactRegistry = toLower(acr.id) == toLower(expectedAcrResourceId)
var repositoryCondition = '''
(
  @Request[Microsoft.ContainerRegistry/registries/repositories:name] StringEqualsIgnoreCase '${brokerImageRepository}'
)
'''

resource repositoryRead 'Microsoft.Authorization/roleAssignments@2022-04-01' = if (exactRegistry) {
  name: guid(acr.id, imagePullPrincipalId, repositoryReaderRoleDefinitionId, brokerImageRepository)
  scope: acr
  properties: {
    roleDefinitionId: repositoryReaderRoleDefinitionId
    principalId: imagePullPrincipalId
    principalType: 'ServicePrincipal'
    condition: repositoryCondition
    conditionVersion: '2.0'
    description: 'Read only the single approved broker image repository; no push, delete or catalog enumeration.'
  }
}
