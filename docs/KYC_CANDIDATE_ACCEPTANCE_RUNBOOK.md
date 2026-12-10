# KYC private candidate acceptance runbook

**Status: NO-GO for authenticated acceptance traffic.** This is an operator
plan for review only. No Azure resource, secret, database, app, image, or traffic
was changed for this PR. Do not treat successful template compilation or the
existing frontend scan as a completed candidate deployment.

## Scope and pinned source

This plan is limited to the isolated KYC candidate resources in subscription
`d256e51d-950a-4141-9209-462302844a14`, tenant
`3d2dc6a0-4ad4-4fa4-8c11-7a26b6bc99e5`, and resource group
`rg-scrolith-kyc-pr179-candidate-20261127`. It must not call the production API,
database, Redis, storage, DNS, or identity. The subscription's production apps
and the separate Scrolitha candidate are out of scope.

The approved application root is `c45ae40c8f054abd35c8698f838056be9122663d`;
the frontend gitlink is `4ba640f1ce7eb5fd6eda81030d4567e0ca4feb9e`. The
candidate integration tip is `4443d68e78064dcb03af64f622bb8503bcd8c52b`; it
is a separate integration commit and must not be reported as the immutable
application-root pin. This proposal additionally integrates the verified
`backend/main` database CA and Redis changes and the scoped runtime-role and
community-metrics follow-ups. Record both application-root and integration
source identities in build provenance. Do not silently repin either source.
The previously pinned frontend
digest `sha256:00e028b491ebf5befc62c480739db4f6884956a282f6d05e8870030bbd5daf6f`
was built from older frontend source and is not evidence for PR #201. The PR #201
frontend image must be built and scanned from the exact submodule commit above.
Its immutable digest is not yet recorded; the deployment template and parameter
validator now require that digest plus the exact source commit. Do not use a tag
or the older digest. The frontend source allows only the candidate API host
`ca-kyc-pr179-api-cand.greenstone-a48e47cf.southeastasia.azurecontainerapps.io`.
The template output must match that exact origin before a browser test; if the
existing environment's default domain has changed, this frontend image is not
usable and must be rebuilt, reviewed, and scanned.

## Owner-reported database checks and current blocker (2026-12-06)

From the private browser VM, the owner reports a successful PostgreSQL 17.11
connection to the candidate server's canonical hostname using
`sslmode=verify-full`; the session reported TLS 1.3. The pinned first-launch
`preflight.sql` completed successfully and reported no public application
objects.

The first two executions of the previous `bootstrap-roles.sql` stopped at its
membership guard. A diagnostic transaction created the four candidate role
names and found four PostgreSQL 17 automatic memberships from `kycbootstrap`,
each granted by `azuresu` (`rolsuper=true`) with `ADMIN TRUE, INHERIT FALSE,
SET FALSE`. A separate catalog check confirmed `kycbootstrap` has
`CREATEROLE`, is not a superuser, and is a member of `azure_pg_admin`. The
transaction ended with an explicit `ROLLBACK`, and the subsequent catalog
check showed all four names absent and no memberships. No application
roles/ACLs persisted; no migration, role password, Key Vault secret, workload,
or traffic change occurred.

The SQL correction is under review. It accounts for only the four server-
generated creator memberships, while continuing to require the two exact
application login/group links and to reject any other membership. The corrected
PG17 harness models an Azure-like CREATEROLE administrator. **Do not run the
older bootstrap file again.** After the correction is reviewed and merged,
download the scripts from the exact merge commit, repeat the read-only preflight,
and follow the updated database readiness guide. This finding is separate from
the remaining image, secret, workload, and authenticated acceptance gates below.

## Verified starting inventory

The read-only inventory checked for this change found:

