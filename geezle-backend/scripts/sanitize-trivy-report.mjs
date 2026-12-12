import { readFile, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { mkdir } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const severityLevels = ['UNKNOWN', 'LOW', 'MEDIUM', 'HIGH', 'CRITICAL'];

export function createRedactedTrivyEvidence(report, { scanExitCode, scannerVersion, rawReportSha256 }) {
  if (!report || typeof report !== 'object' || !Array.isArray(report.Results)) {
    throw new TypeError('Trivy report has an unexpected structure');
  }
  if (!Number.isInteger(scanExitCode) || scanExitCode < 0 || scanExitCode > 255) {
    throw new TypeError('Trivy exit code is invalid');
  }
  if (typeof scannerVersion !== 'string' || !/^\d+\.\d+\.\d+$/.test(scannerVersion)) {
    throw new TypeError('Trivy version is invalid');
  }
  if (rawReportSha256 !== undefined && !/^sha256:[0-9a-f]{64}$/.test(rawReportSha256)) {
    throw new TypeError('Raw report digest is invalid');
  }

  const safeText = (value) => typeof value === 'string'
    ? value.replace(/[\r\n\t\0-\x1f\x7f]/g, ' ').slice(0, 240)
    : null;

  const counts = {
    vulnerabilities: Object.fromEntries(severityLevels.map((level) => [level, 0])),
    misconfigurations: Object.fromEntries(severityLevels.map((level) => [level, 0])),
    secrets: Object.fromEntries(severityLevels.map((level) => [level, 0]))
  };
  const findings = [];
  for (const result of report.Results) {
    const target = safeText(result?.Target);
    for (const item of Array.isArray(result?.Vulnerabilities) ? result.Vulnerabilities : []) {
      const severity = severityLevels.includes(item?.Severity) ? item.Severity : 'UNKNOWN';
      counts.vulnerabilities[severity] += 1;
      findings.push({
        kind: 'vulnerability', target, id: safeText(item?.VulnerabilityID),
        package: safeText(item?.PkgName), installedVersion: safeText(item?.InstalledVersion),
        fixedVersion: safeText(item?.FixedVersion), severity
      });
    }
    for (const item of Array.isArray(result?.Misconfigurations) ? result.Misconfigurations : []) {
      const severity = severityLevels.includes(item?.Severity) ? item.Severity : 'UNKNOWN';
      counts.misconfigurations[severity] += 1;
      findings.push({
        kind: 'misconfiguration', target, id: safeText(item?.ID), severity
      });
    }
    for (const item of Array.isArray(result?.Secrets) ? result.Secrets : []) {
      const severity = severityLevels.includes(item?.Severity) ? item.Severity : 'UNKNOWN';
      counts.secrets[severity] += 1;
      // Never copy Match, Code, Data, or raw message fields into retained evidence.
      findings.push({
        kind: 'secret', target, id: safeText(item?.RuleID),
        category: safeText(item?.Category),
        startLine: Number.isInteger(item?.StartLine) ? item.StartLine : null,
        endLine: Number.isInteger(item?.EndLine) ? item.EndLine : null,
        severity
      });
    }
  }

  const findingCount = findings.length;
  const scanStatus = scanExitCode === 0 && findingCount === 0
    ? 'completed-no-findings'
    : scanExitCode === 0
      ? 'inconsistent-zero-exit-with-findings'
      : findingCount > 0
        ? 'completed-with-findings'
        : 'failed-without-findings';
  const db = report.Metadata?.VulnerabilityDB;
  const database = db && typeof db === 'object'
    ? Object.fromEntries(['Version', 'UpdatedAt', 'NextUpdate', 'DownloadedAt']
      .filter((key) => db[key] !== undefined)
      .map((key) => [key, typeof db[key] === 'string' || typeof db[key] === 'number' ? db[key] : null]))
    : null;

  return {
    summary: {
      scanner: `Trivy ${scannerVersion}`,
      noSuppressions: true,
      exitCode: scanExitCode,
      scanStatus,
      database,
      ...(rawReportSha256 ? { rawReportSha256 } : {}),
      findingCount,
      counts,
      secretValuesRedacted: true
    },
    redactedReport: {
      metadata: { database },
      findings,
      omittedFields: ['secret match values', 'source snippets', 'raw scanner messages']
    }
  };
}

async function main() {
  const [inputPath, outputDirectory, codeText, scannerVersion] = process.argv.slice(2);
  if (!inputPath || !outputDirectory || !/^\d+$/.test(codeText ?? '')) {
    throw new TypeError('Usage: sanitize-trivy-report.mjs <private-report.json> <evidence-directory> <exit-code> <version>');
  }
  const rawText = await readFile(inputPath, 'utf8');
  const raw = JSON.parse(rawText);
  const evidence = createRedactedTrivyEvidence(raw, {
    scanExitCode: Number(codeText),
    scannerVersion,
    rawReportSha256: `sha256:${createHash('sha256').update(rawText).digest('hex')}`
  });
  await mkdir(outputDirectory, { recursive: true });
  await writeFile(`${outputDirectory}/trivy-summary.json`, `${JSON.stringify(evidence.summary, null, 2)}\n`, { mode: 0o600 });
  await writeFile(`${outputDirectory}/trivy-report-redacted.json`, `${JSON.stringify(evidence.redactedReport, null, 2)}\n`, { mode: 0o600 });
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  main().catch(() => {
    process.stderr.write('Trivy evidence redaction failed; raw report remains private and scan is inconclusive.\n');
    process.exitCode = 1;
  });
}
