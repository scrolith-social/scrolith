# API promotion broker — outstanding authorization packages

These packages are prepared for owner/security review. They do not grant authorization. The supplied original ADR revision 2 checksum is verified, and an owner-provided artifact records **APPROVED WITH CONDITIONS** for architecture adoption, controlled implementation, and offline validation. The official register filing is still pending. **No numeric budget, hosting region, Azure resource, cloud test window, cleanup owner, or production change window is approved by this PR.** The IaC is deliberately compileable but gated so it cannot create resources.

## G1 — Independent security approval

Review [the security package](../security/API-PROMOTION-BROKER-SECURITY-REVIEW.md), [permission matrix](../security/API-PROMOTION-BROKER-PERMISSION-MATRIX.md), and [acceptance matrix](../security/API-PROMOTION-BROKER-ACCEPTANCE-MATRIX.md) at the exact final PR head. Required reviewer must be independent of implementation/release authors and explicitly accept or remediate the same-repository trust boundary, app-level write authority, out-of-band writer race, GitHub approval API behavior, audit retention/locking, and remaining cloud verification. No reviewer identity or approval is asserted here.

## G2 — Infrastructure and spending authorization

### Proposed resource inventory (all not provisioned)

| Component | Proposed design | Inputs still required |
|---|---|---|
| Broker control API | New ACA app and distinct UAMI in an approved existing environment | Exact environment ID, RG, region, ingress/network route, image digest, CPU/memory, min/max replicas, health contract. Current IaC uses internal ingress; no private GitHub Actions path is verified. The owner artifact provisionally accepts public HTTPS + strict OIDC as a design option, with final ingress/isolation reserved for security review. Choose one path before wiring. |
| Preparation worker | No ingress; distinct UAMI; preparation queue only | Image digest, sizing, replica limits, queue thresholds |
| Execution worker | No ingress; distinct UAMI; execution queue only | Image digest, sizing, one-at-a-time drain/concurrency policy, shutdown grace |
| Durable state | One private StorageV2 account with separate operations/replay tables and preparation/execution queues; OAuth only; shared keys/public access disabled | Region/redundancy SKU, private endpoint subnet and DNS zones, retention/cleanup, capacity/transaction assumptions |
| Audit | Private Blob container; append-only create permission; application requires verified locked immutability | Compliance-approved retention duration, legal hold policy, evidence size/volume, lifecycle/replication costs |
| Credential custody | Dedicated RBAC-mode Key Vault with private endpoint; only the control API and preparation worker receive `Key Vault Secrets User` at the exact shared GitHub App secret object. ACA uses a versioned reference; the RBAC grant covers all versions of that one object. Secret values never enter IaC. | Vault/secret names, region/network, private DNS, exact secret version, responsible custodian, purge/retention decision; verify Key Vault RBAC and ACA reference behavior in disposable Azure testing |
| Network | Existing ACA environment/VNet/subnet, private endpoints for Blob/Table/Queue/Key Vault, private DNS links | Verified VNet ownership, route/NSG/DNS evidence and whether endpoints already exist; do not duplicate |
| Image pull | Separate ACA UAMI with repository-conditioned reader at an independently verified registry/repository | ACR resource ID, repo name, ABAC mode/role definition and condition; no catalog reader unless evidence requires it |
| Monitoring | Redacted structured logs, availability/queue/operation alerts and budget notifications | Log Analytics workspace, data volume, retention, alert action group/on-call owner |

The existing production API image and published digest are not changed. The target app remains the fixed `ca-scrolith-api-sea-prod`. No new Container Apps environment is proposed. The actual approved hosting environment and whether it supports internal-only broker ingress must be verified before the template gate can be opened.

### Cost plan and proposed alerts (not a quote, hard cap, or spending approval)

Public price evidence was retrieved from the Microsoft Retail Prices API for `southeastasia` at `2026-12-15T04:04:39Z` (`currencyCode=USD`). The result includes meter names, units, retail prices, and effective dates. These are public list prices, not an account-specific quote; they do not establish which shared-resource meters will be charged incrementally. The official ACA billing page confirms per-second CPU/GiB and request charges, and that free grants are subscription-scoped. Do not subtract any grant until billing scope and remaining monthly use are verified.

**Illustrative sizing only:** one control app at 0.5 vCPU/1 GiB and two workers at 0.25 vCPU/0.5 GiB each; all minReplicas 0/maxReplicas 1. The numbers below exclude the shared environment baseline and all unpriced services.

