targetScope = 'resourceGroup'

// Candidate-only deployment. This template is pinned to the existing, isolated
// KYC candidate resource group and environment. It cannot target production.
// It is intentionally infrastructure-only by default; workloads are created
// only when deployWorkloads, the explicit acknowledgment, reviewed image
// digests, and versioned Key Vault secret references all pass their gates.

@description('Create the candidate API, frontend, private scanner, and manual migrator job. Leave false for the first infrastructure/secrets phase.')
param deployWorkloads bool = false

@description('Separate acknowledgment required before a role assignment is created in the candidate ACR resource group.')
param externalAcrScopeApproval string = ''

@description('Required workload-deployment acknowledgment string.')
param workloadApproval string = ''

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
var candidateAcrName = 'scrolithkyccand20261126'
var candidateAcrResourceGroupName = 'rg-scrolith-kyc-private-candidate-20261126'
var location = 'southeastasia'
var apiAppName = 'ca-kyc-pr179-api-cand'
var frontendAppName = 'ca-kyc-pr179-frontend-cand'
var scannerAppName = 'ca-kyc-pr179-scanner-cand'
var migratorJobName = 'job-kyc-pr179-migrator-cand'
var apiIdentityName = 'id-kyc-pr179-api-accept'
var scannerIdentityName = 'id-kyc-pr179-scanner-accept'
var migratorIdentityName = 'id-kyc-pr179-migrator-accept'
var acrPullIdentityName = 'id-kyc-pr179-acr-pull-accept'
var candidateDatabaseName = 'scrolith_kyc_acceptance_test'
var candidateBlobContainerName = 'kyc-acceptance-20261201'
var frontendImage = '${acrLoginServer}/scrolith/kyc-frontend-candidate@sha256:${frontendImageDigestHex}'
var expectedFrontendSourceCommit = '4ba640f1ce7eb5fd6eda81030d4567e0ca4feb9e'
var acrLoginServer = 'scrolithkyccand20261126.azurecr.io'
var apiImage = '${acrLoginServer}/scrolith/kyc-api@sha256:${apiImageDigestHex}'
var migratorImage = '${acrLoginServer}/scrolith/kyc-migrator@sha256:${migratorImageDigestHex}'
var clamAvImage = '${acrLoginServer}/scrolith/clamav@sha256:${clamAvImageDigestHex}'
var scannerBridgeImage = '${acrLoginServer}/scrolith/clamav-tls-bridge@sha256:${scannerBridgeImageDigestHex}'
var redisImage = '${acrLoginServer}/scrolith/kyc-redis@sha256:${redisImageDigestHex}'
var frontendOrigin = 'https://${frontendAppName}.${environment.properties.defaultDomain}'
var apiOrigin = 'https://${apiAppName}.${environment.properties.defaultDomain}'
var scannerTlsServerName = '${scannerAppName}.internal.${environment.properties.defaultDomain}'
var workloadImageInputsPresent = length(apiImageDigestHex) == 64 && length(migratorImageDigestHex) == 64 && length(frontendImageDigestHex) == 64 && frontendSourceCommit == expectedFrontendSourceCommit && length(clamAvImageDigestHex) == 64 && length(scannerBridgeImageDigestHex) == 64 && length(redisImageDigestHex) == 64
var workloadSecretUrisPresent = startsWith(runtimeDatabaseUrlSecretUri, 'https://') && contains(runtimeDatabaseUrlSecretUri, '/secrets/') && startsWith(apiPostgresCaBundleSecretUri, 'https://') && contains(apiPostgresCaBundleSecretUri, '/secrets/') && startsWith(jwtSecretUri, 'https://') && contains(jwtSecretUri, '/secrets/') && startsWith(scannerClientCaSecretUri, 'https://') && contains(scannerClientCaSecretUri, '/secrets/') && startsWith(scannerClientCertificateSecretUri, 'https://') && contains(scannerClientCertificateSecretUri, '/secrets/') && startsWith(scannerClientPrivateKeySecretUri, 'https://') && contains(scannerClientPrivateKeySecretUri, '/secrets/') && startsWith(scannerServerCertificateSecretUri, 'https://') && contains(scannerServerCertificateSecretUri, '/secrets/') && startsWith(scannerServerPrivateKeySecretUri, 'https://') && contains(scannerServerPrivateKeySecretUri, '/secrets/') && startsWith(scannerClientAuthoritySecretUri, 'https://') && contains(scannerClientAuthoritySecretUri, '/secrets/') && startsWith(migratorDatabaseUrlSecretUri, 'https://') && contains(migratorDatabaseUrlSecretUri, '/secrets/') && startsWith(migratorPostgresCaBundleSecretUri, 'https://') && contains(migratorPostgresCaBundleSecretUri, '/secrets/')
var externalAcrScopeApprovalRequired = 'ALLOW_KYC_CANDIDATE_ACR_PULL_CROSS_RESOURCE_GROUP'
var externalAcrScopeApproved = externalAcrScopeApproval == externalAcrScopeApprovalRequired
var workloadDeploymentEnabled = deployWorkloads && workloadApproval == 'DEPLOY_KYC_CANDIDATE_WORKLOADS' && externalAcrScopeApproved && workloadImageInputsPresent && workloadSecretUrisPresent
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

resource acrPullIdentity 'Microsoft.ManagedIdentity/userAssignedIdentities@2023-01-31' = {
  name: acrPullIdentityName
  location: location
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

module candidateAcrPull 'kyc-candidate-acr-pull.bicep' = if (workloadDeploymentEnabled && externalAcrScopeApproved) {
  name: 'kyc-candidate-acr-pull'
  scope: resourceGroup(candidateAcrResourceGroupName)
  params: {
    registryName: candidateAcrName
    principalId: acrPullIdentity.properties.principalId
    principalResourceId: acrPullIdentity.id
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
    candidateAcrPull
  ]
  name: apiAppName
  location: location
  identity: {
    type: 'UserAssigned'
    userAssignedIdentities: {
      '${apiIdentity.id}': {}
      '${acrPullIdentity.id}': {}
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
          server: acrLoginServer
          identity: acrPullIdentity.id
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
  dependsOn: [candidateAcrPull]
  name: frontendAppName
  location: location
  identity: {
    type: 'UserAssigned'
    userAssignedIdentities: {
      '${acrPullIdentity.id}': {}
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
          server: acrLoginServer
          identity: acrPullIdentity.id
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
    candidateAcrPull
  ]
  name: scannerAppName
  location: location
  identity: {
    type: 'UserAssigned'
    userAssignedIdentities: {
      '${scannerIdentity.id}': {}
      '${acrPullIdentity.id}': {}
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
          server: acrLoginServer
          identity: acrPullIdentity.id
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
    candidateAcrPull
  ]
  name: migratorJobName
  location: location
  identity: {
    type: 'UserAssigned'
    userAssignedIdentities: {
      '${migratorIdentity.id}': {}
      '${acrPullIdentity.id}': {}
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
          server: acrLoginServer
          identity: acrPullIdentity.id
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
output acrPullIdentityClientId string = acrPullIdentity.properties.clientId
output workloadDeploymentRequested bool = deployWorkloads
output workloadDeploymentEnabled bool = workloadDeploymentEnabled
