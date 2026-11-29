# Scrolith production database inspector release

**Status as of 2026-11-29: NO-GO for publication or production execution.** This runbook records prerequisites and a review path. It does not authorize an Azure change, image publication, production SQL, or a Container Apps job.

## Verified repository and workflow state

- The current repository default branch is `main`.
- `.github/workflows/production-inspector-release.yml` runs only by manual dispatch. `publish_to_production_acr` defaults to `false`; publication also requires the `main` ref and the protected `production` environment.
- The `production` GitHub environment currently has required-reviewer and branch-policy protections. The branch policy is restricted to `main`. Do not relax or replace those protections.
- GitHub OIDC customization currently reports default claims enabled, immutable subject enabled, and no custom claim-key list. With the current repository and owner numeric IDs, the expected immutable subject is `repo:scrolith-social@343295105/scrolith@1154699949:environment:production`. The issuer and audience expected for Azure are `https://token.actions.githubusercontent.com` and `api://AzureADTokenExchange`. The owner-provided federated-credential create response reports these values and the exact subject above; it has not been independently re-queried. Recheck the app registration, service principal, federated credential, and GitHub subject settings before any release.
- The production publisher app and service principal were created by the owner on 2026-11-29. Owner-provided Azure CLI output reports client ID `2d9c3f95-74d6-4de9-83ce-c5b20596e3ec` and service-principal object ID `a757f0bb-ee21-47b2-8108-836bae151f84`, plus a federated credential named `github-inspector-production` with issuer `https://token.actions.githubusercontent.com`, audience `api://AzureADTokenExchange`, and subject `repo:scrolith-social@343295105/scrolith@1154699949:environment:production`. This PR proposes to pin that owner-reported client ID; it becomes the approved source pin only after review and merge. The app, service principal, and credential have not been independently re-queried; recheck them and the production environment values before a release.
- The workflow's expected Azure CLI account fields are `id`, `tenantId`, and `user.type`/`user.name`. Azure CLI constructs `user.name` from the username passed to service-principal login and sets `user.type` to `servicePrincipal`; for this OIDC login, `user.name` is checked against the independently source-pinned client ID. The guard also checks the exact ACR ARM `id` and `roleAssignmentMode`. See the [Azure CLI account-profile implementation](https://github.com/Azure/azure-cli/blob/dev/src/azure-cli-core/azure/cli/core/_profile.py) and [Azure CLI account command reference](https://learn.microsoft.com/en-us/cli/azure/account).

The workflow uses the names `AZURE_CLIENT_ID`, `AZURE_TENANT_ID`, and `AZURE_SUBSCRIPTION_ID` from the `production` environment. These are nonsecret identifiers. The repository currently has repository-level variables with the same names, and they are also consumed by:

- `.github/workflows/kyc-candidate-frontend-image.yml`
- `.github/workflows/g1-staging-provenance.yml`
- `.github/workflows/g1-staging-frontend-provenance.yml`

An earlier owner audit reported that the repository-level tenant/subscription identifiers point to a different Azure target and the client ID is unresolved. Do not delete, rename, or change these repository-level variables as part of this release. The production environment must have its own verified values for all three names. Environment-level values take precedence for jobs attached to that environment; the workflow's independent tenant, subscription, and client-ID pins ensure wrong fallback values fail before Azure login. Keep these environment values nonsecret and do not put their values in logs or documentation.

At the last read-only GitHub environment-variable inspection for this work, the `production` environment had **no environment-level variable names configured**. The production environment therefore still needs separately verified values for `AZURE_CLIENT_ID`, `AZURE_TENANT_ID`, and `AZURE_SUBSCRIPTION_ID`; no values were retrieved or changed. Recheck this in GitHub before any release attempt.

## Fixed production target

| Setting | Required value |
|---|---|
| Tenant | `3d2dc6a0-4ad4-4fa4-8c11-7a26b6bc99e5` |
| Subscription | `d256e51d-950a-4141-9209-462302844a14` |
| Resource group | `rg-scrolith-sea-prod` |
| Registry | `scrolithprodsea2026.azurecr.io` |
| Repository | `scrolith-tools/postgres-inspector` |
| Registry ARM resource ID | `/subscriptions/d256e51d-950a-4141-9209-462302844a14/resourceGroups/rg-scrolith-sea-prod/providers/Microsoft.ContainerRegistry/registries/scrolithprodsea2026` |
| Required ACR mode | `AbacRepositoryPermissions` (portal label: RBAC Registry + ABAC Repository Permissions) |