| Cost component | Verified list-price basis / modeled quantity | Idle | One 2-hour supervised window | 730-hour sustained month |
|---|---|---:|---:|---:|
| ACA replica CPU and memory | Active: $0.000034/vCPU-second + $0.000004/GiB-second. Three replicas together at the illustrative sizes = $0.1512/hour while all are active. With minReplicas 0 and no replicas, replica compute is $0. | $0 replica compute | $0.30 if all three run the full two hours | $110.38 if all three run continuously |
| ACA external HTTP requests | $0.40 per million; first 2 million per subscription/month are free per ACA billing docs. Only requests from outside the ACA environment are billable; probe requests are not. | Usage-dependent | Usage-dependent | Usage-dependent |
| ACA environment meters | Retail API returned `Environment Private Endpoint`, `Environment Management Hour`, and `Environment Planned Maintenance Hour`, each $0.10/hour effective 2026-11-01. Each would be $73 for 730 hours if billed for that feature. Microsoft documents that private-endpoint and planned-maintenance management charges can apply in either plan and that multiple features can be additive. The exact meter-to-feature mapping, feature state, and attribution to the existing shared environment still require read-only inventory and billing confirmation; do not assume all three apply or sum them without evidence. The scaffold creates no new environment. | Existing baseline unknown | Potentially shared baseline; not automatically incremental | Up to $73 per verified applicable meter; $219 only as the three-meter sensitivity case |
| Premium ACR, if a new dedicated registry is selected | $1.6666 per day (~$50 per 30 days; ~$50.69 for 730 hours), plus $0.10/GiB-month for retained data; Microsoft lists 500 GiB included with Premium, subject to current SKU/account confirmation. | Fixed tier charge if registry is retained | A new registry would incur its fixed billing period even if apps are idle | ~$50.69 plus stored data above the included allowance |
| Blob/Table/Queue storage | SEA Hot LRS Blob first-tier observed at $0.0184/GiB-month; plus stored audit bytes, table/queue capacity, transactions, redundancy and replication. No request/retention volume is approved. | Unpriced | Unpriced; audit objects persist | Unpriced; 365-day retention remains proposed, not approved |
| Private endpoints and processing | Four proposed Storage/Key Vault endpoints times endpoint-hours plus direction-specific processed GB. The exact Southeast Asia Standard Private Link endpoint-hour and data-processing rates were not verified for this design, so these charges remain unpriced. | Unpriced | Unpriced | Unpriced; may be material and recurring |
| Key Vault | Standard operations $0.03 per 10,000 operations from the public price feed; secret reads/reference refresh volume and private network costs unknown. | Usage-dependent | Usage-dependent | Usage-dependent |
| Monitor/logs | Ingestion × selected table plan/rate, retention after included period, alerts/export. Workspace plan, billing discounts and log volume are unknown. Pricing page shows a billing-account-dependent 5 GB Analytics grant; do not assume it is available. | Unpriced | Unpriced | Unpriced; uncontrolled log volume can exceed compute charges |
| Runner, egress, DNS, and artifact storage | GitHub-hosted or private-runner minutes, plan allowances, cross-region egress, DNS, NAT/firewall, and retained artifacts all depend on the chosen path and account. | Unpriced | Unpriced | Unpriced |

**Modeled subtotal:** idle replica compute `$0`; two-hour all-active compute `$0.30`; sustained all-active compute plus a newly dedicated Premium ACR is about `$161.07/month` before storage, private endpoints, logs, egress, runner, or conditional environment meters. Add `$73/month` for each independently verified ACA environment meter that applies: the one-, two-, and three-meter sensitivity cases are approximately `$234.07`, `$307.07`, and `$380.07`. These are sensitivity cases, not an all-in estimate. The subtotal can exceed any proposed alert once unpriced items and actual SKU/billing rules are included.

**Proposed owner-review thresholds:** start with a `$400/month` alert on the dedicated broker resource group and a `$25` one-window alert, plus a separate alert/Cost Analysis watch for the shared ACA environment's actual billing scope. These are proposed notification thresholds only, not approved amounts or hard stops. Microsoft says cost data is typically delayed 8–24 hours and budgets do not stop resources. Because the shared environment and private-endpoint applicability are not priced, this proposal is not a GO for spending.

Required non-budget controls before any authorized test: min replicas 0/max 1; one in-flight execution and one PATCH per request; enforced request and concurrency limits; bounded queue depth/retention; explicit audit/storage size and retention limits; minimal log categories with an ingestion alert and retention; short-lived test window with an operator timer and verified scale-to-zero/cleanup; and alert recipients/on-call action. The code/package does not currently prove a hard dollar cap, and storage/log/network charges can continue after app replicas reach zero. A budget threshold alone is not a cost control.

| Remaining line item | Required exact quote input |
|---|---|
| ACA | Existing environment resource ID/profile, charge attribution, replicas/duty cycle and whether either environment meter applies |
| Private Link | Exact endpoint count/SKUs, region, each service subresource and monthly directional GB |
| Storage/audit | SKU/redundancy, expected request/retained bytes, replay/operation cardinality and locked retention period |
| ACR | Existing or new registry/SKU, stored image/SBOM/provenance bytes, pull volume and repository/network policy |
| Logs | Workspace, table plan, billing agreement/discount, measured bytes/day and retention |
| Runner/network | Private runner SKU/location/hours or public endpoint decision, egress route, data GB and CI plan allowances |

