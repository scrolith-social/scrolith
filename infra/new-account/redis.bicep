targetScope = 'resourceGroup'

// Entra role assignment and private endpoint/DNS are separate prerequisites.
param location string = resourceGroup().location
param redisName string
param redisSku string
@minValue(1)
param redisCapacity int

resource cache 'Microsoft.Cache/redisEnterprise@2026-09-01' = {
  name: redisName
  location: location
  sku: { name: redisSku, capacity: redisCapacity }
  properties: {
    highAvailability: 'Enabled'
    minimumTlsVersion: '1.2'
    publicNetworkAccess: 'Disabled'
  }
}

resource database 'Microsoft.Cache/redisEnterprise/databases@2026-09-01' = {
  parent: cache
  name: 'default'
  properties: {
    accessKeysAuthentication: 'Disabled'
    clientProtocol: 'Encrypted'
    clusteringPolicy: 'EnterpriseCluster'
    port: 10000
  }
}

output redisId string = cache.id
