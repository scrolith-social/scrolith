targetScope = 'subscription'

// Closed authorization scaffold. UNVERIFIED is the only accepted gate value.
// This file cannot create role definitions or assignments in this proposal.
@allowed(['UNVERIFIED'])
param deploymentGate string = 'UNVERIFIED'
param expectedBrokerSubscriptionId string = 'UNVERIFIED'
param brokerResourceGroupName string = 'UNVERIFIED'
param apiSubscriptionId string = 'UNVERIFIED'
param apiResourceGroupName string = 'UNVERIFIED'
param productionApiName string = 'UNVERIFIED'
param expectedApiResourceId string = 'UNVERIFIED'
param acrSubscriptionId string = 'UNVERIFIED'
param acrResourceGroupName string = 'UNVERIFIED'
param acrName string = 'UNVERIFIED'
param expectedAcrResourceId string = 'UNVERIFIED'
param brokerImageRepository string = 'UNVERIFIED'
param acrRepositoryReaderRoleDefinitionId string = 'UNVERIFIED'

param controlIdentityName string = 'UNVERIFIED'
param preparationIdentityName string = 'UNVERIFIED'
param executionIdentityName string = 'UNVERIFIED'
param imagePullIdentityName string = 'UNVERIFIED'
param controlPrincipalId string = 'UNVERIFIED'
param preparationPrincipalId string = 'UNVERIFIED'
param executionPrincipalId string = 'UNVERIFIED'
param imagePullPrincipalId string = 'UNVERIFIED'

param storageAccountName string = 'UNVERIFIED'
param brokerKeyVaultName string = 'UNVERIFIED'
param githubAppCredentialSecretName string = 'UNVERIFIED'
param requestApprovalVerificationKeySecretName string = 'UNVERIFIED'
param operationsTableName string = 'operations'
param replayTableName string = 'replay'
param preparationQueueName string = 'preparation'
param executionQueueName string = 'execution'
param auditContainerName string = 'promotion-audit'

resource brokerRg 'Microsoft.Resources/resourceGroups@2022-09-01' existing = {
  name: brokerResourceGroupName
}

resource apiRg 'Microsoft.Resources/resourceGroups@2022-09-01' existing = {
  scope: subscription(apiSubscriptionId)
  name: apiResourceGroupName
}

resource acrRg 'Microsoft.Resources/resourceGroups@2022-09-01' existing = {
  scope: subscription(acrSubscriptionId)
  name: acrResourceGroupName
}
resource productionApi 'Microsoft.App/containerApps@2025-07-01' existing = {
  scope: apiRg
  name: productionApiName
}
resource brokerAcr 'Microsoft.ContainerRegistry/registries@2023-07-01' existing = {
  scope: acrRg
  name: acrName
}

resource operationsRole 'Microsoft.Authorization/roleDefinitions@2022-04-01' = if (deployEnabled) {
  name: guid(subscription().id, brokerResourceGroupName, 'api-promotion-operations-data')
  properties: {
    roleName: 'Scrolith API Promotion Operations Data'
    description: 'Read and update operation entities only at the dedicated operations table; no delete or table management.'
    type: 'CustomRole'
    assignableScopes: [brokerRg.id]
    permissions: [{ actions: [], notActions: [], dataActions: [
      'Microsoft.Storage/storageAccounts/tableServices/tables/entities/read'
      'Microsoft.Storage/storageAccounts/tableServices/tables/entities/write'
      'Microsoft.Storage/storageAccounts/tableServices/tables/entities/add/action'
      'Microsoft.Storage/storageAccounts/tableServices/tables/entities/update/action'
    ], notDataActions: [] }]
  }
}

resource replayRole 'Microsoft.Authorization/roleDefinitions@2022-04-01' = if (deployEnabled) {
  name: guid(subscription().id, brokerResourceGroupName, 'api-promotion-replay-insert')
  properties: {
    roleName: 'Scrolith API Promotion Replay Insert'
    description: 'Insert-only replay entities at the dedicated replay table.'
    type: 'CustomRole'
    assignableScopes: [brokerRg.id]
    permissions: [{ actions: [], notActions: [], dataActions: [
      'Microsoft.Storage/storageAccounts/tableServices/tables/entities/add/action'
    ], notDataActions: [] }]
  }
}

resource auditRole 'Microsoft.Authorization/roleDefinitions@2022-04-01' = if (deployEnabled) {
  name: guid(subscription().id, brokerResourceGroupName, 'api-promotion-audit-append')
  properties: {
    roleName: 'Scrolith API Promotion Audit Append'
    description: 'Read container/immutability policy and create new blobs; no audit content read, update, or delete.'
    type: 'CustomRole'
    assignableScopes: [brokerRg.id]
    permissions: [{
      actions: [
        'Microsoft.Storage/storageAccounts/blobServices/containers/read'
        'Microsoft.Storage/storageAccounts/blobServices/containers/immutabilityPolicies/read'
      ]
      notActions: []
      dataActions: ['Microsoft.Storage/storageAccounts/blobServices/containers/blobs/add/action']
      notDataActions: []
    }]
  }
}

