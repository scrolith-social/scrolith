targetScope = 'resourceGroup'

@description('Create the manual candidate inspector job only after separate approval. Default false creates no job.')
param enableCandidateInspector bool = false

@description('Existing private KYC candidate Container Apps environment. This template never creates an environment.')
@allowed([
  'cae-kyc-pr179-cand-20261127'
])
param environmentName string = 'cae-kyc-pr179-cand-20261127'

@description('Immutable image digest produced by the reviewed candidate inspector build-and-scan workflow.')
@minLength(71)
@maxLength(71)
param inspectorImageDigest string

@description('Existing candidate-only managed identity with a repository-scoped pull grant for the inspector image.')
@minLength(1)
param registryPullIdentityResourceId string

@description('Existing candidate-only managed identity with read access to the versioned inspector password secret only.')
@minLength(1)
param keyVaultIdentityResourceId string

@description('Version identifier of the candidate inspector password secret. The secret value is never passed to Bicep.')
@minLength(32)
@maxLength(32)
param inspectorPasswordSecretVersion string

@description('Canonical private PostgreSQL hostname; fixed to the existing candidate Flexible Server.')
@allowed([
  'scrolithkycpg179sea27.postgres.database.azure.com'
])
param postgresHost string = 'scrolithkycpg179sea27.postgres.database.azure.com'

@description('Fixed private candidate registry host; no production or legacy workload registry is accepted.')
var registryServer = 'scrolithkycpr179cand20261203.azurecr.io'
var imageRepository = 'scrolith-tools/kyc-candidate-inspector'
var candidateResourceGroupId = '/subscriptions/d256e51d-950a-4141-9209-462302844a14/resourceGroups/rg-scrolith-kyc-pr179-candidate-20261127'
var imageReference = '${registryServer}/${imageRepository}@${inspectorImageDigest}'
var passwordSecretName = 'kyc-inspector-password'
var expectedSecretUriPrefix = 'https://kv-scrolith-kyc-mig-1201.${az.environment().suffixes.keyvaultDns}/secrets/kyc-inspector-password/'
var inspectorPasswordSecretVersionUri = '${expectedSecretUriPrefix}${inspectorPasswordSecretVersion}'
var candidateScopeMatches = toLower(resourceGroup().id) == toLower(candidateResourceGroupId)
var imageDigestHexCharsValid = !contains(map(range(0, 64), i => contains('0123456789abcdef', substring(inspectorImageDigest, i + 7, 1))), false)
var imageDigestShapeMatches = startsWith(inspectorImageDigest, 'sha256:') && length(inspectorImageDigest) == 71 && imageDigestHexCharsValid
var registryIdentityName = last(split(registryPullIdentityResourceId, '/'))
var keyVaultIdentityName = last(split(keyVaultIdentityResourceId, '/'))
var registryIdentityIdIsExact = toLower(registryPullIdentityResourceId) == toLower('${candidateResourceGroupId}/providers/Microsoft.ManagedIdentity/userAssignedIdentities/${registryIdentityName}')
var keyVaultIdentityIdIsExact = toLower(keyVaultIdentityResourceId) == toLower('${candidateResourceGroupId}/providers/Microsoft.ManagedIdentity/userAssignedIdentities/${keyVaultIdentityName}')
var identitiesAreCandidateScoped = registryIdentityIdIsExact && keyVaultIdentityIdIsExact && toLower(registryPullIdentityResourceId) != toLower(keyVaultIdentityResourceId)
var secretVersionHexCharsValid = !contains(map(range(0, 32), i => contains('0123456789abcdef', substring(inspectorPasswordSecretVersion, i, 1))), false)
var secretUriIsVersionedCandidateVault = secretVersionHexCharsValid
var candidateInputsPass = candidateScopeMatches && imageDigestShapeMatches && identitiesAreCandidateScoped && secretUriIsVersionedCandidateVault

resource environment 'Microsoft.App/managedEnvironments@2025-07-01' existing = {
  name: environmentName
}

resource inspectorJob 'Microsoft.App/jobs@2025-07-01' = if (enableCandidateInspector && candidateInputsPass) {
  name: 'job-kyc-pr179-inspector-cand'
  location: 'southeastasia'
  identity: {
    type: 'UserAssigned'
    userAssignedIdentities: {
      '${registryPullIdentityResourceId}': {}
      '${keyVaultIdentityResourceId}': {}
    }
  }
  properties: {
    environmentId: environment.id
    configuration: {
      triggerType: 'Manual'
      manualTriggerConfig: {
        parallelism: 1
        replicaCompletionCount: 1
      }
      replicaRetryLimit: 0
      replicaTimeout: 120
      registries: [
        {
          server: registryServer
          identity: registryPullIdentityResourceId
        }
      ]
      secrets: [
        {
          name: passwordSecretName
          keyVaultUrl: inspectorPasswordSecretVersionUri
          identity: keyVaultIdentityResourceId
        }
      ]
    }
    template: {
      containers: [
        {
          name: 'inspect'
          image: imageReference
          resources: {
            cpu: json('0.25')
            memory: '0.5Gi'
          }
          env: [
            { name: 'PGHOST', value: postgresHost }
            { name: 'PGPORT', value: '5432' }
            { name: 'PGDATABASE', value: 'scrolith_kyc_acceptance_test' }
            { name: 'PGUSER', value: 'scrolith_kyc_acceptance_inspector_login' }
            { name: 'PGSSLMODE', value: 'verify-full' }
            { name: 'PGSSLROOTCERT', value: '/etc/ssl/certs/ca-certificates.crt' }
            { name: 'PGCONNECT_TIMEOUT', value: '10' }
            { name: 'PGAPPNAME', value: 'scrolith-kyc-candidate-readonly-inspector' }
            { name: 'PGPASSWORD', secretRef: passwordSecretName }
          ]
        }
      ]
    }
  }
}

output candidatePreflightPassed bool = candidateInputsPass
output jobCreated bool = enableCandidateInspector && candidateInputsPass
output image string = enableCandidateInspector && candidateInputsPass ? imageReference : 'not-created'
