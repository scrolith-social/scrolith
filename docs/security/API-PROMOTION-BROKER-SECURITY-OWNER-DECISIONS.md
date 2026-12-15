# API promotion broker — independent security-owner decision record

**Status:** Prepared for decision. No independent security approval is recorded.
**Decision:** Security owner must record `APPROVE`, `APPROVE WITH CONDITIONS`, or `REJECT` for each item, give rationale/evidence, identify any required remediation, and sign or file the result in the adopted controlled register.
**Review source:** The final runtime follow-up PR head, its exact source/build evidence, [permission matrix](API-PROMOTION-BROKER-PERMISSION-MATRIX.md), [runtime implementation](API-PROMOTION-BROKER-RUNTIME-IMPLEMENTATION.md), [owner ADR record](../adr/ADR-API-PROMOTION-001-REV2-OWNER-DECISION-RECORD.md), and [cloud-test package](../approvals/API-PROMOTION-BROKER-CLOUD-TEST-AUTHORIZATION.md).

## Decision owner identity

| Required field | Entry |
|---|---|
| Security owner legal/organizational name | **UNVERIFIED** |
| GitHub account and organization role | **UNVERIFIED** |
| Authority to accept production deployment risk | **UNVERIFIED** |
| Independent of application implementation and release | Must be attested by owner |
| Decision date, source SHA, durable register record | Pending |

Do not infer security authority from GitHub write access or the engineering reviewer account. The project owner must identify the role/group that owns production security risk and provide the approved review route. No coding agent may self-approve this decision.

## Required explicit decisions

| # | Decision | Evidence and risk to review | Choices to record |
|---:|---|---|---|
| 1 | Independent broker source/release boundary | Same-repository contributors can change privileged source and workflow. The proposed broker repository/identity is not independently controlled or provisioned. | Approve a named security-owned repository/build/release and admin boundary; approve a specific equivalent; or reject pending redesign. |
| 2 | Exact API write authority | `Microsoft.App/containerApps/write` is proposed only at the exact API app resource. Azure RBAC does not constrain fields; broker code's image-only JSON Merge Patch and baseline comparisons are not a field-level authorization boundary. | Approve exact resource/action with explicit residual risk; require a constrained broker/ARM proxy; or reject. |
| 3 | Image-only policy | Broker must accept only the exact published OCI digest and immutable run evidence; preserve complete app config; change only the API container image; fail on drift. | Approve specific digest/provenance checks and negative tests; specify additional enforcement; or reject. |
| 4 | Out-of-band writer concurrency | The current ARM client reads baseline before one PATCH but does not use conditional ETag/If-Match. A concurrent authorized writer can race. Post-check detects drift but cannot prevent or undo an accepted competing write. | Require tested global single-writer/change freeze; require an API-supported concurrency guard; or explicitly accept documented residual risk for a defined window. |
| 5 | GitHub OIDC and approval binding | Route-specific audiences/environment IDs/workflow refs are source-pinned. Exact environment approval must bind to request hash/run/attempt/check/environment/reviewer and exclude initiator. A detached Ed25519 attestation key/provider is not provisioned or independently controlled. | Approve the proposed protocol only after a disposable live API rehearsal; require a different cryptographic/approval provider; or reject. |
| 6 | Privileged identity and secret separation | Control, preparation and execution UAMIs are split; Key Vault access is object-scoped and version-pinned at runtime, but RBAC grants cover all versions of each object. Image pull is reader-only. All pins remain `UNVERIFIED`. | Approve exact roles/scopes only after ARM read-back and negative tests; require narrower operations or more separation; or reject. |
| 7 | Broker ingress/network | IaC currently uses internal ACA ingress. No verified private runner path exists. The public HTTPS option in ADR is provisional only. | Approve private ingress plus named VNet runner/route; approve a specifically reviewed public front door and abuse controls; or reject. |
| 8 | Audit integrity and retention | Runtime fails readiness unless the audit container has an appropriate locked retention policy and writes are create-only. Retention duration, legal hold, costs and delayed deletion are undecided. The exact authorization operations still need a disposable test. | Approve named immutable retention duration/hold and access model; require alternative evidence sink; or reject. |
| 9 | Emergency response and rollback | No automatic retry of ambiguous PATCH; reconciliation is read-only. No rollback endpoint exists. Rollback must be a new exact request with independent review/approval. | Approve runbook, named on-call/operator and separate rollback gate; require additional emergency controls; or reject. |

## Decision record template

```text
Decision ID: SEC-API-PROMOTION-001 (proposed; not yet in the official register)
Reviewed source SHA: <full SHA>
Related architecture: ADR-API-PROMOTION-001 Revision 2
Disposition per item 1–9: <APPROVE / APPROVE WITH CONDITIONS / REJECT>
Conditions/remediation and owner: <specific entries>
Accepted residual risks and scope/window: <specific entries>
Security owner identity/authority: <verified name, account, role/group>
Independent review evidence: <durable reference>
Signed/filed timestamp: <UTC timestamp>
Official decision-register URL/record ID: <owner-controlled reference>
```

No code check or engineering approval substitutes for the signed record. This template does not authorize Azure provisioning, spending, cloud testing, production promotion or rollback.
