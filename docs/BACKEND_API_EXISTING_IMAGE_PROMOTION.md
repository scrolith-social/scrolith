# Promote the already-published production API image

**Status: proposal; production use is blocked until all gates below pass.** `.github/workflows/backend-api-existing-image-promotion.yml` is separate from the build/publish workflow and does not build or publish an image.

## Fixed image and evidence identities

| Item | Identity |
|---|---|
| Existing ACR image | `scrolithprodsea2026.azurecr.io/scrolith-backend-runtime@sha256:53fd94a7d55dec31e9e23d2a5ba8f6981d854750db70a9e4bf1aba5f1dd7fb63` |
| Source | `ab145b9bdf6902f8d1b19d7d5f06843ab580d355` |
| Frontend gitlink | `97a00403fc2c95ca560731fa1bd8038b704ca391` |
| linux/amd64 platform manifest | `sha256:40942e39ea4e7d9605549728c1bc1b488a327c3a2ac995b09948fa40eb2d3d0b` |
| Original successful run | `49266663948`, attempt `1`, control workflow revision `d8c6a4b050a86eda3724fe036630d31168054481` |
| Build artifact | ID `16740618420`, ZIP SHA-256 `96320ffe6dee8e84f54c53e199b4c71e7a73163cec5c912eeaddd9b03f76b8cd` |
| Publication evidence | ID `16743018394`, ZIP SHA-256 `c52d6379da54dc8bc920257c94bf4a2125e007132131edf95b6828fd9c9c8eba` |
| Reported artifact expiry | 2027-03-14; workflow rechecks IDs, digest, and expiry |

The prior scan records zero findings from a Trivy vulnerability-only scan; it does not establish secret-scan or misconfiguration-scan coverage. The CycloneDX SBOM is structurally validated and reports 637 components with a Trivy generator marker, but the package inventory has not been manually reviewed. The proposed promotion workflow scans the exact registry-pulled image again for vulnerabilities only, with all severities and no suppressions.

## Workflow sequence

1. A human dispatches from protected `main`, entering the full source SHA, image digest, and SHA-256 of the separately reviewed read-only database preflight report. These are confirmation inputs; registry, repository, app, subscription, and digest are fixed in source.
2. The `production` environment reviewer authorizes the job. A fixed concurrency group serializes workflow promotions.
3. Before Azure login, the job verifies source ancestry and frontend gitlink; queries GitHub to verify the original run, attempt, source, exact artifact IDs/digests/expiry; downloads those immutable artifacts; and verifies the image identity, provenance, OCI archive/checksum, SBOM structure, and original scan evidence. It checks the DB report hash against the protected environment variable; it neither reads the report nor connects to PostgreSQL.
4. Azure login is blocked while deployer pins are `UNVERIFIED`, the protected client ID is missing/mismatched, or the DB preflight hash is missing/mismatched.
5. After separately reviewed identity provisioning and pinning, OIDC verifies tenant, subscription, and service-principal token claims. The job uses the repository's direct ACR OAuth helper, verifies the registry-served index digest, pulls only that digest without changing manifest digests, and validates the resulting archive.
6. Checksum-pinned Trivy refreshes its database and scans the pulled linux/amd64 image with `vuln`, all severities, and no suppressions. Scanner errors, missing reports, findings, or digest mismatch block the update.
7. The job snapshots app identity, environment, ingress, traffic, ready revision, and rollback digest. It requires a healthy ready revision, 100% latest-revision traffic, and successful `/api/health` and `/api/readyz`. Current reports show the app/environment unhealthy or suspended; obtain a fresh status and stop if `ManagedClusterSuspended`, `Failed`, or no healthy rollback revision remains.
8. The only update command changes the API image digest. The workflow verifies the new revision and health; on failure it attempts to restore the captured image and leaves the release run failed.
9. It removes temporary ACR credentials and retains promotion/rollback evidence for 90 days. Credential files are excluded from artifacts.

## Identity proposal and residual authority

`infra/production-api-deployer.bicep` and its resource-group module `infra/production-api-deployer-resource-group.bicep` are proposals and have not been applied. The subscription-scoped parent defines the custom role and invokes the module at the allowlisted existing production resource group, where the module proposes the identity, federated credential, and exact-resource assignments. They are pinned to the existing API and ACR; neither template creates or modifies those resources. Require successful Bicep compilation, a reviewed what-if, and later read-only identity/role verification. Applying them requires an authorized Azure operator with the necessary identity, federated-credential, role-definition, role-assignment, and deployment operations. These provisioning rights are not part of the GitHub deployer and must not be granted to it; an authorized IAM administrator should review the exact operator scope and use just-in-time access if available.

The proposed dedicated UAMI/FIC uses issuer `https://token.actions.githubusercontent.com`, audience `api://AzureADTokenExchange`, subject `repo:scrolith-social@343295105/scrolith@1154699949:environment:production`. Client ID, service-principal object ID, and role definition ID are not verified; three workflow pins remain `UNVERIFIED`. Do not reuse publisher, KYC, inspector, Scrolitha Core, or API runtime identities.

The custom role grants app `read` and `write` at the exact API app scope, without delete or role-assignment actions. Azure has no image-property-only write action, so the role can modify other properties of that app. The owner-approved workflow constrains normal use to an image-only command but cannot prevent misuse if the protected workflow or identity is compromised. ACR access is `Container Registry Repository Reader` conditioned to `scrolith-backend-runtime` at the exact ACR scope; no registry write/catalog-list access is proposed.

The proposed provisioner operation families are resource deployment read/write; managed identity read/write at the existing production resource group; federated credential read/write on that one identity; custom role definition read/write at the subscription (the definition is assignable at subscription scope); role assignment read/write only at the exact API and ACR scopes; and read access to the pinned resource group, app, and registry. Confirm the exact effective operations and assignment scopes in a reviewed what-if and with the Azure administrator before applying; this proposal has not verified operator eligibility or current effective permissions.

The existing GitHub `production` environment must retain its reviewer and `main` restriction. After identities are provisioned and verified, it needs the nonsecret `PRODUCTION_API_DEPLOYER_CLIENT_ID` and `PRODUCTION_API_DB_PREFLIGHT_SHA256`. No repository-level fallback is allowed. The DB hash must identify a reviewed read-only report stored through the owner-approved evidence process.

## Database preflight and hard stop

Use an approved catalog-capable identity and private runner with TLS hostname verification to inspect the live database read-only. The existing migrator job applies Prisma migrations and is not an arbitrary SQL runner. Do not run the guarded grant apply, rollback, finalizer, migrations, or SQL from this workflow. If the approved inspection path is unavailable or the preflight indicates missing required grants, stop; obtain a separate reviewed database change before deployment.

## Operator gate and rollback

Before dispatch, verify source PR/reviews/checks, exact identity and role scopes, protected environment policy, DB preflight report, ACR digest availability, ACA environment health, current API readiness, and rollback image. Then dispatch the manual workflow on `main` with:

```text
source_sha = ab145b9bdf6902f8d1b19d7d5f06843ab580d355
image_digest = sha256:53fd94a7d55dec31e9e23d2a5ba8f6981d854750db70a9e4bf1aba5f1dd7fb63
database_preflight_sha256 = <64-character SHA-256 of the separately approved read-only report>
```

Do not dispatch if any gate is absent. The workflow captures the prior ready revision and immutable image, then verifies health after update. If rollback cannot be verified, follow incident response and do not retry. Serialization covers this workflow only, not out-of-band operators.

No command from this proposal has changed Azure, GitHub settings, production app state, database, image, traffic, or AI flags. No production deployment has occurred.
