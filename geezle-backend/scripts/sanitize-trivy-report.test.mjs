import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { createRedactedTrivyEvidence } from './sanitize-trivy-report.mjs';

const secretSentinel = 'SYNTHETIC_SECRET_VALUE_DO_NOT_RETAIN';

test('Trivy redaction retains finding identity and counts but omits secret material and scanner snippets', () => {
  const report = {
    Metadata: {
      VulnerabilityDB: {
        Version: 2,
        UpdatedAt: '2026-12-12T00:00:00Z',
        NextUpdate: '2026-12-13T00:00:00Z',
        DownloadedAt: '2026-12-12T01:00:00Z'
      },
      ImageConfig: { Env: [`PRIVATE_TOKEN=${secretSentinel}`] },
      RepoTags: [`private:${secretSentinel}`]
    },
    Results: [{
      Target: 'alpine:3.24',
      Vulnerabilities: [{
        VulnerabilityID: 'CVE-2099-1234', PkgName: 'example', InstalledVersion: '1.0',
        FixedVersion: '1.1', Severity: 'HIGH', Description: secretSentinel
      }],
      Misconfigurations: [{
        ID: 'DS-0026', Severity: 'MEDIUM', Title: secretSentinel, Resolution: secretSentinel,
        Message: secretSentinel
      }],
      Secrets: [{
        RuleID: 'generic-api-key', Category: 'secret', Title: 'Generic API Key',
        Severity: 'CRITICAL', StartLine: 12, EndLine: 12,
        Match: secretSentinel, Code: { Lines: [{ Content: secretSentinel }] },
        Data: { Value: secretSentinel }, Message: secretSentinel
      }]
    }]
  };

  const evidence = createRedactedTrivyEvidence(report, {
    scanExitCode: 1,
    scannerVersion: '0.76.2',
    rawReportSha256: `sha256:${'a'.repeat(64)}`
  });
  const serialized = JSON.stringify(evidence);

  assert.equal(evidence.summary.scanStatus, 'completed-with-findings');
  assert.equal(evidence.summary.findingCount, 3);
  assert.equal(evidence.summary.counts.vulnerabilities.HIGH, 1);
  assert.equal(evidence.summary.counts.misconfigurations.MEDIUM, 1);
  assert.equal(evidence.summary.counts.secrets.CRITICAL, 1);
  assert.equal(evidence.summary.database.Version, 2);
  assert.match(evidence.summary.rawReportSha256, /^sha256:[0-9a-f]{64}$/);
  assert.equal(evidence.redactedReport.findings[2].id, 'generic-api-key');
  assert.equal(evidence.redactedReport.findings[2].startLine, 12);
  assert.doesNotMatch(serialized, new RegExp(secretSentinel));
  assert.doesNotMatch(serialized, /ImageConfig|RepoTags|Description|Resolution|Message|Match|Content|"Value"/);
});

test('Trivy redaction marks missing findings on nonzero scanner exit as failed rather than clean', () => {
  const evidence = createRedactedTrivyEvidence({ Results: [], Metadata: {} }, {
    scanExitCode: 2,
    scannerVersion: '0.76.2'
  });

  assert.equal(evidence.summary.scanStatus, 'failed-without-findings');
  assert.equal(evidence.summary.findingCount, 0);
  assert.equal(evidence.summary.exitCode, 2);
});

test('Trivy redactor rejects malformed report and invalid evidence parameters', () => {
  assert.throws(() => createRedactedTrivyEvidence({}, { scanExitCode: 0, scannerVersion: '0.76.2' }), /unexpected structure/);
  assert.throws(() => createRedactedTrivyEvidence({ Results: [] }, { scanExitCode: 0, scannerVersion: 'latest' }), /version is invalid/);
  assert.throws(() => createRedactedTrivyEvidence({ Results: [] }, {
    scanExitCode: 0, scannerVersion: '0.76.2', rawReportSha256: 'not-a-digest'
  }), /digest is invalid/);
});

test('CLI writes only redacted artifacts and hashes the exact private raw report bytes', async () => {
  const root = await mkdtemp(join(os.tmpdir(), 'scrolith-trivy-redaction-'));
  try {
    const rawPath = join(root, 'private-report.json');
    const outputDirectory = join(root, 'evidence');
    const rawText = JSON.stringify({
      Metadata: { VulnerabilityDB: { Version: 2 }, ImageConfig: { Env: [secretSentinel] } },
      Results: [{ Secrets: [{ RuleID: 'synthetic-rule', Severity: 'HIGH', Match: secretSentinel }] }]
    });
    await writeFile(rawPath, rawText, { mode: 0o600 });
    const result = spawnSync(process.execPath, [
      fileURLToPath(new URL('./sanitize-trivy-report.mjs', import.meta.url)),
      rawPath, outputDirectory, '1', '0.76.2'
    ], { encoding: 'utf8', timeout: 10000, windowsHide: true });
    assert.equal(result.status, 0, 'CLI must run successfully on the current platform');
    assert.equal(result.stderr, '');
    const summary = await readFile(join(outputDirectory, 'trivy-summary.json'), 'utf8');
    const report = await readFile(join(outputDirectory, 'trivy-report-redacted.json'), 'utf8');
    assert.doesNotMatch(summary + report, new RegExp(secretSentinel));
    assert.match(summary, new RegExp(createHash('sha256').update(rawText).digest('hex')));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('CLI failure emits only a generic message and leaves private input untouched', async () => {
  const root = await mkdtemp(join(os.tmpdir(), 'scrolith-trivy-redaction-failure-'));
  try {
    const rawPath = join(root, 'private-report.json');
    const outputDirectory = join(root, 'evidence');
    await writeFile(rawPath, JSON.stringify({ token: secretSentinel }), { mode: 0o600 });
    const result = spawnSync(process.execPath, [
      fileURLToPath(new URL('./sanitize-trivy-report.mjs', import.meta.url)),
      rawPath, outputDirectory, '1', '0.76.2'
    ], { encoding: 'utf8', timeout: 10000, windowsHide: true });
    assert.equal(result.status, 1);
    assert.doesNotMatch(result.stderr, new RegExp(secretSentinel));
    assert.match(result.stderr, /raw report remains private and scan is inconclusive/);
    assert.deepEqual(await readFile(rawPath, 'utf8'), JSON.stringify({ token: secretSentinel }));
    await assert.rejects(readFile(join(outputDirectory, 'trivy-summary.json')));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
