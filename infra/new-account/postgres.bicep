targetScope = 'resourceGroup'

// This creates a new server only. It does not create a database, run migrations
// or grant privileges. Choose restore rather than initialization when data exists.
param location string = resourceGroup().location
param postgresServerName string
param delegatedSubnetResourceId string
param privateDnsZoneResourceId string
param administratorLogin string

@secure()
@description('Provide through an approved secret reference. Never pass a value in shell arguments.')
param administratorPassword string

param skuName string
@allowed(['Burstable', 'GeneralPurpose', 'MemoryOptimized'])
param skuTier string
@minValue(32)
param storageSizeGB int
@minValue(7)
@maxValue(35)
param backupRetentionDays int
@allowed(['Disabled', 'SameZone', 'ZoneRedundant'])
param highAvailabilityMode string
@allowed(['Disabled', 'Enabled'])
param geoRedundantBackup string

resource server 'Microsoft.DBforPostgreSQL/flexibleServers@2024-08-01' = {
  name: postgresServerName
  location: location
  sku: { name: skuName, tier: skuTier }
  properties: {
    version: '17'
    createMode: 'Default'
    administratorLogin: administratorLogin
    administratorLoginPassword: administratorPassword
    authConfig: {
      activeDirectoryAuth: 'Enabled'
      passwordAuth: 'Enabled'
      tenantId: tenant().tenantId
    }
    network: {
      delegatedSubnetResourceId: delegatedSubnetResourceId
      privateDnsZoneArmResourceId: privateDnsZoneResourceId
      publicNetworkAccess: 'Disabled'
    }
    storage: {
      storageSizeGB: storageSizeGB
      autoGrow: 'Enabled'
    }
    backup: {
      backupRetentionDays: backupRetentionDays
      geoRedundantBackup: geoRedundantBackup
    }
    highAvailability: { mode: highAvailabilityMode }
  }
}

output serverId string = server.id
