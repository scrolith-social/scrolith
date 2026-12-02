# Production API publisher identity proposal

Status: **DRAFT / NOT PROVISIONED / NO-GO for publication or deployment.** This proposal covers only a dedicated production API image publisher. It does not create or authorize a GitHub deployer identity. API deployment remains an operator-run manual action under a separately approved procedure until a constrained deployment broker is designed, tested, and reviewed.

The template is `infra/production-api-release-identities.bicep`, scoped to the existing `rg-scrolith-sea-prod` resource group. It references the existing ACR as an `existing` resource and never creates or updates the registry or API app. It proposes one user-assigned managed identity, one federated credential, and two role assignments for that publisher. No identity or permission has been provisioned by this PR.

## Publisher identity and trust

The template creates only `id-scrolith-api-publisher-sea-prod`. Its federated credential is restricted to the Scrolith production GitHub environment:

| Claim | Value |
|---|---|
| Issuer | `https://token.actions.githubusercontent.com` |
| Audience | `api://AzureADTokenExchange` |
| Subject | `repo:scrolith-social@343295105/scrolith@1154699949:environment:production` |

Recheck the repository's current GitHub OIDC subject customization and production environment protection before any separately authorized provisioning. Preserve the required reviewer and main-only branch policy. Do not reuse the inspector, KYC, Scrolitha Core, or API deployer identity.

## Publisher permissions

| Scope | Role | Boundary |
|---|---|---|
| Exact ACR `scrolithprodsea2026` resource | Built-in `Reader` | Control-plane reads for verifying the ACR resource ID and permission mode; no repository data access under ABAC mode. |
| Same exact ACR resource | `Container Registry Repository Writer` with an ABAC condition | Its content and metadata read/write data actions are restricted to repository `scrolith-backend-runtime`. No delete, catalog-list, unconditioned Writer, AcrPush, or Contributor grant is proposed. |

The exact-registry Reader grant supports the existing workflow's `az acr show` preflight. The registry must be in `AbacRepositoryPermissions` mode. The workflow must continue checking the exact registry resource ID, assignment principal/scope/role/condition, and source-pinned condition hash before registry authentication.

## API deployment is deferred

This template intentionally creates no API deployer identity, federated credential, custom role, or API-app role assignment. The existing workflow's three deployer pins remain `UNVERIFIED`; its deploy job must fail before Azure login while those pins are unverified. Do not configure `PRODUCTION_API_DEPLOYER_CLIENT_ID` or change those source pins as part of this proposal.

Azure RBAC does not currently provide a property-level permission that limits `Microsoft.App/containerApps/write` to the image field. Granting that action directly to a GitHub identity would permit writes to other app properties at the selected resource scope. Until a constrained broker with a reviewed authorization boundary is available, an authorized operator must perform any API image deployment manually under a separately approved runbook. No operator credential or executable production command is specified here.

## GitHub production environment and fail-closed pins

After the publisher identity and its assignments exist and are independently verified, configure this **nonsecret** client ID only on the protected GitHub `production` environment:

- `PRODUCTION_API_PUBLISHER_CLIENT_ID`

Do not use repository-wide Azure variables as fallbacks. Do not configure a deployer client ID for this proposal. Audit existing repository-level variable consumers separately; this PR does not change GitHub settings.

All six source pins in `.github/workflows/backend-api-production-release.yml` remain `UNVERIFIED` until independent read-only verification is complete and a separate reviewed source change updates them:

1. `EXPECTED_API_PUBLISHER_CLIENT_ID`
2. `EXPECTED_API_PUBLISHER_OBJECT_ID`
3. `EXPECTED_API_WRITER_CONDITION_SHA256` (SHA-256 of the exact condition returned by Azure, without normalization)
4. `EXPECTED_API_DEPLOYER_CLIENT_ID`
5. `EXPECTED_API_DEPLOYER_OBJECT_ID`
6. `EXPECTED_API_DEPLOYER_ROLE_DEFINITION_ID`

The template's outputs are not approved pins. Do not activate publishing or deployment from template outputs alone.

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

The variable must match the independently verified publisher identity client ID. Inspect inherited role assignments as an authorized operator; the proposal creates only the exact-registry Reader and conditioned Writer assignments for the publisher.

## What-if and rollback

The expected template plan is limited to one user-assigned publisher identity, its production federated credential, and two role assignments at the exact ACR resource. The ACR itself is an `existing` resource. Stop if a what-if proposes ACR configuration changes, API app changes, or any unrelated resource changes. A what-if is not authorization to apply the plan.

If a separately authorized publisher rollout is reversed, first disable publisher workflow use, then remove the two publisher role assignments, federated credential, and identity. Preserve existing pull identities and assignments. Do not include API deployment identity resources in this proposal.

## What-if evidence and evidence boundary

On 2026-12-02, Azure CLI context matched production subscription `d256e51d-950a-4141-9209-462302844a14` and tenant `3d2dc6a0-4ad4-4fa4-8c11-7a26b6bc99e5`. The revised publisher-only template was previewed with:

```bash
az deployment group what-if --name scrolith-api-publisher-only-20261202 --resource-group rg-scrolith-sea-prod --subscription d256e51d-950a-4141-9209-462302844a14 --template-file infra/production-api-release-identities.bicep --no-pretty-print --output json
```

The command exited 0. It proposed **Create** for only the publisher user-assigned identity, its federated credential, and the two publisher role assignments at the exact ACR scope. The existing API app, ACR configuration, database, Redis, and other inventoried resources were reported `Ignore`; no app/settings/traffic update was proposed. The JSON summary is retained locally outside the worktree at `%TEMP%\scrolith-api-publisher-only-whatif-20261202.json`. This was a what-if only; the template was not applied.

No Azure resource or role assignment was changed, no GitHub environment was edited, no image was published, no API was deployed, and no production data or secret was accessed by this PR. What-if does not establish that a later deployment will succeed or grant authorization to apply it.

## Official references

- [Authenticate to Azure from GitHub Actions with OpenID Connect](https://learn.microsoft.com/en-us/azure/developer/github/connect-from-azure-openid-connect)
- [GitHub Actions OIDC reference, including immutable subject claims](https://docs.github.com/en/actions/reference/security/oidc)
- [ACR ABAC repository permissions and conditions](https://learn.microsoft.com/en-us/azure/container-registry/container-registry-rbac-abac-repository-permissions)
- [ACR built-in role definitions](https://learn.microsoft.com/en-us/azure/role-based-access-control/built-in-roles/containers)

These references do not replace an Azure what-if, independent verification of exact-scope assignments, or owner/reviewer approval. No publisher identity or repository condition has been exercised against the production registry.
