# API promotion broker — security review package

> **Revision note:** This document records the PR #250 offline-reference review snapshot. The separate runtime follow-up adds a source-only composition root, HTTP/worker hosts, Key Vault/managed-identity adapters, readiness gates, and an image recipe. It remains an unmerged draft and is **not** a deployable or approved broker. For the current implementation and precise remaining gates, see [runtime implementation review](API-PROMOTION-BROKER-RUNTIME-IMPLEMENTATION.md). Statements below that say the package has no runtime describe the PR #250 head only.

**Review state:** PENDING independent security-owner approval. This document is a review package, not an approval or deployment authorization.

**Owner architecture artifact:** The supplied exact-byte handoff includes an owner-provided approval artifact that records ADR-API-PROMOTION-001 rev. 2 as **APPROVED WITH CONDITIONS** for architecture adoption, controlled implementation, and offline validation only. The original ADR SHA-256 matches `9fe3920dbf891e27e5e74d2c1288d26ec27767d4057a174d3c5c3ebaad48525c`. Official register filing remains pending; the handoff does not independently authenticate the approver's identity/authority; the accompanying owner decision sheet is unsigned/pending. This does not constitute independent security approval and does not authorize cloud tests, provisioning, spending, production promotion, or rollback.

## Protected publication being preserved

