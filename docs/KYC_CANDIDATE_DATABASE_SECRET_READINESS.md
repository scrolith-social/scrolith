# KYC candidate database and secret readiness package

**Status: draft for independent review; no Azure/candidate execution authorized.**
This package does not
authorize Azure changes, Key Vault writes, database connections, migrations,
role changes, workload deployment, or publication. No Azure or candidate-server
state was queried. The SQL and migration flow were exercised only against a
separate task-owned local PostgreSQL 17.6 cluster with synthetic schema/data;
its local authentication used `trust`, so password authentication was not
tested.

## Scope and source pins

This package is limited to the candidate acceptance environment and synthetic
data:

| Item | Reviewed value |
| --- | --- |
| Root source | `18b574e454f6d48e4eb7c79656a87d822bef3c5b` |
| Frontend gitlink | `4ba640f1ce7eb5fd6eda81030d4567e0ca4feb9e` |
| Candidate PostgreSQL server | `scrolithkycpg179sea27` |
| Candidate database | `scrolith_kyc_acceptance_test` |
| Expected server FQDN | `scrolithkycpg179sea27.postgres.database.azure.com` |
| Expected port/version | `5432` / PostgreSQL 17 |
| Candidate roles | `scrolith_kyc_acceptance_runtime` / `_migrator` groups plus dedicated `_runtime_login` / `_migrator_login` principals |

