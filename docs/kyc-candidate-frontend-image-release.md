# KYC candidate frontend image release

## Scope and source pins

The manually dispatched workflow at `.github/workflows/kyc-candidate-frontend-image.yml` builds and publishes one frontend image for isolated KYC candidate testing. It does not deploy an app, change DNS or traffic, or enable AI settings.

The workflow pins the exact PR #201 candidate source for isolated pre-merge acceptance:

- Root source commit: `eee4fa18f3a84d554aadea5ac0b2073f0dd51efb`
- Frontend submodule commit: `4ba640f1ce7eb5fd6eda81030d4567e0ca4feb9e`
- Dockerfile: `deploy/docker/frontend.Dockerfile`
- Build platform: `linux/amd64`

The source checkout verifies the root SHA, gitlink, and checked-out submodule SHA before building. A changed source requires a reviewed workflow change to both pins and the corresponding contract test.

## Candidate-only publication boundary

The only destination is `scrolithkycpr179cand20261203.azurecr.io/scrolith/kyc-frontend-candidate`. The workflow does not accept a registry or repository input. It uses the `kyc-candidate-image` GitHub environment for the publishing job and its Azure OIDC variables (`AZURE_CLIENT_ID`, `AZURE_TENANT_ID`, and `AZURE_SUBSCRIPTION_ID`). The environment must remain protected by its configured reviewers and branch restrictions.

Before a dispatch, an authorized operator must verify that this environment’s OIDC identity is federated for this repository/environment and has only the required candidate-registry/repository write permission. The workflow does not create or broaden Azure permissions. OIDC login and registry access have not been exercised for the new registry by this source change; missing or incorrect environment configuration or access causes publishing to fail.

The build-and-scan job has `contents: read` only and no Azure login, registry authentication, or push step. It builds the pinned source locally, refreshes Trivy data, and runs unsuppressed vulnerability, image/Dockerfile misconfiguration, and source-secret scans across `UNKNOWN`, `LOW`, `MEDIUM`, `HIGH`, and `CRITICAL`. Raw scan reports and scanner logs stay in a private temporary directory; only the redacted summaries and source/build evidence are retained. A failed scan or redaction prevents the image artifact from reaching the publisher.

Only after all scans pass does the build job transfer the exact local image archive to a separate publisher job. The publisher waits at the protected environment, verifies the transferred image configuration digest, authenticates with GitHub OIDC, and pushes a run-unique tag. It then verifies the registry manifest digest and confirms that the manifest’s config digest matches the scanned image. Consumers must record and use the resulting `@sha256:...` digest; the unique tag is a lookup label, not an immutability control. The temporary image-transfer artifact expires after one day. If environment approval is delayed beyond its retention, rerun the workflow after approval rather than publishing an unverified artifact.

## Dispatch and evidence

The workflow is `workflow_dispatch` only and both jobs require the canonical repository and `main`. Do not dispatch from a PR branch. After this workflow change is reviewed and merged, an authorized operator may dispatch it from `main` and approve the protected publisher job. Review both artifacts:

- `kyc-candidate-frontend-evidence-*`: source pins, build metadata, scanner version/database metadata, and redacted scan summaries.
- `kyc-candidate-published-image-evidence-*`: registry image tag, full digest, immutable image reference, and source pins.

Record the workflow run URL, exact source commits, scan counts/findings, Trivy version and database timestamp, full registry digest, and OIDC/push outcome. Do not describe a scan as passing if any severity has findings or if a scan/report is missing.

As of this documentation change, the updated workflow has **not** been dispatched. There is no scan result or published digest for `scrolithkycpr179cand20261203.azurecr.io`. This workflow only produces an image; it does not merge PR #201 or authorize production deployment. Candidate app deployment and authenticated KYC upload acceptance require their own reviewed infrastructure and operator steps.