Owner-provided Azure CLI outputs report that the dedicated production app, service principal, and federated credential were created in the approved tenant. The reported publisher client ID is `2d9c3f95-74d6-4de9-83ce-c5b20596e3ec`, and this PR proposes to pin it. It becomes approved only after review and merge. Those outputs have not been independently re-queried. Do not use the KYC candidate identity or repository-level client ID. Before release, recheck that the production environment's `AZURE_CLIENT_ID` matches the source pin and that its tenant and subscription values match the fixed target.

## Current publication evidence and ACR blocker

The reported build-and-scan run for source commit `530d4cfe33e50e3f77f18221bd0c3e313b03bb31` produced digest `sha256:309eec160fc4135f63d0762c82242d2c55582a8fdc50b17a4597575c1aaa1dac`. The run's publisher job was skipped. **That digest is an OCI artifact from the scan-only run, not an image published to production ACR.** Do not use it as an ACR digest or as proof that the target repository exists.

The previously reported production registry inventory was Premium, with admin-user authentication disabled, `LegacyRegistryPermissions`, no `scrolith-tools/postgres-inspector` repository, and no writer assignment for a dedicated publisher identity. Treat that inventory as a pre-change snapshot and recheck it through the approved read-only owner path before any future release. No ACR mode, role, registry, identity, environment variable, or Azure resource is changed by this workflow PR.

## Workflow fail-closed behavior

1. The build-and-scan job receives no Azure credentials or OIDC token permission. It checks out the requested full source SHA, confirms ancestry on `backend/main`, builds and retains the OCI artifact, refreshes Trivy data, and scans without suppressions. A nonzero scan result blocks the publisher job.
2. Publication is opt-in, manually dispatched from `main`, and waits for the existing protected `production` environment approval.
3. Before Azure login, `scripts/production-inspector-release-guard.mjs pre-login` validates the environment-provided client, tenant, and subscription identifiers against source-controlled expected values. This PR replaces the prior `UNVERIFIED` sentinel with the owner-reported production client ID. Until this pin is reviewed and merged, the current `main` revision remains blocked before `azure/login`.
4. After the pin is reviewed and merged, Azure login uses the protected environment values. Before registry authentication, the workflow captures only the needed fields from `az account show` and `az acr show` into mode-restricted temporary files. The guard requires the exact tenant, subscription, service-principal type and client ID, exact registry ARM resource ID, and `AbacRepositoryPermissions`. The temporary files are removed after the check and their contents are not printed or uploaded.
5. After all gates pass, the workflow requests an Entra access token for the ACR resource, posts it over HTTPS to the fixed registry's `/oauth2/exchange` endpoint with `grant_type=access_token`, `service`, and tenant, then writes the returned refresh token into a mode-0600 temporary Docker/Skopeo auth file. The access-token file is removed by both the helper's `finally` cleanup and the shell `EXIT` trap. An `if: always()` cleanup step removes the auth file on normal workflow success or failure; it is outside artifact paths. Shell tracing is disabled for the exchange step. Token values and response bodies are never printed, uploaded, or put into workflow outputs. Skopeo diagnostics are suppressed; failures emit only generic credential-safe messages.
6. Push uses only the exact scanned OCI archive, a unique source/run tag, and the temporary Skopeo auth file. The workflow verifies the digest returned by Skopeo against the scanned digest, then retrieves the tag's raw manifest through the repository data plane and hashes it. It no longer calls `az acr repository show` for digest verification. Any failure blocks completion.

## Staging-only ABAC authentication rehearsal

`.github/workflows/inspector-staging-acr-abac-rehearsal.yml` is a separate, manually dispatched workflow for testing the shared direct OAuth helper. It runs only for a `workflow_dispatch` on `main`, binds to the `inspector-staging` GitHub environment, and has no target inputs. Its source-pinned target is:

| Setting | Staging pin |
|---|---|
| Tenant | `3d2dc6a0-4ad4-4fa4-8c11-7a26b6bc99e5` |
| Subscription | `d256e51d-950a-4141-9209-462302844a14` |
| Registry | `scrolithinspstg20261129.azurecr.io` |
| Resource group | `rg-scrolith-inspector-staging-20261129` |
| Registry resource ID | `/subscriptions/d256e51d-950a-4141-9209-462302844a14/resourceGroups/rg-scrolith-inspector-staging-20261129/providers/Microsoft.ContainerRegistry/registries/scrolithinspstg20261129` |
| Conditioned repository | `scrolith-tools/inspector-auth-rehearsal` |
| Negative-test repository | `scrolith-tools/inspector-auth-denied` |

