targetScope = 'resourceGroup'

// Candidate-only deployment. This template is pinned to the existing, isolated
// KYC candidate resource group and environment. It cannot target production.
// It is intentionally infrastructure-only by default; workloads are created
// only when deployWorkloads, the explicit acknowledgment, reviewed image
// digests, and versioned Key Vault secret references all pass their gates.

@description('Create the candidate API, frontend, private scanner, and manual migrator job. Leave false for the first infrastructure/secrets phase.')
param deployWorkloads bool = false

@description('Required workload-deployment acknowledgment string.')
param workloadApproval string = ''

@description('Exact acknowledgment to use the already-verified pull identity and its existing AcrPull grant on the separate workload ACR. This does not create or change ACR roles.')
param workloadAcrPullAccessApproval string = ''

@description('Exact non-secret acknowledgment that both protected database URLs use sslmode=verify-full with sslrootcert pointing to the mounted candidate CA bundle.')
param postgresTlsVerificationApproval string = ''

@description('Verified default domain of the existing internal candidate ACA environment; checked against the pinned frontend source.')
@allowed([
  'greenstone-a48e47cf.southeastasia.azurecontainerapps.io'
])
param candidateEnvironmentDomain string = 'greenstone-a48e47cf.southeastasia.azurecontainerapps.io'

@description('Update the two existing candidate ACR repository role conditions only after separate owner approval.')
param configureCandidateAcrRepositoryAccess bool = false

@description('Exact acknowledgment for the candidate-only six-repository ACR condition update.')
param acrRepositoryAccessApproval string = ''

@description('Globally unique name for the candidate API Key Vault. Use a name approved by the resource owner.')
@minLength(3)
@maxLength(24)
param apiVaultName string

@description('Globally unique name for the candidate scanner Key Vault. Use a name approved by the resource owner.')
@minLength(3)
@maxLength(24)
param scannerVaultName string

@description('Globally unique name for the candidate migration Key Vault. Use a name approved by the resource owner.')
@minLength(3)
@maxLength(24)
param migratorVaultName string

@description('SHA-256 hex digest for a reviewed API image built from this root source. Tag-only images are not accepted by this template.')
param apiImageDigestHex string = ''

@description('SHA-256 hex digest for the reviewed PostgreSQL migrator image built from this root source.')
param migratorImageDigestHex string = ''

@description('SHA-256 hex digest for the reviewed candidate frontend image built from the pinned PR #201 frontend source.')
@maxLength(64)
param frontendImageDigestHex string = ''

@description('Exact geezle submodule commit used to build the candidate frontend image. Only PR #201 source is accepted.')
@allowed([
  ''
  '4ba640f1ce7eb5fd6eda81030d4567e0ca4feb9e'
])
param frontendSourceCommit string = ''

@description('Exact reviewed candidate root commit used to build the API, migrator, ClamAV, and TLS bridge images.')
@allowed([
  ''
  'c45ae40c8f054abd35c8698f838056be9122663d'
])
param rootSourceCommit string = ''

@description('SHA-256 hex digest for the reviewed ClamAV image mirrored into the candidate ACR.')
param clamAvImageDigestHex string = ''

@description('SHA-256 hex digest for the reviewed Scrolith mTLS bridge image built from this root source.')
param scannerBridgeImageDigestHex string = ''

@description('SHA-256 hex digest for a reviewed Redis image mirrored into the candidate ACR.')
param redisImageDigestHex string = ''

@description('Versioned Key Vault secret URI for the candidate runtime DATABASE_URL. Secret must point only to the candidate acceptance database.')
param runtimeDatabaseUrlSecretUri string = ''

@description('Versioned Key Vault secret URI for the raw PEM Azure PostgreSQL CA bundle mounted into the API container.')
param apiPostgresCaBundleSecretUri string = ''

@description('Versioned Key Vault secret URI for a candidate-only JWT signing key.')
param jwtSecretUri string = ''

@description('Versioned Key Vault secret URI for the API-side ClamAV trust CA PEM, base64 encoded.')
param scannerClientCaSecretUri string = ''

@description('Versioned Key Vault secret URI for the API mTLS client certificate PEM, base64 encoded.')
param scannerClientCertificateSecretUri string = ''

@description('Versioned Key Vault secret URI for the API mTLS private key PEM, base64 encoded.')
param scannerClientPrivateKeySecretUri string = ''

@description('Versioned Key Vault secret URI for the scanner server certificate PEM, base64 encoded.')
param scannerServerCertificateSecretUri string = ''

@description('Versioned Key Vault secret URI for the scanner server private key PEM, base64 encoded.')
param scannerServerPrivateKeySecretUri string = ''

