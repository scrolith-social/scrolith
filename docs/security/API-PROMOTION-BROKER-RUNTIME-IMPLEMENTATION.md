# API promotion broker runtime — source review supplement

**Status:** Draft implementation on the runtime follow-up branch. Not merged, image-built, scanned, provisioned, or deployed. This supplement updates the PR #250 reference-only snapshot; it does not change that PR's approval scope.

**Base:** PR #250 reference head `1b6b84ed20fe37e0cf207bcc7db72eefc335c726`.
**Production image preserved:** `scrolithprodsea2026.azurecr.io/scrolith-backend-runtime@sha256:53fd94a7d55dec31e9e23d2a5ba8f6981d854750db70a9e4bf1aba5f1dd7fb63`.
**Deployment status:** No production resource, setting, traffic, database, identity, permission, or published image was changed.

## Runtime included in this follow-up

| Component | Runtime entry/capability | Intended authority boundary |
|---|---|---|
| Control API | HTTP routes for prepare, execute, and read-only status; strict GitHub Actions OIDC verification; duplicate/replay protection; dependency readiness | Reads GitHub run/environment evidence, version-pinned GitHub App and approval verification keys, operation/replay state, and queues. No ARM write or registry write. |
| Preparation worker | Reads the approved publication evidence and immutable artifact, captures the target baseline, and durably reserves a canonical request | GitHub Actions read, operation state, preparation queue, fixed API read, and create-only audit append. No target write. |
| Execution worker | Revalidates signed request approval and durable fence, submits one API-image-only patch, observes revision/readiness/image/health, and appends audit evidence | One exact Container App resource's read/write API plus execution queue and create-only audit append. Azure does not field-scope this `write` permission. |
| Image pull | User-assigned identity on the workload | Intended repository-conditioned read only. All image, identity and role pins remain unverified. |

The runtime is composed in `src/runtime-composition.mjs`; Azure SDK creation and versioned Key Vault reads are in `src/azure-client-factory.mjs`; GitHub evidence and artifact validation are in `src/github-read-client.mjs`, `src/github-artifact-zip.mjs`, and `src/publication-evidence.mjs`; readiness and health are in `src/runtime-readiness.mjs`, `src/health-adapters.mjs`, and `src/health-server.mjs`; the bounded queue/outbox loop is in `src/worker-host.mjs`. Existing state machine, ARM client, storage adapters, OIDC verifier and promotion service remain the underlying policy/operation implementation.

## Fail-closed and data-handling controls

- Every production endpoint, identity, workflow/environment ID, secret version URI, target resource, image digest, retention value, and runtime policy is source-pinned. The checked-in `RUNTIME_PINS` are all `UNVERIFIED`; runtime validation stops before importing cloud SDKs, constructing clients, reading Key Vault, opening sockets, or serving a route. The Bicep `deploymentGate` remains closed.
- Environment variables may select only `BROKER_COMPONENT`, the matching source-pinned UAMI client ID, and `PORT`. Endpoint, role, target, OIDC policy, GitHub App, secret, and other dynamic security configuration are rejected. Secret-bearing environment keys are rejected. The API and preparation worker fetch only their exact versioned secret object at startup; the execution worker has no Key Vault client.
- The approval verifier requires a detached Ed25519 attestation binding the immutable request hash and expected run/attempt/check/environment/reviewer fields. The signing key custody and independently controlled approval provider remain owner/security decisions; a GitHub environment approval alone does not satisfy this contract.
- Only enumerated component, route, event, outcome, method and error-code fields reach logs. Tokens, headers, bodies, claims, exceptions, URLs, resource responses and secret values are not logged.
- Health/readiness are separate. Startup/liveness can respond without declaring dependencies ready. Readiness checks the locked audit policy, fixed table/queue capabilities, required GitHub environments and exact target image/ready endpoint. Privileged HTTP operations fail closed when readiness is false. Worker probes expose no promotion routes.
- Worker loops are single-flight, bounded-retry, lease-aware and stoppable. An ambiguous target PATCH is not retried; it is reconciled read-only. A rollback endpoint is intentionally absent and rollback requires a separate approved request.

