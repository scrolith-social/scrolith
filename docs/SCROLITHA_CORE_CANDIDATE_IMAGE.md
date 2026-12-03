# Scrolitha Core candidate image build and scan

**Status: candidate image build/scan workflow proposed; no image published and no workload started.** This document describes a review-only, credential-free build for the independently approved PR #177 source. It is not a deployment authorization.

## Exact reviewed inputs

| Input | Pinned value |
|---|---|
| Repository | `scrolith-social/scrolith` |
| PR #177 | `https://github.com/scrolith-social/scrolith/pull/177` |
| Approved Core source | `b592a147814420b5a0ebc9055699bf5e389c2e18` |
| Core Dockerfile/context | `geezle-backend/infra/scrolitha-core/Dockerfile` and its directory |
| Model | `qwen3:8b` |
| Qwen manifest SHA-256 | `500a1f067a9f782620b40bee6f7b0c89e17ae61f686b92c24933e4ca4b2b8b41` |
| Trivy | `0.77.0`, with the release checksum list itself pinned by SHA-256 in the workflow |
| Platform | `linux/amd64` |

The workflow accepts a required full SHA on manual dispatch and rejects any value other than the approved SHA. PR validation uses the same source pin. It checks out that source without submodules, validates the manifest bytes and model digest, then builds using a Git context containing the full commit and Core subdirectory. The API release workflow does not establish Core provenance and is not used for this build.

## Build and evidence

The workflow runs a fresh `--pull --no-cache` Buildx build with `--provenance=mode=max`, `--sbom=true`, and OCI archive output. It does not use the known-failing `--load` plus max-provenance combination. The job requires at least 80 GiB free in both runner temporary storage and Docker storage; it records Docker, Buildx, BuildKit, and disk-capacity metadata. It uses the `ubuntu-latest-8-cores` GitHub-hosted larger-runner label (GitHub publishes 32 GiB RAM and 300 GB SSD for its 8-core Linux runner). The repository’s access to that larger runner must still be confirmed; a runner-label or disk preflight failure is a blocked build, not a pass. Runner usage may incur GitHub billing separate from Azure. Evidence paths are initialized from the runner’s temporary directory in a step, rather than job-level expressions.

The verifier checks Buildx’s OCI index and exact linux/amd64 manifest digest, validates that the SLSA provenance binds the canonical Scrolith repository to the approved commit and scanned platform manifest, and extracts the embedded SPDX SBOM. The scan step refreshes Trivy’s vulnerability database and scans the extracted OCI layout (the same index digest) and the pinned Dockerfile. Vulnerability, secret, and configuration scans use all severities with exit-on-finding behavior and no ignore files or suppressions. The workflow retains the OCI archive, digest/metadata, extracted source provenance, SPDX SBOM, Trivy reports, database metadata, and scan summary for 14 days. A finding, missing report, failed database refresh, or failed artifact upload keeps the check failed.

**No scan result is asserted by this proposal.** The runbook does not claim a scan pass unless both image and Dockerfile scans complete with zero findings. The exact-source build and workflow must run successfully, and the resulting unsuppressed scans must have zero findings before a future publication proposal can proceed. An older scan report for a different Core image recorded `GO-2026-5932` as Unknown; that historical result is not evidence for the image produced by this workflow and does not resolve the advisory.

Manual `workflow_dispatch` is available only after the workflow exists on the repository’s default branch, per GitHub’s workflow-dispatch requirements. PR validation can exercise the workflow before that point. The build job has only `contents: read`; it has no OIDC permission, Azure login, registry credentials, image push, or deployment step.

## Publication gate: currently blocked

Do not add a publisher job or dispatch a publisher until the following are independently verified and reviewed:

- The candidate registry `scrlitcorecand1125x7.azurecr.io` is in `rg-scrolitha-private-candidate-20261125` and reports `LegacyRegistryPermissions`. It is not currently configured for repository ABAC permissions.
- Read-only role inspection found no repository-scoped `Container Registry Repository Writer` assignment for a Core publisher. It also found no applicable direct or inherited `AcrPush`/registry Contributor grant for the proposed publisher.
- GitHub currently has no dedicated `scrolitha-core-candidate` protected environment. No Core publisher identity, federated credential, or repository-scoped writer permission is verified. Do not reuse the KYC, Core production, inspector, or API publisher identities.
- Do not change the registry permission mode as part of this PR. A mode migration can affect existing identities and must have a separately reviewed impact and rollback plan. Prefer an owner-approved dedicated candidate registry already in RBAC + ABAC mode if one exists.

