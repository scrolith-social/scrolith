import assert from 'node:assert/strict';
import test from 'node:test';
import {
  classifyCandidateInspectorGuard,
  parseCandidateInspectorIdentityContext
} from './kyc-candidate-inspector-guard-diagnostic.mjs';

test('known candidate inspector guard errors reduce to stable safe categories', () => {
  assert.equal(
    classifyCandidateInspectorGuard('ERROR:  P0001: candidate ledger grant requires the named PostgreSQL 17 database\nCONTEXT: PL/pgSQL function inline_code_block line 12 at RAISE'),
    'grant_database_or_server_version'
  );
  assert.equal(
    classifyCandidateInspectorGuard('ERROR: P0001: candidate inspector has unexpected relation privileges before the ledger grant'),
    'grant_inspector_privilege_drift'
  );
  assert.equal(
    classifyCandidateInspectorGuard('psql:grant-ledger.sql:23: ERROR:  P0001: candidate inspector has unexpected relation privileges before the ledger grant'),
    'grant_inspector_privilege_drift'
  );
  assert.equal(
    classifyCandidateInspectorGuard('ERROR: P0001: candidate inspector ledger ACL is partial or unexpected; no rollback was applied'),
    'rollback_acl_state_rejected'
  );
  assert.equal(
    classifyCandidateInspectorGuard('ERROR: P0001: candidate inspector group has unexpected role attributes'),
    'enable_group_role_attributes'
  );
  assert.equal(
    classifyCandidateInspectorGuard('psql:enable-login.sql:51: ERROR:  P0001: candidate inspector login has unexpected attributes or connection limit'),
    'enable_login_role_attributes'
  );
});

test('unknown and non-guard diagnostics never escape as raw database text', () => {
  const marker = 'SYNTHETIC_DIAGNOSTIC_MUST_NOT_BE_RETAINED';
  assert.equal(classifyCandidateInspectorGuard(`ERROR: P0001: ${marker}`), null);
  assert.equal(classifyCandidateInspectorGuard(`FATAL: password ${marker} rejected`), null);
  assert.equal(JSON.stringify(classifyCandidateInspectorGuard(`ERROR: P0001: ${marker}`)).includes(marker), false);
});

test('identity diagnostics retain only bounded database, version, and role tokens', () => {
  assert.deepEqual(
    parseCandidateInspectorIdentityContext('scrolith_kyc_acceptance_test|170012|scrolith_kyc_acceptance_migrator_login|scrolith_kyc_acceptance_migrator_login', 4),
    ['scrolith_kyc_acceptance_test', '170012', 'scrolith_kyc_acceptance_migrator_login', 'scrolith_kyc_acceptance_migrator_login']
  );
  const marker = 'PRIVATE CONTEXT VALUE MUST NOT ESCAPE';
  assert.equal(parseCandidateInspectorIdentityContext(`scrolith_kyc_acceptance_test|170012|${marker}|role`, 4), null);
  assert.equal(parseCandidateInspectorIdentityContext(`scrolith_kyc_acceptance_test|170012|role`, 4), null);
});