## Container/package specification

`security/api-promotion-broker/Dockerfile` pins the official Node 26.15.0 Bookworm slim `linux/amd64` manifest as `sha256:da84d761a68a1237f1305159c7230fb84b9b8f9c1ad14b59be8042c853902a40`, read from Docker Hub tag metadata on 2026-12-15. It installs only locked production dependencies with lifecycle scripts disabled, runs as the unprivileged `node` user, and copies only the runtime package source. The package engine range allows supported LTS Node 24 and 26 only; credential-free PR validation tests exact Node 24.24.0 and 26.15.0 versions. `.dockerignore` excludes tests, Git data, local configuration, key material, dependencies, and build output. The Dockerfile is a reproducible build specification, not evidence that an image was built. The local Docker Engine was unavailable at the last recorded check; no broker image digest, SBOM, provenance or image scan exists for this follow-up.

The credential-free PR validation workflow runs the broker unit/contract suite, a production dependency audit, and Bicep compilation. It has `contents: read`, no OIDC permission, no Azure login, no publication, and no deployment step. A clean exact-source container build and unsuppressed image scan remain required before any release package can be called image-ready.

## Verification record

Local validation used Node `v22.23.4` and npm `10.9.9`; Node 22 remains supported upstream through 2027-04-30, but this broker package deliberately declares and tests only its Node 24/26 runtime range. The existing backend Node 22 engine constraint is unchanged. See the [official Node.js 22.20.0 release note](https://nodejs.org/en/blog/release/v22.20.0) for the planned Node 22 end-of-life date. `npm run check` passed 125 tests with zero failures and zero skips; `npm audit --omit=dev --audit-level=high --registry=https://registry.npmjs.org` returned zero production-package vulnerabilities; all five Bicep files compiled with CLI `0.49.2` and no compiler warnings; workflow YAML parsed; `git diff --check` passed. Exact-head GitHub run [49553874789](https://github.com/scrolith-social/scrolith/actions/runs/49553874789) passed both Node `24.24.0` and `26.15.0` jobs, including dependency install, offline tests, production audit and Bicep compilation. Local `actionlint` was unavailable. The Docker CLI is installed, but its daemon did not respond to the version probe; the container image was not built or scanned. Local Trivy `0.74.0` had a stale vulnerability database downloaded 2026-11-25, so it is not scan evidence. No Azure calls or live tests were performed.

## Gates before this code can be used

1. Independent source/security review of the final follow-up SHA and the decision record in [security-owner decisions](API-PROMOTION-BROKER-SECURITY-OWNER-DECISIONS.md).
2. Owner adoption and filing of ADR Rev. 2 in the controlled decision register; proposed filing location is not authoritative until adopted.
3. Effective protected-branch/ruleset evidence from an organization/repository administrator. GitHub's `mergeable` field is not protection evidence.
4. An independently governed broker source/build/release boundary. The application repository can otherwise change the privileged code and its policy.
5. A separately reviewed test-target source variant. `TARGET` and subscription validation in this package are intentionally pinned to the production API. The present production runtime must not be pointed at a test app through a runtime variable.
6. Owner-approved isolated Azure scope, private route, identities/roles, immutable test images, a complete account-specific estimate and total spend authorization, test window/operator, evidence retention and cleanup owner. The existing cost package contains an illustrative list-price model with unpriced items and explicitly no authorization.
7. Live disposable rehearsal of Azure SDK operations, role denials, Key Vault version matching, GitHub OIDC/environment evidence, queue recovery, API baseline preservation, health, locked audit append and shutdown.
8. Production deployment pins remain `UNVERIFIED` until independently checked. Require new exact-digest scan/provenance, read-only production baseline, schema/startup compatibility, change freeze, specific promotion approval, and separate rollback approval.

## Review boundary

PR #250's `webskilldesign` approval remains applicable only to the reference head and reference-only scope. It is not approval of this new runtime, its roles, architecture, cloud test, or deployment. PR #251 remains stacked on #250 and its existing review request is preserved. This source follow-up must receive fresh independent review on its own exact final head.
