targetScope = 'resourceGroup'

param registryName string
param principalId string

resource registry 'Microsoft.ContainerRegistry/registries@2023-07-01' existing = {
  name: registryName
}

var readerRoleDefinitionId = subscriptionResourceId(
  'Microsoft.Authorization/roleDefinitions',
  'acdd72a7-3385-48ef-bd42-f606fba81ae7'
)

// Read-only ARM metadata access is needed to verify registry mode and role
// assignments before publishing. Built-in Reader has no repository dataActions.
resource candidateAcrMetadataReader 'Microsoft.Authorization/roleAssignments@2022-04-01' = {
  scope: registry
  name: guid(registry.id, principalId, readerRoleDefinitionId)
  properties: {
    roleDefinitionId: readerRoleDefinitionId
    principalId: principalId
    principalType: 'ServicePrincipal'
    description: 'Read candidate ACR metadata and scoped role assignments; no repository data access.'
  }
}

output roleAssignmentId string = candidateAcrMetadataReader.id
