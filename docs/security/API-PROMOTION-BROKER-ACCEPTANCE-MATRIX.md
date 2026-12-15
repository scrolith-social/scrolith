# API promotion broker — ADR acceptance matrix

This is offline source-level evidence only. `PASS (offline)` means a deterministic Node test exercises the guard/model with fixtures; it does not prove a GitHub API, managed identity, Azure RBAC, storage, queue, ARM, private network, or ACA behavior. No Azure credential or live API was used for this PR.

| # | Acceptance case | Offline evidence | Result / live status |
|---:|---|---|---|
| 1 | Wrong OIDC issuer, signature, algorithm or header | `security/api-promotion-broker/test/oidc.test.mjs` | PASS (offline); live JWKS not exercised |
| 2 | Wrong route audience; prepare/status cannot execute | `test/oidc.test.mjs` | PASS (offline) |
| 3 | Wrong repository, repository ID, owner ID | `test/oidc.test.mjs` | PASS (offline) |
| 4 | Wrong workflow ref/path/SHA | `test/oidc.test.mjs`, `test/contract.test.mjs` | PASS (offline); pins remain UNVERIFIED |
| 5 | Wrong branch, ref type, event | `test/oidc.test.mjs` | PASS (offline) |
| 6 | Invalid run ID, check-run ID, attempt/rerun | `test/oidc.test.mjs`, `test/github-approval.test.mjs` | PASS (offline); real Actions metadata not queried |
| 7 | Wrong job name/check-run binding | `test/github-approval.test.mjs` | PASS (mocked API); real job lookup not exercised |
| 8 | Wrong environment name or numeric environment ID | `test/oidc.test.mjs`, `test/github-approval.test.mjs` | PASS (offline); real protected environment not queried |
| 9 | Unverified workflow, subject, or environment pins | `test/oidc.test.mjs`, `test/promotion-service.test.mjs` | PASS (offline); all production pins remain UNVERIFIED |
| 10 | Expired, future-issued, malformed or replayed JWT | `test/oidc.test.mjs`, `test/storage-adapters.test.mjs` | PASS (offline); Azure replay table not exercised |
| 11 | Duplicate JSON keys, invalid UTF-8, malformed canonical input | `test/canonical-json.test.mjs` | PASS (offline) |
| 12 | Unknown request fields, bad canonical request hash, arbitrary mutation | `test/contract.test.mjs` | PASS (offline) |
| 13 | Expired promotion request | `test/contract.test.mjs` | PASS (offline) |
| 14 | Wrong source, frontend gitlink, workflow, publication run/artifact | `test/contract.test.mjs`, `test/promotion-service.test.mjs` | PASS (offline); source evidence came from fixture contract |
| 15 | Wrong registry, repository, index/platform digest, or checksum | `test/contract.test.mjs` | PASS (offline) |
| 16 | Stale, suppressed, nonzero, or wrong-scope scan evidence | `test/contract.test.mjs` | PASS (offline); source evidence is vulnerability-only |
| 17 | Missing, wrong-hash, wrong-run/job/environment approval | `test/github-approval.test.mjs`, `test/promotion-service.test.mjs` | PASS (mocked API); live approval/comment behavior not exercised |
| 18 | Wrong reviewer, self-review, rejected/multiple approvals | `test/github-approval.test.mjs` | PASS (mocked API); reviewer allowlist remains UNVERIFIED |
| 19 | Durable reservation, target lock, duplicate idempotency | `test/storage-adapters.test.mjs` | PASS (in-memory SDK contract); Azure Table transaction not exercised |
| 20 | Queue is durable before arming; unarmed delivery remains retryable | `test/promotion-service.test.mjs`, `test/storage-adapters.test.mjs` | PASS (offline) |
| 21 | Duplicate messages, lost queue receipt/lease | `test/promotion-service.test.mjs`, `test/storage-adapters.test.mjs` | PASS (offline); Azure queue semantics not exercised |
| 22 | Worker failure before PATCH | `test/promotion-service.test.mjs` | PASS (offline); zero PATCH asserted |
| 23 | One PATCH fence, duplicate execution and ambiguous/lost PATCH response | `test/promotion-service.test.mjs`, `test/arm-client.test.mjs` | PASS (offline); actual ARM acceptance not exercised |
| 24 | Stale baseline, extra fields, exposed secret value or plain sensitive env | `test/image-update.test.mjs`, `test/promotion-service.test.mjs` | PASS (offline) |
| 25 | Out-of-band writer changes app after PATCH | `test/promotion-service.test.mjs` | PASS detects drift and stops in reconciliation; race is not prevented and live writer serialization is unresolved |
| 26 | Revision readiness, serving digest/traffic, app health; failure after possible activation | `test/promotion-service.test.mjs`, `test/arm-client.test.mjs` | PASS (offline); production health contract is not verified |
| 27 | Audit integrity, excessive privilege/denied actions, and rollback authorization | `test/storage-adapters.test.mjs`, `test/http-server.test.mjs`, `test/infrastructure-contract.test.mjs` | PASS (offline contract/route); live deny tests and immutable Azure policy are not exercised; rollback is deliberately absent |

## Coverage boundaries

- The test runner enumerates all `*.test.mjs` files and fails if syntax or a test fails. The current 76-test total is not a count of the 27 rows: several rows group multiple assertions and each row can map to multiple tests.
- GitHub API behavior, environment reviewer records, Azure RBAC propagation/denials, Table transaction atomicity, queue visibility semantics, locked Blob retention, ACA private ingress, real ARM PATCH semantics, out-of-band writer coordination, and real app health remain **NOT TESTED**.
- No test authorizes provisioning. The cloud acceptance matrix must be rerun in a separately approved disposable subscription/scope before any production deployment request.
