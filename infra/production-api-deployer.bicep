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

var roleName = 'Scrolith Production API Image Deployer'
var roleDefinitionGuid = guid(subscription().id, roleName)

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

// The identity and its resource-scoped assignments belong to the existing
// production resource group. A module is required because the custom role
// definition above is subscription-scoped while the identity is RG-scoped.
module deployerResources 'production-api-deployer-resource-group.bicep' = {
  name: 'scrolithApiDeployerResources'
  scope: resourceGroup(productionResourceGroupName)
  params: {
    apiContainerAppName: apiContainerAppName
    productionRegistryName: productionRegistryName
    apiDeployerRoleDefinitionId: apiDeployerRole.id
  }
}

output deployerClientId string = deployerResources.outputs.deployerClientId
output deployerPrincipalId string = deployerResources.outputs.deployerPrincipalId
output deployerRoleDefinitionId string = apiDeployerRole.id
output apiRoleAssignmentId string = deployerResources.outputs.apiRoleAssignmentId
output acrReaderRoleAssignmentId string = deployerResources.outputs.acrReaderRoleAssignmentId
output productionFederatedSubject string = deployerResources.outputs.productionFederatedSubject
output repositoryReaderCondition string = deployerResources.outputs.repositoryReaderCondition