The only presently approved publication input is workflow run [49266663948, attempt 1](https://github.com/scrolith-social/scrolith/actions/runs/49266663948/attempts/1), source `ab145b9bdf6902f8d1b19d7d5f06843ab580d355`, frontend gitlink `97a00403fc2c95ca560731fa1bd8038b704ca391`, and immutable image `scrolithprodsea2026.azurecr.io/scrolith-backend-runtime@sha256:53fd94a7d55dec31e9e23d2a5ba8f6981d854750db70a9e4bf1aba5f1dd7fb63` (linux/amd64 manifest `sha256:40942e39ea4e7d9605549728c1bc1b488a327c3a2ac995b09948fa40eb2d3d0b`). The build artifact was ID `16740618420`, `backend-api-release-49266663948-1`; its reported ZIP SHA-256 was `96320ffe6dee8e84f54c53e199b4c71e7a73163cec5c912eeaddd9b03f76b8cd` and OCI archive SHA-256 `a0d1edf391cf8433377f0885ba401f5c44bd09eaa08e032ca9c043b07b6c23d6`. These are copied from the owner-supplied release evidence and were not re-fetched in this offline implementation task.

The reported Trivy result was vulnerability-only. The report said no findings, but its database update timestamp was unavailable. The SBOM inventory was not independently read. This evidence does not establish secret or misconfiguration scan coverage and must be refreshed before a future promotion request.

## Trust boundaries and request flow

1. The reference design has three fixed routes: prepare, execute, and read-only status. The current IaC scaffold uses internal ACA app ingress, but no private GitHub Actions route has been verified. The owner approval artifact provisionally allows public HTTPS plus strict GitHub OIDC as a design option, with final ingress/isolation reserved for security review. A final network path is not approved.
2. Each route validates a signed GitHub Actions OIDC token with a route-specific audience, issuer, repository and immutable repository/owner IDs, workflow path/ref/SHA, `main` ref, manual-dispatch event, run/attempt/check-run identity, named protected environment, numeric environment ID, JTI replay reservation, and a separately pinned subject. Any `UNVERIFIED` pin prevents authorization. Job names are confirmed through GitHub's run-job API because job name is not an OIDC claim.
3. Prepare reads the fixed publication evidence, captures the complete current ACA app configuration without reading secret values, and creates a short-lived canonical request. The request hash covers canonical UTF-8 JSON except the root hash member. Durable reservation and queue/outbox state precede execution.
4. Execute accepts only one independent approval associated with the exact request hash, current run/attempt/check-run, protected environment, reviewer allowlist, and non-actor reviewer. It never reuses the publication approval. Approval records are checked through GitHub APIs; live API semantics and comment handling still need a separately approved rehearsal.
5. A fenced worker constructs one JSON Merge Patch containing the complete preserved container list and changes only the named API container's image to the approved immutable digest. It records a durable “PATCH may have been sent” fence before the single PATCH call. An ambiguous result is reconciled read-only; the broker never retries the PATCH and has no rollback endpoint.
6. Completion requires the ARM operation, ready revision, observed serving digest/traffic, image-reversed baseline equality, application health, and durable audit write. Health adapters may return details, but only the boolean readiness state is persisted.

GitHub OIDC claims and their meanings are documented by [GitHub](https://docs.github.com/en/actions/reference/security/oidc). `check_run_id`, `run_id`, `run_attempt`, `workflow_ref`, `workflow_sha`, and `environment` are supported claims; exact job-name verification requires the Actions API. The future broker must use exact protected environment identities, not names alone.

## Azure authority and proposed identity separation

No identities or roles are created by this PR. All principal, environment, workflow SHA, subject, and resource-configuration pins remain `UNVERIFIED`.

| Principal | Minimum intended authority | Explicit exclusions |
|---|---|---|
| Broker control API | Exact operation-table entity read/write without delete; replay-table insert; send to two named queues; read fixed API resource; GitHub Actions read for exact run/approval checks | No ARM write, role assignment, database, secret-value access, or ACR push |
| Preparation worker | Operation-table entity read/write without delete; process only preparation queue; read fixed API resource; GitHub Actions read; append audit objects | No API write, queue send to execution, role assignment, database, or ACR push |
| Execution worker | Operation-table entity read/write without delete; process only execution queue; exact API resource read/write; append audit objects | No delete API action, other app/resource writes, role assignment, database, or ACR push |
| Broker image-pull identity | Repository-conditioned read for one verified broker image repository, at the exact verified ACR | No writer, delete, catalog-list, or application runtime data access |
| Key Vault reader identities | `Key Vault Secrets User` on the exact GitHub App credential secret resource; only the control API and preparation worker receive this assignment | Read-only secret contents for every version of that one secret resource; no other secrets or vaults. The ACA reference is version-pinned, but RBAC does not restrict the identity to that version. |
| Operator/bootstrap identity | Provisioning-time role/table/queue/locked-retention setup under separately approved change control | Not attached to any running app; no standing broad Contributor/Owner grant |

The reference package provides injectable authorization, repository, queue, GitHub, ARM, and audit interfaces exercised by tests. It has no runtime composition root and is not a deployable split-identity service. Role separation above is a target architecture and requires a production composition-root review before IaC can be enabled.

The IaC assigns `Key Vault Secrets User` at the single `githubAppCredentialSecretName` object scope, not at vault scope. Microsoft documents object-scoped assignments and notes that individual-secret scope is an exception for secrets shared between applications; this credential is intentionally shared between the control API and preparation worker. The role permits reading the contents of all versions of that one secret object, even though the ACA secret URI is pinned to one version. Keep the vault dedicated to this broker, create no unrelated secrets in it, and validate actual Key Vault/ACA reference behavior in an approved disposable environment before enablement. [Microsoft Key Vault RBAC guidance](https://learn.microsoft.com/en-us/azure/key-vault/general/rbac-guide#best-practices-for-individual-keys-secrets-and-certificates-role-assignments)

Microsoft documents table-scoped role assignment and data-plane permissions [here](https://learn.microsoft.com/en-us/azure/storage/tables/assign-azure-role-data-access) and the built-in queue roles [here](https://learn.microsoft.com/en-us/azure/role-based-access-control/built-in-roles/storage). The built-in table contributor includes entity deletion and table management, so it is intentionally not proposed; use a custom role with only the required entity `read`, `write`, `add/action`, and `update/action` actions at the individual table scope. Replay needs only `add/action` at its table. Queue senders/processors are scoped to their individual queues. Audit append uses only blob `add/action`; a separate control-plane read permission is required by the adapter to verify the locked retention policy. Exact operations must be rehearsed before any assignment.

Azure Container Apps exposes application updates through JSON Merge Patch [REST API](https://learn.microsoft.com/en-us/rest/api/resource-manager/containerapps/container-apps/update). Azure RBAC does not restrict an app `write` permission to its image field. The execution worker's custom role must therefore be scoped to the exact API Container App, omit delete/actions/role assignments, and be paired with the broker's immutable baseline and single-image-patch controls. This is a residual privileged-code boundary, not field-level Azure enforcement.

## Security controls implemented in the reference package

- Strict OIDC signature/claim validation; distinct audiences and protected environments; failed/unverified pins fail closed.
- Strict duplicate-key-rejecting JSON parser, canonical request hash, exact schema, expiry, immutable source/publication evidence, digest-only target.
- Separate exact request approval check; reviewer allowlist and self-review rejection.
- Idempotent durable reservation, target lock, ETag compare-and-set, queue-before-arm outbox, lease renewal, one-shot PATCH fence, and no retry after possible submission.
- Complete app baseline capture, sensitive-value rejection, exact resource/container targeting, full container-array merge patch, reverse-image baseline proof.
- Generic error responses and structured redacted logs; fixed route labels, no URL/body/header/claims/exception text.
- Audit writes require a verified locked immutable policy and create-only blob writes.
- No rollback route or operation. Rollback remains separately authorized and operator-controlled.

## Residual risks / required decisions

1. **No independent security approval yet.** Reviewers must inspect code, role actions, the trust boundary and the exact source SHA.
2. **Same repository is not a security boundary.** Application release authors can modify files in this repository. The broker deployment workflow, image, policy, and role grants need an independently governed repository/release path or an explicitly approved equivalent boundary. The current PR is not such a boundary.
3. **Out-of-band ACA writers.** The ARM client does not use conditional ETag writes. A concurrent writer between baseline read and PATCH may race. Post-update verification detects drift and forces reconciliation but cannot undo an already accepted patch. Before production, the operator must freeze other writers and establish a tested concurrency control; do not claim the race is eliminated.
4. **GitHub environment approvals.** A request-specific `approve:<hash>` comment and exact approver/run binding are modeled and unit-tested; no real protected-environment approval rehearsal was run. Confirm the current GitHub REST API response, comment exposure, and permissions before deployment.
5. **Runtime wiring is absent.** There is no production composition root, container image, split-identity ACA deployment, or secret-reference configuration in this package. Do not deploy this reference implementation.
6. **Storage policy and data retention are undecided.** The runtime fails closed until an immutable retention policy is locked; choosing/locking the retention duration is irreversible and needs a separate owner decision. No retention period is selected here.
7. **No live permission-denial, queue, ARM, health, or private-network test.** Offline mocks do not verify Azure role propagation, SDK authorization, ACA ingress, or Azure API behavior.
8. **No numeric budget or cost cap has been approved.** The infrastructure and spend decision package remains blocked on exact resources/sizing, region, retention, log ingestion, test window, budget and cleanup owner.
9. **No rollback automation.** An accepted update that fails health requires read-only reconciliation and a new separately approved rollback request. The old revision/image is only a rollback reference, not an automatically executable recovery.

## Code-level review conclusion

The 37-file reference-package diff was reviewed against the threat boundaries above and the offline contract suite. The 81 tests cover intended negative paths, but do not establish Azure or GitHub production semantics. No application-source change is included in this evidence refresh. The following remain explicit blockers/conditions:

- `execute-worker` needs exact-app `Microsoft.App/containerApps/write`. Azure does not field-scope it. The broker's allowlisted image-only Merge Patch and post-update baseline comparison are code controls, not an Azure RBAC boundary.
- The ARM client re-reads and hashes the baseline immediately before its single PATCH, but does not use conditional ETag/If-Match. An out-of-band authorized writer can race; post-checks detect but cannot prevent/undo an accepted competing change. Require a tested single-writer freeze and explicit security-owner risk disposition.
- OIDC, GitHub approval, Azure Tables/Queues/Blob, ARM, role-denial, app health, and ingress behavior have offline/mock tests only. Every runtime/workflow/subject/environment/principal pin remains `UNVERIFIED`.
- The package contains no composition root, runnable container, independently controlled broker source/release boundary, or verified runtime identity integration. It is not deployable; privileged runtime code must be developed/released from a separately controlled security-owned boundary.
- Audit writes fail closed until a locked retention policy is verified. Retention duration, privacy/cost treatment, and cleanup ownership remain undecided. The selected API image's recorded scan was vulnerability-only, its DB timestamp is unavailable, and the SBOM was not independently inspected.

The owner artifact requires a documented single-writer procedure, separate independent security review, and separate cloud/test/spend and per-request production approvals. The source-byte checksum is verified; the official decision-register record and independent security decision remain pending.

## Approval requested

Security owner: review the exact PR head, permission matrix, OIDC/approval contracts, same-repository boundary, out-of-band writer race, immutable audit retention, and residual-risk acceptances. Provide an approval tied to the final head and an explicit disposition for each item. This document does not request permission to provision or deploy.
