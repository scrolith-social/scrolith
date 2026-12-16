targetScope = 'subscription'

@description('Existing production resource group that contains the API and registry.')
@allowed(['rg-scrolith-sea-prod'])
param productionResourceGroupName string = 'rg-scrolith-sea-prod'

@description('Existing API Container App. No app resource is created or updated by this template.')
@allowed(['ca-scrolith-api-sea-prod'])
param apiContainerAppName string = 'ca-scrolith-api-sea-prod'

@description('Existing production ACR. No registry configuration is created or updated by this template.')
@allowed(['scrolithprodsea2026'])
param productionRegistryName string = 'scrolithprodsea2026'

var githubIssuer = 'https://token.actions.githubusercontent.com'
var githubAudience = 'api://AzureADTokenExchange'
var productionSubject = 'repo:scrolith-social@343295105/scrolith@1154699949:environment:production'
var identityName = 'id-scrolith-api-deployer-sea-prod'
var federatedCredentialName = 'github-api-deployer-production'
var roleName = 'Scrolith Production API Image Deployer'
var roleDefinitionGuid = guid(subscription().id, roleName)
var acrRepository = 'scrolith-backend-runtime'
var acrRepositoryReaderRoleGuid = 'b93aa761-3e63-49ed-ac28-beffa264f7ac'

// Only two explicit control-plane operations are granted. Azure does not expose
// a field-level action for Container App image updates, so containerApps/write
// can modify other properties on this one app. The protected workflow constrains
// its use to an image-only update; this residual authorization risk is disclosed.
resource apiDeployerRole 'Microsoft.Authorization/roleDefinitions@2022-04-01' = {
  name: roleDefinitionGuid
  properties: {
    roleName: roleName
    description: 'Read and update the Scrolith production API Container App resource only; the release workflow uses this role only for the approved image digest operation.'
    type: 'CustomRole'
    permissions: [
      {
        actions: [
          'Microsoft.App/containerApps/read'
          'Microsoft.App/containerApps/write'
        ]
        notActions: []
        dataActions: []
        notDataActions: []
      }
    ]
    assignableScopes: [subscription().id]
  }
}

resource productionResourceGroup 'Microsoft.Resources/resourceGroups@2022-09-01' existing = {
  name: productionResourceGroupName
}

resource apiDeployerIdentity 'Microsoft.ManagedIdentity/userAssignedIdentities@2023-01-31' = {
  scope: productionResourceGroup
  name: identityName
  location: productionResourceGroup.location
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
  scope: productionResourceGroup
  name: apiContainerAppName
}

resource apiImageDeploymentAssignment 'Microsoft.Authorization/roleAssignments@2022-04-01' = {
  scope: productionApi
  name: guid(productionApi.id, apiDeployerIdentity.id, apiDeployerRole.id)
  properties: {
    roleDefinitionId: apiDeployerRole.id
    principalId: apiDeployerIdentity.properties.principalId
    principalType: 'ServicePrincipal'
    description: 'Exact API resource assignment for the Scrolith image-only release workflow.'
  }
}

resource productionRegistry 'Microsoft.ContainerRegistry/registries@2023-07-01' existing = {
  scope: productionResourceGroup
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
output deployerRoleDefinitionId string = apiDeployerRole.id
output apiRoleAssignmentId string = apiImageDeploymentAssignment.id
output acrReaderRoleAssignmentId string = apiImageRepositoryReaderAssignment.id
output productionFederatedSubject string = productionSubject
output repositoryReaderCondition string = repositoryReaderCondition
