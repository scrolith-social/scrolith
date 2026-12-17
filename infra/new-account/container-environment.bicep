targetScope = 'resourceGroup'

// Creates an internal environment and routes platform logs. It creates no app,
// public ingress, workspace, managed identity, credential or role assignment.
param location string = resourceGroup().location
param environmentName string
@description('Resource ID of the delegated ACA infrastructure subnet.')
param infrastructureSubnetId string
@description('Pre-existing reviewed Log Analytics workspace resource ID.')
param logWorkspaceResourceId string

resource environment 'Microsoft.App/managedEnvironments@2024-03-01' = {
  name: environmentName
  location: location
  properties: {
    appLogsConfiguration: { destination: 'azure-monitor' }
    vnetConfiguration: {
      infrastructureSubnetId: infrastructureSubnetId
      internal: true
    }
    workloadProfiles: [
      {
        name: 'Consumption'
        workloadProfileType: 'Consumption'
      }
    ]
  }
}

resource logs 'Microsoft.Insights/diagnosticSettings@2021-05-01-preview' = {
  scope: environment
  name: 'scrolith-container-logs'
  properties: {
    workspaceId: logWorkspaceResourceId
    logs: [
      { category: 'ContainerAppConsoleLogs', enabled: true }
      { category: 'ContainerAppSystemLogs', enabled: true }
    ]
  }
}

output environmentId string = environment.id
