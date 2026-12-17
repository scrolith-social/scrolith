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

The PR adds a Windows-hosted, read-only-permission CI job that installs the
locked dependency tree, runs the full dependency audit, verifies the Electron
binary, and builds unsigned NSIS and portable packages with `--publish never`.
It does not upload the installers or invoke the release workflow. Signing and
publishing secrets are not referenced by the job.

The local workstation has insufficient free space for a clean full install.
The exact lockfile audit request also returned HTTP 400 from the npm audit
service during local validation. Therefore the lockfile's resolved package
versions are verified, but the new full-tree audit and Windows packaging are
not considered passed until the exact-head GitHub checks finish successfully.
Any nonzero audit result remains a blocking finding; this change adds no
suppression or exception.

## Scope

All dependency changes here are for the root desktop/web build tree and its
Electron packaging tools. The existing production-only dependency audit remains
the release runtime gate. No image, Azure resource, production setting, or
deployment artifact is changed by this remediation.
