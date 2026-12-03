# KYC candidate image and acceptance runbook

**Current decision: NO-GO for candidate provisioning, image publication, and upload acceptance.**
This document describes a reviewable candidate-only path. No candidate app, role
assignment, image, database role, secret, runner, or deployment was created by
this change. Production resources, settings, traffic, AI flags, and secrets were
not accessed or changed.

## Scope and immutable source

The candidate acceptance source is pinned to:

- Root/API/migrator/scanner source: `eee4fa18f3a84d554aadea5ac0b2073f0dd51efb`
- Frontend `geezle` submodule: `4ba640f1ce7eb5fd6eda81030d4567e0ca4feb9e`
- Registry: `scrolithkycpr179cand20261203.azurecr.io`
- Registry resource ID: `/subscriptions/d256e51d-950a-4141-9209-462302844a14/resourceGroups/rg-scrolith-kyc-pr179-candidate-20261127/providers/Microsoft.ContainerRegistry/registries/scrolithkycpr179cand20261203`

The workflow must verify the root SHA and gitlink before any build. It builds
from the exact source commit, uses `linux/amd64` and `--no-cache`, and records
the root parent list, submodule SHA, Dockerfile hash, Buildx metadata, local
image config digest, and a source-to-image provenance record. The Redis image
is mirrored from an immutable upstream digest rather than rebuilt; its upstream
digest is recorded as its source provenance.

The six required candidate repositories are:

| Image | Candidate repository |
|---|---|
| API runtime | `scrolith/kyc-api` |
| Migrator | `scrolith/kyc-migrator` |
| Frontend | `scrolith/kyc-frontend-candidate` |
| ClamAV | `scrolith/clamav` |
| mTLS bridge | `scrolith/clamav-tls-bridge` |
| Redis | `scrolith/kyc-redis` |

No image digest or scan result is claimed yet. As checked on 2026-12-03, PR #210
is open without an independent approval and has not merged. It targets `main`, has
head `bcaa6d502ddd5bfbc4adae03137996e01985d625`, and has no recorded reviews. Its
ordinary frontend/build checks passed, while the manual deployment jobs were
skipped. The independent-review gate remains closed. The new
`.github/workflows/kyc-candidate-six-image-release.yml` first requires PR #210
to be merged to `main` and an independent approval on its final head. Do not
dispatch PR #210's manual image workflow or this six-image workflow until that
gate is met, and re-check the live PR state before dispatch. PR #201 also remains
a draft; the source pins above do not assert that its application changes are
merged.

The workflow refreshes Trivy data, scans all six local images, all applicable
Dockerfiles, and the exact pinned source with `UNKNOWN,LOW,MEDIUM,HIGH,CRITICAL`,
`--exit-code 1`, and `/dev/null` as the ignore file. It retains redacted reports,
SBOMs, scanner/database metadata, and build provenance as artifacts. Raw reports
and logs remain in a mode-0700 ephemeral directory and are never uploaded. The
protected publisher downloads the exact scanned archives, checks their local
config digests, pushes only to this candidate registry, verifies each immutable
manifest digest/config digest, then scans each exact `repository@sha256:digest`
again. A finding or failed scan blocks completion; findings are not suppressed.

The workflow is manual and main-only. `publish_images` defaults to `false`.
Build/scan uses only `contents: read`; it has no cloud identity or deployment
secrets. It builds API, migrator, frontend, ClamAV, mTLS bridge, and pinned Redis
for `linux/amd64` from the exact source. It refreshes Trivy data and runs
unsuppressed vulnerability, misconfiguration, and secret scans for images,
Dockerfiles, and source. It records each image's local config digest, Buildx
metadata, SBOM, source SHA, frontend gitlink, and source-to-image provenance.
Redacted scan/build evidence is retained for 14 days; the scanned image archives
are retained for one day only after all local scans pass. Raw reports and logs
stay in a private mode-0700 runner directory and are never uploaded.

