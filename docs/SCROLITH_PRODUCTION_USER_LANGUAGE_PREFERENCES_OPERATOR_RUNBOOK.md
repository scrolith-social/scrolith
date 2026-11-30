# Production operator runbook: User language-preference grant

**Status: proposed for review only. Production execution is not authorized.**

This runbook covers only the existing-database grant from PR #185. It does not
authorize migrations, first-launch role setup, runtime activation, or any other
production change. Do not proceed until the independent reviewer and database
owner approve both the session design and a concrete execution path.

## Change record and scope

| Item | Reviewed value |
|---|---|
| Database | `scrolith` |
| PostgreSQL host | `psql-scrolith-prod-sea-2026.postgres.database.azure.com` |
| Existing policy marker expected by the preflight | `7a331e133e0a560652ca77c0d9975d4cbf3bef0e` |
| Procedure source commit | `c3f5a072b26dc404b7003f652e2ee28075c8aabd` |
| Apply entrypoint | `deploy/postgres/scrolith-production-user-language-preferences-apply.sql` |
| Read-only preflight | `deploy/postgres/scrolith-production-user-language-preferences-inspect.sql` |
| Guarded rollback | `deploy/postgres/scrolith-production-user-language-preferences-rollback.sql` |
| Intended grant | `UPDATE` on `public."User"` columns `understoodLanguages`, `languagePreferencesConfirmed`, and `languagePreferencesUpdatedAt` to `scrolith_runtime` |

The issue reports that a read-only Inspector found `scrolith_migrator` set to
`NOLOGIN`. This runbook does not independently query Azure or the database. The
current marker, migration ledger, complete ACL, memberships, secret-reference
details, and private execution path must be freshly checked by the owner before
any operation.

## Authorized people and time limit

- **Operator:** a production database owner-designated DBA using the exact
  administrator role recorded in `scrolith_runtime_policy_state.bootstrap_admin_role`.
  The owner must put the human operator and change ticket in the change record.
  The role must be verified at execution time as the authorized Flexible Server
  administrator, with `CREATEROLE` and `ADMIN OPTION` on `scrolith_migrator`.
  Neither the API/runtime identity nor an unverified job operator is authorized.
- **Independent reviewer:** `@webskilldesign`, after reviewing this runbook and
  the concrete runner/credential path. The reviewer has explicitly not approved
  execution yet.
- **Proposed window:** at most **15 minutes** from enabling migrator login until
  `NOLOGIN` and zero active migrator sessions are verified; at most **30 minutes**
  for the entire change window. One operator, one execution, no automatic retry
  or parallel execution. If the operator cannot restore and verify `NOLOGIN`
  within the window, stop the runner, invoke the pre-authorized DBA recovery
  contact immediately, and keep the incident open. These limits are proposals,
  not current Azure-enforced limits.

## Session design and current blocker

The SQL entrypoint deliberately requires `current_user = 'scrolith_migrator'`.
The role is currently reported `NOLOGIN`. The repository bootstrap creates
`scrolith_migrator` as `NOLOGIN` and gives the creating administrator an
admin-only membership (`ADMIN OPTION`, `INHERIT FALSE`, `SET FALSE`). The
existing-database preflight requires that same membership state. Therefore,
`SET ROLE scrolith_migrator` is not an available method and must not be assumed.
PostgreSQL requires a `SET`-enabled membership chain for `SET ROLE`; `SET FALSE`
explicitly prevents it. The procedures do not add such membership.

**Proposed least-privilege role transition:** after a fresh read-only inspection
proves the designated administrator has `CREATEROLE` and `ADMIN OPTION` on the
non-superuser migrator role, that administrator may temporarily change only
`scrolith_migrator` to `LOGIN`. The operator then connects directly as
`scrolith_migrator`, so `current_user` satisfies the guarded procedure without
adding any role membership or database privilege. Immediately after the
one-shot script exits, the separate administrator session restores `NOLOGIN`,
drains any remaining sessions, and verifies both conditions. PostgreSQL
documents `LOGIN`/`NOLOGIN` and the `CREATEROLE` plus `ADMIN OPTION` requirements
for modifying a non-superuser role; Azure Flexible Server is managed and does
not grant customers true superuser access. The exact production administrator
and its effective authority have not been freshly verified.

**Execution-path blocker:** the reported existing job,
`job-scrolith-pg-migrator-prod`, references a Key Vault-backed `DATABASE_URL`
for `scrolith_migrator`, but its repository-documented configuration uses the
`scrolith-backend-migrator` image's built-in Prisma migration command with no
command or argument override. Starting it is not an invocation of this SQL
entrypoint and could run migrations. Do not start it.

No dedicated `psql` runner, pinned runner digest, fixed command, secret-reference
identity/scope, or operator authorization for such a runner is established by
the issue or this checkout. Container Apps supports per-execution template
overrides; the caller can replace the job template. Microsoft also warns that
job-start permissions can be used with such overrides to reference secrets and
available managed identities. For that reason, neither an ad hoc override of
the existing migrator job nor broad built-in Jobs Operator/Contributor access
is approved by this runbook.

