targetScope = 'resourceGroup'

param productionApiName string
param controlPrincipalId string
param preparationPrincipalId string
param executionPrincipalId string
param apiReadRoleId string
param apiExecuteRoleId string

resource productionApi 'Microsoft.App/containerApps@2025-07-01' existing = {
  name: productionApiName
}

resource controlAppRead 'Microsoft.Authorization/roleAssignments@2022-04-01' = {
  name: guid(productionApi.id, controlPrincipalId, apiReadRoleId)
  scope: productionApi
  properties: { roleDefinitionId: apiReadRoleId, principalId: controlPrincipalId, principalType: 'ServicePrincipal' }
}
resource preparationAppRead 'Microsoft.Authorization/roleAssignments@2022-04-01' = {
  name: guid(productionApi.id, preparationPrincipalId, apiReadRoleId)
  scope: productionApi
  properties: { roleDefinitionId: apiReadRoleId, principalId: preparationPrincipalId, principalType: 'ServicePrincipal' }
}
resource executionAppWrite 'Microsoft.Authorization/roleAssignments@2022-04-01' = {
  name: guid(productionApi.id, executionPrincipalId, apiExecuteRoleId)
  scope: productionApi
  properties: { roleDefinitionId: apiExecuteRoleId, principalId: executionPrincipalId, principalType: 'ServicePrincipal' }
}
