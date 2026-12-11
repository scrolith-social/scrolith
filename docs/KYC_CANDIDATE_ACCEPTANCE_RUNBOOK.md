# KYC private candidate acceptance runbook

**Status: NO-GO for authenticated acceptance traffic.** This is an operator
plan for review only. No Azure resource, secret, database, app, image, or traffic
was changed for this PR. Do not treat successful template compilation or the
existing frontend scan as a completed candidate deployment.

## Current verified checkpoint — 2026-12-11 UTC

This checkpoint supersedes older dated inventories below. GitHub and local
evidence were rechecked on 2026-12-11. Azure observations below are the latest
read-only snapshot available, not a new live probe. No Azure resource,
database, secret, image, production setting, or traffic was changed.

### Source states — separate and not interchangeable

- Protected refs: main d8c6a4b050a86eda3724fe036630d31168054481;
  backend/main 6f9dcbd050a59bf6c4a3f4537f5728267816b411.
- Approved release pins remain root
  c45ae40c8f054abd35c8698f838056be9122663d and frontend
  4ba640f1ce7eb5fd6eda81030d4567e0ca4feb9e.
- PR #244 proposes root 6515a054661325da7ae2f82be5973229e8fd33ed, tested
  tree 370d7f32b534a3465504e69260c72149f4388b3f, and frontend gitlink
  97a00403fc2c95ca560731fa1bd8038b704ca391. It is open, ready for review
  (not draft), based on backend/main at
  6f9dcbd050a59bf6c4a3f4537f5728267816b411, and GitHub reports it mergeable.
  This proposed source is not independently approved or merged.
- Scan-certified proposed pair: root 6515a054661325da7ae2f82be5973229e8fd33ed
  plus frontend 97a00403fc2c95ca560731fa1bd8038b704ca391, in scan-only run
  #48713652952. Reviewed/merged proposed pair: none. Publisher-eligible: no.
  Registry-published: no. Deployed from this source: no.

### PR #244 exact-head checks and guarded tests

All checks ran on PR head 6515a054661325da7ae2f82be5973229e8fd33ed against
backend/main 6f9dcbd050a59bf6c4a3f4537f5728267816b411:

- Backend PR Verification #48743111184 — pass:
  https://github.com/scrolith-social/scrolith/actions/runs/48743111184
- Backend API Production Release #48743111221 — credential-free build/scan
  passed; publisher and deploy jobs skipped:
  https://github.com/scrolith-social/scrolith/actions/runs/48743111221
- Integration Tests #48743111308 — pass:
  https://github.com/scrolith-social/scrolith/actions/runs/48743111308
- Inspector SQL/wrapper/Bicep/PostgreSQL 17/image scan #48743111139 — pass:
  https://github.com/scrolith-social/scrolith/actions/runs/48743111139
- Prisma Drift #48743111066 — PostgreSQL 16 and 17 pass:
  https://github.com/scrolith-social/scrolith/actions/runs/48743111066

Backend Jest aggregate: 239 suites, 237 passed and 2 pending; 1,503 tests,
1,491 passed, 0 failed, 12 pending; 37/37 execution groups completed. Pending
cases are not passes. Dedicated guarded suites separately show:

- Financial-history actual-server HTTP suite under scrolith_runtime: 9 passed,
  0 failed.
- Profile runtime-role integration suite on disposable PostgreSQL 17: 2
  passed, 0 failed.
- One explicit placeholder remains skipped. Thus 11 real guarded cases passed;
  the twelfth placeholder did not run. Aggregate pending counts are not a
  substitute for dedicated results.

### Development dependency security disposition

Backend production audit: 0 findings. Backend full audit: 21 Moderate
development-toolchain entries, all propagated from glob@7.2.3 and one
advisory, GHSA-c6wh-w8c3-cv3g / CVE-2026-144291:
https://github.com/advisories/GHSA-c6wh-w8c3-cv3g
Affected paths include Jest 29 reporter/runtime/config packages and
babel-plugin-istanbul to test-exclude, plus ts-node-dev to rimraf@2 to glob.
The runtime Docker target installs production dependencies only, so these
packages are build/test-time exposure and absent from that runtime layer. This
does not make the finding harmless or accepted. No override or forced upgrade
has been applied. A compatible toolchain remediation is under test on a
separate branch. Security-owner disposition is required before classifying
these findings as non-blocking. Proposed target date 2027-01-10 is not an
accepted exception.

### PR review readiness

Current heads and reviewer requests were rechecked. webskilldesign is eligible
and already requested on each; no request was duplicated. No submitted
approval exists on the exact current head for any of these PRs:

- #241: head 97a00403fc2c95ca560731fa1bd8038b704ca391, base
  codex/image-upload-persistence-frontend-20261201 at
  4ba640f1ce7eb5fd6eda81030d4567e0ca4feb9e; draft. Run #48631972830 passed
  737 tests, typecheck/build and Windows packaging; full and production audit
  reports had zero findings:
  https://github.com/scrolith-social/scrolith/actions/runs/48631972830
- #243: head 333d3f6a6b487a95ca57884f0b3f7e25dc9f291c, base main at
  d8c6a4b050a86eda3724fe036630d31168054481; draft. Runs #48542965033 and
  #48542965031 passed; production deployment was skipped.
- #244: head/base as above; ready for review. Exact-head checks passed; review
  remains pending.
- #245: head e3527520d14727a113e527b48b259d932045610d, stacked on #243 at
  333d3f6a6b487a95ca57884f0b3f7e25dc9f291c; draft. Review is pending;
  scan-only run #48713652952 passed as recorded below.

No unresolved review threads were reported. PRs #201, #240 and #242 remain
open; supersession is proposed only and none is being closed or merged.

### PR #245 scan-only certification

Run #48713652952, attempt 1, passed on PR head
e3527520d14727a113e527b48b259d932045610d and exact proposed pair root
6515a054661325da7ae2f82be5973229e8fd33ed / frontend
97a00403fc2c95ca560731fa1bd8038b704ca391:
https://github.com/scrolith-social/scrolith/actions/runs/48713652952
Workflow-tools commit: fb266f00512919b5a31b7e6aee937c74bed91ba6.
Platform linux/amd64; Trivy 0.76.2; vulnerability DB updated
2026-12-11T01:20:18.653Z and downloaded 2026-12-11T04:30:33.592Z.
Vulnerability, misconfiguration and secret scanners ran with all severities
and no suppressions. Five images had zero vulnerabilities, misconfigurations
and secrets. The one-shot migrator had zero vulnerabilities, one LOW DS-0026,
and zero secrets. Its candidate-only disposition is due for review on
2027-03-04; it is not a general or production exception. Source,
workflow-tools and Dockerfile scans had zero findings. The API SBOM had no
Mongoose/MongoDB driver components.

The actual six-archive validator reported
validated_scanned_oci_handoffs=6. The published=false run produced local OCI
evidence, not ACR digests or deployable registry images:

| Image repository | OCI index digest | Platform manifest digest | Archive SHA-256 |
|---|---|---|---|
| scrolith/kyc-api | sha256:05a81c503883e7f5f970c73eee4f97746186e78082447470dba94c10834dbae3 | sha256:dcf3bb3eed979d6e074f195de02c104391c3d6975669f404db78d271e69c6d56 | 1dacb9b777aa50b579423d27d7232b8b99335e8183695cc54af93c7bcdd47949 |
| scrolith/kyc-migrator | sha256:5723e82912058f4b3d801bdb9867d67a26532c7b5c86bc545b670528ec8ba550 | sha256:0875ebddfde7acea29a16d994613e788039ed6e099ac93256fc9371907c46d92 | e5051d21b3270c1b936abcfc955771c27976ee5cfc5ed523c28a4ab9980fffbd |
| scrolith/kyc-frontend-candidate | sha256:7968d5f2a8531ec2ae7ff3e5e0dc2446751f9fe160dc0f223226adaa11cb34b6 | sha256:d0a2dfc540b22e8b7d84b1d6eca382877c1d99ede8566e3e0ef51c486e3a769e | 2a24ecefadc20dcc3585ce22efbcee9d5721e2176b999da20e353b949c942518 |
| scrolith/clamav | sha256:86bd7b4882d2131e0b320656916f9aad218a246452252ac5a25167bf31127855 | sha256:9553d1570eceeae5d85b7c50de6af789812dc5983ccc0b8c4196510950b076f2 | ff2bd3108b50c2e2abcbb9c392c1b96dfa9e589127806977ea7aed121cd0fd5f |
| scrolith/clamav-tls-bridge | sha256:c0e648ec5c57ee66e2dd71f1434f009cd59043ac34bd189283478424e1fb2be2 | sha256:da855311fd5c77837b17a57a8b2d67912f5ffac2fae44fc802c5356990846fe0 | 9b2a3372ca4c9acc601c5effe748dbc2871ba4be9a5cd3df7f6ab9e796179638 |
| scrolith/kyc-redis | sha256:6a55e04f630e6aa2aa18205df48a29e1a176d4f1b87132de714a2d3c62f79331 | sha256:5d9ab3b63a00039e1faf03258ff0718ea587df6da6a7557efad3d8841739ec24 | 4d0865a06b0eab9846b5d8ef439c2c543bae1995fab43153461a0a72dac6b43c |