| Candidate resource | Observed state |
|---|---|
| Container Apps environment `cae-kyc-pr179-cand-20261127` | `Succeeded`, internal, Consumption only; default domain `greenstone-a48e47cf.southeastasia.azurecontainerapps.io` |
| VNet `vnet-kyc-pr179-cand-20261127` | Exists; includes `owner-browser-vm` and private-endpoint subnets |
| PostgreSQL Flexible Server `scrolithkycpg179sea27` | PostgreSQL 17, Ready, private network, no public access; existing candidate server |
| Blob account `scrolithkycpr179b27` | Standard LRS, public access disabled, default-deny network, existing private endpoint |
| Candidate ACR `scrolithkyccand20261126` | Basic, legacy registry mode; located in separate resource group `rg-scrolith-kyc-private-candidate-20261126`; its previously observed frontend digest is stale for PR #201 |
| Candidate API, frontend, scanner apps and migrator job | No Container Apps or jobs exist in the candidate resource group |
| Private browser VM | Existing VM `vm-kyc-pr179-browser-20261205`, Linux `Standard_FX2ms_v2`, provisioning `Succeeded`, power state `running`; its NIC is attached to `vnet-kyc-pr179-cand-20261127/subnets/owner-browser-vm` |

Accordingly, the baked API hostname does **not** currently identify a running
candidate API, and no candidate scanner is present. Do not send a signup URL
or begin acceptance requests until the candidate apps are deployed, healthy,
reachable from the existing VM through an owner-approved private browser
session, and confirmed not to route to production. The VM's existence and
subnet attachment are inventory facts; they do not establish that a browser
runner session is configured or that any application endpoint is reachable.

### Private connectivity evidence

The recorded candidate-network check confirms the VM and its NIC's
`owner-browser-vm` subnet attachment. The owner additionally reports successful
libpq `verify-full` validation from that VM with the matching test hostname and
trusted CA, and rejection when the hostname did not match the server
certificate. This is owner-reported client-side TLS evidence; raw command
output and certificate material are not included here. It does not verify
password authentication, candidate Azure secret configuration, or the API's
Prisma clients. A read-only guest DNS/TCP probe specifically to the candidate
PostgreSQL private endpoint did not return a retained result, so candidate DNS
resolution and TCP 5432 connectivity remain **unverified** here unless the
owner's libpq test is separately tied to that exact endpoint.
The previously reported `job-pg-private-preflight` DNS/TCP success was for a
different production Container Apps environment and is not evidence for this
candidate VNet. Before any candidate database operation, the owner must run and
retain a redacted private-path check from the existing VM: resolve the exact
candidate PostgreSQL FQDN, test TCP 5432, and then prove PostgreSQL TLS
`verify-full` using the approved CA and canonical hostname. Do not run SQL or
put credentials in the probe. A DNS/TCP pass alone is not certificate or
database-authentication validation. The exact Prisma CLI and Node runtime TLS
matrix is tracked separately in
[`KYC_CANDIDATE_DATABASE_SECRET_READINESS.md`](KYC_CANDIDATE_DATABASE_SECRET_READINESS.md);
it uses only disposable local PostgreSQL, not this Azure candidate server.

The current task's deployment boundary permits resource changes only in
`rg-scrolith-kyc-pr179-candidate-20261127`. Building/pushing images to the
candidate ACR would modify a registry in a different resource group. Do not
publish there or deploy workloads until the owner separately authorizes that
registry scope or supplies a candidate registry inside the approved resource
group. The current ACR is also in legacy permission mode; do not change its
permission mode as part of this acceptance task.

## Upload retention behavior included in this PR

The baseline upload path stored bytes under `kyc/quarantine/` before scanning
and retained infected bytes under `kyc/rejected/`. This PR changes
`geezle-backend/src/services/kyc/kyc.upload.service.ts` to scan validated bytes
before creating a KYC document row or writing any Blob. A production scanner
outage returns HTTP 503; an infected verdict returns HTTP 422. Neither path
creates a document row or writes to quarantine, clean, or rejected storage. A
clean verdict continues through the existing private quarantine, normalization,
promotion, and document flow. The non-production deferred-scan behavior remains
behind the existing non-production-only fail-open policy; the candidate API
must run with `NODE_ENV=production` and `CLAMAV_FAIL_OPEN=false`.

