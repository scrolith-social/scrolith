import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';
import { readFile, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { basename, dirname, resolve } from 'node:path';
import { EICAR_TEST_SIGNATURE, KYC_ACCEPTANCE_TEST_MARKER, makeEicarUploadPayload } from './kyc-browser-eicar-fixture.mjs';
import { classifyAcceptanceFailure, classifyKycApiDiagnostic, classifySafeBrowserError, isKnownAcceptanceCheck, isKnownAcceptanceStage, summarizeBrowserContext, summarizeKycHttpResponse } from './kyc-browser-log-summary.mjs';

const outcomes = [];
let failureReported = false;
let currentStage = 'configuration';
let failureContext = null;
const setStage = (stage) => {
  if (!isKnownAcceptanceStage(stage)) throw new Error('Unknown acceptance stage');
  currentStage = stage;
};
async function reportAcceptanceFailure(error) {
  if (failureReported) return;
  failureReported = true;
  const category = classifyAcceptanceFailure(error);
  const destination = process.env.KYC_ACCEPTANCE_EVIDENCE;
  const runnerTemp = process.env.RUNNER_TEMP;
  try {
    if (destination && runnerTemp && resolve(dirname(destination)) === resolve(runnerTemp) &&
        basename(destination) === 'kyc-acceptance-summary.json') {
      let apiFailureCategory = null;
      const apiLog = process.env.KYC_API_PRIVATE_LOG;
      if (apiLog && resolve(dirname(apiLog)) === resolve(runnerTemp) && basename(apiLog) === 'kyc-api-private.log') {
        apiFailureCategory = classifyKycApiDiagnostic(await readFile(apiLog, 'utf8').catch(() => ''));
      }
      await writeFile(destination, JSON.stringify({ schemaVersion: 1, checks: outcomes, failureCategory: category, failureStage: currentStage, failureContext, apiFailureCategory }, null, 2));
    }
  } catch { process.stderr.write('KYC_ACCEPTANCE_SUMMARY_WRITE=failed\n'); }
  process.stderr.write('KYC_ACCEPTANCE_FAILURE=' + category + '\n');
  process.stderr.write('KYC_ACCEPTANCE_FAILURE_STAGE=' + currentStage + '\n');
  process.exitCode = 1;
}
process.on('unhandledRejection', (error) => { void reportAcceptanceFailure(error); });
process.on('uncaughtException', (error) => { void reportAcceptanceFailure(error); });

const isLoopback = (value) => {
  try { return ['127.0.0.1', 'localhost', '[::1]'].includes(new URL(value).hostname); }
  catch { return false; }
};
let database;
try { database = new URL(process.env.DATABASE_URL ?? ''); } catch { throw new Error('Refusing a non-disposable KYC acceptance environment'); }
const app = process.env.CERT_BASE_URL;
const api = process.env.CERT_API_BASE;
if (process.env.CI !== 'true' || process.env.KYC_ACCEPTANCE_DISPOSABLE !== 'true' ||
    !isLoopback(app) || !isLoopback(api) || new URL(app).origin !== 'http://127.0.0.1:3000' ||
    new URL(api).origin !== 'http://127.0.0.1:5000' ||
    database.protocol !== 'postgresql:' || database.hostname !== '127.0.0.1' ||
    database.port !== '5432' || database.pathname !== '/scrolith_test' ||
    database.username !== 'scrolith_test' ||
    process.env.AZURE_STORAGE_CONNECTION_STRING !== 'UseDevelopmentStorage=true' ||
    process.env.CLAMAV_MODE !== 'tcp' || process.env.CLAMAV_HOST !== '127.0.0.1' ||
    process.env.KYC_CLAMAV_FAIL_OPEN !== 'false') {
  throw new Error('Refusing a non-disposable KYC acceptance environment');
}
const frontendRequire = createRequire(new URL('../../geezle/package.json', import.meta.url));
const backendRequire = createRequire(import.meta.url);
const { chromium } = frontendRequire('playwright');
const sharp = backendRequire('sharp');
const { BlobServiceClient } = backendRequire('@azure/storage-blob');
const { Client } = backendRequire('pg');
const { scanBufferWithClamAv } = backendRequire('../dist/services/kyc/kyc.clamav.service.js');
const statePath = process.env.CERT_STORAGE_STATE;
const evidencePath = process.env.KYC_ACCEPTANCE_EVIDENCE;
const secondStatePath = process.env.CERT_SECOND_STORAGE_STATE;
if (!statePath || !secondStatePath || !evidencePath) throw new Error('Missing private state or evidence path');
const blob = BlobServiceClient.fromConnectionString('UseDevelopmentStorage=true').getContainerClient('uploads');
const pg = new Client({ connectionString: process.env.DATABASE_URL });
const browser = await chromium.launch({ headless: true });
const context = await browser.newContext({ storageState: statePath });
const page = await context.newPage();
const record = (name, ok, httpResponse = null, safeDetails = null) => {
  if (!isKnownAcceptanceCheck(name)) throw new Error('Unknown acceptance check');
  const outcome = { check: name, result: ok ? 'passed' : 'failed' };
  if (httpResponse) Object.assign(outcome, summarizeKycHttpResponse(httpResponse.status, httpResponse.code));
  if (safeDetails && name === 'scanner_eicar_signature_detected') {
    const allowedStatuses = ['CLEAN', 'INFECTED', 'UNAVAILABLE', 'ERROR'];
    const allowedProbes = ['test-db', 'raw', 'png', 'png-pixels', 'jpeg', 'pdf'];
    if (allowedStatuses.includes(safeDetails.scannerStatus)) outcome.scannerStatus = safeDetails.scannerStatus;
    if (safeDetails.scannerProbes && Object.keys(safeDetails.scannerProbes).every((key) => allowedProbes.includes(key)) &&
        Object.values(safeDetails.scannerProbes).every((value) => allowedStatuses.includes(value))) {
      outcome.scannerProbes = safeDetails.scannerProbes;
      for (const [probe, status] of Object.entries(safeDetails.scannerProbes)) {
        process.stdout.write('KYC_ACCEPTANCE_SCANNER_PROBE=' + probe + ':' + status + '\n');
      }
    }
  }
  outcomes.push(outcome);
  process.stdout.write('KYC_ACCEPTANCE_CHECK=' + name + ':' + (ok ? 'passed' : 'failed') + '\n');
  if (!ok) throw Object.assign(new Error(name), { name: 'KycAcceptanceCheckError' });
};
const listBlobs = async () => {
  const names = [];
  if (!(await blob.exists())) return names;
  for await (const item of blob.listBlobsFlat({ prefix: 'kyc/' })) names.push(item.name);
  return names.sort();
};
const countDocs = async () => Number((await pg.query('SELECT count(*) AS n FROM "KYCDocument"')).rows[0].n);
const syntheticEmail = process.env.SCROLITH_E2E_SIGNUP_EMAIL || '';
const getSyntheticUserId = async () => {
  if (!/^kyc-synthetic-\d+@example\.invalid$/.test(syntheticEmail)) {
    throw new Error('Refusing a non-synthetic KYC acceptance account');
  }
  const result = await pg.query('SELECT "id" FROM "User" WHERE lower("email") = lower($1)', [syntheticEmail]);
  if (result.rowCount !== 1) throw new Error('Expected exactly one isolated synthetic KYC account');
  return result.rows[0].id;
};
const getAccountKycState = async (userId) => {
  const result = await pg.query(`
    SELECT
      (SELECT count(*)::int FROM "KYCDocument" WHERE "userId" = $1) AS documents,
      (SELECT count(*)::int FROM "KYCSubmission" WHERE "userId" = $1) AS submissions,
      COALESCE((
        SELECT jsonb_object_agg("status", status_count)
        FROM (
          SELECT "status", count(*)::int AS status_count
          FROM "KYCSubmission"
          WHERE "userId" = $1
          GROUP BY "status"
        ) AS submission_statuses
      ), '{}'::jsonb)::text AS submission_statuses
  `, [userId]);
  return result.rows[0];
};
const getAuditEvents = async (correlationId) => {
  const result = await pg.query(`
    SELECT "action", "actorType", "actorUserId", "reasonCode", "resultingState",
      "metadata"->>'engine' AS engine
    FROM "KYCAuditEvent"
    WHERE "correlationId" = $1
  `, [correlationId]);
  return result.rows;
};
const isStructurallyValidEicarPdf = (buffer) => {
  const content = buffer.toString('latin1');
  const startXrefMatch = content.match(/startxref\n(\d+)\n%%EOF\n$/);
  if (!content.startsWith('%PDF-1.4\n') || !startXrefMatch) return false;
  const xrefOffset = Number(startXrefMatch[1]);
  if (!Number.isSafeInteger(xrefOffset) || content.slice(xrefOffset, xrefOffset + 4) !== 'xref') return false;
  const xrefMatch = content.slice(xrefOffset).match(/^xref\n0 7\n([\s\S]*?)\ntrailer/);
  if (!xrefMatch) return false;
  const entries = xrefMatch[1].split('\n');
  if (entries.length !== 7) return false;
  for (let objectNumber = 1; objectNumber <= 6; objectNumber += 1) {
    const objectOffset = Number(entries[objectNumber].slice(0, 10));
    if (!Number.isSafeInteger(objectOffset) || content.slice(objectOffset, objectOffset + 7) !== `${objectNumber} 0 obj`) return false;
  }
  if (!/\/EmbeddedFiles << \/Names \[\(eicar\.com\) 5 0 R\] >>/.test(content) ||
      !/5 0 obj\n<< \/Type \/Filespec \/F \(eicar\.com\) \/UF \(eicar\.com\) \/EF << \/F 6 0 R >> >>/.test(content)) return false;
  const streamMatch = content.match(/6 0 obj\n<< \/Type \/EmbeddedFile \/Subtype \/application#2Foctet-stream \/Params << \/Size (\d+) >> \/Length (\d+) >>\nstream\n/);
  if (!streamMatch || Number(streamMatch[1]) !== Buffer.byteLength(EICAR_TEST_SIGNATURE, 'latin1') || streamMatch[1] !== streamMatch[2]) return false;
  const streamStart = streamMatch.index + streamMatch[0].length;
  const streamLength = Number(streamMatch[2]);
  const embeddedStreamIsExactEicar = Number.isSafeInteger(streamLength) &&
    content.slice(streamStart, streamStart + streamLength) === EICAR_TEST_SIGNATURE &&
    content.slice(streamStart + streamLength, streamStart + streamLength + 10) === '\nendstream';
  const pageContentMatch = content.match(/4 0 obj\n<< \/Length (\d+) >>\nstream\n([\s\S]*?)endstream/);
  return embeddedStreamIsExactEicar && Boolean(pageContentMatch) &&
    Number(pageContentMatch[1]) === Buffer.byteLength(pageContentMatch[2], 'latin1') &&
    !pageContentMatch[2].includes(EICAR_TEST_SIGNATURE);
};
const captureKycPageContext = async () => {
  const authMarker = page.getByTestId('scrolith-auth-state');
  const authState = await authMarker.getAttribute('data-auth-state').catch(() => null);
  const followRequired = await authMarker.getAttribute('data-follow-onboarding-required').catch(() => null);
  return summarizeBrowserContext(
    new URL(page.url()).pathname,
    authState,
    followRequired,
    (await page.getByTestId('kyc-docs-status').count()) > 0,
    (await page.getByRole('button', { name: /^Retry$/ }).count()) > 0,
    (await page.getByRole('heading', { name: /KYC Verification/i }).count()) > 0
  );
};
const completeFollowOnboarding = async () => {
  const languagePicker = page.getByTestId('language-multi-select');
  const languageSearch = languagePicker.getByRole('searchbox', { name: 'Languages I understand' });
  setStage('initial-follow-onboarding-language');
  await languageSearch.fill('English');
  const english = languagePicker.getByRole('button', { name: /^English(?:\s|$)/i });
  await english.waitFor({ state: 'visible', timeout: 15000 });
  if (await english.getAttribute('aria-pressed') !== 'true') await english.click();
  record('follow_onboarding_language_selected', await english.getAttribute('aria-pressed') === 'true');

  setStage('initial-follow-onboarding-follow');
  const follow = page.getByRole('button', { name: /^Follow / }).first();
  await follow.waitFor({ state: 'visible', timeout: 45000 });
  await follow.click();
  const following = page.getByRole('button', { name: /^Already following / }).first();
  await following.waitFor({ state: 'visible', timeout: 30000 });
  record('follow_onboarding_required_target_followed', true);

  setStage('initial-follow-onboarding-continue');
  const continueToFeed = page.getByRole('button', { name: 'Continue to feed' }).first();
  await continueToFeed.waitFor({ state: 'visible', timeout: 30000 });
  await continueToFeed.click();
  await page.waitForFunction(() => window.location.pathname !== '/auth/follow-onboarding', undefined, { timeout: 30000 });
  const authState = page.getByTestId('scrolith-auth-state');
  await authState.waitFor({ state: 'visible', timeout: 15000 });
  record('follow_onboarding_completed', await authState.getAttribute('data-follow-onboarding-required') === 'false');
  await context.storageState({ path: statePath });
};
const waitForAuthenticatedRouteState = async (prefix) => {
  setStage(prefix + '-auth-state');
  await page.waitForFunction(() => {
    const marker = document.querySelector('[data-testid="scrolith-auth-state"]');
    if (!marker) return false;
    const state = marker.getAttribute('data-auth-state');
    const pathname = window.location.pathname;
    if (state === 'anonymous') return /^\/auth\/(?:login|signup)\/?$/.test(pathname);
    if (state !== 'authenticated') return false;
    const required = marker.getAttribute('data-follow-onboarding-required');
    if (required === 'true') return pathname === '/auth/follow-onboarding';
    if (required === 'false') return pathname !== '/auth/follow-onboarding';
    return false;
  }, undefined, { timeout: 45000 });
};
const openForm = async (prefix) => {
  setStage(prefix + '-route');
  try {
    await page.goto(app + '/freelancer/dashboard?tab=kyc', { waitUntil: 'domcontentloaded' });
  } catch (error) {
    failureContext = {
      ...summarizeBrowserContext(new URL(page.url()).pathname, null, null, false, false),
      navigationError: classifySafeBrowserError(error)
    };
    throw error;
  }
  await waitForAuthenticatedRouteState(prefix);
  let route = new URL(page.url()).pathname;
  if (route === '/auth/follow-onboarding') {
    if (prefix !== 'initial-form') {
      const stage = prefix + '-follow-onboarding-required';
      setStage(stage);
      throw Object.assign(new Error(stage), { name: 'KycAcceptanceStateError' });
    }
    await completeFollowOnboarding();
    await page.goto(app + '/freelancer/dashboard?tab=kyc', { waitUntil: 'domcontentloaded' });
    await waitForAuthenticatedRouteState(prefix);
    route = new URL(page.url()).pathname;
  }
  const authState = await page.getByTestId('scrolith-auth-state').getAttribute('data-auth-state');
  if (prefix === 'initial-form') record('signup_session_authenticated', authState === 'authenticated');
  if (/^\/auth\/(?:login|signup)\/?$/.test(route)) {
    const stage = prefix + '-auth-redirect';
    setStage(stage);
    throw Object.assign(new Error(stage), { name: 'KycAcceptanceStateError' });
  }
  const action = page.getByRole('button', { name: /^(Start Verification|Update Information)$/ }).first();
  try {
    await action.waitFor({ state: 'visible', timeout: 45000 });
  } catch {
    failureContext = await captureKycPageContext();
    const retryVisible = await page.getByRole('button', { name: /^Retry$/ }).isVisible().catch(() => false);
    const headingVisible = await page.getByRole('heading', { name: /KYC Verification/i }).isVisible().catch(() => false);
    const stage = retryVisible ? prefix + '-kyc-retry'
      : headingVisible ? prefix + '-kyc-action-missing' : prefix + '-kyc-view-missing';
    setStage(stage);
    throw Object.assign(new Error(stage), { name: 'KycAcceptanceStateError' });
  }
  if (!(await action.isEnabled())) {
    const stage = prefix + '-start-disabled';
    setStage(stage);
    throw Object.assign(new Error(stage), { name: 'KycAcceptanceStateError' });
  }
  setStage(prefix + '-start');
  await action.click({ timeout: 15000 });
  setStage(prefix + '-slot');
  await page.getByTestId('kyc-doc-slot-passport').waitFor({ state: 'visible', timeout: 30000 });
};
const upload = async (slot, content, kind) => {
  const selected = page.getByTestId('kyc-doc-slot-' + slot);
  const request = page.waitForResponse((r) => r.url().includes('/api/kyc/uploads') && r.request().method() === 'POST', { timeout: 120000 });
  setStage('select-' + kind + '-file');
  await selected.locator('button').first().click();
  await page.locator('input[type=file]').last().setInputFiles({ name: 'synthetic.png', mimeType: 'image/png', buffer: content });
  setStage('wait-' + kind + '-upload');
  return request;
};
try {
  setStage('load-storage-state');
  await readFile(statePath);
  await readFile(secondStatePath);
  setStage('scanner-eicar-signature-preflight');
  setStage('connect-database');
  await pg.connect();
  const syntheticUserId = await getSyntheticUserId();
  setStage('create-synthetic-image');
  const png = await sharp({ create: { width: 80, height: 80, channels: 3, background: '#7ca0bc' } }).png().toBuffer();
  setStage('scanner-eicar-signature-preflight');
  const testDatabaseProbe = await scanBufferWithClamAv(Buffer.from(KYC_ACCEPTANCE_TEST_MARKER, 'ascii'));
  const rawEicarProbe = await scanBufferWithClamAv(Buffer.from(EICAR_TEST_SIGNATURE, 'latin1'));
  const eicarCandidates = ['png', 'png-pixels', 'jpeg', 'pdf'].map(makeEicarUploadPayload);
  const supportedEicarPngs = eicarCandidates.filter((candidate) => candidate.mimeType === 'image/png');
  const supportedEicarPngMetadata = await Promise.all(supportedEicarPngs.map((candidate) => sharp(candidate.buffer).metadata()));
  record('supported_eicar_png_valid', supportedEicarPngMetadata.length === 2 && supportedEicarPngMetadata.every((metadata) =>
    metadata.format === 'png' && metadata.width > 0 && metadata.height === 1));
  const supportedEicarPdf = eicarCandidates.find((candidate) => candidate.kind === 'pdf');
  record('supported_eicar_pdf_valid', Boolean(supportedEicarPdf && isStructurallyValidEicarPdf(supportedEicarPdf.buffer)));
  const eicarProbes = { 'test-db': testDatabaseProbe.rawStatus, raw: rawEicarProbe.rawStatus };
  for (const candidate of eicarCandidates) {
    const result = await scanBufferWithClamAv(candidate.buffer);
    eicarProbes[candidate.kind] = result.rawStatus;
  }
  const infectedSupportedPayload = [...supportedEicarPngs, supportedEicarPdf].find((candidate) => eicarProbes[candidate.kind] === 'INFECTED');
  record('scanner_eicar_signature_detected', testDatabaseProbe.infected && !testDatabaseProbe.unavailable &&
    rawEicarProbe.infected && !rawEicarProbe.clean && !rawEicarProbe.unavailable && Boolean(infectedSupportedPayload),
    null, { scannerStatus: rawEicarProbe.rawStatus, scannerProbes: eicarProbes });
  setStage('list-existing-blobs');
  const before = await listBlobs();
  setStage('count-existing-documents');
  const baseline = await countDocs();
  await openForm('initial-form');
  const accepted = await upload('passport', png, 'clean');
  const body = await accepted.json().catch(() => null);
  record('clean_upload_accepted', accepted.status() === 201, { status: accepted.status(), code: body?.code });
  record('response_private', body.success === true && typeof body.data?.documentId === 'string' && body.data.documentId.length > 0 && !body.data?.url && !body.data?.fileUrl);
  await page.getByTestId('kyc-doc-slot-passport').getByText(/saved on form/i).waitFor({ timeout: 30000 });
  record('document_row_persisted', await countDocs() === baseline + 1);
  const after = await listBlobs();
  record('private_blob_persisted', after.filter((x) => x.startsWith('kyc/clean/')).length === before.filter((x) => x.startsWith('kyc/clean/')).length + 1);
  setStage('reload-kyc-page');
  await page.reload({ waitUntil: 'domcontentloaded' });
  await openForm('reloaded-form');
  setStage('wait-clean-saved-label');
  await page.getByTestId('kyc-doc-slot-passport').getByText(/saved on form/i).waitFor({ timeout: 30000 });
  record('session_and_document_restored_after_reload', true);

  setStage('read-retry-key');
  const idempotencyKey = (await accepted.request().allHeaders())['idempotency-key'];
  assert.ok(idempotencyKey, 'the real upload must send an idempotency key');
  const replayHandler = (route) => route.continue({ headers: { ...route.request().headers(), 'idempotency-key': idempotencyKey } });
  await page.route('**/api/kyc/uploads', replayHandler);
  setStage('replay-clean-file');
  const replay = await upload('passport', png, 'retry');
  const replayBody = await replay.json();
  record('duplicate_retry_replayed', replay.status() === 200 && replayBody.data?.replayed === true);
  await page.unroute('**/api/kyc/uploads', replayHandler);
  setStage('verify-no-duplicate');
  record('duplicate_not_retained_twice', await countDocs() === baseline + 1 && JSON.stringify(await listBlobs()) === JSON.stringify(after));

  const second = await browser.newContext({ storageState: secondStatePath });
  try {
    setStage('second-account-isolation');
    const secondPage = await second.newPage();
    await secondPage.goto(app + '/auth/follow-onboarding', { waitUntil: 'domcontentloaded' });
    const secondResult = await secondPage.evaluate(async (requestUrl) => {
      const token = localStorage.getItem('token') || localStorage.getItem('accessToken');
      if (!token) return { status: 0, payload: null };
      const response = await fetch(requestUrl, { headers: { Authorization: `Bearer ${token}` } });
      return { status: response.status, payload: await response.json() };
    }, api + '/kyc/me');
    record('second_account_cannot_see_first_document', secondResult.status === 200 && !JSON.stringify(secondResult.payload).includes(body.data.documentId));
  } finally { await second.close(); }

  setStage('eicar-upload');
  const infectedCorrelationId = randomUUID();
  const infectedPayload = infectedSupportedPayload;
  const infectedStateBefore = await getAccountKycState(syntheticUserId);
  const infectedBlobsBefore = await listBlobs();
  const infected = await page.evaluate(async ({ requestUrl, payload, requestId }) => {
    const token = localStorage.getItem('token') || localStorage.getItem('accessToken');
    if (!token) return { status: 0, code: null };
    const form = new FormData();
    form.append('file', new File([Uint8Array.from(payload.bytes)], payload.filename, { type: payload.mimeType }));
    form.append('type', 'drivers_license');
    const response = await fetch(requestUrl, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Idempotency-Key': requestId, 'x-request-id': requestId },
      body: form
    });
    const result = await response.json().catch(() => null);
    return { status: response.status, code: typeof result?.code === 'string' ? result.code : null };
  }, {
    requestUrl: api + '/kyc/uploads',
    payload: {
      bytes: [...infectedPayload.buffer],
      filename: infectedPayload.filename,
      mimeType: infectedPayload.mimeType
    },
    requestId: infectedCorrelationId
  });
  record('eicar_rejected', infected.status === 422 && infected.code === 'MALWARE_DETECTED', infected);
  setStage('verify-infected-audit');
  const infectedAudit = await getAuditEvents(infectedCorrelationId);
  const initiated = infectedAudit.find((event) => event.action === 'upload_initiated');
  const scanStarted = infectedAudit.find((event) => event.action === 'malware_scan_started');
  const malwareDetected = infectedAudit.find((event) => event.action === 'malware_detected');
  const auditMatchesRealClamAvVerdict = infectedAudit.length === 3 &&
    initiated?.actorType === 'USER' && initiated.actorUserId === syntheticUserId &&
    scanStarted?.actorType === 'SYSTEM' && scanStarted.actorUserId === null &&
    malwareDetected?.actorType === 'SYSTEM' && malwareDetected.actorUserId === null &&
    malwareDetected.reasonCode === 'MALWARE_DETECTED' && malwareDetected.resultingState === 'INFECTED' &&
    malwareDetected.engine === 'clamav';
  record('infected_audit_events_persisted', auditMatchesRealClamAvVerdict);
  setStage('verify-infected-persistence');
  const infectedStateAfter = await getAccountKycState(syntheticUserId);
  const infectedBlobsAfter = await listBlobs();
  const noDocumentOrSubmission = JSON.stringify(infectedStateAfter) === JSON.stringify(infectedStateBefore);
  const noBlobRetained = JSON.stringify(infectedBlobsAfter) === JSON.stringify(infectedBlobsBefore);
  record('infected_no_document_or_submission', noDocumentOrSubmission);
  record('infected_no_blob_retained', noBlobRetained);
  record('infected_not_retained', noDocumentOrSubmission && noBlobRetained && auditMatchesRealClamAvVerdict &&
    await countDocs() === baseline + 1 && JSON.stringify(infectedBlobsAfter) === JSON.stringify(after));

  setStage('scanner-stop');
  execFileSync('docker', ['stop', '--time', '3', 'scrolith-ci-kyc-scanner'], { stdio: 'ignore', timeout: 15000 });
  setStage('scanner-outage-upload');
  const unavailable = await upload('national_id', png, 'outage');
  record('scanner_outage_rejected', unavailable.status() >= 500);
  record('outage_not_retained', await countDocs() === baseline + 1 && JSON.stringify(await listBlobs()) === JSON.stringify(after));

  setStage('scanner-restart');
  execFileSync('docker', ['start', 'scrolith-ci-kyc-scanner'], { stdio: 'ignore', timeout: 15000 });
  setStage('scanner-health');
  let ready = false;
  for (let i = 0; i < 120 && !ready; i += 1) {
    try { execFileSync('docker', ['exec', 'scrolith-ci-kyc-scanner', 'sh', '-c', 'echo PING | nc -w 2 127.0.0.1 3310 | grep -qx PONG'], { stdio: 'ignore', timeout: 5000 }); ready = true; }
    catch { await new Promise((resolve) => setTimeout(resolve, 2000)); }
  }
  record('scanner_recovered', ready);
  setStage('post-recovery-upload');
  const recovered = await upload('drivers_license', png, 'recovery');
  record('upload_after_recovery', recovered.status() === 201 && await countDocs() === baseline + 2);
  setStage('verify-unauthenticated-access');
  const unauth = await fetch(api + '/kyc/me');
  record('unauthenticated_access_denied', unauth.status === 401);
  setStage('persist-acceptance-summary');
  await writeFile(evidencePath, JSON.stringify({ schemaVersion: 1, executionId: randomUUID(), checks: outcomes, failureCategory: null, failureStage: null }, null, 2));
} finally {
  await page.close().catch(() => {});
  await context.close().catch(() => {});
  await browser.close().catch(() => {});
  await pg.end().catch(() => {});
}
