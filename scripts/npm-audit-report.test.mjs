import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const checker = fileURLToPath(new URL('./check-npm-audit-report.mjs', import.meta.url));

async function checkReport(report, scope = 'production') {
  const dir = await mkdtemp(join(tmpdir(), 'scrolith-npm-audit-'));
  const path = join(dir, 'audit.json');
  try {
    if (report !== undefined) await writeFile(path, JSON.stringify(report));
    return spawnSync(process.execPath, [checker, path, scope], { encoding: 'utf8' });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

const report = ({ info = 0, low = 0, moderate = 0, high = 0, critical = 0 } = {}) => ({
  metadata: {
    vulnerabilities: {
      info,
      low,
      moderate,
      high,
      critical,
      total: info + low + moderate + high + critical,
    },
  },
  vulnerabilities: {},
});

test('production audit accepts a complete zero-finding report', async () => {
  const result = await checkReport(report());
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /scope=production .*decision=pass/);
});

test('production audit fails closed on any finding', async () => {
  const result = await checkReport(report({ low: 1 }));
  assert.equal(result.status, 1);
  assert.match(result.stdout, /decision=fail/);
});

test('full-tree audit reports lower severity but blocks high and critical findings', async () => {
  const lowerOnly = await checkReport(report({ moderate: 3, low: 1 }), 'full');
  assert.equal(lowerOnly.status, 0, lowerOnly.stderr);
  assert.match(lowerOnly.stdout, /moderate=3 high=0 critical=0/);

  for (const result of [
    await checkReport(report({ high: 1 }), 'full'),
    await checkReport(report({ critical: 1 }), 'full'),
  ]) {
    assert.equal(result.status, 1);
  }
});

test('missing, malformed, incomplete, inconsistent, and service-error reports fail closed', async () => {
  for (const input of [
    undefined,
    { metadata: { vulnerabilities: { total: 0 } } },
    { ...report({ high: 1 }), metadata: { vulnerabilities: { ...report({ high: 1 }).metadata.vulnerabilities, total: 0 } } },
    { ...report(), error: { code: 'EAI_AGAIN' } },
  ]) {
    const result = await checkReport(input);
    assert.equal(result.status, 1);
  }
});
