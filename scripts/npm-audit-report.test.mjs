import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const checker = fileURLToPath(new URL('./check-npm-audit-report.mjs', import.meta.url));

async function checkReport(report, scope = 'production', npmExit = 0) {
  const dir = await mkdtemp(join(tmpdir(), 'scrolith-npm-audit-'));
  const path = join(dir, 'audit.json');
  try {
    if (report !== undefined) await writeFile(path, JSON.stringify(report));
    return spawnSync(process.execPath, [checker, path, scope, String(npmExit)], { encoding: 'utf8' });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

const advisory = (severity, name = 'pkg') => ({
  severity,
  range: '<1.0.0',
  isDirect: false,
  effects: [],
  nodes: ['node_modules/pkg'],
  via: [{
    source: 123,
    name: 'CVE-2026-1000',
    dependency: name,
    title: 'Test advisory',
    url: 'https://example.test/advisory',
    severity,
    range: '<1.0.0',
  }],
  fixAvailable: false,
});

const reportFor = (entries = {}) => {
  const values = Object.values(entries);
  const vulnerabilities = { info: 0, low: 0, moderate: 0, high: 0, critical: 0 };
  for (const value of values) vulnerabilities[value.severity] += 1;
  return {
    auditReportVersion: 2,
    vulnerabilities: entries,
    metadata: { vulnerabilities: { ...vulnerabilities, total: values.length } },
  };
};

test('production audit accepts only a structurally valid zero-finding report with npm exit 0', async () => {
  const result = await checkReport(reportFor());
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /scope=production .*decision=pass/);
  assert.equal((await checkReport(reportFor(), 'production', 1)).status, 1);
});

test('informational notices alone match npm audit default low threshold exit 0', async () => {
  const report = reportFor({ informational: advisory('info', 'informational') });
  const result = await checkReport(report, 'full', 0);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /info=1 .*total=1 npm_exit=0 decision=pass/);
});

test('production audit fails closed on any finding and matches npm advisory exit 1', async () => {
  const report = reportFor({ pkg: advisory('low') });
  const result = await checkReport(report, 'production', 1);
  assert.equal(result.status, 1);
  assert.match(result.stdout, /decision=fail/);
  assert.equal((await checkReport(report, 'production', 0)).status, 1);
});

test('full-tree audit permits reviewed lower severities but blocks high and critical findings', async () => {
  const lowerOnly = reportFor({
    lowPkg: advisory('low', 'lowPkg'),
    moderatePkg: advisory('moderate', 'moderatePkg'),
  });
  const lower = await checkReport(lowerOnly, 'full', 1);
  assert.equal(lower.status, 0, lower.stderr);
  assert.match(lower.stdout, /moderate=1 high=0 critical=0/);

  for (const severity of ['high', 'critical']) {
    const report = reportFor({ pkg: advisory(severity) });
    assert.equal((await checkReport(report, 'full', 1)).status, 1);
  }
});

test('metadata-only zero, record mismatches, malformed advisories, and audit service failures are rejected', async () => {
  const oneHigh = reportFor({ pkg: advisory('high') });
  const mismatchedCounts = structuredClone(oneHigh);
  mismatchedCounts.metadata.vulnerabilities.high = 0;
  mismatchedCounts.metadata.vulnerabilities.total = 0;
  const missingReference = reportFor({ pkg: { ...advisory('low'), via: ['not-present'] } });
  const malformedRecord = reportFor({ pkg: { ...advisory('high'), fixAvailable: { version: '1.0.0' } } });
  for (const input of [
    undefined,
    { ...reportFor(), auditReportVersion: undefined },
    { ...reportFor(), auditReportVersion: 1 },
    { auditReportVersion: 2, metadata: reportFor().metadata },
    mismatchedCounts,
    missingReference,
    malformedRecord,
    { ...reportFor(), error: { code: 'EAI_AGAIN' } },
  ]) assert.equal((await checkReport(input, 'full', input?.metadata?.vulnerabilities?.total ? 1 : 0)).status, 1);
});

test('unexpected process exit codes fail closed even when a report looks usable', async () => {
  const zero = reportFor();
  const low = reportFor({ pkg: advisory('low') });
  for (const [report, code] of [[zero, 2], [low, 0], [low, 2]]) {
    assert.equal((await checkReport(report, 'full', code)).status, 1);
  }
});
