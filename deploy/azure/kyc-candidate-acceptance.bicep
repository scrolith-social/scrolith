targetScope = 'subscription'

// Subscription wrapper pins all new resources to the isolated KYC candidate
// resource group. Operators cannot accidentally deploy the module into prod.
param deployWorkloads bool = false

@description('Separate explicit acknowledgment for the candidate ACR role assignment in its external resource group. Leave empty for infrastructure-only review.')
param externalAcrScopeApproval string = ''

@description('Required acknowledgment string for workload deployment. This is a safety confirmation, not a credential.')
param workloadApproval string = ''

@description('Globally unique candidate API Key Vault name. Created only in the KYC candidate resource group.')
@minLength(3)
@maxLength(24)
param apiVaultName string

@description('Globally unique candidate scanner Key Vault name.')
@minLength(3)
@maxLength(24)
param scannerVaultName string

@description('Globally unique candidate migrator Key Vault name.')
@minLength(3)
@maxLength(24)
param migratorVaultName string

@description('Reviewed API image digest hex; required only when deployWorkloads is true.')
param apiImageDigestHex string = ''

@description('Reviewed migrator image digest hex; required only when deployWorkloads is true.')
param migratorImageDigestHex string = ''

@description('Reviewed frontend image digest hex; required only when deployWorkloads is true.')
@maxLength(64)
param frontendImageDigestHex string = ''

@description('Exact geezle submodule commit used to build the candidate frontend image.')
@allowed([
  ''
  '4ba640f1ce7eb5fd6eda81030d4567e0ca4feb9e'
])
param frontendSourceCommit string = ''

@description('Reviewed ClamAV image digest hex; required only when deployWorkloads is true.')
param clamAvImageDigestHex string = ''

@description('Reviewed mTLS bridge image digest hex; required only when deployWorkloads is true.')
param scannerBridgeImageDigestHex string = ''

@description('Reviewed Redis image digest hex; required only when deployWorkloads is true.')
param redisImageDigestHex string = ''

@description('Versioned Key Vault secret URI for the candidate runtime DATABASE_URL.')
param runtimeDatabaseUrlSecretUri string = ''

@description('Versioned Key Vault secret URI for the raw PEM Azure PostgreSQL CA bundle mounted into the API container.')
param apiPostgresCaBundleSecretUri string = ''

@description('Versioned Key Vault secret URI for the candidate JWT signing key.')
param jwtSecretUri string = ''

@description('Versioned Key Vault secret URI for the API-side scanner CA PEM, base64 encoded.')
param scannerClientCaSecretUri string = ''

@description('Versioned Key Vault secret URI for the API mTLS client certificate PEM, base64 encoded.')
param scannerClientCertificateSecretUri string = ''

@description('Versioned Key Vault secret URI for the API mTLS client private key PEM, base64 encoded.')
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

module candidateResources 'kyc-candidate-acceptance-resources.bicep' = {
  name: 'kyc-candidate-acceptance-resources'
  scope: resourceGroup(candidateResourceGroupName)
  params: {
    deployWorkloads: deployWorkloads
    externalAcrScopeApproval: externalAcrScopeApproval
    workloadApproval: workloadApproval
    apiVaultName: apiVaultName
    scannerVaultName: scannerVaultName
    migratorVaultName: migratorVaultName
    apiImageDigestHex: apiImageDigestHex
    migratorImageDigestHex: migratorImageDigestHex
    frontendImageDigestHex: frontendImageDigestHex
    frontendSourceCommit: frontendSourceCommit
    clamAvImageDigestHex: clamAvImageDigestHex
    scannerBridgeImageDigestHex: scannerBridgeImageDigestHex
    redisImageDigestHex: redisImageDigestHex
    runtimeDatabaseUrlSecretUri: runtimeDatabaseUrlSecretUri
    apiPostgresCaBundleSecretUri: apiPostgresCaBundleSecretUri
    jwtSecretUri: jwtSecretUri
    scannerClientCaSecretUri: scannerClientCaSecretUri
    scannerClientCertificateSecretUri: scannerClientCertificateSecretUri
    scannerClientPrivateKeySecretUri: scannerClientPrivateKeySecretUri
    scannerServerCertificateSecretUri: scannerServerCertificateSecretUri
    scannerServerPrivateKeySecretUri: scannerServerPrivateKeySecretUri
    scannerClientAuthoritySecretUri: scannerClientAuthoritySecretUri
    migratorDatabaseUrlSecretUri: migratorDatabaseUrlSecretUri
    migratorPostgresCaBundleSecretUri: migratorPostgresCaBundleSecretUri
  }
}

output candidateResourceGroup string = candidateResources.outputs.candidateResourceGroup
output candidateEnvironment string = candidateResources.outputs.candidateEnvironment
output candidateDatabase string = candidateResources.outputs.candidateDatabase
output candidateStorageContainer string = candidateResources.outputs.candidateStorageContainer
output candidateFrontendOrigin string = candidateResources.outputs.candidateFrontendOrigin
output candidateApiOrigin string = candidateResources.outputs.candidateApiOrigin
output scannerTlsServerName string = candidateResources.outputs.scannerTlsServerName
output apiIdentityClientId string = candidateResources.outputs.apiIdentityClientId
output scannerIdentityClientId string = candidateResources.outputs.scannerIdentityClientId
output migratorIdentityClientId string = candidateResources.outputs.migratorIdentityClientId
output acrPullIdentityClientId string = candidateResources.outputs.acrPullIdentityClientId
output workloadDeploymentEnabled bool = candidateResources.outputs.workloadDeploymentEnabled
