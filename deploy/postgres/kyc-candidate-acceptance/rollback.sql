\set ON_ERROR_STOP on

-- Connect as the migrator LOGIN without a startup role option for this script.
-- Verify its own TLS session before switching to the NOLOGIN group role.
DO $login_tls_guard$
BEGIN
  IF current_database() <> 'scrolith_kyc_acceptance_test'
     OR session_user <> 'scrolith_kyc_acceptance_migrator_login'
     OR current_user <> 'scrolith_kyc_acceptance_migrator_login' THEN
    RAISE EXCEPTION 'rollback requires a direct migrator login session on the candidate database';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_stat_ssl
    WHERE pid = pg_catalog.pg_backend_pid() AND ssl
  ) THEN
    RAISE EXCEPTION 'candidate rollback requires TLS';
  END IF;
END
$login_tls_guard$;

SET ROLE scrolith_kyc_acceptance_migrator;
BEGIN;
SET LOCAL lock_timeout = '5s';

-- Revoke only this package's candidate runtime ACLs. This does not remove data,
-- migrations, roles, schema objects, or the CONNECT/USAGE bootstrap grants.
DO $guard$
DECLARE
  runtime_oid oid;
  runtime_login_oid oid;
  migrator_oid oid;
  migrator_login_oid oid;
  creator_membership_count integer;
  creator_member_count integer;
  creator_role_count integer;
  creator_grantor_count integer;
