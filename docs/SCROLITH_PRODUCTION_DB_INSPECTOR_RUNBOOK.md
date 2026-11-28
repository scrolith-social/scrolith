# Scrolith production database inspector release

**Status as of 2026-11-29: NO-GO for publication or production execution.** This runbook records prerequisites and a review path. It does not authorize an Azure change, image publication, production SQL, or a Container Apps job.

## Verified repository and workflow state

- The current repository default branch is `main`.
- `.github/workflows/production-inspector-release.yml` runs only by manual dispatch. `publish_to_production_acr` defaults to `false`; publication also requires the `main` ref and the protected `production` environment.
- The `production` GitHub environment currently has required-reviewer and branch-policy protections. The branch policy is restricted to `main`. Do not relax or replace those protections.
- GitHub OIDC customization currently reports default claims enabled, immutable subject enabled, and no custom claim-key list. With the current repository and owner numeric IDs, the expected immutable subject is `repo:scrolith-social@343295105/scrolith@1154699949:environment:production`. The issuer and audience expected for Azure are `https://token.actions.githubusercontent.com` and `api://AzureADTokenExchange`. This subject is derived from the current GitHub configuration and GitHub's immutable-subject format; the Azure application and its federated credential have **not** been verified. The owner must compare the exact issuer, audience, and subject against the production app's federated credential before any release.
- The publisher guard pins the approved production tenant, subscription, registry resource ID, and required ACR permission mode in reviewed source. The dedicated production publisher client ID is intentionally `UNVERIFIED`; until a separate reviewed change pins the verified app client ID, the pre-login guard rejects publication before `azure/login` runs.
- The workflow's expected Azure CLI account fields are `id`, `tenantId`, and `user.type`/`user.name`. Azure CLI constructs `user.name` from the username passed to service-principal login and sets `user.type` to `servicePrincipal`; for this OIDC login, `user.name` is checked against the independently source-pinned client ID. The guard also checks the exact ACR ARM `id` and `roleAssignmentMode`. See the [Azure CLI account-profile implementation](https://github.com/Azure/azure-cli/blob/dev/src/azure-cli-core/azure/cli/core/_profile.py) and [Azure CLI account command reference](https://learn.microsoft.com/en-us/cli/azure/account).

The workflow uses the names `AZURE_CLIENT_ID`, `AZURE_TENANT_ID`, and `AZURE_SUBSCRIPTION_ID` from the `production` environment. These are nonsecret identifiers. The repository currently has repository-level variables with the same names, and they are also consumed by:

- `.github/workflows/kyc-candidate-frontend-image.yml`
- `.github/workflows/g1-staging-provenance.yml`
- `.github/workflows/g1-staging-frontend-provenance.yml`

An earlier owner audit reported that the repository-level tenant/subscription identifiers point to a different Azure target and the client ID is unresolved. Do not delete, rename, or change these repository-level variables as part of this release. The production environment must have its own verified values for all three names. Environment-level values take precedence for jobs attached to that environment; the workflow's independent tenant/subscription pins and unverified-client sentinel ensure wrong fallback values fail before Azure login. Keep these environment values nonsecret and do not put their values in logs or documentation.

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

The production publisher app, service principal, and federated credential are not verified. Do not use the KYC candidate identity or the unresolved repository-level client ID. The publisher client ID must be verified by the owner in the production tenant, independently compared with its service principal and federated credential, and then pinned in a reviewed source change. The production environment's `AZURE_CLIENT_ID` must match that pin; the tenant and subscription must match both the pins above and the environment values.

## Current publication evidence and ACR blocker

The reported build-and-scan run for source commit `530d4cfe33e50e3f77f18221bd0c3e313b03bb31` produced digest `sha256:309eec160fc4135f63d0762c82242d2c55582a8fdc50b17a4597575c1aaa1dac`. The run's publisher job was skipped. **That digest is an OCI artifact from the scan-only run, not an image published to production ACR.** Do not use it as an ACR digest or as proof that the target repository exists.

The previously reported production registry inventory was Premium, with admin-user authentication disabled, `LegacyRegistryPermissions`, no `scrolith-tools/postgres-inspector` repository, and no writer assignment for a dedicated publisher identity. Treat that inventory as a pre-change snapshot and recheck it through the approved read-only owner path before any future release. No ACR mode, role, registry, identity, environment variable, or Azure resource is changed by this workflow PR.

## Workflow fail-closed behavior

