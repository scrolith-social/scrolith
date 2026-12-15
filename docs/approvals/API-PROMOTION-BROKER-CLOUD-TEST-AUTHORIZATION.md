# API promotion broker — disposable cloud-test authorization package

**Status:** NOT AUTHORIZED. This is a proposal, not a cloud deployment plan approved for execution. No Azure command, resource, role, secret, job, network change or live API test was performed.

## Scope and production isolation

Test the runtime against a synthetic Container App and synthetic GitHub run/artifact evidence in a dedicated non-production Azure subscription. Do not use the production subscription, production ACR, `ca-scrolith-api-sea-prod`, production database, production Key Vault, production workflows/environments, production approval identities, published production API image, or production user data.

The current runtime is not safe for this test: `contract.mjs` fixes the API target to the production app and `runtime-config.mjs` requires the production subscription. Do not override this through an environment variable or alter the production pin. Before cloud testing, produce a separate, reviewed test-only source build with a compile-time target pin to the synthetic API resource, assert by tests that its ARM client cannot address the production app/subscription, scan its exact immutable image, and ensure no production identity or secret is available to that build. Keep that source and image distinct from the production broker candidate.

## Proposed scope and names (all pending owner assignment)

| Input | Proposal / requested owner evidence |
|---|---|
| Azure subscription | Dedicated non-production subscription owned by Scrolith. ID, tenant and billing scope **UNVERIFIED**; do not substitute the known production subscription. |
| Resource group | Proposed `rg-scrolith-api-broker-rehearsal-20261215`; confirm exact name, subscription and responsible owner before use. |
| Region | Southeast Asia is a planning assumption only. The platform owner must confirm region, service availability, data residency and price. |
| ACA environment | Dedicated or already-approved isolated environment in the test VNet; exact environment ID, network profile and cost attribution **UNVERIFIED**. Do not reuse a production or unrelated candidate environment. |
| Synthetic target | Proposed app `ca-scrolith-api-broker-target-test`, with no production settings/data. Its exact ARM ID must be source-pinned in the test-only build. |
| Broker apps | Control API, preparation worker and execution worker as separate private ACA apps; workers have no ingress. Keep min replicas 0/max 1 and one execution at a time for the bounded test. |
| Test images | Immutable OCI digests built from separately reviewed source. No production image or tag is accepted as provenance. A dedicated test repository/registry and repository-scoped roles must be approved; none is verified or created. |
| Private operator path | Internal ingress plus an authorized, patched, time-limited VNet runner. GitHub-hosted runners cannot be assumed to reach the internal route. Runner identity, patching, route/DNS, access lifetime and cleanup owner are **UNVERIFIED**. |

## Identities and minimum intended scopes

All identities and role definitions below are proposals. Create none without a separate approved change plan and independent read-back.

| Identity | Test-only permission proposal | Explicit deny boundary |
|---|---|---|
| `uami-broker-test-control` | Read fixed GitHub test evidence; read/write required operation table entities; add replay entries; send to named preparation/execution queues; read synthetic target; read exact versioned GitHub App test key and approval verification public key; create-only audit append and locked-policy read | No production RG/subscription/app, secrets other than exact test objects, role management, delete, ACR write, production GitHub environments or database access |
| `uami-broker-test-preparation` | Read GitHub synthetic run/artifact, operation state, process preparation queue, read synthetic target, exact test GitHub App key, append audit | No execution queue, API write, production objects, unrelated secrets or delete |
| `uami-broker-test-execution` | Process only execution queue; operation entity read/write; read/write only the exact synthetic target app; create-only audit append | No production app, app deletion, identity/role management, database, Key Vault or registry writer |
| `uami-broker-test-image-pull` | Repository-conditioned reader for the exact broker test repository | No writer, delete, catalog listing unless proven necessary, or any production registry |
| Test workflow caller | `contents: read`, OIDC only for the test environment/subject; no production environment or Azure role | No secrets in PR jobs, no production OIDC claims, no workflow dispatch authority beyond the separately approved test workflow |

Before test, run negative authorization cases for each scope: wrong table, queue, blob container, Key Vault secret, API resource, and ACR repository must be denied. Azure `Microsoft.App/containerApps/write` is not field-scoped; the tested code's image-only patch is not an IAM boundary.

## Data, network, and retention