Publishing is a separate opt-in job behind the protected
`kyc-candidate-image` GitHub environment. It requests only `contents: read` and
`id-token: write`. It compares the environment's `AZURE_CLIENT_ID`,
`AZURE_TENANT_ID`, and `AZURE_SUBSCRIPTION_ID` to source-pinned values before
Azure login, verifies the authenticated service principal, exact registry
resource ID, ABAC mode, and role assignments, and exchanges an Entra token
directly with ACR. A mode-0600 temporary Docker auth file is removed on exit.
Only the six approved candidate repositories are accepted. The publisher has
no delete permission, registry admin access, production target, or deployment
step. It verifies each pushed manifest/config digest and scans each exact
immutable ACR digest again without suppressions. A remote-scan failure blocks
success; any candidate image already pushed remains in the isolated ACR for
operator review because the publisher has no delete permission.

## Verified candidate inventory and required access

The read-only resource-group inventory was refreshed on 2026-12-03 for subscription
`d256e51d-950a-4141-9209-462302844a14`, tenant
`3d2dc6a0-4ad4-4fa4-8c11-7a26b6bc99e5`, found the following candidate resources:

| Resource | Last verified state |
|---|---|
| Resource group | `rg-scrolith-kyc-pr179-candidate-20261127` |
| Container Apps environment | `cae-kyc-pr179-cand-20261127`, internal, Consumption-only, `Succeeded`; default domain `greenstone-a48e47cf.southeastasia.azurecontainerapps.io` |
| VNet | `vnet-kyc-pr179-cand-20261127`, with `owner-browser-vm` and `private-endpoints` subnets |
| PostgreSQL | `scrolithkycpg179sea27`, PostgreSQL 17, private, Ready, no HA |
| Blob | `scrolithkycpr179b27`, Standard LRS, private/default-deny |
| ACR | `scrolithkycpr179cand20261203`, Southeast Asia, Basic, admin user disabled, `AbacRepositoryPermissions`; repository contents were not read in this check |
| Candidate API/frontend/scanner apps and private browser runner | Not present at time of inspection |

Recheck this inventory and the ACR mode immediately before any separately
approved what-if or provisioning. The existing candidate API hostname
`ca-kyc-pr179-api-cand.greenstone-a48e47cf.southeastasia.azurecontainerapps.io`
does not currently resolve to a deployed candidate app. Do not issue a signup
URL before the API and frontend are healthy and reachable from an approved
private runner.

The existing publisher UAMI is
`id-kyc-pr179-acr-build-accept` (client ID
`761db167-7467-4f7b-9a21-94714f222a2d`, principal ID
`02506bba-1855-46e7-b0c1-211f786afd53`). Its GitHub OIDC federation is pinned to
the `kyc-candidate-image` environment. The existing pull UAMI is
`id-kyc-pr179-acr-pull-accept` (principal ID
`3a197359-d05d-41dc-ad08-e58252335c44`). GitHub environment variable names are
`AZURE_CLIENT_ID`, `AZURE_TENANT_ID`, and `AZURE_SUBSCRIPTION_ID`; their values
were not retrieved for this change. The workflow compares them to the exact
source pins before login.

The last observed ABAC assignments allow only
`scrolith/kyc-frontend-candidate`. The Bicep proposal updates the existing
candidate pull `Container Registry Repository Reader` assignment and publisher
`Container Registry Repository Writer` assignment, condition version 2.0, to
the six repositories listed above. Writer has no delete permission. It also
proposes built-in `Reader` at the exact candidate ACR scope for the publisher,
so its preflight can read registry metadata and scoped role assignments before
requesting an ACR token. That role has `*/read` control-plane actions and no
dataActions; it is not a repository data reader. These are proposed changes,
not applied changes. The proposal is gated by
`configureCandidateAcrRepositoryAccess=true` and the explicit acknowledgment
`UPDATE_KYC_CANDIDATE_ACR_ABAC`. Do not apply it without independent review and
owner authorization. No registry-wide `AcrPush`, admin user, or delete role is
proposed.

