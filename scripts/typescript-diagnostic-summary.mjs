import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { readFile, writeFile } from 'node:fs/promises';
import { isAbsolute, relative, resolve, sep } from 'node:path';
import { parseArgs } from 'node:util';
import { fileURLToPath } from 'node:url';

const shaPattern = /^[a-f0-9]{40}$/i;
const digestPattern = /^[a-f0-9]{64}$/;

function sha256(value) {
  return createHash('sha256').update(value).digest('hex');
}

function normalizeFile(rawFile, sourceRoot) {
  if (!rawFile) return '@project';
  const filePath = isAbsolute(rawFile) ? relative(sourceRoot, rawFile) : rawFile;
  return filePath.split(sep).join('/').replaceAll('\\', '/').replace(/^\.\//, '');
}

function normalizeMessage(message, sourceRoot) {
  const root = sourceRoot.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return message
    .replace(/\u001b\[[0-9;]*m/g, '')
    .replace(new RegExp(root, 'g'), '<source>')
    .replace(/\s+/g, ' ')
    .trim();
}

export function summarizeTypeScriptOutput(output, { sourceRoot, sourceSha, exitCode, executionError = false }) {
  if (typeof output !== 'string' || !sourceRoot || !shaPattern.test(sourceSha ?? '')) {
    throw new TypeError('invalid TypeScript summary input');
  }
  if (exitCode !== null && (!Number.isInteger(exitCode) || exitCode < 0 || exitCode > 255)) {
    throw new TypeError('invalid TypeScript exit code');
  }
  if (typeof executionError !== 'boolean') throw new TypeError('invalid TypeScript execution status');

  const resolvedRoot = resolve(sourceRoot);
  const identities = new Map();
  const countsByCode = Object.create(null);
  const files = new Set();
  let unparsedErrors = 0;
  const diagnosticLine = /^(?:(.+?)(?:\(\d+,\d+\))?:\s*)?error\s+(TS\d{4,5}):\s*(.*)$/;

  for (const rawLine of output.split(/\r?\n/)) {
    const line = rawLine.trimStart();
    if (!/\berror\s+TS\d{4,5}:/.test(line)) continue;
    const match = line.match(diagnosticLine);
    if (!match) {
      unparsedErrors += 1;
      continue;
    }
    const [, rawFile, code, rawMessage] = match;
    const file = normalizeFile(rawFile, resolvedRoot);
    const message = normalizeMessage(rawMessage, resolvedRoot);
    const identity = sha256(`${file}\0${code}\0${message}`);
    const current = identities.get(identity) ?? { id: identity, code, count: 0 };
    current.count += 1;
    identities.set(identity, current);
    countsByCode[code] = (countsByCode[code] ?? 0) + 1;
    files.add(file);
  }

  const safeIdentities = [...identities.values()].sort((left, right) => left.id.localeCompare(right.id));
  const stableRows = safeIdentities.map(({ id, code, count }) => `${id}:${code}:${count}`).join('\n');
  const diagnosticCount = safeIdentities.reduce((sum, item) => sum + item.count, 0);

  return {
    schemaVersion: 1,
    sourceSha: sourceSha.toLowerCase(),
    exitCode,
    executionError,
    diagnostics: diagnosticCount,
    unparsedErrors,
    filesWithDiagnostics: files.size,
    countsByCode: Object.fromEntries(Object.entries(countsByCode).sort(([a], [b]) => a.localeCompare(b))),
    diagnosticSetSha256: sha256(stableRows),
    diagnosticIds: safeIdentities,
  };
}

export function compareTypeScriptSummaries(baseline, candidate) {
  for (const summary of [baseline, candidate]) {
    if (
      summary?.schemaVersion !== 1 || !shaPattern.test(summary.sourceSha ?? '') ||
      !Number.isSafeInteger(summary.diagnostics) || summary.diagnostics < 0 ||
      !Number.isSafeInteger(summary.unparsedErrors) || summary.unparsedErrors < 0 ||
      !Array.isArray(summary.diagnosticIds) ||
      summary.diagnosticIds.some((item) => !digestPattern.test(item.id ?? '') || !/^TS\d{4,5}$/.test(item.code ?? '') || !Number.isSafeInteger(item.count) || item.count < 1)
    ) throw new TypeError('invalid TypeScript diagnostic summary');
    const diagnosticTotal = summary.diagnosticIds.reduce((total, item) => total + item.count, 0);
    const codeTotals = Object.create(null);
    for (const item of summary.diagnosticIds) codeTotals[item.code] = (codeTotals[item.code] ?? 0) + item.count;
    if (diagnosticTotal !== summary.diagnostics || JSON.stringify(Object.fromEntries(Object.entries(codeTotals).sort(([a], [b]) => a.localeCompare(b)))) !== JSON.stringify(summary.countsByCode)) {
      throw new TypeError('inconsistent TypeScript diagnostic summary');
    }
    const rows = [...summary.diagnosticIds].sort((a, b) => a.id.localeCompare(b.id)).map(({ id, code, count }) => `${id}:${code}:${count}`).join('\n');
    if (summary.diagnosticSetSha256 !== sha256(rows)) throw new TypeError('invalid TypeScript diagnostic digest');
  }
  const baselineCounts = new Map(baseline.diagnosticIds.map(({ id, count }) => [id, count]));
  const candidateCounts = new Map(candidate.diagnosticIds.map(({ id, count }) => [id, count]));
  const introducedByCode = Object.create(null);
  const resolvedByCode = Object.create(null);
  let introduced = 0;
  let resolved = 0;
  let persistent = 0;

  for (const item of candidate.diagnosticIds) {
    const oldCount = baselineCounts.get(item.id) ?? 0;
    const kept = Math.min(oldCount, item.count);
    persistent += kept;
    const added = item.count - kept;
    introduced += added;
    if (added) introducedByCode[item.code] = (introducedByCode[item.code] ?? 0) + added;
  }
  for (const item of baseline.diagnosticIds) {
    const newCount = candidateCounts.get(item.id) ?? 0;
    const removed = item.count - Math.min(item.count, newCount);
    resolved += removed;
    if (removed) resolvedByCode[item.code] = (resolvedByCode[item.code] ?? 0) + removed;
  }

  return {
    schemaVersion: 1,
    baselineSourceSha: baseline.sourceSha,
    candidateSourceSha: candidate.sourceSha,
    baselineDiagnostics: baseline.diagnostics,
    candidateDiagnostics: candidate.diagnostics,
    introduced,
    resolved,
    persistent,
    baselineUnparsedErrors: baseline.unparsedErrors,
    candidateUnparsedErrors: candidate.unparsedErrors,
    introducedByCode: Object.fromEntries(Object.entries(introducedByCode).sort(([a], [b]) => a.localeCompare(b))),
    resolvedByCode: Object.fromEntries(Object.entries(resolvedByCode).sort(([a], [b]) => a.localeCompare(b))),
  };
}

export function isCleanTypeScriptSummary(summary) {
  return summary?.schemaVersion === 1 && summary.exitCode === 0 && summary.executionError === false &&
    summary.diagnostics === 0 && summary.unparsedErrors === 0;
}

function readOptions(mode) {
  const options = {
    tsc: { type: 'string' },
    'source-root': { type: 'string' },
    config: { type: 'string' },
    'source-sha': { type: 'string' },
    output: { type: 'string' },
    baseline: { type: 'string' },
    candidate: { type: 'string' },
  };
  return parseArgs({ args: process.argv.slice(3), options, strict: true }).values;
}

function safeSummaryLine(label, summary) {
  const codeCounts = Object.entries(summary.countsByCode)
    .map(([code, count]) => `${code}:${count}`)
    .join(',') || 'none';
  return `typescript_${label} source=${summary.sourceSha} exit_code=${summary.exitCode ?? 'unavailable'} diagnostics=${summary.diagnostics} unparsed=${summary.unparsedErrors} files=${summary.filesWithDiagnostics} codes=${codeCounts} set_sha256=${summary.diagnosticSetSha256}`;
}

async function runCapture(options) {
  const { tsc, 'source-root': sourceRoot, config, 'source-sha': sourceSha, output } = options;
  if (!tsc || !sourceRoot || !config || !output || !shaPattern.test(sourceSha ?? '')) {
    throw new Error('required TypeScript capture parameters are missing');
  }
  const resolvedRoot = resolve(sourceRoot);
  const compiler = resolve(tsc);
  const result = spawnSync(compiler, ['--noEmit', '--pretty', 'false', '--project', config], {
    cwd: resolvedRoot,
    encoding: 'utf8',
    maxBuffer: 32 * 1024 * 1024,
    timeout: 10 * 60 * 1000,
    windowsHide: true,
  });
  const summary = summarizeTypeScriptOutput(`${result.stdout ?? ''}\n${result.stderr ?? ''}`, {
    sourceRoot: resolvedRoot,
    sourceSha,
    exitCode: Number.isInteger(result.status) ? result.status : null,
    executionError: Boolean(result.error),
  });
  await writeFile(resolve(output), `${JSON.stringify(summary, null, 2)}\n`, { mode: 0o600 });
  process.stdout.write(`${safeSummaryLine('capture', summary)} report_sha256=${sha256(JSON.stringify(summary))}\n`);
  if (summary.executionError || summary.exitCode === null) process.exitCode = 1;
}

async function requireClean(options) {
  if (!options.candidate) throw new Error('candidate TypeScript report is required');
  let summary;
  try {
    summary = JSON.parse(await readFile(resolve(options.candidate), 'utf8'));
  } catch {
    throw new Error('candidate TypeScript report is missing or invalid');
  }
  if (!isCleanTypeScriptSummary(summary)) {
    process.stderr.write(`typescript_gate=fail source=${summary.sourceSha ?? 'invalid'} exit_code=${summary.exitCode ?? 'unavailable'} diagnostics=${summary.diagnostics ?? 'invalid'} unparsed=${summary.unparsedErrors ?? 'invalid'}\n`);
    process.exitCode = 1;
    return;
  }
  process.stdout.write(`typescript_gate=pass source=${summary.sourceSha} diagnostics=0\n`);
}

async function compareFiles(options) {
  if (!options.baseline || !options.candidate || !options.output) throw new Error('baseline, candidate, and output reports are required');
  let baseline;
  let candidate;
  try {
    [baseline, candidate] = await Promise.all([
      readFile(resolve(options.baseline), 'utf8').then(JSON.parse),
      readFile(resolve(options.candidate), 'utf8').then(JSON.parse),
    ]);
  } catch {
    throw new Error('one or both TypeScript reports are missing or invalid');
  }
  const comparison = compareTypeScriptSummaries(baseline, candidate);
  await writeFile(resolve(options.output), `${JSON.stringify(comparison, null, 2)}\n`, { mode: 0o600 });
  process.stdout.write(`typescript_baseline source=${comparison.baselineSourceSha} diagnostics=${comparison.baselineDiagnostics} unparsed=${comparison.baselineUnparsedErrors}\n`);
  process.stdout.write(`typescript_candidate source=${comparison.candidateSourceSha} diagnostics=${comparison.candidateDiagnostics} unparsed=${comparison.candidateUnparsedErrors}\n`);
  process.stdout.write(`typescript_comparison introduced=${comparison.introduced} resolved=${comparison.resolved} persistent=${comparison.persistent} introduced_codes=${Object.entries(comparison.introducedByCode).map(([code, count]) => `${code}:${count}`).join(',') || 'none'}\n`);
}

async function main() {
  const mode = process.argv[2];
  const options = readOptions(mode);
  if (mode === 'capture') return runCapture(options);
  if (mode === 'require-clean') return requireClean(options);
  if (mode === 'compare') return compareFiles(options);
  throw new Error('expected mode capture, require-clean, or compare');
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(() => {
    process.stderr.write('typescript_diagnostic_summary=failed safe_report_unavailable=true\n');
    process.exitCode = 1;
  });
}
