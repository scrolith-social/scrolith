import assert from 'node:assert/strict';
import test from 'node:test';
import {
  compareTypeScriptSummaries,
  isCleanTypeScriptSummary,
  summarizeTypeScriptOutput,
} from './typescript-diagnostic-summary.mjs';

const sourceSha = 'a'.repeat(40);

test('TypeScript summaries retain only diagnostic hashes and safe aggregate metadata', () => {
  const raw = [
    '/runner/work/scrolith/project/src/private-file.ts(4,7): error TS2339: secret-marker-never-report is missing',
    '/runner/work/scrolith/project/src/private-file.ts(9,2): error TS2339: secret-marker-never-report is missing',
    '/runner/work/scrolith/project/src/other.ts(2,1): error TS2307: Cannot find module secret-marker-never-report',
  ].join('\n');
  const summary = summarizeTypeScriptOutput(raw, {
    sourceRoot: '/runner/work/scrolith/project',
    sourceSha,
    exitCode: 2,
  });
  const serialized = JSON.stringify(summary);

  assert.equal(summary.diagnostics, 3);
  assert.equal(summary.filesWithDiagnostics, 2);
  assert.deepEqual(summary.countsByCode, { TS2307: 1, TS2339: 2 });
  assert.equal(summary.diagnosticIds.length, 2);
  assert.equal(summary.diagnosticIds.every(({ id, code, count }) => /^[a-f0-9]{64}$/.test(id) && /^TS\d{4,5}$/.test(code) && count > 0), true);
  assert.doesNotMatch(serialized, /secret-marker-never-report|private-file\.ts|other\.ts|Cannot find module/);
  assert.equal(isCleanTypeScriptSummary(summary), false);
});

test('baseline comparison distinguishes persistent, introduced, and resolved diagnostics', () => {
  const baseline = summarizeTypeScriptOutput([
    '/tmp/baseline/src/a.ts(1,1): error TS2339: property issue',
    '/tmp/baseline/src/a.ts(2,1): error TS2339: property issue',
    '/tmp/baseline/src/b.ts(1,1): error TS2307: module issue',
  ].join('\n'), { sourceRoot: '/tmp/baseline', sourceSha: 'b'.repeat(40), exitCode: 2 });
  const candidate = summarizeTypeScriptOutput([
    '/tmp/candidate/src/a.ts(1,1): error TS2339: property issue',
    '/tmp/candidate/src/c.ts(1,1): error TS2345: argument issue',
    '/tmp/candidate/src/c.ts(2,1): error TS2345: argument issue',
  ].join('\n'), { sourceRoot: '/tmp/candidate', sourceSha: 'c'.repeat(40), exitCode: 2 });

  const comparison = compareTypeScriptSummaries(baseline, candidate);
  assert.equal(comparison.baselineDiagnostics, 3);
  assert.equal(comparison.candidateDiagnostics, 3);
  assert.equal(comparison.persistent, 1);
  assert.equal(comparison.introduced, 2);
  assert.equal(comparison.resolved, 2);
  assert.deepEqual(comparison.introducedByCode, { TS2345: 2 });
  assert.deepEqual(comparison.resolvedByCode, { TS2307: 1, TS2339: 1 });
});

test('unparsed compiler errors remain a blocking diagnostic', () => {
  const summary = summarizeTypeScriptOutput('compiler wrapper error TS99999: opaque output', {
    sourceRoot: '/tmp/source',
    sourceSha,
    exitCode: 1,
  });
  assert.equal(summary.unparsedErrors, 1);
  assert.equal(isCleanTypeScriptSummary(summary), false);
});

test('clean TypeScript gate requires a successful compiler and an empty diagnostic set', () => {
  const clean = summarizeTypeScriptOutput('', { sourceRoot: '/tmp/source', sourceSha, exitCode: 0 });
  assert.equal(isCleanTypeScriptSummary(clean), true);
  assert.equal(isCleanTypeScriptSummary({ ...clean, exitCode: 1 }), false);
  assert.equal(isCleanTypeScriptSummary({ ...clean, executionError: true }), false);
  assert.equal(isCleanTypeScriptSummary({ ...clean, unparsedErrors: 1 }), false);
  assert.equal(isCleanTypeScriptSummary({ ...clean, diagnostics: 1 }), false);
});

test('diagnostic comparison rejects inconsistent or tampered reports', () => {
  const clean = summarizeTypeScriptOutput('', { sourceRoot: '/tmp/source', sourceSha, exitCode: 0 });
  assert.throws(() => compareTypeScriptSummaries(clean, { ...clean, diagnostics: 1 }), /invalid|inconsistent/);
  assert.throws(() => compareTypeScriptSummaries(clean, { ...clean, diagnosticSetSha256: '0'.repeat(64) }), /digest/);
});