@description('Versioned Key Vault secret URI for the scanner client CA PEM, base64 encoded.')
param scannerClientAuthoritySecretUri string = ''

@description('Versioned Key Vault secret URI for the candidate migrator DATABASE_URL.')
param migratorDatabaseUrlSecretUri string = ''

@description('Versioned Key Vault secret URI for the raw PEM Azure PostgreSQL CA bundle mounted into the migrator job.')
param migratorPostgresCaBundleSecretUri string = ''

var candidateResourceGroupName = 'rg-scrolith-kyc-pr179-candidate-20261127'
var candidateEnvironmentName = 'cae-kyc-pr179-cand-20261127'
var candidateVnetName = 'vnet-kyc-pr179-cand-20261127'
var candidateStorageAccountName = 'scrolithkycpr179b27'
var candidatePostgresServerName = 'scrolithkycpg179sea27'
var candidatePublicationAcrName = 'scrolithkycpr179cand20261203'
var candidatePublicationAcrResourceGroupName = candidateResourceGroupName
var candidateWorkloadAcrName = 'scrolithkyccand20261126'
var candidateWorkloadAcrResourceGroupName = 'rg-scrolith-kyc-private-candidate-20261126'
var location = 'southeastasia'
var apiAppName = 'ca-kyc-pr179-api-cand'
var frontendAppName = 'ca-kyc-pr179-frontend-cand'
var scannerAppName = 'ca-kyc-pr179-scanner-cand'
var migratorJobName = 'job-kyc-pr179-migrator-cand'
var apiIdentityName = 'id-kyc-pr179-api-accept'
var scannerIdentityName = 'id-kyc-pr179-scanner-accept'
var migratorIdentityName = 'id-kyc-pr179-migrator-accept'
var workloadAcrPullIdentityName = 'id-kyc-pr179-acr-pull-accept'
var candidateDatabaseName = 'scrolith_kyc_acceptance_test'
var candidateBlobContainerName = 'kyc-acceptance-20261201'
var frontendImage = '${workloadAcrLoginServer}/scrolith/kyc-frontend-candidate@sha256:${frontendImageDigestHex}'
var expectedFrontendSourceCommit = '4ba640f1ce7eb5fd6eda81030d4567e0ca4feb9e'
var expectedRootSourceCommit = 'c45ae40c8f054abd35c8698f838056be9122663d'
var apiImage = '${workloadAcrLoginServer}/scrolith/kyc-api@sha256:${apiImageDigestHex}'
var migratorImage = '${workloadAcrLoginServer}/scrolith/kyc-migrator@sha256:${migratorImageDigestHex}'
var clamAvImage = '${workloadAcrLoginServer}/scrolith/clamav@sha256:${clamAvImageDigestHex}'
var scannerBridgeImage = '${workloadAcrLoginServer}/scrolith/clamav-tls-bridge@sha256:${scannerBridgeImageDigestHex}'
var redisImage = '${workloadAcrLoginServer}/scrolith/kyc-redis@sha256:${redisImageDigestHex}'
var expectedCandidateEnvironmentDomain = 'greenstone-a48e47cf.southeastasia.azurecontainerapps.io'
var frontendOrigin = 'https://${frontendAppName}.${candidateEnvironmentDomain}'
var apiOrigin = 'https://${apiAppName}.${candidateEnvironmentDomain}'
var candidateEnvironmentDomainMatchesFrontendPin = candidateEnvironmentDomain == expectedCandidateEnvironmentDomain
var scannerTlsServerName = '${scannerAppName}.internal.${candidateEnvironmentDomain}'
var workloadImageInputsPresent = length(apiImageDigestHex) == 64 && length(migratorImageDigestHex) == 64 && length(frontendImageDigestHex) == 64 && frontendSourceCommit == expectedFrontendSourceCommit && rootSourceCommit == expectedRootSourceCommit && length(clamAvImageDigestHex) == 64 && length(scannerBridgeImageDigestHex) == 64 && length(redisImageDigestHex) == 64
var workloadSecretUrisPresent = startsWith(runtimeDatabaseUrlSecretUri, 'https://') && contains(runtimeDatabaseUrlSecretUri, '/secrets/') && startsWith(apiPostgresCaBundleSecretUri, 'https://') && contains(apiPostgresCaBundleSecretUri, '/secrets/') && startsWith(jwtSecretUri, 'https://') && contains(jwtSecretUri, '/secrets/') && startsWith(scannerClientCaSecretUri, 'https://') && contains(scannerClientCaSecretUri, '/secrets/') && startsWith(scannerClientCertificateSecretUri, 'https://') && contains(scannerClientCertificateSecretUri, '/secrets/') && startsWith(scannerClientPrivateKeySecretUri, 'https://') && contains(scannerClientPrivateKeySecretUri, '/secrets/') && startsWith(scannerServerCertificateSecretUri, 'https://') && contains(scannerServerCertificateSecretUri, '/secrets/') && startsWith(scannerServerPrivateKeySecretUri, 'https://') && contains(scannerServerPrivateKeySecretUri, '/secrets/') && startsWith(scannerClientAuthoritySecretUri, 'https://') && contains(scannerClientAuthoritySecretUri, '/secrets/') && startsWith(migratorDatabaseUrlSecretUri, 'https://') && contains(migratorDatabaseUrlSecretUri, '/secrets/') && startsWith(migratorPostgresCaBundleSecretUri, 'https://') && contains(migratorPostgresCaBundleSecretUri, '/secrets/')
var acrRepositoryAccessChangeEnabled = configureCandidateAcrRepositoryAccess && acrRepositoryAccessApproval == 'UPDATE_KYC_CANDIDATE_ACR_ABAC'
var workloadAcrPullAccessApproved = workloadAcrPullAccessApproval == 'USE_VERIFIED_KYC_WORKLOAD_ACR_PULL'
var postgresTlsVerificationApproved = postgresTlsVerificationApproval == 'VERIFY_FULL_CANDIDATE_POSTGRES_TLS'
var workloadDeploymentEnabled = deployWorkloads && workloadApproval == 'DEPLOY_KYC_CANDIDATE_WORKLOADS' && workloadAcrPullAccessApproved && postgresTlsVerificationApproved && candidateEnvironmentDomainMatchesFrontendPin && workloadImageInputsPresent && workloadSecretUrisPresent
var keyVaultSecretsUserRoleId = subscriptionResourceId('Microsoft.Authorization/roleDefinitions', '4633458b-17de-408a-b874-0445c86b69e6')
var blobDataContributorRoleId = subscriptionResourceId('Microsoft.Authorization/roleDefinitions', 'ba92f5b4-2d11-453d-a403-e96b0029c9fe')

