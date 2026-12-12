# KYC candidate PostgreSQL catalog inspector

**Status: NO-GO for Azure execution.** This package is a review proposal and
credential-free PostgreSQL 17 test implementation. It has not created Azure
roles, Key Vault entries, identities, Container Apps jobs, or ACR permissions,
and it has not connected to the candidate Azure database.

## Fixed candidate target

| Item | Required value |
|---|---|
| Subscription | `d256e51d-950a-4141-9209-462302844a14` |
| Resource group | `rg-scrolith-kyc-pr179-candidate-20261127` |
| Existing private ACA environment | `cae-kyc-pr179-cand-20261127` |
| PostgreSQL server | `scrolithkycpg179sea27.postgres.database.azure.com` |
| Database | `scrolith_kyc_acceptance_test` |
| Inspector login / group | `scrolith_kyc_acceptance_inspector_login` / `scrolith_kyc_acceptance_inspector` |
| Candidate ACR | `scrolithkycpr179cand20261203.azurecr.io` |
| Candidate image repository | `scrolith-tools/kyc-candidate-inspector` |
| Candidate Key Vault for the password reference | `kv-scrolith-kyc-mig-1201` (new secret not yet verified or created) |

The template `deploy/azure/kyc-candidate-inspector-job.bicep` only describes a
manual job in the existing private environment. `enableCandidateInspector`
defaults to `false`; the template does not create an environment, identity,
role assignment, Key Vault, database, network, registry, or database grant.
The job resource is emitted only when the deployment scope matches the fixed
candidate resource group, the digest shape passes, both identity resource IDs
are within that group, and the version identifier maps to the fixed candidate
Key Vault and secret name. The template outputs `candidatePreflightPassed` and
`jobCreated`; an operator must verify both outputs before considering a
deployment result. A false preflight output means no job resource is emitted,
even if the deployment operation itself reports success. The template uses an
image digest, not a tag, and requires existing user-assigned identities for
ACR pull and Key Vault secret read.

## Database permission allowlist

The login principal is created separately from the NOLOGIN permission group.
No password or token is embedded in SQL.

| Principal | Permission | Purpose |
|---|---|---|
| `scrolith_kyc_acceptance_inspector` | `CONNECT` on the candidate database | Open the one database connection. |
| `scrolith_kyc_acceptance_inspector` | `USAGE` on schema `public` | Resolve the migration ledger. |
| `scrolith_kyc_acceptance_inspector` | `SELECT` on `_prisma_migrations(migration_name, finished_at, rolled_back_at)` only | Emit ledger counts and state. |
| `scrolith_kyc_acceptance_inspector_login` | `LOGIN` only during an approved inspection window; inherit the group; no `SET ROLE`, `ADMIN`, `CREATEROLE`, `CREATEDB`, superuser, replication, or RLS bypass | Authenticate the manual job. |

There is no table-wide `SELECT`, no access to the ledger `logs` column, no
application-row access, and no `INSERT`, `UPDATE`, `DELETE`, `TRUNCATE`,
`REFERENCES`, `TRIGGER`, sequence, temporary-object, or schema-creation grant.
The scripts reject a `PUBLIC` database `CREATE` grant and reject direct
`CREATE`/`TEMPORARY` ACL entries to either inspector role. PostgreSQL may
provide the database's default `TEMPORARY` privilege to `PUBLIC`; that ambient
default is not granted by this package, is not used by the fixed report, and
must be identified in the read-only preflight/effective-ACL review. If the
owner requires the inspector to lack effective temporary-table capability,
the database owner must separately assess and authorize a database-scoped
`PUBLIC` privilege change; this package does not make that change.
The setup refuses PUBLIC relation/column read grants, PUBLIC schema creation,
PUBLIC-executable `SECURITY DEFINER` functions, or PUBLIC sequence access.
Preflight and all grant/rollback steps are target-guarded, TLS-guarded, and
transactional where privileges change. They report catalog metadata only.

The report intentionally does not assume a fixed migration count. It counts
`migration_name` and reports successful, unfinished, and rolled-back rows.
It does not read migration error logs, application rows, document metadata, or
secret data.

