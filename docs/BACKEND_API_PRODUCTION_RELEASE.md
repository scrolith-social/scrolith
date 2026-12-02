# Backend API production image release

Status: **NO-GO for publication and deployment** until the identity, ACR grant, dispatch-promotion, scan, and deployment gates below are closed. This runbook describes the reviewed workflow in `.github/workflows/backend-api-production-release.yml`; it does not authorize a release.

## Source and build contract

- Target branch: `backend/main`.
- Initial reviewed application source: `f37f6195b35e0d2083e64b826fd2bffb03114db6`.
- The initial source tree pins the `geezle` submodule to `48d807666e4d59477e931c5452dd6f80a8f9740f`. The workflow records the gitlink from every selected source; for this initial SHA it asserts that exact pin.
- Build: `deploy/docker/backend.Dockerfile`, target `runtime`, repository-root context, `linux/amd64`, `--pull --no-cache`. Pull request validation checks out and builds the exact PR head commit after confirming the PR targets `backend/main`; that build job has `contents: read` only and no publishing or cloud identity. A manual release accepts a full commit SHA and verifies it is an ancestor of the freshly fetched `origin/backend/main` before build, publication, or deployment can proceed.
- The Alpine v3.24 runtime packages are downloaded from version-specific official APK URLs, checked against pinned SHA-512 digests, then installed through `apk` with the base image's trusted Alpine signing keys and no mutable package index. The build asserts the installed fixed OpenSSL and BusyBox package versions.
- BuildKit emits an OCI archive with provenance and an SBOM attestation. The workflow records source and submodule SHAs, the Dockerfile hash, Buildx metadata, archive hash, image/config/platform-manifest digests, and a CycloneDX SBOM. It refreshes Trivy’s database, saves the raw JSON report and summary, scans every vulnerability severity without ignore files/config suppressions, and retains evidence for 90 days.
- PR validation has `contents: read` only. It does not receive deployment secrets, request GitHub OIDC, publish, or deploy.

## Manual dispatch and protected environments

The repository default branch is `main`. GitHub requires a `workflow_dispatch` workflow to exist on the default branch before it can be manually triggered. The existing `production` environment is restricted to `main` and requires `webskilldesign` review. The workflow therefore accepts manual dispatch only from `main`, but validates that the selected application source commit is on `backend/main`.

This PR targets `backend/main`; merging it there alone does **not** make the manual trigger available. Before a release, a separately reviewed promotion must put this workflow on default `main`. No such promotion is included here. Do not change the environment policy to admit an unprotected feature branch.

Manual inputs default to `publish_to_production_acr=false` and `deploy_to_production_api=false`. Publishing and deployment are separate jobs; both require approval in the protected `production` environment. The deploy job also depends on successful publication and post-push scanning.

## Verified production state and rollback reference

Read-only inspection on 2026-12-02 found the API app `ca-scrolith-api-sea-prod` in `rg-scrolith-sea-prod`, subscription `d256e51d-950a-4141-9209-462302844a14`, tenant `3d2dc6a0-4ad4-4fa4-8c11-7a26b6bc99e5`. The app was `Succeeded`, single-revision mode, externally reachable, 1 CPU / 2 GiB, one replica, and routing 100% to latest revision `ca-scrolith-api-sea-prod--0000002`.

The observed rollback image was:

`scrolithprodsea2026.azurecr.io/scrolith-backend-runtime@sha256:781d99aba5237c4c7f71b18048387f9f7815ed550b5cc6a657b9f462348b11cd`

The deployment job re-reads and records the current ready revision and digest before each update. It refuses to proceed unless the target resource ID, single revision mode, external ingress, API container, immutable current image, and 100%-to-latest traffic match the reviewed contract. It invokes `az containerapp update` with only `--image` and does not pass environment, ingress, scaling, traffic, database, Redis, or AI configuration. It verifies the ready revision, requested digest, and traffic contract afterward. Historical values above are a snapshot, not a substitute for the workflow’s fresh pre-deployment check.

Rollback is a separately authorized image-only update to the captured prior digest, for example:

```text
az containerapp update --name ca-scrolith-api-sea-prod --resource-group rg-scrolith-sea-prod --subscription d256e51d-950a-4141-9209-462302844a14 --image <captured-prior-image-reference>
```

Keep the pre-deployment evidence artifact and old ACR image. Confirm the rollback revision becomes ready and traffic remains at the expected state. This PR does not execute rollback or deployment.

## Identity and permission gates — unresolved

The publisher identity and its API repository grant are **not verified**. Current ACR metadata confirms `AbacRepositoryPermissions`; the only repository-scoped `Container Registry Repository Writer` assignment found is conditioned for `scrolith-tools/postgres-inspector`. No Writer assignment for `scrolith-backend-runtime` was found. The API workflow does not reuse the inspector, KYC, or Scrolitha Core identity. The protected production environment currently does not have the dedicated `PRODUCTION_API_PUBLISHER_CLIENT_ID` or `PRODUCTION_API_DEPLOYER_CLIENT_ID` variables required by this workflow; these are owner setup prerequisites and must be independently verified before source pins are changed.

The publisher and deployer client/object ID pins in the workflow are `UNVERIFIED`. The workflow fails before Azure login while those pins remain unresolved or the protected environment client ID does not match the reviewed pin. After an owner independently identifies and approves a dedicated publisher, a separately reviewed source update must pin its client ID, service-principal object ID, and exact Writer-condition SHA-256. The protected `production` environment must contain `PRODUCTION_API_PUBLISHER_CLIENT_ID`; tenant and subscription are source-pinned, not read from repository-level fallbacks.

The publisher must have exact-registry control-plane read access for the ACR/mode/role-assignment preflight and exactly one `Container Registry Repository Writer` assignment at the production registry, with ABAC condition version 2.0 matching only `scrolith-backend-runtime`. No unconditioned Writer, `AcrPush`, Contributor, delete role, or catalog-list role is accepted. The workflow verifies the registry resource ID, ABAC mode, authenticated tenant/subscription/principal, assignment scope, role, condition hash, and repository name before obtaining the ACR token or pushing.

The deployment identity is also unverified. Before enabling that stage, the owner must provide a dedicated `PRODUCTION_API_DEPLOYER_CLIENT_ID`, pin its object/client IDs and a custom role-definition ID scoped to the exact API Container App, and independently confirm that the role grants only the operations required to read/update that app. It must not have ACR write permission. The workflow checks that pin before Azure login and requires a second `production` approval.

Azure Container Apps authorization is resource-scoped rather than property-scoped: permission to update this Container App is not an Azure RBAC guarantee that only the image field can ever be changed. The workflow itself passes only the immutable `--image` argument, captures the pre-update image/revision, and verifies the image, readiness, ingress, revision mode, and traffic afterward. Protecting the workflow branch and requiring the separate production environment approval remain essential controls.

No Azure or GitHub settings, identities, role assignments, secrets, variables, ACR contents, Container App settings, database, traffic, or AI flags were changed while preparing this PR. No image was published and no deployment occurred.