Focused unit regressions cover clean acceptance, infected rejection, and
scanner-outage rejection, asserting that the latter two do not call the Blob or
document persistence operations. These are source-level tests, not HTTP or
Azure-storage acceptance evidence. The API image must be rebuilt from the
reviewed PR source, scanned, and deployed only to the isolated candidate before
the browser/API acceptance checklist can run.

The production deployment is not changed by this PR. Do not mark EICAR or
scanner-outage **candidate acceptance** as passed until the exact PR API image
is running and the full storage/database checks below pass. No real KYC
documents may be used.

## Candidate architecture in the Bicep

`deploy/azure/kyc-candidate-acceptance.bicep` is a subscription wrapper pinned
to the candidate resource group. It calls
`deploy/azure/kyc-candidate-acceptance-resources.bicep`; the only cross-resource-
group grant is in `deploy/azure/kyc-candidate-acr-pull.bicep` and is `AcrPull`
on the candidate ACR. That registry is in a different resource group. Its role
assignment module now requires both workload deployment approval and the exact
`externalAcrScopeApproval` value
`ALLOW_KYC_CANDIDATE_ACR_PULL_CROSS_RESOURCE_GROUP`. The parameter validator
also rejects a workload deployment request without that explicit acknowledgment.
With the default `deployWorkloads=false`, the module is not instantiated and
the infrastructure-only what-if must contain no resource changes in the ACR's
resource group. The template reuses the existing candidate environment,
VNet, PostgreSQL server, Blob account, and candidate ACR. It does not create or
update production resources or a second Container Apps environment.

### Infrastructure-only what-if evidence

A read-only subscription what-if was run on 2026-12-05 against the template
with `deployWorkloads=false`, the external ACR acknowledgement omitted, and
synthetic validation-only Key Vault names. It returned 46 entries: 25 `Ignore`,
15 `Deploy`, and 6 `Create`. The six creates were limited to the three named
candidate Key Vault placeholders and their three candidate-scoped role
assignments. No resource change targeted
`rg-scrolith-kyc-private-candidate-20261126`, the separate ACR resource group;
the conditional ACR role module was absent from the plan. This confirms the
infrastructure-only gate structurally, but is not a deployable what-if because
the vault names were synthetic. Before any future approval, rerun what-if with
the reviewed, unique candidate vault names and retain the full plan for review.
No Azure resource was changed by this check.

The first (infrastructure-only) phase creates a separate database
`scrolith_kyc_acceptance_test`, a private Blob container
`kyc-acceptance-20261201`, separate API/scanner/migrator user-assigned
identities, three candidate Key Vaults, private Key Vault endpoints and a
candidate-only private DNS zone/link. RBAC is assigned at the narrowest
supported scopes in this template: API identity can read its own vault and
write only the candidate Blob container; scanner and migrator identities can
read only their respective vaults; the image-pull identity receives `AcrPull`
only at the candidate registry. The candidate ACR is currently in legacy
permission mode, so this pull permission is registry-wide **within that
candidate registry only**. No push or delete role is granted.

When workload deployment is explicitly requested and all workload inputs pass
the gates, the template defines:

- API: 1 vCPU/2 GiB plus a Redis sidecar at 0.25 vCPU/0.5 GiB; one replica,
  max one. Redis binds to loopback only. Authentication/rate-limit bypasses,
  background workers, Scrolitha, and money movement remain disabled.
- Frontend: 0.25 vCPU/0.5 GiB; one replica, max one; fixed frontend digest.
- Scanner: ClamAV 1.75 vCPU/3.5 GiB plus the project mTLS bridge at 0.25
  vCPU/0.5 GiB; one replica, max one. ClamAV listens on loopback; the bridge
  exposes TCP 13310 only as internal ingress in the same ACA environment.
- Migrator: a manually triggered job, one replica, 0 automatic retries; it is
  not started by the template.

