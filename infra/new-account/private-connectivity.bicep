targetScope = 'resourceGroup'

// Deploy separately after the foundation has been approved and deployed.
// Names refer to resources in this resource group. Public access remains disabled.
param location string = resourceGroup().location
param vnetName string
param registryName string
param storageAccountName string
param vaultName string

resource network 'Microsoft.Network/virtualNetworks@2024-05-01' existing = {
  name: vnetName
}

resource subnet 'Microsoft.Network/virtualNetworks/subnets@2024-05-01' existing = {
  parent: network
  name: 'private-endpoints'
}

var endpoints = [
  {
    name: 'registry'
    zone: 'privatelink.azurecr.io'
    group: 'registry'
    targetId: resourceId('Microsoft.ContainerRegistry/registries', registryName)
  }
  {
    name: 'blob'
    zone: 'privatelink.blob.${environment().suffixes.storage}'
    group: 'blob'
    targetId: resourceId('Microsoft.Storage/storageAccounts', storageAccountName)
  }
  {
    name: 'vault'
    zone: 'privatelink.vaultcore.azure.net'
    group: 'vault'
    targetId: resourceId('Microsoft.KeyVault/vaults', vaultName)
  }
]

resource privateZones 'Microsoft.Network/privateDnsZones@2020-06-01' = [for item in endpoints: {
  name: item.zone
  location: 'global'
  properties: {}
}]

resource vnetLinks 'Microsoft.Network/privateDnsZones/virtualNetworkLinks@2020-06-01' = [for (item, index) in endpoints: {
  name: '${privateZones[index].name}/scrolith-vnet'
  location: 'global'
  properties: {
    registrationEnabled: false
    virtualNetwork: { id: network.id }
  }
}]

resource privateEndpoints 'Microsoft.Network/privateEndpoints@2024-05-01' = [for item in endpoints: {
  name: 'pe-${item.name}'
  location: location
  properties: {
    subnet: { id: subnet.id }
    privateLinkServiceConnections: [
      {
        name: item.name
        properties: {
          privateLinkServiceId: item.targetId
          groupIds: [item.group]
        }
      }
    ]
  }
}]

resource zoneGroups 'Microsoft.Network/privateEndpoints/privateDnsZoneGroups@2024-05-01' = [for (item, index) in endpoints: {
  name: '${privateEndpoints[index].name}/default'
  properties: {
    privateDnsZoneConfigs: [
      {
        name: item.name
        properties: { privateDnsZoneId: privateZones[index].id }
      }
    ]
  }
}]
