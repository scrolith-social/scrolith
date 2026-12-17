import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';

const stringFields = (source, names) => Object.fromEntries(
  names.flatMap((name) => typeof source?.[name] === 'string' ? [[name, source[name]]] : [])
);

function safeResult(result) {
  const safe = stringFields(result, ['Target', 'Class', 'Type']);

  if (Array.isArray(result?.Vulnerabilities)) {
    safe.Vulnerabilities = result.Vulnerabilities.map((finding) => stringFields(finding, [
      'VulnerabilityID', 'PkgName', 'InstalledVersion', 'FixedVersion', 'Severity', 'Title', 'PrimaryURL'
    ]));
  }

  if (Array.isArray(result?.Misconfigurations)) {
    safe.Misconfigurations = result.Misconfigurations.map((finding) => stringFields(finding, [
      'ID', 'Type', 'Title', 'Severity', 'Resolution'
    ]));
  }

  if (Array.isArray(result?.Secrets)) {
    safe.Secrets = result.Secrets.map((finding) => ({
      ...stringFields(finding, ['RuleID', 'Category', 'Severity', 'Title']),
      ...(Number.isInteger(finding?.StartLine) ? { StartLine: finding.StartLine } : {}),
      ...(Number.isInteger(finding?.EndLine) ? { EndLine: finding.EndLine } : {}),
      Match: '[REDACTED]',
      Code: '[REDACTED]'
    }));
  }

  return safe;
}

export function summarizeTrivyReport(report, rawReportBytes) {
  if (!Array.isArray(report?.Results)) {
    throw new TypeError('Trivy JSON report has no Results array.');
  }
  const results = report.Results.map(safeResult);
  const count = (key) => results.reduce((total, result) => total + (result[key]?.length ?? 0), 0);

  return {
    schemaVersion: report?.SchemaVersion ?? null,
    artifactName: typeof report?.ArtifactName === 'string' ? report.ArtifactName : null,
    artifactType: typeof report?.ArtifactType === 'string' ? report.ArtifactType : null,
    sourceReportSha256: createHash('sha256').update(rawReportBytes).digest('hex'),
    findingCounts: {
      vulnerabilities: count('Vulnerabilities'),
      misconfigurations: count('Misconfigurations'),
      secrets: count('Secrets')
    },
    results
  };
}

function main(args) {
  const [inputPath, outputPath] = args;
  if (!inputPath || !outputPath || args.length !== 2) {
    console.error('Usage: node kyc-candidate-trivy-report.mjs <private-report.json> <redacted-report.json>');
    process.exitCode = 2;
    return;
  }

  let raw;
  let report;
  try {
    raw = readFileSync(inputPath);
    report = JSON.parse(raw.toString('utf8'));
  } catch {
    console.error('Trivy report could not be read or parsed; report contents are omitted.');
    process.exitCode = 1;
    return;
  }

  try {
    writeFileSync(outputPath, `${JSON.stringify(summarizeTrivyReport(report, raw), null, 2)}\n`, {
      mode: 0o600
    });
  } catch {
    console.error('Redacted Trivy summary could not be written; report contents are omitted.');
    process.exitCode = 1;
  }
}

if (process.argv[1]?.endsWith('kyc-candidate-trivy-report.mjs')) {
  main(process.argv.slice(2));
}
