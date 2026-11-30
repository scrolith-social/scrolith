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
| Temporary migrator session scripts | `deploy/postgres/scrolith-production-migrator-session-open.sql` and `deploy/postgres/scrolith-production-migrator-session-close.sql` |
| Admin session wrapper | `deploy/postgres/run-production-language-preferences-admin-session.sh` |
| Migrator change wrapper | `deploy/postgres/run-production-language-preferences-change.sh` |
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
one-shot script exits, the administrator wrapper reconnects, restores
`NOLOGIN`, and verifies the active-session count. PostgreSQL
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

**Proposed operator host, pending review:** reuse the existing
`ca-pg-role-admin-session` Container App's `psql` container through the already
used `az containerapp exec` path. Operator-provided evidence showed the app
Running with no container environment variables and a `psql` image; a prior
session connected to the canonical database hostname with `sslmode=verify-full`,
which resolved to `10.40.4.4`. This is historical evidence, not a fresh
production preflight. Before use, the owner must recheck the app's image,
command, environment, attached identities, private DNS result, effective
Container Apps exec permissions, and the identities' Key Vault/ACR scopes. The
named DBA must be the only person allowed to exec during the change window. The
container is an interactive shell, so anyone with exec access can run arbitrary
commands and use identities attached to that container; this host is acceptable
only if its operator and identity permissions are explicitly trusted and
reviewed. No new job, job-start permission, identity, secret, or Azure resource
is proposed by this path.

The proposed helper pair is intended for that interactive host. The
`run-production-language-preferences-admin-session.sh` wrapper accepts only
`open` or `close`, fixes the administrator connection to the recorded
`scrolith_bootstrap` login and canonical target, forces `verify-full` TLS, and
uses psql's hidden `-W` prompt. It blocks the default `.pgpass` and inherited
credential environment variables. Its SQL scripts verify the marker-recorded
administrator identity, `CREATEROLE`, the exact admin-only migrator membership,
the migrator's non-elevated attributes, and visibility of all active sessions.
The fresh Inspector separately confirms that no unexpected membership exists.
`open` changes only the migrator's `LOGIN` flag; `close` restores `NOLOGIN` and
fails if any other migrator session remains. It does not set or rotate a
password, grant a membership, or terminate sessions.

The `run-production-language-preferences-change.sh` wrapper accepts only
`apply` or `rollback`, downloads the guarded SQL files from the fixed PR #185
procedure commit, verifies each SHA-256, and forces the canonical host,
database, login, and `verify-full` TLS settings. It prompts for the existing
versioned Key Vault `DATABASE_URL` with terminal echo disabled, validates that
the URI names only the expected production target and `scrolith_migrator`, and
writes the decoded password only to an ephemeral mode-`0600` `PGPASSFILE`. It
does not pass the URI/password as a command-line argument, export it as an
environment variable, or print it to logs. The file is removed on exit or
signal. The helper does not fetch the secret itself; only the named operator
may retrieve the approved secret version in Azure Portal and paste it at the
hidden prompt. Clear the clipboard afterward.

The helper and this host-based credential handoff are **proposed for review**;
they are not approved for production use yet. If the fresh host, identity,
network, exec-permission, SQL-source-hash, or secret-scope check differs from
the reviewed evidence, stop. Do not replace this path with an ad hoc override
of the Prisma migrator job. If the owner or reviewer rejects the interactive
host, a separate dedicated runner design must be reviewed before execution.

The existing job's Key Vault `DATABASE_URL` reference is evidence of a secret
reference on that job only. Its secret name/version, managed identity, Key Vault
scope, and suitability for the named operator must be confirmed by read-only
metadata inspection. Never include its value in a review comment, command,
environment dump, screenshot, artifact, or diagnostic. The database grant is
narrow, but `scrolith_migrator` owns application objects and must not be exposed
to an untrusted operator or host.

## Preconditions and abort conditions

