import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const checker = fileURLToPath(new URL('./require-test-summary.mjs', import.meta.url));

async function run(output, format = 'node') {
  const dir = await mkdtemp(join(tmpdir(), 'scrolith-test-summary-'));
  const path = join(dir, 'test-output.log');
  try {
    if (output !== null) await writeFile(path, output);
    return spawnSync(process.execPath, [checker, path, format], { encoding: 'utf8' });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

test('Node TAP summary requires at least one executed test and zero failures', async () => {
  const pass = await run('# tests 3\n# pass 3\n# fail 0\n');
  assert.equal(pass.status, 0, pass.stderr);
  for (const invalid of ['no test output', '# tests 0\n# pass 0\n# fail 0\n', '# tests 1\n# pass 0\n# fail 1\n']) {
    assert.equal((await run(invalid)).status, 1);
  }
  assert.equal((await run(null)).status, 1);
});

test('Jest aggregate summary must be complete, nonempty, and failure-free', async () => {
  const valid = {
    complete: true,
    numTotalTests: 4,
    numFailedTests: 0,
    numTotalTestSuites: 2,
    execution: { groupsStarted: 2, groupsCompleted: 2, timedOutGroups: 0, unreadableGroups: 0 },
  };
  const pass = await run(`[jest] aggregate ${JSON.stringify(valid)}\n`, 'jest');
  assert.equal(pass.status, 0, pass.stderr);

  const invalidSummaries = [
    { ...valid, complete: false },
    { ...valid, numTotalTests: 0 },
    { ...valid, numFailedTests: 1 },
    { ...valid, execution: { ...valid.execution, timedOutGroups: 1 } },
  ];
  for (const summary of invalidSummaries) {
    assert.equal((await run(`[jest] aggregate ${JSON.stringify(summary)}\n`, 'jest')).status, 1);
  }
  assert.equal((await run('Jest produced no structured summary\n', 'jest')).status, 1);
});
