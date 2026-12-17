targetScope = 'resourceGroup'

// Foundation only. Private endpoints, DNS links, identities and workloads require
// their own reviewed templates. No default contains an account-specific value.
@description('Azure region selected for the new account.')
param location string = resourceGroup().location
@description('Name of a new dedicated virtual network.')
param vnetName string
@description('VNet CIDR selected after checking against all connected networks.')
param vnetAddressPrefix string
@description('ACA infrastructure subnet CIDR, contained in the VNet.')
param acaSubnetPrefix string
@description('Private endpoint subnet CIDR, contained in the VNet.')
param privateEndpointSubnetPrefix string
@description('Globally unique new Premium registry name.')
param registryName string
@description('Globally unique new storage account name.')
param storageAccountName string
@description('Globally unique new Key Vault name.')
param vaultName string

resource network 'Microsoft.Network/virtualNetworks@2024-05-01' = {
  name: vnetName
  location: location
  properties: {
    addressSpace: { addressPrefixes: [vnetAddressPrefix] }
    subnets: [
      {
        name: 'aca-infrastructure'
        properties: {
          addressPrefix: acaSubnetPrefix
          delegations: [
            {
              name: 'container-apps'
              properties: { serviceName: 'Microsoft.App/environments' }
            }
          ]
        }
      }
      {
        name: 'private-endpoints'
        properties: {
          addressPrefix: privateEndpointSubnetPrefix
          privateEndpointNetworkPolicies: 'Disabled'
        }
      }
    ]
  }
}

resource registry 'Microsoft.ContainerRegistry/registries@2025-03-01-preview' = {
  name: registryName
  location: location
  sku: { name: 'Premium' }
  properties: {
    adminUserEnabled: false
    publicNetworkAccess: 'Disabled'
    roleAssignmentMode: 'AbacRepositoryPermissions'
  }
}

resource storage 'Microsoft.Storage/storageAccounts@2023-05-01' = {
  name: storageAccountName
  location: location
  kind: 'StorageV2'
  sku: { name: 'Standard_ZRS' }
  properties: {
    allowBlobPublicAccess: false
    allowSharedKeyAccess: false
    minimumTlsVersion: 'TLS1_2'
    publicNetworkAccess: 'Disabled'
    supportsHttpsTrafficOnly: true
  }
}

resource vault 'Microsoft.KeyVault/vaults@2023-07-01' = {
  name: vaultName
  location: location
  properties: {
    tenantId: tenant().tenantId
    sku: { family: 'A', name: 'standard' }
    enableRbacAuthorization: true
    enableSoftDelete: true
    softDeleteRetentionInDays: 90
    enablePurgeProtection: true
    publicNetworkAccess: 'Disabled'
  }
}

output networkId string = network.id
output registryId string = registry.id
output storageId string = storage.id
output vaultId string = vault.id
