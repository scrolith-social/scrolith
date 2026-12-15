import { createHash } from 'node:crypto';
import { APPROVED_PUBLICATION, TARGET } from './contract.mjs';
import { appBaseline } from './image-update.mjs';
import { extractGitHubArtifactZip, sha256Buffer } from './github-artifact-zip.mjs';

const WORKFLOW_PATH = '.github/workflows/backend-api-production-release.yml';
const REQUIRED_FILES = Object.freeze({
  archive: 'scrolith-backend-runtime.oci.tar',
  identity: 'backend-api-release-evidence/image-identity.json',
  provenance: 'backend-api-release-evidence/build-provenance.json',
  sbom: 'backend-api-release-evidence/image-sbom.cdx.json',
  scanReport: 'backend-api-release-evidence/trivy-report.json',
  scanSummary: 'backend-api-release-evidence/trivy-summary.json',
});
const SEVERITIES = Object.freeze(['UNKNOWN', 'LOW', 'MEDIUM', 'HIGH', 'CRITICAL']);

function hash(text) { return createHash('sha256').update(text).digest('hex'); }
function fail(message) { throw new Error(message); }

function parseJson(entries, path, maxBytes) {
  const bytes = entries.get(path);
  if (!bytes || bytes.length === 0 || bytes.length > maxBytes) fail('Approved publication evidence file is absent or outside size policy');
  try { return JSON.parse(bytes.toString('utf8')); }
  catch { fail('Approved publication evidence JSON is malformed'); }
}

function verifySuccessfulRun(run, jobs, runId, attempt) {
  if (String(run?.id) !== runId || Number(run?.run_attempt) !== attempt ||
      run?.event !== 'workflow_dispatch' || run?.head_branch !== 'main' ||
      run?.head_sha !== APPROVED_PUBLICATION.controlWorkflowSha || run?.path !== WORKFLOW_PATH ||
      run?.status !== 'completed' || run?.conclusion !== 'success' ||
      run?.repository?.full_name !== 'scrolith-social/scrolith' || String(run?.repository?.id) !== '1154699949' ||
      !Array.isArray(jobs)) fail('Approved publication workflow run identity is invalid');

  const outcomes = new Map();
  for (const [jobName, conclusion] of [
    ['Build and scan exact backend source without cloud credentials', 'success'],
    ['Publish only the approved scanned image after production approval', 'success'],
    ['Deploy only the API image digest after a separate production approval', 'skipped'],
  ]) {
    const matches = jobs.filter(job => job.name === jobName && job.status === 'completed' && job.conclusion === conclusion);
    if (matches.length !== 1) fail('Approved publication workflow job outcomes are incomplete');
    outcomes.set(jobName, matches[0].conclusion);
  }
  return outcomes;
}

function verifyScan(summary, rawReport) {
  if (summary?.imageDigest !== APPROVED_PUBLICATION.indexDigest || summary?.scanner !== 'Trivy 0.76.2' ||
      summary?.scanStatus !== 'completed-no-findings' || summary?.exitCode !== 0 ||
      summary?.noSuppressions !== true || summary?.findingCount !== 0) {
    fail('Approved publication scan summary is not an unsuppressed zero-finding result');
  }
  const counts = summary.severityCounts;
  if (!counts || SEVERITIES.some(level => counts[level] !== 0)) fail('Approved publication severity counts are not zero');
  if (!rawReport || typeof rawReport !== 'object' || !Array.isArray(rawReport.Results)) fail('Approved publication raw scan report is malformed');
  for (const result of rawReport.Results) {
    if ((result?.Vulnerabilities ?? []).length > 0) fail('Approved publication raw scan report contains vulnerabilities');
  }
  return counts;
}