resource environment 'Microsoft.App/managedEnvironments@2024-03-01' existing = {
  name: candidateEnvironmentName
}

resource vnet 'Microsoft.Network/virtualNetworks@2023-09-01' existing = {
  name: candidateVnetName
}

resource privateEndpointSubnet 'Microsoft.Network/virtualNetworks/subnets@2023-09-01' existing = {
  parent: vnet
  name: 'private-endpoints'
}

resource browserSubnet 'Microsoft.Network/virtualNetworks/subnets@2023-09-01' existing = {
  parent: vnet
  name: 'owner-browser-vm'
}

resource storage 'Microsoft.Storage/storageAccounts@2023-05-01' existing = {
  name: candidateStorageAccountName
}

resource blobService 'Microsoft.Storage/storageAccounts/blobServices@2023-05-01' existing = {
  parent: storage
  name: 'default'
}

resource candidateBlobContainer 'Microsoft.Storage/storageAccounts/blobServices/containers@2023-05-01' = {
  parent: blobService
  name: candidateBlobContainerName
  properties: {
    publicAccess: 'None'
    defaultEncryptionScope: '$account-encryption-key'
    denyEncryptionScopeOverride: false
  }
}

resource postgres 'Microsoft.DBforPostgreSQL/flexibleServers@2024-08-01' existing = {
  name: candidatePostgresServerName
}

resource candidateDatabase 'Microsoft.DBforPostgreSQL/flexibleServers/databases@2024-08-01' = {
  parent: postgres
  name: candidateDatabaseName
  properties: {
    charset: 'UTF8'
    collation: 'en_US.utf8'
  }
}

resource apiIdentity 'Microsoft.ManagedIdentity/userAssignedIdentities@2023-01-31' = {
  name: apiIdentityName
  location: location
}

resource scannerIdentity 'Microsoft.ManagedIdentity/userAssignedIdentities@2023-01-31' = {
  name: scannerIdentityName
  location: location
}

resource migratorIdentity 'Microsoft.ManagedIdentity/userAssignedIdentities@2023-01-31' = {
  name: migratorIdentityName
  location: location
}

// Existing user-assigned identity already has AcrPull on the separate workload
// registry. This template references it; it does not create or modify that grant.
resource workloadAcrPullIdentity 'Microsoft.ManagedIdentity/userAssignedIdentities@2023-01-31' existing = {
  name: workloadAcrPullIdentityName
}

// Read-only reference to the existing workload registry in its own resource
// group. Publication role assignments below remain scoped to the publication ACR.
resource candidateWorkloadAcr 'Microsoft.ContainerRegistry/registries@2023-07-01' existing = {
  name: candidateWorkloadAcrName
  scope: resourceGroup(candidateWorkloadAcrResourceGroupName)
}

