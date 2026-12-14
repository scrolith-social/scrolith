const guardClasses = new Map([
  ['candidate ledger grant requires the dedicated migrator login', 'grant_login_identity'],
  ['candidate ledger grant requires the named PostgreSQL 17 database', 'grant_database_or_server_version'],
  ['candidate ledger grant requires the migrator login with its group active', 'grant_migrator_group_not_active'],
  ['candidate ledger grant requires TLS', 'grant_tls_required'],
  ['candidate migration ledger or reviewed roles are missing', 'grant_required_object_missing'],
  ['candidate migration ledger is not owned by the migrator group', 'grant_ledger_owner_mismatch'],
  ['candidate migration ledger is empty', 'grant_empty_ledger'],
  ['candidate migration ledger contains an invalid null migration name', 'grant_invalid_ledger_row'],
  ['candidate inspector roles must remain disabled and unprivileged before ledger grant', 'grant_inspector_role_attributes'],
  ['candidate inspector membership differs from the reviewed login/group model', 'grant_inspector_membership'],
  ['candidate inspector has unexpected relation privileges before the ledger grant', 'grant_inspector_privilege_drift'],
  ['PUBLIC can read migration ledger columns; resolve ACL before adding inspector access', 'grant_public_column_access'],
  ['PUBLIC can read the migration ledger; resolve ACL before adding inspector access', 'grant_public_relation_access'],
  ['candidate inspector ledger ACL does not match the three-column SELECT allowlist', 'grant_ledger_allowlist_mismatch'],
  ['candidate ledger rollback requires the dedicated migrator login', 'rollback_login_identity'],
  ['candidate ledger rollback requires the named PostgreSQL 17 database and migrator group', 'rollback_database_version_or_role'],
  ['candidate ledger rollback requires TLS', 'rollback_tls_required'],
  ['candidate migration ledger or inspector role is missing', 'rollback_required_object_missing'],
  ['candidate inspector ledger ACL is partial or unexpected; no rollback was applied', 'rollback_acl_state_rejected'],
  ['candidate inspector ledger SELECT remains after rollback', 'rollback_postcondition_failed'],
  ['candidate inspector group has unexpected role attributes', 'enable_group_role_attributes'],
  ['candidate inspector login has unexpected attributes or connection limit', 'enable_login_role_attributes']
]);

/** Return a fixed, allowlisted class for a known P0001 guard; never return DB text. */
export function classifyCandidateInspectorGuard(stderr) {
  const match = String(stderr ?? '').match(/(?:^|\r?\n)(?:psql:[^\r\n]*:\d+:\s*)?ERROR:\s+P0001:\s+([^\r\n]+)/i);
  if (!match) return null;
  return guardClasses.get(match[1].trim()) ?? null;
}

/** Parse only fixed-shape database/role identity tokens from a diagnostic query. */
export function parseCandidateInspectorIdentityContext(output, fieldCount) {
  if (!Number.isInteger(fieldCount) || fieldCount < 1 || fieldCount > 8) return null;
  const fields = String(output ?? '').trim().split('|');
  if (fields.length !== fieldCount) return null;
  if (fields.some((field) => !/^[A-Za-z0-9_][A-Za-z0-9_.-]{0,62}$/.test(field))) return null;
  return fields;
}
