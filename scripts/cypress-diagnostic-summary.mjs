import { readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const allowedClasses = new Set([
  'ready', 'missing-dist-index', 'missing-preview-config', 'port-in-use',
  'vite-config-load-failure', 'dependency-resolution-failure', 'premature-process-exit',
  'preview-startup-failure', 'proxy-upstream-unreachable', 'proxy-process-exit', 'readiness-timeout',
  'unexpected-working-directory', 'cypress-not-started', 'cypress-tests-failed',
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

function parseCounts(log) {
  const passing = [...log.matchAll(/\b(\d+)\s+passing\b/gi)].map((match) => Number(match[1])).at(-1);
  const failing = [...log.matchAll(/\b(\d+)\s+failing\b/gi)].map((match) => Number(match[1])).at(-1) ?? 0;
  const pending = [...log.matchAll(/\b(\d+)\s+pending\b/gi)].map((match) => Number(match[1])).at(-1) ?? 0;
  return { passed: Number.isSafeInteger(passing) ? passing : 0, failed: failing, pending };
}

export async function createCypressDiagnosticSummary({ state, previewLog = '', proxyLog = '', cypressLog = '' }) {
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
  const cypress = parseCounts(cypressLog);
  const cypressClassification = state.cypressStarted
    ? cypress.passed > 0 && cypress.failed === 0 && cypress.pending === 0 && state.cypressExitCode === 0
      ? 'ready'
      : 'cypress-tests-failed'
    : 'cypress-not-started';
  return {
    schemaVersion: 1,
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
      classification: cypressClassification,
    },
    decision: state.workingDirectoryMatchesWorkspace === true && preview.classification === 'ready' && proxyClassification === 'ready' && cypressClassification === 'ready'
      ? 'pass'
      : 'fail',
  };
}

async function main() {
  const [statePath, previewPath, proxyPath, cypressPath, outputPath] = process.argv.slice(2);
  if (!statePath || !previewPath || !proxyPath || !cypressPath || !outputPath) {
    throw new Error('usage: cypress-diagnostic-summary.mjs <state.json> <preview.log> <proxy.log> <cypress.log> <summary.json>');
  }
  const read = async (path) => readFile(path, 'utf8').catch(() => '');
  const state = JSON.parse(await readFile(statePath, 'utf8'));
  const summary = await createCypressDiagnosticSummary({
    state,
    previewLog: await read(previewPath),
    proxyLog: await read(proxyPath),
    cypressLog: await read(cypressPath),
  });
  await writeFile(resolve(outputPath), `${JSON.stringify(summary, null, 2)}\n`, { mode: 0o600, flag: 'wx' });
  console.log(`cypress_diagnostics decision=${summary.decision} preview=${summary.preview.classification} proxy=${summary.proxy.classification} passed=${summary.cypress.passed} failed=${summary.cypress.failed} pending=${summary.cypress.pending}`);
  if (summary.decision !== 'pass') process.exitCode = 1;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error(`Cypress diagnostics rejected: ${error.message}`);
    process.exitCode = 1;
  });
}
