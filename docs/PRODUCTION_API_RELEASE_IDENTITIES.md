# Production API publisher identity and release gates

Status: **Publisher identity and repository Writer grant are owner-reported as provisioned and independently verified. A deployment-only direct OIDC workflow and a dedicated deployer template are proposed; deployment is NO-GO until the identity is provisioned and verified, the read-only database preflight is approved, and all runtime gates pass.** This source proposal does not query or change Azure. The deployer identity and assignment have not been provisioned or independently verified.

The historical template is `infra/production-api-release-identities.bicep`, scoped to the existing `rg-scrolith-sea-prod` resource group. It references the existing ACR as an `existing` resource and does not create or update the registry or API app. It describes the publisher identity and assignment shape; the owner reports that the identity and grants have since been provisioned and independently verified. This source change only records the verified pins.

## Publisher identity and trust

The dedicated publisher's federated credential is intended to be restricted to the Scrolith production GitHub environment. Verify the current GitHub OIDC subject customization and production environment protection before any release dispatch; preserve the required reviewer and main-only branch policy. Do not reuse the inspector, KYC, Scrolitha Core, or API deployer identity.

| Claim | Value |
|---|---|
| Issuer | `https://token.actions.githubusercontent.com` |
| Audience | `api://AzureADTokenExchange` |
| Subject | `repo:scrolith-social@343295105/scrolith@1154699949:environment:production` |

## Publisher permissions

| Scope | Role | Boundary |
|---|---|---|
| Exact ACR `scrolithprodsea2026` resource | Built-in `Reader` | Required by workflow preflight for control-plane reads of the ACR resource ID and permission mode. Presence must be confirmed by the release-time preflight; it was not part of the supplied Writer-grant evidence. |
| Exact ACR resource ID `/subscriptions/d256e51d-950a-4141-9209-462302844a14/resourceGroups/rg-scrolith-sea-prod/providers/Microsoft.ContainerRegistry/registries/scrolithprodsea2026` | `Container Registry Repository Writer`, condition version `2.0` | Owner reports the grant is independently verified and restricted to repository `scrolith-backend-runtime`. SHA-256 of the exact Azure-returned condition string, including its trailing line feed and without normalization: `6f7d627348c6a615cf00184d1ca5c6373bcaa3889baf99bad21e2e4f917973ce`. No delete, catalog-list, unconditioned Writer, AcrPush, or Contributor permission is accepted. |

Owner-verified publisher identifiers recorded in the workflow:

| Pin | Value |
|---|---|
| Client ID | `18aac7ff-1d9d-438a-bb3d-69f65309b7c7` |
| Service-principal object ID | `e4a91cc1-ef8e-4e8f-8872-362bd2b032a6` |

The workflow requires an exact-registry Reader assignment for its `az acr show` preflight and checks for it at release time; presence was not included in the supplied Writer-grant evidence. The registry must be in `AbacRepositoryPermissions` mode. The workflow must continue checking the exact registry resource ID, assignment principal/scope/role/condition, and source-pinned condition hash before registry authentication. Recheck the repository's current GitHub OIDC subject customization and production environment protection before a release dispatch. Preserve the required reviewer and main-only branch policy. Do not reuse the inspector, KYC, Scrolitha Core, or API deployer identity.

## API deployment identity proposal

`infra/production-api-deployer.bicep` proposes a dedicated user-assigned identity, production-environment federated credential, custom role, exact API-app assignment, and repository-conditioned ACR Reader. It has not been applied. Require a reviewed what-if and independent read-only verification before replacing any pins. The deployment-only workflow's three pins remain `UNVERIFIED`:

- `EXPECTED_API_DEPLOYER_CLIENT_ID`
- `EXPECTED_API_DEPLOYER_OBJECT_ID`
- `EXPECTED_API_DEPLOYER_ROLE_DEFINITION_ID`

Only after those values are verified may a separate reviewed change configure them and the protected environment's nonsecret `PRODUCTION_API_DEPLOYER_CLIENT_ID`. The environment also requires `PRODUCTION_API_DB_PREFLIGHT_SHA256` matching the separately reviewed read-only database report. Neither variable is configured by this PR.

Azure RBAC does not provide a property-level permission that limits `Microsoft.App/containerApps/write` to the image field. The proposed exact-app role therefore permits writes to other properties of that app if misused. The owner-authorized design accepts this residual; the protected workflow constrains normal use to an image-only command but does not create an Azure field-level guarantee. The proposed deployer has no delete, role-assignment, or registry-write permission.

## GitHub production environment and fail-closed pins

The protected GitHub `production` environment must contain this **nonsecret** client ID, matching the verified source pin:

- `PRODUCTION_API_PUBLISHER_CLIENT_ID`

Do not use repository-wide Azure variables as fallbacks. This PR does not inspect or change GitHub environment settings. The workflow checks protected environment variables against source pins before Azure login.

The three publisher pins below record the owner-provided independent verification. The three deployer pins remain `UNVERIFIED` and block the automated deployment job before Azure login:

| Workflow pin | Recorded status |
|---|---|
| `EXPECTED_API_PUBLISHER_CLIENT_ID` | `18aac7ff-1d9d-438a-bb3d-69f65309b7c7` |
| `EXPECTED_API_PUBLISHER_OBJECT_ID` | `e4a91cc1-ef8e-4e8f-8872-362bd2b032a6` |
| `EXPECTED_API_WRITER_CONDITION_SHA256` | `6f7d627348c6a615cf00184d1ca5c6373bcaa3889baf99bad21e2e4f917973ce` |
| `EXPECTED_API_DEPLOYER_CLIENT_ID` | `UNVERIFIED` |
| `EXPECTED_API_DEPLOYER_OBJECT_ID` | `UNVERIFIED` |
| `EXPECTED_API_DEPLOYER_ROLE_DEFINITION_ID` | `UNVERIFIED` |

