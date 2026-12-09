# Backend API production image release

Status: **NO-GO for publication or deployment.** This guide documents the production release workflow and its current gates; it is not release authorization. The workflow is on `main`. This change records owner-provided, independently verified publisher pins only; no image publication or deployment was performed.

## Source and build contract

- The workflow and its small supporting tools live in the root repository on `main`. Application source remains on the separate `backend/main` branch.
- A pull request to `main` runs only the workflow-promotion contract tests and OCI metadata helper tests. The validator job has `contents: read`, disables checkout credential persistence, and does not request cloud identity, use secrets, build an application image, publish, or deploy. The release build job is skipped for pull-request events.
- After this workflow is merged to `main`, a manual `workflow_dispatch` from `main` requires `source_sha`. The value must be exactly 40 lowercase hexadecimal characters. The workflow checks out that exact SHA, verifies `HEAD` equals the selected value, fetches current `origin/backend/main`, and rejects the source unless it is an ancestor of that branch. It records the selected commit and its `geezle` submodule gitlink. For the initially reviewed source `f37f6195b35e0d2083e64b826fd2bffb03114db6`, the gitlink must equal `48d807666e4d59477e931c5452dd6f80a8f9740f`.
- The image build uses `deploy/docker/backend.Dockerfile`, target `runtime`, repository-root context, `linux/amd64`, and `--pull --no-cache`. The workflow contract test reads the Dockerfile and package manifests from the exact selected backend-source checkout, rather than assuming those paths exist on root `main`.
- The runtime Dockerfile pins official Alpine v3.24 APK URLs and SHA-512 checksums, installs with Alpine's trusted signing keys and no mutable package index, and asserts the installed OpenSSL and BusyBox package versions.
- BuildKit produces an OCI archive with provenance and an SBOM. The workflow records the source/submodule SHAs, Dockerfile hash, Buildx metadata, archive/image/config/platform-manifest digests, and CycloneDX SBOM. It refreshes Trivy's database and scans all vulnerability severities without ignore files or suppressions. Build-and-scan evidence is retained for 90 days.

## Manual dispatch and protected stages

GitHub exposes `workflow_dispatch` only after the workflow exists on the default branch. Dispatch must originate from `refs/heads/main`; a manual dispatch selects only a full commit SHA already merged into `backend/main`, verified against the freshly fetched branch at execution time. The workflow does not accept a branch name, abbreviated SHA, or arbitrary commit outside that branch history.

Both `publish_to_production_acr` and `deploy_to_production_api` default to `false`. Publication and deployment are separate jobs, each bound to the protected `production` GitHub environment. The deploy stage depends on successful build, scan, publication, and post-push scan. Existing environment reviewers and branch restrictions must remain enabled. A skipped or failed gate is not a pass.

## Production target and rollback

The workflow is pinned to registry `scrolithprodsea2026.azurecr.io`, repository `scrolith-backend-runtime`, and API app `ca-scrolith-api-sea-prod` in resource group `rg-scrolith-sea-prod`, subscription `d256e51d-950a-4141-9209-462302844a14`. It independently checks the expected tenant, subscription, registry/app resource IDs, authenticated principal, role assignment, repository condition, app revision mode, ingress, current image, readiness, and traffic before acting.

A previous read-only inventory reported the API app as healthy in single-revision mode with external ingress and 100% traffic to its latest revision. That inventory is a dated snapshot, not a release-time assertion. Before any authorized deployment, the workflow must freshly capture the ready revision and immutable image digest. It updates only the image reference, then verifies the new revision, readiness, and unchanged traffic contract. It does not set environment variables, ingress, scaling, traffic weights, database, Redis, or AI settings.

Rollback is a separately authorized image-only update to the immutable prior image captured by the release run. Retain the prior image and pre-deployment evidence; verify the rollback revision becomes ready and the expected traffic state is restored. Do not roll back to an image whose compatibility with the current schema has not been established.

## Publisher verification and deployment gates

The owner supplied independent verification that the dedicated publisher identity and its repository-conditioned Writer assignment are provisioned. The workflow source now records these exact pins:

| Pin | Verified value |
|---|---|
| `EXPECTED_API_PUBLISHER_CLIENT_ID` | `18aac7ff-1d9d-438a-bb3d-69f65309b7c7` |
| `EXPECTED_API_PUBLISHER_OBJECT_ID` | `e4a91cc1-ef8e-4e8f-8872-362bd2b032a6` |
| `EXPECTED_API_WRITER_CONDITION_SHA256` | `6f7d627348c6a615cf00184d1ca5c6373bcaa3889baf99bad21e2e4f917973ce` |

The verified grant is `Container Registry Repository Writer`, condition version `2.0`, at the exact production ACR resource scope, with the condition restricted to repository `scrolith-backend-runtime`. The hash is SHA-256 over the exact condition string returned by Azure, including its trailing line feed and with no normalization. These facts are recorded from owner-provided verification; this source change did not query Azure or modify the identity or assignment. The release workflow rechecks the authenticated principal, exact registry resource ID and ABAC mode, role assignment scope/role/condition, and raw condition hash before registry authentication.

The publisher also requires exact-registry control-plane read access for its ACR metadata preflight. The workflow checks for the required Reader assignment at runtime; its presence was not included in the supplied Writer-grant evidence. The protected production environment's nonsecret `PRODUCTION_API_PUBLISHER_CLIENT_ID` must match the pinned client ID. This change does not inspect or change GitHub environment settings. Tenant and subscription remain source-pinned, and repository-wide Azure variables are not used as fallbacks.

All three API deployer pins remain `UNVERIFIED`:

- `EXPECTED_API_DEPLOYER_CLIENT_ID`
- `EXPECTED_API_DEPLOYER_OBJECT_ID`
- `EXPECTED_API_DEPLOYER_ROLE_DEFINITION_ID`

The deployment job therefore remains blocked before Azure login. Do not substitute the inspector, KYC, or Scrolitha Core identity. API image deployment remains a manually authorized operator action under a separately approved procedure until a constrained deployment broker is designed, tested, and independently reviewed. Azure RBAC does not currently provide a property-level image-only permission; do not activate a direct GitHub `containerApps/write` grant as a substitute.

See [Production API release identities](PRODUCTION_API_RELEASE_IDENTITIES.md) for the recorded publisher identity and permission evidence. This change creates no deployer identity, federated credential, custom role, or API-app role assignment; the three deployer pins remain `UNVERIFIED`.

## Release evidence and owner actions

### Legacy source-deployment preflight

The separate `CI — Inject Secrets and Deploy` workflow is currently **fail-closed** for production backend deployment. The root `main` source does not contain `geezle-backend/package.json` or `geezle-backend/package-lock.json`, while the legacy deploy step would `rsync` that directory and run `npm ci --omit=dev`. No production backend source SHA has been approved for that workflow. Its manual `backend-release-preflight` therefore pins `EXPECTED_BACKEND_RELEASE_SHA` as `UNVERIFIED` and fails before the protected deploy job can receive deployment secrets or start SSH/rsync. The deploy job also requires the preflight result to be successful.

Do not replace the `UNVERIFIED` value by hand or dispatch with production deployment enabled. Re-enable this path only through a reviewed source change that identifies the exact backend source present in `main`, includes its manifest and lockfile, verifies nonempty start/test scripts, and is covered by a dedicated exact-source backend validation with disposable PostgreSQL/Redis, successful tests/build, and dependency audit evidence. Until that work is reviewed and merged, this legacy workflow is not an approved backend release path. This guard does not change or replace the separate `backend/main` container-image release workflow.

The scan-only run for source `530d4cfe33e50e3f77f18221bd0c3e313b03bb31` produced OCI digest `sha256:309eec160fc4135f63d0762c82242d2c55582a8fdc50b17a4597575c1aaa1dac`, but its publication job was skipped. **That digest is not published to ACR and is not a deployable production image reference.** A release must build and scan the selected exact backend source again through the promoted workflow.

Before requesting publication, confirm the protected production environment's publisher client ID matches the source pin, confirm the environment approval remains active, and let the workflow revalidate the exact-registry Reader, ABAC mode, and repository-conditioned Writer assignment. The source pins reflect the owner-reported verified publisher identity and Writer grant; this PR does not change Azure or GitHub settings. API deployment remains manual while the deployer pins are unverified; do not configure deployer variables or pins as part of this change. Preserve protected environment approvals throughout.

No Azure or GitHub settings, identities, role assignments, secrets, variables, registry content, Container App settings, database, traffic, or AI flags were changed while preparing this source update. No production image was published and no deployment occurred.
