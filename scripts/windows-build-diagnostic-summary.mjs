import { readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const allowedPhases = new Set(['native-rebuild', 'nsis-package', 'portable-package']);
const classifications = [
  ['icon-size', /icon.{0,80}(?:256\s*[x×]\s*256|provided\s*:\s*\d+\s*[x×]\s*\d+)/i],
  ['disk-space', /ENOSPC|no space left on device|disk full/i],
  ['permission', /EACCES|EPERM|access is denied|permission denied/i],
  ['network', /ECONN(?:REFUSED|RESET|TIMEOUT)|ETIMEDOUT|ENOTFOUND|network timeout|connection refused/i],
  ['archive-extraction', /extract(?:ion)? (?:failed|error)|invalid (?:zip|archive)|unexpected end of (?:file|archive)/i],
  ['native-build', /gyp ERR!|node-gyp failed|electron-rebuild failed|native module rebuild failed/i],
  ['missing-input', /ENOENT|no such file or directory|cannot find (?:the )?(?:path|file)/i],
  ['package-manager', /npm ERR! code|npm error code/i],
];

function validateInput(input) {
  if (input?.schemaVersion !== 1 || !/^[a-f0-9]{40}$/i.test(input.sourceSha ?? '')) {
    throw new Error('invalid diagnostic input');
  }
  if (!Array.isArray(input.phases) || input.phases.length !== allowedPhases.size) {
    throw new Error('invalid phase list');
  }
  const seen = new Set();
  for (const phase of input.phases) {
    if (!allowedPhases.has(phase.name) || seen.has(phase.name)) throw new Error('invalid phase identity');
    // PowerShell exposes the native Windows process status, which may be a
    // signed 32-bit NTSTATUS value rather than the 0-255 convention used by
    // POSIX shells. Preserve that numeric status without copying log text.
    if (phase.exitCode !== null && (
      !Number.isInteger(phase.exitCode)
      || phase.exitCode < -0x80000000
      || phase.exitCode > 0xffffffff
    )) throw new Error('invalid phase exit code');
    if (phase.launchFailure !== undefined && typeof phase.launchFailure !== 'boolean') throw new Error('invalid phase launch status');
    if (typeof phase.logPath !== 'string' || phase.logPath.length === 0) throw new Error('invalid private log path');
    seen.add(phase.name);
  }
  return input;
}

function safeClassifications(log, exitCode) {
  if (exitCode === null) return ['not-run'];
  if (exitCode === 0) return [];
  const found = classifications.filter(([, pattern]) => pattern.test(log)).map(([name]) => name);
  return found.length ? [...new Set(found)] : ['unclassified'];
}

export async function summarizeWindowsBuild(input) {
  const validated = validateInput(input);
  const phases = [];
  for (const phase of validated.phases) {
    const log = await readFile(phase.logPath, 'utf8').catch(() => '');
    const launchFailure = phase.launchFailure === true;
    phases.push({
      name: phase.name,
      status: launchFailure ? 'failed' : phase.exitCode === null ? 'not-run' : phase.exitCode === 0 ? 'passed' : 'failed',
      exitCode: phase.exitCode,
      classifications: launchFailure ? ['process-launch-failure'] : safeClassifications(log, phase.exitCode),
    });
  }
  return {
    schemaVersion: 1,
    sourceSha: validated.sourceSha.toLowerCase(),
    overall: phases.every((phase) => phase.status === 'passed') ? 'passed' : 'failed',
    phases,
  };
}

export function fallbackWindowsBuildSummary(input) {
  const validated = validateInput(input);
  return {
    schemaVersion: 1,
    sourceSha: validated.sourceSha.toLowerCase(),
    overall: 'failed',
    diagnosticStatus: 'fallback_unclassified',
    phases: validated.phases.map((phase) => ({
      name: phase.name,
      status: phase.launchFailure === true ? 'failed' : phase.exitCode === null ? 'not-run' : phase.exitCode === 0 ? 'passed' : 'failed',
      exitCode: phase.exitCode,
      classifications: phase.launchFailure === true ? ['process-launch-failure'] : phase.exitCode === null ? ['not-run'] : phase.exitCode === 0 ? [] : ['unclassified'],
    })),
  };
}

export function fallbackWindowsBuildSummaryForSource(sourceSha) {
  if (!/^[a-f0-9]{40}$/i.test(sourceSha ?? '')) {
    throw new Error('invalid diagnostic source');
  }
  const phases = [...allowedPhases].map((name) => ({
    name,
    status: 'unknown',
    exitCode: null,
    classifications: ['unclassified'],
  }));
  return {
    schemaVersion: 1,
    sourceSha: sourceSha.toLowerCase(),
    overall: 'failed',
    diagnosticStatus: 'fallback_unclassified',
    phases,
  };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const fallback = process.argv[2] === '--fallback';
  const sourceOnlyFallback = process.argv[2] === '--fallback-source';
  const sourceSha = sourceOnlyFallback ? process.argv[3] : null;
  const inputPath = sourceOnlyFallback ? null : process.argv[fallback ? 3 : 2];
  const outputPath = process.argv[sourceOnlyFallback ? 4 : fallback ? 4 : 3];
  if ((sourceOnlyFallback ? !sourceSha : !inputPath) || !outputPath) {
    console.error('usage: windows-build-diagnostic-summary.mjs [--fallback <private-input.json> | --fallback-source <source-sha>] <safe-output.json>');
    process.exitCode = 2;
  } else {
    try {
      const input = sourceOnlyFallback ? null : JSON.parse(await readFile(inputPath, 'utf8'));
      const summary = sourceOnlyFallback
        ? fallbackWindowsBuildSummaryForSource(sourceSha)
        : fallback ? fallbackWindowsBuildSummary(input) : await summarizeWindowsBuild(input);
      await writeFile(outputPath, `${JSON.stringify(summary, null, 2)}\n`, { flag: 'wx' });
      const mode = sourceOnlyFallback ? 'fallback_source_only' : fallback ? 'fallback' : 'pass';
      console.log(`windows_build_diagnostic=${mode} source=${summary.sourceSha} overall=${summary.overall} phases=${summary.phases.length}`);
      for (const phase of summary.phases) {
        console.log(`windows_build_phase=${phase.name} status=${phase.status} exit_code=${phase.exitCode ?? 'not-run'} classification=${phase.classifications.join(',') || 'none'}`);
      }
    } catch {
      console.error('windows_build_diagnostic=failed safe_summary_unavailable=true');
      process.exitCode = 1;
    }
  }
}
