import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';

test('acceptance uses guarded loopback services and a real test server without an auth bypass', async () => {
  const workflow = await readFile(new URL('../../.github/workflows/kyc-isolated-browser-acceptance.yml', import.meta.url), 'utf8');
  assert.match(workflow, /TEST_DB_KIND: local-disposable/);
  assert.match(workflow, /SCROLITH_TEST_SERVER_LISTEN: 'true'/);
  assert.match(workflow, /ALLOW_DEV_AUTH_BYPASS: 'false'/);
  assert.match(workflow, /KYC_CLAMAV_FAIL_OPEN: 'false'/);
  assert.match(workflow, /CLAMAV_MODE: tcp/);
  assert.match(workflow, /127\.0\.0\.1:3310:3310/);
  assert.match(workflow, /AZURE_STORAGE_CONNECTION_STRING: UseDevelopmentStorage=true/);
  assert.doesNotMatch(workflow, /id-token:\s*write|azure\/login|\$\{\{\s*secrets\./);
});
