import { readFileSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const IMAGE_NAMES = new Set(['api', 'migrator', 'frontend', 'clamav', 'clamav-tls-bridge', 'redis']);
const CANDIDATE_REGISTRY = 'scrolithkycpr179cand20261203.azurecr.io';
const IMAGE_REPOSITORIES = Object.freeze({
  api: 'kyc-api',
  migrator: 'kyc-migrator',
  frontend: 'kyc-frontend-candidate',
  clamav: 'clamav',
  'clamav-tls-bridge': 'clamav-tls-bridge',
  redis: 'kyc-redis',
});
const POLICY_REVIEW_BY = '2027-03-04';
const ACCEPTED_MIGRATOR_FINDING = {
  id: 'DS-0026',
  type: 'Dockerfile Security Check',
  severity: 'LOW',
  title: 'No HEALTHCHECK defined',
};
const MIGRATOR_RATIONALE =
  'The one-shot migration job reports success or failure through its process exit code; a Docker HEALTHCHECK would not provide a useful job outcome.';

function fail(image, reason, findingCounts = null) {
  return { schemaVersion: 1, image, decision: 'fail', reason, findingCounts };
}

function isNonNegativeInteger(value) {
  return Number.isSafeInteger(value) && value >= 0;
}

export function evaluateTrivyImagePolicy(report, image, {
  today = new Date().toISOString().slice(0, 10),
  expectedArtifactName = null,
} = {}) {
  if (!IMAGE_NAMES.has(image) || report?.artifactType !== 'container_image' ||
      typeof report?.artifactName !== 'string' || !Array.isArray(report?.results)) {
    return fail(image, 'invalid_report_identity');
  }

  if (expectedArtifactName === null) {
    const imageTag = report.artifactName.split(':').at(-1) || '';
    const tagPrefix = image + '-';
    const tagSuffix = imageTag.startsWith(tagPrefix) ? imageTag.slice(tagPrefix.length) : '';
    if (!/^[0-9]+-[0-9]+-[a-f0-9]{8}$/.test(tagSuffix)) {
      return fail(image, 'image_tag_mismatch');
    }
  } else {
    const repository = IMAGE_REPOSITORIES[image];
    const immutablePrefix = `${CANDIDATE_REGISTRY}/scrolith/${repository}@sha256:`;
    const digest = typeof expectedArtifactName === 'string' && expectedArtifactName.startsWith(immutablePrefix)
      ? expectedArtifactName.slice(immutablePrefix.length)
      : '';
    if (expectedArtifactName !== report.artifactName || !/^[a-f0-9]{64}$/.test(digest)) {
      return fail(image, 'immutable_reference_mismatch');
    }
  }

  const counts = report.findingCounts;
  if (!counts || !isNonNegativeInteger(counts.vulnerabilities) ||
      !isNonNegativeInteger(counts.misconfigurations) ||
      !isNonNegativeInteger(counts.secrets)) {
    return fail(image, 'invalid_finding_counts');
  }

  const categories = ['Vulnerabilities', 'Misconfigurations', 'Secrets'];
  if (report.results.some((result) => !result || typeof result !== 'object' ||
      categories.some((category) => Object.hasOwn(result, category) && !Array.isArray(result[category])))) {
    return fail(image, 'invalid_result_shape', counts);
  }

  const findings = Object.fromEntries(categories.map((category) => [
    category,
    report.results.flatMap((result) => Array.isArray(result[category]) ? result[category] : []),
  ]));
  const observedCounts = {
    vulnerabilities: findings.Vulnerabilities.length,
    misconfigurations: findings.Misconfigurations.length,
    secrets: findings.Secrets.length,
  };
  if (Object.keys(observedCounts).some((key) => observedCounts[key] !== counts[key])) {
    return fail(image, 'finding_count_mismatch', counts);
  }

  if (counts.vulnerabilities + counts.misconfigurations + counts.secrets === 0) {
    return {
      schemaVersion: 1,
      image,
      decision: 'pass',
      disposition: 'no_findings',
      findingCounts: counts,
    };
  }

  const misconfigurations = report.results.flatMap((result) =>
    Array.isArray(result.Misconfigurations)
      ? result.Misconfigurations.map((finding) => ({ target: result.Target, finding }))
      : []);
  const exactMigratorFinding =
    image === 'migrator' &&
    counts.vulnerabilities === 0 &&
    counts.secrets === 0 &&
    counts.misconfigurations === 1 &&
    misconfigurations.length === 1 &&
    misconfigurations[0].target === report.artifactName &&
    misconfigurations[0].finding?.ID === ACCEPTED_MIGRATOR_FINDING.id &&
    misconfigurations[0].finding?.Type === ACCEPTED_MIGRATOR_FINDING.type &&
    misconfigurations[0].finding?.Severity === ACCEPTED_MIGRATOR_FINDING.severity &&
    misconfigurations[0].finding?.Title === ACCEPTED_MIGRATOR_FINDING.title;

  if (!exactMigratorFinding) return fail(image, 'unaccepted_findings', counts);

  const parsedToday = new Date(String(today) + 'T00:00:00Z');
  if (!Number.isFinite(parsedToday.valueOf()) || parsedToday.toISOString().slice(0, 10) !== today) {
    return fail(image, 'invalid_policy_date', counts);
  }
  if (today > POLICY_REVIEW_BY) return fail(image, 'policy_review_expired', counts);

  return {
    schemaVersion: 1,
    image,
    decision: 'pass',
    disposition: 'accepted_one_shot_migrator_DS-0026',
    findingCounts: counts,
    acceptedFinding: ACCEPTED_MIGRATOR_FINDING,
    rationale: MIGRATOR_RATIONALE,
    reviewBy: POLICY_REVIEW_BY,
  };
}

function main() {
  const [reportPath, image, outputPath, expectedArtifactName] = process.argv.slice(2);
  if (!reportPath || !image || !outputPath) {
    process.stderr.write('Redacted image report, image key, and policy evidence path are required.\n');
    return 2;
  }

  try {
    const report = JSON.parse(readFileSync(reportPath, 'utf8'));
    const result = evaluateTrivyImagePolicy(report, image, {
      expectedArtifactName: expectedArtifactName === undefined ? null : expectedArtifactName,
    });
    writeFileSync(outputPath, JSON.stringify(result, null, 2) + '\n', { mode: 0o600 });
    return result.decision === 'pass' ? 0 : 1;
  } catch {
    process.stderr.write('Candidate image scan policy could not evaluate the redacted report.\n');
    return 2;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = main();
}
