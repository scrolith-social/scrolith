# Electron dependency remediation validation status

**Release status: NO-GO.** The workstation has not run a full dependency install. Its previous `npm ci` failure is still unexplained; do not infer a cause from that failed attempt. The supported clean install and compatibility checks are assigned to standard GitHub-hosted runners in `.github/workflows/scrolith-authorized-remote-validation.yml`.

## Exact committed candidate graph

These versions are read from the combined branch's committed `package-lock.json`, not from an installed `node_modules` tree:

| Package | Locked version | Relevant relationship |
| --- | ---: | --- |
| Electron | `45.6.1` | Desktop runtime under test |
| Cypress | `15.21.2` | Browser test runner |
| `tar` | `8.1.5` | Root override; registry tarball SHA-512 is recorded in the lockfile |
| `electron-builder` | `26.18.0` | Latest tag observed in the npm registry during this review |
| `app-builder-lib` | `26.18.0` | Declares `tar: ^7.5.7` |
| `node-gyp` | `12.4.0` | Declares `tar: ^7.5.4` |
| `@electron/rebuild` | `4.2.1` | Declares `node-gyp: ^12.2.0` |
| `@electron/get` | `5.1.0` | Electron binary download/extraction helper |
| `@electron-internal/extract-zip` | `1.0.11` | Electron package extraction helper |
| `unzipper` | `0.12.5` | Locked unzip implementation in the root graph |

The npm registry also reports `app-builder-lib@26.18.1` with `tar: ^7.5.7`, `node-gyp@13.0.2` with `tar: ^7.5.4`, and latest stable `@electron/rebuild@4.2.1` with `node-gyp: ^12.2.0`. Therefore no compatible stable upstream parent chain that declares tar 8 was **found** in the current upstream metadata. `electron-builder@27.0.0-alpha.17` is prerelease and is not accepted as a production alternative; the native rebuild parent remains unchanged as well.

## Security and compatibility decision

GitHub's official node-tar advisory [GHSA-qxp6-2fh7-hvwj](https://github.com/isaacs/node-tar/security/advisories/GHSA-qxp6-2fh7-hvwj) lists `8.0.0` through `8.1.4` as affected and `8.1.5` as fixed. The lockfile pins the exact npm tarball and SHA-512 integrity. Other current node-tar advisories and the exact full-tree audit still require review in the hosted audit artifacts.

The current `tar@8.1.5` override is outside the declared semver ranges of `app-builder-lib` and `node-gyp`. A successful install or clean audit would not prove supported compatibility, and this override must not be retained merely to turn the audit green. The package manifest is left unchanged in this validation proposal so the pinned proposal can be exercised; it remains a release blocker until maintainers either publish a compatible supported parent chain or independently accept an evidence-backed compatibility exception. A one-file extraction test is supplementary evidence only.

The hosted validation adds these direct compatibility checks:

- After `npm ci --engine-strict`, `scripts/tar-archive-extraction.test.mjs` creates and extracts a synthetic gzip tar archive into a temporary directory and checks its contents.
- The Windows runner explicitly invokes the locked `electron-rebuild` CLI against the locked Electron version before packaging. This compensates for the repository's `npmRebuild: false` packaging setting **for validation only** and exercises the real native-module rebuild path without changing application configuration.
- The same Windows job builds unsigned NSIS and portable packages with publishing disabled, verifies their unsigned status, and starts the packaged application against a synthetic loopback environment.

These checks have not passed on the final remote source yet. Even if they pass, the out-of-range dependency contract remains visible and needs a reviewer/owner disposition; if any extraction, rebuild, packaging, or startup test fails, the override remains blocked and must be replaced by a compatible upstream release or separately reviewed maintained fork.

## Other validation and release gates

- Node 24 and Node 26 strict-install/test/build matrix results must come from the final exact-head workflow. Historical Node 26 composer failure was addressed with a deterministic browser-like `window.sessionStorage` fixture; it still needs fresh hosted proof.
- Root full and production dependency audits remain blocking. The prior reported tree was 60 findings overall (9 critical, 29 high, 21 moderate, 1 low) and 13 production findings (3 critical, 9 high, 1 moderate); these are historical counts, not current results. The final run must report its own counts and package paths.
- The pinned candidate frontend remains a separate source and security gate. Its earlier report showed four production High and 54 total findings. No candidate submodule SHA is changed here, and the old report is not treated as a current exact-head scan.
- The backend runtime-role suites are not credited as passed by the full Jest aggregate alone. The workflow runs the exact Profile and financial-history HTTP suites separately against isolated PostgreSQL 17 using distinct runtime and migrator roles; the role guard must bind its 12 reviewed pending tests to the exact candidate source and frontend gitlink.
- Cypress must execute the selected specs with positive passed counts. A readiness response is not browser coverage. Vite/proxy logs stay private until sanitized summaries are written; failed redaction preserves the private logs in the ephemeral runner.
- Android validation builds and verifies an unsigned debug APK. The pinned candidate source has no committed iOS project, so iOS native build/test is **unsupported**, not passed.
- Prior “105 vs 130” local test totals have not been reconciled because their exact commands, source SHAs, selection lists, and machine reports were unavailable. Do not infer missing coverage or change tests to reproduce a number.

## Validation boundary

The branch workflow is read-only and credential-free: standard GitHub-hosted runners, repository contents read, pinned actions, disposable local services, no secrets, no cloud identity, no image publication, no Azure access, no signing, and no deployment. Provenance JSON is unsigned validation metadata, not a signed attestation. Artifacts use short retention and must not contain raw logs, credentials, application data, or production information.

The original recovery backup and existing source pins remain authoritative. The workstation's earlier install failure remains unknown. No merge, repin, publication, import, migration against Azure, deployment, production change, or AI activation is authorized by this validation work.
