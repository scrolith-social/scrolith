import { readFile, writeFile } from 'node:fs/promises';
import { readdir } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const allowedClasses = new Set([
  'ready', 'missing-dist-index', 'missing-preview-config', 'port-in-use',
  'vite-config-load-failure', 'dependency-resolution-failure', 'premature-process-exit',
  'preview-startup-failure', 'proxy-upstream-unreachable', 'proxy-process-exit', 'readiness-timeout',
  'unexpected-working-directory', 'cypress-not-started', 'cypress-tests-failed', 'cypress-report-invalid',
]);

const knownCypressTests = new Map([
  ['1) opens Ask Scrolitha widget on member_home', 'scrolitha.open-widget'],
  ['2) create gig via Scrolitha chat + execute', 'scrolitha.create-gig'],
  ['3) upload file via Scrolitha flow', 'scrolitha.upload-file'],
  ['4) generate project brief quick action', 'scrolitha.generate-brief'],
  ['5) reads Scrolitha history', 'scrolitha.history'],
  ['6) admin can open Scrolitha module tab', 'scrolitha.admin-tab'],
  ['7) admin updates Scrolitha policies', 'scrolitha.admin-policy'],
  ['8) admin approves application via Scrolitha with confirmation', 'scrolitha.admin-confirmed-action'],
  ['9) isolated API proxy rejects an admin-only execution request', 'scrolitha.admin-scope-denial'],
  ['10) admin audit and analytics load from Scrolitha tab', 'scrolitha.admin-audit-analytics'],
  ['saves on close, restores after a full page reload, and deletes the draft on discard', 'composer.save-reload-discard'],
  ['does not restore another account’s session draft', 'composer.account-isolation'],
  ['ignores malformed, stale-version, and empty stored values', 'composer.invalid-draft-rejection'],
]);

export function normalizeHttpStatus(value) {
  const status = Number(value);
  return Number.isInteger(status) && status >= 100 && status <= 599 ? status : 0;
}

export function classifyPreview({ log = '', exitCode = null, httpStatus = 0, alive = false, distIndexPresent, configPresent, portWasFree, readinessMs = 0, workingDirectoryMatchesWorkspace = true }) {
  httpStatus = normalizeHttpStatus(httpStatus);
  let classification = 'ready';
  if (!workingDirectoryMatchesWorkspace) classification = 'unexpected-working-directory';
  else if (!distIndexPresent) classification = 'missing-dist-index';
  else if (!configPresent) classification = 'missing-preview-config';
  else if (!portWasFree) classification = 'port-in-use';
  else if (/failed to load config|error loading config/i.test(log)) classification = 'vite-config-load-failure';
  else if (/failed to resolve import|cannot find package|module not found/i.test(log)) classification = 'dependency-resolution-failure';
  else if (Number.isInteger(exitCode) && exitCode !== 0 && httpStatus !== 200) classification = 'preview-startup-failure';
  else if (!alive || (exitCode !== null && exitCode !== undefined)) classification = 'premature-process-exit';
  else if (httpStatus !== 200) classification = 'readiness-timeout';
  if (!allowedClasses.has(classification)) throw new Error('unsupported diagnostic classification');
  return { exitCode, httpStatus, alive, distIndexPresent, configPresent, portWasFree, readinessMs, classification };
}

function decodeXmlAttribute(value) {
  return value.replace(/&(?:amp|lt|gt|quot|apos);/g, (entity) => ({
    '&amp;': '&', '&lt;': '<', '&gt;': '>', '&quot;': '"', '&apos;': "'",
  })[entity]);
}

function decodeXmlText(value) {
  return decodeXmlAttribute(value.replace(/<[^>]*>/g, ' ')).replace(/\s+/g, ' ').trim();
}