var workloadAcrLoginServer = candidateWorkloadAcr.properties.loginServer

// Existing GitHub OIDC publisher. The candidate-only assignment is a proposal
// and must receive independent review before any deployment applies it.
resource acrPublisherIdentity 'Microsoft.ManagedIdentity/userAssignedIdentities@2023-01-31' existing = {
  name: 'id-kyc-pr179-acr-build-accept'
}

resource apiVault 'Microsoft.KeyVault/vaults@2023-07-01' = {
  name: apiVaultName
  location: location
  properties: {
    tenantId: '3d2dc6a0-4ad4-4fa4-8c11-7a26b6bc99e5'
    sku: {
      family: 'A'
      name: 'standard'
    }
    enableRbacAuthorization: true
    enablePurgeProtection: true
    softDeleteRetentionInDays: 90
    publicNetworkAccess: 'Disabled'
  }
}

resource scannerVault 'Microsoft.KeyVault/vaults@2023-07-01' = {
  name: scannerVaultName
  location: location
  properties: {
    tenantId: '3d2dc6a0-4ad4-4fa4-8c11-7a26b6bc99e5'
    sku: {
      family: 'A'
      name: 'standard'
    }
    enableRbacAuthorization: true
    enablePurgeProtection: true
    softDeleteRetentionInDays: 90
    publicNetworkAccess: 'Disabled'
  }
}

resource migratorVault 'Microsoft.KeyVault/vaults@2023-07-01' = {
  name: migratorVaultName
  location: location
  properties: {
    tenantId: '3d2dc6a0-4ad4-4fa4-8c11-7a26b6bc99e5'
    sku: {
      family: 'A'
      name: 'standard'
    }
    enableRbacAuthorization: true
    enablePurgeProtection: true
    softDeleteRetentionInDays: 90
    publicNetworkAccess: 'Disabled'
  }
}

resource keyVaultPrivateDnsZone 'Microsoft.Network/privateDnsZones@2020-06-01' = {
  name: 'privatelink.vaultcore.azure.net'
  location: 'global'
}

resource keyVaultPrivateDnsLink 'Microsoft.Network/privateDnsZones/virtualNetworkLinks@2020-06-01' = {
  parent: keyVaultPrivateDnsZone
  name: 'kyc-candidate-vnet-link'
  location: 'global'
  properties: {
    registrationEnabled: false
    virtualNetwork: {
      id: vnet.id
    }
  }
}

resource apiVaultPrivateEndpoint 'Microsoft.Network/privateEndpoints@2023-09-01' = {
  name: 'pe-kyc-accept-api-kv'
  location: location
  properties: {
    subnet: {
      id: privateEndpointSubnet.id
    }
    privateLinkServiceConnections: [
      {
        name: 'api-key-vault'
        properties: {
          privateLinkServiceId: apiVault.id
          groupIds: [
            'vault'
          ]
        }
      }
    ]
  }
}

resource scannerVaultPrivateEndpoint 'Microsoft.Network/privateEndpoints@2023-09-01' = {
  name: 'pe-kyc-accept-scanner-kv'
  location: location
  properties: {
    subnet: {
      id: privateEndpointSubnet.id
    }
    privateLinkServiceConnections: [
      {
        name: 'scanner-key-vault'
        properties: {
          privateLinkServiceId: scannerVault.id
          groupIds: [
            'vault'
          ]
        }
      }
    ]
  }
}

resource migratorVaultPrivateEndpoint 'Microsoft.Network/privateEndpoints@2023-09-01' = {
  name: 'pe-kyc-accept-migrator-kv'
  location: location
  properties: {
    subnet: {
      id: privateEndpointSubnet.id
    }
    privateLinkServiceConnections: [
      {
        name: 'migrator-key-vault'
        properties: {
          privateLinkServiceId: migratorVault.id
          groupIds: [
            'vault'
          ]
        }
      }
    ]
  }
}

resource apiVaultDnsZoneGroup 'Microsoft.Network/privateEndpoints/privateDnsZoneGroups@2023-09-01' = {
  parent: apiVaultPrivateEndpoint
  name: 'default'
  properties: {
    privateDnsZoneConfigs: [
      {
        name: 'vault-zone'
        properties: {
          privateDnsZoneId: keyVaultPrivateDnsZone.id
        }
      }
    ]
  }
}

resource scannerVaultDnsZoneGroup 'Microsoft.Network/privateEndpoints/privateDnsZoneGroups@2023-09-01' = {
  parent: scannerVaultPrivateEndpoint
  name: 'default'
  properties: {
    privateDnsZoneConfigs: [
      {
        name: 'vault-zone'
        properties: {
          privateDnsZoneId: keyVaultPrivateDnsZone.id
        }
      }
    ]
  }
}

