targetScope = 'resourceGroup'

// Deliberately closed: only UNVERIFIED is an allowed value. The declarations
// below are a review scaffold and cannot create resources until a later,
// separately reviewed change supplies verified pins and an authorized gate.
@allowed([
  'UNVERIFIED'
])
@description('Must remain UNVERIFIED in this proposal. An enabled value requires a separate approved PR.')
param deploymentGate string = 'UNVERIFIED'

@description('Exact destination resource group name; not established by this PR.')
param expectedResourceGroupName string = 'UNVERIFIED'
@description('Approved region; not selected by this PR.')
param location string = 'UNVERIFIED'
@description('Existing approved Container Apps environment resource ID; never create a duplicate environment.')
param managedEnvironmentId string = 'UNVERIFIED'
@description('Existing VNet subnet for Storage private endpoints.')
param privateEndpointSubnetId string = 'UNVERIFIED'
@description('Existing private DNS zone resource IDs for Blob, Table, and Queue endpoints.')
param blobPrivateDnsZoneId string = 'UNVERIFIED'
param tablePrivateDnsZoneId string = 'UNVERIFIED'
param queuePrivateDnsZoneId string = 'UNVERIFIED'
param keyVaultPrivateDnsZoneId string = 'UNVERIFIED'
@description('Exact immutable broker OCI reference; no image is approved in this PR.')
param brokerImageDigest string = 'UNVERIFIED'
param brokerRegistryServer string = 'UNVERIFIED'
@description('Versioned Key Vault secret URI for the read-only GitHub App credential; no secret value.')
param githubAppCredentialVersionUri string = 'UNVERIFIED'
@description('Name of the single GitHub App credential secret in the dedicated broker vault.')
param githubAppCredentialSecretName string = 'UNVERIFIED'
@description('Versioned public-key URI used only to verify request-bound security-owner approvals.')
param requestApprovalVerificationKeyVersionUri string = 'UNVERIFIED'
@description('Name of the request-approval verification public-key secret in the dedicated broker vault.')
param requestApprovalVerificationKeySecretName string = 'UNVERIFIED'

@description('Names and resource sizing require an approved cost worksheet.')
param storageAccountName string = 'UNVERIFIED'
param keyVaultName string = 'UNVERIFIED'
param controlIdentityName string = 'UNVERIFIED'
param preparationIdentityName string = 'UNVERIFIED'
param executionIdentityName string = 'UNVERIFIED'
param imagePullIdentityName string = 'UNVERIFIED'
param controlAppName string = 'UNVERIFIED'
param preparationWorkerName string = 'UNVERIFIED'
param executionWorkerName string = 'UNVERIFIED'
@allowed(['Standard_LRS', 'Standard_ZRS', 'Standard_GRS', 'Standard_GZRS'])
param storageSku string
@minValue(7)
@maxValue(90)
param keyVaultSoftDeleteRetentionDays int
@allowed(['0.25', '0.5', '0.75', '1', '1.25', '1.5', '1.75', '2'])
param controlCpu string
param controlMemory string
@allowed(['0.25', '0.5', '0.75', '1', '1.25', '1.5', '1.75', '2'])
param workerCpu string
param workerMemory string
@minValue(0)
param controlMinReplicas int
@minValue(1)
param controlMaxReplicas int
@minValue(0)
param workerMinReplicas int
@minValue(1)
param workerMaxReplicas int