Redacted evidence artifact 16487268338 expires 2026-12-25T04:35:08Z; OCI
archive artifact 16487910188 expires 2026-12-18T04:35:09Z. Ninety-four
redacted evidence files and the preservation manifest are local under
D:\scrolith-kyc-evidence-20261211\run-48713652952-evidence; manifest
SHA-256 is B42CEF307247A0A25D5C5DDE865574D7F6E588DBE113A5225CCB625BE54EB8A2. The large OCI bundle download is not complete:
the private partial file was observed growing to 315,621,376 bytes at
2026-12-11 10:16 UTC. Do not use a partial archive as a preserved or validated
artifact. GitHub retains the original artifact until the stated expiry;
redacted evidence remains locally preserved.

### Candidate Azure and cost observations

The latest read-only snapshot identified subscription
d256e51d-950a-4141-9209-462302844a14, tenant
3d2dc6a0-4ad4-4fa4-8c11-7a26b6bc99e5, and resource group
rg-scrolith-kyc-pr179-candidate-20261127. Candidate environment
cae-kyc-pr179-cand-20261127 was Succeeded, internal, Southeast Asia,
Consumption-only, with private static IP 10.71.1.117. The API app's
externalIngress=true is scoped inside that internal environment; do not call
it internet-public. Its latest reported ready revision was
ca-kyc-pr179-api-cand--oc05yr3 on old workload-registry digest
sha256:2b3e6a901a5ca53e53c21271fc378e56c9932f6effbce7d565accb80f6aef127;
the revision-list query failed, so current API health is unverified. Frontend
and scanner/bridge were reported healthy on older images; that does not prove
upload acceptance. API Redis was an ephemeral loopback sidecar, not durable
Redis.

Candidate PostgreSQL scrolithkycpg179sea27 was reported Ready, PostgreSQL 17,
private-network only, HA disabled, with 7-day backup. Private Blob, four
approved private endpoints and a running browser VM without public IP were
reported present. Database login/authentication, private DNS from the runner,
Prisma verify-full, role/grant/migration state, Key Vault reference resolution
and an approved interactive browser session remain unverified. No SQL was run.

Publication ACR scrolithkycpr179cand20261203 was reported Basic,
ABAC-repository mode, public network enabled, with repository-conditioned
candidate writer/reader assignments. Workload ACR
scrolithkyccand20261126 was reported Basic, legacy permission mode, public
network enabled, with an unconditioned registry-wide AcrPush assignment
requiring owner security review. No assignment was changed. No current Bicep
what-if or account-specific price quote was obtained. The existing $200
subscription budget includes baseline charges and is alert-only, not an
incremental cap. Approved test window, incremental cost ceiling, cleanup
deadline and named cleanup owner are missing.

### Approval and release sequence

Existing webskilldesign requests remain; no exact-head approval is recorded.
Do not merge while review or development-advisory owner disposition is open.
Proposed sequence after approval: (1) merge #241 to its frontend integration
base and verify its resulting commit; (2) merge #244 to backend/main and verify
merged tree/gitlink; (3) merge #243 to main; (4) reconcile #245 to resulting
main, rerun exact-head scan-only certification if source/workflow policy
changed, then review and merge through protection. PRs #201, #240 and #242
remain open; do not close them until full supersession is verified. Any
release-pin transition is separate reviewed work. This evidence does not
authorize publication/import, migrations, deployment, traffic changes or
production modification.
## Historical checkpoint — 2026-12-11 Asia/Singapore (superseded)

This retained snapshot records the state before the `c0fb5c0` update. It is
historical; use the current checkpoint above for live status. No merge,
publication/import, database execution, Azure mutation, workload deployment, or
production change is authorized by this review.

