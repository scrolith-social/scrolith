import { readFile } from 'node:fs/promises';

const [reportPath, format, guardPath] = process.argv.slice(2);

const reviewedGuardSource = Object.freeze({
  rootSha: '4443d68e78064dcb03af64f622bb8503bcd8c52b',
  frontendGitlinkSha: '4ba640f1ce7eb5fd6eda81030d4567e0ca4feb9e',
});
const reviewedGuardSuites = new Map([
  ['src/__tests__/profile.runtime-role.integration.test.ts', {
    // Jest's JSON reporter records an empty ancestorTitles array for these
    // tests when their source-bound describe.skip wrapper is active. This was
    // confirmed in the exact candidate run; keep the observed shape exact.
    ancestorTitles: [],
    tests: [
      'GET creates/reloads a profile and PUT persists editable fields with HTTP success',
      'language preference save and follow onboarding completion persist and reload under the narrow runtime role',
    ],
  }],
  ['src/__tests__/community.financial-history.runtime.integration.test.ts', {
    ancestorTitles: [],
    tests: [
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
    ],
  }],
]);

function fail(message) {
  console.error(`test execution gate failed: ${message}`);
  process.exit(1);
}

if (!reportPath || !['node', 'jest', 'jest-guards'].includes(format)) {
  fail('expected an output path and format "node", "jest", or "jest-guards"');
}

async function readJson(path, description) {
  try {
    return JSON.parse(await readFile(path, 'utf8'));
  } catch {
    fail(`${description} is missing, unreadable, or malformed`);
  }
}

const safeCount = (value) => Number.isSafeInteger(value) && value >= 0;
const allowedJestSuiteStatuses = new Set(['pending', 'passed', 'failed', 'skipped', 'todo', 'missing', 'other']);

function safeJestSuiteStatus(value) {
  if (typeof value !== 'string') return 'missing';
  return allowedJestSuiteStatuses.has(value) ? value : 'other';
}

function validateGuardReport(bound) {
  if (bound?.schemaVersion !== 1) return { error: 'schema-version' };
  if (
    bound?.source?.rootSha !== reviewedGuardSource.rootSha ||
    bound?.source?.frontendGitlinkSha !== reviewedGuardSource.frontendGitlinkSha
  ) return { error: 'source-binding' };
  const report = bound.jest;
  const expected = new Set(reviewedGuardSuites.keys());
  const results = report?.testResults;
  const countFields = [
    'numTotalTestSuites', 'numPassedTestSuites', 'numFailedTestSuites', 'numPendingTestSuites',
    'numTotalTests', 'numPassedTests', 'numFailedTests', 'numPendingTests', 'numTodoTests',
  ];
  if (!Array.isArray(results) || results.length !== expected.size || !report) return { error: 'suite-count' };
  if (countFields.some((field) => !safeCount(report[field]))) return { error: 'count-fields' };
  const seen = new Set();
  let guardedTests = 0;
  for (const result of results) {
    const path = String(result?.name || '').replaceAll('\\', '/');
    const match = [...expected].find((candidate) => path === candidate || path.endsWith(`/${candidate}`));
    if (!match) return { error: 'suite-identity' };
    if (seen.has(match)) return { error: 'duplicate-suite' };
    seen.add(match);
    const contract = reviewedGuardSuites.get(match);
    const assertions = result.assertionResults;
    // Jest marks a suite wrapped in describe.skip as "skipped", while the
    // aggregate report counts those unexecuted assertions as pending. Accept
    // only these two non-executed states for the exact source-bound suite and
    // test identities below.
    if (!['pending', 'skipped'].includes(result.status)) {
      return { error: 'suite-status', observedStatus: safeJestSuiteStatus(result.status) };
    }
    if (!Array.isArray(assertions)) return { error: 'assertion-list' };
    if (assertions.length !== contract.tests.length) return { error: 'assertion-count' };
    for (let index = 0; index < contract.tests.length; index += 1) {
      const assertion = assertions[index];
      if (
        assertion?.title !== contract.tests[index]
      ) return { error: 'assertion-identity' };
      if (!['pending', 'skipped'].includes(assertion?.status)) return { error: 'assertion-status' };
      // For a skipped suite, Jest omits describe ancestry in assertionResults.
      // Bind the allowance to the exact source-pinned suite path and test title,
      // and require the observed empty ancestry shape. A non-empty ancestry is
      // rejected so a changed or forged nesting structure cannot inherit the
      // pending-test allowance.
      const ancestry = assertion?.ancestorTitles;
      if (
        !Array.isArray(ancestry) ||
        JSON.stringify(ancestry) !== JSON.stringify(contract.ancestorTitles) ||
        ancestry.some((title) => typeof title !== 'string' || title.length < 1 || title.length > 256 || title.trim() !== title)
      ) {
        return {
          error: 'assertion-ancestry',
          ancestryMatches: Array.isArray(ancestry) && JSON.stringify(ancestry) === JSON.stringify(contract.ancestorTitles),
          ancestryDepth: Array.isArray(ancestry) ? ancestry.length : 0,
        };
      }
    }
    guardedTests += assertions.length;
  }
  if (
    seen.size !== expected.size ||
    report.numTotalTestSuites !== expected.size || report.numPassedTestSuites !== 0 ||
    report.numFailedTestSuites !== 0 || report.numPendingTestSuites !== expected.size ||
    report.numTotalTests !== guardedTests || report.numPassedTests !== 0 ||
    report.numFailedTests !== 0 || report.numPendingTests !== guardedTests ||
    report.numTodoTests !== 0
  ) return { error: 'summary-counts' };
  if (guardedTests !== 12) return { error: 'guarded-total' };
  return { suites: expected.size, tests: guardedTests };
}