var deploymentGateOpen = deploymentGate == 'AUTHORIZED'
var targetGroupMatches = expectedResourceGroupName != 'UNVERIFIED' && resourceGroup().name == expectedResourceGroupName
var networkInputsVerified = location != 'UNVERIFIED' && managedEnvironmentId != 'UNVERIFIED' && privateEndpointSubnetId != 'UNVERIFIED' && blobPrivateDnsZoneId != 'UNVERIFIED' && tablePrivateDnsZoneId != 'UNVERIFIED' && queuePrivateDnsZoneId != 'UNVERIFIED' && keyVaultPrivateDnsZoneId != 'UNVERIFIED'
var credentialUriParts = split(githubAppCredentialVersionUri, '/')
var credentialUriPartsSafe = length(credentialUriParts) == 6 ? credentialUriParts : split('https://unverified${environment().suffixes.keyvaultDns}/secrets/unverified/unverified', '/')
var credentialUriMatchesDedicatedSecret = keyVaultName != 'UNVERIFIED' && githubAppCredentialSecretName != 'UNVERIFIED' && length(credentialUriParts) == 6 && toLower(credentialUriPartsSafe[0]) == 'https:' && credentialUriPartsSafe[1] == '' && toLower(credentialUriPartsSafe[2]) == toLower('${keyVaultName}${environment().suffixes.keyvaultDns}') && credentialUriPartsSafe[3] == 'secrets' && toLower(credentialUriPartsSafe[4]) == toLower(githubAppCredentialSecretName) && credentialUriPartsSafe[5] != '' && !contains(credentialUriPartsSafe[5], '?') && !contains(credentialUriPartsSafe[5], '#')
var approvalKeyUriParts = split(requestApprovalVerificationKeyVersionUri, '/')
var approvalKeyUriPartsSafe = length(approvalKeyUriParts) == 6 ? approvalKeyUriParts : split('https://unverified${environment().suffixes.keyvaultDns}/secrets/unverified/unverified', '/')
var approvalKeyUriMatchesDedicatedSecret = keyVaultName != 'UNVERIFIED' && requestApprovalVerificationKeySecretName != 'UNVERIFIED' && requestApprovalVerificationKeySecretName != githubAppCredentialSecretName && length(approvalKeyUriParts) == 6 && toLower(approvalKeyUriPartsSafe[0]) == 'https:' && approvalKeyUriPartsSafe[1] == '' && toLower(approvalKeyUriPartsSafe[2]) == toLower('${keyVaultName}${environment().suffixes.keyvaultDns}') && approvalKeyUriPartsSafe[3] == 'secrets' && toLower(approvalKeyUriPartsSafe[4]) == toLower(requestApprovalVerificationKeySecretName) && approvalKeyUriPartsSafe[5] != '' && !contains(approvalKeyUriPartsSafe[5], '?') && !contains(approvalKeyUriPartsSafe[5], '#')
var imageAndSecretInputsVerified = brokerImageDigest != 'UNVERIFIED' && brokerRegistryServer != 'UNVERIFIED' && githubAppCredentialVersionUri != 'UNVERIFIED' && credentialUriMatchesDedicatedSecret && requestApprovalVerificationKeyVersionUri != 'UNVERIFIED' && approvalKeyUriMatchesDedicatedSecret
var resourceNamesVerified = storageAccountName != 'UNVERIFIED' && keyVaultName != 'UNVERIFIED' && controlIdentityName != 'UNVERIFIED' && preparationIdentityName != 'UNVERIFIED' && executionIdentityName != 'UNVERIFIED' && imagePullIdentityName != 'UNVERIFIED' && controlAppName != 'UNVERIFIED' && githubAppCredentialSecretName != 'UNVERIFIED' && requestApprovalVerificationKeySecretName != 'UNVERIFIED'
var sizingInputsValid = controlMemory != 'UNVERIFIED' && workerMemory != 'UNVERIFIED' && controlMinReplicas <= controlMaxReplicas && workerMinReplicas <= workerMaxReplicas
var deployEnabled = deploymentGateOpen && targetGroupMatches && networkInputsVerified && imageAndSecretInputsVerified && resourceNamesVerified && sizingInputsValid

resource controlIdentity 'Microsoft.ManagedIdentity/userAssignedIdentities@2023-01-31' = if (deployEnabled) {
  name: controlIdentityName
  location: location
}

resource preparationIdentity 'Microsoft.ManagedIdentity/userAssignedIdentities@2023-01-31' = if (deployEnabled) {
  name: preparationIdentityName
  location: location
}

resource executionIdentity 'Microsoft.ManagedIdentity/userAssignedIdentities@2023-01-31' = if (deployEnabled) {
  name: executionIdentityName
  location: location
}

