import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, readFile, rm, statfs, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const script = fileURLToPath(new URL('./runner-storage-monitor.mjs', import.meta.url));

test('runner disk monitor records minimum free and peak used bytes without command or environment data', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'scrolith-storage-monitor-'));
  try {
    const output = path.join(root, 'disk.json');
    const env = { ...process.env, RUNNER_TEMP: root };
    const start = spawnSync(process.execPath, [script, 'start', '--label', 'unit-test', '--interval-ms', '250', '--path', `workspace=${root}`, '--output', output], { env, encoding: 'utf8' });
    assert.equal(start.status, 0, start.stderr);
    assert.match(start.stdout, /runner_storage_monitor=started label=unit-test/);
    await new Promise((resolve) => setTimeout(resolve, 700));
    const stop = spawnSync(process.execPath, [script, 'stop', '--output', output], { env, encoding: 'utf8' });
    assert.equal(stop.status, 0, stop.stderr);
    assert.match(stop.stdout, /report_sha256=[a-f0-9]{64}/);
    const report = JSON.parse(await readFile(output, 'utf8'));
    const current = await statfs(root);
    assert.equal(report.schemaVersion, 1);
    assert.equal(report.decision, 'pass');
    assert.equal(report.label, 'unit-test');
    assert.ok(report.sampleCount >= 2);
    assert.equal(report.filesystems.length, 1);
    assert.equal(report.filesystems[0].name, 'workspace');
    assert.ok(report.filesystems[0].minimumFreeBytes > 0);
    assert.ok(report.filesystems[0].peakUsedBytes >= 0);
    assert.ok(report.filesystems[0].totalBytes >= report.filesystems[0].minimumFreeBytes);
    assert.equal(report.filesystems[0].totalBytes, Number(current.bsize) * Number(current.blocks));
    assert.doesNotMatch(await readFile(output, 'utf8'), /DATABASE_URL|TOKEN|PASSWORD|commandLine|environment/i);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('runner disk monitor rejects output paths outside its runner temp directory', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'scrolith-storage-monitor-'));
  try {
    const env = { ...process.env, RUNNER_TEMP: root };
    const result = spawnSync(process.execPath, [script, 'start', '--label', 'unit-test', '--path', `workspace=${root}`, '--output', path.join(root, '..', 'outside.json')], { env, encoding: 'utf8' });
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /output_must_be_inside_runner_temp/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('runner disk monitor fails closed on missing sample paths', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'scrolith-storage-monitor-'));
  try {
    const output = path.join(root, 'disk.json');
    const env = { ...process.env, RUNNER_TEMP: root };
    const start = spawnSync(process.execPath, [script, 'start', '--label', 'unit-test', '--interval-ms', '250', '--path', `workspace=${path.join(root, 'missing')}`, '--output', output], { env, encoding: 'utf8' });
    assert.equal(start.status, 0, start.stderr);
    const stop = spawnSync(process.execPath, [script, 'stop', '--output', output], { env, encoding: 'utf8', timeout: 10_000 });
    assert.notEqual(stop.status, 0);
    assert.match(stop.stderr, /monitor_did_not_finish|invalid_monitor_report/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