- Protected refs: `main` `d8c6a4b050a86eda3724fe036630d31168054481`; `backend/main` `6f9dcbd050a59bf6c4a3f4537f5728267816b411`.
- PR #244 is open/draft at `b3a06fdbb62185e66485d8f3ce90e541ef0f64ae`, based on `codex/image-upload-persistence-20261201` at `4443d68e78064dcb03af64f622bb8503bcd8c52b`. The earlier integration milestone `70d09737ddec27aafb8c3b5a2e189b51ea11f43b` passed [Backend PR Verification #48564074274](https://github.com/scrolith-social/scrolith/actions/runs/48564074274): 1,488 Jest passed, zero failed, 12 guarded tests pending (not passed), 37 execution groups completed, 11 focused controller tests and 4 PostgreSQL runtime-role harness tests passed, dependency audit/Bicep compilation passed, and authenticated browser validation passed. The later exact-head [Backend PR Verification #48637500343](https://github.com/scrolith-social/scrolith/actions/runs/48637500343) for b3a completed successfully at 2026-12-10 20:57:04 UTC: 1,488 passed, 0 failed, 12 skipped/pending guarded tests. Migration, TypeScript, dependency, PostgreSQL 17 role, Bicep, candidate frontend build, and authenticated browser steps succeeded. This follow-up changes deployment contracts and documentation, so its new commit still requires exact-head CI.
- PR #244 has no review on the current head. It is 14 commits ahead of its stacked base and 27 commits ahead of current `backend/main`; do not merge or retarget it without a reviewed stack plan.
- PR #241 is open/draft at frontend `97a00403fc2c95ca560731fa1bd8038b704ca391`, based on `4ba640f1ce7eb5fd6eda81030d4567e0ca4feb9e`. Exact-head CI [#48631972830](https://github.com/scrolith-social/scrolith/actions/runs/48631972830) passed 737 tests, typecheck/build, and Windows packaging. The full-tree and production audits for this head report zero vulnerabilities (0 critical/high/moderate/low); the full report contains 900 dependency entries (305 production, 595 development, 102 optional, 14 peer). The retained report's SHA-256 is `77288D501B68CEF4301ACE2C31C2EF83D21BCD9181B3E8CD9F75F1C3DC200401`. The older 50-finding report was for a superseded frontend head. No independent approval is recorded on 97a. The package hashes below are computed from the pinned Git blobs rather than a Windows checkout, which may normalize line endings. `package.json` Git-blob SHA-256 is `4ADDF6B7841B61B2614B6A84C79ECBD78ED2B8F745B4ADB0A6309DBC146C8A47`; `package-lock.json` Git-blob SHA-256 is `DB7EB4AAAC642E1688939119C000E41A47ADD20F39CAD1A3D18F863E330D0CF1`.
- PR #244 proposes gitlink `97a00403fc2c95ca560731fa1bd8038b704ca391`; deployment Bicep/validator intentionally remain pinned to approved frontend `4ba640f1ce7eb5fd6eda81030d4567e0ca4feb9e` and root `c45ae40c8f054abd35c8698f838056be9122663d`. Do not deploy 97a until PR #241 receives exact-head independent review and a separate source-pin transition is reviewed. PR #201 is conflicting against current `backend/main` and its approvals name older commits, not current head `4443d68e78064dcb03af64f622bb8503bcd8c52b`.
- PR #240 and #242 remain open/draft without submitted reviews. Their four changed-file blobs are byte-for-byte present in PR #244, but their head commits are not ancestors of #244. Content equality is not commit ancestry; do not cherry-pick or apply their patches again.
- Six-image scan-only run [#48542965057](https://github.com/scrolith-social/scrolith/actions/runs/48542965057) built root `c45ae40c8f054abd35c8698f838056be9122663d` plus frontend `4ba640f1ce7eb5fd6eda81030d4567e0ca4feb9e`, linux/amd64, Trivy 0.76.2, DB refreshed at `2026-12-10T12:12:17Z`, and validated all six actual OCI handoffs. API, frontend, ClamAV, TLS bridge, and Redis each had 0 vulnerabilities, 0 misconfigurations, and 0 secrets. Migrator had 0 vulnerabilities, 1 LOW `DS-0026`, and 0 secrets. The recorded disposition is candidate-only and review-by `2027-03-04`; it is not a suppression or production exception. No image was pushed to either ACR, so no ACR digest or deployed revision resulted. GitHub currently reports the OCI archive artifact retained with expiry `2026-12-11T12:17:23Z`; the evidence and diagnostic artifacts expire `2026-12-24T12:17:22Z` and `2026-12-24T12:17:21Z`. These artifacts certify root c45 plus frontend 4ba only, not PR #244's proposed gitlink 97a.
- Current read-only inventory finds the internal Consumption ACA environment, candidate API/frontend/scanner apps, manual migrator job, private PostgreSQL/Blob endpoints, two ACRs, and private browser VM. API revision `ca-kyc-pr179-api-cand--oc05yr3` is `Unhealthy/ActivationFailed` at `sha256:2b3e6a901a5ca53e53c21271fc378e56c9932f6effbce7d565accb80f6aef127`; frontend revision `--f64yts2` is healthy but uses stale digest `sha256:aa8acc1aeb180599af51eef43802044252661f3d0c9b019b4502714400e84fdc`; scanner revision `--8l8j2cn` is healthy with ClamAV `sha256:8c72491b4a3613f4f18c987db12588fa63b5c07427faf828ffdece2f4a0c5474` and bridge `sha256:940ce503de1b03647bdfc47658efdd38356f6eca91248f938e691b3fa51d49a3`. Resource provisioning state alone is not runtime health or acceptance evidence.
- Publication ACR `scrolithkycpr179cand20261203.azurecr.io` is Basic, admin disabled, `AbacRepositoryPermissions`, and `publicNetworkAccess=Enabled`. At its exact registry scope, `id-kyc-pr179-acr-build-accept` has the six-repository conditioned `Container Registry Repository Writer` assignment plus built-in `Reader`; `id-kyc-pr179-acr-pull-accept` has the six-repository conditioned `Container Registry Repository Reader` assignment. The conditions are version 2.0 and list the six candidate repositories. Workload ACR `scrolithkyccand20261126.azurecr.io` is Basic, admin disabled, in resource group `rg-scrolith-kyc-private-candidate-20261126`, `LegacyRegistryPermissions`, and `publicNetworkAccess=Enabled`. Its exact-registry grants include `AcrPull` for the existing pull identity and Trivy runner, plus an existing unconditioned registry-wide `AcrPush` grant for `scrolith-kyc-candidate-image-gha`. No registry or role setting was changed. The broad existing writer is an owner security review item; do not alter it in this task. Both registries require authentication, but their enabled public network endpoints mean the registry plane is not private-only.
- PostgreSQL Flexible Server `scrolithkycpg179sea27` is PostgreSQL 17, `Ready`, `Standard_D2ds_v5` General Purpose, 32-GiB Premium LRS storage, HA disabled, public network access disabled, with 7-day backup retention. The browser VM has no public IP and its NIC is in the `owner-browser-vm` subnet, but an approved interactive private browser session is not established. Candidate API readiness, PostgreSQL DNS/TCP/TLS from the API, database password authentication, Key Vault reference resolution, and authenticated upload tests remain unverified. The workstation Log Analytics query was blocked by a local Azure CLI extension ACL before it returned logs. No account-specific cost estimate, approved test window, cleanup owner/deadline, or hard spending cap exists; the `$200` subscription budget is baseline-inclusive and alert-only.
- GitHub environment `kyc-candidate-image` has one required reviewer (`webskilldesign`) and custom deployment-branch policy metadata. The branch-policy endpoint returned no entries, so the exact branch allowlist is not independently verified here. Run #48542965057 skipped its publisher job; no image was published. Recheck the environment policy and exact workflow source before any later publication request.
- No image from root `c45ae40c8f054abd35c8698f838056be9122663d` was published to either ACR or deployed. Run #48542965057 produced local OCI scan artifacts only; it did not produce a publication-registry digest, workload-registry digest, or deployed revision.

The following are **local OCI artifacts from run #48542965057**, not ACR
digests. They were built for `linux/amd64`; the table binds each archive to its
image/index, platform manifest, SBOM, and redacted scan-summary hashes. GitHub
reports the OCI archive artifact still retained, expiring at
`2026-12-11T12:17:23Z`; its availability must be checked again before a later
authorized download. The hashes do not make these local images ACR-published
or deployable artifacts.

| Image | OCI index digest | `linux/amd64` manifest digest | OCI archive SHA-256 | SBOM SHA-256 | Redacted scan summary SHA-256 |
|---|---|---|---|---|---|
| API | `sha256:8682d5bb6150acb07c66327b33c1d1b740eff4b871d24be8795d2b00ccacd623` | `sha256:3ab345c64bc5d3716b5c310dcaea2c8ff9bd466ed790be48beabd0cd3f1dca09` | `5c0f023522efc1be30c576ad3b7ab939adf1deccbce83d2037eba2cc25065879` | `bfc26568ba30f7335a48967b292d663216648601bf698bcfe825214f256a510b` | `dc02fe1a0cfe976716cefa5c78f5b686908a07d3ba3fef513afcc23a272dd41e` |
| Migrator | `sha256:065e16cba14a46c84f2ffc20fbbd745a4a4d5cb09e9203b5059bef58b4b55f14` | `sha256:a4711bf22b89b39030a19299103feb9c68a3d209f37a6fc88ace1f3826cbfd38` | `a9764324c7864f4d2ec2ccb6e797e57aad2e16a9b39660302a82cdca99bbad64` | `15b758514e7e6eb91ba9fa9d75195bbcb2a343847267fb28ef3f7cb9987a2391` | `e41c501da6e25dd3d40e50caced58b05cd8206b99211b659c953d11f7d7090d2` |
| Frontend | `sha256:4effa5fbd03cc1499deb19ee0ef049af023ad15320cd1256ee45ad3a5b74e8b5` | `sha256:6cff05b37b0cab2e5a4148666734c219e6847b0319e4eb8f20409411888990b8` | `bb00e3b21b796179d16dffe4eb040c5ac2a70fb818f7b6c9f9b078072832365b` | `bb66bce625e7c3b5860bd11a9688bde74e6eaa36619099604b382c22a8ac073a` | `3d491d42750a43702541ecc678b600868d66328d8a9266a49a10e96010083c79` |
| ClamAV | `sha256:77c9915e4b11097869e0b83fc3d143a1a23351161f82436b21b1f32d6bf76304` | `sha256:2fb10878adb8ba81b7bbda10da3019ed937edb342a4ab7e38f87ea97dba567cc` | `23aefca3660db894b7a03be877179ae896097f60d0edb726623e80c9f0f23a5e` | `7a108ed2e82052c9895403130e59813dd706aee7cc73e27216f7681b02214672` | `4eef107d9ad54d69646a977bfbb09b8d5d04c90cd0c958a00649537034d8a849` |
| ClamAV TLS bridge | `sha256:5edfab27b9cc23ca815fa3eae3c1737c7709d3198686ba457b59e72d66610a43` | `sha256:dbb8d04ab14d284d701f01a69b283ec48dd85c5a72fc5dc4832ee5750b30f40a` | `24bb1b354d5a808e362415421e5809f65336fd49a6563036fe7805e6d2767126` | `176cbad99052b4e3d54f2a30ea8e507d0c5d06cb1473bc1ebcc5139cbba7aaf2` | `c06c3e2f5c89db72a84da5ed0c02581f9607ae929054d1b8936dbca1e3707f8e` |
| Redis | `sha256:2c3b9f6fb7c038bf43498548bf271190fe4a6e811d5188fb0483569bdde0b89e` | `sha256:445046f09788f99c6a8e22faf69a83ff18aed4580ac9cb6f45dcdce0046554d5` | `74b2700bc890d5d57a929a23444a5ed4dec0322e78df1975854d5c3572a2fc01` | `2dfd6b6b695ebe802f6095da8fb5693277808d570d00e1c8227a09db6ad19676` | `bc0fd5476f345d9052da10cff1c033dda05756c18bdd2e328d3e5025283c9c90` |

**Current decision: candidate acceptance NO-GO; production release NO-GO.**
No authenticated candidate acceptance has passed.
Resolve independent review, exact source transition, current what-if, image,
database/secret/TLS, private access, cost, and cleanup gates first.

## Proposed PR and source reconciliation order — not executed

The current remote `backend/main` (`6f9dcbd050a59bf6c4a3f4537f5728267816b411`)
is an ancestor of PR #244 head `c0fb5c02aa5212fe15dec5bfcf412d57cd4373ad`;
the branch is 29 commits ahead and zero behind that ref. PR #244 is based on
the stacked candidate branch at `4443d68e78064dcb03af64f622bb8503bcd8c52b`
and contains 16 commits beyond that base. Its visible PR diff does not include
the candidate work inherited from that base. No retarget or merge has been
performed.

Recommended review sequence:

1. Keep PR #241 separate. Its proposed frontend commit
   `97a00403fc2c95ca560731fa1bd8038b704ca391` has exact-head CI and retained
   full-tree/production audit evidence with zero findings, superseding the old
   50-finding report for a prior head. It still has no approval on that exact
   commit. Obtain independent approval first; do not treat the proposed commit
   as the approved deployment pin. Only after approval, prepare a separate
   reviewed gitlink/source-pin transition and rerun the combined six-image
   provenance, scan, and OCI-handoff checks.
2. PR #244 already descends from current `backend/main` through its integration
   merge and contains the reviewed candidate ancestry represented by PR #201
   at `4443d68e78064dcb03af64f622bb8503bcd8c52b`. PR #201 itself is conflicting
   against the current base and its approvals refer to older commits. Rather
   than replaying candidate patches, the owner may choose to retarget PR #244
   to `backend/main` after inspecting its complete 29-commit ancestry from that
   branch. This makes
   the inherited candidate work visible for one fresh exact-head review; it
   does not transfer old approvals. Request independent review and require all
   checks on the final head before any merge. Alternatively, PR #201 must first
   be reconciled to current `backend/main`, retested, and freshly approved, and
   PR #244 must then be checked for overlap before it is updated.
3. PRs #240 and #242 are open drafts with review requests but no submitted
   reviews. Their relevant file contents match changes already in PR #244, but
   their commits are not ancestors of it. Do not cherry-pick or reapply those
   edits. After the combined diff is reviewed, the owner can close them as
   superseded or keep them open until the replacement is accepted.
4. PR #243 is a separate open draft against `main` for release-control workflow
   changes. Keep it separate from backend source integration; its scan-only
   run passed on its recorded source and skipped publication, which did not
   publish these candidate images. Require its own exact-head review and checks.

No PR was retargeted, merged, closed, or approved as part of this runbook
update. The approved deployment pins remain root `c45ae40c8f054abd35c8698f838056be9122663d`
and frontend `4ba640f1ce7eb5fd6eda81030d4567e0ca4feb9e` until a separate
reviewed source transition is accepted.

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

## Historical owner-reported database checks (2026-12-06; superseded)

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

## Historical verified starting inventory (superseded by the 2026-12-11 inventory above)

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

The existing browser VM has no public IP, but no approved interactive session
or working private browser route is recorded; the previously inspected Bastion
resource had no usable IP configuration. The minimum access action is for the
owner to authorize a time-limited session through an already-approved private
operator path to that VM, then verify the browser can reach only the candidate
frontend/API from the `owner-browser-vm` subnet. Do not send a URL or create a
new runner/access resource before that path is verified. For database
catalog inspection, no dedicated least-privilege candidate inspector role and
approved runner are verified. The existing authentication preflight and
migrator jobs are not general SQL runners; do not start them. The owner must
approve a narrowly scoped catalog-reader role and a manually triggered
VNet-connected `psql` runner, with secret references and cleanup, before a
read-only inspection can be run.

This review authorizes no Azure mutations or image publication. The publication
ACR is in `rg-scrolith-kyc-pr179-candidate-20261127`, but the separate workload
ACR is in `rg-scrolith-kyc-private-candidate-20261126`; the latter is outside
the candidate resource-group scope and remains in legacy permission mode. Do
not publish to either registry, import images, or deploy workloads until a
separate approval authorizes the exact registry scope and artifact. The
publication ACR's existing repository-conditioned roles do not make its
network endpoint private. Both ACRs currently report public network access
enabled; resolve whether private registry reachability is a requirement before
claiming the overall candidate path is private.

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

## Current candidate architecture and control reconciliation (read-only, 2026-12-11)

The acceptance Bicep and validator in this proposal were restored from the
protected-main versions at d8c6a4b050a86eda3724fe036630d31168054481.
git diff --ignore-space-at-eol confirms there is no semantic delta from
those files; CRLF normalization accounts for the displayed working-tree
diff. The contract tests and this runbook add candidate-specific assertions
and current evidence. The uncommitted proposal still requires review and new
exact-head CI.

The template preserves two distinct registries:

- Publication ACR scrolithkycpr179cand20261203 is in the candidate resource
  group. Its repository Reader/Writer changes are optional, default off, and
  gated by the exact UPDATE_KYC_CANDIDATE_ACR_ABAC acknowledgement. The
  metadata Reader is scoped to this registry and grants no repository data
  actions. The source does not change the registry's mode or current grants.
- Workload ACR scrolithkyccand20261126 is in
  rg-scrolith-kyc-private-candidate-20261126. The template references the
  existing id-kyc-pr179-acr-pull-accept identity and its existing pull grant;
  it does not create a cross-resource-group role assignment. All six ACA image
  references use this workload registry by immutable digest.

The read-only check found the publication registry in ABAC mode with a
repository-conditioned Writer and Reader for the six named KYC repositories,
plus a registry-scoped metadata Reader for the publisher. The workload
registry remains in legacy mode and has two registry-scoped AcrPull
assignments and one registry-scoped AcrPush assignment for the separate
scrolith-kyc-candidate-image-gha service principal. That writer is
unconditioned at the registry scope. It is pre-existing, was not created by
this proposal, and must be reviewed by the owner before any workload-registry
publishing; do not modify it here. Both registries have admin users disabled,
but publicNetworkAccess is Enabled. These are authenticated public endpoints,
not private-only registry paths. Do not claim the complete candidate estate is
private.

The workload gate requires DEPLOY_KYC_CANDIDATE_WORKLOADS, the existing
workload ACR pull acknowledgement, PostgreSQL verify-full acknowledgement,
the exact candidate ACA domain, the root commit
c45ae40c8f054abd35c8698f838056be9122663d, the approved frontend source
4ba640f1ce7eb5fd6eda81030d4567e0ca4feb9e, six digest inputs, and
versioned Key Vault URIs. PR #244's proposed submodule gitlink
97a00403fc2c95ca560731fa1bd8038b704ca391 has no independent approval and
is not accepted by the deployment source pin. It does not silently replace
the approved 4ba640... frontend pin.

The API and frontend have external ingress inside an internal ACA environment
and a subnet allow rule for the existing browser VM; this is VNet reachability,
not internet ingress. The scanner has internal-only ACA ingress and the API
uses the mTLS bridge with hostname and CA validation and CLAMAV_FAIL_OPEN=false.
The API includes a loopback-only Redis sidecar; it is ephemeral and is not a
durable Redis service. Candidate policy approval is still needed to use that
sidecar for acceptance because restart loses its in-memory state. The
migrator is a manually triggered job and is not run by deployment.

The API and migrator use separately scoped identities and versioned Key Vault
references. Their PostgreSQL CA bundle is mounted at
/mnt/kyc-postgres-ca/ca-bundle.pem; the API URL is configured for
sslrootcert/verify-full, and the Prisma CLI path has strict TLS options.
These are source-configuration facts. The current live Key Vault references,
secret resolution, and Prisma's effective TLS behavior against the Azure
candidate database were not verified. No secret value, database password, or
certificate private key was retrieved.

No current-template Azure what-if was run. The older 2026-12-05 what-if
described below used the superseded external-ACR-gate template and synthetic
Key Vault names; it is historical only and is not a plan for the current
Bicep or a deployable validation. A fresh what-if with reviewed existing
candidate vault names and exact approved image digests is still required before
any separately authorized apply. No Azure resource was changed in this review.
## Historical image-scan findings and unresolved policy gate (superseded by run #48542965057 above)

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

## Historical operator sequence — do not execute; superseded by this release plan

Before any future execution, obtain independent approvals on the exact current
PR #241/#244 heads, a current cost and cleanup authorization, an approved private
browser access method, candidate-only DB roles and secret references, and a
fresh what-if for the restored templates. Then run a scan-only build from the
exact approved root/frontend pair. Do not publish or deploy the existing local
archives. A workload what-if must preserve the two-registry split, require the
existing workload pull and PostgreSQL TLS acknowledgments, use the pinned
domain/source/digests, and leave optional publication ACR role changes off.
Inspect all changes; stop on any cross-group role creation, production target,
unexpected mutation, or stale/unreviewed frontend pin. Preserve the unhealthy
API revision as a forensic reference, not a healthy rollback target.

The operator commands and conditions in the older sequence below describe the
former proposal and must not be used for a release.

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
| Clean synthetic upload | Authenticated upload returns success; `KYCDocument` is private and clean; object exists only in `kyc/clean/`; no public or signed URL returned; audit event records clean promotion. | Not run; existing candidate API revision is unhealthy and frontend image is stale. |
| EICAR test object | Upload returns malware rejection; no object exists in quarantine, clean, or rejected prefixes after completion; database state contains no retrievable file reference; logs contain no file bytes. | Source-level no-persistence regression passes; candidate HTTP/Blob/database acceptance not run because the existing API revision is unhealthy. |
| Scanner unavailable | Candidate scanner is made unavailable in a controlled window; upload returns 503; there is no Blob object in any KYC prefix and no residual `KYCDocument` file reference; no clean promotion occurs. | Source-level fail-closed/no-persistence regression passes; candidate outage/Blob/database acceptance not run because the existing API revision is unhealthy. |
| Profile photo | Synthetic upload is authorized for the account, saved reference reloads, and the avatar updates; KYC bytes are never used as an avatar. | Not run against candidate services. |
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

Earlier planning notes quoted about `$181/month` idle, `$188` for one pilot,
and `$788/month` sustained. Those figures are unverified historical estimates:
they are not reconciled to a current account cost export, current meter rates,
or all variable charges, and are not a hard cap. They must not be used as an
approval quote. No current account-specific USD estimate is available in this
review. The existing `$200` subscription budget includes baseline charges and
is an alert, not an incremental limit or spending stop.

For planning only, propose one acceptance window of at most two hours, with the
first billable app start recorded in UTC and task-owned workloads stopped at
the end. The resource requests above imply up to 7 vCPU-hours and 14 GiB-hours
for two active hours, plus up to 0.25 vCPU-hours/0.5 GiB-hours for one
30-minute migrator attempt; this excludes private-endpoint hours, DB/storage,
logs, network, ACR, and other variable charges. A cleanup deadline of 30
minutes after the window and cleanup owner are **not approved or assigned**.
Before creating or starting anything, the owner must supply a complete
account-specific estimate, approve the window/deadline, and name the primary
and backup cleanup operators. If a hard cap is required, define an enforceable
operational stop; an Azure budget alert cannot guarantee one.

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