The designated operator must use the approved private network path and a
PostgreSQL 17 client configured for certificate and hostname verification
(`sslmode=verify-full`, canonical host above, current approved root CA). Before
enabling login, freshly run the read-only inspector and preserve a redacted
report. Abort unless all of the following match the reviewed procedure:

1. The connected target is database `scrolith`, the canonical host resolves
   privately from the approved operator host, PostgreSQL is 17, and TLS verifies
   the hostname. The inspector's SQL TLS flag alone does not verify the certificate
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
   has the required role-management authority. The operator has the approved
   admin credential available for psql's hidden prompt; it is never placed in
   command arguments, environment variables, or a helper file. The change
   session's versioned migrator URL is separately available for its hidden
   prompt. The admin role can inspect all active sessions through membership in
   `pg_read_all_stats` or `pg_monitor`. The owner has confirmed a second admin
   connection can be opened to restore `NOLOGIN` if the first operator process
   fails.
6. The reviewed `ca-pg-role-admin-session` host still matches its approved
   image, command, environment, and identity state; only the named DBA can exec;
   the host resolves the canonical database FQDN privately and verifies TLS.
   Its attached identities have only the reviewed ACR and secret scopes. No
   other operator session is active, and the ordinary Prisma migration job is
   not used for this grant.

Any target, marker, ledger, owner, role, membership, ACL, TLS, runner, or secret
metadata mismatch is an abort. Do not repair drift ad hoc, re-run bootstrap,
run the first-launch migrator-enable script, start the Prisma migration job, or
continue after an ambiguous/partial result.

## Apply procedure contract (pending approval)

This section records the parameters required by the reviewed scripts; it is
not an authorization to run them. Execution remains blocked until the owner and
reviewer approve the exact host, wrappers, operator identity, and credential
handoff above.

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

Fetch all required scripts from the exact merged helper-PR commit recorded in
the approved change record, never a branch or mutable tag. Keep the SQL files,
AWK parser, and wrappers together in a private mode-`0700` directory on the
approved host. After the owner and reviewer approve this exact path, open two
Cloud Shell terminals and attach both to the existing private psql container.
Keep one terminal available for the administrator wrapper while the other runs
the migrator wrapper. Fetch the reviewed files in the operator terminal:

```sh
sub_id='d256e51d-950a-4141-9209-462302844a14'
rg='rg-scrolith-sea-prod'
operator_commit='<exact merged helper-PR commit from the approved change record>'
work='/tmp/scrolith-language-preferences-change'

az account set --subscription "$sub_id"
az containerapp exec \
  --subscription "$sub_id" \
  --resource-group "$rg" \
  --name 'ca-pg-role-admin-session' \
  --container 'psql'
```

Then, inside the container shell:

```sh
set -eu
umask 077
operator_commit='<exact merged helper-PR commit from the approved change record>'
work='/tmp/scrolith-language-preferences-change'
mkdir -m 700 -p "$work"
cd "$work"
base="https://raw.githubusercontent.com/scrolith-social/scrolith/$operator_commit/deploy/postgres"
for file in \
  scrolith-production-target-guard.sql \
  scrolith-production-migrator-session-open.sql \
  scrolith-production-migrator-session-close.sql \
  run-production-language-preferences-admin-session.sh \
  run-production-language-preferences-change.sh \
  production-migrator-url-to-pgpass.awk
do
  /bin/busybox wget -q -O "$file" "$base/$file"
done
chmod 600 ./*
```

Replace the placeholder only with the 40-character commit recorded in the
approved change record. Do not put credentials in these commands or shell
history. The approved sequence is:

1. Complete the fresh read-only Inspector and host/identity checks above. Keep
   a separate terminal available for the admin wrapper so `NOLOGIN` can be
   restored if the migrator connection or SQL process fails.
2. Run `sh run-production-language-preferences-admin-session.sh open`. At
   psql's hidden prompt, enter the current approved DBA password. Continue only
   if the guarded script reports the temporary `LOGIN` transition committed.