These values are source pins. Owner-provided read-only Azure CLI output on 2026-11-29 confirmed the staging registry exists at the pinned resource ID in the listed subscription and tenant. Its reported properties were Basic SKU, `AbacRepositoryPermissions`, admin user disabled, and public network access enabled. The owner created the staging resource group and registry separately; this PR did not create or modify them. The owner reports that the dedicated staging app registration and service principal, federated credential, protected `inspector-staging` GitHub environment, exact-registry `Reader` assignment, and repository-conditioned `Container Registry Repository Writer` assignment have since been configured. The owner-verified staging client ID `70e83181-e856-4948-a5d3-255c75e79046` is pinned in the workflow. This configuration report was not independently queried by this source change; live OAuth and ABAC data-plane behavior remain unverified until the rehearsal passes. The workflow reads only environment-scoped nonsecret variables named `INSPECTOR_STAGING_AZURE_CLIENT_ID`, `INSPECTOR_STAGING_AZURE_TENANT_ID`, and `INSPECTOR_STAGING_AZURE_SUBSCRIPTION_ID`, and compares each to its source pin before Azure login. This PR does not create or change them. Do not reuse the production publisher, KYC candidate, or Scrolitha Core identity. Verify that the configured OIDC issuer, audience, and actual environment subject match GitHub's current immutable-subject configuration and the dedicated Entra federated credential. Keep required reviewer and main-only environment restrictions enabled. GitHub documents the OIDC token permission and protected-environment recommendation in its [Azure OIDC workflow guidance](https://docs.github.com/en/actions/how-tos/secure-your-work/security-harden-deployments/oidc-in-azure).

Required least-privilege access for the dedicated staging principal:

| Operation | Minimum permission and scope |
|---|---|
| `az acr show` metadata preflight for exact registry ID and role-assignment mode | `Microsoft.ContainerRegistry/registries/read` on this registry resource only. A custom role containing only this action is narrowest; built-in `Reader`, if used, must be scoped to this registry resource. |
| OAuth-authenticated push/read in the test repository | `Container Registry Repository Writer` on this registry with an ABAC condition matching only `scrolith-tools/inspector-auth-rehearsal`. |
| Write to another repository, delete images, or enumerate the registry catalog | No permission. Do not assign unconditioned `AcrPush`/Writer, `Container Registry Repository Contributor`, or Catalog Lister. |

