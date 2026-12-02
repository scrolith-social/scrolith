# Backend API production image release

Status: **NO-GO for publication or deployment.** This guide documents the promoted release workflow and its current gates; it is not release authorization. The workflow promotion is proposed in a draft PR to the repository's default `main` branch. No image publication or deployment was performed for that change.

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

## Identity and permission gates — unresolved

The six expected identity pins in the workflow intentionally remain `UNVERIFIED`:

- `EXPECTED_API_PUBLISHER_CLIENT_ID`
- `EXPECTED_API_PUBLISHER_OBJECT_ID`
- `EXPECTED_API_WRITER_CONDITION_SHA256`
- `EXPECTED_API_DEPLOYER_CLIENT_ID`
- `EXPECTED_API_DEPLOYER_OBJECT_ID`
- `EXPECTED_API_DEPLOYER_ROLE_DEFINITION_ID`

The dedicated publisher identity, protected-environment publisher client ID, and exact role assignments have not been verified. After independent verification, the protected production environment may receive the nonsecret `PRODUCTION_API_PUBLISHER_CLIENT_ID`. Tenant and subscription remain source-pinned. Repository-wide Azure variables are not used as fallbacks.

The workflow must fail before Azure login while a required identity pin is `UNVERIFIED` or a protected-environment client ID does not match its independently reviewed pin. Do not substitute the inspector, KYC, or Scrolitha Core identity.

The publisher requires exact-registry control-plane read access for its preflight and one repository-conditioned `Container Registry Repository Writer` assignment scoped to `scrolith-backend-runtime`. The registry must use `AbacRepositoryPermissions`; the workflow validates the exact registry resource ID, assignment principal/scope/role/condition and condition hash before registry authentication. No unconditioned registry Writer/AcrPush, Contributor, delete, or Catalog Lister permission is accepted. Existing pull identities and assignments must be preserved unless a separately verified migration authorizes a change.

The publisher-only identity proposal is documented in [Production API release identities](PRODUCTION_API_RELEASE_IDENTITIES.md). This proposal creates no deployer identity, federated credential, custom role, or API-app role assignment. All three deployer pins remain `UNVERIFIED`, so the automated deployment job fails before Azure login. API image deployment remains a manually authorized operator action under a separately approved procedure until a constrained deployment broker is designed, tested, and independently reviewed. Azure RBAC does not currently provide a property-level image-only permission; do not activate a direct GitHub `containerApps/write` grant as a substitute.

## Release evidence and owner actions

The scan-only run for source `530d4cfe33e50e3f77f18221bd0c3e313b03bb31` produced OCI digest `sha256:309eec160fc4135f63d0762c82242d2c55582a8fdc50b17a4597575c1aaa1dac`, but its publication job was skipped. **That digest is not published to ACR and is not a deployable production image reference.** A release must build and scan the selected exact backend source again through the promoted workflow.

Before requesting publication, the owner must independently verify and approve the dedicated production publisher identity and federated credential, configure the production environment's publisher client ID, migrate the registry to the required ABAC permission mode through its reviewed change process, and establish only the exact-registry read plus repository-conditioned Writer grant. API deployment remains manual until the constrained broker is reviewed; do not configure deployer variables or pins as part of the publisher proposal. Preserve protected environment approvals throughout.

No Azure or GitHub settings, identities, role assignments, secrets, variables, registry content, Container App settings, database, traffic, or AI flags were changed while preparing this workflow promotion. No production image was published and no deployment occurred.