API and frontend use `external: true` only because the existing ACA environment
is internal: this makes them reachable from its VNet, not from the public
internet. Both have an allow rule for the existing `owner-browser-vm` subnet.
The scanner uses `external: false`, which limits access to apps in the same
ACA environment. The API uses `CLAMAV_MODE=tcp_tls`, client certificate, CA and
key references, server-name verification, a 15-second timeout, one retry, and
`CLAMAV_FAIL_OPEN=false`. The bridge's own startup/readiness/liveness probes are
configured. Azure ingress restrictions and network isolation are additional
boundaries; mTLS remains required at the scanner protocol.

All application secrets are referenced by versioned Key Vault secret URI
and user-assigned identity. The API and migrator each receive a separate raw PEM
`postgres-ca-bundle` secret from their own vault, mounted at
`/mnt/kyc-postgres-ca/ca-bundle.pem` as a Secret volume. The value is the
concatenated Microsoft RSA Root CA 2017 and DigiCert Global Root G2 PEM bundle,
not base64 text; the API URL uses it via `sslrootcert`, while Prisma CLI uses it
via `sslcert` with `sslaccept=strict`. Store secret material only through the approved
secret-management channel. Do not put secret values in Bicep parameters,
command arguments, source, deployment output, logs, or the PR. The parameter
validator rejects unapproved parameter names, non-digest image values, and
unversioned/non-Key-Vault URLs without printing the supplied values.

## Image-scan findings and unresolved policy gate