/** Fetch and verify the one source-pinned publication artifact, entirely in memory. */
export class GitHubPublicationEvidenceVerifier {
  constructor({ github, arm }) {
    if (typeof github?.getRunAttempt !== 'function' || typeof github?.listRunJobs !== 'function' ||
        typeof github?.listWorkflowArtifacts !== 'function' || typeof github?.downloadArtifactZip !== 'function' ||
        typeof arm?.getApiApp !== 'function') throw new TypeError('Publication evidence reader capabilities are unavailable');
    this.github = github;
    this.arm = arm;
  }

  async verifyApprovedPublication({ runId, runAttempt }) {
    if (String(runId) !== APPROVED_PUBLICATION.runId || runAttempt !== APPROVED_PUBLICATION.runAttempt) {
      fail('Publication request does not match the source-pinned run');
    }
    const [run, jobs, artifacts] = await Promise.all([
      this.github.getRunAttempt(runId, runAttempt),
      this.github.listRunJobs(runId, runAttempt),
      this.github.listWorkflowArtifacts(runId),
    ]);
    verifySuccessfulRun(run, jobs, runId, runAttempt);
    const matching = artifacts.filter(item => String(item.id) === APPROVED_PUBLICATION.artifactId &&
      item.name === APPROVED_PUBLICATION.artifactName && item.expired === false &&
      String(item.workflow_run?.id) === runId && item.workflow_run?.head_sha === APPROVED_PUBLICATION.controlWorkflowSha &&
      item.digest === 'sha256:' + APPROVED_PUBLICATION.artifactZipSha256);
    if (matching.length !== 1) fail('Source-pinned publication artifact is missing or changed');

    const zip = await this.github.downloadArtifactZip(APPROVED_PUBLICATION.artifactId);
    if (sha256Buffer(zip) !== APPROVED_PUBLICATION.artifactZipSha256) fail('Downloaded publication artifact digest differs from the source pin');
    const entries = extractGitHubArtifactZip(zip);
    for (const [key, path] of Object.entries(REQUIRED_FILES)) {
      if (!entries.has(path)) fail('Publication artifact is missing a required evidence file');
    }

    const archive = entries.get(REQUIRED_FILES.archive);
    const identityBytes = entries.get(REQUIRED_FILES.identity);
    const provenanceBytes = entries.get(REQUIRED_FILES.provenance);
    const sbomBytes = entries.get(REQUIRED_FILES.sbom);
    const scanReportBytes = entries.get(REQUIRED_FILES.scanReport);
    const scanSummaryBytes = entries.get(REQUIRED_FILES.scanSummary);
    if (archive.length > 300 * 1024 * 1024 || sbomBytes.length > 100 * 1024 * 1024 ||
        scanReportBytes.length > 100 * 1024 * 1024 || scanSummaryBytes.length > 10 * 1024 * 1024) {
      fail('Publication evidence file exceeds the runtime size policy');
    }
    if (hash(archive) !== APPROVED_PUBLICATION.archiveSha256) fail('Published OCI archive digest does not match its source pin');

    const identity = parseJson(entries, REQUIRED_FILES.identity, 1024 * 1024);
    const provenance = parseJson(entries, REQUIRED_FILES.provenance, 10 * 1024 * 1024);
    const scanSummary = parseJson(entries, REQUIRED_FILES.scanSummary, 10 * 1024 * 1024);
    const rawReport = parseJson(entries, REQUIRED_FILES.scanReport, 100 * 1024 * 1024);
    const severityCounts = verifyScan(scanSummary, rawReport);
    if (identity?.sourceCommit !== APPROVED_PUBLICATION.sourceCommit ||
        identity?.frontendGitlink !== APPROVED_PUBLICATION.frontendGitlink ||
        identity?.imageDigest !== APPROVED_PUBLICATION.indexDigest ||
        identity?.platformManifestDigest !== APPROVED_PUBLICATION.platformDigest ||
        identity?.ociArchiveSha256 !== APPROVED_PUBLICATION.archiveSha256 ||
        provenance?.sourceCommit !== APPROVED_PUBLICATION.sourceCommit ||
        provenance?.frontendGitlink !== APPROVED_PUBLICATION.frontendGitlink ||
        String(provenance?.workflowRunId) !== runId || Number(provenance?.workflowRunAttempt) !== runAttempt ||
        provenance?.image?.imageDigest !== APPROVED_PUBLICATION.indexDigest ||
        provenance?.image?.platformManifestDigest !== APPROVED_PUBLICATION.platformDigest ||
        scanSummary?.database?.VulnerabilityDB?.UpdatedAt && typeof scanSummary.database.VulnerabilityDB.UpdatedAt !== 'string') {
      fail('Publication source, image, workflow provenance, or scan metadata differs from the source pin');
    }
    const archiveChecksum = entries.get('backend-api-release-evidence/oci-archive.sha256');
    if (archiveChecksum && !new RegExp('^' + APPROVED_PUBLICATION.archiveSha256 + '\\s+scrolith-backend-runtime\\.oci\\.tar\\s*$').test(archiveChecksum.toString('utf8'))) {
      fail('Publication archive checksum record is inconsistent');
    }

    const app = await this.arm.getApiApp();
    const baseline = appBaseline(app);
    if (!new RegExp('^' + TARGET.registry.replaceAll('.', '\\.') + '/' + TARGET.repository + '@sha256:[0-9a-f]{64}$').test(baseline.image)) {
      fail('Current API image is outside the fixed production repository');
    }
    const databaseUpdatedAt = scanSummary.database?.VulnerabilityDB?.UpdatedAt;
    const validTimestamp = typeof databaseUpdatedAt === 'string' && Number.isFinite(Date.parse(databaseUpdatedAt));
    const databaseTimestamp = validTimestamp ? new Date(databaseUpdatedAt).toISOString() : 'UNAVAILABLE';
    const publication = {
      runId: APPROVED_PUBLICATION.runId,
      runAttempt: APPROVED_PUBLICATION.runAttempt,
      artifactId: APPROVED_PUBLICATION.artifactId,
      artifactName: APPROVED_PUBLICATION.artifactName,
      artifactZipSha256: APPROVED_PUBLICATION.artifactZipSha256,
      archiveSha256: APPROVED_PUBLICATION.archiveSha256,
      identitySha256: hash(identityBytes),
      provenanceSha256: hash(provenanceBytes),
      sbomSha256: hash(sbomBytes),
      scanReportSha256: hash(scanReportBytes),
      scanSummarySha256: hash(scanSummaryBytes),
      scan: {
        status: 'completed-no-findings',
        scanner: 'Trivy 0.76.2',
        databaseUpdatedAt: databaseTimestamp,
        databaseFreshness: validTimestamp ? 'recorded' : 'not-recorded',
        scanRunId: APPROVED_PUBLICATION.runId,
        scanRunAttempt: APPROVED_PUBLICATION.runAttempt,
        scanArtifactId: APPROVED_PUBLICATION.artifactId,
        scope: 'vulnerability-only',
        severityCounts,
        findingCount: 0,
        suppressions: 0,
      },
      image: {
        registry: TARGET.registry,
        repository: TARGET.repository,
        indexDigest: APPROVED_PUBLICATION.indexDigest,
        platform: APPROVED_PUBLICATION.platform,
        platformDigest: APPROVED_PUBLICATION.platformDigest,
      },
    };
    return {
      source: {
        repository: 'scrolith-social/scrolith',
        repositoryId: '1154699949',
        ownerId: '343295105',
        commit: APPROVED_PUBLICATION.sourceCommit,
        frontendGitlink: APPROVED_PUBLICATION.frontendGitlink,
        controlWorkflowSha: APPROVED_PUBLICATION.controlWorkflowSha,
      },
      publication,
      target: {
        resourceId: TARGET.resourceId,
        currentImage: baseline.image,
        baselineSha256: baseline.sha256,
      },
    };
  }
}
