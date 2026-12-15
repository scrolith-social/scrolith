targetScope = 'resourceGroup'

param storageAccountName string
param keyVaultName string
param githubAppCredentialSecretName string
param requestApprovalVerificationKeySecretName string
param operationsTableName string
param replayTableName string
param preparationQueueName string
param executionQueueName string
param auditContainerName string
param controlPrincipalId string
param preparationPrincipalId string
param executionPrincipalId string
param operationsRoleId string
param replayRoleId string
param auditRoleId string

resource storage 'Microsoft.Storage/storageAccounts@2023-05-01' existing = {
  name: storageAccountName
}
resource tableService 'Microsoft.Storage/storageAccounts/tableServices@2023-05-01' existing = {
  parent: storage
  name: 'default'
}
resource operationsTable 'Microsoft.Storage/storageAccounts/tableServices/tables@2023-05-01' existing = {
  parent: tableService
  name: operationsTableName
}
resource replayTable 'Microsoft.Storage/storageAccounts/tableServices/tables@2023-05-01' existing = {
  parent: tableService
  name: replayTableName
}
resource queueService 'Microsoft.Storage/storageAccounts/queueServices@2023-05-01' existing = {
  parent: storage
  name: 'default'
}
resource preparationQueue 'Microsoft.Storage/storageAccounts/queueServices/queues@2023-05-01' existing = {
  parent: queueService
  name: preparationQueueName
}
resource executionQueue 'Microsoft.Storage/storageAccounts/queueServices/queues@2023-05-01' existing = {
  parent: queueService
  name: executionQueueName
}
resource blobService 'Microsoft.Storage/storageAccounts/blobServices@2023-05-01' existing = {
  parent: storage
  name: 'default'
}
resource auditContainer 'Microsoft.Storage/storageAccounts/blobServices/containers@2023-05-01' existing = {
  parent: blobService
  name: auditContainerName
}
resource vault 'Microsoft.KeyVault/vaults@2023-07-01' existing = {
  name: keyVaultName
}
resource githubAppCredential 'Microsoft.KeyVault/vaults/secrets@2023-07-01' existing = {
  parent: vault
  name: githubAppCredentialSecretName
}
resource requestApprovalVerificationKey 'Microsoft.KeyVault/vaults/secrets@2023-07-01' existing = {
  parent: vault
  name: requestApprovalVerificationKeySecretName
}

var queueSenderRoleId = subscriptionResourceId('Microsoft.Authorization/roleDefinitions', 'c6a89b2d-59bc-44d0-9896-0f6e12d7b80a')
var queueProcessorRoleId = subscriptionResourceId('Microsoft.Authorization/roleDefinitions', '8a0f0c08-91a1-4084-bc3d-661d67233fed')
var keyVaultSecretsUserRoleId = subscriptionResourceId('Microsoft.Authorization/roleDefinitions', '4633458b-17de-408a-b874-0445c86b69e6')

resource operationsControl 'Microsoft.Authorization/roleAssignments@2022-04-01' = {
  name: guid(operationsTable.id, controlPrincipalId, operationsRoleId)
  scope: operationsTable
  properties: { roleDefinitionId: operationsRoleId, principalId: controlPrincipalId, principalType: 'ServicePrincipal' }
}
resource operationsPreparation 'Microsoft.Authorization/roleAssignments@2022-04-01' = {
  name: guid(operationsTable.id, preparationPrincipalId, operationsRoleId)
  scope: operationsTable
  properties: { roleDefinitionId: operationsRoleId, principalId: preparationPrincipalId, principalType: 'ServicePrincipal' }
}
resource operationsExecution 'Microsoft.Authorization/roleAssignments@2022-04-01' = {
  name: guid(operationsTable.id, executionPrincipalId, operationsRoleId)
  scope: operationsTable
  properties: { roleDefinitionId: operationsRoleId, principalId: executionPrincipalId, principalType: 'ServicePrincipal' }
}
resource replayControl 'Microsoft.Authorization/roleAssignments@2022-04-01' = {
  name: guid(replayTable.id, controlPrincipalId, replayRoleId)
  scope: replayTable
  properties: { roleDefinitionId: replayRoleId, principalId: controlPrincipalId, principalType: 'ServicePrincipal' }
}
resource preparationSender 'Microsoft.Authorization/roleAssignments@2022-04-01' = {
  name: guid(preparationQueue.id, controlPrincipalId, queueSenderRoleId)
  scope: preparationQueue
  properties: { roleDefinitionId: queueSenderRoleId, principalId: controlPrincipalId, principalType: 'ServicePrincipal' }
}
resource executionSender 'Microsoft.Authorization/roleAssignments@2022-04-01' = {
  name: guid(executionQueue.id, controlPrincipalId, queueSenderRoleId)
  scope: executionQueue
  properties: { roleDefinitionId: queueSenderRoleId, principalId: controlPrincipalId, principalType: 'ServicePrincipal' }
}
resource preparationProcessor 'Microsoft.Authorization/roleAssignments@2022-04-01' = {
  name: guid(preparationQueue.id, preparationPrincipalId, queueProcessorRoleId)
  scope: preparationQueue
  properties: { roleDefinitionId: queueProcessorRoleId, principalId: preparationPrincipalId, principalType: 'ServicePrincipal' }
}
resource executionProcessor 'Microsoft.Authorization/roleAssignments@2022-04-01' = {
  name: guid(executionQueue.id, executionPrincipalId, queueProcessorRoleId)
  scope: executionQueue
  properties: { roleDefinitionId: queueProcessorRoleId, principalId: executionPrincipalId, principalType: 'ServicePrincipal' }
}
resource preparationAudit 'Microsoft.Authorization/roleAssignments@2022-04-01' = {
  name: guid(auditContainer.id, preparationPrincipalId, auditRoleId)
  scope: auditContainer
  properties: { roleDefinitionId: auditRoleId, principalId: preparationPrincipalId, principalType: 'ServicePrincipal' }
}
resource executionAudit 'Microsoft.Authorization/roleAssignments@2022-04-01' = {
  name: guid(auditContainer.id, executionPrincipalId, auditRoleId)
  scope: auditContainer
  properties: { roleDefinitionId: auditRoleId, principalId: executionPrincipalId, principalType: 'ServicePrincipal' }
}
resource controlVaultRead 'Microsoft.Authorization/roleAssignments@2022-04-01' = {
  name: guid(githubAppCredential.id, controlPrincipalId, keyVaultSecretsUserRoleId)
  scope: githubAppCredential
  properties: { roleDefinitionId: keyVaultSecretsUserRoleId, principalId: controlPrincipalId, principalType: 'ServicePrincipal' }
}
resource controlApprovalKeyRead 'Microsoft.Authorization/roleAssignments@2022-04-01' = {
  name: guid(requestApprovalVerificationKey.id, controlPrincipalId, keyVaultSecretsUserRoleId)
  scope: requestApprovalVerificationKey
  properties: { roleDefinitionId: keyVaultSecretsUserRoleId, principalId: controlPrincipalId, principalType: 'ServicePrincipal' }
}
resource preparationVaultRead 'Microsoft.Authorization/roleAssignments@2022-04-01' = {
  name: guid(githubAppCredential.id, preparationPrincipalId, keyVaultSecretsUserRoleId)
  scope: githubAppCredential
  properties: { roleDefinitionId: keyVaultSecretsUserRoleId, principalId: preparationPrincipalId, principalType: 'ServicePrincipal' }
}