resource imagePullIdentity 'Microsoft.ManagedIdentity/userAssignedIdentities@2023-01-31' = if (deployEnabled) {
  name: imagePullIdentityName
  location: location
}

resource brokerStorage 'Microsoft.Storage/storageAccounts@2023-05-01' = if (deployEnabled) {
  name: storageAccountName
  location: location
  sku: { name: storageSku }
  kind: 'StorageV2'
  properties: {
    allowBlobPublicAccess: false
    allowSharedKeyAccess: false
    defaultToOAuthAuthentication: true
    minimumTlsVersion: 'TLS1_2'
    publicNetworkAccess: 'Disabled'
    supportsHttpsTrafficOnly: true
    networkAcls: {
      bypass: 'None'
      defaultAction: 'Deny'
      ipRules: []
      virtualNetworkRules: []
    }
  }
}

resource brokerKeyVault 'Microsoft.KeyVault/vaults@2023-07-01' = if (deployEnabled) {
  name: keyVaultName
  location: location
  properties: {
    tenantId: tenant().tenantId
    sku: { family: 'A', name: 'standard' }
    enableRbacAuthorization: true
    enablePurgeProtection: true
    enableSoftDelete: true
    softDeleteRetentionInDays: keyVaultSoftDeleteRetentionDays
    publicNetworkAccess: 'Disabled'
    networkAcls: {
      bypass: 'None'
      defaultAction: 'Deny'
      ipRules: []
      virtualNetworkRules: []
    }
  }
}

resource blobService 'Microsoft.Storage/storageAccounts/blobServices@2023-05-01' = if (deployEnabled) {
  parent: brokerStorage
  name: 'default'
  properties: {}
}

resource auditContainer 'Microsoft.Storage/storageAccounts/blobServices/containers@2023-05-01' = if (deployEnabled) {
  parent: blobService
  name: 'promotion-audit'
  properties: {
    publicAccess: 'None'
  }
}

resource tableService 'Microsoft.Storage/storageAccounts/tableServices@2023-05-01' = if (deployEnabled) {
  parent: brokerStorage
  name: 'default'
  properties: {}
}

resource operationsTable 'Microsoft.Storage/storageAccounts/tableServices/tables@2023-05-01' = if (deployEnabled) {
  parent: tableService
  name: 'operations'
}

resource replayTable 'Microsoft.Storage/storageAccounts/tableServices/tables@2023-05-01' = if (deployEnabled) {
  parent: tableService
  name: 'replay'
}

resource queueService 'Microsoft.Storage/storageAccounts/queueServices@2023-05-01' = if (deployEnabled) {
  parent: brokerStorage
  name: 'default'
  properties: {}
}

resource preparationQueue 'Microsoft.Storage/storageAccounts/queueServices/queues@2023-05-01' = if (deployEnabled) {
  parent: queueService
  name: 'preparation'
}

resource executionQueue 'Microsoft.Storage/storageAccounts/queueServices/queues@2023-05-01' = if (deployEnabled) {
  parent: queueService
  name: 'execution'
}

resource blobPrivateEndpoint 'Microsoft.Network/privateEndpoints@2023-09-01' = if (deployEnabled) {
  name: 'pe-${storageAccountName}-blob'
  location: location
  properties: {
    subnet: { id: privateEndpointSubnetId }
    privateLinkServiceConnections: [{
      name: 'blob'
      properties: {
        privateLinkServiceId: brokerStorage.id
        groupIds: ['blob']
      }
    }]
  }
}

resource tablePrivateEndpoint 'Microsoft.Network/privateEndpoints@2023-09-01' = if (deployEnabled) {
  name: 'pe-${storageAccountName}-table'
  location: location
  properties: {
    subnet: { id: privateEndpointSubnetId }
    privateLinkServiceConnections: [{
      name: 'table'
      properties: {
        privateLinkServiceId: brokerStorage.id
        groupIds: ['table']
      }
    }]
  }
}