function attributes(source) {
  const result = {};
  const pattern = /([A-Za-z_:][A-Za-z0-9_.:-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
  for (const match of source.matchAll(pattern)) {
    if (Object.hasOwn(result, match[1])) throw new Error('duplicate JUnit attribute');
    result[match[1]] = decodeXmlAttribute(match[2] ?? match[3] ?? '');
  }
  if (source.replace(pattern, '').replace(/\s+/g, '').length !== 0) throw new Error('invalid JUnit attributes');
  return result;
}

function safeTestId(rawName) {
  const name = rawName.replace(/\s+/g, ' ').trim();
  for (const [knownTitle, id] of knownCypressTests) {
    if (name === knownTitle || name.endsWith(` ${knownTitle}`)) return id;
  }
  return null;
}

function classifyCypressFailure(tagName, failureAttributes, safeBodyText = '') {
  const type = failureAttributes.type ?? '';
  const message = failureAttributes.message ?? '';
  const diagnosticText = `${message} ${safeBodyText}`;
  const signature = `${type} ${diagnosticText}`;
  if (/timeout|timed out|retrying after\s+\d+\s*ms/i.test(signature)) return 'timeout';
  if (/network|socket|ECONN(?:REFUSED|RESET|TIMEOUT)|ERR_(?:NETWORK|CONNECTION)|failed to fetch|connection refused|could not connect/i.test(signature)) return 'network';
  if (/assert|expect|chai/i.test(type) || /\bexpected\b|assertion failed|should have/i.test(diagnosticText)) return 'assertion';
  if (/\bTypeError\b/i.test(type)) return 'type-error';
  if (/\bReferenceError\b/i.test(type)) return 'reference-error';
  // Cypress reports command failures with the generic CypressError type.
  // Classify a recognized command before falling back to that generic label;
  // only the command name is emitted, never the message or stack.
  if (/\bcy\.(?:visit|get|contains|click|wait|request|intercept|selectFile)\s*\(/i.test(diagnosticText)) return 'cypress-command';
  if (/\bCypressError\b/i.test(type)) return 'cypress-error';
  if (tagName === 'error' || /exception|error/i.test(type) || /uncaught|unhandled exception/i.test(message)) return 'exception';
  return 'test-failure';
}

function safeFailureLocation(value) {
  const pattern = /((?:src|cypress)[/\\][A-Za-z0-9_.-]+(?:[/\\][A-Za-z0-9_.-]+)*\.(?:ts|tsx|js|jsx)):(\d+)(?::\d+)?/gi;
  for (const match of value.matchAll(pattern)) {
    const path = match[1].replaceAll('\\', '/');
    if (!path.startsWith('src/') && !path.startsWith('cypress/e2e/')) continue;
    return `${path}:${match[2]}`;
  }
  return null;
}

function parseJUnitReport(xml) {
  if (Buffer.byteLength(xml, 'utf8') > 2_000_000 || /<!DOCTYPE|<!ENTITY/i.test(xml)) {
    throw new Error('JUnit report exceeds limits or contains declarations');
  }
  const root = xml.match(/<(testsuite|testsuites)\b([^>]*)>/);
  if (!root) throw new Error('JUnit report root is missing');
  const rootAttributes = attributes(root[2]);
  const declaredTests = Number(rootAttributes.tests);
  if (!Number.isSafeInteger(declaredTests) || declaredTests < 0) throw new Error('JUnit test count is invalid');

  const cases = [];
  const casePattern = /<testcase\b([^>]*?)(?:\/>|>([\s\S]*?)<\/testcase\s*>)/g;
  for (const match of xml.matchAll(casePattern)) {
    const attrs = attributes(match[1]);
    const id = safeTestId(attrs.name ?? '');
    if (!id) throw new Error('JUnit report contains an unrecognized test identity');
    const body = match[2] ?? '';
    const failureTag = body.match(/<(failure|error)\b([^>]*)/);
    const failed = Boolean(failureTag);
    const skipped = /<skipped\b/.test(body);
    const failureAttributes = failed ? attributes(failureTag[2]) : {};
    const failureBodyText = failed ? decodeXmlText(body.replace(/^.*?<(?:failure|error)\b[^>]*>/s, '').replace(/<\/(?:failure|error)\s*>[\s\S]*$/i, '')) : '';
    const kind = failed
      ? classifyCypressFailure(failureTag[1], failureAttributes, failureBodyText)
      : skipped ? 'skipped' : null;
    const location = failed ? safeFailureLocation(`${failureAttributes.message ?? ''} ${failureBodyText}`) : null;
    cases.push({ id, kind, location });
  }
  if (cases.length !== declaredTests || cases.length === 0) throw new Error('JUnit case count does not match its declaration');
  const actualFailures = cases.filter((testCase) => testCase.kind !== null && testCase.kind !== 'skipped').length;
  const actualSkipped = cases.filter((testCase) => testCase.kind === 'skipped').length;
  const declaredFailures = Number(rootAttributes.failures ?? 0) + Number(rootAttributes.errors ?? 0);
  const declaredSkipped = Number(rootAttributes.skipped ?? 0);
  if (declaredFailures !== actualFailures || declaredSkipped !== actualSkipped) throw new Error('JUnit outcome counts do not match test cases');
  return cases;
}

export async function readCypressJUnitReports(reportDirectory) {
  const files = (await readdir(reportDirectory, { withFileTypes: true }))
    .filter((entry) => entry.isFile() && /^cypress-[a-f0-9]+\.xml$/i.test(entry.name))
    .map((entry) => entry.name)
    .sort();
  if (files.length !== 2) throw new Error('expected one private JUnit report for each Cypress spec');
  const groups = [];
  for (const file of files) groups.push(parseJUnitReport(await readFile(resolve(reportDirectory, file), 'utf8')));
  const expectedScrolitha = new Set([...knownCypressTests.values()].filter((id) => id.startsWith('scrolitha.')));
  const expectedComposer = new Set([...knownCypressTests.values()].filter((id) => id.startsWith('composer.')));
  const groupIds = groups.map((group) => new Set(group.map((testCase) => testCase.id)));
  const expectedGroups = [expectedScrolitha, expectedComposer];
  if (!expectedGroups.every((expected) => groupIds.some((actual) => actual.size === expected.size && [...expected].every((id) => actual.has(id))))) {
    throw new Error('JUnit reports do not match the pinned spec groups');
  }
  const tests = groups.flat();
  if (tests.length !== knownCypressTests.size) throw new Error('JUnit reports do not cover the expected Cypress tests');
  if (new Set(tests.map((testCase) => testCase.id)).size !== tests.length) throw new Error('JUnit reports contain duplicate test identities');
  return tests;
}

export async function createCypressDiagnosticSummary({ state, previewLog = '', proxyLog = '', cypressJUnitReports = null }) {
  const proxyHttpStatus = normalizeHttpStatus(state.proxyHttpStatus);
  const preview = classifyPreview({
    log: previewLog,
    exitCode: state.previewExitCode,
    httpStatus: state.previewHttpStatus,
    alive: state.previewAlive,
    distIndexPresent: state.distIndexPresent,
    configPresent: state.previewConfigPresent,
    portWasFree: state.previewPortWasFree,
    readinessMs: state.readinessMs,
    workingDirectoryMatchesWorkspace: state.workingDirectoryMatchesWorkspace === true,
  });
  const proxyClassification = proxyHttpStatus === 200 && state.proxyAlive === true
    ? 'ready'
    : !state.proxyAlive || (state.proxyExitCode !== null && state.proxyExitCode !== undefined)
      ? 'proxy-process-exit'
      : proxyHttpStatus === 502
      ? 'proxy-upstream-unreachable'
      : 'readiness-timeout';
  let tests = [];
  let reportStatus = 'not-started';
  if (state.cypressStarted) {
    try {
      if (!cypressJUnitReports) throw new Error('private JUnit reports were not provided');
      tests = await readCypressJUnitReports(cypressJUnitReports);
      reportStatus = 'complete';
    } catch {
      reportStatus = 'invalid';
    }
  }
  const cypress = {
    passed: tests.filter((testCase) => testCase.kind === null).length,
    failed: tests.filter((testCase) => testCase.kind !== null && testCase.kind !== 'skipped').length,
    pending: tests.filter((testCase) => testCase.kind === 'skipped').length,
    reportStatus,
    failedTests: tests.filter((testCase) => testCase.kind !== null && testCase.kind !== 'skipped').map((testCase) => ({ id: testCase.id, kind: testCase.kind, location: testCase.location })),
  };
  const cypressClassification = !state.cypressStarted
    ? 'cypress-not-started'
    : reportStatus !== 'complete'
      ? 'cypress-report-invalid'
      : cypress.passed > 0 && cypress.failed === 0 && cypress.pending === 0 && state.cypressExitCode === 0
        ? 'ready'
        : 'cypress-tests-failed';
  return {
    schemaVersion: 3,
    workingDirectoryMatchesWorkspace: state.workingDirectoryMatchesWorkspace === true,
    preview,
    proxy: {
      exitCode: state.proxyExitCode,
      httpStatus: proxyHttpStatus,
      alive: state.proxyAlive,
      classification: proxyClassification,
    },
    cypress: {
      started: state.cypressStarted === true,
      exitCode: state.cypressExitCode,
      passed: cypress.passed,
      failed: cypress.failed,
      pending: cypress.pending,
      reportStatus: cypress.reportStatus,
      failedTests: cypress.failedTests,
      classification: cypressClassification,
    },
    decision: state.workingDirectoryMatchesWorkspace === true && preview.classification === 'ready' && proxyClassification === 'ready' && cypressClassification === 'ready'
      ? 'pass'
      : 'fail',
  };
}

async function main() {
  const [statePath, previewPath, proxyPath, junitDirectory, outputPath] = process.argv.slice(2);
  if (!statePath || !previewPath || !proxyPath || !junitDirectory || !outputPath) {
    throw new Error('usage: cypress-diagnostic-summary.mjs <state.json> <preview.log> <proxy.log> <junit-directory> <summary.json>');
  }
  const read = async (path) => readFile(path, 'utf8').catch(() => '');
  const state = JSON.parse(await readFile(statePath, 'utf8'));
  const summary = await createCypressDiagnosticSummary({
    state,
    previewLog: await read(previewPath),
    proxyLog: await read(proxyPath),
    cypressJUnitReports: junitDirectory,
  });
  await writeFile(resolve(outputPath), `${JSON.stringify(summary, null, 2)}\n`, { mode: 0o600, flag: 'wx' });
  console.log(`cypress_diagnostics decision=${summary.decision} preview=${summary.preview.classification} proxy=${summary.proxy.classification} report=${summary.cypress.reportStatus} passed=${summary.cypress.passed} failed=${summary.cypress.failed} pending=${summary.cypress.pending} failed_test_ids=${summary.cypress.failedTests.map((testCase) => `${testCase.id}:${testCase.kind}`).join(',') || 'none'}`);
  if (summary.decision !== 'pass') process.exitCode = 1;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error(`Cypress diagnostics rejected: ${error.message}`);
    process.exitCode = 1;
  });
}
