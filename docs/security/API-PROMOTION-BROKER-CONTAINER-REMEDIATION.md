# API promotion broker container vulnerability remediation

**PR:** [#254](https://github.com/scrolith-social/scrolith/pull/254)
**Baseline source:** `40ef3d1fc335b7d5b946c79122e44e09e1062fb8`
**Baseline run:** [49654782188](https://github.com/scrolith-social/scrolith/actions/runs/49654782188), attempt 1
**Baseline evidence artifact:** ID `16934671003`; ZIP SHA-256 `ea147fefb27f81cc9057a025ee3d49d23c583975c058445de74b506f638dfecd`
**Baseline OCI:** index `sha256:546eacaaf0f19d28c188d03aa4418aff89bd47883b400f8082a4c15989198794`; linux/amd64 manifest `sha256:27b4a2c2d432747c88249fa59788149c86b71bf2996c0e9b5d08e527a05f28aa`; archive SHA-256 `7161cc545714f4fc811b0d82f4cc594c904b910f0626420d42b8983946bfaeb3`.

## Verified baseline

The retained artifact ZIP matches its recorded SHA-256. All 14 extracted evidence files byte-match their archive entries. The sanitized report records **301 unique finding records**: 1 Critical, 47 High, 130 Medium, 101 Low, and 22 Unknown vulnerabilities; zero misconfigurations; and zero secrets. The CSV inventory in [the baseline finding ledger](evidence/api-promotion-broker-baseline-findings.csv) contains every record, preserving the scan's counts and Trivy-reported fixed versions.

The baseline scan used Trivy 0.77.0 with database updated at `2026-12-15T19:06:38Z` and downloaded at `2026-12-15T21:44:50Z`. Scanners were `vuln,misconfig,secret`, all severities were included, suppression files were disabled, and a complete JSON report was produced. CycloneDX validation recorded 337 components and 338 dependency edges. The scan gate failed because vulnerabilities were present; it was not a scanner execution failure. The OCI image was not uploaded as a successful-scan artifact, published, or deployed.

The ledger splits findings into **273 Debian OS-package records** and **28 npm package records**. It preserves the exact advisory ID, severity, package, installed version, Trivy-reported fixed version (or “not reported”), ecosystem, advisory source/host, and package path. The retained sanitized Trivy schema did not include an affected-version range, so each row explicitly records that limitation and points to the advisory source rather than inventing a range. The scan establishes that packages were present in the image. It did not assess application call-path reachability; per-record runtime reachability remains **not assessed**.

## Findings and remediation analysis

### Critical Debian zlib finding

The baseline image contains Debian Bookworm `zlib1g` `1:1.2.13.dfsg-1`, reported for `CVE-2023-45853` with no fixed version in the retained Trivy report. The [Debian Security Tracker](https://security-tracker.debian.org/tracker/CVE-2023-45853) marks Bookworm vulnerable/ignored and Trixie fixed at `1:1.3.dfsg+really1.3.1-1+deb13u1`; the advisory concerns MiniZip's integer overflow. The scanner finding is not accepted or suppressed. The candidate removes Debian 12 from the final runtime and uses the Debian 13 Distroless Node image. A refreshed scan of the final candidate is required to establish whether this disposition is technically resolved.

### Node npm CLI packages

The 28 npm findings are in the Node distribution's global npm CLI tree, not the broker's locked production dependency tree. The retained paths identify:

- `tar@7.5.22`: 23 advisories under `/usr/local/lib/node_modules/npm/node_modules/tar`.
- `glob@13.0.6`: 3 advisories under `/usr/local/lib/node_modules/npm/node_modules/glob`.
- `minimatch@10.2.5`: 2 advisories under `/usr/local/lib/node_modules/npm/node_modules/minimatch`.

The retained report lists per-advisory fixed versions in the CSV. The broker package lock does not resolve these packages as production dependencies. Their image presence is attributable to the npm CLI shipped in the old single-stage Node base; call-path reachability was not assessed.

The candidate uses official Node only in the dependency stage to run locked `npm ci --omit=dev --ignore-scripts`. The final Distroless stage copies only `node_modules` and application `src`; it does not copy npm, package-manager files, or the builder filesystem. A container smoke assertion checks that the global npm directory and `/usr/bin/npm` are absent. This is a constructive multi-stage exclusion, not filesystem deletion or scanner suppression. The exact final image scan decides whether the npm findings are resolved.

### Remaining Debian base findings

The other 272 Debian OS-package records and their package versions/fixed versions are enumerated in the baseline ledger. The old final base is scanned in the new workflow as comparison evidence; the selected Debian 13 runtime is scanned both independently and as part of the final image. No finding is considered closed merely because package metadata was removed or the image changed. The refreshed final scan must show the result for every severity.

## Base and runtime selection

The previous runtime was `node:26.15.0-bookworm-slim@sha256:da84d761a68a1237f1305159c7230fb84b9b8f9c1ad14b59be8042c853902a40`, a single-stage image carrying the full npm CLI. The candidate uses:

- Builder: `node:26.15.0-trixie-slim@sha256:d1bc497dd8ceb2b022365a924f667bca16d1cfe64079911ede70f426a8346818`.
- Runtime: `gcr.io/distroless/nodejs26-debian13:nonroot@sha256:98f3e55809fbef854a14bbcfc7a83e70906ff818643b60ff1c997a1c9ff49ac9`.

The official Node image version manifest lists Node 26 Trixie/slim variants; the image is pinned by digest. Distroless documents Node 26 Debian 13 images, supported architectures, and keyless Cosign verification. CI verifies the exact Distroless digest against issuer `https://accounts.google.com` and signer `keyless@distroless.iam.gserviceaccount.com`. The Node builder's signature is not claimed as verified here.

The final image remains Linux/amd64, runs Node 26 as UID/GID 65532, retains the Debian CA bundle, Azure SDK runtime dependencies, the existing health/readiness HTTP behavior, and the same source entry module. The locked runtime tree is checked for native add-ons and install scripts. Credential-free container smoke checks import the five Azure SDK packages and exercise health/readiness, fail-closed unready behavior, authentication denial, and a synthetic authorized request under `--network none`, read-only root filesystem, dropped capabilities, and no-new-privileges.

The workflow also scans the exact old Bookworm base, the Trixie builder, and Distroless runtime with refreshed Trivy data at all severities. Base-image reports are labeled as comparison context; they do not replace the final-image gate.

## Exact-head status and policy

The remediation is not accepted until the exact PR head completes the pinned OCI build, source/provenance/SBOM validation, runtime archive parity and smoke test, refreshed unsuppressed Trivy scan, and CycloneDX validation. The report must state the actual new image digests, archive checksum, scanner database metadata, findings by severity and origin, and SBOM counts.

Any remaining findings keep the scan gate failed unless the source is technically remediated or a separate authorized security-owner decision explicitly approves a scoped exception. No suppressions, severity reductions, or scanner-scope changes are allowed. The OCI archive artifact remains blocked on any finding.

PR #254 remains draft. No image publication, Azure action, deployment, production change, database operation, or Scrolitha AI change is authorized by this remediation.