resource migratorVaultDnsZoneGroup 'Microsoft.Network/privateEndpoints/privateDnsZoneGroups@2023-09-01' = {
  parent: migratorVaultPrivateEndpoint
  name: 'default'
  properties: {
    privateDnsZoneConfigs: [
      {
        name: 'vault-zone'
        properties: {
          privateDnsZoneId: keyVaultPrivateDnsZone.id
        }
      }
    ]
  }
}

resource apiVaultSecretsUser 'Microsoft.Authorization/roleAssignments@2022-04-01' = {
  scope: apiVault
  name: guid(apiVault.id, apiIdentity.id, keyVaultSecretsUserRoleId)
  properties: {
    roleDefinitionId: keyVaultSecretsUserRoleId
    principalId: apiIdentity.properties.principalId
    principalType: 'ServicePrincipal'
  }
}

resource scannerVaultSecretsUser 'Microsoft.Authorization/roleAssignments@2022-04-01' = {
  scope: scannerVault
  name: guid(scannerVault.id, scannerIdentity.id, keyVaultSecretsUserRoleId)
  properties: {
    roleDefinitionId: keyVaultSecretsUserRoleId
    principalId: scannerIdentity.properties.principalId
    principalType: 'ServicePrincipal'
  }
}

resource migratorVaultSecretsUser 'Microsoft.Authorization/roleAssignments@2022-04-01' = {
  scope: migratorVault
  name: guid(migratorVault.id, migratorIdentity.id, keyVaultSecretsUserRoleId)
  properties: {
    roleDefinitionId: keyVaultSecretsUserRoleId
    principalId: migratorIdentity.properties.principalId
    principalType: 'ServicePrincipal'
  }
}

module candidateAcrReader 'kyc-candidate-acr-reader.bicep' = if (acrRepositoryAccessChangeEnabled) {
  name: 'kyc-candidate-acr-reader-six-repositories'
  scope: resourceGroup(candidatePublicationAcrResourceGroupName)
  params: {
    registryName: candidatePublicationAcrName
    principalId: workloadAcrPullIdentity.properties.principalId
    roleAssignmentName: '5ac71366-017e-4d4b-8bd3-b9a139a2d651'
  }
}

module candidateAcrPublisherWriter 'kyc-candidate-acr-writer.bicep' = if (acrRepositoryAccessChangeEnabled) {
  name: 'kyc-candidate-acr-writer-six-repositories'
  scope: resourceGroup(candidatePublicationAcrResourceGroupName)
  params: {
    registryName: candidatePublicationAcrName
    principalId: acrPublisherIdentity.properties.principalId
    roleAssignmentName: '072266c5-81ea-48df-a3c8-3796ab269c8e'
  }
}

// The publisher needs ARM read-only metadata access to verify the exact ACR
// resource and repository assignment conditions before it requests an ACR token.
// Built-in Reader has no registry dataActions and is scoped to this registry.
module candidateAcrPublisherMetadataReader 'kyc-candidate-acr-metadata-reader.bicep' = if (acrRepositoryAccessChangeEnabled) {
  name: 'kyc-candidate-acr-publisher-metadata-reader'
  scope: resourceGroup(candidatePublicationAcrResourceGroupName)
  params: {
    registryName: candidatePublicationAcrName
    principalId: acrPublisherIdentity.properties.principalId
  }
}

resource candidateBlobContributor 'Microsoft.Authorization/roleAssignments@2022-04-01' = {
  scope: candidateBlobContainer
  name: guid(candidateBlobContainer.id, apiIdentity.id, blobDataContributorRoleId)
  properties: {
    roleDefinitionId: blobDataContributorRoleId
    principalId: apiIdentity.properties.principalId
    principalType: 'ServicePrincipal'
  }
}

