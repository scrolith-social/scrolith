import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createCypressDiagnosticSummary, classifyPreview, normalizeHttpStatus } from './cypress-diagnostic-summary.mjs';

const scrolithaTitles = [
  '1) opens Ask Scrolitha widget on member_home',
  '2) create gig via Scrolitha chat + execute',
  '3) upload file via Scrolitha flow',
  '4) generate project brief quick action',
  '5) reads Scrolitha history',
  '6) admin can open Scrolitha module tab',
  '7) admin updates Scrolitha policies',
  '8) admin approves application via Scrolitha with confirmation',
  '9) isolated API proxy rejects an admin-only execution request',
  '10) admin audit and analytics load from Scrolitha tab',
];
const composerTitles = [
  'saves on close, restores after a full page reload, and deletes the draft on discard',
  'does not restore another account’s session draft',
  'ignores malformed, stale-version, and empty stored values',
];
const xml = (value) => value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('"', '&quot;');

async function withJUnitReports({ failed = [], skipped = [], failureType = 'AssertionError', failureMessage = 'synthetic failure text password=synthetic-secret bearer=synthetic-token', failureBody = 'private synthetic failure detail' } = {}, run) {
  const directory = await mkdtemp(join(tmpdir(), 'cypress-junit-test-'));
  const writeReport = async (filename, titles) => {
    const cases = titles.map((title) => {
      const state = failed.includes(title) ? `<failure type="${xml(failureType)}" message="${xml(failureMessage)}">${xml(failureBody)}</failure>`
        : skipped.includes(title) ? '<skipped/>' : '';
      return `<testcase classname="synthetic" name="${xml(title)}">${state}</testcase>`;
    }).join('');
    const failures = titles.filter((title) => failed.includes(title)).length;
    const skipCount = titles.filter((title) => skipped.includes(title)).length;
    await writeFile(join(directory, filename), `<testsuite tests="${titles.length}" failures="${failures}" errors="0" skipped="${skipCount}">${cases}</testsuite>`);
  };
  await writeReport('cypress-aaa.xml', scrolithaTitles);
  await writeReport('cypress-bbb.xml', composerTitles);
  try { return await run(directory); } finally { await rm(directory, { recursive: true, force: true }); }
}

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
  await withJUnitReports({}, async (reports) => {
    const pass = await createCypressDiagnosticSummary({ state: goodState(), cypressJUnitReports: reports });
    assert.equal(pass.decision, 'pass');
    assert.equal(pass.cypress.passed, 13);
    assert.equal(pass.cypress.reportStatus, 'complete');
  });

  const scenarios = [
    [goodState({ workingDirectoryMatchesWorkspace: false }), 'unexpected-working-directory'],
    [goodState({ previewHttpStatus: 0 }), 'readiness-timeout'],
    [goodState({ previewAlive: false, previewExitCode: 1 }), 'premature-process-exit'],
    [goodState({ proxyHttpStatus: 502 }), 'proxy-upstream-unreachable'],
    [goodState({ proxyAlive: false, proxyExitCode: 1 }), 'proxy-process-exit'],
    [goodState({ cypressStarted: false, cypressExitCode: null }), 'cypress-not-started'],
  ];
  for (const [state, expected] of scenarios) {
    const result = await createCypressDiagnosticSummary({ state });
    assert.equal(result.decision, 'fail');
    assert.ok([result.preview.classification, result.proxy.classification, result.cypress.classification].includes(expected));
  }
  await withJUnitReports({ failed: [composerTitles[0]] }, async (reports) => {
    const failed = await createCypressDiagnosticSummary({ state: goodState({ cypressExitCode: 1 }), cypressJUnitReports: reports });
    assert.equal(failed.decision, 'fail');
    assert.equal(failed.cypress.classification, 'cypress-tests-failed');
    assert.deepEqual(failed.cypress.failedTests, [{ id: 'composer.save-reload-discard', kind: 'assertion', location: null }]);
  });
});