Before a final quote, use the current [Azure Pricing Calculator](https://azure.microsoft.com/pricing/calculator/) and Microsoft's [Retail Prices API](https://learn.microsoft.com/en-us/rest/api/cost-management/retail-prices/azure-retail-prices), recording retrieval time, effective date, meter, unit and currency. Reconcile list prices with the subscription billing agreement and existing Cost Management actuals. **Owner decisions required:** final ingress; exact existing environment and cost attribution; region/RG; sizing and limits; storage/redundancy/retention; ACR; log plan; the alert thresholds; operations, test and cleanup owners. Until then: no Azure what-if/apply, resource creation, cloud test, or spending.

Pricing sources: [Container Apps billing](https://learn.microsoft.com/azure/container-apps/billing), [Container Apps ingress](https://learn.microsoft.com/en-us/azure/container-apps/ingress-overview), [Container Apps networking](https://learn.microsoft.com/azure/container-apps/networking), [Private Link pricing](https://azure.microsoft.com/en-us/pricing/details/private-link/), [Private Link cost model](https://learn.microsoft.com/en-us/azure/private-link/private-link-cost-optimization), [Azure Monitor pricing](https://azure.microsoft.com/en-us/pricing/details/monitor/), and [ACR SKU limits](https://learn.microsoft.com/en-us/azure/container-registry/container-registry-skus). Azure's budget guidance states that budget alerts notify but do not affect resources or stop consumption: [Create and manage budgets](https://learn.microsoft.com/en-us/azure/cost-management-billing/costs/tutorial-acm-create-budgets).

## G3 — Disposable cloud test authorization

No disposable scope has been selected. Before any test, owner must authorize a nonproduction subscription/resource group; identify the private ACA environment and VNet route; approve the exact image digests; specify the run start/end and spend ceiling; name the test and cleanup owners; specify synthetic inputs; approve evidence redaction/retention; and authorize only the listed identities/operations. Acceptance must include denied cross-table/queue/blob/API/registry actions, exact OIDC/approval checks, replay and queue recovery, one PATCH, uncertain-result reconciliation, app baseline preservation, health, and immutable audit. Test cleanup must remove only task-owned resources and verify their deletion. No candidate database or production service may be used.

## G4 — Future production readiness and promotion

Future request must reference only the published image above, after fresh scan/provenance review. Required: fresh read-only full API baseline with no secret values; image pull/readiness validation; DB forward-compatibility evidence; exact promotion workflow SHA and protected environments; independently verified reviewer IDs; broker image and role pins; locked audit policy; private runtime reachability; concurrency/change freeze; actual health endpoint contract; cost/monitoring/on-call decision; and approved change window. The production promotion request must be generated from the live baseline and expire quickly. A failed/ambiguous update is read-only reconciled; rollback is a separate reviewed exact-request operation and separate approval.

**Current disposition:** G1–G4 are pending. The only next authorized step is independent source/security review of the draft PR and owner filing/decision actions—not provisioning or production execution.

## G5 — Decision and approval ownership

| Decision/evidence | Required authority | Required record before proceeding |
|---|---|---|
| Architecture adoption and engineering scope | Project Owner | Official register URL/ID and owner-controlled filing of the original ADR/approval artifact. The supplied artifact records conditional approval; register adoption is not evidenced. |
| Trust boundary, residual app-write race, ingress, OIDC/approval contract, audit privacy/retention | Independent Security Owner | Exact final source SHA; explicit approve/conditions/change request; reviewer identity and durable record. The owner decision sheet is unsigned and does not satisfy this review. |
| Resource inventory, network, identities, Azure role definitions/assignments, and billing | Authorized Azure/platform administrator plus resource/security owner | Read-only verified IDs/scopes and account quote, then separately approved change window and exact allowed operations. No Azure command has been run for this proposal. |
| Database/runtime compatibility and health contract | Application owner and DBA | Fresh read-only evidence for the preserved API image and schema compatibility; exact readiness/serving assertions and rollback reference. No DB connection was made. |
| Disposable cloud test | Project/resource owner and Security Owner | Exact nonproduction scope, private runner path, allowed operations, synthetic fixture, spending alert/limits, time window, evidence retention, cleanup owner/deadline. Cloud test remains unauthorized. |
| Per-request production promotion and recovery | Protected environment approver, independent of initiator | Frozen request hash, current baseline, image/evidence identity, change window/single-writer coordinator, health threshold and separate rollback request/approval. The completed publication approval is not reusable. |

## Proposed sequence after approvals (not authorization)

1. File/verify the ADR in the official owner-controlled register; obtain independent security disposition of the exact PR/source.
2. Establish a separately governed broker source/release boundary and resolve the internal-versus-public OIDC ingress path. Keep all pins `UNVERIFIED` until read-only evidence proves the identity and exact scopes.
3. Complete the account-specific quote, resource/usage limits, alert scope, operation window and cleanup plan. If any material line item remains unbounded or the owner needs a hard spending cap that cannot be enforced, stop before resource creation.
4. Submit a separately reviewed infrastructure proposal and inspect a fresh what-if; no current template gate is open and no what-if/apply was run in this task.
5. With explicit disposable-test approval, run offline-to-cloud acceptance in the isolated scope; record positive and negative permissions, queue recovery, audit lock, private reachability, readiness and cleanup.
6. Only after reviewed implementation, identity/infrastructure verification, health/DB evidence, operational freeze, exact request, and a new protected approval may the broker promote the preserved immutable image. Any rollback is a separately authorized operation.