BEGIN
  IF current_database() <> 'scrolith_kyc_acceptance_test' THEN
    RAISE EXCEPTION 'candidate rollback target database mismatch';
  END IF;
  IF current_setting('server_version_num')::integer < 170000
     OR current_setting('server_version_num')::integer >= 180000 THEN
    RAISE EXCEPTION 'candidate database must be PostgreSQL 17';
  END IF;
  IF session_user <> 'scrolith_kyc_acceptance_migrator_login'
     OR current_user <> 'scrolith_kyc_acceptance_migrator' THEN
    RAISE EXCEPTION 'rollback requires the dedicated migrator login with the migrator group active at connection start';
  END IF;
  SELECT oid INTO runtime_oid FROM pg_catalog.pg_roles WHERE rolname = 'scrolith_kyc_acceptance_runtime';
  SELECT oid INTO runtime_login_oid FROM pg_catalog.pg_roles WHERE rolname = 'scrolith_kyc_acceptance_runtime_login';
  SELECT oid INTO migrator_oid FROM pg_catalog.pg_roles WHERE rolname = 'scrolith_kyc_acceptance_migrator';
  SELECT oid INTO migrator_login_oid FROM pg_catalog.pg_roles WHERE rolname = 'scrolith_kyc_acceptance_migrator_login';
  IF runtime_oid IS NULL OR runtime_login_oid IS NULL OR migrator_oid IS NULL OR migrator_login_oid IS NULL THEN
    RAISE EXCEPTION 'candidate group and login roles are missing';
  END IF;
  IF (SELECT rolcanlogin OR rolsuper OR rolcreaterole OR rolcreatedb OR NOT rolinherit OR rolreplication OR rolbypassrls OR rolconfig IS NOT NULL
      FROM pg_catalog.pg_roles WHERE oid = runtime_oid) THEN
    RAISE EXCEPTION 'runtime must be NOLOGIN before ACL rollback';
  END IF;
  IF (SELECT NOT rolcanlogin OR rolsuper OR rolcreaterole OR rolcreatedb OR NOT rolinherit OR rolreplication OR rolbypassrls OR rolconfig IS NOT NULL
      FROM pg_catalog.pg_roles WHERE oid = runtime_login_oid) THEN
    RAISE EXCEPTION 'runtime login has unexpected attributes';
  END IF;
  IF (SELECT rolcanlogin OR rolsuper OR rolcreaterole OR rolcreatedb OR NOT rolinherit OR rolreplication OR rolbypassrls OR rolconfig IS NOT NULL
      FROM pg_catalog.pg_roles WHERE oid = migrator_oid) THEN
    RAISE EXCEPTION 'migrator group must remain NOLOGIN and unprivileged';
  END IF;
  IF (SELECT NOT rolcanlogin OR rolsuper OR rolcreaterole OR rolcreatedb OR rolinherit OR rolreplication OR rolbypassrls OR rolconfig IS NOT NULL
      FROM pg_catalog.pg_roles WHERE oid = migrator_login_oid) THEN
    RAISE EXCEPTION 'migrator login has unexpected attributes';
  END IF;
  SELECT count(*), count(DISTINCT m.member), count(DISTINCT m.roleid),
         count(DISTINCT m.grantor)
    INTO creator_membership_count, creator_member_count,
         creator_role_count, creator_grantor_count
  FROM pg_catalog.pg_auth_members AS m
  JOIN pg_catalog.pg_roles AS granted ON granted.oid = m.roleid
  JOIN pg_catalog.pg_roles AS member ON member.oid = m.member
  JOIN pg_catalog.pg_roles AS grantor ON grantor.oid = m.grantor
  WHERE granted.rolname IN (
          'scrolith_kyc_acceptance_runtime',
          'scrolith_kyc_acceptance_runtime_login',
          'scrolith_kyc_acceptance_migrator',
          'scrolith_kyc_acceptance_migrator_login'
        )
    AND member.rolname NOT IN (
          'scrolith_kyc_acceptance_runtime',
          'scrolith_kyc_acceptance_runtime_login',
          'scrolith_kyc_acceptance_migrator',
          'scrolith_kyc_acceptance_migrator_login'
        )
    AND member.rolcreaterole AND NOT member.rolsuper
    AND pg_catalog.pg_has_role(member.oid, 'azure_pg_admin', 'MEMBER')
    AND grantor.rolsuper
    AND m.admin_option AND NOT m.inherit_option AND NOT m.set_option;

  IF creator_membership_count <> 4
     OR creator_member_count <> 1
     OR creator_role_count <> 4
     OR creator_grantor_count <> 1
     OR EXISTS (
       SELECT 1
       FROM pg_catalog.pg_auth_members AS m
       JOIN pg_catalog.pg_roles AS granted ON granted.oid = m.roleid
       JOIN pg_catalog.pg_roles AS member ON member.oid = m.member
       JOIN pg_catalog.pg_roles AS grantor ON grantor.oid = m.grantor
       WHERE (m.member IN (runtime_oid, runtime_login_oid, migrator_oid, migrator_login_oid)
          OR m.roleid IN (runtime_oid, runtime_login_oid, migrator_oid, migrator_login_oid))
         AND NOT (
           (m.roleid = runtime_oid AND m.member = runtime_login_oid
             AND m.inherit_option AND NOT m.set_option AND NOT m.admin_option)
           OR (m.roleid = migrator_oid AND m.member = migrator_login_oid
             AND NOT m.inherit_option AND m.set_option AND NOT m.admin_option)
           OR (granted.rolname IN (
                 'scrolith_kyc_acceptance_runtime',
                 'scrolith_kyc_acceptance_runtime_login',
                 'scrolith_kyc_acceptance_migrator',
                 'scrolith_kyc_acceptance_migrator_login'
               )
             AND member.rolname NOT IN (
                 'scrolith_kyc_acceptance_runtime',
                 'scrolith_kyc_acceptance_runtime_login',
                 'scrolith_kyc_acceptance_migrator',
                 'scrolith_kyc_acceptance_migrator_login'
               )
             AND member.rolcreaterole AND NOT member.rolsuper
             AND pg_catalog.pg_has_role(member.oid, 'azure_pg_admin', 'MEMBER')
             AND grantor.rolsuper
             AND m.admin_option AND NOT m.inherit_option AND NOT m.set_option)
         )
     )
     OR (SELECT count(*) FROM pg_catalog.pg_auth_members AS m
         WHERE (m.roleid = runtime_oid AND m.member = runtime_login_oid)
            OR (m.roleid = migrator_oid AND m.member = migrator_login_oid)) <> 2 THEN
    RAISE EXCEPTION 'candidate role memberships differ from the reviewed login/group and Azure creator model';
  END IF;
  IF pg_catalog.to_regclass('public._prisma_migrations') IS NULL
     OR (SELECT count(*) FROM public."_prisma_migrations") <> 143
     OR EXISTS (
       SELECT 1 FROM public."_prisma_migrations"
       WHERE finished_at IS NULL OR rolled_back_at IS NOT NULL
     ) THEN
    RAISE EXCEPTION 'candidate migration ledger differs from reviewed state';
  END IF;
END
$guard$;

REVOKE SELECT ON TABLE
  public."User", public."StaffUser", public."StaffRole", public."AuthSession",
  public."AuthAuditLog", public."KYCSubmission", public."KYCDocument",
  public."KYCConsent", public."KYCAuditEvent", public."AppSetting",
  public."files", public."FileUsage"
