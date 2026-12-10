import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const checker = fileURLToPath(new URL('./require-test-summary.mjs', import.meta.url));

async function run(output, format = 'node', guard = null) {
  const dir = await mkdtemp(join(tmpdir(), 'scrolith-test-summary-'));
  const path = join(dir, 'test-output.log');
  const guardPath = join(dir, 'guard.json');
  try {
    if (output !== null) await writeFile(path, typeof output === 'string' ? output : JSON.stringify(output));
    if (guard !== null) await writeFile(guardPath, JSON.stringify(guard));
    return spawnSync(process.execPath, [checker, path, format, ...(guard === null ? [] : [guardPath])], { encoding: 'utf8' });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

const tap = ({ prefix = '#', tests = 3, suites = 1, pass = 3, fail = 0, cancelled = 0, skipped = 0, todo = 0 } = {}) =>
  `${prefix} tests ${tests}\n${prefix} suites ${suites}\n${prefix} pass ${pass}\n${prefix} fail ${fail}\n${prefix} cancelled ${cancelled}\n${prefix} skipped ${skipped}\n${prefix} todo ${todo}\n`;

test('Node TAP accepts complete legacy and current reporter summaries', async () => {
  for (const output of [tap(), tap({ prefix: '\u2139', tests: 54, pass: 54 })]) {
    const pass = await run(output);
    assert.equal(pass.status, 0, pass.stderr);
  }
  const grouped = await run(`[node:test] src/one.test.ts\n${tap()}[node:test] src/two.test.ts\n${tap()}`);
  assert.equal(grouped.status, 0, grouped.stderr);
});

test('Node TAP accepts passing top-level tests when the reporter suite count is zero', async () => {
  const result = await run(tap({ suites: 0 }));
  assert.equal(result.status, 0, result.stderr);
});

test('Node TAP rejects missing, empty, inconsistent, skipped, todo, cancelled, and duplicate summaries', async () => {
  const invalid = [
    'no test output',
    tap({ tests: 0, pass: 0 }),
    tap({ tests: 3, pass: 2 }),
    tap({ tests: 3, pass: 2, fail: 1 }),
    tap({ tests: 3, pass: 2, cancelled: 1 }),
    tap({ tests: 3, pass: 2, skipped: 1 }),
    tap({ tests: 3, pass: 2, todo: 1 }),
    tap().replace('# suites 1\n', ''),
    tap().replace('# pass 3\n', '# pass -3\n'),
    `${tap()}${tap()}`,
    `${tap()}# tests 3\n`,
  ];
  for (const output of invalid) assert.equal((await run(output)).status, 1, output);
  assert.equal((await run(null)).status, 1);
  assert.equal(
    (await run(`[node:test] src/one.test.ts\n[node:test] src/two.test.ts\n${tap()}`)).status,
    1,
    'file markers must match summary groups',
  );
});

const jestSummary = (overrides = {}) => ({
  complete: true,
  numTotalTestSuites: 2,
  numPassedTestSuites: 2,
  numFailedTestSuites: 0,
  numPendingTestSuites: 0,
  numTotalTests: 4,
  numPassedTests: 4,
  numFailedTests: 0,
  numPendingTests: 0,
  numTodoTests: 0,
  execution: { groupsStarted: 2, groupsCompleted: 2, timedOutGroups: 0, unreadableGroups: 0 },
  ...overrides,
});

const guardReport = () => ({
  schemaVersion: 1,
  source: {
    rootSha: '4443d68e78064dcb03af64f622bb8503bcd8c52b',
    frontendGitlinkSha: '4ba640f1ce7eb5fd6eda81030d4567e0ca4feb9e',
  },
  jest: {
    numTotalTestSuites: 2, numPassedTestSuites: 0, numFailedTestSuites: 0, numPendingTestSuites: 2,
    numTotalTests: 12, numPassedTests: 0, numFailedTests: 0, numPendingTests: 12, numTodoTests: 0,
    testResults: [
      {
        name: '/runner/backend/src/__tests__/profile.runtime-role.integration.test.ts',
        status: 'pending',
        assertionResults: [
          'GET creates/reloads a profile and PUT persists editable fields with HTTP success',
          'language preference save and follow onboarding completion persist and reload under the narrow runtime role',
        ].map((title) => ({
          status: 'pending',
          title,
          ancestorTitles: ['authenticated profile save through the production server and runtime role'],
        })),
      },
      {
        name: '/runner/backend/src/__tests__/community.financial-history.runtime.integration.test.ts',
        status: 'pending',
        assertionResults: [
          'creator deletion archives paid ads, preserves payment evidence, and still deletes an unpaid draft',
          'synthetic signed ad-payment webhook updates only permitted settlement fields',
          'a creator delete archives when a payment row already exists on a draft ad',
          'the mounted admin ads API can moderate a paid ad without deleting its payment history',
          'unlike/re-like and post removal preserve Gcoin earning history',
          'account deletion soft-deactivates the user and retains their Gcoin actor reference',
          'Founding Partner admin routes preserve enabled flows and fail closed when money movement is disabled',
          'concurrent close and open-period writes preserve enabled behavior and fail closed when disabled',
          'actual server admin routes require JWT authentication and administrator authorization',
          'runtime-role HTTP integration requires explicit disposable-target approval',
        ].map((title) => ({
          status: 'pending',
          title,
          ancestorTitles: ['financial-history routes under the runtime database role'],
        })),
      },
    ],
  },
});

const jestOutput = (summary) =>
  `[jest] group 1/2: 2 files\n[jest] group 2/2: 1 files\n[jest] aggregate ${JSON.stringify(summary)}\n`;

test('Jest aggregate requires exact count accounting and complete unique group execution', async () => {
  const pass = await run(jestOutput(jestSummary()), 'jest');
  assert.equal(pass.status, 0, pass.stderr);
  const invalid = [
    jestSummary({ complete: false }),
    jestSummary({ numTotalTests: 0, numPassedTests: 0 }),
    jestSummary({ numTotalTestSuites: 0, numPassedTestSuites: 0, numTotalTests: 0, numPassedTests: 0 }),
    jestSummary({ numTotalTestSuites: 2, numPassedTestSuites: 0, numPendingTestSuites: 2 }),
    jestSummary({ numPassedTests: 3 }),
    jestSummary({ numFailedTests: 1 }),
    jestSummary({ numTodoTests: 1 }),
    jestSummary({ numPendingTests: 1 }),
    jestSummary({ numTotalTestSuites: 3 }),
    jestSummary({ execution: { groupsStarted: 2, groupsCompleted: 1, timedOutGroups: 0, unreadableGroups: 0 } }),
    jestSummary({ execution: { groupsStarted: 2, groupsCompleted: 2, timedOutGroups: 1, unreadableGroups: 0 } }),
  ];
  for (const summary of invalid) assert.equal((await run(jestOutput(summary), 'jest')).status, 1);
  assert.equal((await run(`${jestOutput(jestSummary())}${jestOutput(jestSummary())}`, 'jest')).status, 1, 'duplicate aggregate rejected');
  assert.equal((await run('[jest] aggregate {broken}\n', 'jest')).status, 1);
  assert.equal((await run('Jest produced no structured summary\n', 'jest')).status, 1);
});

test('Jest accepts only exact source-bound guarded suites and test identities', async () => {
  const guard = guardReport();
  assert.equal((await run(guard, 'jest-guards')).status, 0);

  const alteredTitle = structuredClone(guard);
  alteredTitle.jest.testResults[0].assertionResults[0].title = 'different test';
  assert.equal((await run(alteredTitle, 'jest-guards')).status, 1, 'guarded test identities are exact');
  const alteredStatus = structuredClone(guard);
  alteredStatus.jest.testResults[0].assertionResults[0].status = 'passed';
  assert.equal((await run(alteredStatus, 'jest-guards')).status, 1, 'guarded suite execution cannot be misreported as an expected skip');
  const unexpectedSuiteStatus = structuredClone(guard);
  unexpectedSuiteStatus.jest.testResults[0].status = 'passed';
  const safeSuiteStatus = await run(unexpectedSuiteStatus, 'jest-guards');
  assert.equal(safeSuiteStatus.status, 1);
  assert.match(safeSuiteStatus.stderr, /reason=suite-status observed_status=passed/);
  const unrecognizedSuiteStatus = structuredClone(guard);
  unrecognizedSuiteStatus.jest.testResults[0].status = 'synthetic-secret-marker';
  const safeUnknownStatus = await run(unrecognizedSuiteStatus, 'jest-guards');
  assert.equal(safeUnknownStatus.status, 1);
  assert.match(safeUnknownStatus.stderr, /reason=suite-status observed_status=other/);
  assert.doesNotMatch(`${safeUnknownStatus.stdout}${safeUnknownStatus.stderr}`, /synthetic-secret-marker/);
  const alteredSource = structuredClone(guard);
  alteredSource.source.rootSha = '0'.repeat(40);
  assert.equal((await run(alteredSource, 'jest-guards')).status, 1, 'guard baseline is bound to exact candidate SHA');
  const alteredFrontend = structuredClone(guard);
  alteredFrontend.source.frontendGitlinkSha = '0'.repeat(40);
  assert.equal((await run(alteredFrontend, 'jest-guards')).status, 1, 'guard baseline is bound to exact frontend gitlink');
  const extra = structuredClone(guard);
  extra.jest.testResults.push({ name: '/backend/src/other.test.ts', assertionResults: [{ status: 'pending' }] });
  assert.equal((await run(extra, 'jest-guards')).status, 1);
  const count = structuredClone(guard);
  count.jest.numPendingTests = 11;
  assert.equal((await run(count, 'jest-guards')).status, 1, 'a reduced pending count is rejected');
  for (const mutate of [
    (report) => { report.jest.numTotalTestSuites = -1; },
    (report) => { report.jest.numPassedTests = '0'; },
    (report) => { report.jest.numTodoTests = Number.NaN; },
    (report) => { report.jest.testResults[0].name = '/unexpected/profile.runtime-role.integration.test.ts'; },
    (report) => { report.jest.testResults[0].assertionResults[0].ancestorTitles = ['forged suite']; },
    (report) => { report.jest.testResults[1].assertionResults[0].ancestorTitles = ['financial-history routes under the runtime database role', ...Array(8).fill('nested suite')]; },
    (report) => { report.jest.numTotalTests = 11; },
  ]) {
    const malformed = structuredClone(guard);
    mutate(malformed);
    assert.equal((await run(malformed, 'jest-guards')).status, 1, 'guard report must preserve exact paths, identities, and valid counts');
  }

  const syntheticSecrets = structuredClone(guard);
  syntheticSecrets.jest.testResults[0].assertionResults[0].ancestorTitles = ['synthetic-secret-marker'];
  const diagnostic = await run(syntheticSecrets, 'jest-guards');
  assert.equal(diagnostic.status, 1);
  assert.match(diagnostic.stderr, /reason=assertion-ancestry/);
  assert.doesNotMatch(`${diagnostic.stdout}${diagnostic.stderr}`, /synthetic-secret-marker|4443d68|4ba640f/i);

  const exactNestedSuite = structuredClone(guard);
  exactNestedSuite.jest.testResults[1].assertionResults[0].ancestorTitles.push('expected nested group');
  const nestedDiagnostic = await run(exactNestedSuite, 'jest-guards');
  assert.equal(nestedDiagnostic.status, 0, nestedDiagnostic.stderr);

  const unrelatedNestedSuite = structuredClone(guard);
  unrelatedNestedSuite.jest.testResults[1].assertionResults[0].ancestorTitles = ['unrelated root', 'financial-history routes under the runtime database role'];
  const unrelatedDiagnostic = await run(unrelatedNestedSuite, 'jest-guards');
  assert.equal(unrelatedDiagnostic.status, 1);
  assert.match(unrelatedDiagnostic.stderr, /reason=assertion-ancestry root_matches=false/);
  assert.doesNotMatch(`${unrelatedDiagnostic.stdout}${unrelatedDiagnostic.stderr}`, /unrelated root/);

  const aggregate = jestSummary({
    numTotalTests: 16, numPassedTests: 4, numPendingTests: 12,
    numTotalTestSuites: 4, numPassedTestSuites: 2, numPendingTestSuites: 2,
  });
  assert.equal((await run(jestOutput(aggregate), 'jest', guard)).status, 0);
  assert.equal((await run(jestOutput(jestSummary({ ...aggregate, numPendingTests: 13 })), 'jest', guard)).status, 1);
  const badBound = structuredClone(guard);
  badBound.jest.numPendingTestSuites = -1;
  assert.equal((await run(jestOutput(aggregate), 'jest', badBound)).status, 1, 'aggregate cannot trust an invalid bound guard report');
  assert.equal((await run(jestOutput(aggregate), 'jest')).status, 1, 'pending tests are never allowed without a bound guard report');
});

test('Jest guard accepts only the exact non-executed skipped status reported for guarded suites', async () => {
  const guard = guardReport();
  for (const result of guard.jest.testResults) result.status = 'skipped';
  const accepted = await run(guard, 'jest-guards');
  assert.equal(accepted.status, 0, accepted.stderr);
  assert.match(accepted.stdout, /suites=2 guarded_tests=12 approval_marker=unset decision=reviewed-nonexecution/);

  const skippedAssertions = structuredClone(guard);
  for (const result of skippedAssertions.jest.testResults) {
    result.status = 'skipped';
    for (const assertion of result.assertionResults) assertion.status = 'skipped';
  }
  const acceptedSkippedAssertions = await run(skippedAssertions, 'jest-guards');
  assert.equal(acceptedSkippedAssertions.status, 0, acceptedSkippedAssertions.stderr);

  const aggregate = jestSummary({
    numTotalTests: 16, numPassedTests: 4, numPendingTests: 12,
    numTotalTestSuites: 4, numPassedTestSuites: 2, numPendingTestSuites: 2,
  });
  const acceptedAggregate = await run(jestOutput(aggregate), 'jest', skippedAssertions);
  assert.equal(acceptedAggregate.status, 0, acceptedAggregate.stderr);
  assert.match(acceptedAggregate.stdout, /reviewed_guarded_tests=12 decision=pass/);

  const executedAssertion = structuredClone(guard);
  executedAssertion.jest.testResults[0].assertionResults[0].status = 'passed';
  assert.equal((await run(executedAssertion, 'jest-guards')).status, 1, 'a skipped suite cannot contain an executed assertion');

  const reducedIdentitySet = structuredClone(guard);
  reducedIdentitySet.jest.testResults[1].assertionResults.pop();
  assert.equal((await run(reducedIdentitySet, 'jest-guards')).status, 1, 'the exact guarded test inventory is required');

  const arbitrarySuite = structuredClone(guard);
  arbitrarySuite.jest.testResults[0].name = '/runner/backend/src/__tests__/unreviewed.integration.test.ts';
  assert.equal((await run(arbitrarySuite, 'jest-guards')).status, 1, 'a skip count cannot authorize another suite');
});