test('summary contains only allowlisted diagnostic fields and excludes raw logs', async () => {
  await withJUnitReports({ failed: [composerTitles[0]] }, async (reports) => {
    const summary = await createCypressDiagnosticSummary({
      state: goodState({ proxyHttpStatus: 502, cypressExitCode: 1 }),
      previewLog: 'private-test-marker password=placeholder',
      proxyLog: 'private-test-marker bearer=placeholder',
      cypressJUnitReports: reports,
    });
    const serialized = JSON.stringify(summary);
    assert.doesNotMatch(serialized, /private-test-marker|password=|bearer=|not-for-output|synthetic failure text|synthetic-secret|synthetic-token/i);
    assert.equal(summary.proxy.classification, 'proxy-upstream-unreachable');
    assert.equal(summary.cypress.passed, 12);
    assert.deepEqual(summary.cypress.failedTests, [{ id: 'composer.save-reload-discard', kind: 'assertion', location: null }]);
  });
});

test('JUnit failure messages produce only fixed diagnostic categories', async () => {
  const cases = [
    ['AssertionError', 'Expected synthetic state to be valid password=private-value', 'assertion'],
    ['CypressError', 'Timed out retrying after 4000ms authorization=private-value', 'timeout'],
    ['CypressError', 'Request failed with ECONNREFUSED token=private-value', 'network'],
    ['CypressError', 'cy.get(\'[data-testid="composer"]\') failed password=synthetic-secret', 'cypress-command'],
    ['TypeError', 'Private synthetic exception detail', 'type-error'],
    ['OtherFailure', 'Unclassified synthetic detail', 'test-failure'],
  ];
  for (const [failureType, failureMessage, expectedKind] of cases) {
    await withJUnitReports({ failed: [composerTitles[0]], failureType, failureMessage }, async (reports) => {
      const summary = await createCypressDiagnosticSummary({
        state: goodState({ cypressExitCode: 1 }),
        cypressJUnitReports: reports,
      });
      assert.deepEqual(summary.cypress.failedTests, [{ id: 'composer.save-reload-discard', kind: expectedKind, location: null }]);
      const serialized = JSON.stringify(summary);
      assert.doesNotMatch(serialized, /private-value|private synthetic failure detail|Unclassified synthetic detail|authorization=|token=|synthetic-secret|data-testid/i);
    });
  }
});

test('JUnit failure bodies add fixed categories and prefer application locations over Cypress runner frames', async () => {
  const privateMarkers = 'password=body-secret token=body-token authorization=Bearer-body-secret';
  await withJUnitReports({
    failed: [composerTitles[0]],
    failureType: 'CypressError',
    failureMessage: 'CypressError',
    failureBody: `Request failed with ECONNREFUSED ${privateMarkers} at cypress/runner/cypress_runner.js:132830:4 at src/components/composer/composerDraftStore.ts:87:9`,
  }, async (reports) => {
    const summary = await createCypressDiagnosticSummary({
      state: goodState({ cypressExitCode: 1 }),
      cypressJUnitReports: reports,
    });
    assert.deepEqual(summary.cypress.failedTests, [{
      id: 'composer.save-reload-discard',
      kind: 'network',
      location: 'src/components/composer/composerDraftStore.ts:87',
    }]);
    assert.doesNotMatch(JSON.stringify(summary), /body-secret|body-token|Bearer-body-secret|cypress_runner/);
  });

  await withJUnitReports({
    failed: [composerTitles[1]],
    failureType: 'CypressError',
    failureMessage: 'CypressError',
    failureBody: `Timed out retrying after 5000ms ${privateMarkers}`,
  }, async (reports) => {
    const summary = await createCypressDiagnosticSummary({
      state: goodState({ cypressExitCode: 1 }),
      cypressJUnitReports: reports,
    });
    assert.equal(summary.cypress.failedTests[0].kind, 'timeout');
    assert.doesNotMatch(JSON.stringify(summary), /body-secret|body-token|Bearer-body-secret/);
  });

  await withJUnitReports({
    failed: [composerTitles[0]],
    failureType: 'CypressError',
    failureMessage: 'CypressError',
    failureBody: `Expected private marker to be visible ${privateMarkers}`,
  }, async (reports) => {
    const summary = await createCypressDiagnosticSummary({
      state: goodState({ cypressExitCode: 1 }),
      cypressJUnitReports: reports,
    });
    assert.equal(summary.cypress.failedTests[0].kind, 'assertion');
    assert.doesNotMatch(JSON.stringify(summary), /private marker|body-secret|body-token|Bearer-body-secret/);
  });

  await withJUnitReports({
    failed: [composerTitles[0]],
    failureType: 'CypressError',
    failureMessage: 'CypressError',
    failureBody: `cy.get('[data-testid="private"]') failed ${privateMarkers}`,
  }, async (reports) => {
    const summary = await createCypressDiagnosticSummary({
      state: goodState({ cypressExitCode: 1 }),
      cypressJUnitReports: reports,
    });
    assert.equal(summary.cypress.failedTests[0].kind, 'cypress-command');
    assert.doesNotMatch(JSON.stringify(summary), /data-testid|body-secret|body-token|Bearer-body-secret/);
  });
});