This job uses [`inspector/inspect.sql`](../deploy/postgres/kyc-candidate-acceptance/inspector/inspect.sql).
The existing parent-level
[`inspect.sql`](../deploy/postgres/kyc-candidate-acceptance/inspect.sql) remains
the separate migrator-role database-readiness report used by the established
candidate setup flow. It continues to require the migrator login/role, checks
TLS before setting that role, and reports an absent migration ledger on a clean
pre-migration database. The inspector job must not replace or invoke that
migrator report.

## SQL sequence for separate review

All production-like execution remains pending independent database-owner and
security review. Do not run these scripts against Azure as part of this PR.

1. Use an owner-authorized direct database administrator session with TLS
   hostname verification. Run `inspector/preflight.sql` using the exact target
   database. It is read-only and must finish without a SQL error. Stop if the
   server/database/version/TLS check fails, roles or object ownership differ,
   the expected migration ledger is absent where the inspection is expected,
   or ACLs expose application data.
2. After the candidate runtime and migrator roles are separately established
   and verified, run `inspector/setup.sql` as the authorized database
   administrator. It creates both inspector roles as `NOLOGIN`; it writes no
   password. It grants only database `CONNECT`, schema `USAGE`, and the
   login-to-group inherit-only edge, plus a narrowly scoped admin-option edge
   for the setup operator so that the same operator can perform the later
   enable/cleanup steps. Record the operator role name (never credentials) and
   require that same operator to enable and clean up the pair. The ledger-grant
   step validates that the original operator edges are exactly present but is
   executed as the separate migrator group.
3. After migrations finish, run `inspector/grant-ledger.sql` only as
   `scrolith_kyc_acceptance_migrator_login` with the startup option
   `options=-c role=scrolith_kyc_acceptance_migrator`. The script verifies the
   database, PostgreSQL 17, TLS, ledger owner, inspector state, and exact
   pre-grant ACL before granting the three ledger columns.
4. A dedicated secret/authentication operator must provision the inspector
   login credential through an approved secure channel and store a new,
   versioned secret at the exact candidate vault and secret name. Do not put a
   password in SQL, a URI, command arguments, shell history, deployment output,
   logs, or Git. The actual authentication mechanism and safe password-setting
   tool must be approved before this step; the repository does not currently
   establish an approved password handoff or a verified inspector secret.
5. Only after the versioned secret exists and its access policy is reviewed,
   run `inspector/enable-login.sql` as the direct authorized database admin.
   Use the same operator identity that ran setup. That script rechecks role
   membership and attributes, database/schema privileges, all public table and
   column privileges, sequences, SECURITY DEFINER execution, and the exact
   three-column ledger allowlist before changing only the inspector login's
   `LOGIN` attribute.
6. An owner-authorized operator may then deploy the pinned job with
   `enableCandidateInspector=true` and manually start one bounded execution.
   The image references the candidate ACR repository by immutable digest.
   The job has no ingress, one replica, no retries, a 120-second timeout, and
   only 0.25 vCPU/0.5 GiB. It sets libpq `sslmode=verify-full`, the canonical
   PostgreSQL hostname, and the system CA bundle. The client verifies the
   server certificate and hostname; the SQL-side `pg_stat_ssl` assertion only
   verifies encryption.
7. Immediately after the report, run `inspector/disable-login.sql`. It sets
   `NOLOGIN` and reports remaining sessions; it does not terminate sessions.
   Wait for the job to exit and require the session count to reach zero before
   cleanup. If a session remains, block cleanup and have the database owner
   resolve it under the approved session procedure.
8. The migrator login runs `inspector/rollback-ledger.sql` to revoke exactly
   the three ledger column grants. Target/ACL guards and the revoke are in one
   transaction; it rejects partial grants or any additional effective
   application, table, column, sequence, function, database, or schema access
   before mutation. After confirming no sessions/privileges remain, the
   database administrator may run `inspector/cleanup-roles.sql`. The script
   must be run by the original setup operator, verifies exact role membership
   and absence of table/column/sequence/function/data privileges, then removes
   only the two inspector roles and their exact database/schema grants; it does
   not drop data or remove the Key Vault secret. Secret retirement is a
   separate vault-owner action after log retention and evidence review.