resource candidateApi 'Microsoft.App/containerApps@2024-03-01' = if (workloadDeploymentEnabled) {
  dependsOn: [
    candidateDatabase
    apiVaultDnsZoneGroup
    apiVaultSecretsUser
    candidateBlobContributor
  ]
  name: apiAppName
  location: location
  identity: {
    type: 'UserAssigned'
    userAssignedIdentities: {
      '${apiIdentity.id}': {}
      '${workloadAcrPullIdentity.id}': {}
    }
  }
  properties: {
    managedEnvironmentId: environment.id
    configuration: {
      activeRevisionsMode: 'Single'
      ingress: {
        external: true
        targetPort: 5000
        transport: 'auto'
        allowInsecure: false
        ipSecurityRestrictions: [
          {
            name: 'candidate-browser-subnet-only'
            description: 'Only the dedicated candidate browser subnet can reach the KYC API.'
            ipAddressRange: browserSubnet.properties.addressPrefix
            action: 'Allow'
          }
        ]
      }
      registries: [
        {
          server: workloadAcrLoginServer
          identity: workloadAcrPullIdentity.id
        }
      ]
      secrets: [
        {
          name: 'runtime-database-url'
          keyVaultUrl: runtimeDatabaseUrlSecretUri
          identity: apiIdentity.id
        }
        {
          name: 'postgres-ca-bundle'
          keyVaultUrl: apiPostgresCaBundleSecretUri
          identity: apiIdentity.id
        }
        {
          name: 'jwt-signing-secret'
          keyVaultUrl: jwtSecretUri
          identity: apiIdentity.id
        }
        {
          name: 'scanner-client-ca'
          keyVaultUrl: scannerClientCaSecretUri
          identity: apiIdentity.id
        }
        {
          name: 'scanner-client-certificate'
          keyVaultUrl: scannerClientCertificateSecretUri
          identity: apiIdentity.id
        }
        {
          name: 'scanner-client-private-key'
          keyVaultUrl: scannerClientPrivateKeySecretUri
          identity: apiIdentity.id
        }
      ]
    }
    template: {
      containers: [
        {
          name: 'api'
          image: apiImage
          resources: {
            cpu: json('1.0')
            memory: '2Gi'
          }
          probes: [
            {
              type: 'Liveness'
              httpGet: {
                path: '/api/health'
                port: 5000
                scheme: 'HTTP'
              }
              initialDelaySeconds: 20
              periodSeconds: 30
              timeoutSeconds: 5
              failureThreshold: 3
            }
            {
              type: 'Readiness'
              httpGet: {
                path: '/api/readyz'
                port: 5000
                scheme: 'HTTP'
              }
              initialDelaySeconds: 10
              periodSeconds: 10
              timeoutSeconds: 5
              failureThreshold: 3
            }
          ]
          env: [
            { name: 'NODE_ENV', value: 'production' }
            { name: 'PORT', value: '5000' }
            { name: 'FRONTEND_URL', value: frontendOrigin }
            { name: 'FRONTEND_ORIGIN', value: frontendOrigin }
            { name: 'PUBLIC_APP_URL', value: frontendOrigin }
            { name: 'PUBLIC_API_URL', value: apiOrigin }
            { name: 'BACKEND_PUBLIC_URL', value: apiOrigin }
            { name: 'CORS_ALLOWED_ORIGINS', value: frontendOrigin }
            { name: 'DATABASE_URL', secretRef: 'runtime-database-url' }
            { name: 'JWT_SECRET', secretRef: 'jwt-signing-secret' }
            { name: 'UPLOAD_DRIVER', value: 'azure_blob' }
            { name: 'AZURE_STORAGE_AUTH_MODE', value: 'managed_identity' }
            { name: 'AZURE_STORAGE_ACCOUNT_URL', value: 'https://${candidateStorageAccountName}.blob.${az.environment().suffixes.storage}' }
            { name: 'AZURE_STORAGE_CONTAINER', value: candidateBlobContainerName }
            { name: 'AZURE_STORAGE_MANAGED_IDENTITY_CLIENT_ID', value: apiIdentity.properties.clientId }
            { name: 'REDIS_URL', value: 'redis://127.0.0.1:6379/0' }
            { name: 'REDIS_RATE_LIMIT_FAIL_CLOSED', value: 'true' }
            { name: 'DISABLE_BACKGROUND_WORKERS', value: 'true' }
            { name: 'SCROLITH_MONEY_MOVEMENT_ENABLED', value: 'false' }
            { name: 'ALLOW_DEV_AUTH_BYPASS', value: 'false' }
            { name: 'ALLOW_DEV_ADMIN_BYPASS', value: 'false' }
            { name: 'ALLOW_RATE_LIMIT_SKIP', value: 'false' }
            { name: 'SOCKET_ALLOW_TEST_JOIN', value: 'false' }
            { name: 'SCROLITHA_PROVIDER', value: 'disabled' }
            { name: 'SCROLITHA_GEMINI_FALLBACK', value: 'false' }
            { name: 'CLAMAV_MODE', value: 'tcp_tls' }
            { name: 'CLAMAV_HOST', value: scannerAppName }
            { name: 'CLAMAV_PORT', value: '13310' }
            { name: 'CLAMAV_TLS_SERVER_NAME', value: scannerTlsServerName }
            { name: 'CLAMAV_TLS_CA_B64', secretRef: 'scanner-client-ca' }
            { name: 'CLAMAV_TLS_CLIENT_CERT_B64', secretRef: 'scanner-client-certificate' }
            { name: 'CLAMAV_TLS_CLIENT_KEY_B64', secretRef: 'scanner-client-private-key' }
            { name: 'CLAMAV_FAIL_OPEN', value: 'false' }
            { name: 'CLAMAV_TIMEOUT_MS', value: '15000' }
            { name: 'CLAMAV_RETRIES', value: '1' }
          ]
          volumeMounts: [
            {
              volumeName: 'postgres-ca-bundle'
              mountPath: '/mnt/kyc-postgres-ca'
            }
          ]
        }
        {
          name: 'redis'
          image: redisImage
          command: [
            'redis-server'
          ]
          args: [
            '--bind'
            '127.0.0.1'
            '--port'
            '6379'
            '--save'
            ''
            '--appendonly'
            'no'
          ]
          resources: {
            cpu: json('0.25')
            memory: '0.5Gi'
          }
        }
      ]
      volumes: [
        {
          name: 'postgres-ca-bundle'
          storageType: 'Secret'
          secrets: [
            {
              secretRef: 'postgres-ca-bundle'
              path: 'ca-bundle.pem'
            }
          ]
        }
      ]
      scale: {
        minReplicas: 1
        maxReplicas: 1
      }
    }
  }
}

