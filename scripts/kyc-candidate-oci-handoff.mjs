import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { resolveSourceProfile, SOURCE_PROFILES } from './kyc-candidate-source-profiles.mjs';

export const ROOT_SHA = SOURCE_PROFILES['approved-release'].rootCommit;
export const FRONTEND_SHA = SOURCE_PROFILES['approved-release'].frontendGitlink;
const REDIS_SOURCE = 'redis:7.4.12-alpine3.22@sha256:e4ee3e03ce8f75471f40937a7c6b2b0e500390b6812fcdf5cb32c01295ded446';
export const EXPECTED_BUILD_SOURCES = Object.freeze({
  api: Object.freeze({ row: 'none', provenance: null }),
  migrator: Object.freeze({ row: 'none', provenance: null }),
  frontend: Object.freeze({ row: 'none', provenance: null }),
  clamav: Object.freeze({ row: 'none', provenance: null }),
  'clamav-tls-bridge': Object.freeze({
    row: 'golang:1.27.5-alpine3.24@sha256:36cfc34f83827376c65008785f9be4be7928cfc9ac6c211f891b5380c15e4f5c',
    provenance: 'golang:1.27.5-alpine3.24@sha256:36cfc34f83827376c65008785f9be4be7928cfc9ac6c211f891b5380c15e4f5c',
  }),
  redis: Object.freeze({ row: REDIS_SOURCE, provenance: REDIS_SOURCE }),
});
const columns = ['key', 'repository', 'local_tag', 'archive_sha256', 'index_digest', 'platform_manifest_digest', 'config_digest', 'source_image', 'archive_file', 'sbom_sha256', 'scan_summary_sha256', 'scan_input_identity_sha256'];

export const expectedImages = Object.freeze([
  ['api', 'scrolith/kyc-api'], ['migrator', 'scrolith/kyc-migrator'],
  ['frontend', 'scrolith/kyc-frontend-candidate'], ['clamav', 'scrolith/clamav'],
  ['clamav-tls-bridge', 'scrolith/clamav-tls-bridge'], ['redis', 'scrolith/kyc-redis'],
]);

const SOURCE_SHA_PATTERN = /^[a-f0-9]{40}$/;

export function sourceImageLocalTag(key, runId, runAttempt, sourceSha) {
  if (!expectedImages.some(([expectedKey]) => expectedKey === key) ||
      !/^[1-9][0-9]*$/.test(String(runId)) ||
      !/^[1-9][0-9]*$/.test(String(runAttempt)) ||
      !SOURCE_SHA_PATTERN.test(sourceSha)) fail();
  return `kyc-candidate-local:${key}-${runId}-${runAttempt}-${sourceSha.slice(0, 8)}`;
}

function fail() { throw new Error('candidate image handoff evidence is invalid'); }

async function sha256File(path) {
  const hash = createHash('sha256');
  await new Promise((resolvePromise, rejectPromise) => {
    const stream = createReadStream(path);
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('error', rejectPromise);
    stream.on('end', resolvePromise);
  });
  return hash.digest('hex');
}

function parseKeyValues(text) {
  const values = new Map();
  for (const line of text.trim().split(/\r?\n/)) {
    const index = line.indexOf('=');
    if (index < 1) fail();
    const key = line.slice(0, index);
    if (values.has(key)) fail();
    values.set(key, line.slice(index + 1));
  }
  return values;
}

function assertSha256(value, prefixed = false) {
  if (prefixed ? !/^sha256:[a-f0-9]{64}$/.test(value) : !/^[a-f0-9]{64}$/.test(value)) fail();
}

const FINDING_CATEGORIES = Object.freeze(['vulnerabilities', 'misconfigurations', 'secrets']);
const ZERO_FINDING_COUNTS = Object.freeze({ vulnerabilities: 0, misconfigurations: 0, secrets: 0 });
const MIGRATOR_FINDING_COUNTS = Object.freeze({ vulnerabilities: 0, misconfigurations: 1, secrets: 0 });
const MIGRATOR_FINDING = Object.freeze({
  id: 'DS-0026',
  type: 'Dockerfile Security Check',
  title: 'No HEALTHCHECK defined',
  severity: 'LOW',
  resolution: 'Add HEALTHCHECK instruction in Dockerfile',
});
const MIGRATOR_POLICY_RATIONALE = 'The one-shot migration job reports success or failure through its process exit code; a Docker HEALTHCHECK would not provide a useful job outcome.';

function hasExactFindingCounts(actual, expected) {
  return actual && typeof actual === 'object' && !Array.isArray(actual) &&
    Object.keys(actual).length === FINDING_CATEGORIES.length &&
    FINDING_CATEGORIES.every((key) => Number.isSafeInteger(actual[key]) && actual[key] === expected[key]);
}