Every stop condition is fail-closed. A failed preflight/grant leaves no partial
privilege changes; investigate the reported SQLSTATE privately and do not
retry with broader permissions. Never use the application migrator job as an
arbitrary SQL runner.

## Runner, identity, and image prerequisites

The Bicep file is a template only. Current inventory evidence has not verified
the following, so the inspector cannot be deployed or run yet:

- A dedicated candidate user-assigned identity for Key Vault access, with
  permission limited to the new inspector secret; it must not reuse the
  migrator, API, KYC scanner, or production inspector identity.
- A candidate image-pull identity with a repository-conditioned read grant for
  exactly `scrolith-tools/kyc-candidate-inspector` in the candidate publication
  registry. Existing app-image repository grants do not imply this repository
  is readable. Do not use the separate legacy workload registry or add
  registry-wide `AcrPull`/`AcrPush`.
- A reviewed, immutable candidate inspector image digest built from reviewed
  source and scanned without suppressions. Local OCI build digests are not
  registry digests and cannot be used by the ACA job.
- A new versioned `kyc-inspector-password` Key Vault secret and verified
  version-specific reference. No secret value has been requested or read.
- An operator-approved, non-public network path from the existing ACA
  environment to the PostgreSQL private FQDN, confirmed by DNS, TLS
  `verify-full`, and TCP tests. Do not infer this from a successful network-only
  job alone.
- Candidate PostgreSQL setup/migrations and the exact ledger/object ownership
  state, verified read-only before any grant.
- Account-specific cost evidence and owner authorization for a bounded
  execution window, maximum incremental spend, cleanup deadline, and cleanup
  owner. The existing `$200` subscription budget is an alert over baseline
  spend, not an incremental budget or a hard spending stop. No verified
  account-specific estimate is available in this proposal.

There is no verified existing inspector runner. The proposed job runs only
inside `cae-kyc-pr179-cand-20261127` and has no public ingress. Do not expose a
signup URL or invoke this job before every prerequisite is independently
verified.

## Evidence and cleanup

The sanitized report may include database name/version, role names/attributes,
membership options, relation names/owners, table privilege booleans, and
aggregate migration counts. It must not include connection strings, passwords,
tokens, role verifiers, application rows, personal data, or migration log
contents. Keep failed `psql` stderr private; the wrapper buffers successful
output and emits no partial report.

For disposable tests, the PostgreSQL 17 harness requires localhost-only
`verify-full`, a task-owned nonstandard port, a dedicated synthetic admin, and
an evidence path outside the worktree. It refuses pre-existing fixed test
database/role names and drops only the database and roles it created. CI's
PostgreSQL container is ephemeral, has no bind or named-volume mounts, binds
only `127.0.0.1:55432`, and is attached to a dedicated task-owned internal
Docker network with external routing disabled. The container and network carry
task/run/attempt labels. The workflow
records their IDs, labels, port bindings, mount types/names, network metadata
and health state before cleanup; it removes only the resources with labels
matching that exact run, then verifies both are absent. Raw container startup
logs remain in the ephemeral runner's private temporary directory and are not
uploaded. If PostgreSQL fails during startup or TLS restart, the workflow
uploads only a sanitized summary containing allowlisted diagnostic categories
and a count; it never copies raw startup logs into the evidence directory.

## Review checklist

- [ ] Verify candidate database state and role model read-only.
- [ ] Review exact SQL grants and rollback; confirm no runtime or application
  data access was added.
- [ ] Independently approve a candidate-only inspector login/authentication
  mechanism and secret handoff.
- [ ] Provision only candidate identities and exact-scope ACR/Key Vault access
  through a separately approved infrastructure change.
- [ ] Verify private DNS/TLS `verify-full` from the existing ACA environment.
- [ ] Build, scan, and publish the immutable inspector image only after the
  source and repository-scoped publisher are reviewed.
- [ ] Approve the cost/window/cleanup plan; budget alerts are not hard caps.
- [ ] Review a fresh what-if and manually authorize any later job deployment
  and start.
- [ ] Record redacted report, job exit code, role state before/after, ACL state,
  image digest, and cleanup status.

No Azure resources, settings, roles, secrets, images, migrations, or jobs were
changed by this proposal.