The six-image workflow verifies ABAC mode, exact registry resource ID, the
publisher service-principal account, the existing writer assignment and its
exact condition, the pull-reader assignment, and the publisher's exact-scope
metadata Reader assignment. Missing/mismatched assignments block publishing.
An operator applying the gated Bicep role changes needs narrowly scoped
authorization to update role assignments at this candidate ACR; the GitHub
publisher does not receive role-assignment write access.
The built-in `Reader` assignment is control-plane metadata access across this
one ACR, not repository data access. It is explicitly disclosed and gated with
the repository-role update; do not apply it without independent approval. If
the owner declines that read-only role, the workflow's live role-assignment
preflight must remain blocked rather than being skipped.

## Candidate deployment boundary

The Bicep wrapper pins the resource group, environment, VNet, existing
PostgreSQL server, Blob account, ACR, and candidate environment domain. It
defaults to `deployWorkloads=false`. Workloads require the separate
`DEPLOY_KYC_CANDIDATE_WORKLOADS` acknowledgment, all six 64-character digest
inputs, the exact root/frontend source pins, versioned Key Vault secret URIs,
and the separately gated ACR repository permission change. Images are referenced
by immutable ACR digest, never tag.

The proposed deployment keeps the frontend and API accessible only inside the
internal environment and restricted to the browser subnet. The scanner is
internal, reached through the project mTLS bridge; scanner-unavailable behavior
remains fail-closed. PostgreSQL and Blob references must point only to the
candidate resources. Key Vault reference names/URIs are metadata; secret values
must be provisioned through the approved secure process and must not enter
parameter files, command arguments, logs, artifacts, or Git. Candidate database
runtime/migrator roles and migrations still require a separate candidate-only
review and validation; production role scripts are not a candidate setup guide.

The current inventory also contains three candidate Key Vaults and their
private endpoints. Supply those existing vault names only if a fresh what-if
shows no unexpected replacement or security-setting change; parameter names do
not make an existing resource read-only. The template must preserve the shared
environment, VNet, PostgreSQL, Blob, ACR, identities, Key Vaults, and endpoints.

Run local parameter validation and Bicep compilation before reviewing a fresh
ARM what-if. No what-if or deployment has been run by this change. The what-if
must be reviewed line by line and must show only the
named candidate resource group and approved candidate changes. Stop on any
production resource, unrelated resource group, unexpected replacement,
deletion, or unapproved role change. A what-if is not an authorization to apply.

## Acceptance plan — not run

Use synthetic accounts and synthetic files only. No temporary private browser
runner is present. It must have no public IP or public ingress and must use
an owner-approved time-limited access path into the existing `owner-browser-vm`
subnet. Include the runner's VM, OS disk, access path, monitoring, and cleanup in
the cost review. No public signup URL is allowed.

Before account creation, validate candidate signup, Human Verification, email
delivery/test-mail path, and session behavior without production settings or
credentials. The owner creates the synthetic account and records consent using
the supported flow; automation must not fabricate consent.

| Case | Required evidence | Status |
|---|---|---|
| Clean synthetic KYC upload | Authenticated upload succeeds; scanner accepts the validated bytes before creating a KYC document row or writing any Blob; private object and status survive reload; no public URL is returned. | Not run; candidate API/frontend/runner absent. |
| Profile photo | Synthetic image upload succeeds; correct synthetic user's avatar reference persists and displays after a full reload. | Not run; candidate API/frontend/runner absent. |
| EICAR | Malware test file is rejected before retention; no Blob or retrievable database reference remains. | Not run in candidate. |
| Scanner outage | Request fails closed; no Blob and no KYC document reference is retained. | Not run in candidate. |
| mTLS and network boundary | Valid API client certificate succeeds; invalid/missing/wrong-CA/wrong-host clients fail; scanner is private and API uses TLS. | Not run. |
| Probes and signature reload | Startup/readiness/liveness reflect scanner health; reload changes the reported signature version without accepting uploads while unready. | Not run. |
| Concurrency/capacity | Test bounded parallel uploads and the rejected excess request; record API/ClamAV/bridge peak memory, latency, restarts and OOMs. | Not run. |

Existing source-level tests cover scan-before-persist and fail-closed
no-persistence behavior; they are not authenticated HTTP/Blob/database
acceptance. No authenticated candidate acceptance has passed.