Microsoft describes repository-conditioned Writer permissions and confirms that Writer does not include deletion or catalog listing in its [ACR role overview](https://learn.microsoft.com/en-us/azure/container-registry/container-registry-rbac-built-in-roles-overview) and [ABAC repository-permissions guide](https://learn.microsoft.com/en-us/azure/container-registry/container-registry-rbac-abac-repository-permissions). Once the owner-reported staging setup is available, the workflow verifies the Azure service-principal identity, subscription, exact registry resource ID, and `AbacRepositoryPermissions` mode; builds a tiny `FROM scratch` image from a generated temporary directory; uses `scripts/production-inspector-acr-auth.mjs` to exchange an ACR-scoped Entra token; pushes and reads the raw manifest in the allowed test repository; asserts that a push to the negative-test repository and `skopeo delete` are denied; and reads the allowed manifest again to confirm it remains present. Failed denial checks are accepted only when the withheld diagnostic matches an authorization-denial class; raw diagnostics are kept in mode-restricted temporary files and removed, never printed or uploaded.

The workflow does not delete its staging image. A successful run leaves one uniquely tagged synthetic image in the allowed test repository. Record the run summary's digest and tag, and ask a separately authorized registry operator to clean that test artifact after review; the workflow identity must not receive delete access. The workflow has not been dispatched. The owner reports that its dedicated app/service principal, federated credential, protected environment, exact-registry Reader, and conditioned Writer are configured; this source change did not create or modify them. Until an approved run passes, direct OAuth, repository-conditioned push/read, out-of-scope write denial, and delete denial remain unverified against the live staging registry.

Microsoft documents the ACR Entra-to-refresh-token exchange as `POST {endpoint}/oauth2/exchange`, with the `access_token` grant, registry service, and tenant fields in its [ACR REST API reference](https://learn.microsoft.com/en-us/rest/api/registry-dataplane/authentication/exchange-aad-access-token-for-acr-refresh-token?view=rest-registry-dataplane-2021-07-01). The workflow obtains the token for `https://containerregistry.azure.net`, following Microsoft's [ACR Entra authentication-scope guidance](https://learn.microsoft.com/en-us/azure/container-registry/container-registry-disable-authentication-as-arm) and the [Azure CLI `get-access-token` reference](https://learn.microsoft.com/en-us/cli/azure/account?view=azure-cli-latest#az-account-get-access-token). The KYC candidate workflow contains a repository precedent for this exchange shape in `.github/workflows/kyc-candidate-frontend-image.yml`; it is code precedent only and does not verify production authentication or ABAC behavior.

The ACR OAuth exchange and the subsequent repository operations are separate from the ARM metadata preflight. The exact-registry `az acr show` call requires `Microsoft.ContainerRegistry/registries/read`; if using the built-in `Reader` role, scope it to the exact registry resource ID only. A custom role containing only that read action is narrower. Neither this metadata read nor token exchange should be solved by granting registry-wide configuration administration.

The mode gate is intentional: Microsoft documents that legacy `AcrPull`, `AcrPush`, and `AcrDelete` roles are not honored in ABAC mode, and an ABAC-enabled Writer assignment without a condition grants registry-wide access. `Container Registry Repository Writer` supports repository conditions, grants push/read/update but not delete, and does not grant catalog listing or control-plane access. See Microsoft's [ACR ABAC repository-permissions guidance](https://learn.microsoft.com/en-us/azure/container-registry/container-registry-rbac-abac-repository-permissions) and [ACR role overview](https://learn.microsoft.com/en-us/azure/container-registry/container-registry-rbac-built-in-roles-overview).

Before a future publisher run, the registry owner must complete a separately reviewed ACR migration and confirm the dedicated identity has only:

| Need | Proposed scope |
|---|---|
| Read the registry ARM identity and permission mode for `az acr show` preflight | `Microsoft.ContainerRegistry/registries/read` at the exact registry resource; if using built-in `Reader`, assign it at that resource only |
| Push/read the inspector image and verify its exact tag/digest | `Container Registry Repository Writer` at the registry scope with an ABAC condition equal to `scrolith-tools/postgres-inspector` |
| Delete images or list the whole registry catalog | None; neither is part of the intended workflow |

Do not grant unconditioned `AcrPush`, unconditioned Repository Writer, Repository Contributor, Catalog Lister, or registry-wide configuration-administrator access to solve a failed check. **Authentication rehearsal remains open:** the owner-identified inspector staging registry is the rehearsal target, and the owner reports the identity and narrow assignments are configured. The direct OAuth flow is covered by local mocked tests only and has not been exercised against that registry. Do not claim the exchange, repository condition, push, or digest read works in ABAC until the staging rehearsal passes. If the narrow Writer condition cannot support the tested Skopeo push/read flow, stop and document the operation that failed; do not broaden permissions.

Changing the ACR mode can interrupt existing consumers: legacy roles cease to authorize repository access after the switch. Inventory each image-pull identity and repository, establish equivalent repository-scoped Reader assignments, and validate every pull/readiness path before removing legacy assignments. Microsoft documents the migration sequence and behavior in its [ACR ABAC guide](https://learn.microsoft.com/en-us/azure/container-registry/container-registry-rbac-abac-repository-permissions).

## Owner actions required before publication

1. Re-query the dedicated production app registration and service principal in the approved tenant and compare them with the owner-provided outputs: client ID `2d9c3f95-74d6-4de9-83ce-c5b20596e3ec` and service-principal object ID `a757f0bb-ee21-47b2-8108-836bae151f84`; do not reuse the KYC candidate app.
2. Re-query the app's federated credential and confirm the exact issuer, audience, and production environment subject match the current GitHub OIDC configuration: `https://token.actions.githubusercontent.com`, `api://AzureADTokenExchange`, and `repo:scrolith-social@343295105/scrolith@1154699949:environment:production`. The owner-provided create response reports these values; recheck them before release.
3. Set the three nonsecret `AZURE_*` values on the GitHub `production` environment only, retaining the required reviewer and `main` restriction. Do not modify same-named repository variables because other workflows consume them.
4. Through separately authorized, reviewed changes, migrate the ACR mode safely and assign the conditioned Repository Writer only to `scrolith-tools/postgres-inspector`. Preserve working pull access until the replacement identities and repository pairs have been tested. Do not assign/delete roles from this PR.
5. Verify that the production identity has only exact-registry `Microsoft.ContainerRegistry/registries/read` access for the ARM preflight and the conditioned Repository Writer described above. Arrange an owner-approved isolated ABAC registry rehearsal for the direct OAuth, push, and manifest-read path; do not use the production registry or an unrelated candidate registry as a substitute.
6. Before publication, independently verify the owner-reported production client ID against the app registration, service principal, and federated credential, then review and merge this source pin. If that verification does not match, do not merge. Do not use the staging client ID for production; keep the publish input false by default.
7. Run a preproduction rehearsal against a verified nonproduction registry with equivalent ABAC mode and conditions. Prove the publisher can push/read only the inspector repository and cannot delete artifacts or write another repository. The previously identified KYC candidate registry is not automatically an approved rehearsal target; verify its ownership and scope first.
8. Only then request protected production approval for a manually dispatched build artifact whose exact source, provenance, unsuppressed scan, and digest have been reviewed.

The claimed subject format follows GitHub's [OIDC immutable-subject documentation](https://docs.github.com/en/actions/reference/security/oidc) and current repository/owner IDs. Azure's [GitHub Actions OIDC setup guidance](https://learn.microsoft.com/en-us/azure/developer/github/connect-from-azure-openid-connect) documents configuring the federated identity and Azure login. These documents explain the format; only inspection of the actual production app's federated credential proves that the identity is configured correctly.

## Inspector scope and database safety

The image is intended to execute only `deploy/postgres/scrolith-production-user-language-preferences-inspect.sql` through `deploy/postgres/run-production-inspector.sh`. The report reads PostgreSQL catalog metadata, the `scrolith_runtime_policy_state` marker, and selected migration-ledger metadata; it does not select application rows. Its database identity receives `CONNECT`, `public` schema `USAGE`, and column-level `SELECT` only for the exact metadata columns defined by the role scripts. It has no application-table access or write, DDL, sequence, or `SECURITY DEFINER` execution privileges.

The target must be reached over the approved private network using `psql-scrolith-prod-sea-2026.postgres.database.azure.com:5432`, database `scrolith`, and TLS `verify-full` against that DNS hostname. A prior network-only preflight established private DNS resolution and TCP reachability; it did not establish database login, grants, or job readiness. Do not use the bootstrap or schema-owning migrator identity for inspection.

Do not create the inspector role, secret, or job, and do not run production SQL, until the separate read-only production preflight and change approvals pass. If marker, migration ledger, ownership, TLS, role state, or ACLs differ from the reviewed assumptions, stop and prepare a separately reviewed database plan.

## Future image release evidence

For an authorized run, retain and review the exact source commit, OCI archive hash, Buildx provenance, full image digest, Trivy version/database timestamp, complete raw scan report, publisher approval, unique tag, ACR-reported digest, raw served manifest, and unsuppressed post-push Trivy report. The published digest must match the scanned artifact at each verification point. Only a full verified ACR digest may be used by the later inspector job template. A tag, scan-only OCI digest, or successful Azure login is not release approval.

## Rollback and stop conditions

- Before publication, any failed identity, tenant, subscription, registry-ID, ACR-mode, artifact-integrity, or scan check means stop; do not authenticate to the registry or push.
- If the approved identity does not match the independently verified app and federation, stop; do not change the source pin or production environment variables, and have the Entra owner resolve the mismatch.
- If an ACR permission-mode migration interrupts a consumer, follow the registry owner's separately reviewed rollback plan. Do not switch modes or change assignments as an ad hoc workflow fix.
- If an image is pushed under a later approved release, do not use it until the ACR digest equals the scanned digest and the pushed-digest scan passes. Preserve the previous verified image and use the approved registry rollback procedure if later deployment validation fails.
- Do not start the inspector job if its image, database identity, TLS/network configuration, secret reference, or template digest differs from the reviewed evidence.

This runbook is not a production release authorization. No Azure or GitHub settings are changed by this proposed workflow hardening.
