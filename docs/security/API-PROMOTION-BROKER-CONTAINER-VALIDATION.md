# API promotion broker container validation

**Scope:** credential-free build and security validation for pull-request source. This procedure does not publish the image, authenticate to Azure or a registry, deploy a workload, or authorize cloud testing.

## Source and build

The offline PR workflow calls the reusable container-validation workflow only after its Node 24/26 checks pass. It passes the pull request's full head SHA. The reusable workflow checks out that exact SHA with credential persistence and submodules disabled, verifies the checked-out HEAD, then builds the public repository's same full SHA as a Git context with matching ref and checksum.

The broker image uses security/api-promotion-broker/Dockerfile, the repository's locked runtime dependencies, and the digest-pinned Node 26 Bookworm base. Buildx is pinned to v0.37.1 and emits a linux/amd64 OCI archive with max-level provenance and an SPDX SBOM. The verifier checks Buildx's OCI metadata, archive content digests, platform manifest, image source/revision labels, non-root user, and provenance/SBOM attestations bound to the platform manifest and exact source SHA. For SLSA `configSource`, the repository URI and source commit digest must match; optional `ref` or `checksum` query values, when present, must also match. This supports BuildKit's canonical URI form when the exact commit is recorded in the digest rather than repeated in the URI query.

No build argument contains a credential. The workflow has only contents: read; it does not request OIDC, secrets, registry login, or write permissions. It uses no local image load or registry push.

## Security scan and evidence handling

The workflow pins Trivy v0.77.0, verifies its official release checksum file against the checked-in SHA-256 pin, verifies the downloaded Linux binary against that file, and refreshes the vulnerability database for each run. Trivy scans the exact verified OCI archive (the same bytes whose index and platform manifest were checked) for vulnerabilities, misconfigurations, and secrets at UNKNOWN, LOW, MEDIUM, HIGH, and CRITICAL severities, with explicit empty configuration, ignore, and secret-config paths. The redacted scan summary records the verified OCI index digest, platform-manifest digest, archive SHA-256, and exact source SHA so the scan result is bound to the artifact identity.

Raw build logs, Trivy output, and the Trivy JSON report stay in the ephemeral runner's private temporary directory and are never uploaded. The retained 14-day evidence artifact contains source SHA, build/scan status, scanner and builder versions, image identity, and a sanitized finding summary. Secret match values and source code are not included. The OCI archive is a separate 14-day artifact and is uploaded only after the image identity checks and the unsuppressed scan both succeed with no findings. A missing report, nonzero scanner result, missing provenance/SBOM, or identity mismatch fails the job.

The expected OCI evidence distinguishes the OCI index digest, linux/amd64 platform-manifest digest, and archive SHA-256. These are build evidence only; they are not a registry digest and do not demonstrate publication.

## Limits and later gates

Passing this workflow validates an image artifact and its scan for the exact PR head. It does not prove the broker's production Azure identity, Key Vault references, network path, target resource configuration, concurrency protection, or cloud behavior. Those remain subject to the ADR, security-owner decision, protected release review, and a separately authorized disposable cloud rehearsal.

The current local workstation Docker Engine did not respond during the initial offline check, so no local image build or image scan is claimed. The PR workflow is the proposed credential-free build-and-scan path. Until its exact-head run succeeds, the broker image remains unbuilt and unscanned. Production image publication, infrastructure provisioning, deployment, and use of the preserved production API image remain outside this workflow and unauthorized.
