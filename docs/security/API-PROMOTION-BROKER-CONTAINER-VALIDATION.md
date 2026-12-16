# API promotion broker container validation

**Scope:** credential-free build and security validation for pull-request source. This workflow does not publish an image, authenticate to Azure or a registry, deploy a workload, or authorize cloud testing.

## Source and build

The offline PR workflow calls the reusable container-validation workflow only after its Node 24/26 checks pass. It passes the pull request's full head SHA. The reusable workflow checks out that exact SHA with credential persistence and submodules disabled, verifies the checked-out HEAD, then uses the same full SHA as a checksum-bound BuildKit Git context.

The release OCI archive is built for `linux/amd64` from `security/api-promotion-broker/Dockerfile`, the locked production dependencies, and immutable base references. Buildx v0.37.1 emits max-level provenance and an SPDX SBOM. A separate Docker archive is built from the same source and inputs only for isolated runtime smoke tests; it disables attestations because Docker archive output does not carry the release OCI attestations. The verifier requires byte-for-byte image-config and rootfs layer parity between the two archives. Only the OCI archive is eligible for the successful-scan artifact.

The builder is the official Node 26.15.0 Trixie slim image pinned by digest. The runtime is Google Distroless Node 26 / Debian 13 `nonroot`, pinned by digest. The workflow verifies the Distroless keyless Cosign identity against the documented issuer and signer before building. The Node image is used only to run `npm ci`; it is not represented as Cosign-verified by this workflow.

The final Docker stage copies only production `node_modules` and application `src` into Distroless. It runs with UID/GID 65532, uses Distroless' Node entrypoint, exposes port 8080, and has no npm CLI, shell, package manager, or build-stage filesystem. The locked dependency tree is checked for native add-ons and install scripts. Container smoke checks load the Azure SDK modules, verify the CA bundle, start the broker HTTP server without network access, and exercise health, readiness, fail-closed, unauthenticated, and synthetic authorized paths.

The workflow pins each action and tool version, uses only `contents: read`, and does not request OIDC, secrets, registry login, or write permissions. It does not use `--load` or push to a registry.

## Base-image comparison and scan

Before scanning the final image, CI scans the exact immutable Bookworm base from the failed baseline, the exact Trixie Node builder, and the pinned Distroless runtime. Each comparison uses the refreshed Trivy database, all three scanners, and all severities. These summaries are labeled comparison-only: a build-stage finding is not included in the final image scan, but remains relevant to the integrity of the ephemeral build environment.

The release image scan runs Trivy against the verified extracted OCI layout corresponding to the immutable OCI archive. It covers vulnerabilities, misconfigurations, and secrets at UNKNOWN, LOW, MEDIUM, HIGH, and CRITICAL, with explicit empty configuration, ignore, and secret-config paths. There are no suppressions. CycloneDX is generated from the same layout, normalized only for the runner-specific metadata component name, and structurally bound to the verified source and image identity.

Raw build logs, Trivy output, and the raw Trivy JSON stay in the ephemeral runner's private temporary directory and are not uploaded. The retained 14-day evidence artifact contains source SHA, build/scan status, tool and builder versions, image identity, base-image comparison summaries, CycloneDX, and a sanitized finding report. Secret match values and raw source code are excluded. The OCI archive is a separate 14-day artifact and can be uploaded only after identity/parity/runtime checks, all-scope scan, CycloneDX generation, and SBOM validation succeed with zero findings. A scanner error, missing report, finding, provenance/SBOM issue, or identity mismatch keeps the OCI artifact blocked.

Evidence distinguishes the OCI index digest, linux/amd64 platform-manifest digest, and OCI archive SHA-256. These are build artifacts, not registry digests and not proof of publication.

## Remediation evidence

The prior exact-head run is documented in [the container vulnerability remediation record](API-PROMOTION-BROKER-CONTAINER-REMEDIATION.md). It records the 301-finding baseline, the available affected-version evidence, and the limits of the retained scan regarding reachability and version ranges.

The proposed runtime change replaces the old Debian 12 runtime with a digest-pinned Distroless Node 26 / Debian 13 image. It also removes npm CLI files structurally by using a multi-stage build. Whether these changes resolve the baseline findings is determined only by the fresh exact-head Trivy scan; no finding is considered resolved from the Dockerfile change alone.

## Limits and release gates

Passing the workflow validates only an image artifact and scan for the exact PR head. It does not establish production Azure identity, Key Vault references, network path, target resource configuration, concurrency protection, or cloud behavior. Those require the ADR, independent security decision, protected release review, and a separately authorized disposable-cloud rehearsal.

No production image, Azure resource, database, identity, traffic, setting, or Scrolitha AI configuration is changed by this workflow.