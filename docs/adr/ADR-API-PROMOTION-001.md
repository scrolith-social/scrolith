# ADR-API-PROMOTION-001 — Production API image promotion

**Revision:** 3 (owner-authorized implementation amendment)

**Status:** APPROVED WITH CONDITIONS

**Decision date:** 2026-12-17

**Decision owner:** Ibrahim Muhammed Jibrin, Project Owner, Service Owner, and Register Custodian

**Supersedes:** Revision 2 only for the production API promotion mechanism

**Original Revision 2 SHA-256:** `9fe3920dbf891e27e5e74d2c1288d26ec27767d4057a174d3c5c3ebaad48525c`

Revision 2's original-byte checksum is reproduced from the previously verified project handoff. This is a new owner decision record, not a byte-for-byte replacement. It enters the official `docs/adr/` register when its reviewed PR is merged to protected `main`.

## Context and decision

Scrolith has already published an immutable backend API image. The bounded release can promote that image without rebuilding it or adding a broker service. Select **Option B: a separate, manually dispatched GitHub Actions promotion workflow** authenticated with Azure OIDC, protected by the existing `production` GitHub environment, and serialized so concurrent workflow promotions cannot operate simultaneously. Defer broker PRs #250, #251, #253, and #254; preserve their history and do not make them prerequisites for this release.

Promote only this image by immutable OCI index digest:

`scrolithprodsea2026.azurecr.io/scrolith-backend-runtime@sha256:53fd94a7d55dec31e9e23d2a5ba8f6981d854750db70a9e4bf1aba5f1dd7fb63`

The publication evidence identifies source `ab145b9bdf6902f8d1b19d7d5f06843ab580d355`, frontend gitlink `97a00403fc2c95ca560731fa1bd8038b704ca391`, publication run `49266663948` attempt 1, and linux/amd64 manifest `sha256:40942e39ea4e7d9605549728c1bc1b488a327c3a2ac995b09948fa40eb2d3d0b`. The proposed workflow validates retained evidence, confirms ACR serves the exact digest, pulls and freshly scans that digest, checks current API health and rollback identity, then updates only the API image reference.

## Identity and permissions

Use a dedicated user-assigned managed identity with a GitHub federated credential restricted to this repository's `production` environment. Expected issuer and audience are `https://token.actions.githubusercontent.com` and `api://AzureADTokenExchange`; the subject is `repo:scrolith-social@343295105/scrolith@1154699949:environment:production`. Recheck live repository OIDC settings and environment rules before provisioning.

The proposed identity template grants:

- `Microsoft.App/containerApps/read` and `Microsoft.App/containerApps/write` only at `ca-scrolith-api-sea-prod`.
- `Container Registry Repository Reader`, conditioned to `scrolith-backend-runtime`, at the exact production ACR scope.
- No delete, role-assignment, database, registry-write, catalog-list, or other-app permission.

Azure provides no field-level action that restricts `containerApps/write` to the image property. The exact-app role can modify other properties of that app. The owner-authorized design accepts this residual risk for the bounded release; protected `main`, the production environment approval, fixed image/resource identifiers, workflow checks, serialized runs, and image-only CLI use constrain normal execution but do not create a field-level Azure guarantee.

## Conditions before production dispatch

1. This workflow/template and focused tests are merged to protected `main`; exact-head checks and any enforced reviews pass.
2. The dedicated identity, FIC, exact-app role assignment, and repository-conditioned ACR Reader assignment are provisioned only after a reviewed what-if. Read-only verification must establish client ID, object ID, role definition ID, FIC claims, assignment scope, role, and ABAC condition. Only then may a separate reviewed change replace `UNVERIFIED` pins and configure `PRODUCTION_API_DEPLOYER_CLIENT_ID` in the protected environment.
3. The existing `production` environment still requires its designated reviewer and limits deployments to `main`; verify its live configuration before dispatch.
4. A safe, read-only production database preflight is completed through an approved catalog-capable runner with TLS hostname verification. Its report is reviewed and stored through the approved evidence process. Configure `PRODUCTION_API_DB_PREFLIGHT_SHA256` to its full SHA-256. The workflow checks only that hash; it executes no SQL. If the approved inspection role or runner is unavailable, stop.
5. Release-time checks confirm source/artifact identity, ACR digest availability, a fresh all-severity unsuppressed vulnerability-only scan without findings, and a healthy API revision with immutable rollback image, public ingress, and successful `/api/health` and `/api/readyz`.
6. The promotion is explicitly dispatched from `main` and receives the existing protected environment approval. The workflow changes only the image reference and attempts to restore the captured image if the new revision fails its health checks.

The old scan was vulnerability-only; it does not establish secret or misconfiguration scan coverage. The retained CycloneDX SBOM has a 637-component inventory and a Trivy generator marker; the component inventory has not been manually reviewed. The promotion workflow structurally validates it and performs a fresh vulnerability-only scan. It does not claim secret or misconfiguration scanning.

## Consequences and boundaries

This path avoids broker infrastructure and uses the previously published image. GitHub protected `main`, the environment reviewer, OIDC trust, and the workflow become part of the production control plane. Compromise of those controls could exercise app-level write authority. An Azure budget alert is not a spending cap; this design adds no persistent Azure compute, though workflow and registry/network usage can incur ordinary charges.

No broker is technically necessary for this bounded image promotion. Reconsider one if future policy requires stronger field-level authorization. Candidate KYC, Scrolitha AI, database migrations, traffic changes, and provider activation are outside this decision.

The Project Owner authorized this architecture and release scope on 2026-12-17. This record does not claim an independent security-owner approval, an external register receipt, Azure provisioning, production preflight, image publication, or deployment. Register filing becomes effective only when this reviewed change is merged.
