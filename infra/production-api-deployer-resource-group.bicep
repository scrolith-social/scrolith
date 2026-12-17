targetScope = 'resourceGroup'

@description('Existing API Container App. No app resource is created or updated by this module.')
@allowed(['ca-scrolith-api-sea-prod'])
param apiContainerAppName string

@description('Existing production ACR. No registry configuration is created or updated by this module.')
@allowed(['scrolithprodsea2026'])
param productionRegistryName string

@description('The source-pinned subscription custom role created by the parent template.')
param apiDeployerRoleDefinitionId string

var githubIssuer = 'https://token.actions.githubusercontent.com'
var githubAudience = 'api://AzureADTokenExchange'
var productionSubject = 'repo:scrolith-social@343295105/scrolith@1154699949:environment:production'
var identityName = 'id-scrolith-api-deployer-sea-prod'
var federatedCredentialName = 'github-api-deployer-production'
var acrRepository = 'scrolith-backend-runtime'
var acrRepositoryReaderRoleGuid = 'b93aa761-3e63-49ed-ac28-beffa264f7ac'

resource apiDeployerIdentity 'Microsoft.ManagedIdentity/userAssignedIdentities@2023-01-31' = {
  name: identityName
  location: resourceGroup().location
}

resource apiDeployerFederatedCredential 'Microsoft.ManagedIdentity/userAssignedIdentities/federatedIdentityCredentials@2023-01-31' = {
  parent: apiDeployerIdentity
  name: federatedCredentialName
  properties: {
    issuer: githubIssuer
    subject: productionSubject
    audiences: [githubAudience]
  }
}

resource productionApi 'Microsoft.App/containerApps@2024-03-01' existing = {
  name: apiContainerAppName
}

resource apiImageDeploymentAssignment 'Microsoft.Authorization/roleAssignments@2022-04-01' = {
  scope: productionApi
  name: guid(productionApi.id, apiDeployerIdentity.id, apiDeployerRoleDefinitionId)
  properties: {
    roleDefinitionId: apiDeployerRoleDefinitionId
    principalId: apiDeployerIdentity.properties.principalId
    principalType: 'ServicePrincipal'
    description: 'Exact API resource assignment for the Scrolith image-only release workflow.'
  }
}

resource productionRegistry 'Microsoft.ContainerRegistry/registries@2023-07-01' existing = {
  name: productionRegistryName
}

// Direct ACR OAuth exchange uses the Entra token and the registry's data plane;
// no control-plane Reader or registry-wide data permission is required.
var repositoryReaderCondition = '''
(
  (
    !(ActionMatches{'Microsoft.ContainerRegistry/registries/repositories/content/read'})
    AND
    !(ActionMatches{'Microsoft.ContainerRegistry/registries/repositories/metadata/read'})
  )
  OR
  (
    @Request[Microsoft.ContainerRegistry/registries/repositories:name] StringEqualsIgnoreCase 'scrolith-backend-runtime'
  )
)
'''

resource apiImageRepositoryReaderAssignment 'Microsoft.Authorization/roleAssignments@2022-04-01' = {
  scope: productionRegistry
  name: guid(productionRegistry.id, apiDeployerIdentity.id, acrRepositoryReaderRoleGuid, acrRepository)
  properties: {
    roleDefinitionId: subscriptionResourceId('Microsoft.Authorization/roleDefinitions', acrRepositoryReaderRoleGuid)
    principalId: apiDeployerIdentity.properties.principalId
    principalType: 'ServicePrincipal'
    description: 'Read the published Scrolith backend runtime image for verification and deployment only.'
    condition: repositoryReaderCondition
    conditionVersion: '2.0'
  }
}

output deployerClientId string = apiDeployerIdentity.properties.clientId
output deployerPrincipalId string = apiDeployerIdentity.properties.principalId
output apiRoleAssignmentId string = apiImageDeploymentAssignment.id
output acrReaderRoleAssignmentId string = apiImageRepositoryReaderAssignment.id
output productionFederatedSubject string = productionSubject
output repositoryReaderCondition string = repositoryReaderCondition
