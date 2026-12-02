targetScope = 'resourceGroup'

var githubIssuer = 'https://token.actions.githubusercontent.com'
var githubAudience = 'api://AzureADTokenExchange'
var publisherRepository = 'scrolith-backend-runtime'
var acrReaderRoleDefinitionGuid = 'acdd72a7-3385-48ef-bd42-f606fba81ae7'
var acrRepositoryWriterRoleDefinitionGuid = '2a1e307c-b015-4ebd-883e-5b7698a07328'
var apiDeployerRoleDefinitionGuid = guid(subscription().id, resourceGroup().id, productionApi.id, 'Scrolith Production API Image Deployer')

// Extend Microsoft's repository condition pattern to cover every data action
// in Container Registry Repository Writer, including content and metadata writes.
var publisherRepositoryCondition = '''
(
  (
    !(ActionMatches{'Microsoft.ContainerRegistry/registries/repositories/content/read'})
    AND
    !(ActionMatches{'Microsoft.ContainerRegistry/registries/repositories/metadata/read'})
    AND
    !(ActionMatches{'Microsoft.ContainerRegistry/registries/repositories/content/write'})
    AND
    !(ActionMatches{'Microsoft.ContainerRegistry/registries/repositories/metadata/write'})
  )
  OR
  (
    @Request[Microsoft.ContainerRegistry/registries/repositories:name] StringEqualsIgnoreCase 'scrolith-backend-runtime'
  )
)
'''

// Existing resources only: this template never creates or updates the registry or API app.
resource productionRegistry 'Microsoft.ContainerRegistry/registries@2023-07-01' existing = {
  name: 'scrolithprodsea2026'
}

resource productionApi 'Microsoft.App/containerApps@2024-03-01' existing = {
  name: 'ca-scrolith-api-sea-prod'
}

resource apiPublisherIdentity 'Microsoft.ManagedIdentity/userAssignedIdentities@2023-01-31' = {
  name: 'id-scrolith-api-publisher-sea-prod'
  location: resourceGroup().location
}

resource apiPublisherFederatedCredential 'Microsoft.ManagedIdentity/userAssignedIdentities/federatedIdentityCredentials@2023-01-31' = {
  parent: apiPublisherIdentity
  name: 'github-api-publisher-production'
  properties: {
    issuer: githubIssuer
    subject: 'repo:scrolith-social@343295105/scrolith@1154699949:environment:production'
    audiences: [githubAudience]
  }
}

resource apiDeployerIdentity 'Microsoft.ManagedIdentity/userAssignedIdentities@2023-01-31' = {
  name: 'id-scrolith-api-deployer-sea-prod'
  location: resourceGroup().location
}

resource apiDeployerFederatedCredential 'Microsoft.ManagedIdentity/userAssignedIdentities/federatedIdentityCredentials@2023-01-31' = {
  parent: apiDeployerIdentity
  name: 'github-api-deployer-production'
  properties: {
    issuer: githubIssuer
    subject: 'repo:scrolith-social@343295105/scrolith@1154699949:environment:production'
    audiences: [githubAudience]
  }
}

// Reader at the exact ACR resource supports the release workflow's control-plane
// ID/ABAC preflight. Under ABAC mode it grants no repository data-plane access.
resource apiPublisherRegistryReader 'Microsoft.Authorization/roleAssignments@2022-04-01' = {
  scope: productionRegistry
  name: guid(productionRegistry.id, apiPublisherIdentity.id, acrReaderRoleDefinitionGuid)
  properties: {
    roleDefinitionId: subscriptionResourceId('Microsoft.Authorization/roleDefinitions', acrReaderRoleDefinitionGuid)
    principalId: apiPublisherIdentity.properties.principalId
    principalType: 'ServicePrincipal'
    description: 'Read only the exact production ACR resource for the Scrolith API release preflight.'
  }
}

resource apiPublisherRepositoryWriter 'Microsoft.Authorization/roleAssignments@2022-04-01' = {
  scope: productionRegistry
  name: guid(productionRegistry.id, apiPublisherIdentity.id, acrRepositoryWriterRoleDefinitionGuid, publisherRepository)
  properties: {
    roleDefinitionId: subscriptionResourceId('Microsoft.Authorization/roleDefinitions', acrRepositoryWriterRoleDefinitionGuid)
    principalId: apiPublisherIdentity.properties.principalId
    principalType: 'ServicePrincipal'
    description: 'Push and read the Scrolith backend runtime repository only; no delete or catalog-list permission.'
    condition: publisherRepositoryCondition
    conditionVersion: '2.0'
  }
}

// Azure RBAC cannot constrain a Container Apps write to only the image field.
// This role is limited to read/write on the one existing API app plus role-assignment
// reads there for the release gate. The protected workflow issues only --image updates.
resource apiImageDeployerRole 'Microsoft.Authorization/roleDefinitions@2022-04-01' = {
  name: apiDeployerRoleDefinitionGuid
  properties: {
    roleName: 'Scrolith Production API Image Deployer'
    description: 'Read the exact Scrolith API Container App and submit its reviewed image-only release update. Azure RBAC does not provide property-level image-only write authorization.'
    type: 'CustomRole'
    permissions: [
      {
        actions: [
          'Microsoft.App/containerApps/read'
          'Microsoft.App/containerApps/write'
          'Microsoft.Authorization/roleAssignments/read'
        ]
        notActions: []
        dataActions: []
        notDataActions: []
      }
    ]
    assignableScopes: [resourceGroup().id]
  }
}

resource apiDeployerAppRoleAssignment 'Microsoft.Authorization/roleAssignments@2022-04-01' = {
  scope: productionApi
  name: guid(productionApi.id, apiDeployerIdentity.id, apiImageDeployerRole.id)
  properties: {
    roleDefinitionId: apiImageDeployerRole.id
    principalId: apiDeployerIdentity.properties.principalId
    principalType: 'ServicePrincipal'
    description: 'Assign the reviewed API deployment role only to ca-scrolith-api-sea-prod.'
  }
}

output publisherClientId string = apiPublisherIdentity.properties.clientId
output publisherPrincipalId string = apiPublisherIdentity.properties.principalId
output deployerClientId string = apiDeployerIdentity.properties.clientId
output deployerPrincipalId string = apiDeployerIdentity.properties.principalId
output deployerRoleDefinitionId string = apiImageDeployerRole.id
output publisherWriterCondition string = publisherRepositoryCondition