FROM scrolith_kyc_acceptance_runtime;
REVOKE SELECT ("expiresAt") ON TABLE public."OAuthExchangeCode"
FROM scrolith_kyc_acceptance_runtime;
REVOKE DELETE ON TABLE public."OAuthExchangeCode", public."AuthSession", public."FileUsage"
FROM scrolith_kyc_acceptance_runtime;

REVOKE INSERT (
  "id", "email", "name", "passwordHash", "role", "isActive", "kycStatus",
  "followOnboardingRequired", "followOnboardingCompletedAt", "updatedAt"
) ON TABLE public."User" FROM scrolith_kyc_acceptance_runtime;
REVOKE UPDATE ("lastLoginAt", "kycStatus", "isVerified", "avatar", "profilePhotoFileId", "updatedAt")
ON TABLE public."User" FROM scrolith_kyc_acceptance_runtime;
REVOKE INSERT ("id", "userId", "tokenIdHash", "expiresAt")
ON TABLE public."AuthSession" FROM scrolith_kyc_acceptance_runtime;
REVOKE UPDATE ("revokedAt", "revokeReason")
ON TABLE public."AuthSession" FROM scrolith_kyc_acceptance_runtime;
REVOKE INSERT ("id", "userId", "email", "event", "ip", "userAgent", "meta")
ON TABLE public."AuthAuditLog" FROM scrolith_kyc_acceptance_runtime;
REVOKE INSERT ("id", "userId", "status", "personalInfo", "consentPolicyVersion", "consentAcceptedAt", "resubmissionCount", "updatedAt")
ON TABLE public."KYCSubmission" FROM scrolith_kyc_acceptance_runtime;
REVOKE UPDATE ("personalInfo", "status", "rejectionReason", "decisionReasonCode", "consentPolicyVersion", "consentAcceptedAt", "resubmissionCount", "updatedAt")
ON TABLE public."KYCSubmission" FROM scrolith_kyc_acceptance_runtime;
REVOKE INSERT ("id", "userId", "submissionId", "policyVersion", "purpose", "acceptedAt", "sourceSurface")
ON TABLE public."KYCConsent" FROM scrolith_kyc_acceptance_runtime;
REVOKE INSERT ("id", "submissionId", "documentId", "actorType", "actorId", "actorUserId", "action", "reasonCode", "priorState", "resultingState", "correlationId", "serviceIdentity", "metadata")
ON TABLE public."KYCAuditEvent" FROM scrolith_kyc_acceptance_runtime;
REVOKE INSERT (
  "id", "submissionId", "userId", "type", "fileId", "fileUrl", "status",
  "rejectionReason", "purpose", "storageClass", "objectKey", "quarantineObjectKey",
  "quarantineStatus", "scanStatus", "scanEngine", "scanDefinitionVersion", "scannedAt",
  "normalizedAt", "sha256", "contentType", "sizeBytes", "originalFilenameSanitized",
  "metadataStripped", "visibility", "promotedAt", "width", "height", "updatedAt"
) ON TABLE public."KYCDocument" FROM scrolith_kyc_acceptance_runtime;
REVOKE UPDATE (
  "submissionId", "type", "fileUrl", "status", "rejectionReason", "purpose", "storageClass",
  "objectKey", "quarantineObjectKey", "quarantineStatus", "scanStatus", "scanEngine",
  "scanDefinitionVersion", "scannedAt", "normalizedAt", "sha256", "contentType", "sizeBytes",
  "originalFilenameSanitized", "metadataStripped", "visibility", "promotedAt", "width", "height", "updatedAt"
) ON TABLE public."KYCDocument" FROM scrolith_kyc_acceptance_runtime;
REVOKE INSERT (
  "id", "owner_id", "ownerRole", "filename", "original_name", "mime_type", "size", "url",
  "storage_key", "storage_provider", "thumbnail_url", "width", "height", "duration", "visibility", "created_at"
) ON TABLE public."files" FROM scrolith_kyc_acceptance_runtime;
REVOKE UPDATE ("visibility") ON TABLE public."files" FROM scrolith_kyc_acceptance_runtime;
REVOKE INSERT ("id", "fileId", "usageType", "usageId", "label")
ON TABLE public."FileUsage" FROM scrolith_kyc_acceptance_runtime;

COMMIT;
