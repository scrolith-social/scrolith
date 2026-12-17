import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const script = fileURLToPath(new URL('./kyc-browser-acceptance.mjs', import.meta.url));
const baseline = {
  CI: 'true', KYC_ACCEPTANCE_DISPOSABLE: 'true',
  CERT_BASE_URL: 'http://127.0.0.1:3000', CERT_API_BASE: 'http://127.0.0.1:5000/api',
  DATABASE_URL: 'postgresql://scrolith_test:ci-only@127.0.0.1:5432/scrolith_test',
  AZURE_STORAGE_CONNECTION_STRING: 'UseDevelopmentStorage=true',
  CLAMAV_MODE: 'tcp', CLAMAV_HOST: '127.0.0.1', KYC_CLAMAV_FAIL_OPEN: 'false'
};

for (const [name, override] of [
  ['non-CI', { CI: 'false' }],
  ['missing disposable flag', { KYC_ACCEPTANCE_DISPOSABLE: '' }],
  ['public app', { CERT_BASE_URL: 'https://example.invalid' }],
  ['public API', { CERT_API_BASE: 'https://example.invalid/api' }],
  ['remote database', { DATABASE_URL: 'postgresql://scrolith_test:x@db.invalid:5432/scrolith_test?x=@127.0.0.1:5432/scrolith_test' }],
  ['wrong database', { DATABASE_URL: 'postgresql://scrolith_test:x@127.0.0.1:5432/scrolith' }],
  ['remote storage', { AZURE_STORAGE_CONNECTION_STRING: 'synthetic-secret' }],
  ['remote scanner', { CLAMAV_HOST: 'scanner.invalid' }],
  ['scanner fail open', { KYC_CLAMAV_FAIL_OPEN: 'true' }]
]) {
  test('rejects ' + name + ' before loading application dependencies', () => {
    const r = spawnSync(process.execPath, [script], { env: { ...baseline, ...override }, encoding: 'utf8' });
    assert.notEqual(r.status, 0);
    assert.equal(r.stderr, 'KYC_ACCEPTANCE_FAILURE=refused_environment\nKYC_ACCEPTANCE_FAILURE_STAGE=configuration\n');
    assert.doesNotMatch(r.stderr, /synthetic-secret|db.invalid|scanner.invalid/);
  });
}
