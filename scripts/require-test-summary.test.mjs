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
  for (const output of [tap(), tap({ prefix: 'ℹ', tests: 54, pass: 54 }), tap({ prefix: 'â„¹' })]) {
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

test('Jest accepts only the exact reviewed guarded-suite skip baseline', async () => {
  const paths = [
    '/runner/backend/src/__tests__/profile.runtime-role.integration.test.ts',
    '/runner/backend/src/__tests__/community.financial-history.runtime.integration.test.ts',
  ];
  const guard = {
    numTotalTestSuites: 2, numPassedTestSuites: 0, numFailedTestSuites: 0, numPendingTestSuites: 2,
    numTotalTests: 3, numPassedTests: 0, numFailedTests: 0, numPendingTests: 3, numTodoTests: 0,
    testResults: paths.map((name, index) => ({
      name,
      status: 'pending',
      assertionResults: Array.from({ length: index + 1 }, () => ({ status: 'pending' })),
    })),
  };
  assert.equal((await run(guard, 'jest-guards')).status, 0);

  const altered = structuredClone(guard);
  altered.testResults[0].assertionResults[0].status = 'passed';
  assert.equal((await run(altered, 'jest-guards')).status, 1, 'guarded suite execution cannot be misreported as an expected skip');
  const extra = structuredClone(guard);
  extra.testResults.push({ name: '/backend/src/other.test.ts', assertionResults: [{ status: 'pending' }] });
  assert.equal((await run(extra, 'jest-guards')).status, 1);

  const aggregate = jestSummary({
    numTotalTests: 7, numPassedTests: 4, numPendingTests: 3,
    numTotalTestSuites: 4, numPassedTestSuites: 2, numPendingTestSuites: 2,
  });
  assert.equal((await run(jestOutput(aggregate), 'jest', guard)).status, 0);
  assert.equal((await run(jestOutput(jestSummary({ ...aggregate, numPendingTests: 4 })), 'jest', guard)).status, 1);
});
