import { readFile } from 'node:fs/promises';

const [reportPath, format, guardPath] = process.argv.slice(2);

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
  const prefixes = /^(?:#|ℹ|â„¹)\s+(tests|suites|pass|fail|cancelled|skipped|todo)\s+(-?\d+)\s*$/u;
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
  const report = await readJson(reportPath, 'Jest guarded-suite report');
  const expected = new Set([
    'src/__tests__/profile.runtime-role.integration.test.ts',
    'src/__tests__/community.financial-history.runtime.integration.test.ts',
  ]);
  const results = report?.testResults;
  if (!Array.isArray(results) || results.length !== expected.size) fail('guard report must contain exactly the two reviewed runtime-role suites');
  const seen = new Set();
  let pendingTests = 0;
  for (const result of results) {
    const path = String(result?.name || '').replaceAll('\\', '/');
    const match = [...expected].find((candidate) => path.endsWith(candidate));
    if (!match || seen.has(match)) fail('guard report contains an unexpected or duplicate suite');
    seen.add(match);
    const assertions = result.assertionResults;
    if (!Array.isArray(assertions) || assertions.length < 1 || assertions.some((assertion) => assertion.status !== 'pending')) {
      fail('guarded suite did not remain entirely in its reviewed pending state');
    }
    pendingTests += assertions.length;
  }
  if (
    seen.size !== expected.size ||
    report.numTotalTestSuites !== expected.size ||
    report.numPendingTestSuites !== expected.size ||
    report.numPassedTestSuites !== 0 ||
    report.numFailedTestSuites !== 0 ||
    report.numTotalTests !== pendingTests ||
    report.numPendingTests !== pendingTests ||
    report.numPassedTests !== 0 ||
    report.numFailedTests !== 0 ||
    report.numTodoTests !== 0 ||
    pendingTests < 1
  ) fail('guarded-suite pending counts do not match the reviewed files');
  console.log(`jest_guard_disposition suites=${expected.size} pending_tests=${pendingTests} approval_marker=unset decision=reviewed-guarded-skip`);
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
    const guards = await readJson(guardPath, 'reviewed Jest guard baseline');
    if (
      !safeCount(guards.numPendingTests) || !safeCount(guards.numPendingTestSuites) ||
      guards.numPendingTests < 1 || guards.numPendingTestSuites !== 2 ||
      guards.numPassedTests !== 0 || guards.numFailedTests !== 0 || guards.numTodoTests !== 0
    ) fail('reviewed Jest guard baseline is invalid');
    guardCounts = { tests: guards.numPendingTests, suites: guards.numPendingTestSuites };
  }
  if (!validateJestCounts(summary, { allowPending: guardCounts.tests, allowPendingSuites: guardCounts.suites })) {
    fail('Jest aggregate counts are missing, inconsistent, empty, or contain unexpected failures/skips');
  }
  console.log(`jest_test_summary tests=${summary.numTotalTests} passed=${summary.numPassedTests} suites=${summary.numTotalTestSuites} groups=${execution.groupsCompleted} reviewed_guard_skips=${guardCounts.tests} decision=pass`);
}
