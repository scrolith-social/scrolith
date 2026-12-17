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
  assert.match(workflow, /CERT_BASE_URL: http:\/\/127\.0\.0\.1:3000/);
  assert.match(workflow, /env -i PATH="\$PATH" HOME="\$HOME" CI=true VITE_BACKEND_URL=http:\/\/127\.0\.0\.1:5000 VITE_API_URL=http:\/\/127\.0\.0\.1:5000\/api VITE_SCROLITH_ENV=ci npx vite --host 127\.0\.0\.1 --strictPort/);
  assert.doesNotMatch(workflow, /env -i[^\n]*(?:GITHUB_TOKEN|ACTIONS_RUNTIME_TOKEN|AZURE_CLIENT_ID|DATABASE_URL|JWT_SECRET)/);
  assert.doesNotMatch(workflow, /127\.0\.0\.1:5173/);
  assert.match(workflow, /127\.0\.0\.1:3310:3310/);
  assert.match(workflow, /AZURE_STORAGE_CONNECTION_STRING: UseDevelopmentStorage=true/);
  assert.doesNotMatch(workflow, /id-token:\s*write|azure\/login|\$\{\{\s*secrets\./);
});

test('acceptance retains only a redacted summary artifact on success and failure', async () => {
  const workflow = await readFile(new URL('../../.github/workflows/kyc-isolated-browser-acceptance.yml', import.meta.url), 'utf8');
  const harness = await readFile(new URL('./kyc-browser-acceptance.mjs', import.meta.url), 'utf8');
  assert.match(workflow, /name: Upload synthetic acceptance summary[\s\S]*?if: always\(\)[\s\S]*?path: \$\{\{ runner\.temp \}\}\/kyc-acceptance-summary\.json/);
  assert.match(workflow, /export KYC_ACCEPTANCE_EVIDENCE="\$RUNNER_TEMP\/kyc-acceptance-summary\.json"[\s\S]*?node geezle-backend\/scripts\/kyc-browser-log-summary\.mjs "\$logfile"/);
  assert.match(workflow, /"failureCategory":"scanner-not-ready"/);
  assert.match(harness, /KYC_ACCEPTANCE_CHECK=/);
  assert.match(harness, /KYC_ACCEPTANCE_FAILURE=/);
  assert.match(harness, /KYC_ACCEPTANCE_FAILURE_STAGE=/);
  assert.match(harness, /failureStage: currentStage/);
  assert.match(harness, /classifyAcceptanceFailure\(error\)/);
  assert.match(harness, /completeFollowOnboarding = async \(\) =>/);
  assert.match(harness, /waitForAuthenticatedRouteState = async \(prefix\) =>/);
  assert.match(harness, /data-auth-state/);
  assert.match(harness, /signup_session_authenticated/);
  assert.match(harness, /getByTestId\('language-multi-select'\)/);
  assert.match(harness, /getByRole\('button', \{ name: \/\^Follow \/ \}\)/);
  assert.match(harness, /getByRole\('button', \{ name: 'Continue to feed' \}\)/);
  assert.match(harness, /context\.storageState\(\{ path: statePath \}\)/);
  assert.match(harness, /data-follow-onboarding-required/);
  assert.match(harness, /summarizeBrowserContext\(/);
  assert.match(harness, /classifySafeBrowserError\(error\)/);
  assert.doesNotMatch(harness, /AuthService\.completeFollowOnboarding|fetch\([^\n]*follow-onboarding\/complete/);
  assert.match(harness, /localStorage\.getItem\('token'\).*localStorage\.getItem\('accessToken'\)/);
  assert.match(harness, /second_account_cannot_see_first_document/);
  assert.doesNotMatch(harness, /console\.(?:log|error)\([^\n]*error\.(?:message|stack)/);
  assert.doesNotMatch(workflow, /upload-artifact[\s\S]{0,400}kyc-(?:api|web)-private\.log/);
});
