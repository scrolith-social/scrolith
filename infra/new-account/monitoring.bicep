targetScope = 'resourceGroup'

// Initial template only. Configure Azure Monitor Private Link DNS and verify
// ingestion from every intended producer before relying on this workspace.
param location string = resourceGroup().location
param workspaceName string
param privateLinkScopeName string
param vnetName string
@minValue(30)
@maxValue(730)
param retentionInDays int
@minValue(1)
@description('Daily ingestion quota in GB. This can stop logs and is not a total-spend cap.')
param dailyQuotaGb int

resource workspace 'Microsoft.OperationalInsights/workspaces@2023-09-01' = {
  name: workspaceName
  location: location
  properties: {
    sku: { name: 'PerGB2018' }
    retentionInDays: retentionInDays
    workspaceCapping: { dailyQuotaGb: dailyQuotaGb }
    publicNetworkAccessForIngestion: 'Disabled'
    publicNetworkAccessForQuery: 'Disabled'
  }
}

resource scope 'Microsoft.Insights/privateLinkScopes@2023-06-01-preview' = {
  name: privateLinkScopeName
  location: 'global'
  properties: {
    accessModeSettings: {
      ingestionAccessMode: 'PrivateOnly'
      queryAccessMode: 'PrivateOnly'
    }
  }
}

resource scopedWorkspace 'Microsoft.Insights/privateLinkScopes/scopedResources@2021-09-01' = {
  parent: scope
  name: 'workspace'
  properties: { linkedResourceId: workspace.id }
}

resource endpoint 'Microsoft.Network/privateEndpoints@2024-05-01' = {
  name: 'pe-azure-monitor'
  location: location
  properties: {
    subnet: { id: resourceId('Microsoft.Network/virtualNetworks/subnets', vnetName, 'private-endpoints') }
    privateLinkServiceConnections: [
      {
        name: 'azure-monitor'
        properties: {
          privateLinkServiceId: scope.id
          groupIds: ['azuremonitor']
        }
      }
    ]
  }
}

output workspaceId string = workspace.id
output monitorEndpointId string = endpoint.id