function validateJestCounts(summary, { allowPending = 0, allowPendingSuites = 0 } = {}) {
  const fields = [
    'numTotalTestSuites', 'numPassedTestSuites', 'numFailedTestSuites', 'numPendingTestSuites',
    'numTotalTests', 'numPassedTests', 'numFailedTests', 'numPendingTests', 'numTodoTests',
  ];
  if (!summary || fields.some((field) => !safeCount(summary[field]))) return false;
  if (
    summary.numTotalTests !== summary.numPassedTests + summary.numFailedTests + summary.numPendingTests + summary.numTodoTests ||
    summary.numTotalTestSuites !== summary.numPassedTestSuites + summary.numFailedTestSuites + summary.numPendingTestSuites ||
    summary.numTotalTestSuites < 1 ||
    summary.numPassedTestSuites < 1 ||
    summary.numPassedTests < 1 ||
    summary.numFailedTests !== 0 ||
    summary.numPendingTests !== allowPending ||
    summary.numPendingTestSuites !== allowPendingSuites ||
    summary.numTodoTests !== 0
  ) return false;
  return true;
}

if (format === 'node') {
  const output = await readFile(reportPath, 'utf8').catch(() => fail('captured test output is missing or unreadable'));
  const parsedSummaries = [];
  let current;
  const prefixes = /^(?:#|\u2139)\s+(tests|suites|pass|fail|cancelled|skipped|todo)\s+(-?\d+)\s*$/u;
  for (const line of output.split(/\r?\n/)) {
    const match = line.match(prefixes);
    if (!match) continue;
    const [, key, raw] = match;
    if (key === 'tests') {
      if (current) parsedSummaries.push(current);
      current = Object.create(null);
    }
    if (!current || Object.hasOwn(current, key)) fail('Node TAP summary is duplicate or out of order');
    current[key] = Number(raw);
  }
  if (current) parsedSummaries.push(current);

  const required = ['tests', 'suites', 'pass', 'fail', 'cancelled', 'skipped', 'todo'];
  for (const summary of parsedSummaries) {
    if (required.some((key) => !safeCount(summary[key]))) fail('Node TAP summary is incomplete or contains invalid counts');
    if (summary.tests !== summary.pass + summary.fail + summary.cancelled + summary.skipped + summary.todo) {
      fail('Node TAP test totals are inconsistent');
    }
    // Node's TAP reporter legitimately reports zero suites when tests are top-level.
    // Require executed and passing tests; suite metadata must still be present and valid.
    if (summary.tests < 1 || summary.pass < 1 || summary.fail || summary.cancelled || summary.skipped || summary.todo) {
      fail('Node TAP output reports no passed tests or contains failed, cancelled, skipped, or todo tests');
    }
  }

  const discoveredFiles = [...output.matchAll(/^\[node:test\] .+$/gm)].length;
  if (parsedSummaries.length < 1 || parsedSummaries.length !== (discoveredFiles || 1)) {
    fail('Node test output does not contain exactly one complete summary per invoked test group');
  }
  const totals = parsedSummaries.reduce((result, summary) => {
    for (const [key, value] of Object.entries(summary)) result[key] = (result[key] || 0) + value;
    return result;
  }, {});
  console.log(`node_test_summary tests=${totals.tests} passed=${totals.pass} suites=${totals.suites} failed=0 skipped=0 cancelled=0 todo=0 decision=pass`);
} else if (format === 'jest-guards') {
  const bound = await readJson(reportPath, 'source-bound Jest guarded-suite report');
  const guard = validateGuardReport(bound);
  if (guard.error) {
    const statusDetail = guard.observedStatus ? ` observed_status=${guard.observedStatus}` : '';
    const ancestryDetail = guard.error === 'assertion-ancestry'
      ? ` ancestry_matches=${guard.ancestryMatches} depth=${guard.ancestryDepth}`
      : '';
    fail(`guard baseline is invalid reason=${guard.error}${statusDetail}${ancestryDetail}`);
  }
  console.log(`jest_guard_disposition suites=${guard.suites} guarded_tests=${guard.tests} approval_marker=unset decision=reviewed-nonexecution`);
} else {
  const output = await readFile(reportPath, 'utf8').catch(() => fail('captured Jest output is missing or unreadable'));
  const lines = output.split(/\r?\n/).filter((line) => line.startsWith('[jest] aggregate '));
  if (lines.length !== 1) fail('Jest output must contain exactly one aggregate summary');

  let summary;
  try {
    summary = JSON.parse(lines[0].slice('[jest] aggregate '.length));
  } catch {
    fail('Jest aggregate summary is malformed');
  }
  const execution = summary?.execution;
  const groupLines = [...output.matchAll(/^\[jest\] group (\d+)\/(\d+): (\d+) files$/gm)];
  if (
    summary?.complete !== true ||
    !execution ||
    !safeCount(execution.groupsStarted) || execution.groupsStarted < 1 ||
    !safeCount(execution.groupsCompleted) ||
    !safeCount(execution.timedOutGroups) || execution.timedOutGroups !== 0 ||
    !safeCount(execution.unreadableGroups) || execution.unreadableGroups !== 0 ||
    execution.groupsCompleted !== execution.groupsStarted ||
    groupLines.length !== execution.groupsStarted ||
    groupLines.some((match, index) => Number(match[1]) !== index + 1 || Number(match[2]) !== execution.groupsStarted || Number(match[3]) < 1)
  ) fail('Jest output reports incomplete, duplicated, malformed, or inconsistent group execution');

  let guardCounts = { tests: 0, suites: 0 };
  if (guardPath) {
    const guards = await readJson(guardPath, 'source-bound Jest guard baseline');
    const guard = validateGuardReport(guards);
    if (guard.error) fail(`reviewed Jest guard baseline is invalid reason=${guard.error}`);
    guardCounts = { tests: guard.tests, suites: guard.suites };
  }
  if (!validateJestCounts(summary, { allowPending: guardCounts.tests, allowPendingSuites: guardCounts.suites })) {
    fail('Jest aggregate counts are missing, inconsistent, empty, or contain unexpected failures/skips');
  }
  console.log(`jest_test_summary tests=${summary.numTotalTests} passed=${summary.numPassedTests} suites=${summary.numTotalTestSuites} groups=${execution.groupsCompleted} reviewed_guarded_tests=${guardCounts.tests} decision=pass`);
}
