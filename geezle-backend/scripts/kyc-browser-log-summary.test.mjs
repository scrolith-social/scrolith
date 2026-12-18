import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { classifyAcceptanceFailure, classifyKycApiDiagnostic, classifySafeBrowserError, classifyStartup, summarizeBrowserContext, summarizeKycHttpResponse } from './kyc-browser-log-summary.mjs';

for (const [text, label] of [
  ['Error: Cannot find module fake-secret', 'missing-module'],
  ['Failed to resolve import /synthetic/private/path', 'missing-module'],
  ['failed to load config from /private/runner/vite.config.ts', 'vite-config'],
  ['failed to load config from /private/runner/vite.config.ts\nReferenceError: __dirname is not defined in ES module scope', 'vite-config-esm-context'],
  ['failed to load config from /private/runner/vite.config.ts\nSyntaxError: Unexpected token at /private/file', 'vite-config-syntax'],
  ['failed to load config from /private/runner/vite.config.ts\nplugin package could not be resolved at /private/path', 'vite-config-plugin'],
  ['failed to load config from /private/runner/vite.config.ts\nfailed to load PostCSS config /private/path', 'vite-config-postcss'],
  ['Refusing to build with credential-like environment variables: PRIVATE_KEY', 'private-browser-env-refused'],
  ['P1001: synthetic-secret-value', 'database-connection'],
  ['redis connection refused synthetic-token', 'redis-connection'],
  ['server EADDRINUSE /private/path', 'port-conflict'],
  ['opaque synthetic-secret-value', 'unclassified']
]) test('classifies safe category ' + label, () => {
  const result = classifyStartup(text);
  assert.equal(result, label);
  assert.doesNotMatch(result, /secret|token|path/);
});

test('CLI emits only a fixed category for an unreadable path', () => {
  const script = fileURLToPath(new URL('./kyc-browser-log-summary.mjs', import.meta.url));
  const r = spawnSync(process.execPath, [script, '/synthetic-secret-value/private'], { encoding: 'utf8' });
  assert.equal(r.status, 0);
  assert.equal(r.stdout, 'startup_failure_category=empty-log\n');
  assert.equal(r.stderr, '');
});

test('classifies empty startup output without exposing the path', () => {
  assert.equal(classifyStartup(''), 'empty-log');
});