Before execution, the owner must choose and separately review one concrete
private path, preferably a dedicated single-purpose `psql` runner with an
immutable image, fixed allowlisted script, one replica, no retries, bounded
execution timeout, private-only database connectivity, and no general outbound
access. Its credential path must be a versioned Key Vault reference for the
existing migrator connection, resolved only by an explicitly approved identity
with the narrow secret-read scope. A reviewed wrapper must pass credentials to
libpq through a protected file/descriptor or an ephemeral mode-`0600`
`PGPASSFILE`; it must not put the connection URL in a `psql -d` argument, a
general environment dump, shell history, logs, artifacts, or diagnostics. No
such wrapper is present or approved in this checkout, so the secret-to-libpq
handoff is also unresolved. Its start authority must be restricted to the
named, trusted operator and reviewed workflow; no unreviewed
execution-template override is permitted. Alternatively, the owner may identify
an already-approved private operator host and secure prompt-based credential
path and provide evidence that it meets these same controls.

The existing job's Key Vault `DATABASE_URL` reference is evidence of a secret
reference on that job only. Its secret name/version, managed identity, Key Vault
scope, and suitability for another runner must be confirmed by read-only
metadata inspection; never retrieve or copy its value for this review. If no
approved private runner and credential path can be established, **stop here**.
The database grant itself is narrowly scoped, but the `scrolith_migrator` role
owns application objects and must not be exposed to an arbitrary command.

## Preconditions and abort conditions

The designated operator must use the approved private network path and a
PostgreSQL 17 client configured for certificate and hostname verification
(`sslmode=verify-full`, canonical host above, current approved root CA). Before
enabling login, freshly run the read-only inspector and preserve a redacted
report. Abort unless all of the following match the reviewed procedure:

1. The connected target is database `scrolith`, the canonical host resolves
   privately from the approved runner, PostgreSQL is 17, and TLS verifies the
   hostname. The inspector's SQL TLS flag alone does not verify the certificate
   hostname; the client must enforce `verify-full`.
2. Exactly one finalized policy marker matches
   `7a331e133e0a560652ca77c0d9975d4cbf3bef0e`; all **143** migrations are
   successful, with the reviewed last migration
   `20261122100000_restrict_order_gig_history`.
3. The migrator still owns all expected non-extension application relations,
   migration ledger, and marker. Role attributes and all memberships match the
   preflight. In particular, no extra membership or `SET` path has appeared.
4. Runtime is `LOGIN` and otherwise least privilege; migrator is `NOLOGIN`; the
   User ACL matches the preflight's complete allowlist, with the three language
   columns either all absent (apply) or all present (rollback), never partial.
   Table-wide User `UPDATE`, `DELETE`, `TRUNCATE`, unexpected column updates,
   and PUBLIC User ACL entries remain absent.
5. The operator identity is the marker's approved administrator and currently
   has the required role-management authority. A separate administrator
   connection is ready to restore `NOLOGIN`; its credential is not placed in
   the runner.
6. The dedicated execution path is pinned, private, single-run, command-fixed,
   has no active execution, and exposes only the approved secret reference. The
   ordinary Prisma migration job is stopped and is not used for this grant.

Any target, marker, ledger, owner, role, membership, ACL, TLS, runner, or secret
metadata mismatch is an abort. Do not repair drift ad hoc, re-run bootstrap,
run the first-launch migrator-enable script, start the Prisma migration job, or
continue after an ambiguous/partial result.

## Apply procedure contract (pending approval)

This section records the parameters required by the reviewed script; it is not
a ready-to-run production command. Execution remains blocked until the owner and
reviewer approve the exact runner and operator identity above.

The approved `psql` process must use `-X`, `ON_ERROR_STOP=1`, libpq
`PGSSLMODE=verify-full`, `PGSSLROOTCERT=<approved current root CA bundle>`,
the canonical host, and the script file from exact source commit
`c3f5a072b26dc404b7003f652e2ee28075c8aabd`. It must invoke only
`scrolith-production-user-language-preferences-apply.sql` with:

| psql variable | Required value |
|---|---|
| `SCROLITH_PRODUCTION_CHANGE_APPROVED` | `true` |
| `expected_server_fqdn` | `psql-scrolith-prod-sea-2026.postgres.database.azure.com` |
| `expected_source_commit` | `c3f5a072b26dc404b7003f652e2ee28075c8aabd` |
| `expected_policy_source_commit` | `7a331e133e0a560652ca77c0d9975d4cbf3bef0e` |

Connection properties must resolve to `-U scrolith_migrator -d scrolith` and
`current_user` must be confirmed as `scrolith_migrator` immediately before the
entrypoint. No password, URL, or access token may be passed as a command-line
argument. The script includes the production target guard and shared preflight;
it verifies the complete baseline, grants exactly the three listed column
privileges in a transaction, rechecks the ACL, and commits only if assertions
pass. Do not execute the helper preflight by itself as a substitute for the
guarded entrypoint.

## Restore and verify `NOLOGIN`