test('failure summaries retain only an allowlisted source path and line', async () => {
  await withJUnitReports({
    failed: [composerTitles[0]],
    failureType: 'ReferenceError',
    failureMessage: 'Private token=synthetic-value at src/components/ComposerShell.tsx:42:7',
  }, async (reports) => {
    const summary = await createCypressDiagnosticSummary({
      state: goodState({ cypressExitCode: 1 }),
      cypressJUnitReports: reports,
    });
    assert.deepEqual(summary.cypress.failedTests, [{
      id: 'composer.save-reload-discard',
      kind: 'reference-error',
      location: 'src/components/ComposerShell.tsx:42',
    }]);
    assert.doesNotMatch(JSON.stringify(summary), /synthetic-value|Private token/);
  });
});

test('missing, malformed, incomplete, skipped, and unrecognized private reports fail closed', async () => {
  const missing = await createCypressDiagnosticSummary({ state: goodState() });
  assert.equal(missing.decision, 'fail');
  assert.equal(missing.cypress.classification, 'cypress-report-invalid');
  assert.equal(missing.cypress.reportStatus, 'invalid');

  await withJUnitReports({ skipped: [composerTitles[1]] }, async (reports) => {
    const skipped = await createCypressDiagnosticSummary({ state: goodState(), cypressJUnitReports: reports });
    assert.equal(skipped.decision, 'fail');
    assert.equal(skipped.cypress.pending, 1);
  });

  await withJUnitReports({}, async (reports) => {
    await rm(join(reports, 'cypress-bbb.xml'));
    const incomplete = await createCypressDiagnosticSummary({ state: goodState(), cypressJUnitReports: reports });
    assert.equal(incomplete.cypress.reportStatus, 'invalid');

    await writeFile(join(reports, 'cypress-bbb.xml'), '<testsuite tests="1" failures="0" errors="0" skipped="0"><testcase name="unrecognized case"/></testsuite>');
    const unrecognized = await createCypressDiagnosticSummary({ state: goodState(), cypressJUnitReports: reports });
    assert.equal(unrecognized.cypress.reportStatus, 'invalid');
  });

  await withJUnitReports({}, async (reports) => {
    await writeFile(join(reports, 'cypress-ccc.xml'), '<!DOCTYPE x [<!ENTITY secret "private">]><testsuite tests="0"></testsuite>');
    const invalid = await createCypressDiagnosticSummary({ state: goodState(), cypressJUnitReports: reports });
    assert.equal(invalid.decision, 'fail');
    assert.equal(invalid.cypress.reportStatus, 'invalid');
  });
});
