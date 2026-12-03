import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import test from 'node:test';
import {
  buildComparisonResult,
  buildRunnerDiagnostics,
  interpretComparisons,
  parseImageStore,
} from './kyc-candidate-buildx-diagnostics.mjs';

test('runner report contains only allowlisted versions, builder driver, and image-store type', () => {
  const privateEndpoint = 'tcp://private-builder.invalid:1234';
  const report = buildRunnerDiagnostics({
    dockerVersion: 'client=28.3.3 server=28.3.3\n',
    buildxVersion: 'github.com/docker/buildx v0.29.1-desktop.1 123456789\n',
    builderInspect: `Name: private-builder\nDriver: docker-container\nBuildKit version: v0.35.1\nEndpoint: ${privateEndpoint}\n`,
    imageStore: 'overlayfs|[["driver-type","io.containerd.snapshotter.v1"]]',
    dockerVersionExitCode: 0,
    buildxVersionExitCode: 0,
    imageStoreExitCode: 0,
    inspectExitCode: 0,
  });

  assert.deepEqual(report, {
    schemaVersion: 1,
    dockerClientVersion: '28.3.3',
    dockerServerVersion: '28.3.3',
    buildxVersion: 'v0.29.1-desktop.1',
    builderDriver: 'docker-container',
    buildkitVersion: 'v0.35.1',
    imageStoreType: 'containerd',
    dockerVersionExitCode: 0,
    buildxVersionExitCode: 0,
    imageStoreExitCode: 0,
    builderInspectExitCode: 0,
  });
  assert.doesNotMatch(JSON.stringify(report), /private-builder|private-endpoint|1234/);
});

test('Docker image-store parser distinguishes the containerd and classic stores without retaining driver details', () => {
  assert.equal(parseImageStore('overlayfs|[["driver-type","io.containerd.snapshotter.v1"]]'), 'containerd');
  assert.equal(parseImageStore('overlay2|[["Backing Filesystem","extfs"]]'), 'classic');
  assert.equal(parseImageStore('overlay2|not-json'), 'unavailable');
  assert.equal(parseImageStore('unknown|[]'), 'unavailable');
});

test('comparison results retain each exact option set and provide only fixed safe error excerpts', () => {
  const secretLikeDetail = 'private-builder token=DO_NOT_EMIT failed to export /runner/private/path';
  const result = buildComparisonResult({
    comparison: 'load_provenance_max',
    exitCode: 1,
    elapsedSeconds: 7,
    logText: secretLikeDetail,
  });

  assert.deepEqual(result, {
    schemaVersion: 1,
    comparison: 'load_provenance_max',
    flags: '--load --provenance=mode=max',
    result: 'failed',
    exitCode: 1,
    elapsedSeconds: 7,
    classification: 'image-export-failed',
    safeErrorExcerpt: 'Safe excerpt: image export or local load failed.',
  });
  assert.doesNotMatch(JSON.stringify(result), /DO_NOT_EMIT|private-builder|runner\/private|failed to export/);

  const noProvenance = buildComparisonResult({
    comparison: 'load_provenance_false', exitCode: 0, elapsedSeconds: 2, logText: '',
  });
  assert.equal(noProvenance.flags, '--load --provenance=false (diagnostic only; output discarded)');
  assert.equal(noProvenance.result, 'passed');
  assert.equal(noProvenance.safeErrorExcerpt, null);

  const timeout = buildComparisonResult({
    comparison: 'oci_provenance_max', exitCode: 124, elapsedSeconds: 90, logText: 'private timeout detail',
  });
  assert.equal(timeout.classification, 'build-timeout');
  assert.match(timeout.safeErrorExcerpt, /90-second/);
});

test('comparison interpretation localizes exporter/provenance interactions without overclaiming', () => {
  const make = (max, noProv, oci) => [
    { comparison: 'load_provenance_max', result: max },
    { comparison: 'load_provenance_false', result: noProv },
    { comparison: 'oci_provenance_max', result: oci },
  ];
  assert.equal(interpretComparisons(make('failed', 'passed', 'passed')), 'load-and-max-provenance-interaction');
  assert.equal(interpretComparisons(make('failed', 'failed', 'passed')), 'docker-load-exporter-path');
  assert.equal(interpretComparisons(make('passed', 'passed', 'passed')), 'prior-failure-not-reproduced');
  assert.equal(interpretComparisons(make('failed', 'failed', 'failed')), 'common-build-path-or-runner');
  assert.equal(interpretComparisons(make('failed', undefined, 'passed')), 'incomplete-comparison');
});

test('diagnostic CLI artifacts contain no raw runner or build output', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'kyc-buildx-diagnostics-test-'));
  const privateInput = path.join(directory, 'private-input.log');
  const output = path.join(directory, 'allowlisted-output.json');
  const script = fileURLToPath(new URL('./kyc-candidate-buildx-diagnostics.mjs', import.meta.url));
  const privateDetail = 'UNSAFE_ENDPOINT tcp://internal.invalid:1234 token=SYNTHETIC_SECRET';
  try {
    await writeFile(privateInput, `failed to export ${privateDetail}`, { mode: 0o600 });
    const result = spawnSync(process.execPath, [
      script, 'comparison', 'load_provenance_max', '1', '9', privateInput, output,
    ], { encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout, '');
    assert.equal(result.stderr, '');
    const artifact = await readFile(output, 'utf8');
    assert.match(artifact, /"comparison": "load_provenance_max"/);
    assert.match(artifact, /"safeErrorExcerpt": "Safe excerpt: image export or local load failed\."/);
    assert.doesNotMatch(artifact, /UNSAFE_ENDPOINT|internal\.invalid|SYNTHETIC_SECRET|1234/);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test('runner diagnostics CLI emits only parsed version, driver, store, and exit-code fields', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'kyc-buildx-runner-test-'));
  const paths = Object.fromEntries(['docker', 'buildx', 'inspect', 'store'].map((name) => [
    name, path.join(directory, `${name}.private`),
  ]));
  const output = path.join(directory, 'runner-diagnostics.json');
  const script = fileURLToPath(new URL('./kyc-candidate-buildx-diagnostics.mjs', import.meta.url));
  const privateEndpoint = 'tcp://private-builder.invalid:1234';
  try {
    await Promise.all([
      writeFile(paths.docker, 'client=28.3.3 server=28.3.3\n', { mode: 0o600 }),
      writeFile(paths.buildx, 'github.com/docker/buildx v0.29.1 123456789\n', { mode: 0o600 }),
      writeFile(paths.inspect, `Driver: docker-container\nBuildKit version: v0.35.1\nEndpoint: ${privateEndpoint}\n`, { mode: 0o600 }),
      writeFile(paths.store, 'overlayfs|[["driver-type","io.containerd.snapshotter.v1"]]', { mode: 0o600 }),
    ]);
    const result = spawnSync(process.execPath, [
      script, 'runner', paths.docker, paths.buildx, paths.inspect, paths.store, '0', '0', '0', '0', output,
    ], { encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout, '');
    assert.equal(result.stderr, '');
    const artifact = await readFile(output, 'utf8');
    assert.match(artifact, /"dockerClientVersion": "28\.3\.3"/);
    assert.match(artifact, /"builderDriver": "docker-container"/);
    assert.match(artifact, /"imageStoreType": "containerd"/);
    assert.doesNotMatch(artifact, /private-builder|private-endpoint|1234/);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