The future publisher must be a separate, manually approved job, restricted to the reviewed OCI artifact and one Core repository, using an environment-protected OIDC identity with only repository-conditioned writer permissions. It must verify the authenticated tenant, subscription, registry resource ID, principal, repository condition, and exact published digest. It must then scan the registry digest without suppressions. If those controls cannot be independently verified, publication remains blocked.

## Budget alert and candidate workload gates

Read-only Azure budget inventory on 2026-12-04 showed the reported `$200/month` alert is scoped to resource group `rg-scrolith-sea-pilot`, with notifications at 50%, 80%, and 100%. It is an alert, not a spending stop, and it includes existing baseline charges at that scope. It is not an approved `$25` pilot alert. A read-only query for `rg-scrolitha-private-candidate-20261125` returned no budget. Do not call the `$200` figure incremental or a cap. No alert or budget was changed.

Before any billable Azure candidate create/start, the owner must decide and authorize the budget/alert scope, `$25` pilot alert target, notification recipients, and test/cleanup owner. Verify the alert actually covers the intended candidate resource group; a budget alert cannot enforce a hard cap. Stop before workload setup until this is resolved.

After those approvals, a separate candidate-only deployment plan must verify the existing internal ACA environment, durable disposable PostgreSQL (not `EmptyDir`), intended private Redis, private DNS/TLS/auth from the candidate API, and no production endpoint or credential references. Use separate private API and Core apps; Core ingress remains internal, `minReplicas: 0`, `maxReplicas: 1`, and model downloads do not occur at startup. Do not reuse external-ingress signup apps or treat a listed resource as proof of connectivity.

Synthetic acceptance requires an owner-created account and consent recorded through the supported UI/API flow. Do not seed consent or use real user data. Test authenticated Qwen inference through the backend, consent denial, durable quota settlement, persisted audit details, and fail-closed provider errors with no fallback to OpenAI, Gemini, Mock, or managed backup. Record model/provider, latency, prompt/completion tokens, quota result, and audit record without retaining user content or secrets.

For the approved pilot, record the UTC start time when the first billable Azure resource is created or started. Limit the run to one session of at most two hours, do not extend it, and complete cleanup within 30 minutes after the session ends. The owner is responsible for cleanup. Stop/scale task-owned workloads as authorized and remove only explicitly approved temporary resources; preserve shared PostgreSQL, Redis, ACR, Blob, VNet, Relay, private endpoints, and ACA environment. Record end and cleanup verification times. This time box does not guarantee a maximum bill.

## Current disposition

- PR #177 remains open, draft, and unmerged at the independently approved source pin. This workflow is a separate proposed source-control change against `main`; it does not update PR #177.
- No candidate image has been built or published by this workflow yet. No candidate workload has been started. No Azure resource, GitHub environment, role assignment, identity, secret, budget, or production setting was changed.
- Candidate publication is blocked by the missing protected environment/identity/repository-scoped writer and the legacy ACR permission mode.
- Candidate workload setup is blocked pending the owner’s budget-alert scope and `$25` pilot-alert decision, and verification of durable database/private Redis connectivity.
- No production AI flags, traffic, settings, database, secrets, or workloads were changed.

## References

- [GitHub larger runner specifications](https://docs.github.com/en/actions/reference/runners/larger-runners)
- [GitHub manual workflow dispatch requirements](https://docs.github.com/en/actions/how-tos/manage-workflow-runs/manually-run-a-workflow)
- [Docker Git build contexts and full commit pinning](https://docs.docker.com/build/concepts/context/)
- [Docker SLSA provenance attestations](https://docs.docker.com/build/metadata/attestations/slsa-provenance/)
- [Docker SBOM attestations](https://docs.docker.com/build/metadata/attestations/sbom)
- [Trivy v0.77.0 immutable release and asset checksums](https://github.com/aquasecurity/trivy/releases/tag/v0.77.0)
