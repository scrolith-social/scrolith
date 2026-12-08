import { readFile } from 'node:fs/promises';

const [reportPath, scope] = process.argv.slice(2);
const allowedScopes = new Set(['production', 'full']);

function fail(message) {
  console.error(`npm audit gate failed: ${message}`);
  process.exit(1);
}

if (!reportPath || !allowedScopes.has(scope)) {
  fail('expected a JSON report path and scope "production" or "full"');
}

let report;
try {
  report = JSON.parse(await readFile(reportPath, 'utf8'));
} catch {
  fail('the fresh machine-readable report is missing or invalid');
}

const severities = ['info', 'low', 'moderate', 'high', 'critical'];
const counts = report?.metadata?.vulnerabilities;
if (
  !counts ||
  severities.some((severity) => !Number.isSafeInteger(counts[severity]) || counts[severity] < 0) ||
  !Number.isSafeInteger(counts.total) ||
  counts.total !== severities.reduce((sum, severity) => sum + counts[severity], 0) ||
  report.error
) {
  fail('the report is incomplete or represents an audit service error');
}

const policyPass = scope === 'production'
  ? counts.total === 0
  : counts.high === 0 && counts.critical === 0;

console.log(
  `npm_audit_scope=${scope} info=${counts.info} low=${counts.low} moderate=${counts.moderate} high=${counts.high} critical=${counts.critical} total=${counts.total} decision=${policyPass ? 'pass' : 'fail'}`
);

if (!policyPass) process.exit(1);