Keep the separate authorized administrator connection open before temporarily
enabling migrator login. The operator must restore `NOLOGIN` immediately on
success, failure, timeout, or unexpected output. `NOLOGIN` prevents new
connections; it does **not** terminate sessions already connected. After
stopping/confirming the runner process has exited, the administrator must
terminate any remaining `scrolith_migrator` sessions using only the approved
session-management authority, then verify:

- `pg_roles.rolcanlogin = false` for `scrolith_migrator`;
- `pg_stat_activity` contains no sessions with `usename = 'scrolith_migrator'`;
- the runner execution is stopped/completed and no retry is scheduled.

If the administrator session is lost, the runner is interrupted, or a migrator
session cannot be drained, use the separately named DBA recovery contact and
keep the change open. Do not claim closure based only on a successful SQL file
exit code. PostgreSQL role login has no automatic short-lived lease in this
procedure; the 15-minute bound depends on the operator restoring it and is not
enforced by the SQL grant script.

## Failure and rollback

- **Before login is enabled:** no database change has been made; cancel the
  window.
- **Login enabled, script not committed:** stop the runner, restore `NOLOGIN`,
  drain and verify sessions. The apply entrypoint uses `ON_ERROR_STOP` and a
  transaction around the grant and post-grant assertions; a failed transaction
  must not be retried until the owner reviews its redacted failure state.
- **Apply committed but post-change verification fails:** restore `NOLOGIN`
  and drain sessions first. Preserve the grant state. The owner/reviewer must
  decide whether to open a second bounded migrator-login window for the guarded
  rollback. Do not directly revoke columns or repeat the apply by hand.
- **Approved rollback:** after a fresh inspection proves the exact three-column
  increment is present and the same marker/ledger/ownership/ACL guards hold,
  re-establish the same approved direct migrator session and run only
  `scrolith-production-user-language-preferences-rollback.sql` with the same
  four variables listed above. It revokes only those three column privileges
  and verifies the pre-existing `updatedAt` and onboarding grants remain. Then
  restore `NOLOGIN`, drain sessions, and verify the complete ACL. If rollback
  preflight rejects the state, stop; do not broaden privileges or edit the
  rollback script.
- **Connection loss or ambiguous commit:** do not rerun apply. Restore `NOLOGIN`
  through the separate admin session, inspect using the read-only procedure,
  and have the owner decide whether the state is baseline, fully applied, or
  unexpected before any further write.

## Post-change verification

After the apply script commits and `NOLOGIN` has been restored, run the read-only
inspector again through its approved private path. Confirm that only the three
intended User column `UPDATE` privileges changed; table-wide `UPDATE`, `DELETE`,
`TRUNCATE`, PUBLIC privileges, all other User column grants, marker, migration
ledger, role memberships, and object ownership remain as before.

Then use a dedicated synthetic account, not a real user, to exercise the normal
authenticated language-preference save, "Continue to Feed" onboarding
completion, and reload flow through the deployed API. Verify persisted values
through the account's authenticated API response and a success status/correlation
ID in API logs. Do not include account data, request bodies, session tokens, or
credentials in evidence. If the request fails, do not infer that the SQL grant
failed or succeeded from the UI alone; collect redacted API/SQLSTATE evidence
and follow the failure path above.

## Evidence to retain

Record the change ticket, operator/reviewer identities, approved window, exact
source commit and SQL file hashes, runner image digest and execution identifier,
target host/database, PostgreSQL version, TLS verification result, marker SHA,
143-migration summary, role states before/after, active-session count, ACL
before/after summaries, script exit status, synthetic flow result, and redacted
API correlation ID. Exclude all secret values, database URLs, passwords, tokens,
application rows, request bodies, and unredacted connection diagnostics.

## Owner decisions required before execution

1. Approve or reject temporary direct `LOGIN` for `scrolith_migrator`; confirm
   the exact marker-recorded DBA identity has the required Azure Flexible Server
   and PostgreSQL role authority. Do not add `SET ROLE` membership.
2. Identify and approve a concrete private `psql` runner/host, immutable source,
   fixed command, secret-reference identity/scope/version, network restrictions,
   operator start permissions, and fail-safe recovery contact. The current
   Prisma migration job is not that runner.
3. Approve the proposed 15-minute login window and 30-minute overall window,
   including who will restore `NOLOGIN` and drain sessions if the operator or
   runner fails.
4. Have `@webskilldesign` approve this runbook and the selected execution path,
   then obtain explicit database-owner authorization for the scheduled change.

Until these decisions and the fresh read-only preflight are complete, the
production action remains **NO-GO**.

## Authoritative references

- [PostgreSQL 17 `SET ROLE`](https://www.postgresql.org/docs/17/sql-set-role.html)
- [PostgreSQL 17 role membership](https://www.postgresql.org/docs/17/role-membership.html)
- [PostgreSQL 17 `ALTER ROLE`](https://www.postgresql.org/docs/17/sql-alterrole.html)
- [Microsoft: access management in Azure Database for PostgreSQL Flexible Server](https://learn.microsoft.com/en-us/azure/postgresql/security/security-access-control)
- [Microsoft: Azure Container Apps jobs](https://learn.microsoft.com/en-us/azure/container-apps/jobs)