resource queuePrivateEndpoint 'Microsoft.Network/privateEndpoints@2023-09-01' = if (deployEnabled) {
  name: 'pe-${storageAccountName}-queue'
  location: location
  properties: {
    subnet: { id: privateEndpointSubnetId }
    privateLinkServiceConnections: [{
      name: 'queue'
      properties: {
        privateLinkServiceId: brokerStorage.id
        groupIds: ['queue']
      }
    }]
  }
}

resource keyVaultPrivateEndpoint 'Microsoft.Network/privateEndpoints@2023-09-01' = if (deployEnabled) {
  name: 'pe-${keyVaultName}-vault'
  location: location
  properties: {
    subnet: { id: privateEndpointSubnetId }
    privateLinkServiceConnections: [{
      name: 'vault'
      properties: {
        privateLinkServiceId: brokerKeyVault.id
        groupIds: ['vault']
      }
    }]
  }
}

resource blobDnsGroup 'Microsoft.Network/privateEndpoints/privateDnsZoneGroups@2023-09-01' = if (deployEnabled) {
  parent: blobPrivateEndpoint
  name: 'default'
  properties: {
    privateDnsZoneConfigs: [{ name: 'blob', properties: { privateDnsZoneId: blobPrivateDnsZoneId } }]
  }
}

resource tableDnsGroup 'Microsoft.Network/privateEndpoints/privateDnsZoneGroups@2023-09-01' = if (deployEnabled) {
  parent: tablePrivateEndpoint
  name: 'default'
  properties: {
    privateDnsZoneConfigs: [{ name: 'table', properties: { privateDnsZoneId: tablePrivateDnsZoneId } }]
  }
}

resource queueDnsGroup 'Microsoft.Network/privateEndpoints/privateDnsZoneGroups@2023-09-01' = if (deployEnabled) {
  parent: queuePrivateEndpoint
  name: 'default'
  properties: {
    privateDnsZoneConfigs: [{ name: 'queue', properties: { privateDnsZoneId: queuePrivateDnsZoneId } }]
  }
}

resource keyVaultDnsGroup 'Microsoft.Network/privateEndpoints/privateDnsZoneGroups@2023-09-01' = if (deployEnabled) {
  parent: keyVaultPrivateEndpoint
  name: 'default'
  properties: {
    privateDnsZoneConfigs: [{ name: 'vault', properties: { privateDnsZoneId: keyVaultPrivateDnsZoneId } }]
  }
}

resource controlApp 'Microsoft.App/containerApps@2025-07-01' = if (deployEnabled) {
  name: controlAppName
  location: location
  identity: {
    type: 'UserAssigned'
    userAssignedIdentities: {
      '${controlIdentity.id}': {}
      '${imagePullIdentity.id}': {}
    }
  }
  properties: {
    managedEnvironmentId: managedEnvironmentId
    configuration: {
      activeRevisionsMode: 'Single'
      ingress: {
        external: false
        targetPort: 8080
        transport: 'auto'
        allowInsecure: false
      }
      registries: [{
        server: brokerRegistryServer
        identity: imagePullIdentity.id
      }]
    }
    template: {
      containers: [{
        name: 'broker-control'
        image: brokerImageDigest
        resources: { cpu: json(controlCpu), memory: controlMemory }
        env: [
          { name: 'NODE_ENV', value: 'production' }
          { name: 'BROKER_COMPONENT', value: 'control-api' }
          { name: 'BROKER_MANAGED_IDENTITY_CLIENT_ID', value: controlIdentity!.properties.clientId }
          { name: 'PORT', value: '8080' }
        ]
        probes: [
          { type: 'Startup', httpGet: { path: '/healthz', port: 8080, scheme: 'HTTP' }, periodSeconds: 10, timeoutSeconds: 2, failureThreshold: 30 }
          { type: 'Liveness', httpGet: { path: '/healthz', port: 8080, scheme: 'HTTP' }, periodSeconds: 10, timeoutSeconds: 2, failureThreshold: 3 }
          { type: 'Readiness', httpGet: { path: '/readyz', port: 8080, scheme: 'HTTP' }, periodSeconds: 10, timeoutSeconds: 2, failureThreshold: 3 }
        ]
      }]
      scale: { minReplicas: controlMinReplicas, maxReplicas: controlMaxReplicas }
    }
  }
}

