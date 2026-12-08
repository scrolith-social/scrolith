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
  const testCounts = [...output.matchAll(/^# tests (\d+)\s*$/gm)].map((match) => Number(match[1]));
  const failCounts = [...output.matchAll(/^# fail (\d+)\s*$/gm)].map((match) => Number(match[1]));
  const total = testCounts.reduce((sum, count) => sum + count, 0);
  const failed = failCounts.reduce((sum, count) => sum + count, 0);
  const discoveredFiles = [...output.matchAll(/^\[node:test\] .+$/gm)].length;
  if (
    !testCounts.length ||
    testCounts.length !== failCounts.length ||
    !Number.isSafeInteger(total) ||
    total < 1 ||
    failed !== 0 ||
    (discoveredFiles > 0 && discoveredFiles !== testCounts.length)
  ) {
    fail('Node test output has no nonzero successful TAP summary');
  }
  console.log(`node_test_summary tests=${total} failed=${failed} decision=pass`);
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
