import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import test from 'node:test';
import { summarizeBuildFailure } from './kyc-candidate-build-failure-summary.mjs';

test('classifies known failures using fixed labels and never copies build-log text', () => {
  const canary = 'SYNTHETIC_CANARY_TOKEN_DO_NOT_EMIT';
  const summary = summarizeBuildFailure({
    image: 'frontend',
    commandCategory: 'buildx-build',
    exitCode: 1,
    logText: `npm error ERESOLVE ${canary} /runner/private/path`,
  });

  assert.deepEqual(summary, {
    schemaVersion: 1,
    image: 'frontend',
    commandCategory: 'buildx-build',
    exitCode: 1,
    classification: 'npm-install-failed',
  });
  assert.doesNotMatch(JSON.stringify(summary), /SYNTHETIC_CANARY|private\/path|npm error/i);
  assert.deepEqual(Object.keys(summary), [
    'schemaVersion', 'image', 'commandCategory', 'exitCode', 'classification',
  ]);
});

test('uses bounded classifications for worker, space, package, and unknown errors', () => {
  const cases = [
    ['DeadlineExceeded: worker handshake', 'buildkit-worker-unavailable'],
    ['write /tmp/layer: no space left on device', 'disk-space-exhausted'],
    ['ERROR: unable to select packages: unsatisfiable constraints', 'apk-package-resolution-failed'],
    ['an opaque failure containing private details', 'unclassified-build-failure'],
  ];

  for (const [logText, classification] of cases) {
    assert.equal(summarizeBuildFailure({
      image: 'api', commandCategory: 'buildx-build', exitCode: 1, logText,
    }).classification, classification);
  }
});

test('container smoke summaries contain only a fixed category and safe classification', () => {
  const summary = summarizeBuildFailure({
    image: 'redis',
    commandCategory: 'container-smoke',
    exitCode: 1,
    logText: 'Redis server error: connection refused; /private/runner/log',
  });
  assert.equal(summary.commandCategory, 'container-smoke');
  assert.equal(summary.classification, 'redis-runtime-smoke-failed');
  assert.doesNotMatch(JSON.stringify(summary), /private\/runner|connection refused/i);

  const clamavSummary = summarizeBuildFailure({
    image: 'clamav',
    commandCategory: 'container-smoke',
    exitCode: 1,
    logText: 'no such file or directory /private/runner/clamav-container.log',
  });
  assert.equal(clamavSummary.classification, 'clamav-runtime-smoke-failed');
  assert.doesNotMatch(JSON.stringify(clamavSummary), /private\/runner|no such file/i);
});

test('OCI scan input conversion failures use a fixed category and never expose private diagnostics', () => {
  const privateDetail = 'manifest conversion failed for /private/runner/archive.tar';
  const summary = summarizeBuildFailure({
    image: 'api', commandCategory: 'oci-scan-input', exitCode: 1, logText: privateDetail,
  });
  assert.deepEqual(summary, {
    schemaVersion: 1,
    image: 'api',
    commandCategory: 'oci-scan-input',
    exitCode: 1,
    classification: 'unclassified-build-failure',
  });
  assert.doesNotMatch(JSON.stringify(summary), /private|archive\.tar|manifest conversion/i);
});

test('the public Buildx canary accepts the shared build category and emits no private diagnostic text', () => {
  const privateDetail = 'CANARY_PRIVATE_BUILDKIT_DETAIL /runner/private/buildx.log';
  const summary = summarizeBuildFailure({
    image: 'buildx-canary',
    commandCategory: 'buildx-build',
    exitCode: 1,
    logText: privateDetail,
  });

  assert.equal(summary.image, 'buildx-canary');
  assert.equal(summary.commandCategory, 'buildx-build');
  assert.equal(summary.classification, 'unclassified-build-failure');
  assert.doesNotMatch(JSON.stringify(summary), /CANARY_PRIVATE|runner\/private|buildx\.log/);
});

test('CLI writes only the allowlisted summary and fails without echoing private diagnostics', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'kyc-build-summary-test-'));
  const logFile = path.join(directory, 'private-build.log');
  const summaryFile = path.join(directory, 'summary.json');
  const canary = 'SYNTHETIC_PRIVATE_BUILD_DETAIL';
  try {
    await writeFile(logFile, `failed to solve ${canary} /private/runner/file`, { mode: 0o600 });
    const script = fileURLToPath(new URL('./kyc-candidate-build-failure-summary.mjs', import.meta.url));
    const result = spawnSync(process.execPath, [
      script,
      '--image', 'redis',
      '--command-category', 'buildx-build',
      '--exit-code', '1',
      '--log-file', logFile,
      '--output', summaryFile,
    ], { encoding: 'utf8' });

    assert.equal(result.status, 0, result.stderr);
    const output = await readFile(summaryFile, 'utf8');
    assert.match(output, /"image": "redis"/);
    assert.match(output, /"classification": "build-step-failed"/);
    assert.doesNotMatch(output, /SYNTHETIC_PRIVATE_BUILD_DETAIL|private\/runner|failed to solve/);
    assert.equal(result.stdout, '');
    assert.equal(result.stderr, '');

    const invalid = spawnSync(process.execPath, [
      script,
      '--image', 'unknown',
      '--command-category', 'buildx-build',
      '--exit-code', '1',
      '--log-file', logFile,
      '--output', summaryFile,
    ], { encoding: 'utf8' });
    assert.notEqual(invalid.status, 0);
    assert.doesNotMatch(`${invalid.stdout}${invalid.stderr}`, /SYNTHETIC_PRIVATE_BUILD_DETAIL|private\/runner/);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test('a missing download is distinguished without revealing its URL', () => {
  const summary = summarizeBuildFailure({ image: 'frontend', commandCategory: 'buildx-build',
    exitCode: 1, logText: 'wget: server returned error: HTTP/1.1 404 Not Found https://private.invalid/secret' });
  assert.equal(summary.classification, 'download-not-found');
  assert.doesNotMatch(JSON.stringify(summary), /private|secret/);
});
