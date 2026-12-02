# Production API publisher and deployer identities

Status: **DRAFT / NOT PROVISIONED / NO-GO for publication or deployment.** This proposal defines two dedicated production user-assigned managed identities and their minimum reviewed role assignments. No Azure or GitHub settings were changed, and no identity, federated credential, role assignment, image, or deployment was created by this change.

The template is `infra/production-api-release-identities.bicep`. It is scoped to the existing `rg-scrolith-sea-prod` resource group and declares the existing production ACR and API app as `existing` resources. It does not update either resource. Before any separately authorized use, inspect the current workflow, environment protections, tenant/subscription, identities, and assignments again.

## Identity and trust design

The template creates two distinct user-assigned managed identities:

- `id-scrolith-api-publisher-sea-prod`
- `id-scrolith-api-deployer-sea-prod`

They are not the inspector, KYC, Scrolitha Core, or each other's identity. Each has one federated identity credential with the following exact claims:

| Claim | Value |
|---|---|
| Issuer | `https://token.actions.githubusercontent.com` |
| Audience | `api://AzureADTokenExchange` |
| Subject | `repo:scrolith-social@343295105/scrolith@1154699949:environment:production` |

Recheck the repository's current GitHub OIDC subject customization and environment protection before provisioning. Keep the existing `production` environment required reviewer and main-only branch policy. Both identities trust only that repository/environment subject; do not widen it to a branch wildcard or another environment.

## Least-privilege role matrix

| Identity | Scope | Role/permissions | Boundary |
|---|---|---|---|
| API publisher | Exact ACR `scrolithprodsea2026` resource | Built-in `Reader` | Control-plane reads used by the workflow to verify the exact ACR resource ID and ABAC mode. In RBAC Registry + ABAC Repository Permissions mode, this does not grant repository data access. |
| API publisher | Same exact ACR resource | `Container Registry Repository Writer` with ABAC condition | All four current Writer data actions (content read/write and metadata read/write) are conditioned on repository name exactly `scrolith-backend-runtime`. The Writer role has no image/content delete data action and no catalog-list permission. No unconditioned Writer/AcrPush, Contributor, or Catalog Lister assignment is proposed. |
| API deployer | Exact API app `ca-scrolith-api-sea-prod` | Custom `Scrolith Production API Image Deployer` role | `Microsoft.App/containerApps/read`, `Microsoft.App/containerApps/write`, and `Microsoft.Authorization/roleAssignments/read` only. No ACR permission, app delete, role-assignment write, environment-wide scope, or resource-group-wide assignment. The custom role is assignable only in the production resource group and is assigned at the exact app resource. |

The publisher's exact-registry `Reader` grant is required by the existing workflow's `az acr show` preflight. It is a control-plane read, separate from the single repository-conditioned data-plane Writer grant. The workflow must continue rejecting any extra or inherited publisher role and must hash the exact condition returned by Azure before source pins are considered.

### Important Azure RBAC limit for the deployer

Azure RBAC authorizes Container Apps writes at the resource/action level. It does **not** provide a permission condition limited to `properties.template.containers[].image`. Therefore, `Microsoft.App/containerApps/write`, even when assigned only at the API app resource, can authorize other writable properties on that app. The existing protected release workflow constrains its own operation to `az containerapp update --image <immutable-digest>` and checks the app/traffic contract, but this is an application/workflow control, not an Azure authorization boundary against a compromised approved job.

The owner and independent reviewer must explicitly accept that residual risk before deploying this role. If policy requires Azure to technically prevent all non-image changes, do not provision or activate this identity; design and review a narrowly constrained deployment broker or another control that does not give GitHub's identity direct `containerApps/write`.

## GitHub environment variables and source pins

After the identities and role assignments exist and have been independently checked, configure these **nonsecret client IDs** on the protected GitHub `production` environment:

- `PRODUCTION_API_PUBLISHER_CLIENT_ID`
- `PRODUCTION_API_DEPLOYER_CLIENT_ID`

The workflow uses source-pinned tenant and subscription IDs; it does not use repository-level `AZURE_CLIENT_ID`, `AZURE_TENANT_ID`, or `AZURE_SUBSCRIPTION_ID` as fallbacks. Do not delete or rename the repository-level variables as part of this proposal. Audit their consumers separately.

All six source pins in `.github/workflows/backend-api-production-release.yml` must remain `UNVERIFIED` until independent read-only verification is complete and a separate reviewed source change updates them:

1. `EXPECTED_API_PUBLISHER_CLIENT_ID`
2. `EXPECTED_API_PUBLISHER_OBJECT_ID`
3. `EXPECTED_API_WRITER_CONDITION_SHA256` (SHA-256 of the exact condition string returned by Azure, without normalization)
4. `EXPECTED_API_DEPLOYER_CLIENT_ID`
5. `EXPECTED_API_DEPLOYER_OBJECT_ID`
6. `EXPECTED_API_DEPLOYER_ROLE_DEFINITION_ID`

The template's deterministic custom role ID is not an approved pin by itself. Verify the created role definition and its assignment in Azure first. Do not set environment variables or source pins from template outputs alone.

## Read-only verification after separately authorized provisioning

These examples are for a later operator review only. They are read-only; do not add secret queries or run any apply/release command from this document during this PR.

Confirm the authenticated operator is in the intended tenant and subscription before inspecting resources:

```bash
az account show --query '{tenantId:tenantId,subscriptionId:id}' --output json
```

Inspect each identity and its federated credential. These queries show identifiers and trust claims, not credentials:

```bash
az identity show --resource-group rg-scrolith-sea-prod --name id-scrolith-api-publisher-sea-prod --query '{id:id,clientId:clientId,principalId:principalId}' --output json
az identity federated-credential list --resource-group rg-scrolith-sea-prod --identity-name id-scrolith-api-publisher-sea-prod --query "[].{name:name,issuer:issuer,subject:subject,audiences:audiences}" --output json

az identity show --resource-group rg-scrolith-sea-prod --name id-scrolith-api-deployer-sea-prod --query '{id:id,clientId:clientId,principalId:principalId}' --output json
az identity federated-credential list --resource-group rg-scrolith-sea-prod --identity-name id-scrolith-api-deployer-sea-prod --query "[].{name:name,issuer:issuer,subject:subject,audiences:audiences}" --output json
```

Inspect exact-scope assignments and the ACR condition. Replace the angle-bracket values locally with verified principal IDs; do not paste credentials or secret values into logs or issues:

```bash
ACR_ID='/subscriptions/d256e51d-950a-4141-9209-462302844a14/resourceGroups/rg-scrolith-sea-prod/providers/Microsoft.ContainerRegistry/registries/scrolithprodsea2026'
API_ID='/subscriptions/d256e51d-950a-4141-9209-462302844a14/resourceGroups/rg-scrolith-sea-prod/providers/Microsoft.App/containerApps/ca-scrolith-api-sea-prod'
az acr show --name scrolithprodsea2026 --resource-group rg-scrolith-sea-prod --query '{id:id,roleAssignmentMode:roleAssignmentMode}' --output json
az role assignment list --scope "$ACR_ID" --include-inherited --query "[?principalId=='<PUBLISHER-PRINCIPAL-ID>'].{role:roleDefinitionName,roleDefinitionId:roleDefinitionId,scope:scope,condition:condition,conditionVersion:conditionVersion}" --output json
az role assignment list --scope "$API_ID" --include-inherited --query "[?principalId=='<DEPLOYER-PRINCIPAL-ID>'].{role:roleDefinitionName,roleDefinitionId:roleDefinitionId,scope:scope}" --output json
az role definition list --name 'Scrolith Production API Image Deployer' --query "[].{id:id,assignableScopes:assignableScopes,actions:permissions[].actions,dataActions:permissions[].dataActions}" --output json
```

Verify the two GitHub environment variables and environment protection using GitHub's read-only API. The variable values are client IDs, not secrets; only query these named variables. Do not query GitHub secrets:

```bash
gh api repos/scrolith-social/scrolith/environments/production/variables --jq '[.variables[].name]'
gh api repos/scrolith-social/scrolith/environments/production/variables/PRODUCTION_API_PUBLISHER_CLIENT_ID --jq '{name:.name,value:.value}'
gh api repos/scrolith-social/scrolith/environments/production/variables/PRODUCTION_API_DEPLOYER_CLIENT_ID --jq '{name:.name,value:.value}'
gh api repos/scrolith-social/scrolith/environments/production --jq '{protection_rules:.protection_rules,deployment_branch_policy:.deployment_branch_policy}'
```

The values must match the respective verified identity client IDs. The environment must retain the required reviewer and main-only deployment policy. Also inspect role assignments inherited from parent scopes as an authorized operator; this template creates no such assignments.

## Change review and rollback

A later, separately authorized template review should show only two user-assigned identities, two federated credentials, one custom role definition, and three exact-scope role assignments (ACR Reader, conditioned ACR Writer, API deployer). The existing ACR and API app must be `existing` resources in the plan. Stop if the what-if proposes changes to ACR settings, API configuration/traffic, databases, Redis, secrets, DNS, or any other app.

If a future authorized identity rollout must be reversed, first disable release use and remove the three role assignments, then remove the two federated credentials and identities. Remove the custom role definition only after confirming it has no role assignments. This PR does not execute or provide an automatic production cleanup operation.

## Evidence boundary

The Bicep template was only compiled locally. No Azure what-if, Azure login, resource creation, role assignment, GitHub environment edit, image publication, API deployment, traffic change, or secret access was performed. The six workflow pins remain fail-closed and the production release remains blocked.
## Official references reviewed

- [Authenticate to Azure from GitHub Actions with OpenID Connect](https://learn.microsoft.com/en-us/azure/developer/github/connect-from-azure-openid-connect)
- [GitHub Actions OIDC reference, including immutable subject claims](https://docs.github.com/en/actions/reference/security/oidc)
- [ACR ABAC repository permissions and conditions](https://learn.microsoft.com/en-us/azure/container-registry/container-registry-rbac-abac-repository-permissions)
- [ACR built-in role definitions](https://learn.microsoft.com/en-us/azure/role-based-access-control/built-in-roles/containers)
- [Azure custom roles and action scopes](https://learn.microsoft.com/en-us/azure/role-based-access-control/custom-roles)

These references support the role and claim design, but they do not replace a later Azure what-if, exact-scope assignment inspection, or owner/reviewer approval. In particular, the ACR repository condition has not been exercised against the production registry, and the deployer residual write scope needs explicit acceptance.
