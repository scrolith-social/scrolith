# KYC candidate image and acceptance runbook

## Current status snapshot — 2026-12-10 UTC

This snapshot supersedes earlier dated status summaries below; historical records remain unchanged.

### Release-control validation

PR #243 is open and draft at `a5cacc544dfda69a8c9d6dba7eff4f5f14f449c8`, based on `main` at `d8c6a4b050a86eda3724fe036630d31168054481`. It contains the Go TLS-bridge toolchain correction and related release-control/runbook changes. It has not been independently reviewed or merged. The exact-head run [#48532982953](https://github.com/scrolith-social/scrolith/actions/runs/48532982953) succeeded. Its six-image job checked out application root `c45ae40c8f054abd35c8698f838056be9122663d` and frontend gitlink `4ba640f1ce7eb5fd6eda81030d4567e0ca4feb9e`, built `linux/amd64` OCI archives, generated SBOM/provenance evidence, and scanned the resulting images using Trivy 0.76.2. The refreshed vulnerability database was downloaded at `2026-12-10T11:13:16Z` (`UpdatedAt` `2026-12-10T09:47:28Z`).

The six-image handoff validator ran against the generated evidence and archives before archive upload and emitted `validated_scanned_oci_handoffs=6` in the job log. Publisher and production deployment jobs were skipped. The following are **local OCI index digests only**; they are neither ACR digests nor deployed images:

| Image | Local OCI index digest | Unsuppressed Trivy result |
|---|---|---|
| API | `sha256:88a0e83cb19bcc9f49eb33894761ab73591ac6195e2ef72ac51ac2798c46b8f2` | 0 vulnerabilities, 0 misconfigurations, 0 secrets |
| Migrator | `sha256:e59f4377f65d31720a7bce9f58b84778817f2cb7ede0b333b5039f3aa7624643` | 0 vulnerabilities, one visible LOW `DS-0026`, 0 secrets |
| Frontend | `sha256:7251568b2dc0ee775acc87d1f55ba7ba564de69af6524ebb916d2f34b7f286a8` | 0 vulnerabilities, 0 misconfigurations, 0 secrets |
| ClamAV | `sha256:8373f401079d8b7fa4f245abc979b78eeef64b988531f4c33489d99adac9ffc6` | 0 vulnerabilities, 0 misconfigurations, 0 secrets |
| ClamAV TLS bridge | `sha256:402af8baaa061e25f938c027854d3c4463116bce5904795018e71da3f0cde351` | 0 vulnerabilities, 0 misconfigurations, 0 secrets |
| Redis | `sha256:dd35e818d068d2d97b61cffcc7a6ae9cb5944272d1f6d49c3f0b27183f9e4f62` | 0 vulnerabilities, 0 misconfigurations, 0 secrets |

The migrator `DS-0026` finding remains visible and covered only by the existing candidate-only disposition expiring `2027-03-04`; it was not suppressed. Evidence artifact `16398778317` (expires `2026-12-24T11:17:57Z`) and diagnostic artifact `16399747639` (expires `2026-12-24T11:17:55Z`) are retained by the run. The OCI archive artifact `16398854295` is 614,797,004 bytes and expires `2026-12-11T11:17:59Z`; it was not downloaded to the constrained workstation. No image from this run was published or imported.

### Candidate acceptance remains NO-GO

The read-only Azure inventory found the candidate Container Apps environment `cae-kyc-pr179-cand-20261127` in the approved candidate resource group with an internal VNet configuration. The candidate API `ca-kyc-pr179-api-cand` still has an `ActivationFailed`/unhealthy active revision and app ingress marked external; the candidate frontend ingress is also marked external. Do not use that signup path for acceptance or provide it as a private account-creation URL. No synthetic authenticated upload acceptance was run. The browser VM exists on the candidate VNet, but a private browser-to-application path and authenticated session have not been verified.

A durable PostgreSQL 17 Flexible Server and private Blob storage are present in the candidate resource group. No SQL was run: migration-ledger state and runtime database authentication remain unverified. The API template’s loopback Redis sidecar is ephemeral and is not a durable Redis architecture. No inference, KYC, profile-photo, malware, scanner-outage, or reload-persistence acceptance is established by image scans or health metadata.

The subscription’s `$200` budget is a baseline-inclusive alert, not an incremental pilot cap or spending stop. The account-specific Cost Management query was throttled (`HTTP 429`), so current usage/forecast and a complete short-window estimate remain unavailable. Do not start or create billable candidate workloads until the owner approves a bounded spend target, test window, cleanup deadline, and cleanup owner, and a private authenticated path is verified. Production remains outside this candidate procedure and unchanged.

**Current decision (2026-12-08): Candidate acceptance is NO-GO.** PRs #229, #231, and #232 are merged: #229 at `c16e4a1a1a6b7cb132adb39b618b440418dec754`, #231 at `4443d68e78064dcb03af64f622bb8503bcd8c52b` into candidate branch `codex/image-upload-persistence-20261201`, and #232 at `44c5de943af6ebbf9f525ec643c0677e85a390fe`. GitHub still reports that candidate branch at `4443d68e78064dcb03af64f622bb8503bcd8c52b`; the reviewed root `c45ae40c8f054abd35c8698f838056be9122663d` is its ancestor. This does not make the candidate source part of `main` or `backend/main`. The exact-head Backend PR Verification runs passed for #229 ([#47813318370](https://github.com/scrolith-social/scrolith/actions/runs/47813318370), source `cc1f50626f96d6380609a1e2925652cf0e6ae82e`) and #231 ([#47829922305](https://github.com/scrolith-social/scrolith/actions/runs/47829922305), source `c45ae40c8f054abd35c8698f838056be9122663d`).

PR #230 remains open and draft at reviewed head `469603a49277a4e41196d45b0f818f307c6fe4a3`. Its exact-head six-image run [#47759466687](https://github.com/scrolith-social/scrolith/actions/runs/47759466687) built and scanned six OCI archives from the corrected c45 source; publisher was skipped. The one-shot migrator's LOW `DS-0026` exception is candidate-only and expires after 2027-03-04. No c45 image was published or deployed.

PR #233 remains open and draft at `d826f9b7195ff3b7fa545925d440475eb0e325ab`. Its exact-head standard CI [#47857769026](https://github.com/scrolith-social/scrolith/actions/runs/47857769026) and secret/deployment policy CI [#47857768841](https://github.com/scrolith-social/scrolith/actions/runs/47857768841) passed. Six-image run [#47857768928](https://github.com/scrolith-social/scrolith/actions/runs/47857768928) built all images but failed its unsuppressed migrator scan on MEDIUM `CVE-2026-144291` (`glob` 7.2.3; fixed version 14.0.6) and LOW `DS-0026`; publisher was skipped. That run used root `18b574e454f6d48e4eb7c79656a87d822bef3c5b`, not c45, and does not validate the corrected application source. No finding was suppressed.

This integration branch combines the exact PR #230 and #233 heads through normal ancestry-preserving merge commits. PR #230 was approved at its exact head; PR #233 had no approval. Those approvals and prior check results do not transfer to PR #234. PR #234 remains open and draft; `webskilldesign` is requested for fresh review of the current exact head, and no review has yet been submitted. Candidate provisioning and authenticated KYC/profile-photo acceptance remain **NO-GO** pending independent release-control review, migration-policy review, private-runner, cost, database, and owner-approval gates. No production deployment is part of this candidate process.

The integration branch is `codex/kyc-release-controls-integrated-20261208`. Its first merge commit `67d86e594c1c27414bb9e9c18d1572608c6bad03` has parents `65f405b57249b0424c44c3c843f06806edb35111` and PR #230 head `469603a49277a4e41196d45b0f818f307c6fe4a3`. Its second merge commit `a7ea2db2a98b80ccac512611eb55e45a96f57012` has parents `67d86e594c1c27414bb9e9c18d1572608c6bad03` and PR #233 head `d826f9b7195ff3b7fa545925d440475eb0e325ab`. The integration retains both source heads and does not rewrite either history. The reviewed application root remains `c45ae40c8f054abd35c8698f838056be9122663d`, with frontend gitlink `4ba640f1ce7eb5fd6eda81030d4567e0ca4feb9e`; the integration merges release-control changes only and does not advance `main` or modify either source PR.

Local integrated validation on 2026-12-08 passed 105/105 `scripts/kyc-candidate-*.test.mjs` tests and compiled both candidate Bicep entry points with Bicep CLI 0.49.2. The first fresh exact-head GitHub validation for PR #234 ran on integration head `bd2675955747e6ce955d18a0a306d6f82ad4d277`; those results are recorded below. They are evidence for that immutable head and must not be attributed to a later source change.

## Integrated PR exact-head validation - 2026-12-07 UTC