The scan-only workflow run [#47107581972](https://github.com/scrolith-social/scrolith/actions/runs/47107581972)
used the earlier PR #213 source and did not publish an image. Its frontend
report found BusyBox `1.37.0-r31` (fixed in `1.37.0-r32`) and OpenSSL
`3.5.9-r1` (the Alpine v3.24 security database lists `3.5.10-r0` as fixed for
the reported findings). The frontend Dockerfile in this source change pins the
official v3.24 x86_64 APK URLs, SHA-512 checksums, exact installed versions,
and retains APK signature verification through the trusted keys in its
digest-pinned Alpine base. The build must still pass before those package
changes are considered validated.

The earlier run's ClamAV report included old Alpine packages and a duplicate
health check. The ClamAV Dockerfile pins the official
`clamav/clamav:1.4.7` linux/amd64 digest
`sha256:854da67394465b68afb26408a33110cadfaa92c0e35615846d8b8ffe7a66630d`.
The exact base-image SBOM reports Alpine 3.24.4 and `brotli-libs 1.2.1-r0`.
The Dockerfile updates BusyBox and OpenSSL from fixed, SHA-512-pinned Alpine
APK files, verifies package signatures with the base's trusted keyring, and
asserts the installed versions. The immutable upstream image config provides
one `CMD-SHELL clamdcheck.sh` health check; that check pings the ClamD TCP
listener on localhost port 3310. The exact derived image was rebuilt in the
later scan described below; its inherited APK history finding required a
separate source correction.

The exact-head, non-publishing six-image run
[#47190908786](https://github.com/scrolith-social/scrolith/actions/runs/47190908786)
used root `08f3c7e0957cf643b06d5e90cd56e218dffb9d7f`, frontend gitlink
`4ba640f1ce7eb5fd6eda81030d4567e0ca4feb9e`, Trivy 0.76.2, and refreshed
vulnerability data. All six builds completed and all six unsuppressed scans
ran. API, frontend, TLS bridge, and Redis had zero vulnerability,
misconfiguration, or secret findings. ClamAV had zero vulnerabilities and
secrets but one HIGH `DS-0025`; migrator had zero vulnerabilities and secrets
but one LOW `DS-0026`. The scan gate failed and the OCI artifacts were not
published. Redacted reports, SBOMs, provenance, and build metadata are retained
as workflow artifacts; raw reports and private logs are not part of those
artifacts.

The ClamAV `DS-0025` is inherited from the exact official upstream image
manifest `sha256:854da67394465b68afb26408a33110cadfaa92c0e35615846d8b8ffe7a66630d`.
Its image config history records `apk add` without `--no-cache`, followed by
cache deletion in the same upstream layer. The derived Dockerfile's own package
installation already uses `apk --repositories-file /dev/null add --no-cache`.
The follow-up source change copies the same immutable upstream root filesystem
into a `scratch` final stage. Because Docker `COPY` defaults ownership to root,
it restores the non-root owners observed in the pinned OCI layers: `clamav`
(`100:101`) on `/var/lib/clamav` and `/var/log/clamav`, plus `root:shadow`
(`0:42`) on `/etc/shadow` and `/etc/shadow-`. It also restores the upstream
PATH, UTC timezone, working directory, maintainer label, exposed ports, and one
functional `clamdcheck.sh` health check. This is intended to remove the
inherited command history while preserving runtime contents and behavior. It is
not considered remediated until a fresh exact-source build and unsuppressed
scan confirm the finding is absent and the ClamAV runtime smoke test passes.
Docker's documented default ownership for `COPY` is root; see the
[Dockerfile COPY reference](https://docs.docker.com/reference/dockerfile/#copy---chown).

The migrator remains blocked by Trivy misconfiguration `DS-0026` (no
`HEALTHCHECK`). It is a one-shot `prisma migrate deploy` container, not a
long-running service. Its process exit code and the job's completion state are
the meaningful health outcomes; a Docker health check would not establish
migration success or readiness and could report healthy after the process has
exited. No dummy health check, suppression, or scanner-severity change is
proposed. A security-policy decision is required on how this one-shot image
should be evaluated. No technically valid zero-finding remediation has been
identified. Run `#47190908786` remains blocked on both ClamAV `DS-0025` and
migrator `DS-0026`. The proposed ClamAV history normalization must pass a fresh
exact-source build, scan, and runtime smoke check. For the migrator, candidate
image publication and deployment remain NO-GO until the security owner makes a
documented policy decision or a technically valid remediation is established;
no finding is suppressed.

The OCI archives, scan reports, SBOMs, and provenance from run `47190908786`
are GitHub Actions workflow artifacts. They were not pushed to
`scrolithkyccand20261126.azurecr.io`, and the run produced no ACR manifest
digest. The previously observed ACR frontend digest
`sha256:00e028b491ebf5befc62c480739db4f6884956a282f6d05e8870030bbd5daf6f`
is stale for the approved PR #201 frontend source. No API, migrator, frontend,
ClamAV, bridge, or Redis image from the approved root/frontend source pair is
verified as published to the candidate ACR. A local or workflow OCI archive is
not a registry publication and must not be passed to the deployment template
as if it were an ACR digest.

The official sources used for package review are the
[Alpine v3.24 security database](https://secdb.alpinelinux.org/v3.24/main.json),
[Alpine package index](https://pkgs.alpinelinux.org/packages?arch=x86_64&branch=v3.24&repo=main),
[Alpine package-signature documentation](https://docs.alpinelinux.org/user-handbook/0.1a/Installing/manual.html),
and [Cisco-Talos ClamAV container health-check documentation](https://github.com/Cisco-Talos/clamav/blob/main/README.Docker.md).

## Operator sequence — pending separate authorization

These commands are examples for a later approved candidate change window; they
were **not run** for this PR.

1. An authorized operator verifies the active subscription ID and tenant, the
   exact candidate resource group/environment/VNet, the private PostgreSQL
   target, the candidate Blob account/container, and candidate ACR. Confirm the
   API/scanner app names are still absent. Verify the candidate ACR network
   path, digest availability, and `AcrPull` behavior. Stop on any mismatch.
2. Review a fresh what-if. Use a protected parameter file containing only the
   three unique candidate vault names for this first pass and
   `deployWorkloads=false`; leave `externalAcrScopeApproval` unset and provide
   no secret values or workload URIs:

   ```powershell
   az account show --query '{subscription:id,tenant:tenantId}' -o json
   az deployment sub what-if `
     --subscription d256e51d-950a-4141-9209-462302844a14 `
     --location southeastasia `
     --name kyc-candidate-acceptance-infra-review `
     --template-file deploy/azure/kyc-candidate-acceptance.bicep `
     --parameters @<protected-infra-parameters.json>
   ```

   The reviewer must confirm every create/update/delete in the what-if belongs
   to the isolated candidate RG and does not modify the existing environment,
   VNet, PG server, Blob account, or ACR settings, and that no change is scoped
   to `rg-scrolith-kyc-private-candidate-20261126`. The cross-resource-group
   ACR pull role assignment is not part of this infrastructure-only phase. A
   future workload what-if requires both
   `workloadApproval=DEPLOY_KYC_CANDIDATE_WORKLOADS` and
   `externalAcrScopeApproval=ALLOW_KYC_CANDIDATE_ACR_PULL_CROSS_RESOURCE_GROUP`;
   do not supply the latter until the owner explicitly authorizes that external
   scope. No deployment is approved by this PR.
3. Before workload deployment, obtain reviewed, built, scanned immutable
   candidate ACR digests for API runtime, migrator, frontend, ClamAV, mTLS
   bridge, and Redis. Every application image must have provenance for the
   exact root source; the frontend provenance must identify submodule commit
   `4ba640f1ce7eb5fd6eda81030d4567e0ca4feb9e`. The currently existing
   frontend/API/scanner images were not all verified as built from these PR #201
   pins; do not reuse stale images. Provision synthetic candidate secrets in the new per-purpose
   Key Vaults through the approved secure process. Use TLS-verified PostgreSQL
   URLs for the candidate database only. API runtime and migrator must have
   separate database principals. The production role scripts are guarded for
   production and the generic `scrolith-runtime-migrator-roles.sql` is a
   disposable local test template; neither is an approved Azure candidate
   database procedure. A candidate-specific role bootstrap/migration review and
   Azure Flexible Server permission check are still required. Do not run the
   production SQL scripts here.
4. Create the protected workload parameter file outside Git. It contains
   image digest hex strings and versioned Key Vault reference URIs, **never
   secret values**. Validate it locally without displaying it:

   ```powershell
   node scripts/validate-kyc-candidate-params.mjs <protected-workload-parameters.json>
   az deployment sub what-if `
     --subscription d256e51d-950a-4141-9209-462302844a14 `
     --location southeastasia `
     --name kyc-candidate-acceptance-workload-review `
     --template-file deploy/azure/kyc-candidate-acceptance.bicep `
     --parameters @<protected-workload-parameters.json>
   ```

   Required settings are `deployWorkloads=true`,
   `workloadApproval=DEPLOY_KYC_CANDIDATE_WORKLOADS`, and
   `frontendSourceCommit=4ba640f1ce7eb5fd6eda81030d4567e0ca4feb9e`. Bicep also requires six
   64-character digest inputs and eleven HTTPS secret references containing a
   `/secrets/` path, including separate versioned PostgreSQL CA bundle references
   in the API and migrator vaults. Before deployment, run the parameter validator above; it
   enforces lowercase 64-character SHA-256 hex digests, the exact reviewed
   frontend source commit, and versioned
   `*.vault.azure.net/secrets/<name>/<version>` references, and checks that
   each URI hostname matches its API, scanner, or migrator vault. Treat the
   protected parameter file and deployment record as sensitive metadata; never
   include secret values.
   Confirm the deployment output `workloadDeploymentEnabled` is `true`; if it
   is `false`, stop even if ARM reports success. Verify the frontend/API origins
   match the pinned frontend host and remain private before sending any traffic.
5. Wait for role assignments and Key Vault references to become usable. From
   an owner-approved temporary browser runner actually connected to the
   `owner-browser-vm` subnet, verify DNS, TLS and access to the frontend/API;
   from an unapproved subnet, verify they are not reachable. The existing
   private VM is not yet confirmed as an approved browser session, and no
   temporary browser-runner setup/access approval or cleanup deadline is
   recorded. The owner must approve those details before any URL is handed out. Use normal signup, Human
   Verification, consent, and authenticated routes. Never turn on development
   auth bypass or use real accounts. Candidate registration/Human Verification
   configuration and synthetic mail/access requirements must be checked before
   account creation; do not assume production settings carry over.
6. Run the migrator only after a separately reviewed candidate database role
   procedure has established and checked the two candidate database roles. The
   job is manual and has no retries. Record its immutable image digest, output
   exit status, migration ledger count, and final grants without recording a
   connection string or user row.
   The read-only `inspect.sql` ledger report must use the candidate migrator
   login with its versioned connection's startup option
   `options=-c role=scrolith_kyc_acceptance_migrator`, so the NOLOGIN migrator
   group owns and can read `_prisma_migrations`. The runtime login is
   intentionally denied access to that ledger; do not add a runtime grant to
   make inspection succeed. Keep the connection TLS-verified with the
   canonical PostgreSQL hostname. `inspect.sql` briefly switches to the
   authenticated login to inspect its own `pg_stat_ssl` row, then restores the
   NOLOGIN migrator group before reading the catalog. Its TLS assertion proves
   encryption for that session; it does not prove the client validated the
   server certificate or hostname. The candidate connection must still pass
   `verify-full` with the approved CA before SQL is run.
7. Confirm API `/api/health` and `/api/readyz`, frontend route readiness, and
   bridge `/startupz`, `/readyz`, and `/healthz`. Verify the scanner server
   certificate chain, hostname, client certificate rejection/acceptance, that
   ClamAV TCP is loopback-only, and that no plain unauthenticated scanner port
   can be reached. Record the ClamAV signature database version and test a
   controlled signature reload/restart using only the scanner's documented
   candidate process; repeat readiness and TLS checks afterward.

## Acceptance checklist — not run by this PR

Use only synthetic accounts and test files, with request IDs and aggregate
metrics in evidence. Do not save browser storage state, EICAR content, JWTs,
session cookies, private keys, database URLs, or personal data in logs or Git.

| Case | Required evidence | Current status |
|---|---|---|
| Clean synthetic upload | Authenticated upload returns success; `KYCDocument` is private and clean; object exists only in `kyc/clean/`; no public or signed URL returned; audit event records clean promotion. | Not run; candidate API absent. |
| EICAR test object | Upload returns malware rejection; no object exists in quarantine, clean, or rejected prefixes after completion; database state contains no retrievable file reference; logs contain no file bytes. | Source-level no-persistence regression passes; candidate HTTP/Blob/database acceptance not run because the API app is absent. |
| Scanner unavailable | Candidate scanner is made unavailable in a controlled window; upload returns 503; there is no Blob object in any KYC prefix and no residual `KYCDocument` file reference; no clean promotion occurs. | Source-level fail-closed/no-persistence regression passes; candidate outage/Blob/database acceptance not run because the API app is absent. |
| mTLS / private path | Correct API client certificate succeeds; missing, invalid, wrong-CA, and wrong-host clients fail; API cannot reach scanner over plaintext; scanner app has internal-only ingress. | Not run. |
| Health / signature reload | API probes and bridge startup/readiness/liveness work; scanner is not marked ready before its engine and definitions are ready; reload changes the reported signature version and returns healthy. | Not run; verify exact ClamAV image behavior. |
| Concurrency and capacity | Exercise two concurrent synthetic uploads and a third request; confirm the route's limit, bridge `maxClients=2`, ClamAV threads/queue, API/sidecar and scanner peak memory; zero OOMs/restarts and all API requests fail closed under pressure. | Not run. |
| Restart / OOM | Deliberately restart only candidate scanner/API after synthetic tests; verify no upload is accepted while unready, no quarantine data is promoted, and the candidate recovers without changing any production app. Record peak memory, restarts and OOM count. | Not run. |

The current API limits KYC uploads to two concurrent requests per replica,
10 MiB per image/PDF, and 30 uploads per 15 minutes per account. The template
keeps API, frontend, and scanner at one replica to make these candidate limits
measurable. A candidate outage test must also inspect Blob and database state;
HTTP 503 alone does not establish “not retained.” The regression unit tests do
not replace those candidate storage and database assertions.

## Resource and cost assumptions

The workload resource requests sum to **3.5 vCPU and 7 GiB per active replica
set**: API+Redis 1.25/2.5, frontend 0.25/0.5, scanner+bridge 2/4. The manual
migrator requests 0.5 vCPU/1 GiB for at most 30 minutes per attempt. At the
configured maxima, a full active 24-hour day represents up to 84 vCPU-hours and
168 GiB-hours; 730 active hours represent up to 2,555 vCPU-hours and 5,110
GiB-hours. Consumption billing varies with active/idle time, requests, region,
and current rates; these are sizing units, not a USD quote. The apps are
configured with one minimum replica during acceptance, so idle billing does
not become zero.

The template also adds three Standard Key Vaults and three private endpoints
(2,190 endpoint-hours/month if kept for 730 hours), a private DNS zone/link,
role assignments, and a separate logical database/container on the existing
candidate PG server and Blob account. Additional charges include endpoint data
processing, Key Vault operations, PostgreSQL storage/IO/backups attributable to
the test, Blob capacity/operations/egress, ACR image and scan-artifact storage,
Container Apps requests/compute, and Log Analytics ingestion/retention. Fresh
ClamAV signature retrieval may add outbound traffic. The candidate ACR's
registry SKU and the existing PG/Blob baseline continue to incur their current
cost independent of this PR. No account-specific USD estimate or hard spending
cap is established here. Before provisioning, the owner must export an
account-specific estimate for the selected SKUs and set a dated cleanup
deadline; Azure budget alerts are alerts, not automatic spending stops.

Keep API/frontend/scanner resources only for the approved test window. Because
deploying with `deployWorkloads=false` does not delete resources previously
created by ARM, rollback/cleanup must explicitly delete only the candidate apps
and manual job, then—after preserving the review evidence—remove only the
candidate database, container, Key Vaults, private endpoints/zone/link,
identities, and scoped role assignments created by this plan. Preserve the
existing candidate environment, VNet/subnets, PostgreSQL server, Blob account,
and ACR. The owner must verify names and ownership before each deletion.
The new Key Vaults enable purge protection and 90-day soft delete. Deleting a
vault does not immediately erase its secret material or release its name; the
owner must account for that retention period and cannot use this runbook to
bypass it. Private endpoints should be removed after workload shutdown to stop
their hourly charges.

## Rollback and stop conditions

Stop before deployment or traffic if the subscription/tenant/resource names
differ, a what-if touches anything outside the candidate RG or unexpected
existing resources, the candidate ACR/image digest cannot be verified, image
scans are not acceptable, database roles are not independently reviewed, the
frontend's baked API host differs from the Bicep output, a private browser
runner is unavailable, or any Key Vault/RBAC reference fails.

For a candidate runtime failure, block browser access from the candidate
subnet, stop the candidate apps/job, and preserve logs with secrets and user
data redacted. Do not “roll back” by routing to production or by switching to
an older/unscanned scanner/API image. Remove only verified task-owned candidate
resources after review. Test cleanup must use an owner identity; do not grant
the runtime API broad Blob delete rights to make cleanup convenient.

## Official Azure references

- [Container Apps ingress and internal environments](https://learn.microsoft.com/en-us/azure/container-apps/ingress-how-to)
- [Communication between Container Apps](https://learn.microsoft.com/en-us/azure/container-apps/connect-apps)
- [Container Apps secrets and managed identity Key Vault references](https://learn.microsoft.com/en-us/azure/container-apps/manage-secrets)
- [Assign Azure roles for Blob data](https://learn.microsoft.com/en-us/azure/storage/common/storage-auth-aad-rbac-portal)
- [Private endpoints for Azure Storage](https://learn.microsoft.com/en-us/azure/storage/common/storage-private-endpoints)
- [Azure Container Apps billing](https://learn.microsoft.com/en-us/azure/container-apps/billing)
- [PostgreSQL Flexible Server private networking](https://learn.microsoft.com/en-us/azure/postgresql/network/concepts-networking-private)