The publisher pins above are owner-reported as independently verified. The deployer pins remain unverified and block both deployment paths before Azure login. The historical publisher template's outputs are not a substitute for the supplied independent verification.

## Read-only verification after separately authorized provisioning

These commands are examples for a later authorized operator review. They inspect metadata only; do not query secrets or run a deployment/apply command from this document during this PR.

Confirm the CLI context without printing the signed-in username:

```bash
az account show --query '{tenantId:tenantId,subscriptionId:id}' --output json
```

Inspect the publisher identity and federated credential:

```bash
az identity show --resource-group rg-scrolith-sea-prod --name id-scrolith-api-publisher-sea-prod --query '{id:id,clientId:clientId,principalId:principalId}' --output json
az identity federated-credential list --resource-group rg-scrolith-sea-prod --identity-name id-scrolith-api-publisher-sea-prod --query "[].{name:name,issuer:issuer,subject:subject,audiences:audiences}" --output json
```

Inspect the registry mode and publisher's exact-scope assignments. Substitute only the independently verified publisher principal ID in the local command; do not paste credentials or secret values into logs or issues:

```bash
ACR_ID='/subscriptions/d256e51d-950a-4141-9209-462302844a14/resourceGroups/rg-scrolith-sea-prod/providers/Microsoft.ContainerRegistry/registries/scrolithprodsea2026'
az acr show --name scrolithprodsea2026 --resource-group rg-scrolith-sea-prod --query '{id:id,roleAssignmentMode:roleAssignmentMode}' --output json
az role assignment list --scope "$ACR_ID" --include-inherited --query "[?principalId=='<PUBLISHER-PRINCIPAL-ID>'].{role:roleDefinitionName,roleDefinitionId:roleDefinitionId,scope:scope,condition:condition,conditionVersion:conditionVersion}" --output json
```

Verify the protected environment contains the publisher variable and still requires review. The client ID is an identifier, not a secret; query only this named variable and never query GitHub secrets:

```bash
gh api repos/scrolith-social/scrolith/environments/production/variables/PRODUCTION_API_PUBLISHER_CLIENT_ID --jq '{name:.name,value:.value}'
gh api repos/scrolith-social/scrolith/environments/production --jq '{protection_rules:.protection_rules,deployment_branch_policy:.deployment_branch_policy}'
```

The variable must match the independently verified publisher identity client ID. At release time, inspect inherited assignments; the workflow accepts only its exact-registry Reader preflight requirement and the repository-conditioned Writer grant, and rejects unexpected publisher roles.

## What-if and rollback

The historical template preview was limited to one user-assigned publisher identity, its production federated credential, and two role assignments at the exact ACR resource. The ACR itself is an `existing` resource. Stop if a future what-if proposes ACR configuration changes, API app changes, or any unrelated resource changes. A what-if is not authorization to apply a plan.

If a separately authorized publisher rollout is reversed, first disable publisher workflow use, then remove the two publisher role assignments, federated credential, and identity. Preserve existing pull identities and assignments. Do not include API deployment identity resources in this proposal.

## What-if evidence and evidence boundary

On 2026-12-02, before publisher provisioning, Azure CLI context matched production subscription `d256e51d-950a-4141-9209-462302844a14` and tenant `3d2dc6a0-4ad4-4fa4-8c11-7a26b6bc99e5`. The then-current publisher-only template was previewed with:

```bash
az deployment group what-if --name scrolith-api-publisher-only-20261202 --resource-group rg-scrolith-sea-prod --subscription d256e51d-950a-4141-9209-462302844a14 --template-file infra/production-api-release-identities.bicep --no-pretty-print --output json
```

The command exited 0. It proposed **Create** for only the publisher user-assigned identity, its federated credential, and the two publisher role assignments at the exact ACR scope. The existing API app, ACR configuration, database, Redis, and other inventoried resources were reported `Ignore`; no app/settings/traffic update was proposed. The JSON summary is retained locally outside the worktree at `%TEMP%\scrolith-api-publisher-only-whatif-20261202.json`. This was a what-if only; the template was not applied. That preview predates the owner-reported provisioning and is historical, not a description of current Azure state.

No Azure resource or role assignment was changed, no GitHub environment was edited, no image was published, no API was deployed, and no production data or secret was accessed by this PR. What-if does not establish that a later deployment will succeed or grant authorization to apply it.

## Official references

- [Authenticate to Azure from GitHub Actions with OpenID Connect](https://learn.microsoft.com/en-us/azure/developer/github/connect-from-azure-openid-connect)
- [GitHub Actions OIDC reference, including immutable subject claims](https://docs.github.com/en/actions/reference/security/oidc)
- [ACR ABAC repository permissions and conditions](https://learn.microsoft.com/en-us/azure/container-registry/container-registry-rbac-abac-repository-permissions)
- [ACR built-in role definitions](https://learn.microsoft.com/en-us/azure/role-based-access-control/built-in-roles/containers)

These references do not replace release-time verification of the exact-scope assignments, the protected environment variable, or owner/reviewer approval. The publisher identity and Writer assignment are recorded as owner-verified, but the GitHub OIDC-to-ACR publication flow has not been exercised by this source change. No image was published and no deployment occurred.