resource preparationWorker 'Microsoft.App/containerApps@2025-07-01' = if (deployEnabled) {
  name: preparationWorkerName
  location: location
  identity: {
    type: 'UserAssigned'
    userAssignedIdentities: {
      '${preparationIdentity.id}': {}
      '${imagePullIdentity.id}': {}
    }
  }
  properties: {
    managedEnvironmentId: managedEnvironmentId
    configuration: {
      activeRevisionsMode: 'Single'
      registries: [{ server: brokerRegistryServer, identity: imagePullIdentity.id }]
    }
    template: {
      containers: [{
        name: 'broker-preparation-worker'
        image: brokerImageDigest
        resources: { cpu: json(workerCpu), memory: workerMemory }
        env: [
          { name: 'NODE_ENV', value: 'production' }
          { name: 'BROKER_COMPONENT', value: 'preparation-worker' }
          { name: 'BROKER_MANAGED_IDENTITY_CLIENT_ID', value: preparationIdentity!.properties.clientId }
          { name: 'PORT', value: '8080' }
        ]
        probes: [
          { type: 'Startup', httpGet: { path: '/healthz', port: 8080, scheme: 'HTTP' }, periodSeconds: 10, timeoutSeconds: 2, failureThreshold: 30 }
          { type: 'Liveness', httpGet: { path: '/healthz', port: 8080, scheme: 'HTTP' }, periodSeconds: 10, timeoutSeconds: 2, failureThreshold: 3 }
          { type: 'Readiness', httpGet: { path: '/readyz', port: 8080, scheme: 'HTTP' }, periodSeconds: 10, timeoutSeconds: 2, failureThreshold: 3 }
        ]
      }]
      scale: { minReplicas: workerMinReplicas, maxReplicas: workerMaxReplicas }
    }
  }
}

resource executionWorker 'Microsoft.App/containerApps@2025-07-01' = if (deployEnabled) {
  name: executionWorkerName
  location: location
  identity: {
    type: 'UserAssigned'
    userAssignedIdentities: {
      '${executionIdentity.id}': {}
      '${imagePullIdentity.id}': {}
    }
  }
  properties: {
    managedEnvironmentId: managedEnvironmentId
    configuration: {
      activeRevisionsMode: 'Single'
      registries: [{ server: brokerRegistryServer, identity: imagePullIdentity.id }]
    }
    template: {
      containers: [{
        name: 'broker-execution-worker'
        image: brokerImageDigest
        resources: { cpu: json(workerCpu), memory: workerMemory }
        env: [
          { name: 'NODE_ENV', value: 'production' }
          { name: 'BROKER_COMPONENT', value: 'execution-worker' }
          { name: 'BROKER_MANAGED_IDENTITY_CLIENT_ID', value: executionIdentity!.properties.clientId }
          { name: 'PORT', value: '8080' }
        ]
        probes: [
          { type: 'Startup', httpGet: { path: '/healthz', port: 8080, scheme: 'HTTP' }, periodSeconds: 10, timeoutSeconds: 2, failureThreshold: 30 }
          { type: 'Liveness', httpGet: { path: '/healthz', port: 8080, scheme: 'HTTP' }, periodSeconds: 10, timeoutSeconds: 2, failureThreshold: 3 }
          { type: 'Readiness', httpGet: { path: '/readyz', port: 8080, scheme: 'HTTP' }, periodSeconds: 10, timeoutSeconds: 2, failureThreshold: 3 }
        ]
      }]
      scale: { minReplicas: workerMinReplicas, maxReplicas: workerMaxReplicas }
    }
  }
}

// The audit container policy is intentionally not created or locked here.
// Its duration and lock are owner-controlled, separately reviewed decisions.