test('startup diagnostic emits an allowlisted failure summary to the runner temp directory', async () => {
  const { mkdtemp, readFile, rm, writeFile } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const directory = await mkdtemp(join(tmpdir(), 'kyc-summary-'));
  try {
    const log = join(directory, 'private.log');
    const evidence = join(directory, 'kyc-acceptance-summary.json');
    await writeFile(log, 'failed to load config from /private/path\nUnknown private text: token=secret', 'utf8');
    const script = fileURLToPath(new URL('./kyc-browser-log-summary.mjs', import.meta.url));
    const r = spawnSync(process.execPath, [script, log], {
      encoding: 'utf8',
      env: { ...process.env, RUNNER_TEMP: directory, KYC_ACCEPTANCE_EVIDENCE: evidence }
    });
    assert.equal(r.status, 0, `summary subprocess stderr=${r.stderr}; stdout=${r.stdout}`);
    assert.equal(r.stdout, 'startup_failure_category=vite-config\n');
    assert.equal(r.stderr, '');
    const summary = await readFile(evidence, 'utf8');
    assert.match(summary, /"failureCategory": "startup:vite-config"/);
    assert.doesNotMatch(summary, /private|secret|token|Unknown/);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test('acceptance failures expose only allowlisted check names, categories, and stages', async () => {
  const { classifyAcceptanceFailure, isKnownAcceptanceCheck, isKnownAcceptanceStage } = await import('./kyc-browser-log-summary.mjs');
  const expected = Object.assign(new Error('clean_upload_accepted'), { name: 'AssertionError' });
  assert.equal(classifyAcceptanceFailure(expected), 'check_failed:clean_upload_accepted');
  assert.equal(isKnownAcceptanceCheck('clean_upload_accepted'), true);
  assert.equal(isKnownAcceptanceCheck('follow_onboarding_completed'), true);
  assert.equal(isKnownAcceptanceCheck('signup_session_authenticated'), true);
  assert.equal(isKnownAcceptanceCheck('scanner_eicar_signature_detected'), true);
  assert.equal(isKnownAcceptanceCheck('supported_eicar_png_valid'), true);
  assert.equal(isKnownAcceptanceCheck('supported_eicar_pdf_valid'), true);
  assert.equal(isKnownAcceptanceCheck('infected_audit_events_persisted'), true);
  assert.equal(isKnownAcceptanceCheck('infected_no_document_or_submission'), true);
  assert.equal(isKnownAcceptanceCheck('infected_no_blob_retained'), true);
  assert.equal(isKnownAcceptanceCheck('password=secret'), false);
  assert.equal(isKnownAcceptanceStage('initial-form-start'), true);
  assert.equal(isKnownAcceptanceStage('initial-follow-onboarding-language'), true);
  assert.equal(isKnownAcceptanceStage('initial-form-auth-state'), true);
  assert.equal(isKnownAcceptanceStage('reloaded-form-follow-onboarding-required'), true);
  assert.equal(isKnownAcceptanceStage('scanner-eicar-signature-preflight'), true);
  assert.equal(isKnownAcceptanceStage('verify-infected-audit'), true);
  assert.equal(isKnownAcceptanceStage('verify-infected-persistence'), true);
  assert.equal(isKnownAcceptanceStage('token=secret'), false);
  const unsafe = Object.assign(new Error('token=secret /private/path'), { name: 'AssertionError' });
  assert.equal(classifyAcceptanceFailure(unsafe), 'unclassified');
  assert.equal(classifyAcceptanceFailure(Object.assign(new Error('raw url'), { name: 'TimeoutError' })), 'browser_timeout');
  assert.equal(classifyAcceptanceFailure(Object.assign(new Error('secret'), { code: 'ECONNREFUSED' })), 'runtime_ECONNREFUSED');
  assert.equal(classifyAcceptanceFailure(new Error('Refusing a non-disposable KYC acceptance environment')), 'refused_environment');
  assert.equal(classifyAcceptanceFailure(Object.assign(new Error('initial-form-auth-redirect'), { name: 'KycAcceptanceStateError' })), 'browser_state:initial-form-auth-redirect');
  assert.equal(classifyAcceptanceFailure(Object.assign(new Error('reloaded-form-follow-onboarding-required'), { name: 'KycAcceptanceStateError' })), 'browser_state:reloaded-form-follow-onboarding-required');
  assert.equal(classifyAcceptanceFailure(Object.assign(new Error('token=secret'), { name: 'KycAcceptanceStateError' })), 'unclassified');
});

test('browser failure context keeps only fixed route and state categories', () => {
  assert.deepEqual(summarizeBrowserContext('/auth/follow-onboarding', 'authenticated', 'true', false, false), {
    route: 'follow-onboarding', authState: 'authenticated', followOnboardingRequired: 'true',
    kycStatusMounted: false, kycHeadingMounted: false, retryActionVisible: false
  });
  const unsafe = summarizeBrowserContext('/private/user/123?token=secret', 'token=secret', '/private', true, true);
  assert.deepEqual(unsafe, {
    route: 'other', authState: 'unknown', followOnboardingRequired: 'unknown',
    kycStatusMounted: true, kycHeadingMounted: false, retryActionVisible: true
  });
  assert.doesNotMatch(JSON.stringify(unsafe), /secret|token|private|123/);
});

test('navigation diagnostics classify only known errors and never return message contents', () => {
  for (const [message, category] of [
    ['page.goto: net::ERR_CONNECTION_REFUSED at http://127.0.0.1:3000/?token=secret', 'navigation-connection-refused'],
    ['page.goto: net::ERR_CONNECTION_RESET at http://127.0.0.1:3000', 'navigation-connection-reset'],
    ['page.goto: net::ERR_ABORTED; private value', 'navigation-aborted'],
    ['page.goto: net::ERR_NAME_NOT_RESOLVED', 'navigation-name-resolution'],
    ['Target page, context or browser has been closed', 'browser-target-closed'],
    ['opaque credential-bearing message', 'unclassified-browser-error']
  ]) {
    const result = classifySafeBrowserError(new Error(message));
    assert.equal(result, category);
    assert.doesNotMatch(result, /secret|token|private|credential/);
  }
  assert.equal(classifySafeBrowserError(Object.assign(new Error('Timeout 45000ms exceeded'), { name: 'TimeoutError' })), 'browser-timeout');
});

test('KYC HTTP evidence retains status and only allowlisted response codes', () => {
  assert.deepEqual(summarizeKycHttpResponse(201, undefined), { httpStatus: 201, responseCode: null });
  assert.deepEqual(summarizeKycHttpResponse(503, 'SCANNER_UNAVAILABLE'), { httpStatus: 503, responseCode: 'SCANNER_UNAVAILABLE' });
  assert.deepEqual(summarizeKycHttpResponse(400, 'UNSUPPORTED_TYPE'), { httpStatus: 400, responseCode: 'UNSUPPORTED_TYPE' });
  const unsafe = summarizeKycHttpResponse(500, 'password=secret');
  assert.deepEqual(unsafe, { httpStatus: 500, responseCode: 'other' });
  assert.doesNotMatch(JSON.stringify(unsafe), /secret|password/);
  assert.deepEqual(summarizeKycHttpResponse(999, null), { httpStatus: null, responseCode: null });
  assert.equal(classifyAcceptanceFailure(Object.assign(new Error('clean_upload_accepted'), { name: 'KycAcceptanceCheckError' })), 'check_failed:clean_upload_accepted');
});

test('private KYC API log parser emits only fixed error categories', () => {
  assert.equal(classifyKycApiDiagnostic('[kyc] Failed to upload KYC document P1001'), 'database-connection-failure');
  assert.equal(classifyKycApiDiagnostic('[kyc] Failed to upload KYC document P2002'), 'database-unique-constraint');
  assert.equal(classifyKycApiDiagnostic('[kyc] Failed to upload KYC document P2010'), 'database-raw-query-failure');
  assert.equal(classifyKycApiDiagnostic('[kyc] Failed to upload KYC document P2022'), 'database-column-missing');
  assert.equal(classifyKycApiDiagnostic('[kyc] Failed to upload KYC document P2034'), 'database-transaction-conflict');
  assert.equal(classifyKycApiDiagnostic('[kyc] Failed to upload KYC document PrismaClientInitializationError'), 'database-initialization-failure');
  assert.equal(classifyKycApiDiagnostic('[kyc] Failed to upload KYC document PrismaClientUnknownRequestError'), 'database-request-failure');
  assert.equal(classifyKycApiDiagnostic('[kyc] Failed to upload KYC document UPLOAD_RESERVATION_FAILED'), 'upload-processing-error');
  assert.equal(classifyKycApiDiagnostic('[kyc] Failed to upload KYC document UPLOAD_IN_PROGRESS'), 'upload-state-conflict');
  assert.equal(classifyKycApiDiagnostic('[kyc] Failed to upload KYC document ERR_INVALID_ARG_TYPE'), 'runtime-error');
  assert.equal(classifyKycApiDiagnostic('[kyc] Failed to upload KYC document error'), 'application-error');
  assert.equal(classifyKycApiDiagnostic('[kyc] Failed to upload KYC document KYC_STORAGE_TIMEOUT'), 'storage-timeout');
  assert.equal(classifyKycApiDiagnostic('[kyc] Failed to upload KYC document SCANNER_UNAVAILABLE'), 'scanner-unavailable');
  const malicious = classifyKycApiDiagnostic('[kyc] Failed to upload KYC document password=secret\nother private value');
  assert.equal(malicious, 'unclassified-backend-error');
  assert.doesNotMatch(malicious, /secret|password|private/);
  assert.equal(classifyKycApiDiagnostic('unrelated error secret'), null);
});
