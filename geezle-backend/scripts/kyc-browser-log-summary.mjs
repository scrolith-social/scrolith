import { readFile, writeFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { basename, dirname, resolve } from 'node:path';

export function classifyStartup(log) {
  const categories = [
    ['missing-module', /ERR_MODULE_NOT_FOUND|MODULE_NOT_FOUND|Cannot find (?:module|package)|Failed to resolve import|Could not resolve/i],
    ['private-browser-env-refused', /Refusing to (?:build|start) with credential-like environment variables/i],
    ['vite-config-esm-context', /__dirname is not defined|require is not defined in ES module scope|Cannot use require.{0,80}outside a module/i],
    ['vite-config-syntax', /SyntaxError|Unexpected token|Parse error/i],
    ['vite-config-plugin', /(?:failed to resolve|could not resolve).{0,100}plugin|plugin.{0,100}(?:not found|could not be resolved)/i],
    ['vite-config-postcss', /(?:failed to load|cannot find|not found).{0,100}postcss|postcss.{0,100}(?:failed|not found|cannot find)/i],
    ['vite-config', /failed to load config from|error when starting (?:the )?dev server|invalid vite config/i],
    ['missing-configuration', /missing (required )?(environment|config|variable)|required environment variable|environment variable .{0,80} (missing|required)/i],
    ['database-connection', /P1001|P1000|P1017|database.*(unavailable|connection|refused|authentication|failed)|ECONNREFUSED.{0,80}5432/i],
    ['redis-connection', /redis.{0,100}(connection|unavailable|refused|failed)|ECONNREFUSED.{0,80}6379/i],
    ['storage-configuration', /AZURE_STORAGE.{0,100}(invalid|missing|required|unavailable)|blob.{0,80}(invalid|configuration|unavailable)/i],
    ['port-conflict', /EADDRINUSE/i],
    ['permission-denied', /EACCES|EPERM/i],
    ['process-out-of-memory', /heap out of memory|allocation failed|JavaScript heap out of memory/i],
    ['vite-runtime', /(?:vite|dev server).{0,100}(?:error|failed)|(?:error|failed).{0,100}(?:vite|dev server)/i]
  ];
  if (typeof log !== 'string') return 'unclassified';
  if (log.trim() === '') return 'empty-log';
  return categories.find(([, re]) => re.test(log))?.[0] ?? 'unclassified';
}

const acceptanceChecks = new Set([
  'clean_upload_accepted', 'response_private', 'document_row_persisted',
  'private_blob_persisted', 'session_and_document_restored_after_reload',
  'follow_onboarding_language_selected', 'follow_onboarding_required_target_followed',
  'follow_onboarding_completed', 'signup_session_authenticated',
  'scanner_eicar_signature_detected',
  'supported_eicar_png_valid',
  'supported_eicar_pdf_valid',
  'duplicate_retry_replayed', 'duplicate_not_retained_twice',
  'second_account_cannot_see_first_document', 'eicar_rejected',
  'infected_audit_events_persisted', 'infected_no_document_or_submission',
  'infected_no_blob_retained', 'infected_not_retained',
  'scanner_outage_rejected', 'outage_not_retained',
  'scanner_recovered', 'upload_after_recovery', 'unauthenticated_access_denied'
]);

const acceptanceStages = new Set([
  'configuration', 'load-storage-state', 'connect-database', 'create-synthetic-image',
  'count-existing-documents', 'list-existing-blobs', 'initial-form-route',
  'initial-form-start', 'initial-form-slot', 'select-clean-file', 'wait-clean-upload',
  'initial-form-auth-redirect', 'initial-form-login-form', 'initial-form-update-action',
  'initial-form-start-missing', 'initial-form-start-disabled',
  'initial-form-kyc-retry', 'initial-form-kyc-action-missing', 'initial-form-kyc-view-missing',
  'scanner-eicar-signature-preflight',
  'initial-follow-onboarding-language', 'initial-follow-onboarding-follow',
  'initial-follow-onboarding-continue', 'reloaded-form-follow-onboarding-required',
  'initial-form-auth-state', 'reloaded-form-auth-state',
  'reloaded-form-auth-redirect', 'reloaded-form-login-form', 'reloaded-form-update-action',
  'reloaded-form-start-missing', 'reloaded-form-start-disabled',
  'reloaded-form-kyc-retry', 'reloaded-form-kyc-action-missing', 'reloaded-form-kyc-view-missing',
  'select-retry-file', 'wait-retry-upload', 'select-eicar-file', 'wait-eicar-upload',
  'select-outage-file', 'wait-outage-upload', 'select-recovery-file', 'wait-recovery-upload',
  'wait-clean-saved-label', 'reload-kyc-page', 'reloaded-form-route',
  'reloaded-form-start', 'reloaded-form-slot', 'read-retry-key', 'replay-clean-file',
  'verify-no-duplicate', 'second-account-isolation', 'eicar-upload',
  'verify-infected-audit', 'verify-infected-persistence', 'scanner-stop',
  'scanner-outage-upload', 'scanner-restart', 'scanner-health', 'post-recovery-upload',
  'verify-unauthenticated-access', 'persist-acceptance-summary'
]);

export function isKnownAcceptanceCheck(name) {
  return typeof name === 'string' && acceptanceChecks.has(name);
}

export function isKnownAcceptanceStage(name) {
  return typeof name === 'string' && acceptanceStages.has(name);
}

export function summarizeBrowserContext(pathname, authState, followRequired, kycStatusMounted, retryActionVisible, kycHeadingMounted = false) {
  const route = pathname === '/auth/follow-onboarding' ? 'follow-onboarding'
    : pathname === '/auth/login' ? 'login'
      : pathname === '/auth/signup' ? 'signup'
        : pathname === '/freelancer/dashboard' ? 'freelancer-dashboard'
          : pathname === '/employer/dashboard' ? 'employer-dashboard'
            : pathname === '/' ? 'root' : 'other';
  const auth = new Set(['authenticated', 'anonymous', 'loading']).has(authState) ? authState : 'unknown';
  const onboarding = followRequired === 'true' || followRequired === 'false' ? followRequired : 'unknown';
  return {
    route,
    authState: auth,
    followOnboardingRequired: onboarding,
    kycStatusMounted: kycStatusMounted === true,
    kycHeadingMounted: kycHeadingMounted === true,
    retryActionVisible: retryActionVisible === true
  };
}

export function classifySafeBrowserError(error) {
  const message = typeof error?.message === 'string' ? error.message : '';
  if (error?.name === 'TimeoutError' || /Timeout \d+ms exceeded/i.test(message)) return 'browser-timeout';
  if (/net::ERR_CONNECTION_REFUSED/i.test(message)) return 'navigation-connection-refused';
  if (/net::ERR_CONNECTION_RESET/i.test(message)) return 'navigation-connection-reset';
  if (/net::ERR_ABORTED/i.test(message)) return 'navigation-aborted';
  if (/net::ERR_NAME_NOT_RESOLVED/i.test(message)) return 'navigation-name-resolution';
  if (/Target (?:page|context|browser).*closed|Target closed/i.test(message)) return 'browser-target-closed';
  return 'unclassified-browser-error';
}

export function summarizeKycHttpResponse(status, code) {
  const knownCodes = new Set([
    'FILE_REQUIRED', 'SCANNER_UNAVAILABLE', 'MALWARE_DETECTED',
    'KYC_STORAGE_UNAVAILABLE', 'KYC_STORAGE_TIMEOUT', 'KYC_STORAGE_FAILED',
    'KYC_STORAGE_CLEANUP_FAILED', 'UNSUPPORTED_FILE_TYPE', 'UNSUPPORTED_TYPE', 'FILE_TOO_LARGE',
    'INVALID_DOCUMENT_TYPE', 'RATE_LIMITED'
  ]);
  return {
    httpStatus: Number.isInteger(status) && status >= 100 && status <= 599 ? status : null,
    responseCode: typeof code === 'string' ? (knownCodes.has(code) ? code : 'other') : null
  };
}

export function classifyKycApiDiagnostic(log) {
  if (typeof log !== 'string' || !log) return null;
  const marker = '[kyc] Failed to upload KYC document ';
  const line = log.split(/\r?\n/).reverse().find((entry) => entry.includes(marker));
  if (!line) return null;
  const opaqueCode = line.slice(line.indexOf(marker) + marker.length).trim();
  const known = new Map([
    ['SCANNER_UNAVAILABLE', 'scanner-unavailable'],
    ['MALWARE_DETECTED', 'malware-detected'],
    ['KYC_STORAGE_UNAVAILABLE', 'storage-unavailable'],
    ['KYC_STORAGE_TIMEOUT', 'storage-timeout'],
    ['KYC_STORAGE_FAILED', 'storage-failure'],
    ['UPLOAD_PERSISTENCE_FAILED', 'storage-persistence-failure'],
    ['ECONNREFUSED', 'dependency-connection-failure'],
    ['ECONNRESET', 'dependency-connection-failure'],
    ['PrismaClientKnownRequestError', 'database-error'],
    ['PrismaClientValidationError', 'database-validation-error'],
    ['PrismaClientInitializationError', 'database-initialization-failure'],
    ['PrismaClientRustPanicError', 'database-engine-failure'],
    ['PrismaClientUnknownRequestError', 'database-request-failure'],
    ['P1000', 'database-connection-failure'], ['P1001', 'database-connection-failure'],
    ['P1002', 'database-connection-failure'], ['P1003', 'database-connection-failure'],
    ['P1008', 'database-timeout'], ['P1017', 'database-connection-failure'],
    ['P2024', 'database-pool-timeout'], ['P2028', 'database-transaction-error'],
    ['P2034', 'database-transaction-conflict'],
    ['P2002', 'database-unique-constraint'], ['P2003', 'database-foreign-key-constraint'],
    ['P2004', 'database-constraint-failure'], ['P2010', 'database-raw-query-failure'],
    ['P2014', 'database-required-relation'], ['P2021', 'database-table-missing'],
    ['P2022', 'database-column-missing'], ['P2025', 'database-record-missing'],
    ['TypeError', 'application-type-error'], ['ReferenceError', 'application-reference-error']
  ]);
  const exact = known.get(opaqueCode);
  if (exact) return exact;
  if (/^P\d{4}$/.test(opaqueCode)) return 'database-query-error';
  if (opaqueCode.startsWith('PrismaClient')) return 'database-client-error';
  if (/^KYC_STORAGE_CLEANUP_/.test(opaqueCode)) return 'storage-cleanup-failure';
  if (/^KYC_STORAGE_/.test(opaqueCode)) return 'storage-failure';
  if (/^SCANNER_/.test(opaqueCode)) return 'scanner-failure';
  if (/^UPLOAD_(?:IN_PROGRESS|STATE_CONFLICT|IDEMPOTENCY_CONFLICT|LEASE_EXPIRED)$/.test(opaqueCode)) return 'upload-state-conflict';
  if (/^UPLOAD_/.test(opaqueCode)) return 'upload-processing-error';
  if (/^E(?:CONN|PIPE|HOST|NET|AI_AGAIN|TIMEDOUT|RESET|REFUSED|UNREACH|ADDR)/.test(opaqueCode)) return 'dependency-connection-failure';
  if (/^ERR_/.test(opaqueCode)) return 'runtime-error';
  if (opaqueCode === 'KycValidationError') return 'validation-error';
  if (opaqueCode === 'Error' || opaqueCode === 'error') return 'application-error';
  return 'unclassified-backend-error';
}

export function classifyAcceptanceFailure(error) {
  if (error?.message === 'Refusing a non-disposable KYC acceptance environment') return 'refused_environment';
  if (error?.name === 'KycAcceptanceStateError' && acceptanceStages.has(error.message)) {
    return 'browser_state:' + error.message;
  }
  if (error?.name === 'AssertionError' && acceptanceChecks.has(error.message)) {
    return 'check_failed:' + error.message;
  }
  if (error?.name === 'KycAcceptanceCheckError' && acceptanceChecks.has(error.message)) {
    return 'check_failed:' + error.message;
  }
  if (error?.name === 'TimeoutError') return 'browser_timeout';
  const codes = new Set(['ECONNREFUSED', 'ECONNRESET', 'ETIMEDOUT', 'EACCES', 'EPERM', 'ENOSPC', 'ENOMEM', 'EAI_AGAIN', 'ENOENT']);
  if (typeof error?.code === 'string' && codes.has(error.code)) return 'runtime_' + error.code;
  return 'unclassified';
}

async function main(args) {
  if (args.length !== 1) throw new Error('invalid arguments');
  let log = '';
  try { log = await readFile(resolve(args[0]), 'utf8'); } catch { /* no raw path is emitted */ }
  const category = classifyStartup(log);
  const destination = process.env.KYC_ACCEPTANCE_EVIDENCE;
  const runnerTemp = process.env.RUNNER_TEMP;
  if (destination && runnerTemp && resolve(dirname(destination)) === resolve(runnerTemp) &&
      basename(destination) === 'kyc-acceptance-summary.json') {
    try {
      await writeFile(destination, JSON.stringify({ schemaVersion: 1, checks: [], failureCategory: 'startup:' + category }, null, 2));
    } catch {
      process.stderr.write('KYC_ACCEPTANCE_SUMMARY_WRITE=failed\n');
      process.exitCode = 1;
    }
  }
  process.stdout.write('startup_failure_category=' + category + '\n');
}
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main(process.argv.slice(2)).catch(() => { process.stderr.write('startup classification failed\n'); process.exitCode = 1; });
}