resource candidateFrontend 'Microsoft.App/containerApps@2024-03-01' = if (workloadDeploymentEnabled) {
  name: frontendAppName
  location: location
  identity: {
    type: 'UserAssigned'
    userAssignedIdentities: {
      '${workloadAcrPullIdentity.id}': {}
    }
  }
  properties: {
    managedEnvironmentId: environment.id
    configuration: {
      activeRevisionsMode: 'Single'
      ingress: {
        // The environment itself is internal. ACA requires app external=true
        // for access from the VNet; this does not create a public endpoint.
        external: true
        targetPort: 8080
        transport: 'auto'
        allowInsecure: false
        ipSecurityRestrictions: [
          {
            name: 'candidate-browser-subnet-only'
            description: 'Only the dedicated candidate browser subnet can reach the KYC frontend.'
            ipAddressRange: browserSubnet.properties.addressPrefix
            action: 'Allow'
          }
        ]
      }
      registries: [
        {
          server: workloadAcrLoginServer
          identity: workloadAcrPullIdentity.id
        }
      ]
    }
    template: {
      containers: [
        {
          name: 'frontend'
          image: frontendImage
          resources: {
            cpu: json('0.25')
            memory: '0.5Gi'
          }
          probes: [
            {
              type: 'Readiness'
              httpGet: {
                path: '/'
                port: 8080
                scheme: 'HTTP'
              }
              initialDelaySeconds: 5
              periodSeconds: 10
              timeoutSeconds: 3
              failureThreshold: 3
            }
          ]
        }
      ]
      scale: {
        minReplicas: 1
        maxReplicas: 1
      }
    }
  }
}

resource candidateScanner 'Microsoft.App/containerApps@2024-03-01' = if (workloadDeploymentEnabled) {
  dependsOn: [
    scannerVaultDnsZoneGroup
    scannerVaultSecretsUser
  ]
  name: scannerAppName
  location: location
  identity: {
    type: 'UserAssigned'
    userAssignedIdentities: {
      '${scannerIdentity.id}': {}
      '${workloadAcrPullIdentity.id}': {}
    }
  }
  properties: {
    managedEnvironmentId: environment.id
    configuration: {
      activeRevisionsMode: 'Single'
      ingress: {
        external: false
        targetPort: 13310
        exposedPort: 13310
        transport: 'tcp'
      }
      registries: [
        {
          server: workloadAcrLoginServer
          identity: workloadAcrPullIdentity.id
        }
      ]
      secrets: [
        {
          name: 'scanner-server-certificate'
          keyVaultUrl: scannerServerCertificateSecretUri
          identity: scannerIdentity.id
        }
        {
          name: 'scanner-server-private-key'
          keyVaultUrl: scannerServerPrivateKeySecretUri
          identity: scannerIdentity.id
        }
        {
          name: 'scanner-client-authority'
          keyVaultUrl: scannerClientAuthoritySecretUri
          identity: scannerIdentity.id
        }
      ]
    }
    template: {
      containers: [
        {
          name: 'clamav'
          image: clamAvImage
          resources: {
            cpu: json('1.75')
            memory: '3.5Gi'
          }
          env: [
            { name: 'CLAMAV_NO_MILTERD', value: 'true' }
            { name: 'CLAMD_CONF_TCPAddr', value: '127.0.0.1' }
            { name: 'CLAMD_CONF_MaxThreads', value: '2' }
            { name: 'CLAMD_CONF_MaxQueue', value: '4' }
          ]
        }
        {
          name: 'mtls-bridge'
          image: scannerBridgeImage
          resources: {
            cpu: json('0.25')
            memory: '0.5Gi'
          }
          env: [
            { name: 'CLAMD_UPSTREAM_ADDRESS', value: '127.0.0.1:3310' }
            { name: 'BRIDGE_TLS_ADDRESS', value: '0.0.0.0:13310' }
            { name: 'BRIDGE_HEALTH_ADDRESS', value: '0.0.0.0:8080' }
            { name: 'BRIDGE_MAX_CLIENTS', value: '2' }
            { name: 'BRIDGE_MAX_INSTREAM_BYTES', value: '10485760' }
            { name: 'BRIDGE_IDLE_TIMEOUT_MS', value: '45000' }
            { name: 'BRIDGE_TLS_SERVER_CERT_B64', secretRef: 'scanner-server-certificate' }
            { name: 'BRIDGE_TLS_SERVER_KEY_B64', secretRef: 'scanner-server-private-key' }
            { name: 'BRIDGE_TLS_CLIENT_CA_B64', secretRef: 'scanner-client-authority' }
          ]
          probes: [
            {
              type: 'Startup'
              httpGet: {
                path: '/startupz'
                port: 8080
                scheme: 'HTTP'
              }
              initialDelaySeconds: 1
              periodSeconds: 30
              timeoutSeconds: 3
              failureThreshold: 20
            }
            {
              type: 'Readiness'
              httpGet: {
                path: '/readyz'
                port: 8080
                scheme: 'HTTP'
              }
              periodSeconds: 10
              timeoutSeconds: 3
              failureThreshold: 3
            }
            {
              type: 'Liveness'
              httpGet: {
                path: '/healthz'
                port: 8080
                scheme: 'HTTP'
              }
              periodSeconds: 30
              timeoutSeconds: 3
              failureThreshold: 3
            }
          ]
        }
      ]
      scale: {
        minReplicas: 1
        maxReplicas: 1
      }
    }
  }
}