1. The build-and-scan job receives no Azure credentials or OIDC token permission. It checks out the requested full source SHA, confirms ancestry on `backend/main`, builds and retains the OCI artifact, refreshes Trivy data, and scans without suppressions. A nonzero scan result blocks the publisher job.
2. Publication is opt-in, manually dispatched from `main`, and waits for the existing protected `production` environment approval.
3. Before Azure login, `scripts/production-inspector-release-guard.mjs pre-login` validates the environment-provided client, tenant, and subscription identifiers against source-controlled expected values. Currently the expected client ID is the non-UUID sentinel `UNVERIFIED`, so this step intentionally fails before `azure/login` for every supplied client ID.
4. After a separately reviewed client-ID pin is installed, Azure login uses the protected environment values. Before registry authentication, the workflow captures only the needed fields from `az account show` and `az acr show` into mode-restricted temporary files. The guard requires the exact tenant, subscription, service-principal type and client ID, exact registry ARM resource ID, and `AbacRepositoryPermissions`. The temporary files are removed after the check and their contents are not printed or uploaded.
5. Only after those checks does the existing Skopeo authentication/push path run. Any guard failure exits the publisher job before registry authentication and push.

The mode gate is intentional: Microsoft documents that legacy `AcrPull`, `AcrPush`, and `AcrDelete` roles are not honored in ABAC mode, and an ABAC-enabled Writer assignment without a condition grants registry-wide access. Repository Writer supports repository conditions and does not grant delete; Catalog Lister is not required for a workflow addressing one known repository. See Microsoft's [ACR ABAC repository-permissions guidance](https://learn.microsoft.com/en-us/azure/container-registry/container-registry-rbac-abac-repository-permissions) and [ACR role overview](https://learn.microsoft.com/en-us/azure/container-registry/container-registry-rbac-built-in-roles-overview).

Before a future publisher run, the registry owner must complete a separately reviewed ACR migration and confirm the dedicated identity has only:

| Need | Proposed scope |
|---|---|
| Read the registry's ARM resource ID and role-assignment mode for the workflow preflight | Read-only control-plane access at this registry only, such as `Reader` scoped to the exact registry resource ID |
| Push/read the inspector image and verify its exact tag/digest | `Container Registry Repository Writer` at the registry scope with an ABAC condition equal to `scrolith-tools/postgres-inspector` |
| Delete images or list the whole registry catalog | None; neither is part of the intended workflow |

Do not grant unconditioned `AcrPush`, unconditioned Repository Writer, Repository Contributor, Catalog Lister, or registry-wide configuration-administrator access to solve a failed check. **Additional authentication-path blocker:** the current workflow invokes `az acr login --expose-token`. Microsoft's ACR role overview describes a registry-wide `Container Registry Contributor and Data Access Configuration Administrator` role for Azure CLI registry login/control-plane operations. That role is broader than this least-privilege proposal. Before enabling the publisher, validate whether the exact `--expose-token` flow works with the proposed control-plane read plus repository-scoped Writer. If it requires the broad role, do not grant that role; revise and review the authentication implementation or stop for an explicit security decision. The publish step has not been dispatched to test this.

Changing the ACR mode can interrupt existing consumers: legacy roles cease to authorize repository access after the switch. Inventory each image-pull identity and repository, establish equivalent repository-scoped Reader assignments, and validate every pull/readiness path before removing legacy assignments. Microsoft documents the migration sequence and behavior in its [ACR ABAC guide](https://learn.microsoft.com/en-us/azure/container-registry/container-registry-rbac-abac-repository-permissions).

## Owner actions required before publication

1. Verify the dedicated production app registration and service principal in the approved tenant. Record client ID, service-principal object ID, tenant, and ownership in the change record without putting credentials there. Do not reuse the KYC candidate app.
2. Verify its federated credential has the exact issuer, audience, and production environment subject from the current GitHub OIDC configuration. Recheck the GitHub subject settings immediately before setup; do not assume a remembered claim is current.
3. Set the three nonsecret `AZURE_*` values on the GitHub `production` environment only, retaining the required reviewer and `main` restriction. Do not modify same-named repository variables because other workflows consume them.
4. Through separately authorized, reviewed changes, migrate the ACR mode safely and assign the conditioned Repository Writer only to `scrolith-tools/postgres-inspector`. Preserve working pull access until the replacement identities and repository pairs have been tested. Do not assign/delete roles from this PR.
5. Establish a least-privilege way for the workflow to read the ACR ARM identity/mode and authenticate to the registry. Confirm the `az acr login --expose-token` role requirement noted above without granting broad configuration administration.
6. After the dedicated client ID and OIDC trust are independently verified, update the source-pinned client-ID sentinel through a separate reviewed commit. Confirm the workflow contract tests still pass. Keep the publish input false by default.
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
- If the approved identity is wrong, leave the client pin at `UNVERIFIED`, do not change production variables, and ask the Entra owner to verify the dedicated app and federation.
- If an ACR permission-mode migration interrupts a consumer, follow the registry owner's separately reviewed rollback plan. Do not switch modes or change assignments as an ad hoc workflow fix.
- If an image is pushed under a later approved release, do not use it until the ACR digest equals the scanned digest and the pushed-digest scan passes. Preserve the previous verified image and use the approved registry rollback procedure if later deployment validation fails.
- Do not start the inspector job if its image, database identity, TLS/network configuration, secret reference, or template digest differs from the reviewed evidence.

This runbook is not a production release authorization. No Azure or GitHub settings are changed by this proposed workflow hardening.
