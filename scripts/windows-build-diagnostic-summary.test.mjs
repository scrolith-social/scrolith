import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { summarizeWindowsBuild } from './windows-build-diagnostic-summary.mjs';

test('Windows build diagnostics keep only fixed phase status and safe classifications', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'windows-build-log-test-'));
  try {
    const privateMarkers = 'password=private-value token=private-token authorization=Bearer-private';
    const failedLog = join(directory, 'private.log');
    const passedLog = join(directory, 'passed.log');
    await writeFile(failedLog, `Error: icon must be at least 256x256, provided: 128x128 ${privateMarkers}\n`);
    await writeFile(passedLog, `build completed ${privateMarkers}\n`);
    const summary = await summarizeWindowsBuild({
      schemaVersion: 1,
      sourceSha: 'A'.repeat(40),
      phases: [
        { name: 'native-rebuild', exitCode: 0, logPath: passedLog },
        { name: 'nsis-package', exitCode: 1, logPath: failedLog },
        { name: 'portable-package', exitCode: null, logPath: join(directory, 'not-run.log') },
      ],
    });
    assert.deepEqual(summary, {
      schemaVersion: 1,
      sourceSha: 'a'.repeat(40),
      overall: 'failed',
      phases: [
        { name: 'native-rebuild', status: 'passed', exitCode: 0, classifications: [] },
        { name: 'nsis-package', status: 'failed', exitCode: 1, classifications: ['icon-size'] },
        { name: 'portable-package', status: 'not-run', exitCode: null, classifications: ['not-run'] },
      ],
    });
    assert.doesNotMatch(JSON.stringify(summary), /private-value|private-token|Bearer-private|private\.log|windows-build-log-test/);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test('Windows build diagnostics reject arbitrary phases and unbound source inputs', async () => {
  const base = {
    schemaVersion: 1,
    sourceSha: 'a'.repeat(40),
    phases: [
      { name: 'native-rebuild', exitCode: 0, logPath: 'unused' },
      { name: 'nsis-package', exitCode: 0, logPath: 'unused' },
      { name: 'portable-package', exitCode: 0, logPath: 'unused' },
    ],
  };
  await assert.rejects(summarizeWindowsBuild({ ...base, sourceSha: 'not-a-sha' }), /invalid diagnostic input/);
  await assert.rejects(summarizeWindowsBuild({ ...base, phases: [...base.phases.slice(0, 2), { name: 'arbitrary', exitCode: 1, logPath: 'unused' }] }), /invalid phase identity/);
});

test('Windows build diagnostics do not infer a cause from a failed command name alone', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'windows-build-unknown-test-'));
  try {
    const failedLog = join(directory, 'private.log');
    await writeFile(failedLog, 'npm run desktop:dist:nsis electron-builder synthetic-unclassified-failure\n');
    const summary = await summarizeWindowsBuild({
      schemaVersion: 1,
      sourceSha: 'b'.repeat(40),
      phases: [
        { name: 'native-rebuild', exitCode: 0, logPath: failedLog },
        { name: 'nsis-package', exitCode: 1, logPath: failedLog },
        { name: 'portable-package', exitCode: null, logPath: failedLog },
      ],
    });
    assert.deepEqual(summary.phases[1].classifications, ['unclassified']);
    assert.doesNotMatch(JSON.stringify(summary), /synthetic-unclassified-failure|private\.log/);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
