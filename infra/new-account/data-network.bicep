targetScope = 'resourceGroup'

// Same-resource-group new-account data network. No endpoint is public.
param location string = resourceGroup().location
param vnetName string
param postgresSubnetPrefix string
@description('Azure PostgreSQL private DNS zone name selected for VNet integration.')
param postgresPrivateZoneName string
param redisName string

resource network 'Microsoft.Network/virtualNetworks@2024-05-01' existing = {
  name: vnetName
}

resource endpointSubnet 'Microsoft.Network/virtualNetworks/subnets@2024-05-01' existing = {
  parent: network
  name: 'private-endpoints'
}

resource postgresSubnet 'Microsoft.Network/virtualNetworks/subnets@2024-05-01' = {
  parent: network
  name: 'private-postgres'
  properties: {
    addressPrefix: postgresSubnetPrefix
    delegations: [
      {
        name: 'postgresql-flexible'
        properties: { serviceName: 'Microsoft.DBforPostgreSQL/flexibleServers' }
      }
    ]
  }
}

var zones = [
  postgresPrivateZoneName
  'privatelink.redis.azure.net'
]
resource privateZones 'Microsoft.Network/privateDnsZones@2020-06-01' = [for zone in zones: {
  name: zone
  location: 'global'
  properties: {}
}]

resource zoneLinks 'Microsoft.Network/privateDnsZones/virtualNetworkLinks@2020-06-01' = [for (zone, index) in zones: {
  name: '${privateZones[index].name}/scrolith-vnet'
  location: 'global'
  properties: {
    registrationEnabled: false
    virtualNetwork: { id: network.id }
  }
}]

resource redisEndpoint 'Microsoft.Network/privateEndpoints@2024-05-01' = {
  name: 'pe-managed-redis'
  location: location
  properties: {
    subnet: { id: endpointSubnet.id }
    privateLinkServiceConnections: [
      {
        name: 'redis'
        properties: {
          privateLinkServiceId: resourceId('Microsoft.Cache/redisEnterprise', redisName)
          groupIds: ['redisEnterprise']
        }
      }
    ]
  }
}

resource redisZoneGroup 'Microsoft.Network/privateEndpoints/privateDnsZoneGroups@2024-05-01' = {
  parent: redisEndpoint
  name: 'default'
  properties: {
    privateDnsZoneConfigs: [
      {
        name: 'redis'
        properties: { privateDnsZoneId: privateZones[1].id }
      }
    ]
  }
}

output postgresSubnetResourceId string = postgresSubnet.id
output postgresPrivateZoneResourceId string = privateZones[0].id