async function validateFindingsPolicy(evidenceDir, expectedKey, summary) {
  const isMigrator = expectedKey === 'migrator';
  const expectedCounts = isMigrator ? MIGRATOR_FINDING_COUNTS : ZERO_FINDING_COUNTS;
  if (!hasExactFindingCounts(summary?.findingCounts, expectedCounts) || !Array.isArray(summary?.results)) fail();

  const collect = (field) => summary.results.flatMap((result) =>
    Array.isArray(result?.[field]) ? result[field] : []);
  const vulnerabilities = collect('Vulnerabilities');
  const misconfigurations = collect('Misconfigurations');
  const secrets = collect('Secrets');
  if (vulnerabilities.length !== expectedCounts.vulnerabilities ||
      misconfigurations.length !== expectedCounts.misconfigurations ||
      secrets.length !== expectedCounts.secrets) fail();

  const policy = JSON.parse(await readFile(resolve(evidenceDir, `${expectedKey}-image-policy-disposition.json`), 'utf8'));
  if (policy?.schemaVersion !== 1 || policy?.image !== expectedKey || policy?.decision !== 'pass' ||
      !hasExactFindingCounts(policy?.findingCounts, expectedCounts)) fail();

  if (isMigrator) {
    const finding = misconfigurations[0];
    const accepted = policy.acceptedFinding;
    if (policy.disposition !== 'accepted_one_shot_migrator_DS-0026' ||
        !accepted || Object.keys(accepted).length !== 4 ||
        accepted.id !== MIGRATOR_FINDING.id ||
        accepted.type !== MIGRATOR_FINDING.type ||
        accepted.title !== MIGRATOR_FINDING.title ||
        accepted.severity !== MIGRATOR_FINDING.severity ||
        policy.rationale !== MIGRATOR_POLICY_RATIONALE ||
        policy.reviewBy !== '2027-03-04' ||
        finding?.ID !== MIGRATOR_FINDING.id ||
        finding?.Type !== MIGRATOR_FINDING.type ||
        finding?.Title !== MIGRATOR_FINDING.title ||
        finding?.Severity !== MIGRATOR_FINDING.severity ||
        finding?.Resolution !== MIGRATOR_FINDING.resolution) fail();
  } else if (policy.disposition !== 'no_findings' || policy.acceptedFinding !== undefined ||
      policy.rationale !== undefined || policy.reviewBy !== undefined) {
    fail();
  }
}

async function validateRow(fields, archiveDir, evidenceDir, expectedKey, expectedRepository, sourceProfile) {
  if (fields.length !== columns.length) fail();
  const row = Object.fromEntries(columns.map((column, index) => [column, fields[index]]));
  if (row.key !== expectedKey || row.repository !== expectedRepository) fail();
  const expectedBuildSource = EXPECTED_BUILD_SOURCES[expectedKey];
  if (!expectedBuildSource || row.source_image !== expectedBuildSource.row) fail();
  const localTagParts = /^kyc-candidate-local:([a-z0-9-]+)-([1-9][0-9]*)-([1-9][0-9]*)-([a-f0-9]{8})$/.exec(row.local_tag);
  if (!localTagParts || localTagParts[1] !== expectedKey ||
      localTagParts[4] !== sourceProfile.rootCommit.slice(0, 8) ||
      sourceImageLocalTag(expectedKey, localTagParts[2], localTagParts[3], sourceProfile.rootCommit) !== row.local_tag) fail();
  if (row.archive_file !== `${expectedKey}${sourceProfile.archiveSuffix}.tar`) fail();
  for (const field of ['archive_sha256', 'sbom_sha256', 'scan_summary_sha256', 'scan_input_identity_sha256']) assertSha256(row[field]);
  for (const field of ['index_digest', 'platform_manifest_digest', 'config_digest']) assertSha256(row[field], true);
  if (await sha256File(resolve(archiveDir, row.archive_file)) !== row.archive_sha256) fail();
  const sbomPath = resolve(evidenceDir, `${expectedKey}-sbom.cdx.json`);
  if (await sha256File(sbomPath) !== row.sbom_sha256) fail();
  const sbom = JSON.parse(await readFile(sbomPath, 'utf8'));
  const sbomProperties = sbom?.metadata?.properties;
  if (sbom?.bomFormat !== 'CycloneDX' || !Array.isArray(sbomProperties)) fail();
  const sourceProperties = new Map();
  for (const property of sbomProperties) {
    if (typeof property?.name !== 'string' || sourceProperties.has(property.name)) fail();
    sourceProperties.set(property.name, property.value);
  }
  if (sourceProperties.get('scrolith.source.profile') !== sourceProfile.name ||
      sourceProperties.get('scrolith.source.rootCommit') !== sourceProfile.rootCommit ||
      sourceProperties.get('scrolith.source.frontendGitlink') !== sourceProfile.frontendGitlink ||
      sourceProperties.get('scrolith.artifact.ociArchiveSha256') !== row.archive_sha256 ||
      sourceProperties.get('scrolith.artifact.ociIndexDigest') !== row.index_digest) fail();

  const scanInputPath = resolve(evidenceDir, `${expectedKey}-scan-input-identity.json`);
  if (await sha256File(scanInputPath) !== row.scan_input_identity_sha256) fail();
  const scanInput = JSON.parse(await readFile(scanInputPath, 'utf8'));
  if (scanInput?.schemaVersion !== 1 || scanInput?.inputType !== 'oci-layout-directory' ||
      scanInput?.reference !== row.local_tag.slice('kyc-candidate-local:'.length) ||
      scanInput?.archiveSha256 !== row.archive_sha256 ||
      scanInput?.platformManifestDigest !== row.platform_manifest_digest ||
      scanInput?.scanInputManifestDigest !== row.platform_manifest_digest ||
      !/^[a-f0-9]{64}$/.test(scanInput?.ociLayoutIndexSha256 ?? '')) fail();

  const summaryPath = resolve(evidenceDir, `${expectedKey}-image-redacted.json`);
  if (await sha256File(summaryPath) !== row.scan_summary_sha256) fail();
  const summary = JSON.parse(await readFile(summaryPath, 'utf8'));
  await validateFindingsPolicy(evidenceDir, expectedKey, summary);
  const scanStatus = parseKeyValues(await readFile(resolve(evidenceDir, `${expectedKey}-image-scan-status.txt`), 'utf8'));
  if (scanStatus.get('scanner_exit_code') !== '0' || scanStatus.has('findings_or_scanner_failure')) fail();

  const provenance = JSON.parse(await readFile(resolve(evidenceDir, `${expectedKey}-source-image-provenance.json`), 'utf8'));
  if (provenance?.source?.sourceProfile !== sourceProfile.name ||
      provenance?.source?.rootCommit !== sourceProfile.rootCommit ||
      provenance?.source?.frontendGitlink !== sourceProfile.frontendGitlink ||
      provenance?.build?.sourceImage !== expectedBuildSource.provenance ||
      provenance?.artifact?.destination !== 'local-oci-archive' || provenance?.artifact?.published !== false ||
      provenance?.artifact?.registry !== null || provenance?.artifact?.archiveFile !== row.archive_file ||
      provenance?.artifact?.ociArchiveSha256 !== row.archive_sha256 ||
      provenance?.artifact?.ociIndexDigest !== row.index_digest ||
      provenance?.artifact?.platformManifestDigest !== row.platform_manifest_digest ||
      provenance?.artifact?.configDigest !== row.config_digest) fail();
  const metadata = JSON.parse(await readFile(resolve(evidenceDir, `${expectedKey}-buildx-metadata.json`), 'utf8'));
  if ((metadata['containerimage.config.digest'] !== undefined &&
       metadata['containerimage.config.digest'] !== row.config_digest) ||
      ![row.index_digest, row.platform_manifest_digest].includes(metadata['containerimage.digest'])) fail();
  const descriptorDigest = metadata['containerimage.descriptor']?.digest;
  if (descriptorDigest !== undefined && ![row.index_digest, row.platform_manifest_digest].includes(descriptorDigest)) fail();
}

