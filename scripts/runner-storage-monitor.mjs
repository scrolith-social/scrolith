import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { readFile, rename, statfs, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SCRIPT_PATH = fileURLToPath(import.meta.url);
const DEFAULT_INTERVAL_MS = 1000;
const MIN_INTERVAL_MS = 250;
const MAX_INTERVAL_MS = 60_000;

function fail(message) {
  process.stderr.write(`runner_storage_monitor=fail reason=${message}\n`);
  process.exitCode = 1;
}

function parseArgs(argv) {
  const [command, ...rest] = argv;
  const options = { command, paths: [] };
  for (let index = 0; index < rest.length; index += 1) {
    const key = rest[index];
    if (key === '--path') {
      const value = rest[++index];
      if (!value || !value.includes('=')) throw new Error('invalid_path_option');
      const split = value.indexOf('=');
      options.paths.push({ name: value.slice(0, split), path: value.slice(split + 1) });
      continue;
    }
    if (!['--label', '--output', '--interval-ms'].includes(key)) throw new Error('unknown_option');
    const value = rest[++index];
    if (!value) throw new Error('missing_option_value');
    options[key.slice(2).replace(/-([a-z])/g, (_, letter) => letter.toUpperCase())] = value;
  }
  return options;
}

function validateLabel(label) {
  return typeof label === 'string' && /^[a-z][a-z0-9-]{1,47}$/.test(label);
}

function resolveOutputPaths(outputValue) {
  const root = path.resolve(process.env.RUNNER_TEMP || os.tmpdir());
  const output = path.resolve(outputValue || '');
  const relative = path.relative(root, output);
  if (!outputValue || !relative || relative.startsWith('..') || path.isAbsolute(relative)) {
    throw new Error('output_must_be_inside_runner_temp');
  }
  return {
    output,
    pid: `${output}.pid`,
    stop: `${output}.stop`,
  };
}

function normalizePaths(paths) {
  if (!Array.isArray(paths) || paths.length === 0 || paths.length > 4) throw new Error('invalid_sample_paths');
  const names = new Set();
  return paths.map(({ name, path: candidatePath }) => {
    if (!/^[a-z][a-z0-9_-]{1,31}$/.test(name) || names.has(name) || !candidatePath) {
      throw new Error('invalid_sample_path_name');
    }
    names.add(name);
    return { name, path: path.resolve(candidatePath) };
  });
}

async function sampleFiles(paths) {
  const rows = [];
  for (const item of paths) {
    const stats = await statfs(item.path);
    const blockSize = Number(stats.bsize);
    const blocks = Number(stats.blocks);
    const availableBlocks = Number(stats.bavail ?? stats.bfree);
    const totalBytes = blockSize * blocks;
    const freeBytes = blockSize * availableBlocks;
    if (![blockSize, blocks, availableBlocks, totalBytes, freeBytes].every(Number.isFinite)
      || blockSize <= 0 || totalBytes <= 0 || freeBytes < 0 || freeBytes > totalBytes) {
      throw new Error('invalid_filesystem_sample');
    }
    rows.push({ name: item.name, totalBytes, freeBytes, usedBytes: totalBytes - freeBytes });
  }
  return rows;
}

function makeSummary(label, intervalMs, startedAt, endedAt, sampleCount, extrema) {
  if (sampleCount < 1 || extrema.size === 0) throw new Error('no_storage_samples');
  return {
    schemaVersion: 1,
    decision: 'pass',
    label,
    startedAt,
    endedAt,
    sampleIntervalMs: intervalMs,
    sampleCount,
    filesystems: [...extrema.values()].map((row) => ({
      name: row.name,
      totalBytes: row.totalBytes,
      minimumFreeBytes: row.minimumFreeBytes,
      peakUsedBytes: row.peakUsedBytes,
    })),
  };
}

async function monitor({ label, output, intervalMs, paths, stop }) {
  if (!validateLabel(label)) throw new Error('invalid_label');
  if (!Number.isInteger(intervalMs) || intervalMs < MIN_INTERVAL_MS || intervalMs > MAX_INTERVAL_MS) {
    throw new Error('invalid_interval');
  }
  const safePaths = normalizePaths(paths);
  const startedAt = new Date().toISOString();
  const extrema = new Map(safePaths.map(({ name }) => [name, {
    name,
    totalBytes: 0,
    minimumFreeBytes: Number.MAX_SAFE_INTEGER,
    peakUsedBytes: 0,
  }]));
  let sampleCount = 0;
  let requestedStop = false;
  let failureClassification;
  const onSignal = () => { requestedStop = true; };
  process.once('SIGINT', onSignal);
  process.once('SIGTERM', onSignal);
  try {
    try {
      while (!requestedStop && !existsSync(stop)) {
        const sample = await sampleFiles(safePaths);
        sampleCount += 1;
        for (const row of sample) {
          const acc = extrema.get(row.name);
          acc.totalBytes = row.totalBytes;
          acc.minimumFreeBytes = Math.min(acc.minimumFreeBytes, row.freeBytes);
          acc.peakUsedBytes = Math.max(acc.peakUsedBytes, row.usedBytes);
        }
        await new Promise((resolve) => setTimeout(resolve, intervalMs));
      }
    } catch {
      failureClassification = 'filesystem_sample_failed';
    }
    const summary = sampleCount > 0
      ? makeSummary(label, intervalMs, startedAt, new Date().toISOString(), sampleCount, extrema)
      : {
        schemaVersion: 1,
        decision: 'fail',
        label,
        startedAt,
        endedAt: new Date().toISOString(),
        sampleIntervalMs: intervalMs,
        sampleCount: 0,
        failureClassification: 'filesystem_sample_failed',
        filesystems: [],
      };
    if (failureClassification) {
      summary.decision = 'fail';
      summary.failureClassification = failureClassification;
    }
    const temporary = `${output}.tmp`;
    await writeFile(temporary, `${JSON.stringify(summary, null, 2)}\n`, { flag: 'wx' });
    await rename(temporary, output);
    if (failureClassification) throw new Error(failureClassification);
  } finally {
    process.removeListener('SIGINT', onSignal);
    process.removeListener('SIGTERM', onSignal);
  }
}

async function start(options) {
  if (!validateLabel(options.label)) throw new Error('invalid_label');
  const intervalMs = options.intervalMs === undefined ? DEFAULT_INTERVAL_MS : Number(options.intervalMs);
  if (!Number.isInteger(intervalMs) || intervalMs < MIN_INTERVAL_MS || intervalMs > MAX_INTERVAL_MS) {
    throw new Error('invalid_interval');
  }
  const { output, pid, stop } = resolveOutputPaths(options.output);
  const paths = normalizePaths(options.paths);
  if (existsSync(output) || existsSync(pid) || existsSync(stop)) throw new Error('output_already_exists');
  const args = [SCRIPT_PATH, 'monitor', '--label', options.label, '--output', output, '--interval-ms', String(intervalMs)];
  for (const item of paths) args.push('--path', `${item.name}=${item.path}`);
  const safeEnv = {};
  for (const key of ['PATH', 'SYSTEMROOT', 'WINDIR', 'RUNNER_TEMP']) {
    if (process.env[key]) safeEnv[key] = process.env[key];
  }
  const child = spawn(process.execPath, args, { detached: true, stdio: 'ignore', env: safeEnv, windowsHide: true });
  child.unref();
  if (!child.pid) throw new Error('monitor_process_not_started');
  await writeFile(pid, `${child.pid}\n`, { flag: 'wx' });
  process.stdout.write(`runner_storage_monitor=started label=${options.label}\n`);
}

async function stopMonitor(options) {
  const { output, pid, stop } = resolveOutputPaths(options.output);
  const rawPid = (await readFile(pid, 'utf8')).trim();
  if (!/^\d+$/.test(rawPid)) throw new Error('invalid_monitor_pid');
  if (!existsSync(stop)) await writeFile(stop, 'stop\n', { flag: 'wx' });
  const deadline = Date.now() + 20_000;
  while (!existsSync(output) && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 100));
  if (!existsSync(output)) throw new Error('monitor_did_not_finish');
  const summary = JSON.parse(await readFile(output, 'utf8'));
  if (summary.schemaVersion !== 1 || summary.decision !== 'pass' || !Number.isInteger(summary.sampleCount)
    || summary.sampleCount < 1 || !Array.isArray(summary.filesystems) || summary.filesystems.length < 1) {
    throw new Error('invalid_monitor_report');
  }
  process.stdout.write(`runner_storage label=${summary.label} samples=${summary.sampleCount}`);
  for (const filesystem of summary.filesystems) {
    process.stdout.write(` ${filesystem.name}_minimum_free_bytes=${filesystem.minimumFreeBytes} ${filesystem.name}_peak_used_bytes=${filesystem.peakUsedBytes}`);
  }
  const reportSha256 = createHash('sha256').update(await readFile(output)).digest('hex');
  process.stdout.write(` report_sha256=${reportSha256}\n`);
}

export { makeSummary, monitor, normalizePaths, sampleFiles, validateLabel };

async function main(argv) {
  const options = parseArgs(argv);
  if (options.command === 'start') return start(options);
  if (options.command === 'stop') return stopMonitor(options);
  if (options.command === 'monitor') {
    const { output, stop } = resolveOutputPaths(options.output);
    return monitor({
      label: options.label,
      output,
      stop,
      intervalMs: options.intervalMs === undefined ? DEFAULT_INTERVAL_MS : Number(options.intervalMs),
      paths: options.paths,
    });
  }
  throw new Error('command_must_be_start_or_stop');
}

if (process.argv[1] && path.resolve(process.argv[1]) === SCRIPT_PATH) {
  main(process.argv.slice(2)).catch((error) => fail(error instanceof Error ? error.message : 'unexpected_error'));
}
