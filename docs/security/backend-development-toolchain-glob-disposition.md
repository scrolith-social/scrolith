# Backend development-toolchain glob advisory disposition

**Assessment date:** 2026-12-12
**Scope:** backend dependency tree proposed for PR #244
**Status:** remediation proposed in an isolated follow-up; no exception has been granted.

## Finding and affected functionality

The pre-remediation lockfile produced 21 Moderate audit entries, all associated with `glob@7.2.3` and [GHSA-c6wh-w8c3-cv3g / CVE-2026-144291](https://github.com/advisories/GHSA-c6wh-w8c3-cv3g). The affected range is `glob <=14.0.5`; the advisory lists `14.0.6` as fixed. This project pins `glob@14.0.8` in the proposed lockfile.

The defect is in absolute ignore-pattern handling: when `root` or `cwd` contains brace syntax, `glob` can reparse the path and silently fail to exclude a file. A caller that relies on that exclusion can receive files it intended to omit. The advisory identifies externally controlled tenant names, project paths, upload directories, or archive paths as possible triggers. The code-review question is therefore whether untrusted values can control a `glob` `root`/`cwd` while sensitive files are protected only by `ignore`.

The 21 audit entries were package nodes in the development/test graph:

`@jest/core`, `@jest/expect`, `@jest/globals`, `@jest/reporters`, `@jest/transform`, `babel-jest`, `babel-plugin-istanbul`, `create-jest`, `glob`, `jest`, `jest-circus`, `jest-cli`, `jest-config`, `jest-resolve-dependencies`, `jest-runner`, `jest-runtime`, `jest-snapshot`, `rimraf`, `test-exclude`, `ts-jest`, and `ts-node-dev`.

The dependency paths include:

- `jest` → `@jest/core` → `@jest/reporters` → `glob`;
- `jest` → `jest-config` or `jest-runtime` → `glob`;
- `jest` → `@jest/transform` → `babel-plugin-istanbul` → `test-exclude` → `glob`;
- `ts-node-dev` → `rimraf@2.7.1` → `glob`;
- `ts-jest` → Jest packages listed above.

All affected nodes were development dependencies. The production backend image installs with `npm ci --omit=dev`; the affected Jest/coverage/development-server packages are not included in its runtime dependency installation. This is a CI, developer-tooling, and build-environment risk, not evidence of a production runtime exposure.

## Exposure and compensating controls

The reviewed PR workflows execute on `pull_request`, set workflow permissions to `contents: read`, disable checkout credential persistence, and use only loopback disposable PostgreSQL/Redis services with synthetic credentials. They do not request `id-token: write`, reference deployment secrets, publish images, or deploy. PR-controlled code still executes in test/build steps, so the relevant residual concern is CI integrity and resource availability; the current inspected workflow boundary provides no production credential or cloud identity for this code to use.

The existing backend Dockerfile separates its dependency sets: the builder installs development dependencies for compilation, while the final runtime stage performs `npm ci --omit=dev`. The lockfile audit also separately checks production-only dependencies.

## Remediation and compatibility evidence

The isolated change upgrades Jest to `30.5.2`, pins `ts-jest` to `29.4.15`, replaces `ts-node-dev` with `tsx@4.23.15`, pins `glob@14.0.8`, and scopes the coverage-tool compatibility override to `test-exclude@8.0.0` and `minimatch@11.0.12`. The pinned toolchain supports the repository's Node 22 engine. The lockfile was regenerated with Node `22.23.4` and npm `10.9.9`.

Evidence recorded during validation:

- Clean `npm ci --ignore-scripts --no-audit --no-fund`: exit 0.
- `npm ls jest ts-jest glob test-exclude minimatch --all`: exit 0; the requested versions resolve, with no vulnerable `glob@7.2.3` node.
- `npm audit --json`: 0 Critical, 0 High, 0 Moderate, 0 Low.
- `npm audit --omit=dev --json`: 0 findings at every severity.
- Brace-root ignore regression: `node ./node_modules/jest/bin/jest.js --config jest.config.cjs --runInBand --runTestsByPath src/__tests__/glob.ignore.brace-root.security.test.ts` — 1 suite and 1 test passed on Windows; the test creates and removes only synthetic temporary files.
- Focused security test: 1 suite, 4 tests passed; focused coverage was 100% lines/statements/functions and 91.66% branches.
- Production TypeScript build: exit 0.
- Complete backend Jest suite (`npm run test:full` against the task-owned loopback PostgreSQL 17 and Redis services): passed. All 240 discovered test files were included; 37/37 groups completed, with 240 suites total (238 passed, 2 pending) and 1,504 tests total (1,492 passed, 12 pending, 0 failed). No group timed out and no group summary was unreadable. The pending tests are reported as pending, not passed.

The Jest major update and the development-server replacement can affect test transformation, coverage exclusions, and local watch/restart behavior. The full suite passed locally and exact-head CI remains required; a test-discovery count alone is not compatibility evidence. The full-suite runner does not collect aggregate coverage; the focused security test coverage is listed above. Jest emitted the existing ts-jest warning that configuration under `globals` is deprecated. No tests or coverage gates were removed or reduced.

## Security-owner disposition

**No exception is accepted or requested for the remediated candidate.** The proposed deadline of **2027-01-10** applies only if the security owner elects to approve a temporary, time-bounded exception while the fix is pending. That exception would require written approval from the repository security owner (or delegated security approver) and must expire no later than that date. The coding agent cannot grant that approval.

Until the compatible remediation is independently reviewed and merged into the backend release line, the security owner must decide whether PR #244 may merge while the base branch still resolves the affected development graph. Without either the dependency fix or a written time-bounded security-owner disposition, the merge remains blocked by this Moderate finding.

## Decision

The supported remediation path is the tested toolchain update in the isolated follow-up PR. Do not use `npm audit fix --force`, suppress the advisory, lower the audit threshold, or accept an exception by implication. This report does not certify a new container image, authorize publication, or authorize deployment.