The exact-head PR run [#47905189973](https://github.com/scrolith-social/scrolith/actions/runs/47905189973) completed successfully on PR #234 head `bd2675955747e6ce955d18a0a306d6f82ad4d277`. The prerequisite check confirmed PR #210 was merged with independent approval on its final head. The image job checked out application root `c45ae40c8f054abd35c8698f838056be9122663d`, initialized frontend gitlink/commit `4ba640f1ce7eb5fd6eda81030d4567e0ca4feb9e`, used `linux/amd64` and no-cache builds, and generated OCI archives, SBOMs, provenance, and redacted scan reports for all six images. Trivy `0.76.2` used the refreshed database downloaded at `2026-12-07T19:56:13Z`; its database `UpdatedAt` value was `2026-12-07T13:03:22.937857818Z`.

The six-image job passed the repository's unsuppressed scan policy. Five images reported zero vulnerabilities, zero misconfigurations, and zero secrets. The one-shot migrator reported zero vulnerabilities, one visible LOW `DS-0026` misconfiguration, and zero secrets. The policy records this exact one-shot finding as the candidate-only accepted exception, review/expiry `2027-03-04`; no scan finding was suppressed. This is not a zero-finding result for the migrator.

| Image | OCI archive SHA-256 | OCI index digest | `linux/amd64` manifest digest | SBOM SHA-256 | Redacted scan SHA-256 | Findings (vuln / misconfig / secret) |
|---|---|---|---|---|---|---|
| API | `e09e96c5a5dae056273edb3497ff05f11b0ac7c73ed00469c1cb0037f7048242` | `sha256:1ac7400bdf73203cd1593ed388cb09da774a3ca837435e5f9507c4ebb336c989` | `sha256:4c6ea3e2fc8a17357c7c640c563187f1176c43aaf86af91458468e48b005d3c4` | `43d9626157ae559360751ba968cf5b6e14a231ace0a317a2802298927ccbdda9` | `408f0493270e6df8781c5d37d0297a206d061ad7b1c954f478ce944987d64c3f` | 0 / 0 / 0 |
| Migrator | `e3faca9f1aca751f7e58d0a94f9218b9ed73cc3081ec3508a54276bcdcc0b561` | `sha256:1743b555391dddbbc60dfc56f6ee02037b3120ed1a15843614ccc985bf69bd20` | `sha256:333f2d36a5be6d917b7e1db97e1be38654963630f1da626a7e906a9ab0dd4df3` | `c83a945e120d6849d7b0cc8e136eb7cafbcc1c3b133da4434e63852a2a576306` | `109cf692923f7322d6c55e520dd57aeee108796bbc3f0acf15b1c21ebb905fc1` | 0 / 1 LOW DS-0026 / 0 |
| Frontend | `5dc9c923d888a55346ee98b7eab3fcb0472187e72888a442ff87308c6e120c9a` | `sha256:99f0e2a2651f0002653e2bdef377173d35e1d4d6ba9bc915b68321a553b69a48` | `sha256:9ac7b7bc498993884880bf305a1c11641a0fb0737206ebadd442c6bb01fb95c1` | `10925a74248b916bcd75fe55f8ad7449de127dba87d278e55310a8d18dfeeb16` | `d92a56f55019f80f1d70b0323f67b5279369c0a387f82c6b8639de04908e4aaf` | 0 / 0 / 0 |
| ClamAV | `7046d999b3abdf76f8ad43244c7ec9431b5d2818cc89dff8b28265382399e00b` | `sha256:f9ec3917af7a9b018c1259c91887cc64d68e8943d591e3b4a03027f5faca61a3` | `sha256:d20708a15e416e4cc15c00c6724cf1658a6668b0e9d8790b6fec14ecf3d6477a` | `8239f621aef0badb81b2858daec911240837918e6757ba86235190e1f18cecf1` | `55b1dfb7637697e1f86f95d2bf0621aa84e51b98c769c6d98b4219b5c290e782` | 0 / 0 / 0 |
| ClamAV TLS bridge | `1568c9de4bd748b00e5d6d89b04c9852c0c83ad6495afd562dd01dee7f059e9d` | `sha256:31f3e6a641debc2dae12eb87810e6be2aac7a6f95642237d64bc7883e474320a` | `sha256:fa076a221b52d957ec38bc1ad033e91ed28b0a8b390a49579d9b325712094afa` | `bf2e2ea11d1482305f17221de29d1ca033e15c2d888f8ffaf7c03aa51662507e` | `e452aea4b588103f6b7a07e7e02d77b642c20838a40db01efb2fcfee99964254` | 0 / 0 / 0 |
| Redis | `0650ba9beca8f1a9d1334a2e270e30f91d696a5dd2d62452f7f412f2158da74b` | `sha256:a533e47b7aa3289257b2bb85dae37b60c54317e4d35d711ba9fcdd0025b3d09a` | `sha256:1dd50138447e77864df32e0644a1cd86d749546d3ddd12ffb35277507d71235f` | `88ff13d373e3a8d89d8bdbc856196dc74fa69d9b51f2f57cf8c7a04635df5484` | `7884d89c33b81497eb184307488c4ce4a3a36f72c1699aa96fba8be2cb7a646f` | 0 / 0 / 0 |

The redacted reports, source-image provenance summaries, Buildx metadata, SBOMs, smoke results, and scan inputs are retained in evidence artifact [16098806816](https://github.com/scrolith-social/scrolith/actions/runs/47905189973/artifacts/16098806816) (artifact SHA-256 `92e2f452664dd657d92df88cd8eb908531013ff1c400267354f56fa5f1990720`). Buildx comparison diagnostics are in [artifact 16096629070](https://github.com/scrolith-social/scrolith/actions/runs/47905189973/artifacts/16096629070). Exact scanned OCI archives are in [artifact 16097852114](https://github.com/scrolith-social/scrolith/actions/runs/47905189973/artifacts/16097852114), archive SHA-256 `12718283206dbfe5ee57dafe21befdc596087917e210ffc0b9649df454976b20`; this 614,798,028-byte artifact expires `2026-12-08T20:00:33Z`. These are local OCI build artifacts; no publication-registry or workload-registry digest was created.

Redis container smoke reported PING and health passed, running as UID:GID `999:1000`. ClamAV container smoke reported healthy, healthcheck exit 0, clean synthetic sample accepted, and EICAR signature detected. The smoke artifact did not run localhost address-family probes, and these container checks do not prove API-to-scanner mTLS or authenticated upload acceptance.

Other exact-head checks on `bd2675955747e6ce955d18a0a306d6f82ad4d277` passed: [CI - Inject Secrets and Deploy #47905189735](https://github.com/scrolith-social/scrolith/actions/runs/47905189735) (production deploy skipped) and [CI #47905190128](https://github.com/scrolith-social/scrolith/actions/runs/47905190128) (frontend build/tests passed; Cypress E2E and deployment steps skipped by workflow configuration). The six-image publisher job was skipped for the pull-request event. No image was pushed/imported, no workload was deployed, and no Azure or production setting was changed. The successful code-bearing head remains PR #234's exact build-and-scan evidence; subsequent documentation-only changes require their own exact-head checks.

Read-only Azure metadata was rechecked on 2026-12-08 in subscription `d256e51d-950a-4141-9209-462302844a14`, tenant `3d2dc6a0-4ad4-4fa4-8c11-7a26b6bc99e5`. The publication ACR remains Basic / `AbacRepositoryPermissions`, admin user disabled, public access enabled, and has exact-scope conditioned Repository Writer and Reader assignments plus exact-registry Reader metadata access. The separate workload ACR remains Basic / `LegacyRegistryPermissions`, admin user disabled, public access enabled, with existing `AcrPull` and registry-wide `AcrPush` assignments. Both registries report no private endpoints; the candidate resource-group private DNS inventory has no `privatelink.azurecr.io` zone. Read-only ARM queries show the API, frontend, and scanner still use the earlier workload-registry digests listed below. No c45 image is published. No Azure resource, role assignment, database, or setting was changed.

This runbook tracks candidate-only release status. Entries marked with older dates below are historical snapshots and do not supersede this current status.

## Source and digest evidence (snapshot 2026-12-07; historical)

The immutable application source approved for the candidate integration is root `c45ae40c8f054abd35c8698f838056be9122663d`; its candidate integration merge is `4443d68e78064dcb03af64f622bb8503bcd8c52b`. The frontend gitlink is `4ba640f1ce7eb5fd6eda81030d4567e0ca4feb9e`. The root remains descended from established candidate source `18b574e454f6d48e4eb7c79656a87d822bef3c5b` and required historical ancestor `eee4fa18f3a84d554aadea5ac0b2073f0dd51efb`.

PR #233 corrects the source-tag defect: image tag suffixes are derived from the full validated root SHA, and the handoff validator and publisher reject evidence with an old or mismatched source suffix before registry authentication.

The six-image evidence in run [#47759466687](https://github.com/scrolith-social/scrolith/actions/runs/47759466687) is for source root `c45ae40c8f054abd35c8698f838056be9122663d` and frontend gitlink `4ba640f1ce7eb5fd6eda81030d4567e0ca4feb9e`. Trivy 0.76.2 used the refreshed database downloaded at `2026-12-07T05:52:58Z` (database `UpdatedAt` `2026-12-07T01:06:13Z`). All six `linux/amd64` OCI images built and completed unsuppressed vulnerability, misconfiguration, and secret scanning. All reported zero vulnerabilities and zero secrets; five had zero misconfigurations and the one-shot migrator had only LOW `DS-0026`, explicitly visible under the candidate-only exception with review/expiry date 2027-03-04. The publisher job was skipped. The OCI index and platform-manifest digests in the PR #230 record identify local build artifacts only. They are not ACR digests and are not deployed revisions.

There are four distinct image identifiers in this release process:

1. **Local OCI artifact digest:** generated by the credential-free build and scan; this is the only c45 image evidence currently available.
2. **Publication ACR digest:** returned by the protected publisher after a registry push; no c45 publication digest exists because publication was skipped.
3. **Private workload ACR digest:** a separate immutable reference used by the existing candidate apps and job; the existing references below are older artifacts.
4. **Deployed workload revision:** an ACA revision pinning an image digest; a digest in an OCI report or registry does not prove deployment.

The older source root `18b574e454f6d48e4eb7c79656a87d822bef3c5b` was published to the workload registry by run [#47291578371](https://github.com/scrolith-social/scrolith/actions/runs/47291578371). Those historic digests and revisions must not be presented as c45 artifacts.

## Read-only Azure registry reconciliation — 2026-12-07

Read-only Azure CLI inspection used subscription `d256e51d-950a-4141-9209-462302844a14`, tenant `3d2dc6a0-4ad4-4fa4-8c11-7a26b6bc99e5`. No Azure resource or role assignment was changed.

| Registry | Resource group | SKU/mode | Public access | Private endpoints | Relevant state |
|---|---|---|---|---|---|
| `scrolithkycpr179cand20261203` (publication) | `rg-scrolith-kyc-pr179-candidate-20261127` | Basic / `AbacRepositoryPermissions` | Enabled | None | Repository-scoped publisher and pull-reader assignments are at this exact registry scope. |
| `scrolithkyccand20261126` (existing workload) | `rg-scrolith-kyc-private-candidate-20261126` | Basic / `LegacyRegistryPermissions` | Enabled | None | Existing deployments still reference this registry. It has a registry-scoped legacy `AcrPush` assignment and `AcrPull` assignments. |

The publication ACR has repository-conditioned **Container Registry Repository Writer** v2.0 for principal `02506bba-1855-46e7-b0c1-211f786afd53` (`id-kyc-pr179-acr-build-accept`), condition SHA-256 `189be753cfab23bab53b9c70101d772c9d1188a3ec24e378045194f9b5d2388b`, restricted to `scrolith/kyc-api`, `scrolith/kyc-migrator`, `scrolith/kyc-frontend-candidate`, `scrolith/clamav`, `scrolith/clamav-tls-bridge`, and `scrolith/kyc-redis`. The same identity has built-in `Reader` at the exact registry scope for control-plane metadata. Principal `3a197359-d05d-41dc-ad08-e58252335c44` (`id-kyc-pr179-acr-pull-accept`) has repository-conditioned **Container Registry Repository Reader** v2.0, condition SHA-256 `2d8f3e59aebadfcd41936cfac6478459f36d2af339d8e91e81df43c52ee7371d`, over those six repositories. The conditions and exact scopes were read back from Azure; their full condition text is intentionally not duplicated here.

The workload ACR has a registry-scoped legacy `AcrPush` assignment for service principal `scrolith-kyc-candidate-image-gha` (principal `89538443-e22f-4b91-9e7d-f4c346da4c2c`) and registry-scoped `AcrPull` assignments for principals `e85568df-66a0-452c-a673-ddb50f856a1d` and `3a197359-d05d-41dc-ad08-e58252335c44`. This legacy writer is broader than repository scope and must not be reused to transfer new images without a separately reviewed least-privilege design. The two registries have no private endpoints, and the candidate resource group has no `privatelink.azurecr.io` private DNS zone. Therefore “private workload” ingress does not make ACR network access private.

The currently ready candidate workload revisions still use old workload-registry references:

| Workload | Ready revision | Existing image digest(s) |
|---|---|---|
| `ca-kyc-pr179-api-cand` (external ingress) | `ca-kyc-pr179-api-cand--oc05yr3` | API `sha256:2b3e6a901a5ca53e53c21271fc378e56c9932f6effbce7d565accb80f6aef127`; Redis sidecar `sha256:55fc72dfca46bc26abc8130453e88422d7bc070ac06cc8c6ae019d9fcab9ba40` |
| `ca-kyc-pr179-frontend-cand` (external ingress) | `ca-kyc-pr179-frontend-cand--f64yts2` | Frontend `sha256:aa8acc1aeb180599af51eef43802044252661f3d0c9b019b4502714400e84fdc` |
| `ca-kyc-pr179-scanner-cand` (internal ingress) | `ca-kyc-pr179-scanner-cand--8l8j2cn` | ClamAV `sha256:8c72491b4a3613f4f18c987db12588fa63b5c07427faf828ffdece2f4a0c5474`; bridge `sha256:940ce503de1b03647bdfc47658efdd38356f6eca91248f938e691b3fa51d49a3` |
| `job-kyc-pr179-migrator-cand` (manual job) | Succeeded | Migrator `sha256:58a5cce9d846fd7aae8e9300711c0531f2e7bae8ef4898d5f11c99f06222ee92` |

The publication ACR control-plane configuration and assignments are readable, but `az acr repository list` failed with “authentication required.” No ACR token or data-plane login was attempted. Accordingly, Azure data-plane inventory cannot confirm whether any repositories or older artifacts exist in the publication ACR. The evidence establishes only that run #477594 skipped publication and that the listed currently deployed workloads reference the separate workload ACR.

### Bicep registry routing discrepancy and required correction

Historical Bicep revision `fb92781df9708a4d00055a032aef828a73c58dbf` preserved the two-registry model: the workload pull registry was `scrolithkyccand20261126` in `rg-scrolith-kyc-private-candidate-20261126`, with an explicit cross-resource-group scope acknowledgment. PR #230 at its reviewed head instead set the publication ACR as the workload image source and omitted both PostgreSQL CA mounts. The integration branch corrects these regressions without changing PR #230: repository-conditioned Reader/Writer/metadata role modules remain scoped to publication ACR `scrolithkycpr179cand20261203`; all six workload image references use the existing workload ACR `scrolithkyccand20261126`; and Bicep references the already-existing workload pull identity rather than creating or granting a new role. Workload deployment is separately gated by `USE_VERIFIED_KYC_WORKLOAD_ACR_PULL`. The database CA URI parameters and mounts are restored for API and migrator at `/mnt/kyc-postgres-ca/ca-bundle.pem`.

The two-registry separation does not itself complete the image transfer. The publication ACR is Basic / `AbacRepositoryPermissions`; the workload ACR is Basic / `LegacyRegistryPermissions`, public network access is enabled, and neither registry has a private endpoint. A c45 publication digest is not a workload-registry digest. Any transfer must be a separately reviewed and approved operation that verifies source and destination digests, platform manifests, SBOM and provenance linkage, and immutable workload references. Do not use the existing registry-wide `AcrPush`. The observed workload ACR `AcrPush` principal is `89538443-e22f-4b91-9e7d-f4c346da4c2c` (`scrolith-kyc-candidate-image-gha`); no reference to that principal was found in the checked-in workflows/scripts/templates, which does not rule out external consumers. The owner must identify any operational dependency before any role cleanup is proposed. No ACR settings or assignments were changed.

The API and migrator receive separate versioned CA-bundle Key Vault references and mount the raw PEM at `/mnt/kyc-postgres-ca/ca-bundle.pem`. The versioned `DATABASE_URL` payloads must use strict hostname verification and reference that mounted CA (for example, `sslmode=verify-full` and the corresponding `sslrootcert` path); do not expose or log those payloads. The deployment validator checks that each CA URI is versioned and belongs to its component vault. A successful Bicep compile/static contract is not a substitute for the separate previously recorded PostgreSQL TLS positive and negative client tests or candidate runtime connectivity checks.

**Release stop:** do not publish, import, deploy, or alter ACR permissions until the integration branch has fresh exact-head CI and independent approval, the migrator scan has an accepted disposition for every finding, and the owner reviews a digest-preserving transfer path. No c45 images have been published to either registry or deployed. Existing candidate ingress is external for API and frontend, constrained by candidate browser-subnet IP restrictions; no authenticated KYC acceptance is established by this inventory.

## Scope and immutable source

The merged candidate workflow currently on `main` retains its earlier root pin `18b574e454f6d48e4eb7c79656a87d822bef3c5b` and frontend gitlink `4ba640f1ce7eb5fd6eda81030d4567e0ca4feb9e`. PR #230 proposes the newer reviewed candidate source root `c45ae40c8f054abd35c8698f838056be9122663d` with that same frontend gitlink. The exact c45 OCI evidence is from run #47759466687; it is not evidence that the merged `main` workflow has been advanced to c45 or that those artifacts were published.

- Application root/API/migrator/scanner source: `c45ae40c8f054abd35c8698f838056be9122663d`.
- Candidate integration tip: `4443d68e78064dcb03af64f622bb8503bcd8c52b`.
- Frontend source checkout pin: `4ba640f1ce7eb5fd6eda81030d4567e0ca4feb9e`.
- Publication registry: `scrolithkycpr179cand20261203.azurecr.io`.
- Existing workload registry: `scrolithkyccand20261126.azurecr.io` in `rg-scrolith-kyc-private-candidate-20261126`.

The corrected c45 source descends from Redis fix `cc1f50626f96d6380609a1e2925652cf0e6ae82e`, previous candidate root `18b574e454f6d48e4eb7c79656a87d822bef3c5b`, and required ancestor `eee4fa18f3a84d554aadea5ac0b2073f0dd51efb`. The candidate application integration tip `4443d68e78064dcb03af64f622bb8503bcd8c52b` merges the Redis and migrator fixes. The six-image workflow, builder, OCI evidence, publisher, and Bicep proposal must all bind to the exact c45 root and frontend pin; all current image tag suffixes are derived from the SHA in validated source evidence. The historic 18b and eee SHAs remain only for ancestry and historical-release evidence. Historical backend/main history is not merged into the candidate application source. All six images are built for `linux/amd64` with `--pull --no-cache --provenance=mode=max` and
exported as OCI layout archives (`--output type=oci,dest=...`), not loaded with
`--load`. The evidence records source commits, root parents, effective
Dockerfile and context hashes, Buildx metadata, archive SHA-256, OCI index,
platform-manifest and config digests, the Buildx provenance attestation, and
source-image provenance. Trivy scans a Skopeo-materialized OCI layout directory
from that archive with digest preservation; the workflow verifies the layout's
linux/amd64 manifest digest equals the archive validator's platform-manifest
digest and records a hashed scan-input identity. The CycloneDX SBOM is generated
from the same verified layout. The protected publisher receives the original
OCI archive, verifies its archive and scan-input identities before registry
authentication, publishes that archive, confirms the registry digest, then
scans the immutable registry digest. Redis is rebuilt, not mirrored: the official Redis
7.4.12 amd64 image is used only as a digest-pinned binary source, and the final
runtime is a separately pinned Alpine 3.24.4 image containing the fixed
signed/checksummed packages described below.

The six required candidate repositories are:

| Image | Candidate repository |
|---|---|
| API runtime | `scrolith/kyc-api` |
| Migrator | `scrolith/kyc-migrator` |
| Frontend | `scrolith/kyc-frontend-candidate` |
| ClamAV | `scrolith/clamav` |
| mTLS bridge | `scrolith/clamav-tls-bridge` |
| Redis | `scrolith/kyc-redis` |

Run #47008701805 ran after PR #212 was merged to `main` at
`7e50e3afa90e4c8a2748ff0c7e657f38d9dccc30`. Its PR #210 approval gate passed.
The API, migrator, frontend, ClamAV, and TLS-bridge image builds each exited 1.
The run retained their raw logs only in a private temporary runner directory and
did not include those logs in artifacts. Therefore the exact causes of those
five failures are **not established**; any failure class produced by a future
run is a bounded diagnostic, not a substitute for private log investigation.
Redis built, but its unsuppressed report contained 27 vulnerabilities (8 high,
17 medium, 2 low) and DS-0002 (root/high), DS-0025 (APK install without
`--no-cache`/high), and DS-0026 (missing health check/low). The prior TLS bridge
Dockerfile configuration scan also reported DS-0026. The publisher was skipped:
no image was published, no registry digest was created, and no workload was
deployed.

### Buildx exporter diagnosis — run 47062208591

The exact-head credential-free run
[47062208591](https://github.com/scrolith-social/scrolith/actions/runs/47062208591)
used PR head `41f7d172fec5500d3377a3fb850c6fe11e144163` and verified the same
pinned root and frontend gitlink above. Its redacted runner evidence records
Docker client/server `28.0.4`, Buildx `v0.39.1`, BuildKit `v0.35.1`, the
`docker-container` builder, and Docker's classic image store.

The credential-free pinned Alpine canary produced these results:

| Buildx output options | Result |
|---|---|
| `--load --provenance=mode=max` | Failed, exit 1 |
| `--load --provenance=false` (diagnostic only; discarded) | Passed, exit 0 |
| `--output type=oci,dest=... --provenance=mode=max` | Passed, exit 0 |

The comparison is classified `load-and-max-provenance-interaction`. This
isolates the observed failure to the `--load`/max-provenance exporter
interaction in the shared canary, while not proving that every application
build failure has no image-specific cause. In the same run, the six candidate
image builds all failed on the old `--load --provenance=mode=max` path with
exit 1; their diagnostic class was `unclassified-build-failure`. No OCI
archives, image scans, image SBOMs, or image provenance records were produced.
The publisher was skipped; nothing was published or deployed. This is a
diagnosis, not a successful six-image validation.

The follow-up switches only the six release builds to OCI archive output while
retaining max provenance. The three-option canary remains diagnostic and its
expected `--load` failure no longer fails the release job; the actual six OCI
builds, archive validations, runtime smoke, scans, and SBOM generation remain
the release gates. The workflow must still complete a fresh exact-head run
before any image is considered validated.

### OCI metadata validation follow-up — run 47078454502

The first exact-head run after the exporter change built all six OCI archives
successfully, but the archive validator rejected each before image scanning.
The redacted Buildx metadata artifact for all six builds identified an
`application/vnd.oci.image.index.v1+json` descriptor whose digest matched
`containerimage.digest`; it did not include `containerimage.config.digest`.
The initial validator incorrectly required that optional metadata field even
though it independently verifies the archive index, platform manifest, config
blob digest, every layer digest, and Buildx attestation blobs. Consequently no
image scan or SBOM completed, and the protected publisher was skipped. This
was a validator compatibility defect, not a reported image vulnerability.

The follow-up accepts absent config-digest metadata while continuing to verify
the config descriptor and blob from the OCI archive. If Buildx supplies the
optional config digest or descriptor digest, it must match the independently
verified archive identity. This correction still requires a fresh exact-head
six-image build, unsuppressed scan, SBOM, and Redis runtime-smoke run; the
failed run is not scan evidence.

### OCI archive-shape follow-ups - runs 47080551740 and 47084314845

Both exact-head runs built all six pinned images successfully (`build_exit_code=0`)
but stopped in archive validation before Trivy scanning, SBOM generation, or the
Redis smoke check. Run
[47080551740](https://github.com/scrolith-social/scrolith/actions/runs/47080551740)
reported the fixed classification `oci_platform_descriptor_count_invalid` for
all six archives. The validator had required a `linux/amd64` platform hint in
the OCI index descriptor. The OCI image-index specification makes that hint
optional; the image config itself carries required `os` and `architecture`
fields. The validator now derives the target from the verified config blob and
rejects a conflicting hint if one is present.

Run
[47084314845](https://github.com/scrolith-social/scrolith/actions/runs/47084314845)
then reported `buildx_attestation_descriptor_missing` for all six archives.
That validator recognized only the legacy `vnd.docker.reference.type`
annotation. BuildKit's OCI-artifact attestation format identifies provenance
by the attestation manifest's `artifactType` and its `subject`. The validator
now accepts both the legacy annotation and the OCI-artifact form, requires the
legacy reference digest or OCI artifact subject to match the verified platform
manifest, and verifies the attestation manifest/config/layer blobs. Tests cover
missing optional platform hints, contradictory hints, both attestation formats,
wrong attestation subjects, unrelated artifact types, and publisher handoff.

These failures were archive-validator compatibility failures, not image scan
results. Neither run produced a Trivy result for any of the six images; neither
is evidence of a clean scan. The next exact-head run must complete every image
scan, SBOM, provenance check, and the Redis archive runtime-smoke check before
the source can be considered validated.

### OCI descriptor shape follow-up - run 47085737043

[Run 47085737043](https://github.com/scrolith-social/scrolith/actions/runs/47085737043)
rebuilt all six images successfully, but each archive validator stopped at
`platform_manifest_malformed`. The redacted evidence contains the safe failure
classification and successful build exit codes, but not the manifest shape
needed to tell whether the referenced object is a nested index or another OCI
form. No Trivy scan, SBOM generation, or Redis runtime smoke completed; the
publisher remained skipped. The archive structure must not be inferred from
this failure.

The follow-up adds a private-log parser that emits only enumerated descriptor
media type, artifact type, annotation category, shape category, and subject
presence into the redacted evidence artifact. It never copies descriptor values,
paths, or raw diagnostics. At this stage it was diagnostic only; the next
exact-head run established the actual nested-index shape described below. Build
success is not a scan pass.

### Nested OCI layout diagnosis - run 47088508302

[Run 47088508302](https://github.com/scrolith-social/scrolith/actions/runs/47088508302)
again built all six pinned images successfully (`build_exit_code=0`). Its
redacted summaries reported for each image an outer descriptor media type of
`oci_index`, a referenced manifest media type of `oci_index`, no artifact or
attestation annotation, and shape `nested_index`. This confirms the OCI layout
index points to Buildx's image index blob; the previous validator treated that
index blob as an image manifest. The failed run did not reach Trivy, SBOM, or
Redis runtime smoke, and the protected publisher remained skipped. It produced
no image scan findings or pass evidence.

The follow-up validator now supports this nested OCI layout with a fixed maximum
index depth and cycle rejection. It verifies each index descriptor's digest,
size, and media type before traversing; then it validates the single linux/amd64
image config and layers and binds the Buildx SBOM/provenance attestation to that
platform manifest. Direct-index archives remain supported. Synthetic tests cover
both forms and malformed/corrupt descriptors. The fix still requires a fresh
exact-head six-image run; no release image is validated until all six unsuppressed
image scans, SBOMs, provenance checks, and the Redis archive smoke pass.

### Archive validation passed; image scan evidence incomplete - run 47091414434

[Run 47091414434](https://github.com/scrolith-social/scrolith/actions/runs/47091414434)
passed the PR 210 source/approval gate. The API image Buildx command exited 0;
the nested OCI archive passed structural validation and produced build metadata
and source provenance. Its recorded archive SHA-256 was
`91e921c52d34b85d2466a7ecabbd0e77d83d00f84385bfa582396b923c865b9e`, with OCI
index digest
`sha256:dbcc7c7683532390fa6193e5fb3cc416727b7fa1add599b86b7c7b597054a601`,
platform manifest digest
`sha256:cea6f20dfb9e0242570a58a57d4b9e6f40cda8e432cf820da2c09a78d22e023e`,
and config digest
`sha256:03b9e3f68ef2e7e961ba409569f7c10d87edceadf5874523bcf47d4ef64b5d2d`.

The redacted evidence artifact has no API image scan status, scan summary, or
SBOM, and has no per-image evidence for migrator, frontend, ClamAV, TLS bridge,
or Redis. The run log reports only a generic nonzero step exit; its cause is not
established. The publisher was skipped and no image was published. Therefore no
image scan or six-image validation passes can be claimed from this run.

The follow-up adds per-image phase records with a fixed image and phase
allowlist. They are included in the existing redacted evidence artifact and
record progress through build, archive validation, Redis smoke, provenance,
image scan, and SBOM generation. They do not include command text, paths, raw
logs, or scanner output. A fresh exact-head run is required to determine where
execution stopped and to produce all six scan/SBOM/provenance results.

### Provenance metadata self-copy diagnosis — run 47094900168

[Run 47094900168](https://github.com/scrolith-social/scrolith/actions/runs/47094900168)
verified the pinned PR 201 root/frontend source and passed the PR 210 gate. Its
API Buildx invocation and OCI archive validation succeeded. The API archive was
recorded with SHA-256
`a5e3acd07ac6e1a56b4672074066f474d62844f641cfc63b9b37834dd93a83c4`, OCI index
`sha256:a036db8cf594481c653aba2978ed28a51d77696d29d3c99291255050aa701736`, and
platform manifest
`sha256:b21ffc8828a14ef4fc7f1f217ad72bff936b3c6cfa565c9ef2c827c387e41a40`.
The API phase record stopped at `provenance_started`; the failed Actions log
contained only the generic step exit and no safe underlying error detail. The
redacted artifact nevertheless contained the API source provenance and the
Buildx metadata at the evidence path. Source inspection then established the
cause: the script's `metadata` variable already named
`$evidence_dir/${key}-buildx-metadata.json`, and a later `cp` attempted to copy
that file onto itself. GNU `cp` returns failure for this case, stopping the
loop before API scanning and SBOM generation. The redundant copy is removed;
the Buildx metadata is already written directly to the artifact path. A
regression assertion rejects reintroduction of the self-copy. This diagnosis
does not validate any image scan: run 47094900168 produced no API Trivy result,
no API SBOM, and no completed evidence record for any of the other five images.
The publisher was skipped, no image was published, and no workload was
deployed. A new exact-head six-image run must complete all scans, SBOMs,
provenance checks, and Redis archive runtime smoke before validation can pass.

### OCI scan input compatibility — run 47096312976

[Run 47096312976](https://github.com/scrolith-social/scrolith/actions/runs/47096312976)
passed the pinned-source/PR 210 gate. All six Buildx commands exited 0 and all
six archive/provenance records were created; Redis archive smoke reported
`exit_code=0`, `redis_ping=passed`, `health_status=healthy`, and the expected
non-root image user. For every image, Trivy exited 1 without producing the raw
JSON report, and CycloneDX generation also failed. Therefore there are no image
finding counts, scan passes, or image SBOMs from this run. The source and
Dockerfile configuration scans each exited 0. The protected publisher was
skipped; nothing was published or deployed.

The private scanner logs were intentionally not uploaded and contained no
redacted diagnostic artifact, so the exact Trivy error text is unavailable.
The observed workflow passed the OCI archive tar directly to `trivy image
--input`. Trivy v0.76 documentation distinguishes image tar files from OCI
layout directories: it documents `--input` for image tar files and separately
documents OCI layout **directories**. It does not list an OCI layout tar as a
supported tar input. The builder now materializes each exact archive as an OCI
layout directory with Skopeo `--preserve-digests`, selects `linux/amd64`, and
checks the directory's raw manifest digest against the validated platform
manifest before Trivy scans or generates the SBOM. The hash-bound scan-input
identity is required by the publisher handoff; the publisher still copies the
original archive and checks the registry index/config digests, then runs a
fresh unsuppressed scan on each immutable registry digest. This is an
evidence-based compatibility correction, not scan evidence. The next exact-head
run must produce all six redacted reports and SBOMs to close the gate.

Reference: [Trivy v0.76 container-image input formats](https://trivy.dev/docs/v0.76/guide/target/container_image/).

### OCI layout inspection follow-up — run 47099424719

[Run 47099424719](https://github.com/scrolith-social/scrolith/actions/runs/47099424719)
verified the source gate and built all six pinned images successfully. The
archive/provenance checks completed and Redis archive smoke passed with the
expected health and non-root user. Skopeo copied each archive into its OCI
layout, but the subsequent `skopeo inspect --raw` step failed for all six.
The runner's private stderr was not retained in the artifacts, so the reason
for that command failure is unknown. Trivy did not run on the images; there are
no image findings or SBOM results from this run. Dockerfile configuration and
source secret scans completed, and the protected publisher was skipped.

The builder now validates the OCI layout directly: it locates the single
reference annotation, requires its descriptor digest to equal the validated
archive's linux/amd64 platform-manifest digest, and verifies the manifest blob
size and SHA-256, the OCI layout marker, and every referenced config/layer
blob's size and SHA-256 before passing the named layout image to Trivy and
CycloneDX. The identity record binds the archive hash, reference, layout
index, and manifest digest; the protected publisher checks this record and the
same archive hash before registry authentication, then publishes the original
OCI archive and verifies the immutable registry index/config digests. This
scans the exact image content selected from that archive while preserving its
provenance metadata for publication. It avoids relying on the failed
inspection command without attributing an unobserved Skopeo cause. A fresh
exact-head run must still complete all six image scans and SBOMs.

### OCI layout validation and six-image scan — run 47103300850

[Run 47103300850](https://github.com/scrolith-social/scrolith/actions/runs/47103300850)
used PR head `68b8e776de8a0dabb727516ea74c915486c44850`, root source
`eee4fa18f3a84d554aadea5ac0b2073f0dd51efb`, and frontend
`4ba640f1ce7eb5fd6eda81030d4567e0ca4feb9e`. The PR 210 prerequisite passed.
All six `linux/amd64` Buildx builds exited 0 with max provenance enabled;
archive validation and layout reference/config/layer digest checks succeeded,
and each archive records one Buildx provenance attestation. The OCI index
digests below identify the local artifacts only; none was pushed to ACR.

| Image | OCI index digest | Trivy 0.76.2 findings (vulnerability / misconfiguration / secret) |
|---|---|---|
| API | `sha256:f56907343e5da68c31aac8e2fe04ebe9a28849169a25106498723d26cc13a583` | 0 / 0 / 0 |
| Migrator | `sha256:f418b9ab988b3a204b12606c727c164737b2c261c134e38a1daea309dbe72e29` | 0 / 1 LOW (`DS-0026`, no `HEALTHCHECK`) / 0 |
| Frontend | `sha256:c9c0d34294dd929d0564cef79860370d1cd2a97c220d6486a26c78d5fb9c37fe` | 17 (7 HIGH, 4 MEDIUM, 6 LOW) / 0 / 0 |
| ClamAV | `sha256:4476b37a9ef753fa272bf71b2cb6390cb1d3560dfbfb26d17b7d348de9995048` | 194 (3 CRITICAL, 50 HIGH, 63 MEDIUM, 77 LOW, 1 UNKNOWN) / 1 MEDIUM (`DS-0023`, multiple `HEALTHCHECK`s) / 0 |
| ClamAV TLS bridge | `sha256:bfc16c8efb59095f2fc06f697d1642b7bb2c6ae1fab97875bd60838f6635bf8e` | 0 / 0 / 0 |
| Redis | `sha256:01b7802e9ea535f5b54a6123ab9fbeb6d85dc23ae507756cf23767adb0880d60` | 0 / 0 / 0 |

The frontend HIGH findings include OpenSSL (`libcrypto3`/`libssl3` at
`3.5.9-r1`, fixed versions reported as `3.5.9-r2` and `3.5.10-r0`) and BusyBox
(`1.37.0-r31`, fixed `1.37.0-r32`). ClamAV's CRITICAL findings include
`brotli-libs` (`CVE-2026-111497`, fixed `1.2.1-r0`) and OpenSSL
(`CVE-2026-31789`, `libcrypto3`/`libssl3`, fixed `3.5.6-r0`). Full unsuppressed
finding details, redacted reports, SBOMs, and provenance are in the
[run evidence artifact](https://github.com/scrolith-social/scrolith/actions/runs/47103300850/artifacts/15716078885).
Trivy's vulnerability database refresh completed at `2026-12-03T12:13:12Z`.
The Redis archive smoke passed (`PING`, health check, and non-root UID/GID
`999:1000`). Dockerfile configuration and source-secret scans completed.

The six-image job failed on the unsuppressed findings; therefore exact OCI
archives were not uploaded to the protected publisher and the publisher was
skipped. No image was published, no registry digest was created, and no
workload was deployed. The exporter/layout regression is addressed, but the
image security gate remains open until the reported findings are fixed and a
fresh exact-head scan passes.

### Exact-head rerun after OCI exporter correction — run 47105789807

[Run 47105789807](https://github.com/scrolith-social/scrolith/actions/runs/47105789807)
used PR head `21702cf19910929986c0cdc9b5133d8abe0795c9` and the same pinned
root source `eee4fa18f3a84d554aadea5ac0b2073f0dd51efb` and frontend gitlink
`4ba640f1ce7eb5fd6eda81030d4567e0ca4feb9e`. The PR 210 prerequisite passed.
All six `linux/amd64` OCI archive builds exited 0; archive validation, max
provenance checks, SBOM generation, source/config scans, and Redis runtime
smoke completed. Trivy 0.76.2 used the refreshed database. The OCI index
digests are local artifact identities, not registry digests:

| Image | OCI index digest | Vulnerabilities | Misconfigurations | Secrets |
|---|---|---:|---:|---:|
| API | `sha256:b2ecab3cdcd6276d71ef8abe2a3e741da8838d2810abea4e500159a3ce45d571` | 0 | 0 | 0 |
| Migrator | `sha256:620b322832b0f8296b13d9412894ba2b28e5bc6f0ebac21eb3dc9f1562fff24f` | 0 | 1 LOW (`DS-0026`, no `HEALTHCHECK`) | 0 |
| Frontend | `sha256:e3c70e57b7a05c0bdeddb953cedd74bbdfff2c0e5b314176e2d3fcf3203d5066` | 17: 7 HIGH, 4 MEDIUM, 6 LOW | 0 | 0 |
| ClamAV | `sha256:597c8ccdcd3b778cfc7838b654676b6d2011aaf3018546cef54149f22150dbfd` | 194: 3 CRITICAL, 50 HIGH, 63 MEDIUM, 77 LOW, 1 UNKNOWN | 1 MEDIUM (`DS-0023`, multiple `HEALTHCHECK`s) | 0 |
| ClamAV TLS bridge | `sha256:a245327e66ffd713be9ad5589c1d9f4d3afd9fb541f5ce78f3a44c24c6807b25` | 0 | 0 | 0 |
| Redis | `sha256:bf1bfe7d161493d0ce599f1382aa8f352142a2b9131f0f64244b235bb84b495c` | 0 | 0 | 0 |

Frontend HIGHs include OpenSSL `libcrypto3`/`libssl3` `3.5.9-r1`
(`CVE-2026-107494`, fixed `3.5.10-r0`; `CVE-2026-124709`, fixed
`3.5.9-r2`) and BusyBox packages `1.37.0-r31` (`CVE-2026-140044`, fixed
`1.37.0-r32`). ClamAV CRITICALs include `brotli-libs` `1.2.0-r0`
(`CVE-2026-111497`, fixed `1.2.1-r0`) and `libcrypto3`/`libssl3` `3.5.5-r0`
(`CVE-2026-31789`, fixed `3.5.6-r0`). The full unsuppressed redacted reports,
SBOMs, build metadata, and provenance are in [run evidence artifact
15721366073](https://github.com/scrolith-social/scrolith/actions/runs/47105789807/artifacts/15721366073).
The publisher archive-upload and publisher jobs were skipped because the image
scan gate failed; no image was pushed, no registry digest was produced, and no
workload was deployed. The six-image security gate remains open.

PR #210 was approved and merged; the later scan-only run confirms its approval
gate passed. PR #212 is also merged. The follow-up changes in this branch do not
change either pinned application source SHA. Re-check the live main/PR state and
the approval gate before any later manual dispatch. PR #201's application
changes and all authenticated candidate acceptance remain separate release
gates.

The workflow refreshes Trivy data, scans all six exact OCI archives, every effective
image Dockerfile, and both pinned source and workflow build tooling with
`UNKNOWN,LOW,MEDIUM,HIGH,CRITICAL`, `--exit-code 1`, and `/dev/null` as the ignore
file. The TLS bridge uses a workflow-owned effective Dockerfile that compiles
the bridge from the exact pinned `geezle-backend` source and includes a static,
scanner-aware `/readyz` health check helper. This is needed because the pinned source recipe uses
`scratch` and has no Docker health check; its HTTP `/readyz` endpoint already
tests the bridge's ClamAV `zPING` readiness contract. The helper treats only
HTTP 200 as ready, does not follow redirects, and fails on timeout. Its test and
the pinned bridge's tests run in the image build. The older source Dockerfile is
not the effective recipe in this workflow and is not silently treated as a
passing config scan.

The Redis effective recipe copies only the Redis server/CLI and required
`/usr/local/lib` runtime files from official Redis 7.4.12 Alpine3.22 amd64 image
`sha256:e4ee3e03ce8f75471f40937a7c6b2b0e500390b6812fcdf5cb32c01295ded446`.
The final stage is official Alpine 3.24.4 amd64 digest
`sha256:0f49f331d9212aff11b932863be4eb01cdf962969aa86dab7d1ee21ac6f5f52b`.
It installs exact official Alpine v3.24 x86_64 APK files only after SHA-512
checks and Alpine package-signature verification, asserts installed package
versions, and runs as UID 999/GID 1000. The package set includes `libssl3` and
`libcrypto3` 3.5.10-r0, BusyBox packages 1.37.0-r32, zlib 1.4-r0, and the
required `libgcc` runtime package. A Redis `PING` health check is included.
Container Apps' existing Redis command/arguments remain unchanged. This retains
Redis 7 behavior while replacing the inherited vulnerable OS layers and unsafe
image configuration from the old mirror-only approach.

The previous Go 1.27.4 bridge build was rejected by scan run
[48473174377](https://github.com/scrolith-social/scrolith/actions/runs/48473174377)
for six Go standard-library advisories (CVE-2026-97044, CVE-2026-97047,
CVE-2026-97048, CVE-2026-97049, CVE-2026-97050, and CVE-2026-97053), reported
fixed by Go 1.27.5. The official [Go release history](https://go.dev/doc/devel/release)
records Go 1.27.5 as released on 2026-12-08 and includes security fixes in
`encoding/json`, `encoding/json/v2`, `mime`, `mime/multipart`, and `net/http`.

The bridge builder pins official Go 1.27.5 on Alpine 3.24 for linux/amd64 to
platform manifest
`sha256:36cfc34f83827376c65008785f9be4be7928cfc9ac6c211f891b5380c15e4f5c`;
the corresponding multi-platform index is
`sha256:b06f2e2c1335c73a9a528db388690cf5190e2d93d1352bfe962ddd2cfc21b968`.
Docker Hub's official image metadata identifies the linux/amd64 manifest and
source revision `6a281cfd65917e30ce60ab1398cf98e1e661c124`. The Dockerfile
asserts Go 1.27.5 and rebuilds both bridge binaries; the toolchain remains in
the build stage and is not copied into the scratch runtime.

**Existing scan evidence (not this follow-up branch's exact-head result):**
KYC scan-only run
[48492752119](https://github.com/scrolith-social/scrolith/actions/runs/48492752119)
used PR #239 head `84448bf198d69980ff596d84fcd6a58dcc872abf`, which includes
this Go 1.27.5 correction. On that source, the local OCI TLS-bridge artifact
`sha256:501e0b9ace0556b72f958ddac64dd88ac93687cee25b4e45f79c56c834b0ab6c`
had zero reported vulnerabilities, misconfigurations, and secrets in the
unsuppressed Trivy 0.76.2 scan using the database refreshed at
2026-12-10 07:07:36 UTC. The same run completed all six OCI handoff checks;
the migrator had a separate LOW DS-0026 finding under its candidate-only,
dated exception. Publication was skipped: these are local OCI artifacts, not
ACR images. The six-image evidence is retained in GitHub artifact 16374319643
and the build artifact 16375374701; these artifacts expire 2026-12-24 and
2026-12-11 07:12:27 UTC respectively. Fresh exact-head CI for this isolated
follow-up is still required; this historical run is not a substitute for it.

The credential-free build job also starts the rebuilt Redis image on an
isolated Docker network using the same loopback bind, port, snapshot, and AOF
arguments as the candidate template. It requires a successful `redis-cli PING`,
the image health status `healthy`, and configured user `999:1000`, then removes
the uniquely named test container. A failure records only a bounded redacted
classification in evidence; container logs stay in the private ephemeral
runner directory.

Image build failures now write an allowlisted JSON summary containing only the
image name, build command category, exit code, and a fixed safe error class.
The classifier never copies error lines, paths, environment data, or other log
text. Raw logs remain mode-0600/0700 under the ephemeral private runner
directory and are never uploaded or printed. If classification fails, the
workflow emits a fixed generic class. The report is diagnostic, not proof of the
underlying cause; investigate the private transient log only within the runner
and retain no raw log artifact.

Pull requests targeting `main` now run the credential-free build-and-scan job.
It has only `contents: read` and `pull-requests: read`, no cloud identity, and
no deployment secrets. Manual dispatch remains main-only;
`publish_images` defaults to `false`. The publisher still requires the separate
protected `kyc-candidate-image` environment and cannot run on a pull-request
event. The build refreshes Trivy data and runs unsuppressed vulnerability,
misconfiguration, and secret scans on all six archives, effective Dockerfiles,
and pinned/workflow source. Redacted reports, SBOMs, scanner/database metadata,
and source provenance are retained for 14 days; exact-run scanned OCI archives are
retained for one day only after every build and scan succeeds. Raw reports and
logs are never uploaded. No scan pass is claimed until all six builds and all
source/config/image scan steps pass.

Publishing is a separate opt-in job behind the protected
`kyc-candidate-image` GitHub environment. It requests only `contents: read` and
`id-token: write`. It compares the environment's `AZURE_CLIENT_ID`,
`AZURE_TENANT_ID`, and `AZURE_SUBSCRIPTION_ID` to source-pinned values before
Azure login, verifies that the downloaded archives, zero-finding redacted scan
summaries, SBOM hashes, Buildx metadata, and source provenance are mutually
consistent, then verifies the authenticated service principal, exact registry
resource ID, ABAC mode, and role assignments, and exchanges an Entra token
directly with ACR. A mode-0600 temporary Docker auth file is removed on exit.
Only the six approved candidate repositories are accepted. The publisher has
no delete permission, registry admin access, production target, or deployment
step. It revalidates each archive and the matching scan/SBOM/provenance evidence
before copying the same OCI archive with Skopeo `--all --preserve-digests`. It
requires the registry's immutable index digest and platform config digest to
match the scanned archive, then scans that exact immutable ACR digest again
without suppressions. A remote-scan failure blocks
success; any candidate image already pushed remains in the isolated ACR for
operator review because the publisher has no delete permission.

## Candidate inventory snapshot — 2026-12-03 (historical)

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
| Candidate API/frontend/scanner apps and private browser runner | Apps and runner were not present in this dated snapshot; later app revisions are listed in the 2026-12-07 registry reconciliation above. |

This is a historical 2026-12-03 inventory, not current deployment state. The
2026-12-07 read-only inventory above found API and frontend apps with external
ingress and an internal scanner. It did not verify an approved private browser
runner or a safe authenticated acceptance path. Do not issue a signup URL or
claim acceptance until a private runner and the required health and access
checks are verified.

In the 2026-12-03 snapshot, the API FQDN
`ca-kyc-pr179-api-cand.greenstone-a48e47cf.southeastasia.azurecontainerapps.io`
did not resolve to a deployed candidate app. That historical DNS result was
not rechecked on 2026-12-07 and must not be read as current DNS evidence.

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

The 2026-12-03 snapshot recorded assignments limited to
`scrolith/kyc-frontend-candidate`. The 2026-12-07 read-only role-assignment
inspection above supersedes that snapshot: the publication registry now has
the six-repository, condition-version-2.0 Reader and Writer assignments listed
there. The writer has no delete permission. The publisher also has built-in
`Reader` at the exact candidate ACR scope for control-plane metadata; it has
`*/read` control-plane actions and no data actions, and is not a repository
data reader. Do not apply a second copy of these assignments or infer that
their presence proves image publication or workload access.

The earlier Bicep proposal was gated by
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

## Reviewed source history and ClamAV startup correction — 2026-12-04

PR #201 head `fbb4741fc5aebc4d406927c520de39840ecb0997` received independent approval from `webskilldesign`.
That approval covered source review only; it did not authorize image
publication, candidate provisioning, or deployment. The approved head was two
commits ahead of root pin `eee4fa18f3a84d554aadea5ac0b2073f0dd51efb`, with that
pin as its merge base and no commits behind. It was one commit ahead of PR #213's
original pin `08f3c7e0957cf643b06d5e90cd56e218dffb9d7f`. The frontend gitlink is
`4ba640f1ce7eb5fd6eda81030d4567e0ca4feb9e`.

Run [47211340455](https://github.com/scrolith-social/scrolith/actions/runs/47211340455)
provided a fresh non-publishing six-image build and unsuppressed image scans on
that approved source. Its reports contained no vulnerabilities or secrets;
the migrator's LOW `DS-0026` remained visible with the dated policy disposition
below. A follow-up exact-head run [47216617653](https://github.com/scrolith-social/scrolith/actions/runs/47216617653)
built and scanned all six images and passed Redis PING/health, but the ClamAV
runtime check failed because the container never became healthy. No image was
published; the publisher job was skipped.

The ClamAV image at
`fbb4741fc5aebc4d406927c520de39840ecb0997` overrode the official startup
command and skipped the upstream initial-database bootstrap. The official entrypoint initializes
the first signature database before starting ClamD, while its health check
expects a PONG from ClamD on localhost:3310. The first Dockerfile fix at PR #201 head
`709ee1f6effe29cc79c851c050364bb569fe7e88` restored the upstream non-root `/init-unprivileged` entrypoint, but
its over-escaped `sed` pattern left the ClamD TCP address commented out. The
follow-up at PR #201 head `6d00c74ff9dae4e41bec375ca2521e8ecb6dc914` uses a literal-dot-safe pattern and adds a
contract assertion for the exact edit. It is two commits ahead of the previously
approved source `fbb4741fc5aebc4d406927c520de39840ecb0997`, four commits ahead
of `eee4fa18`, and preserves the ancestry and frontend gitlink. The approval
on `fbb4741fc5aebc4d406927c520de39840ecb0997` does not cover
`6d00c74ff9dae4e41bec375ca2521e8ecb6dc914`; fresh independent review is required.

PR #213 now pins `6d00c74ff9dae4e41bec375ca2521e8ecb6dc914` and the same frontend gitlink, and checks ancestry
before building. The exact-head scan on the over-escaped intermediate source
was cancelled after the pin changed and is not acceptance evidence. A new exact-head non-publishing build, runtime smoke, SBOM,
provenance, and unsuppressed scans must pass before PR #213 is review-ready.
Publication and deployment remain separately gated.

## Migrator image policy disposition — 2026-12-04

The exact-head scan on PR #201 source SHA fbb4741fc5aebc4d406927c520de39840ecb0997 built all six candidate images. Run [47211340455](https://github.com/scrolith-social/scrolith/actions/runs/47211340455) generated OCI archive identity, max-provenance evidence, SBOMs, and full Trivy reports for all six images. It found no vulnerabilities or secrets in any image. API, frontend, ClamAV, the TLS bridge, and Redis had no image misconfigurations; the migrator had one LOW finding, DS-0026 (“No HEALTHCHECK defined”). The ClamAV-derived image scan was clean. The Redis runtime PING and health check passed as UID/GID 999:1000. That run did not perform a ClamAV container smoke; the follow-up adds readiness, clean-file, and EICAR-signature checks against the exact OCI archive.

**Disposition:** accept only DS-0026 on the one-shot Prisma migrator as non-blocking through 2027-03-04. A Docker HEALTHCHECK would not provide a useful job outcome because the migration container exits when its work completes; the container exit code is authoritative. The Trivy finding remains visible in the redacted report, with no ignore file, suppression, or severity filter. A separate policy check permits only the exact LOW DS-0026 finding on the exact migrator image identity. It rejects all vulnerabilities, secrets, other misconfigurations, severity or title changes, report-count mismatches, wrong image identities, and this exception after its review date. Reassess by 2027-03-04; the gate fails from 2027-03-05 until renewed.

This disposition is for candidate image validation. It does not authorize publication, candidate deployment, or production deployment. The publisher remains skipped until the separate review and release gates pass.


## ClamAV runtime diagnostics — 2026-12-04

The exact-head candidate run [47222168575](https://github.com/scrolith-social/scrolith/actions/runs/47222168575) built and scanned all six images. The unsuppressed image reports had no vulnerabilities or secrets; the migrator retained only the dated LOW DS-0026 policy exception. Redis PING and health checks passed as UID/GID 999:1000. ClamAV's image scan was clean, but its runtime health check remained unhealthy, so the clean-file and EICAR checks were not run and the publisher was skipped. No image was published and no workload was deployed.

The follow-up records only bounded, fixed diagnostic fields in the artifact: container running state and exit code, last health-check exit code, and allowlisted classes for health-check output and runtime logs. Raw health-check output, container logs, and scan output remain private to the ephemeral runner and are not uploaded. ClamAV smoke failures now receive the fixed `clamav-runtime-smoke-failed` classification so generic text matching cannot mislabel runtime failures as build-context errors.

The next exact-head run must identify the health-check/log class and, if the container becomes healthy, pass clean-file scanning and EICAR detection against the exact OCI archive. This diagnostic run still does not publish or deploy an image.


## ClamAV health-check diagnosis — 2026-12-04

The exact-head rerun [47226275855](https://github.com/scrolith-social/scrolith/actions/runs/47226275855) built and scanned all six candidate images. The reports had no vulnerabilities or secrets; the one-shot migrator retained only the dated LOW DS-0026 policy exception. Redis PING and health checks passed. The ClamAV image scan was clean, but the runtime smoke failed: the container was still running with exit code 0, its last Docker health-check exited 1, the health-check output was classified as `clamd-unreachable`, and private startup logs contained the allowlisted `clamd-started` class. The clean-file and EICAR checks did not run. The failure summary was correctly limited to `clamav-runtime-smoke-failed`; the publisher was skipped. No image was published or deployed.

This narrows the failure to the ClamD health probe's localhost TCP connection while the process remains alive; it does not establish whether localhost resolution, listener binding, or another connection detail is responsible. The next exact-head run adds bounded PING comparisons against `localhost`, IPv4 loopback, and IPv6 loopback. It records only `pong`/ `failed`/ `not_run` results; raw probe output remains private to the ephemeral runner. Do not change the server bind configuration until those results isolate the cause.


## IPv4 ClamAV health-check correction — 2026-12-04

The exact-head run [47229353710](https://github.com/scrolith-social/scrolith/actions/runs/47229353710) confirmed the ClamAV container stayed running, ClamD startup logs were present, and the image scan was clean, but the Docker health check remained unhealthy. Bounded PING results were: `localhost=failed`, `127.0.0.1=pong`, and `::1=failed`. The clean-file and EICAR scans therefore did not run. The image scan results again had zero vulnerabilities and secrets; the migrator retained only the dated LOW DS-0026 policy exception. The publisher was skipped and no image was published.

PR #201 now changes the single Docker health check to send the same ClamD PING/PONG request explicitly to IPv4 loopback `127.0.0.1:3310`, with a bounded five-second netcat timeout. The ClamD listener address is unchanged. This change is pinned for candidate validation to root source `978bf012d959d0ac0a410ece8a8197029c14dc63`, with frontend gitlink `4ba640f1ce7eb5fd6eda81030d4567e0ca4feb9e`.

Fresh exact-head source CI and candidate image validation are required. The candidate workflow remains non-publishing; candidate deployment and production deployment remain separate gated actions.


## Exact-head IPv4 health-check validation — 2026-12-04

The source pin at root `978bf012d959d0ac0a410ece8a8197029c14dc63` passed the six-image candidate workflow [47232109531](https://github.com/scrolith-social/scrolith/actions/runs/47232109531). All six images built and archived with SBOM/provenance evidence, then passed the unsuppressed Trivy gate except for the dated one-shot migrator disposition: zero vulnerabilities and secrets across all images, zero misconfigurations except LOW DS-0026 on the migrator. Redis PING/health passed.

The ClamAV image was healthy as `clamav`; its Docker health check exited 0, the clean sample passed, and EICAR was detected. The exact candidate evidence is retained in [artifact 15786897197](https://github.com/scrolith-social/scrolith/actions/runs/47232109531/artifacts/15786897197). The publisher was skipped; no image was published and no workload was deployed.

The fix uses IPv4 loopback only for the container health probe. The ClamD listener and application scanner endpoint were not changed. Authenticated KYC-document and profile-photo upload/reload acceptance remains a separate candidate application gate.

## Mongoose vulnerability remediation — 2026-12-04

The non-publishing candidate run [47243965488](https://github.com/scrolith-social/scrolith/actions/runs/47243965488) built all six images from root source `978bf012d959d0ac0a410ece8a8197029c14dc63`. The API and migrator scans found vulnerabilities in `mongoose@9.12.1` (CVE-2026-142596 HIGH and CVE-2026-142595 MEDIUM); the other four images passed their vulnerability scans and runtime checks. The workflow input `publish_images` was false, so the publisher was skipped and no images were published.

PR #201 now updates the backend dependency and lockfile to Mongoose `9.12.2` at source commit `18b574e454f6d48e4eb7c79656a87d822bef3c5b`. The candidate release workflow, builder and publisher scripts, OCI handoff checks, parameter validator, and deployment template are pinned to that exact root commit in this follow-up. A fresh exact-head six-image build, unsuppressed scans, SBOM/provenance checks, and runtime smoke must pass before any image can be considered validated. Independent review of the new PR #201 head, candidate upload/reload acceptance, account-specific cost evidence, private-runner access, and owner spending/cleanup authorization remain required before publication or provisioning.


## Candidate publication and deployment preflight — 2026-12-04

### Image publication

Run [47291578371](https://github.com/scrolith-social/scrolith/actions/runs/47291578371) passed the PR 210 approval gate, built and scanned all six pinned candidate images, received the separate protected `kyc-candidate-image` environment approval, published each OCI archive, verified each immutable registry digest, and passed the follow-up registry scan. Published evidence is retained in [artifact 15819989751](https://github.com/scrolith-social/scrolith/actions/runs/47291578371/artifacts/15819989751). The source pins are root `18b574e454f6d48e4eb7c79656a87d822bef3c5b` and frontend `4ba640f1ce7eb5fd6eda81030d4567e0ca4feb9e`.

| Image | Immutable candidate digest | Vulnerabilities | Misconfigurations | Secrets |
|---|---|---:|---:|---:|
| API | `sha256:9f3e3e34530fb529b937b1b294187d28eda0afa16ee8dd7e35e764de849ed074` | 0 | 0 | 0 |
| Migrator | `sha256:2c3c4994ed30a2c67e984f68c131f6474d7260674a652d9dc190554338c5e4e1` | 0 | 1 LOW (`DS-0026`, covered by the dated one-shot migrator policy disposition above) | 0 |
| Frontend | `sha256:3094b89d9652e20933e37d0ed82735205e7e00ceefce864140ce795a7ffe5522` | 0 | 0 | 0 |
| ClamAV | `sha256:7cba2d03ffa1b62fe83e1375875ea4d18d56b702a787c4a81b89cb087cfa66d0` | 0 | 0 | 0 |
| ClamAV TLS bridge | `sha256:d71ace171e3a2e1241e2bdf711c882d3da487aa81cfec14d5c853caf80ae45ac` | 0 | 0 | 0 |
| Redis | `sha256:c6c5c60d14eed654177bfe66c67de80c1ca13afd6222a73e01f0cb051032eada` | 0 | 0 | 0 |

The published digests are candidate-only and must be supplied to the deployment as immutable `@sha256` references. They do not establish KYC application acceptance or production deployment.

### Source review and exact-head CI

PR #201 remains draft at root head `18b574e454f6d48e4eb7c79656a87d822bef3c5b`. `webskilldesign` approved that exact source head. The approval is source review only; it does not approve workload deployment or production release. The exact-head checks have since completed successfully: Backend PR Verification [47246274519](https://github.com/scrolith-social/scrolith/actions/runs/47246274519), Backend API Production Release build/scan [47246274532](https://github.com/scrolith-social/scrolith/actions/runs/47246274532), Prisma Drift [47246274558](https://github.com/scrolith-social/scrolith/actions/runs/47246274558), Inspector Validation [47246274537](https://github.com/scrolith-social/scrolith/actions/runs/47246274537), and Integration Tests [47246274638](https://github.com/scrolith-social/scrolith/actions/runs/47246274638). The PR-event production-release publisher and deployer jobs were skipped. The PR remains draft until the authenticated candidate acceptance below passes.

### Candidate inventory snapshot — 2026-12-04 (historical)

The following section is a dated 2026-12-04 snapshot. The 2026-12-07 inventory
near the top of this runbook supersedes its app, registry, and role-assignment
status.

A read-only Azure check on 2026-12-04 confirmed the candidate resource group, environment, PostgreSQL server, private Blob account, candidate registry, three private Key Vaults, and candidate managed identities are present. The acceptance database `scrolith_kyc_acceptance_test` and private Blob container `kyc-acceptance-20261201` exist. The three vaults have RBAC authorization enabled, public network access disabled, purge protection enabled, and 90-day soft-delete retention.

The six-repository ACR Reader and Writer conditions (condition version 2.0) already include the API, migrator, frontend, ClamAV, TLS bridge, and Redis repositories. The publisher also has built-in Reader scoped to this one registry for control-plane metadata. These assignments are present; the candidate release does not need to broaden them.

At the time of this 2026-12-04 snapshot, no candidate Container Apps or Container Apps jobs were deployed. The authenticated KYC upload/reload, profile-photo upload/reload, scanner-outage, and candidate mTLS acceptance cases had not been run. The later 2026-12-07 inventory found candidate apps, but does not establish that a private browser runner or authenticated acceptance path is available; those remain unverified.

The signed-in Cloud Shell principal was denied `Microsoft.KeyVault/vaults/secrets/readMetadata/action` on the candidate vaults. No secret names, versioned URIs, or values were read. Do not grant broader secret-value access simply to discover references. Before workload deployment, the owner must provide or provision the nine required versioned references through the approved secure process: API runtime database URL, JWT signing key, scanner client CA, client certificate and private key; scanner server certificate and private key plus scanner client CA; and migrator database URL. Secret values must remain out of chat, parameters, command arguments, logs, artifacts, and Git.

Candidate database runtime/migrator roles and migrations still require candidate-only review and validation from an approved private path. No private runner is available at present, and no public signup URL is allowed.

### Cost and what-if status

Azure Cost Analysis for this resource group showed `$20.89` actual and a `$177.25` December forecast, with no budget configured. These figures describe the current resource-group baseline; they do not include candidate API/frontend/scanner replicas or a private runner and are not the required incremental 24-hour acceptance estimate. The workload template sets one minimum replica for API, frontend, and scanner, so a shutdown deadline and cleanup operator must be recorded before applying it. Preserve the existing environment, VNet, PostgreSQL, Blob account, ACR, Key Vaults, and private endpoints during cleanup.

A read-only subscription-scope what-if against main commit `bec200ee234645b87f956f1549f375b5065e4007`, with `deployWorkloads=false` and ACR access changes disabled, created no workloads. It surfaced only existing candidate resource updates: managed-identity role assignments, private endpoint DNS zone groups, and the existing Blob container. Live checks confirmed the role principals and DNS zone IDs already match the candidate identities and vault private DNS zone. The Blob container currently has public access `None`, default encryption scope `$account-encryption-key`, and `denyEncryptionScopeOverride=false`; the template now states those defaults explicitly so a new what-if can verify they are preserved. This was an infrastructure-only preview, not a workload what-if or approval to deploy.

### Remaining candidate gates

1. Confirm the versioned Key Vault secret references without sharing secret values.
2. Review/validate candidate PostgreSQL runtime and migrator roles and the required migrations through the private candidate network.
3. Approve a time-limited private browser-runner design and owner access path; none currently exists.
4. Record the incremental 24-hour and full-month cost, spending cap, shutdown deadline, and cleanup operator for the deployed workloads and runner.
5. Compile and review a fresh full-workload what-if using the six exact digests, exact source pins, actual versioned Key Vault URIs, and the candidate-only deployment acknowledgment.
6. Deploy only after that exact what-if is reviewed; then execute the synthetic authenticated acceptance plan. No production change is part of this gate.

## Candidate Redis readiness backport and source pin - 2026-12-07

PR #229 proposes the exact Redis correction from merged PR #228 on top of candidate source `18b574e454f6d48e4eb7c79656a87d822bef3c5b`, producing root `cc1f50626f96d6380609a1e2925652cf0e6ae82e`. It is a descendant of both the established candidate root and required ancestor `eee4fa18f3a84d554aadea5ac0b2073f0dd51efb`. Its `geezle` gitlink remains `4ba640f1ce7eb5fd6eda81030d4567e0ca4feb9e`. Only distributedRateLimitStore.ts and its startup test are in the source backport.

The source backport PR is draft and awaiting exact-head CI and independent review. A separate draft release-control PR updates the six-image workflow, build/provenance and publisher validators, candidate Bicep source allowlists, contract tests, and this runbook to the new exact source. The repository does not delete branches automatically on PR merge; retain the source branch/ref through the build and scan so the pinned commit remains fetchable. The unchanged frontend-only workflow continues to use the established frontend source pin because this backport does not change frontend source.

Local source validation: focused Redis startup suite **13/13 passed**; production TypeScript build passed; npm audit --omit=dev --audit-level=high reported zero vulnerabilities; Prisma validation passed; git diff --check passed. Full database-backed Jest/integration validation did not run: the local database guard refused to proceed without an explicitly configured disposable database, and the Docker daemon probe did not respond. No container or database was started or modified. Exact-head GitHub CI remains required.

Run #47741252520 built all six images for `cc1f50626f96d6380609a1e2925652cf0e6ae82e`. API, frontend, ClamAV, TLS bridge, and Redis each had zero vulnerability, misconfiguration, and secret findings. The migrator scan found MEDIUM `CVE-2026-144291` in `glob@7.2.3` (fixed `14.0.6`) and LOW `DS-0026` (no `HEALTHCHECK`), so the gate failed and publication was skipped. Trivy was 0.76.2; its DB `UpdatedAt` was `2026-12-07T01:06:13Z`. The successful baseline run #47291578371 used the same `glob@7.2.3` according to its SBOM, but its older Trivy DB `UpdatedAt` was `2026-12-05T13:13:38Z` and reported no vulnerability. The only source diff from `18b574e454f6d48e4eb7c79656a87d822bef3c5b` to `cc1f50626f96d6380609a1e2925652cf0e6ae82e` is the Redis readiness implementation and its test; the glob finding was newly detected with the refreshed advisory data, not introduced by that Redis change. The previously published candidate digests above correspond to source `18b574e454f6d48e4eb7c79656a87d822bef3c5b` only. Candidate deployment and KYC acceptance remain separately gated.

## Minimal migrator dependency follow-up — 2026-12-07

Draft PR #231 now proposes source `c45ae40c8f054abd35c8698f838056be9122663d`, whose parent is the initial minimal-migrator proposal `e6b34d1d74eac9238b27702e149bca4abe82e523`. The migrator installs a dedicated locked Prisma CLI tree instead of inheriting the builder's Jest development dependencies. The root `.dockerignore` now re-includes only the migrator directory and its two package manifests, fixing the evidenced `COPY` failure without sending other deploy files into the build context. The standalone install audit reports zero vulnerabilities and its lock contains no `glob`; Prisma CLI schema validation passed locally. The migrator remains a one-shot container with the existing visible, time-bounded `DS-0026` disposition; no healthcheck or scanner suppression was added.

Run [#47750225299](https://github.com/scrolith-social/scrolith/actions/runs/47750225299) failed on source `e6b34d1d74eac9238b27702e149bca4abe82e523` because the Docker context omitted those manifests. Its other five images had zero vulnerability, misconfiguration, and secret findings. PR #230 pins `c45ae40c8f054abd35c8698f838056be9122663d`; exact-source OCI provenance, SBOM generation, and unsuppressed scans for all six images passed in [#47752590251](https://github.com/scrolith-social/scrolith/actions/runs/47752590251). The report contains zero vulnerabilities and secrets for all six; only the one-shot migrator's LOW `DS-0026` remains, with its visible time-bounded disposition. The publisher was skipped. No candidate image from c45 has been published.