The source pins match the candidate pins recorded by the [KYC candidate
acceptance runbook](https://github.com/scrolith-social/scrolith/blob/main/docs/KYC_CANDIDATE_ACCEPTANCE_RUNBOOK.md).
The runbook reports workload deployment and authenticated acceptance as not
yet approved/passed. This review does not verify that the named database exists,
is empty, or is reachable. Stop if a read-only owner check finds a different
server/database, unexpected schema objects, or non-synthetic data.

## Runtime and migrator permissions

The application is the full Express API, not a separately compiled KYC-only
service. These grants are an acceptance-scope proposal, not a complete role
policy for every route in the backend. The candidate database must contain
only synthetic accounts, synthetic KYC metadata, and test uploads. Database
privileges do not provide per-user row isolation.

### Proposed matrix

| Object | Runtime SELECT | Runtime INSERT | Runtime UPDATE | Runtime DELETE | Basis/limit |
| --- | --- | --- | --- | --- | --- |
| `User` | Table-level | Columns: `id,email,name,passwordHash,role,isActive,kycStatus,followOnboardingRequired,followOnboardingCompletedAt,updatedAt` | Columns: `lastLoginAt,kycStatus,isVerified,avatar,profilePhotoFileId,updatedAt` | None | Signup, auth, login timestamp, KYC state, and profile photo. `findUnique` on signup and Prisma create/update return full rows; table SELECT exposes every candidate User column, including password/MFA/session fields. Only synthetic rows may exist. |
| `StaffUser`, `StaffRole` | Table-level | None | None | None | Login guard performs a staff lookup and includes role state. This is needed only for login acceptance; it does not grant access to staff-permission writes. |
| `AuthSession` | Table-level | Columns: `id,userId,tokenIdHash,expiresAt` | Columns: `revokedAt,revokeReason` | Table-level | Issue/resolve/revoke the browser session and prune expired sessions. DELETE is limited to this auth-session table, not users or KYC history. |
| `OAuthExchangeCode` | Column `expiresAt` | None | None | Table-level | The server's periodic expiry cleanup issues `deleteMany` by `expiresAt`; social-login issuance/consumption is outside this acceptance flow. Table DELETE is not row-limited by PostgreSQL grants. |
| `AuthAuditLog` | Table-level | Columns: `id,userId,email,event,ip,userAgent,meta` | None | None | Auth audit create returns a Prisma row. Synthetic-only database. |
| `KYCSubmission` | Table-level | Columns: `id,userId,status,personalInfo,consentPolicyVersion,consentAcceptedAt,resubmissionCount` | Columns: `personalInfo,status,rejectionReason,decisionReasonCode,consentPolicyVersion,consentAcceptedAt,resubmissionCount,updatedAt` | None | User submission and resubmission. No hard-delete grant. |
| `KYCDocument` | Table-level | Columns: `id,submissionId,userId,type,fileId,fileUrl,status,rejectionReason,purpose,storageClass,objectKey,quarantineObjectKey,quarantineStatus,scanStatus,scanEngine,scanDefinitionVersion,scannedAt,normalizedAt,sha256,contentType,sizeBytes,originalFilenameSanitized,metadataStripped,visibility,promotedAt,width,height,updatedAt` | Columns: `submissionId,type,fileUrl,status,rejectionReason,purpose,storageClass,objectKey,quarantineObjectKey,quarantineStatus,scanStatus,scanEngine,scanDefinitionVersion,scannedAt,normalizedAt,sha256,contentType,sizeBytes,originalFilenameSanitized,metadataStripped,visibility,promotedAt,width,height,updatedAt` | None | Reserve/retry, scan-before-persist, quarantine/promote, reload and response paths. KYC document rows cannot be deleted by runtime. |
| `KYCConsent` | Table-level | Columns: `id,userId,submissionId,policyVersion,purpose,acceptedAt,sourceSurface` | None | None | Append consent evidence. SELECT is needed for Prisma create-returning; it allows reads of all candidate consent rows. |
| `KYCAuditEvent` | Table-level | Columns: `id,submissionId,documentId,actorType,actorId,actorUserId,action,reasonCode,priorState,resultingState,correlationId,serviceIdentity,metadata` | None | None | `kyc.audit.service.ts` returns the created row. Append-only application path; no update/delete grant. |
| `AppSetting` | Table-level | None | None | None | `loadFormConfig()` uses `findUnique` for a KYC scope but PostgreSQL grants cannot restrict access to that row. The candidate DB must have no unrelated settings; a dedicated settings relation/RLS or narrower application query is needed before reusing this pattern with non-synthetic data. The code falls back to defaults on read errors, so acceptance must confirm the active policy/config explicitly. |
| `files` | Table-level | Columns: `id,owner_id,ownerRole,filename,original_name,mime_type,size,url,storage_key,storage_provider,thumbnail_url,width,height,duration,visibility,created_at` | Column `visibility` | None | Profile-photo file persistence and profile binding. Table SELECT exposes all candidate file metadata. No KYC object URL is returned by the KYC API; KYC blobs remain private. |
| `FileUsage` | Table-level | Columns: `id,fileId,usageType,usageId,label` | None | Table-level | Profile photo usage replacement calls `deleteMany` then creates associations. DELETE is on association rows only; it is not a row-limited grant. |
| Other application tables | None in this proposal | None | None | None | If browser/network activity needs another relation, stop and extend the reviewed matrix. Do not use schema-wide grants to make the full API appear healthy. |

All runtime table-level SELECT grants above are deliberately limited to a fresh
candidate database containing synthetic data. They are broader than a
production least-privilege policy because the present Prisma paths issue
full-row reads/`RETURNING`. Before any database with non-synthetic information
is used, refactor those paths to explicit projections and isolate KYC
configuration from `AppSetting`, or approve a separately reviewed design.

The `scrolith_kyc_acceptance_runtime` group role receives `CONNECT`, `USAGE` on
`public`, and the object privileges in the matrix. It remains `NOLOGIN`,
`INHERIT`, `NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS`.
The separate `scrolith_kyc_acceptance_runtime_login` principal is `LOGIN
INHERIT` with no elevated attributes. Its only role membership is the runtime
group, explicitly `INHERIT TRUE, SET FALSE, ADMIN FALSE`: it inherits runtime
object grants but cannot `SET ROLE` to the group. This principal has no table
ownership, KYC/User/File DELETE, TRUNCATE, schema CREATE, or migration-ledger
write permission.

The `scrolith_kyc_acceptance_migrator` group role remains `NOLOGIN INHERIT` and
receives `CONNECT`, `USAGE`, and `CREATE` on `public`; it is not a database
owner and has no CREATEROLE, CREATEDB, SUPERUSER, REPLICATION, or BYPASSRLS
attribute. The separate `scrolith_kyc_acceptance_migrator_login` principal is
`LOGIN NOINHERIT`, has no elevated attributes, and receives only direct
`CONNECT` on the database plus membership in the migrator group with
`INHERIT FALSE, SET TRUE, ADMIN FALSE`. The direct CONNECT grant is necessary
because the login cannot inherit it before the connection-start role setting is
applied. The migrator `DATABASE_URL` must name this login principal and include
the startup parameter `options=-c%20role%3Dscrolith_kyc_acceptance_migrator`.
The setting is URL-encoded; PostgreSQL then keeps `session_user` as the login
principal and sets `current_user` to the NOLOGIN group for the session. Prisma
Migrate creates objects as the effective `current_user`, so the migration
objects and ledger are owned by the migrator group, not by the login principal.
`apply.sql` and `rollback.sql` first verify the exact database, direct login
identity, and that login's own TLS status; they then issue `SET ROLE` and verify
that `session_user` remains the login while `current_user` is the group.
PostgreSQL documents the distinction between inherited privileges and `SET ROLE`, and
Prisma documents its PostgreSQL connection URL `options` parameter. See the
[PostgreSQL 17 role membership documentation](https://www.postgresql.org/docs/17/role-membership.html),
[PostgreSQL 17 SET ROLE documentation](https://www.postgresql.org/docs/17/sql-set-role.html),
and [Prisma PostgreSQL connection URL reference](https://docs.prisma.io/docs/orm/v6/overview/databases/postgresql).

The pinned source has 143 Prisma migration directories. Static inspection found no migration
creating a database, role, extension, sequence, `SERIAL`, identity column, or
`nextval`; the `AppSetting` migration creates a function and trigger. Migration
objects and `_prisma_migrations` are expected to be owned by the migrator that
creates them. Do not mass-transfer ownership of existing objects. Azure
Database for PostgreSQL Flexible Server is managed and does not grant a true
superuser to the customer; its server administrator is a constrained
`azure_pg_admin` member. In PostgreSQL 17, when this non-superuser
`CREATEROLE` administrator creates each of the four candidate roles, PostgreSQL
automatically records an `ADMIN TRUE, INHERIT FALSE, SET FALSE` membership for
the creator, with the managed bootstrap superuser as grantor. These links let
the trusted database administrator manage the roles and can be used to grant
the administrator further membership options; they do not give the runtime or
migrator login those privileges. The SQL accepts only four such links from one
non-superuser CREATEROLE member of `azure_pg_admin`, granted by a superuser,
with no `INHERIT` or `SET` option. It still requires exactly the two reviewed
application login/group memberships and rejects all other links. The database
administrator remains a trusted security boundary; do not use this package with
an untrusted role creator. Confirm that the actual owner can grant the required
schema privileges before proceeding; do not try to bypass managed-service
restrictions. [PostgreSQL 17 role attributes](https://www.postgresql.org/docs/17/role-attributes.html);
[Microsoft: PostgreSQL Flexible Server access management](https://learn.microsoft.com/en-us/azure/postgresql/security/security-access-control).

`bootstrap-roles.sql` requires the non-superuser Azure server administrator
(`CREATEROLE` and membership in `azure_pg_admin`) and creates the two NOLOGIN
group roles plus two dedicated LOGIN principals, without setting passwords. It
stops if any of the four names already exist, so it cannot adopt unknown role
state. It verifies the four PostgreSQL 17 creator links described above before
granting the two application login/group memberships.
The runtime login inherits only the runtime group's grants and cannot `SET ROLE`;
the migrator login gets only direct database CONNECT before its startup role
setting activates the migrator group. `apply.sql` requires
`session_user = scrolith_kyc_acceptance_migrator_login` and
`current_user = scrolith_kyc_acceptance_migrator`, the exact four trusted Azure
creator ADMIN-only links plus two application memberships, a still-NOLOGIN
runtime group, migrator ownership of migrated public relations, and exactly 143 successful
migration-ledger rows. It refuses any prior effective runtime privilege on its
grant targets. `rollback.sql` requires the same migrator login/group identity
and a NOLOGIN runtime group; it revokes only the listed runtime ACLs and leaves
data, migrations, schema objects, ownership, role memberships, and bootstrap
CONNECT/USAGE grants untouched.

### DATABASE_URL authentication model

The Bicep maps two Key Vault values to ACA `DATABASE_URL` variables, but it does
not inspect their payloads or configure Entra token-based database
authentication. This package defines the intended payload as a conventional
PostgreSQL username/password URL, with separately provisioned passwords. Each
URL names its own `LOGIN` principal: runtime uses
`scrolith_kyc_acceptance_runtime_login`, and the one-shot migration job uses
`scrolith_kyc_acceptance_migrator_login`. The corresponding group roles remain
`NOLOGIN`; they hold the ACLs and, for migrations, object ownership. The actual
Azure server authentication settings are unknown until a read-only owner check.
On the disposable PostgreSQL 17.6 cluster, Prisma CLI 7.10.0 ran all 143
migrations through the migrator login with startup `options`; a repeat found no
pending migrations. The database showed 143 successful ledger rows and all 356
public relations owned by the NOLOGIN migrator group. This proves the local
login/group arrangement and migration ownership flow, not Azure Flexible Server
administrator capabilities or candidate Key Vault resolution.

**TLS client configuration for the candidate:** use separate URL options for
the migration CLI and API runtime. The exact Prisma CLI `7.10.0` schema-engine
test on a clean Linux runner failed to trust the custom CA when it was supplied
only as `sslrootcert`; the successful migration path supplies the mounted CA
with `sslcert`. The CLI URL must include `sslmode=verify-full`,
`sslaccept=strict`, an absolute mounted `sslcert` CA path, and the canonical
server hostname. The test also verifies that missing or unrelated
`sslrootcert` values do not make the CLI accept the test server. By contrast,
the Node `pg` `8.16.3` runtime (`Pool` → `PrismaPg` `7.10.0`) uses
`sslmode=verify-full` and `sslrootcert`; `sslaccept` is Prisma CLI-specific and
is not required by `pg`. Prisma documents the strict/permissive SSL option and
its v7 Node-driver change in its [PostgreSQL SSL configuration](https://www.prisma.io/docs/orm/v6/overview/databases/postgresql)
and [v7 upgrade guide](https://www.prisma.io/docs/guides/upgrade-prisma-orm/v7).

The new exact-client PostgreSQL 17 test exercises Prisma CLI `7.10.0`,
`pg` `8.16.3`, and `@prisma/adapter-pg` `7.10.0` against a disposable server
with a test CA and a certificate whose only DNS SAN is `localhost`. It checks
matching-host/trusted-CA success; unrelated-CA and DNS-hostname mismatch
rejection for both Prisma Migrate and the runtime `Pool` → `PrismaPg` query
path. Prisma CLI tests use `sslcert` for the custom CA and cover unrelated-CA,
hostname-mismatch, missing-`sslrootcert`, unrelated-`sslrootcert`, and the
reproduced failure where a trusted custom CA supplied only as `sslrootcert` is
not trusted by the schema engine on a clean runner. All negative cases use
`sslaccept=strict`. The harness checks that each rejected attempt adds no
PostgreSQL authentication event and creates no migration ledger. The exact
head CI result is recorded in the validation section below. The negative DNS
name is mapped only to the disposable loopback listener for the test and is
removed from the ephemeral runner during cleanup. libpq uses `hostaddr` for
loopback transport while retaining the incorrect DNS `host` for `verify-full`.
This avoids treating a numeric-IP hostname case as evidence for the DNS SAN
check. This test uses local PostgreSQL `trust` authentication only; it does not
set or test a password and does not verify Azure Flexible Server or candidate
Key Vault configuration.

For operator-run `apply.sql` and `rollback.sql`, connect with `psql` as the
migrator login using the canonical host and `sslmode=verify-full` with the
approved CA; the script verifies TLS while the login is `current_user`, then
performs and verifies `SET ROLE` itself. Local `psql` accepted the matching
test certificate and rejected the unrelated CA. This avoids granting
`pg_read_all_stats` or another monitoring role merely to let the post-`SET ROLE`
group inspect `pg_stat_ssl`.

Neither bootstrap SQL nor Git contains a password. Provision distinct,
candidate-only passwords outside SQL/Git through the approved secret-management
process. Enter/set them using a credential-safe operator mechanism (not SQL
text, shell history, command arguments, environment dumps, or logs), then create
each versioned Key Vault URL secret without emitting its value. The API URL uses
the runtime login directly and the canonical PostgreSQL hostname, with
`sslmode=verify-full` and the mounted CA path in `sslrootcert`. The one-shot
migration-job URL uses the migrator login, URL-encoded startup `options`,
`sslmode=verify-full`, `sslaccept=strict`, and the mounted CA path in
`sslcert`. An operator's `psql` invocation of apply/rollback uses that login
but omits `options`, allowing the script to verify TLS before `SET ROLE`.
The template mounts the versioned `postgres-ca-bundle` Key Vault references at
`/mnt/kyc-postgres-ca/ca-bundle.pem` in both API and migrator containers. Store
the raw PEM bundle there and verify it contains the approved root chain; never
place CA private keys in the workload. The local exact-client tests establish rejection behavior
for invalid CA/hostname inputs, but do not establish candidate Azure certificate
deployment or password authentication. The local role
tests used host `trust`, not password auth, so they do not verify either
password. Do not publish the migrator URL to the API app. No password values or
Key Vault secret values were created, requested, or inspected for this package.

### SQL files

- [`inspect.sql`](../deploy/postgres/kyc-candidate-acceptance/inspect.sql):
  the established migrator-role candidate readiness report, including read-only
  catalog/ACL/ledger metadata and safe reporting when the migration ledger is
  absent. It does not read application rows, role password hashes, settings
  values, or secret values. The separate least-privilege inspector job uses
  [`inspector/inspect.sql`](../deploy/postgres/kyc-candidate-acceptance/inspector/inspect.sql)
  and does not replace the migrator report.
- [`preflight.sql`](../deploy/postgres/kyc-candidate-acceptance/preflight.sql):
  read-only first-launch guard for exact database, PostgreSQL 17, active TLS,
  and an empty `public` schema. It rejects an existing ledger or objects.
- [`bootstrap-roles.sql`](../deploy/postgres/kyc-candidate-acceptance/bootstrap-roles.sql):
  candidate-only no-login role creation and schema/connect setup.
- [`apply.sql`](../deploy/postgres/kyc-candidate-acceptance/apply.sql):
  post-migration explicit runtime grants.
- [`rollback.sql`](../deploy/postgres/kyc-candidate-acceptance/rollback.sql):
  guarded revocation of only the grants from `apply.sql`.

These files are candidate-only proposals, not production scripts. They were
executed against the separate disposable PostgreSQL 17.6 cluster described
below; this does not verify Azure Flexible Server behavior. The first-launch
preflight intentionally rejects a populated database. If any app relation,
prior migration, unexpected owner, or unexpected ACL exists, stop and prepare a
separate adoption plan.

## Eleven Key Vault URI parameters

The template defines three logical vaults using the parameters `apiVaultName`,
`scannerVaultName`, and `migratorVaultName`. These are distinct, candidate-only
vault resources. The source does **not** pin their physical names; examples in
tests are fixtures, not verified Azure resource names. Confirm physical names
from the reviewed protected parameter file/inventory before provisioning. No
secret names, versions, or values were read here.

Every URI must be a versioned URL of the form
`https://<configured-vault>.vault.azure.net/secrets/<secret-name>/<version>`.
The existing `scripts/validate-kyc-candidate-params.mjs` checks HTTPS, the
version path, allowed host shape, and exact host-to-component-vault mapping. The
Bicep `workloadSecretUrisPresent` expression itself checks only HTTPS and a
`/secrets/` substring; treat the Node parameter validator as mandatory until
that weaker Bicep guard is replaced by an equivalent compile/deployment-time
assertion. Azure Container Apps uses a managed identity with Key Vault Secrets
User access to resolve a Key Vault reference; versioned URIs pin the referenced
version. [Microsoft: Container Apps Key Vault
references](https://learn.microsoft.com/en-us/azure/container-apps/manage-secrets).

| Bicep URI parameter | Logical vault | App secret / consumer | Expected secret payload |
| --- | --- | --- | --- |
| `runtimeDatabaseUrlSecretUri` | `apiVaultName` | `runtime-database-url` → API `DATABASE_URL` | Candidate password-authenticated PostgreSQL URL using login principal `scrolith_kyc_acceptance_runtime_login`, database `scrolith_kyc_acceptance_test`, host `scrolithkycpg179sea27.postgres.database.azure.com`, port 5432, `sslmode=verify-full`, and `/mnt/kyc-postgres-ca/ca-bundle.pem` in `sslrootcert`. It inherits the NOLOGIN runtime group. Password component must be URL-encoded. Never place the URL in source/params/logs. |
| `apiPostgresCaBundleSecretUri` | `apiVaultName` | `postgres-ca-bundle` → API Secret volume file `/mnt/kyc-postgres-ca/ca-bundle.pem` | Raw PEM bundle containing the Microsoft RSA Root Certificate Authority 2017 and DigiCert Global Root G2 certificates, concatenated in one secret value. Do not base64-encode this value. |
| `jwtSecretUri` | `apiVaultName` | `jwt-signing-secret` → API `JWT_SECRET` | High-entropy candidate-only random text secret. Production mode must fail if it is missing; the code's development fallback is not valid for this candidate. |
| `scannerClientCaSecretUri` | `apiVaultName` | `scanner-client-ca` → API `CLAMAV_TLS_CA_B64` | Standard base64 text (with canonical padding) of PEM CA certificate(s) that validate the scanner bridge's server certificate chain. No private key. |
| `scannerClientCertificateSecretUri` | `apiVaultName` | `scanner-client-certificate` → API `CLAMAV_TLS_CLIENT_CERT_B64` | Standard base64 text of the API client certificate chain in PEM; client-auth EKU. |
| `scannerClientPrivateKeySecretUri` | `apiVaultName` | `scanner-client-private-key` → API `CLAMAV_TLS_CLIENT_KEY_B64` | Standard base64 text of the matching API client private key in supported PEM form. Keep this separate from the cert. |
| `scannerServerCertificateSecretUri` | `scannerVaultName` | `scanner-server-certificate` → bridge `BRIDGE_TLS_SERVER_CERT_B64` | Standard base64 text of the bridge server certificate chain in PEM; SAN must include the exact internal scanner DNS name; server-auth EKU. |
| `scannerServerPrivateKeySecretUri` | `scannerVaultName` | `scanner-server-private-key` → bridge `BRIDGE_TLS_SERVER_KEY_B64` | Standard base64 text of the matching server private key in supported PEM form. |
| `scannerClientAuthoritySecretUri` | `scannerVaultName` | `scanner-client-authority` → bridge `BRIDGE_TLS_CLIENT_CA_B64` | Standard base64 text of PEM CA certificate(s) that validate the API's client certificate chain. No private key. |
| `migratorDatabaseUrlSecretUri` | `migratorVaultName` | `migrator-database-url` → one-shot migrator `DATABASE_URL` | Candidate PostgreSQL URL using login principal `scrolith_kyc_acceptance_migrator_login`, same exact database and canonical host, `sslmode=verify-full`, `sslaccept=strict`, `/mnt/kyc-postgres-ca/ca-bundle.pem` in `sslcert`, and URL-encoded `options=-c%20role%3Dscrolith_kyc_acceptance_migrator`. This makes the NOLOGIN group the session's `current_user`, so Prisma-created objects have the group owner. Use a distinct password from runtime. |
| `migratorPostgresCaBundleSecretUri` | `migratorVaultName` | `postgres-ca-bundle` → migrator job Secret volume file `/mnt/kyc-postgres-ca/ca-bundle.pem` | Same raw concatenated PEM trust bundle as the API copy, stored as a separate secret in the migrator vault so the migrator identity reads only its own vault. Do not base64-encode this value. |

All six scanner mTLS secret payloads are base64-encoded PEM **because the Bicep passes
them to environment variables consumed by strict base64 decoders**. The two
PostgreSQL CA bundle secrets are raw concatenated PEM files mounted by ACA Secret
volumes; they are not base64 encoded. The API
rejects an IP/empty TLS server name and uses `rejectUnauthorized=true`, the
configured `servername`, and TLS 1.2 minimum. The Go bridge uses the configured
server certificate/key, requires and verifies client certificates against its
client-CA pool, and enforces TLS 1.2 minimum. The server certificate's SAN must
match the Bicep output
`${scannerAppName}.internal.${environment.properties.defaultDomain}` exactly;
the actual ACA `defaultDomain` must be verified before issuance. Server cert
EKU is `serverAuth` (`1.3.6.1.5.5.7.3.1`); API client cert EKU is `clientAuth`
(`1.3.6.1.5.5.7.3.2`). The API-side CA bundle trusts the server chain; the
bridge-side CA bundle trusts the client chain. Separate candidate CA hierarchies
are acceptable. The bridge verifies client chain/EKU but does not bind client
certificate SAN/subject to a specific app identity; use a CA that issues only
the dedicated API client certificate, or separately review an app-identity
check before production use.

## Unresolved inputs and blockers

1. **Database state is unknown.** No Azure read or Azure SQL ran. An owner must
   verify the database exists, is PostgreSQL 17, is empty/unmigrated, and
   contains no user data. The preflight is intentionally fresh-database only.
2. **Physical vault/secret identifiers are not source-pinned.** Confirm three
   distinct candidate vault names, each of the eleven secret names and exact
   version IDs, and the intended user-assigned identity per vault. The current
   repository contains examples only, not authoritative deployed names.
3. **The Bicep-native URI gate is weaker than the standalone validator.** The
   validator must be a mandatory reviewed deployment gate; strengthen the
   Bicep guard in a separate source change if operators need template-only
   enforcement.
4. **Application-level privilege boundary.** Full-row `User`/KYC/file/audit
   reads and shared `AppSetting` prevent a strong least-privilege boundary on a
   database containing real or unrelated data. The proposal is safe only for
   an isolated synthetic database; a truly scoped service or projection/RLS
   change is needed before broader reuse.
5. **Additional API routes may need more tables.** The full API is deployed;
   this matrix covers signup/auth session, KYC submission/document/consent/audit,
   and profile-photo persistence paths reviewed here. Any other browser request
   that hits an ungranted relation is a stop-and-review item, not permission to
   grant all tables.
6. **Azure Flexible Server role capabilities are not tested.** Confirm the
   candidate admin can grant `CREATE` on the candidate `public` schema and
   create the two roles without system-role changes. Do not grant migrator
   `CREATEROLE`, database ownership, or superuser privileges.
7. **Candidate TLS deployment remains unverified.** The exact-client local
   PostgreSQL 17 matrix verifies the supported Prisma CLI strict configuration
   and the runtime `pg`/Prisma adapter CA/hostname checks. It does not prove
   that the deployed candidate workloads resolve the versioned CA references and
   mount the bundle at `/mnt/kyc-postgres-ca/ca-bundle.pem`, resolve the canonical
   private FQDN, or authenticate with their separately provisioned passwords. Verify those from the approved
   private candidate runner before any candidate apply or migration. PostgreSQL
   `pg_stat_ssl` proves encryption only, not peer identity.
8. **Redis in this Bicep is a loopback sidecar.** `REDIS_URL` points to
   `127.0.0.1:6379`; the template's sidecar is not a durable managed Redis
   service. Confirm this ephemeral Redis design is acceptable for the bounded
   synthetic acceptance window. Do not describe it as durable or reuse a
   production Redis endpoint.
9. **Private acceptance access is not established by this package.** Confirm
   the approved private browser runner/subnet, DNS, network rules, cost window,
   owner, cleanup deadline, exact image digests, and fresh what-if before any
   workload deployment. No start or cleanup is performed here.
10. **Application-route acceptance remains outstanding.** Local PostgreSQL
    validated a fresh 143-migration deployment, a no-pending retry, the
    role/bootstrap guard, apply/rollback/reapply, and selected allowed/denied
    database operations. It did not run the API, browser, KYC/scanner flows,
    password authentication, or Azure-managed PostgreSQL. Those remain
    required before a candidate workload can be proposed.

## Safe future sequence (not executed)

1. An authorized owner independently verifies the subscription, candidate
   resource group/environment, server FQDN, database name/version/empty state,
   private DNS and TLS certificate. Use only a private candidate runner.
2. Review this SQL and the permission matrix with the database owner/security
   reviewer. Run `inspect.sql` and `preflight.sql` only after a separate
   disposable PostgreSQL 17 rehearsal passes. Abort on any mismatch or existing
   object/data.
3. Provision the candidate database through the approved candidate process.
   Run `bootstrap-roles.sql` as the authorized database administrator. It
   creates two NOLOGIN group roles plus two separate LOGIN principals, with no
   passwords, and refuses any pre-existing role names. It grants the migrator
   login direct database CONNECT because its group membership is non-inheriting
   until the connection-start role option is applied.
4. Generate distinct candidate-only runtime and migrator passwords and the JWT
   secret using an approved secret-management process. Provision role passwords
   and versioned Key Vault URL secrets through a secure automation path that
   does not put values in SQL text, command arguments, shell history, files in
   the worktree, logs, outputs, or artifacts. The migrator URL uses the login
   principal plus the encoded `options` parameter; runtime uses its own login
   principal without that option. Store TLS PEM/base64 payloads in the assigned
   vaults. This package never creates or retrieves any secret values.
5. Validate a protected parameter document containing only immutable image
   digests and versioned Key Vault URIs with
   `node scripts/validate-kyc-candidate-params.mjs <protected-parameters.json>`.
   Do not print the file. Review the exact vault host for each URI and use the
   API/scanner/migrator identity only with its own vault.
6. Keep the runtime login credential unavailable and do not start the API.
   Enable the migrator login only for the owner-approved migration window. Run
   `prisma migrate deploy` from the reviewed migrator image using the versioned
   migrator URL. Confirm in that session that `session_user` is the migrator
   login and `current_user` is the migrator group. Do not use `migrate dev`, a
   shadow database, or a production URL.
7. Verify the 143-row successful migration ledger and object ownership, then
   run `apply.sql` through a direct TLS-verified connection using the migrator
   login credential but omitting the job URL's startup `options`; the script
   verifies the direct login/TLS and performs `SET ROLE` before changing ACLs.
   After grant review, set the migrator login
   to `NOLOGIN`, terminate any remaining sessions, and verify no active session
   remains. If rollback is required, an authorized owner must briefly restore
   its LOGIN state, run guarded `rollback.sql` over a TLS-verified direct login
   connection without startup `options`, and let the script verify then `SET ROLE`;
   then return it to `NOLOGIN` and terminate/verify sessions again. The two
   group roles remain `NOLOGIN` throughout.
8. Only after a fresh review of the read-only ACL report should the owner enable
   runtime login password and provide the versioned runtime URL to the
   candidate app. Verify the allowed synthetic signup/KYC/profile flows and
   denied operations using a direct connection as the runtime login principal.
   Confirm `session_user` is the runtime login and privileges are inherited from
   its NOLOGIN group; it must not be able to `SET ROLE` to that group.
9. Re-check candidate-only what-if/cost approval and the scanner's private mTLS
   path. Use synthetic accounts/files only. Stop on scanner outage, unhealthy
   dependencies, unverified TLS, denied required operation, or any unexpected
   privilege.
10. At the owner-approved end time, stop candidate workloads, set both login
    principals to `NOLOGIN`, terminate their sessions, remove only approved
    synthetic test objects/data by the separately reviewed cleanup plan, and
    verify cleanup. This package does not authorize resource deletion.

## Local disposable PostgreSQL 17 validation

Validation used a task-owned, loopback-only PostgreSQL 17.6 cluster and the
143 migration directories from the pinned root source. No Azure, candidate
server, Key Vault, production database, or user data was accessed.

| Check | Result |
| --- | --- |
| `node --test scripts/kyc-candidate-db-secret-contract.test.mjs` | The prior 9 contract tests passed before the Azure creator-membership correction; check the current PR run for the updated head. |
| `preflight.sql` on the fresh disposable database | Exit 0; PostgreSQL 17 and TLS reported, empty public schema accepted. |
| `bootstrap-roles.sql` | The prior local rehearsal used a superuser, which does not reproduce Azure PostgreSQL 17's automatic creator links. The updated CI harness runs bootstrap as a synthetic non-superuser Azure administrator and checks the four superuser-granted ADMIN-only creator links plus the two reviewed application memberships. Await the exact-head workflow result before treating this correction as validated. |
| `prisma migrate deploy` as migrator login with startup `options` | Exit 0; all 143 migrations applied. A repeat exited 0 with no pending migrations. The migration ledger showed 143 successful and 0 incomplete rows; 356 public relations were owned by the migrator group. |
| Repeat `bootstrap-roles.sql` | Expected exit 3; it stopped on the existing-role guard. Before/after role attributes and membership output were identical. |
| Runtime synthetic SQL | INSERT and allowlisted `User.avatar` update/reload succeeded. `User.email` update, `User` delete, public-schema CREATE, and `SET ROLE runtime-group` each failed with permission denied. Effective table-wide User UPDATE, DELETE, TRUNCATE and schema CREATE were false; avatar UPDATE was true. The synthetic row was removed by the local admin. |
| `rollback.sql`, privilege assertions, then `apply.sql` | Rollback exit 0; runtime object grants were absent while bootstrap schema USAGE remained. Re-apply exit 0 and restored the reviewed grants. |
| VM libpq report | The owner reports that libpq succeeded from the private VM with the matching test hostname/trusted CA and rejected a hostname mismatch. The VM check is recorded as owner-reported; its raw output and certificate material are not included. It is not candidate Azure password-authentication evidence. |
| Local exact-client TLS matrix | On implementation commit `c0b2a1bb946dca237a89b83b76c7874786f30471`, Backend PR Verification run [#47536254893](https://github.com/scrolith-social/scrolith/actions/runs/47536254893) passed the disposable PostgreSQL 17 role/TLS step. The harness creates a test CA and `DNS:localhost` server certificate. It verifies libpq positive and hostname-mismatch rejection; Prisma CLI 7.10.0 `sslcert`-CA positive migration, unrelated-CA rejection, hostname-mismatch rejection, and rejection of missing/unrelated/custom `sslrootcert`-only configurations; and `pg` 8.16.3 → PrismaPg 7.10.0 positive query plus unrelated-CA and hostname-mismatch rejection. For failed client checks, PostgreSQL's authenticated-connection event count is unchanged and the candidate migration ledger remains absent. The enclosing backend workflow was still running its browser-validation steps when this evidence was recorded. This local disposable test does not establish candidate Azure password authentication or workload TLS configuration. |

The local role connections used PostgreSQL `trust` authentication; no password
was set or tested. The disposable cluster and its evidence are not the Azure
candidate database.

## Static checks added

[`scripts/kyc-candidate-db-secret-contract.test.mjs`](../scripts/kyc-candidate-db-secret-contract.test.mjs)
checks the exact candidate targets/role names, read-only nature of inspect and
preflight scripts, least-privilege role attributes and explicit grants, the
143-migration/no-sequence source inventory, all eleven Bicep secret-to-vault
bindings and the two CA Secret volume mounts, versioned URI/vault-host rejection, and the bridge/API mTLS settings.
It uses only checked-in text and synthetic URI fixtures; it makes no network,
Azure, Key Vault, or database calls.
The local PostgreSQL validation above is a separate manual run, not part of
this Node contract test.

## Review checklist

- [ ] DBA/security reviewer approves the target guards, ownership assumption,
  allowlist, `AppSetting` exposure, and the three narrow DELETE needs.
- [ ] Candidate owner verifies DB is fresh, empty, private, PostgreSQL 17, and
  has no real-user data; private hostname TLS verification is tested from the
  approved candidate runner (the VM libpq result above is owner-reported only).
- [ ] Each of the eleven references points to the intended versioned secret in
  exactly the configured API/scanner/migrator vault; each workload identity has
  only its own vault read access.
- [ ] Runtime and migrator URLs use distinct principals and `sslmode=verify-full`;
  the API runtime uses the mounted CA bundle by absolute `sslrootcert` path, and
  the Prisma migration URL additionally uses `sslaccept=strict` and the mounted
  CA bundle by absolute `sslcert` path;
  no values appear in shell history, process arguments, logs, output, or CI
  artifacts.
- [ ] Certificate and key pairs match; exact scanner server SAN and EKUs are
  correct; CA chains are separate/appropriate; client certificate issuance is
  restricted to the API.
- [ ] Local disposable PostgreSQL 17.6 role/migration rehearsal is recorded
  above. The owner still verifies candidate Azure grants and managed-server
  behavior using a separately approved candidate-only test.
- [ ] Required route inventory is complete; any missing table grant is reviewed
  as a code/permission change, never fixed by a schema-wide grant.
- [ ] Private runner, image provenance/scans, Bicep what-if, cost window, owner,
  spending alert scope, and cleanup deadline are approved before any billable
  workload is started.

## Azure PostgreSQL 17 role-creation finding (2026-12-06)

The owner reports that the candidate server accepted TLS hostname verification and
that `preflight.sql` found the expected fresh database. The first run of the
previous `bootstrap-roles.sql` stopped at its membership guard. A diagnostic
transaction created the four candidate role names and showed four automatic
membership rows from `kycbootstrap`, each granted by `azuresu` (whose role
metadata reports `rolsuper=true`) with `ADMIN TRUE, INHERIT FALSE, SET FALSE`.
A separate catalog check confirmed `kycbootstrap` has `CREATEROLE`, is not a
superuser, and is a member of `azure_pg_admin`. The connection ended with an
explicit `ROLLBACK`, so those diagnostic roles were not persisted. A catalog
check after rollback found no candidate roles or memberships. No migration,
password provisioning, Key Vault update, or workload deployment has occurred.

The correction in review updates bootstrap, apply, rollback, and inspection to
recognize only PostgreSQL 17's exact creator-membership model, and changes the
disposable PG17 harness to bootstrap as an Azure-like non-superuser administrator.
Do not rerun the earlier bootstrap file. Wait for the reviewed correction to
merge, then download the scripts from that exact merge commit and repeat the
read-only preflight before the one-time role bootstrap.
