import assert from 'node:assert/strict';
import test from 'node:test';
import { summarizeStartupLog } from './kyc-candidate-inspector-startup-diagnostic.mjs';

test('startup diagnostic emits only allowlisted categories and never echoes log content', () => {
  const privateMarker = 'PRIVATE_CERT_PATH_AND_SYNTHETIC_CREDENTIAL_MARKER';
  const raw = [
    `2026-12-12 LOG: could not load server certificate file "/tmp/${privateMarker}"`,
    `2026-12-12 FATAL: private key file has group or world access: ${privateMarker}`,
    '2026-12-12 LOG: database system is ready to accept connections',
    `2026-12-12 WARNING: unclassified ${privateMarker}`
  ].join('\n');

  const result = summarizeStartupLog(raw);
  assert.deepEqual(result, {
    source: 'postgres-container-startup',
    diagnosticLineCount: 4,
    categories: ['postgres_other_diagnostic', 'postgres_ready', 'tls_certificate_load', 'tls_private_key_permissions']
  });
  assert.equal(JSON.stringify(result).includes(privateMarker), false);
  assert.equal(JSON.stringify(result).includes('/tmp/'), false);
});

test('startup diagnostic returns an empty category set for logs without diagnostic records', () => {
  assert.deepEqual(summarizeStartupLog('ordinary startup progress\n'), {
    source: 'postgres-container-startup',
    diagnosticLineCount: 0,
    categories: []
  });
});
