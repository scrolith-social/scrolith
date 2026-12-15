# API promotion broker — outstanding authorization packages

These packages are prepared for owner/security review. They do not grant authorization. **No numeric budget, hosting region, Azure resource, test window, cleanup owner, or production change window is approved by this PR.** The IaC is deliberately compileable but gated so it cannot create resources.

## G1 — Independent security approval

Review [the security package](../security/API-PROMOTION-BROKER-SECURITY-REVIEW.md), [permission matrix](../security/API-PROMOTION-BROKER-PERMISSION-MATRIX.md), and [acceptance matrix](../security/API-PROMOTION-BROKER-ACCEPTANCE-MATRIX.md) at the exact final PR head. Required reviewer must be independent of implementation/release authors and explicitly accept or remediate the same-repository trust boundary, app-level write authority, out-of-band writer race, GitHub approval API behavior, audit retention/locking, and remaining cloud verification. No reviewer identity or approval is asserted here.

## G2 — Infrastructure and spending authorization

### Proposed resource inventory (all not provisioned)

| Component | Proposed design | Inputs still required |
|---|---|---|
| Broker control API | New ACA app, internal ingress only, on an already-approved ACA environment; distinct UAMI | Exact environment ID, RG, region, host/DNS path, image digest, CPU/memory, minimum/maximum replicas, health contract |
| Preparation worker | No ingress; distinct UAMI; preparation queue only | Image digest, sizing, replica limits, queue thresholds |
| Execution worker | No ingress; distinct UAMI; execution queue only | Image digest, sizing, one-at-a-time drain/concurrency policy, shutdown grace |
| Durable state | One private StorageV2 account with separate operations/replay tables and preparation/execution queues; OAuth only; shared keys/public access disabled | Region/redundancy SKU, private endpoint subnet and DNS zones, retention/cleanup, capacity/transaction assumptions |
| Audit | Private Blob container; append-only create permission; application requires verified locked immutability | Compliance-approved retention duration, legal hold policy, evidence size/volume, lifecycle/replication costs |
| Credential custody | Dedicated RBAC-mode Key Vault with private endpoint; only the control API and preparation worker receive `Key Vault Secrets User` at the exact shared GitHub App secret object. ACA uses a versioned reference; the RBAC grant covers all versions of that one object. Secret values never enter IaC. | Vault/secret names, region/network, private DNS, exact secret version, responsible custodian, purge/retention decision; verify Key Vault RBAC and ACA reference behavior in disposable Azure testing |
| Network | Existing ACA environment/VNet/subnet, private endpoints for Blob/Table/Queue/Key Vault, private DNS links | Verified VNet ownership, route/NSG/DNS evidence and whether endpoints already exist; do not duplicate |
| Image pull | Separate ACA UAMI with repository-conditioned reader at an independently verified registry/repository | ACR resource ID, repo name, ABAC mode/role definition and condition; no catalog reader unless evidence requires it |
| Monitoring | Redacted structured logs, availability/queue/operation alerts and budget notifications | Log Analytics workspace, data volume, retention, alert action group/on-call owner |

The existing production API image and published digest are not changed. The target app remains the fixed `ca-scrolith-api-sea-prod`. No new Container Apps environment is proposed. The actual approved hosting environment and whether it supports internal-only broker ingress must be verified before the template gate can be opened.

### Cost worksheet (not a quote and not a cap)

No account-specific Azure invoice, selected region, SKU, replica hours, traffic volumes, retention, or monitoring workspace data was available in this task. An honest all-in numeric total cannot be produced without those inputs; do not treat the blank cells as zero. Use the current [Azure Pricing Calculator](https://azure.microsoft.com/pricing/calculator/) after the owner chooses the exact design.

| Cost component | Quantity basis for quote | Current value |
|---|---|---|
| ACA control API and workers | Per-app vCPU-seconds, GiB-seconds, active/inactive replica/request meters, environment profile | Unpriced; CPU/memory/scale/window not approved |
| Storage account | Selected LRS/ZRS/GRS SKU, stored GB-month, table/queue/blob transactions, redundancy/replication | Unpriced; SKU/capacity/region not approved |
| Private endpoints | Endpoint hours × each of four subresources plus inbound/outbound processed GB | Unpriced; existing endpoint reuse not verified |
| Key Vault | Vault/endpoint hours and secret operations; private endpoint/network processing | Unpriced; exact hosting path not approved |
| Logs/monitoring | Ingested GB, retention GB-month, metrics/alerts and export | Unpriced; no measured volume or retention |
| ACR | Retained broker image/SBOM/provenance storage, registry tier, pull egress | Unpriced; repository/registry not approved |
| Network/egress | Private cross-zone/region traffic, NAT/firewall if needed, DNS queries | Unpriced; routes and request volume unknown |
| GitHub Actions | Runner minutes and retained artifacts | Unpriced; workflow/runtime not established |
| Audit retention | Blob size and immutable-policy duration/replication | Unpriced; no retention decision |

Pricing calculation to complete: `monthly sum = (ACA usage + storage capacity/transactions + private endpoint hours/data + vault/log/monitoring + ACR + network/egress + audit retention + CI artifacts)`. Separately price one bounded validation window and teardown. A budget alert is notification, not a hard stop. If the owner requires a guaranteed maximum, document which application quotas, storage/log caps and operational shutdowns enforce it; still explain any cloud-meter charges that cannot be automatically capped.

For the priced revision, retrieve the public list-price meters from Microsoft's [Retail Prices API](https://learn.microsoft.com/en-us/rest/api/cost-management/retail-prices/azure-retail-prices) using the selected region/SKUs, and record retrieval UTC, `effectiveStartDate`, product/SKU/meter, unit, currency, and rate next to each quantity assumption. Reconcile with the subscription's billing agreement and current usage before approval; Retail API list prices are not an account-specific quote and do not price unknown traffic, logs, retention, or network volume. Those inputs are intentionally unpriced rather than treated as zero.

**Owner decisions required:** approve region/RG/environment; resource sizing/replica and queue limits; storage redundancy; audit retention and lock; target registry; monthly budget ceiling and one-time test budget; telemetry/retention; operations owner and cleanup owner. Until then: no Azure what-if/apply, resource creation, test, or spending.

## G3 — Disposable cloud test authorization

No disposable scope has been selected. Before any test, owner must authorize a nonproduction subscription/resource group; identify the private ACA environment and VNet route; approve the exact image digests; specify the run start/end and spend ceiling; name the test and cleanup owners; specify synthetic inputs; approve evidence redaction/retention; and authorize only the listed identities/operations. Acceptance must include denied cross-table/queue/blob/API/registry actions, exact OIDC/approval checks, replay and queue recovery, one PATCH, uncertain-result reconciliation, app baseline preservation, health, and immutable audit. Test cleanup must remove only task-owned resources and verify their deletion. No candidate database or production service may be used.

## G4 — Future production readiness and promotion

Future request must reference only the published image above, after fresh scan/provenance review. Required: fresh read-only full API baseline with no secret values; image pull/readiness validation; DB forward-compatibility evidence; exact promotion workflow SHA and protected environments; independently verified reviewer IDs; broker image and role pins; locked audit policy; private runtime reachability; concurrency/change freeze; actual health endpoint contract; cost/monitoring/on-call decision; and approved change window. The production promotion request must be generated from the live baseline and expire quickly. A failed/ambiguous update is read-only reconciled; rollback is a separate reviewed exact-request operation and separate approval.

**Current disposition:** G1–G4 are pending. The only next authorized step is independent source/security review of the draft PR and owner filing/decision actions—not provisioning or production execution.
