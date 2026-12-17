# Desktop dependency security remediation

This change updates the desktop build toolchain without changing the production
web/backend dependency intent. The lockfile now selects Electron 45.8.0, the
patched Electron archive packages, and patched tar/glob/minimatch/semver/rimraf
resolutions scoped to the affected packaging consumers. Electron 45.8.0 is the
stable release current on 2026-12-17; it embeds Node 24.24.0 and requires a host
Node version of at least 22.12.0. The repository CI host is Node 22, which is
Maintenance LTS through 2027-04-30. See the [Electron release](https://releases.electronjs.org/release/v45.8.0),
[Electron release schedule](https://releases.electronjs.org/schedule), and
[Node.js release schedule](https://github.com/nodejs/Release#release-schedule).

The Electron 45 screen-sharing permission name changed to `display-capture`.
The desktop permission request and check handlers now allow it only for the
same trusted Scrolith origins as the existing media permission. The BrowserWindow
continues to use context isolation, sandboxing, disabled Node integration, and
web security. The minimal preload uses only Electron's supported bridge and
`process.platform`; it does not depend on the removed sandboxed-preload shims.

## Validation boundary

The Windows-hosted, read-only-permission CI job installs the locked dependency
tree, records `npm explain` paths, runs the full dependency audit at the
low-or-higher gate, verifies the Electron binary, and builds unsigned
NSIS and portable packages with `--publish never`. It verifies that both
executables exist locally; it does not upload them or invoke the release
workflow. Signing and publishing secrets are not referenced by the job.

The first exact-head packaging attempt identified the concrete failure:
`public/favicon.ico` is 128×128, below electron-builder's Windows icon minimum.
The Windows packaging path now derives a separate multi-size ICO, including a
256×256 entry, from the tracked `public/icon-512.png`. The website favicon is
not overwritten or used as the desktop application icon.

Historical exact-head workflow run
[`49948711033`](https://github.com/scrolith-social/scrolith/actions/runs/49948711033)
on `bfa8575867a63d7bccf56783fdcc917e06749bd6` passed its then-configured
moderate-severity audit and Windows package checks. A later refreshed audit
identified the Low finding below, so that historical run is not evidence that
the current full dependency graph was clean.

After that run, a refreshed audit identified the Low-severity
`minimatch` 11.0.8 advisory GHSA-3924-r96c-gp9w (CVE-2026-141514). The
packaging-only overrides now resolve affected `minimatch` 11.x consumers to
11.0.13 while retaining `filelist`'s compatible 5.1.9 copy. The lockfile uses
the npmjs registry URL and integrity for 11.0.13. The full audit gate is
therefore tightened to `--audit-level=low`. On the amended worktree,
`npm audit --audit-level=low` and
`npm audit --omit=dev --audit-level=low` each reported zero findings.

Exact-head workflow run
[`49955250531`](https://github.com/scrolith-social/scrolith/actions/runs/49955250531)
on `283a2504d01b7662f78035c969e83ae279e02808` passed the locked Windows
install, dependency-path inspection, full audit at Low threshold, desktop and
permission contracts, Electron binary check, unsigned NSIS/portable builds,
and local output checks. The root production-security contract and frontend
build/unit-test jobs also passed. Cypress and production deployment were
skipped with both dispatch inputs false. This remains credential-free
validation; no installer was uploaded, signed, or released.

The local workstation still lacks enough free space for a clean full install
and Windows package build. The focused icon/dependency/favicons tests passed
locally using a clean temporary install of the exact `png-to-ico@3.0.2`
dependency. No local full-tree audit result is claimed.

## Scope

All dependency changes here are for the root desktop/web build tree and its
Electron packaging tools. The existing production-only dependency audit remains
the release runtime gate. No image, Azure resource, production setting, or
deployment artifact is changed by this remediation.