## Cost and cleanup approval — blocking

An account-specific estimate has **not** been established. On 2026-12-03 the
local Azure CLI could not load the Cost Management extension because of a local
permissions error in cached CLI extension metadata. An earlier Cost Management
query returned an invalid-dataset response, and the ACR usage query returned no
usable usage data. These are tooling/evidence failures, not a cost of zero.
Public list prices or a template resource count do not establish this
subscription's current rates, discounts, existing usage, and billed consumption.
The billing owner must provide a Cost Analysis/Usage export or approved estimate
for the exact 24-hour test window and a 730-hour month before provisioning.

The estimate must include existing baseline and incremental costs for the
Consumption Container Apps environment and candidate API/frontend/scanner
replicas; three existing Key Vaults and their use; three existing private
endpoints and processing; private DNS; PostgreSQL server/storage/backups and
added database use; Blob capacity,
operations and egress; Basic ACR image storage and retention; ClamAV signature
egress; Log Analytics ingestion/retention; and the private browser runner,
disk, access path, monitoring, and its network traffic. Include image/SBOM
artifact retention and one-day publisher artifacts. The cost approval must
state both one-day incremental and full-month incremental totals plus the
existing-resource baseline.

**Proposed owner decision, not approved:** authorize no more than **USD $200
total incremental spend for a 24-hour acceptance window**, with alerts at
$100/$150/$200 and an operator shutdown deadline no later than **2026-12-10
23:59 Singapore time**. If the
window starts later, replace this date with an owner-approved date before
provisioning. Azure budgets/alerts are not hard spending stops; the operator
must actively stop candidate apps and runner at the approved deadline and
remove only verified task-owned temporary resources. Do not start if the
account-specific estimate or credible usage is above the approved amount or if
variable charges are unbounded. No estimate currently proves that this proposal
fits the budget.

The owner must also approve the runner access method, cleanup operator, and
cleanup date. Key Vault soft-delete/purge-protection retention must be included
in cleanup planning. Preserve the existing environment, VNet, PostgreSQL server,
Blob account, and registry during cleanup.

## Rollback and stop conditions

Stop before publication or provisioning if PR #210 lacks exact-head independent
approval/merge, the source pins do not match, the registry or role conditions
differ, a scan has findings or fails, an immutable digest is unavailable, the
candidate database role process is unreviewed, the private runner or secure
access is missing, the account-specific cost estimate is absent, or owner
spending/cleanup authorization is missing.

For candidate-only runtime failure, block access from the browser subnet, stop
the candidate apps/job and runner, preserve redacted evidence, and do not route
to production or use an older/unscanned image. A prior candidate revision can
be restored only if its image digest has its own accepted scan evidence. Remove
only resources created by the reviewed candidate plan after verifying ownership;
never remove the shared existing environment, VNet, PostgreSQL server, Blob
account, or ACR under this runbook.

## Official references

- [Container Apps ingress](https://learn.microsoft.com/en-us/azure/container-apps/ingress-how-to)
- [Container Apps communication](https://learn.microsoft.com/en-us/azure/container-apps/connect-apps)
- [Container Apps Key Vault references](https://learn.microsoft.com/en-us/azure/container-apps/manage-secrets)
- [ACR ABAC repository permissions](https://learn.microsoft.com/en-us/azure/container-registry/container-registry-rbac-abac-repository-permissions)
- [ACR built-in roles](https://learn.microsoft.com/en-us/azure/container-registry/container-registry-rbac-built-in-roles-overview)
- [Private endpoints for Azure Storage](https://learn.microsoft.com/en-us/azure/storage/common/storage-private-endpoints)
- [Container Apps billing](https://learn.microsoft.com/en-us/azure/container-apps/billing)
- [PostgreSQL Flexible Server private networking](https://learn.microsoft.com/en-us/azure/postgresql/network/concepts-networking-private)
- [Cost Management Query API](https://learn.microsoft.com/en-us/rest/api/cost-management/query/usage?tabs=HTTP&view=rest-cost-management-2023-03-01)