3. Run `sh run-production-language-preferences-change.sh apply`. At the hidden
   prompt, enter the exact versioned migrator `DATABASE_URL` value from the
   approved Key Vault secret version. Do not type it at the normal shell prompt
   or put it in a command. The helper fixes
   `-U scrolith_migrator -d scrolith`,
   `verify-full` TLS, and both source/marker SHAs. The guarded entrypoint
   verifies the full baseline, grants only the three listed column privileges
   in a transaction, rechecks the ACL, and commits only if every assertion
   passes.
4. Immediately run `sh run-production-language-preferences-admin-session.sh close`
   and enter the DBA password at psql's hidden prompt. Require `NOLOGIN` to be
   restored and zero remaining migrator sessions. If the wrapper reports any
   session remains or any post-close check fails, keep the incident open,
   independently confirm `rolcanlogin = false`, and drain sessions only under
   the pre-approved DBA session-management procedure. The close script commits
   `NOLOGIN` before its post-close checks, so a nonzero result does not imply
   that the login flag is still enabled.
5. Run the read-only Inspector again and complete the synthetic-account check
   in **Post-change verification**.
6. Remove the downloaded scripts from the interactive container with
   `cd / && rm -rf /tmp/scrolith-language-preferences-change`, then exit both
   container sessions.

For an explicitly approved rollback, first perform a fresh Inspector check,
then repeat the same `open` → `rollback` → `close` sequence. Do not run both
`apply` and `rollback` in one login window. On any failure or ambiguous result,
run `close` immediately; do not retry apply until the owner reviews the
read-only state. Do not execute the shared preflight by itself as a substitute
for the guarded entrypoint.

## Restore and verify `NOLOGIN`

Keep a separate administrator terminal available before temporarily enabling
migrator login; the admin wrapper opens a new psql connection for each action.
The operator must restore `NOLOGIN` immediately on success, failure, timeout,
or unexpected output. `NOLOGIN` prevents new connections; it does **not**
terminate sessions already connected. After stopping/confirming the change
wrapper process has exited, the administrator must terminate any remaining
`scrolith_migrator` sessions using only the approved session-management
authority, then verify:

- `pg_roles.rolcanlogin = false` for `scrolith_migrator`;
- `pg_stat_activity` contains no sessions with `usename = 'scrolith_migrator'`;
- the change wrapper process is stopped/completed and no retry is scheduled.

If admin authentication becomes unavailable, a change wrapper is interrupted,
or a migrator session cannot be drained, use the separately named DBA recovery
contact and keep the change open. Do not claim closure based only on a successful
SQL file exit code. PostgreSQL role login has no automatic short-lived lease in this
procedure; the 15-minute bound depends on the operator restoring it and is not
enforced by the SQL grant script.

## Failure and rollback

- **Before login is enabled:** no database change has been made; cancel the
  window.
- **Login enabled, script not committed:** stop the change wrapper, restore `NOLOGIN`,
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
helper PR head SHA and SQL file hashes, operator-host image/identity evidence,
target host/database, PostgreSQL version, TLS verification result, marker SHA,
143-migration summary, role states before/after, active-session count, ACL
before/after summaries, script exit status, synthetic flow result, and redacted
API correlation ID. Exclude all secret values, database URLs, passwords, tokens,
application rows, request bodies, and unredacted connection diagnostics.

## Owner decisions required before execution

1. Approve or reject temporary direct `LOGIN` for `scrolith_migrator`; confirm
   the exact marker-recorded DBA identity has the required Azure Flexible Server
   and PostgreSQL role authority. Do not add `SET ROLE` membership.
2. Approve or reject `ca-pg-role-admin-session` as the private operator host.
   Verify its immutable image, command, environment, attached identity scopes,
   private DNS/TLS result, named-operator exec permissions, and the hidden
   `psql -W` and prompt-to-`PGPASSFILE` handoffs. If rejected, require a
   separately reviewed dedicated runner. The current Prisma migration job is
   not a SQL runner.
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