async function validateHandoffForSourceProfile(evidenceDir, archiveDir, sourceProfile) {
  if (!sourceProfile || !SOURCE_SHA_PATTERN.test(sourceProfile.rootCommit) ||
      !SOURCE_SHA_PATTERN.test(sourceProfile.frontendGitlink) ||
      sourceProfile.artifactDestination !== 'local-oci-archive') fail();
  const source = parseKeyValues(await readFile(resolve(evidenceDir, 'source-verification.txt'), 'utf8'));
  if (source.get('source_profile') !== sourceProfile.name ||
      source.get('root_commit') !== sourceProfile.rootCommit ||
      source.get('frontend_gitlink') !== sourceProfile.frontendGitlink ||
      source.get('artifact_destination') !== 'local-oci-archive' ||
      source.get('published') !== 'false') fail();
  const lines = (await readFile(resolve(evidenceDir, 'local-images.tsv'), 'utf8')).trimEnd().split(/\r?\n/);
  if (lines.shift() !== columns.join('\t') || lines.length !== expectedImages.length) fail();
  for (let index = 0; index < expectedImages.length; index += 1) {
    await validateRow(lines[index].split('\t'), archiveDir, evidenceDir, ...expectedImages[index], sourceProfile);
  }
  return { validatedImages: expectedImages.length };
}

export async function validateFinalSourceScanOnlyHandoff(evidenceDir, archiveDir) {
  return validateHandoffForSourceProfile(evidenceDir, archiveDir,
    resolveSourceProfile('final-source-scan-only'));
}

export async function validateHandoff(evidenceDir, archiveDir) {
  return validateHandoffForSourceProfile(evidenceDir, archiveDir,
    resolveSourceProfile('approved-release'));
}

async function main(args) {
  if (args.length === 2) {
    await validateHandoff(args[0], args[1]);
  } else if (args.length === 3 && args[2] === '--final-source-scan-only') {
    await validateFinalSourceScanOnlyHandoff(args[0], args[1]);
  } else {
    throw new Error('invalid arguments');
  }
  process.stdout.write('validated_scanned_oci_handoffs=6\n');
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main(process.argv.slice(2)).catch(() => {
    process.stderr.write('Candidate OCI handoff evidence validation failed; details omitted.\n');
    process.exitCode = 1;
  });
}
