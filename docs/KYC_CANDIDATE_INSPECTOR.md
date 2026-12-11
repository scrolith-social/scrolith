# KYC candidate PostgreSQL inspector (proposal; no Azure execution)

This package is for the isolated candidate database only. It is not a
production-role script, SQL migration, or deployment authorization. No Azure
role, secret, resource, or database was changed while preparing it.

## Scope and privilege model

Target database: scrolith_kyc_acceptance_test on candidate PostgreSQL 17
server scrolithkycpg179sea27.postgres.database.azure.com. The report reads
only aggregate migration counts and three _prisma_migrations columns:
migration_name, finished_at, rolled_back_at. It also reports fixed role
metadata, ownership names, and effective privilege booleans for an explicit
relation allowlist. It never selects application rows, KYC values, migration
checksums, IDs, logs, or password verifiers.

role-setup.sql creates a NOLOGIN, NOINHERIT inspector group and a separate
one-connection LOGIN role with at most two hours of role validity. The login
receives only a SET-only membership in the group. It has no runtime, migrator,
or admin membership, no CREATEROLE/CREATEDB/SUPERUSER/BYPASSRLS, and no
table-level SELECT. Setup grants only database CONNECT to the login and schema
USAGE to the inspector group. It intentionally grants no ledger privilege.

The candidate migration bootstrap creates scrolith_kyc_acceptance_migrator as
a NOLOGIN owner group and scrolith_kyc_acceptance_migrator_login as its LOGIN
principal. The login has NOINHERIT and a membership with ADMIN FALSE,
INHERIT FALSE, SET TRUE; candidate migrations explicitly assume the group so
migrated objects are owned by it. Therefore ledger-grant.sql and
ledger-revoke.sql run in separate direct sessions authenticated as the
existing migrator login, then explicitly SET ROLE
scrolith_kyc_acceptance_migrator. This is not the CREATEROLE setup operator
and is not the migration job. The scripts check the actual ledger owner
before granting or revoking the three report columns. If ownership or
membership differs, stop; do not transfer ownership or grant as another
principal.

The setup and final cleanup operator must be a separately authorized
non-superuser CREATEROLE operator with authority for the candidate database
and public-schema CONNECT/USAGE grants. It need not own or receive grant
authority on _prisma_migrations. Each role operation is transactional and
assertion failures roll back its changes. A separately approved secret
operator provisions the temporary inspector LOGIN credential through the
candidate secret store; the SQL never sets a password. The existing candidate
migrator credential must be consumed through an approved private
secret-to-passfile mount for grant and revoke sessions. Never print or put a
credential or connection string in SQL, Git, a command argument, shell
history, logs, terminal output, or artifacts. If that private handoff cannot
be provided, stop before the ledger grant. The database owner must confirm
Azure Flexible Server permits role creation, membership, grantor, and catalog
behavior before candidate execution.

PostgreSQL may grant TEMPORARY to PUBLIC by default. These scripts neither
change that shared ACL nor add a direct TEMPORARY grant to the inspector. The
report creates no temporary objects and runs in a read-only transaction.

## Runner and TLS

Dockerfile pins its Alpine base manifest and package versions, verifies
official APK signatures through Alpine's keyring and pinned SHA-512 values for
the separately downloaded OpenSSL/BusyBox APKs, and retains only the
PostgreSQL client binary. It runs as UID 10001 and contains only the fixed
report and wrapper. Build, scan, and run decisions are separate; any eventual
execution must use an independently reviewed, unsuppressed-scanned immutable
image digest.

The wrapper accepts only the canonical candidate FQDN, database, role, port,
TLS mode, and secret-file paths. It requires libpq verify-full, a readable CA
bundle, and an owner-only 0600 passfile mounted at
/run/secrets/inspector.pgpass. The passfile is not printed and PGPASSWORD is
rejected. Report output is buffered; only a complete successful report reaches
stdout. On failure, partial report output and psql diagnostics are discarded
while the exit status remains nonzero. The image publishes no port. Run it
only from the approved private candidate network or VM.

## Future candidate operator sequence (pending independent review/authorization)

1. Confirm the database is the isolated candidate DB, PostgreSQL 17, migrated,
   private, and contains only expected candidate state. Confirm the canonical
   hostname resolves privately and the client CA chain validates.
2. Approve the non-superuser CREATEROLE setup/cleanup operator, existing
   migrator login session, temporary inspector-login expiry (5 minutes to 2
   hours), and secure secret-to-passfile handoff. Stop on unexpected inspector
   roles, schema drift, PUBLIC CREATE, PUBLIC SECURITY DEFINER execution in
   public, PUBLIC sequence privileges, or a role, owner, membership, or ACL
   mismatch.
3. From the authorized setup session, run role-setup.sql over TLS verify-full
   with ON_ERROR_STOP, passing only the expected FQDN and bounded expiry.
   Confirm the roles were created and ledger SELECT privileges remain absent.
   A failure is an abort; do not proceed to credential setup.
4. Have the authorized secret operator provision the temporary inspector
   LOGIN secret outside SQL and mount it with the CA certificate read-only.
   Do not pass a password to psql as a -c, -v, URL, or shell argument.
5. In a separate TLS verify-full session using the existing candidate
   migrator login and its approved private passfile mount, run
   ledger-grant.sql with ON_ERROR_STOP and the pinned expected FQDN. It
   validates the direct login, PostgreSQL version, TLS, SET-only membership,
   actual _prisma_migrations owner, empty inspector ledger ACL, and absence of
   active inspector sessions. Review its exact-column assertions before
   starting the inspector.
6. Use a reviewed immutable runner image digest, with private networking, a
   read-only root filesystem, dropped capabilities, and no published port. Set
   only these nonsecret container settings:

   PGHOST=scrolithkycpg179sea27.postgres.database.azure.com
   PGPORT=5432
   PGDATABASE=scrolith_kyc_acceptance_test
   PGUSER=scrolith_kyc_acceptance_inspector_login
   PGSSLMODE=verify-full
   PGSSLROOTCERT=/run/secrets/postgres-ca.pem
   PGPASSFILE=/run/secrets/inspector.pgpass

7. Preserve only the complete sanitized report and run metadata. Do not capture
   shell environments, passfile contents, application rows, connection strings,
   or raw psql failure output.
8. Stop the runner and verify it exited. In a second TLS verify-full session
   using the existing candidate migrator login, run ledger-revoke.sql with
   ON_ERROR_STOP. It refuses active inspector sessions, ACL drift, and
   unexpected or partial column grants; it revokes only the three report
   columns. Verify those grants are absent. If revoke cannot be verified,
   pause cleanup and escalate to the database owner; do not revoke as another
   role.
9. From the separate authorized CREATEROLE operator session, run
   role-cleanup.sql with ON_ERROR_STOP; it requires the ledger grants to be
   absent, no active inspector sessions, and the expected role/ACL state.
   Verify both temporary inspector roles are absent. If inspection fails after
   the ledger grant committed, perform the guarded revoke before cleanup. If
   the grant transaction did not commit, verify the ACL is empty first. Never
   use CASCADE or bypass a guard.
10. Record source/image digest, tool version, time window, role attributes,
    aggregate report, exit status, TLS mode, and cleanup result. Exclude
    credential values and application data.

## Validation boundary

The source contract test and disposable PostgreSQL 17 TLS harness are intended
to run in credential-free CI. They do not prove Azure Flexible Server managed
role behavior, private DNS, secret resolution, candidate image publication, or
Azure connectivity. Those remain owner-approved gates. No Azure SQL has been
executed for this proposal.