resource apiReadRole 'Microsoft.Authorization/roleDefinitions@2022-04-01' = if (deployEnabled) {
  name: guid(subscription().id, apiSubscriptionId, apiResourceGroupName, 'api-promotion-api-read')
  properties: {
    roleName: 'Scrolith API Promotion App Reader'
    description: 'Read only the fixed production API Container App.'
    type: 'CustomRole'
    assignableScopes: [apiRg.id]
    permissions: [{ actions: ['Microsoft.App/containerApps/read'], notActions: [], dataActions: [], notDataActions: [] }]
  }
}

resource apiExecuteRole 'Microsoft.Authorization/roleDefinitions@2022-04-01' = if (deployEnabled) {
  name: guid(subscription().id, apiSubscriptionId, apiResourceGroupName, 'api-promotion-api-image-execute')
  properties: {
    roleName: 'Scrolith API Promotion App Image Executor'
    description: 'Read/write only the fixed API app. Azure does not field-scope write; broker code enforces image-only mutation.'
    type: 'CustomRole'
    assignableScopes: [apiRg.id]
    permissions: [{ actions: ['Microsoft.App/containerApps/read', 'Microsoft.App/containerApps/write'], notActions: [], dataActions: [], notDataActions: [] }]
  }
}

var deploymentGateOpen = deploymentGate == 'AUTHORIZED'
var brokerSubscriptionMatches = expectedBrokerSubscriptionId != 'UNVERIFIED' && subscription().subscriptionId == expectedBrokerSubscriptionId
var resourceGroupsVerified = brokerResourceGroupName != 'UNVERIFIED' && apiSubscriptionId != 'UNVERIFIED' && apiResourceGroupName != 'UNVERIFIED' && acrSubscriptionId != 'UNVERIFIED' && acrResourceGroupName != 'UNVERIFIED'
var apiTargetMatches = productionApiName == 'ca-scrolith-api-sea-prod' && expectedApiResourceId != 'UNVERIFIED' && toLower(productionApi.id) == toLower(expectedApiResourceId)
var acrTargetMatches = acrName != 'UNVERIFIED' && expectedAcrResourceId != 'UNVERIFIED' && toLower(brokerAcr.id) == toLower(expectedAcrResourceId)
var registryReaderVerified = brokerImageRepository != 'UNVERIFIED' && acrRepositoryReaderRoleDefinitionId != 'UNVERIFIED'
var principalIdsVerified = controlPrincipalId != 'UNVERIFIED' && preparationPrincipalId != 'UNVERIFIED' && executionPrincipalId != 'UNVERIFIED' && imagePullPrincipalId != 'UNVERIFIED'
var identityNamesVerified = controlIdentityName != 'UNVERIFIED' && preparationIdentityName != 'UNVERIFIED' && executionIdentityName != 'UNVERIFIED' && imagePullIdentityName != 'UNVERIFIED'
var credentialScopeInputsVerified = brokerKeyVaultName != 'UNVERIFIED' && githubAppCredentialSecretName != 'UNVERIFIED' && requestApprovalVerificationKeySecretName != 'UNVERIFIED'
var deployEnabled = deploymentGateOpen && brokerSubscriptionMatches && resourceGroupsVerified && apiTargetMatches && acrTargetMatches && registryReaderVerified && principalIdsVerified && identityNamesVerified && credentialScopeInputsVerified

module brokerAssignments './modules/api-promotion-broker-broker-rg-assignments.bicep' = if (deployEnabled) {
  name: 'brokerResourceAssignments'
  scope: brokerRg
  params: {
    storageAccountName: storageAccountName
    keyVaultName: brokerKeyVaultName
    githubAppCredentialSecretName: githubAppCredentialSecretName
    requestApprovalVerificationKeySecretName: requestApprovalVerificationKeySecretName
    operationsTableName: operationsTableName
    replayTableName: replayTableName
    preparationQueueName: preparationQueueName
    executionQueueName: executionQueueName
    auditContainerName: auditContainerName
    controlPrincipalId: controlPrincipalId
    preparationPrincipalId: preparationPrincipalId
    executionPrincipalId: executionPrincipalId
    operationsRoleId: operationsRole.id
    replayRoleId: replayRole.id
    auditRoleId: auditRole.id
  }
}

module apiAssignments './modules/api-promotion-broker-api-rg-assignments.bicep' = if (deployEnabled) {
  name: 'apiResourceAssignments'
  scope: apiRg
  params: {
    productionApiName: productionApiName
    controlPrincipalId: controlPrincipalId
    preparationPrincipalId: preparationPrincipalId
    executionPrincipalId: executionPrincipalId
    apiReadRoleId: apiReadRole.id
    apiExecuteRoleId: apiExecuteRole.id
  }
}

module acrAssignment './modules/api-promotion-broker-acr-assignment.bicep' = if (deployEnabled) {
  name: 'acrRepositoryReadAssignment'
  scope: acrRg
  params: {
    acrName: acrName
    expectedAcrResourceId: expectedAcrResourceId
    brokerImageRepository: brokerImageRepository
    repositoryReaderRoleDefinitionId: acrRepositoryReaderRoleDefinitionId
    imagePullPrincipalId: imagePullPrincipalId
  }
}
