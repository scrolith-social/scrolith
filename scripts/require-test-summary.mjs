import { readFile } from 'node:fs/promises';

const [reportPath, format] = process.argv.slice(2);

function fail(message) {
  console.error(`test execution gate failed: ${message}`);
  process.exit(1);
}

if (!reportPath || !['node', 'jest'].includes(format)) {
  fail('expected an output path and format "node" or "jest"');
}

let output;
try {
  output = await readFile(reportPath, 'utf8');
} catch {
  fail('captured test output is missing or unreadable');
}

if (format === 'node') {
  // Node's TAP reporter changed summary prefixes from `#` to `ℹ` in newer
  // releases. Accept both exact summary forms while still requiring a complete,
  // internally consistent non-empty result.
  const summaries = [...output.matchAll(/^(?:#|ℹ)\s+(tests|pass|fail)\s+(\d+)\s*$/gm)];
  const counts = summaries.reduce((result, match) => {
    const key = match[1];
    result[key].push(Number(match[2]));
    return result;
  }, { tests: [], pass: [], fail: [] });
  const total = counts.tests.reduce((sum, count) => sum + count, 0);
  const passed = counts.pass.reduce((sum, count) => sum + count, 0);
  const failed = counts.fail.reduce((sum, count) => sum + count, 0);
  const discoveredFiles = [...output.matchAll(/^\[node:test\] .+$/gm)].length;
  if (
    !counts.tests.length ||
    counts.tests.length !== counts.pass.length ||
    counts.tests.length !== counts.fail.length ||
    ![total, passed, failed].every(Number.isSafeInteger) ||
    total < 1 ||
    passed + failed !== total ||
    failed !== 0 ||
    (discoveredFiles > 0 && discoveredFiles !== counts.tests.length)
  ) {
    fail('Node test output has no complete, nonzero successful TAP summary');
  }
  console.log(`node_test_summary tests=${total} passed=${passed} failed=${failed} decision=pass`);
} else {
  const lines = output.split(/\r?\n/).filter((line) => line.startsWith('[jest] aggregate '));
  if (!lines.length) fail('Jest aggregate summary is absent');

  let summary;
  try {
    summary = JSON.parse(lines.at(-1).slice('[jest] aggregate '.length));
  } catch {
    fail('Jest aggregate summary is malformed');
  }

  const execution = summary?.execution;
  if (
    summary?.complete !== true ||
    !execution ||
    !Number.isSafeInteger(execution.groupsStarted) || execution.groupsStarted < 1 ||
    execution.groupsCompleted !== execution.groupsStarted ||
    execution.timedOutGroups !== 0 ||
    execution.unreadableGroups !== 0 ||
    !Number.isSafeInteger(summary.numTotalTests) || summary.numTotalTests < 1 ||
    summary.numFailedTests !== 0
  ) {
    fail('Jest output reports incomplete execution, zero tests, failures, or missing groups');
  }
  console.log(`jest_test_summary tests=${summary.numTotalTests} suites=${summary.numTotalTestSuites} groups=${execution.groupsCompleted} decision=pass`);
}
