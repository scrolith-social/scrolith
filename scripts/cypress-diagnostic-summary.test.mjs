import assert from 'node:assert/strict';
import test from 'node:test';
import { createCypressDiagnosticSummary, classifyPreview, normalizeHttpStatus } from './cypress-diagnostic-summary.mjs';

const goodState = (overrides = {}) => ({
  workingDirectoryMatchesWorkspace: true,
  previewExitCode: null,
  previewHttpStatus: 200,
  previewAlive: true,
  distIndexPresent: true,
  previewConfigPresent: true,
  previewPortWasFree: true,
  readinessMs: 1200,
  proxyExitCode: null,
  proxyHttpStatus: 200,
  proxyAlive: true,
  cypressStarted: true,
  cypressExitCode: 0,
  ...overrides,
});
test('classifies Vite configuration, dependency, port, asset, process, and readiness failures', () => {
  const base = { httpStatus: 0, alive: true, distIndexPresent: true, configPresent: true, portWasFree: true, readinessMs: 60_000 };
  const cases = [
    [{ ...base, workingDirectoryMatchesWorkspace: false }, 'unexpected-working-directory'],
    [{ ...base, distIndexPresent: false }, 'missing-dist-index'],
    [{ ...base, configPresent: false }, 'missing-preview-config'],
    [{ ...base, portWasFree: false }, 'port-in-use'],
    [{ ...base, log: 'failed to load config from vite.config.ts' }, 'vite-config-load-failure'],
    [{ ...base, log: 'Failed to resolve import from package' }, 'dependency-resolution-failure'],
    [{ ...base, alive: false, exitCode: 1 }, 'preview-startup-failure'],
    [{ ...base, alive: false, exitCode: 0 }, 'premature-process-exit'],
    [{ ...base, readinessMs: 1000 }, 'readiness-timeout'],
    [{ ...base, httpStatus: 200 }, 'ready'],
  ];
  for (const [input, expected] of cases) assert.equal(classifyPreview(input).classification, expected);
});

test('normalizes quoted HTTP statuses so an unavailable 000 response remains valid JSON state', async () => {
  assert.equal(normalizeHttpStatus('000'), 0);
  assert.equal(normalizeHttpStatus('200'), 200);
  assert.equal(normalizeHttpStatus('502'), 502);
  assert.equal(normalizeHttpStatus('2xx'), 0);

  const state = JSON.parse('{"previewHttpStatus":"000","proxyHttpStatus":"000"}');
  const summary = await createCypressDiagnosticSummary({
    state: goodState({ previewHttpStatus: state.previewHttpStatus, proxyHttpStatus: state.proxyHttpStatus }),
  });
  assert.equal(summary.preview.httpStatus, 0);
  assert.equal(summary.proxy.httpStatus, 0);
  assert.equal(summary.decision, 'fail');
});

test('requires live preview, local proxy, positive executed Cypress tests, and expected workspace', async () => {
  const pass = await createCypressDiagnosticSummary({ state: goodState(), cypressLog: '7 passing (2s)\n0 failing\n' });
  assert.equal(pass.decision, 'pass');
  assert.equal(pass.cypress.passed, 7);

  const scenarios = [
    [goodState({ workingDirectoryMatchesWorkspace: false }), 'unexpected-working-directory'],
    [goodState({ previewHttpStatus: 0 }), 'readiness-timeout'],
    [goodState({ previewAlive: false, previewExitCode: 1 }), 'premature-process-exit'],
    [goodState({ proxyHttpStatus: 502 }), 'proxy-upstream-unreachable'],
    [goodState({ proxyAlive: false, proxyExitCode: 1 }), 'proxy-process-exit'],
    [goodState({ cypressStarted: false, cypressExitCode: null }), 'cypress-not-started'],
    [goodState({ cypressExitCode: 1 }), 'cypress-tests-failed'],
  ];
  for (const [state, expected] of scenarios) {
    const result = await createCypressDiagnosticSummary({ state, cypressLog: '0 passing\n0 failing\n' });
    assert.equal(result.decision, 'fail');
    assert.ok([result.preview.classification, result.proxy.classification, result.cypress.classification].includes(expected));
  }
});

test('summary contains only allowlisted diagnostic fields and excludes raw logs', async () => {
  const summary = await createCypressDiagnosticSummary({
    state: goodState({ proxyHttpStatus: 502 }),
    previewLog: 'private-test-marker password=placeholder',
    proxyLog: 'private-test-marker bearer=placeholder',
    cypressLog: 'private-test-marker 2 passing\n0 failing',
  });
  const serialized = JSON.stringify(summary);
  assert.doesNotMatch(serialized, /private-test-marker|password=|bearer=/i);
  assert.equal(summary.proxy.classification, 'proxy-upstream-unreachable');
  assert.equal(summary.cypress.passed, 2);
});
