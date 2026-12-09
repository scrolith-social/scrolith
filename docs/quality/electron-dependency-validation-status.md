# Electron dependency remediation validation status

**Status: NO-GO pending isolated GitHub-hosted validation.** This proposal has not been installed or packaged on the workstation. The original local `npm ci` failure remains undiagnosed. No dependency result in this document is presented as a successful build or compatibility test.

## Candidate pins

- Electron: `^45.6.1`.
- Cypress: `^15.21.2`.
- `tar`: exact override `8.1.5`, with the registry tarball URL and SHA-512 integrity value pinned in `package-lock.json`.

These are proposed settings only; dependency installation, graph consistency, and package compatibility have not been validated yet.

The candidate `tar` version addresses GitHub advisory [GHSA-qxp6-2fh7-hvwj](https://github.com/isaacs/node-tar/security/advisories/GHSA-qxp6-2fh7-hvwj), which identifies `8.0.0` through `8.1.4` as affected and `8.1.5` as fixed. The lockfile integrity is taken from the npm registry metadata for that exact version.

## Compatibility gate still open

The currently locked stable toolchain has `app-builder-lib` requiring `tar: ^7.5.7`, `node-gyp` requiring `tar: ^7.5.4`, and `@electron/rebuild` requiring `node-gyp: ^12.2.0`. The root project includes native dependencies, so the `node-gyp` extraction path is material. The `tar@8` API has breaking changes; an override alone is not evidence that electron-builder or native-module rebuilding works.

The hosted validation branch therefore runs strict `npm ci`, `npm ls` and `npm explain`, frontend tests/build, Cypress, and unsigned Windows NSIS/portable packaging. It retains short-lived test evidence. The dependency graph and packaging jobs must pass before this proposal can be approved. If they fail, use a compatible upstream release or a separately reviewed patch/fork; do not waive the graph check or claim the override is compatible.

The release audit gates also remain mandatory: production dependency findings must be zero, and full-tree Critical/High findings must be resolved or explicitly reviewed under the repository policy. No audit result is claimed here.

## Validation boundary

The workflow runs only on the two named remediation branches and pull requests targeting their existing review branches. It uses standard GitHub-hosted runners, read-only repository permissions, no repository secrets, no cloud identity, no image publication, and no application deployment. Electron artifacts are unsigned and built with publishing disabled. Mobile platform builds remain blocked until the exact candidate source has a committed mobile lockfile and platform metadata.
