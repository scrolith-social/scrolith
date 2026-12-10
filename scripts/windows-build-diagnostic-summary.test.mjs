import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { fallbackWindowsBuildSummary, fallbackWindowsBuildSummaryForSource, summarizeWindowsBuild } from './windows-build-diagnostic-summary.mjs';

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

test('Windows build diagnostics preserve valid signed Windows process exit codes', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'windows-build-exit-code-test-'));
  try {
    const privateLog = join(directory, 'private.log');
    await writeFile(privateLog, 'private diagnostic content must not be copied');
    const summary = await summarizeWindowsBuild({
      schemaVersion: 1,
      sourceSha: '9'.repeat(40),
      phases: [
        { name: 'native-rebuild', exitCode: -1073741819, logPath: privateLog },
        { name: 'nsis-package', exitCode: 0, logPath: privateLog },
        { name: 'portable-package', exitCode: null, logPath: privateLog },
      ],
    });
    assert.deepEqual(summary.phases, [
      { name: 'native-rebuild', status: 'failed', exitCode: -1073741819, classifications: ['unclassified'] },
      { name: 'nsis-package', status: 'passed', exitCode: 0, classifications: [] },
      { name: 'portable-package', status: 'not-run', exitCode: null, classifications: ['not-run'] },
    ]);
    assert.doesNotMatch(JSON.stringify(summary), /private diagnostic content|private\.log|windows-build-exit-code-test/);
    await assert.rejects(summarizeWindowsBuild({
      schemaVersion: 1,
      sourceSha: '9'.repeat(40),
      phases: [
        { name: 'native-rebuild', exitCode: -0x80000001, logPath: privateLog },
        { name: 'nsis-package', exitCode: 0, logPath: privateLog },
        { name: 'portable-package', exitCode: null, logPath: privateLog },
      ],
    }), /invalid phase exit code/);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test('Windows build diagnostics report a process launch failure without exposing exception details', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'windows-build-launch-failure-'));
  try {
    const privateMarker = 'password=private-value token=private-token';
    const logPath = join(directory, 'private.log');
    await writeFile(logPath, `process launch failed ${privateMarker}\n`);
    const input = {
      schemaVersion: 1,
      sourceSha: 'b'.repeat(40),
      phases: [
        { name: 'native-rebuild', exitCode: null, launchFailure: true, logPath },
        { name: 'nsis-package', exitCode: null, launchFailure: false, logPath },
        { name: 'portable-package', exitCode: null, launchFailure: false, logPath },
      ],
    };
    const summary = await summarizeWindowsBuild(input);
    assert.equal(summary.overall, 'failed');
    assert.deepEqual(summary.phases, [
      { name: 'native-rebuild', status: 'failed', exitCode: null, classifications: ['process-launch-failure'] },
      { name: 'nsis-package', status: 'not-run', exitCode: null, classifications: ['not-run'] },
      { name: 'portable-package', status: 'not-run', exitCode: null, classifications: ['not-run'] },
    ]);
    const fallback = fallbackWindowsBuildSummary(input);
    assert.deepEqual(fallback.phases, summary.phases);
    assert.doesNotMatch(JSON.stringify({ summary, fallback }), /private-value|private-token|password=|private\.log/);
    await assert.rejects(summarizeWindowsBuild({ ...input, phases: [{ ...input.phases[0], launchFailure: 'yes' }, ...input.phases.slice(1)] }), /invalid phase launch status/);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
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

test('Windows diagnostic fallback preserves source-bound phase status without raw paths or inferred causes', () => {
  const privateMarker = 'password=private-value token=private-token';
  const summary = fallbackWindowsBuildSummary({
    schemaVersion: 1,
    sourceSha: 'C'.repeat(40),
    phases: [
      { name: 'native-rebuild', exitCode: 0, logPath: `C:\\private\\${privateMarker}.log` },
      { name: 'nsis-package', exitCode: 1, logPath: `C:\\private\\${privateMarker}.log` },
      { name: 'portable-package', exitCode: null, logPath: `C:\\private\\${privateMarker}.log` },
    ],
  });
  assert.deepEqual(summary, {
    schemaVersion: 1,
    sourceSha: 'c'.repeat(40),
    overall: 'failed',
    diagnosticStatus: 'fallback_unclassified',
    phases: [
      { name: 'native-rebuild', status: 'passed', exitCode: 0, classifications: [] },
      { name: 'nsis-package', status: 'failed', exitCode: 1, classifications: ['unclassified'] },
      { name: 'portable-package', status: 'not-run', exitCode: null, classifications: ['not-run'] },
    ],
  });
  assert.doesNotMatch(JSON.stringify(summary), /private-value|private-token|C:\\\\private/);
  assert.throws(() => fallbackWindowsBuildSummary({ schemaVersion: 1, sourceSha: 'invalid', phases: [] }), /invalid diagnostic input/);
});

test('Windows diagnostic fallback CLI writes only the validated unclassified summary', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'windows-build-fallback-cli-'));
  try {
    const inputPath = join(directory, 'input.json');
    const outputPath = join(directory, 'summary.json');
    const privateMarker = 'password=private-value';
    await writeFile(inputPath, JSON.stringify({
      schemaVersion: 1,
      sourceSha: 'D'.repeat(40),
      phases: [
        { name: 'native-rebuild', exitCode: 0, logPath: join(directory, `${privateMarker}.log`) },
        { name: 'nsis-package', exitCode: 1, logPath: join(directory, `${privateMarker}.log`) },
        { name: 'portable-package', exitCode: null, logPath: join(directory, `${privateMarker}.log`) },
      ],
    }));
    const stdout = execFileSync(process.execPath, [
      fileURLToPath(new URL('./windows-build-diagnostic-summary.mjs', import.meta.url)),
      '--fallback', inputPath, outputPath,
    ], { encoding: 'utf8' });
    const summary = JSON.parse(await readFile(outputPath, 'utf8'));
    assert.equal(summary.diagnosticStatus, 'fallback_unclassified');
    assert.equal(summary.sourceSha, 'd'.repeat(40));
    assert.deepEqual(summary.phases.map((phase) => phase.classifications), [[], ['unclassified'], ['not-run']]);
    assert.doesNotMatch(`${stdout}${JSON.stringify(summary)}`, /private-value|password=|\.log/);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test('source-only Windows fallback writes a fixed unclassified summary without private input', () => {
  const summary = fallbackWindowsBuildSummaryForSource('E'.repeat(40));
  assert.deepEqual(summary, {
    schemaVersion: 1,
    sourceSha: 'e'.repeat(40),
    overall: 'failed',
    diagnosticStatus: 'fallback_unclassified',
    phases: [
      { name: 'native-rebuild', status: 'unknown', exitCode: null, classifications: ['unclassified'] },
      { name: 'nsis-package', status: 'unknown', exitCode: null, classifications: ['unclassified'] },
      { name: 'portable-package', status: 'unknown', exitCode: null, classifications: ['unclassified'] },
    ],
  });
  assert.throws(() => fallbackWindowsBuildSummaryForSource('not-a-sha'), /invalid diagnostic source/);
  assert.doesNotMatch(JSON.stringify(summary), /logPath|password|token|private/);
});

test('source-only Windows fallback CLI works when private diagnostic state is unavailable', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'windows-build-source-fallback-'));
  try {
    const outputPath = join(directory, 'summary.json');
    const stdout = execFileSync(process.execPath, [
      fileURLToPath(new URL('./windows-build-diagnostic-summary.mjs', import.meta.url)),
      '--fallback-source', 'F'.repeat(40), outputPath,
    ], { encoding: 'utf8' });
    const summary = JSON.parse(await readFile(outputPath, 'utf8'));
    assert.equal(summary.sourceSha, 'f'.repeat(40));
    assert.equal(summary.diagnosticStatus, 'fallback_unclassified');
    assert.equal(summary.phases.length, 3);
    assert.ok(summary.phases.every((phase) => phase.status === 'unknown' && phase.exitCode === null));
    assert.match(stdout, /windows_build_diagnostic=fallback_source_only/);
    assert.doesNotMatch(`${stdout}${JSON.stringify(summary)}`, /logPath|password|token|private/);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