- Dedicated StorageV2 account with separate operation/replay tables, preparation/execution queues and audit container; private endpoints/DNS; shared keys and public blob access off; OAuth only.
- Dedicated RBAC-mode Key Vault with synthetic test-only versioned values. Keep all test key values outside source, shell arguments, logs and artifacts. Verify only object names/version IDs and permission results.
- Internal ACA ingress, no public worker endpoints, no inbound from unapproved networks. Restrict outbound egress to required GitHub and Azure endpoints; record DNS/NSG/firewall evidence.
- Use synthetic publication metadata and a synthetic API target. Never use real user rows or production release artifacts.
- The runtime requires a locked immutable audit-retention policy. Compliance/security owner must choose a test retention duration and delayed cleanup schedule. A locked policy may prevent deletion when the test ends; preserve and price that residual storage until retention expires. Do not invent a retention period or attempt to remove a locked object.

## Cost, test window, operator and cleanup

The current decision package has a public-list-price illustration retrieved 2026-12-15 for Southeast Asia: three ACA replicas at the illustrative sizes cost about `$0.30` if all run for two hours; sustained replica compute plus a newly dedicated Premium ACR is about `$161.07/month`, before storage, private endpoints, logs, egress, runner and potentially applicable ACA environment meters. The one/two/three-meter ACA sensitivity cases are `$234.07/$307.07/$380.07` monthly. These are not an account-specific quote and leave material charges unpriced; the production subscription is not a test scope.

**Maximum total spend authorization requested:** **Not yet numerically determinable; no amount is requested for execution or approved.** The exact subscription, ACA environment billing, private endpoint SKU/count, storage/ACR choice, audit retention, logs, runner, egress and negotiated pricing are unresolved. The prior `$25` one-window and `$400/month` thresholds are notification proposals only; Azure budgets do not stop charges. The owner must obtain an account-specific worksheet and then enter an explicit maximum total commitment (including baseline/shared meters and post-test retention) before authorizing any billable work. If charges cannot be bounded, do not run the test.

**Proposed window for owner approval:** one run of at most 2 hours, with task-owned compute stopped/scale-to-zero by the deadline and cleanup verified within 30 minutes after test end. Exact UTC start/end, named operator, named cleanup owner, spending approval, alert recipients, evidence retention and cleanup completion deadline must be recorded before launch. None is approved by this package.

Cleanup must stop only test-owned apps/runner, revoke only temporary test permissions after confirming dependent workloads are stopped, remove task-owned ephemeral resources, verify absence by exact resource IDs, and retain evidence/storage only as required by the approved lock policy. Report actual cost from Cost Management after billing data settles; do not interpret an alert as a hard cap.

## Acceptance cases and evidence

1. Correct test OIDC issuer/audience/subject/workflow/ref/environment and denial for each mismatch, expired token, replay and unapproved job.
2. Request includes the exact synthetic target baseline and approved immutable image digest; request hash is canonical, expires, and cannot be changed after approval.
3. Approval signature is cryptographically verified, binds the exact request/run/attempt/check/environment/reviewer, rejects the initiator, stale check, wrong hash, wrong key ID and altered payload.
4. Prepare/execute/status capability separation and negative role-assignment tests pass.
5. Queue retry, duplicate delivery, lease loss, process restart, outbox recovery and shutdown cannot issue more than one target PATCH for the approved request.
6. Target app patch changes only its intended container image; baseline diff, serving revision, digest, traffic and ready endpoint are verified. A concurrent external writer is deliberately simulated and must trigger reconciliation; document that the race is detected but not prevented without a tested conditional-write or freeze control.
7. Locked audit readiness fails closed; successful operation appends one immutable redacted record; no secrets, tokens, app settings or raw ARM/GitHub payloads appear in logs/evidence.
8. Private network path, DNS, runner access and failed public/unauthorized access are verified.
9. Cleanup and remaining retention charges are recorded.

Artifacts must contain only source SHA, immutable image digest, scan/SBOM/provenance references, redacted test results, resource IDs, role/scope read-back, request hashes and UTC event times. Never retain tokens, secret values, private keys, request bodies or unrelated app data.

## Required owner actions before any cloud test

1. Appoint the security owner, Azure subscription/platform owner, operator and cleanup owner.
2. Provide the dedicated nonproduction subscription/tenant and approved resource group, private ACA environment/VNet path, and current account-specific price/billing evidence.
3. Approve the test-only source target variant, test image digests, exact identities/roles, OIDC environment claims, storage/retention model, maximum total spend, test window and evidence handling.
4. Obtain the separate independent security decision and official ADR register filing receipt.
5. Authorize one exact test execution window. Until each approval is recorded, no resources are created or started.
