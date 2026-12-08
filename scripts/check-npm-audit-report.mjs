import { readFile } from 'node:fs/promises';

const [reportPath, scope, exitText] = process.argv.slice(2);
const allowedScopes = new Set(['production', 'full']);

function fail(message) {
  console.error(`npm audit gate failed: ${message}`);
  process.exit(1);
}

if (!reportPath || !allowedScopes.has(scope) || !/^[0-2]$/.test(exitText || '')) {
  fail('expected a JSON report path, scope "production" or "full", and npm exit code 0, 1, or 2');
}

let report;
try {
  report = JSON.parse(await readFile(reportPath, 'utf8'));
} catch {
  fail('the fresh machine-readable report is missing or invalid');
}

const severities = ['info', 'low', 'moderate', 'high', 'critical'];
const severitySet = new Set(severities);
const counts = report?.metadata?.vulnerabilities;
const vulnerabilities = report?.vulnerabilities;
if (
  report?.auditReportVersion !== 2 ||
  !counts ||
  severities.some((severity) => !Number.isSafeInteger(counts[severity]) || counts[severity] < 0) ||
  !Number.isSafeInteger(counts.total) ||
  counts.total !== severities.reduce((sum, severity) => sum + counts[severity], 0) ||
  !vulnerabilities || typeof vulnerabilities !== 'object' || Array.isArray(vulnerabilities) ||
  report.error
) fail('the report is incomplete, uses an unsupported schema, or represents an audit service error');

const bySeverity = Object.fromEntries(severities.map((severity) => [severity, 0]));
const names = new Set(Object.keys(vulnerabilities));
for (const [name, advisory] of Object.entries(vulnerabilities)) {
  if (
    !name ||
    !advisory ||
    !severitySet.has(advisory.severity) ||
    typeof advisory.range !== 'string' ||
    typeof advisory.isDirect !== 'boolean' ||
    !Array.isArray(advisory.effects) || advisory.effects.some((effect) => typeof effect !== 'string') ||
    !Array.isArray(advisory.nodes) || advisory.nodes.some((node) => typeof node !== 'string') ||
    !Array.isArray(advisory.via) || advisory.via.length < 1 ||
    !(typeof advisory.fixAvailable === 'boolean' || (
      advisory.fixAvailable && typeof advisory.fixAvailable === 'object' &&
      typeof advisory.fixAvailable.name === 'string' &&
      typeof advisory.fixAvailable.version === 'string' &&
      typeof advisory.fixAvailable.isSemVerMajor === 'boolean'
    ))
  ) fail(`vulnerability record for ${name || 'an unnamed package'} is malformed`);

  for (const via of advisory.via) {
    if (typeof via === 'string') {
      if (!names.has(via)) fail(`vulnerability record for ${name} references a missing dependency record`);
    } else if (
      !via || typeof via !== 'object' ||
      !Number.isSafeInteger(via.source) || via.source < 1 ||
      typeof via.name !== 'string' ||
      typeof via.dependency !== 'string' ||
      typeof via.title !== 'string' ||
      typeof via.url !== 'string' ||
      !severitySet.has(via.severity) ||
      typeof via.range !== 'string'
    ) fail(`advisory detail in vulnerability record for ${name} is malformed`);
  }
  bySeverity[advisory.severity] += 1;
}

if (
  Object.keys(vulnerabilities).length !== counts.total ||
  severities.some((severity) => bySeverity[severity] !== counts[severity])
) fail('vulnerability records contradict the reported severity metadata');

const npmExit = Number(exitText);
// npm audit's default low threshold exits 1 for low/moderate/high/critical
// findings; informational notices alone do not fail that threshold.
const expectedNpmExit = counts.total - counts.info === 0 ? 0 : 1;
if (npmExit !== expectedNpmExit) fail('npm audit process exit status does not match a valid vulnerability-report outcome');

const policyPass = scope === 'production'
  ? counts.total === 0
  : counts.high === 0 && counts.critical === 0;

console.log(
  `npm_audit_scope=${scope} info=${counts.info} low=${counts.low} moderate=${counts.moderate} high=${counts.high} critical=${counts.critical} total=${counts.total} npm_exit=${npmExit} decision=${policyPass ? 'pass' : 'fail'}`
);

if (!policyPass) process.exit(1);