resource candidateMigratorJob 'Microsoft.App/jobs@2024-03-01' = if (workloadDeploymentEnabled) {
  dependsOn: [
    candidateDatabase
    migratorVaultDnsZoneGroup
    migratorVaultSecretsUser
  ]
  name: migratorJobName
  location: location
  identity: {
    type: 'UserAssigned'
    userAssignedIdentities: {
      '${migratorIdentity.id}': {}
      '${workloadAcrPullIdentity.id}': {}
    }
  }
  properties: {
    environmentId: environment.id
    configuration: {
      triggerType: 'Manual'
      replicaTimeout: 1800
      replicaRetryLimit: 0
      manualTriggerConfig: {
        parallelism: 1
        replicaCompletionCount: 1
      }
      registries: [
        {
          server: workloadAcrLoginServer
          identity: workloadAcrPullIdentity.id
        }
      ]
      secrets: [
        {
          name: 'migrator-database-url'
          keyVaultUrl: migratorDatabaseUrlSecretUri
          identity: migratorIdentity.id
        }
        {
          name: 'postgres-ca-bundle'
          keyVaultUrl: migratorPostgresCaBundleSecretUri
          identity: migratorIdentity.id
        }
      ]
    }
    template: {
      containers: [
        {
          name: 'migrator'
          image: migratorImage
          resources: {
            cpu: json('0.5')
            memory: '1Gi'
          }
          env: [
            { name: 'NODE_ENV', value: 'production' }
            { name: 'DATABASE_URL', secretRef: 'migrator-database-url' }
          ]
          volumeMounts: [
            {
              volumeName: 'postgres-ca-bundle'
              mountPath: '/mnt/kyc-postgres-ca'
            }
          ]
        }
      ]
      volumes: [
        {
          name: 'postgres-ca-bundle'
          storageType: 'Secret'
          secrets: [
            {
              secretRef: 'postgres-ca-bundle'
              path: 'ca-bundle.pem'
            }
          ]
        }
      ]
    }
  }
}

output candidateResourceGroup string = candidateResourceGroupName
output candidateEnvironment string = candidateEnvironmentName
output candidateDatabase string = candidateDatabaseName
output candidateStorageContainer string = candidateBlobContainerName
output candidateFrontendOrigin string = frontendOrigin
output candidateApiOrigin string = apiOrigin
output scannerTlsServerName string = scannerTlsServerName
output apiIdentityClientId string = apiIdentity.properties.clientId
output scannerIdentityClientId string = scannerIdentity.properties.clientId
output migratorIdentityClientId string = migratorIdentity.properties.clientId
output acrReaderIdentityClientId string = workloadAcrPullIdentity.properties.clientId
output workloadDeploymentRequested bool = deployWorkloads
output workloadDeploymentEnabled bool = workloadDeploymentEnabled
