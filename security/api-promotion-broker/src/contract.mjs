import { requestSha256 } from './canonical-json.mjs';

export const TARGET = Object.freeze({
  resourceId: '/subscriptions/d256e51d-950a-4141-9209-462302844a14/resourceGroups/rg-scrolith-sea-prod/providers/Microsoft.App/containerApps/ca-scrolith-api-sea-prod',
  containerName: 'api',
  registry: 'scrolithprodsea2026.azurecr.io',
  repository: 'scrolith-backend-runtime',
});

// This implementation is intentionally restricted to the one already-published
// image. Replacing this approval is a separately reviewed source change.
export const APPROVED_PUBLICATION = Object.freeze({
  sourceCommit: 'ab145b9bdf6902f8d1b19d7d5f06843ab580d355',
  frontendGitlink: '97a00403fc2c95ca560731fa1bd8038b704ca391',
  controlWorkflowSha: 'd8c6a4b050a86eda3724fe036630d31168054481',
  runId: '49266663948',
  runAttempt: 1,
  artifactId: '16740618420',
  artifactName: 'backend-api-release-49266663948-1',
  artifactZipSha256: '96320ffe6dee8e84f54c53e199b4c71e7a73163cec5c912eeaddd9b03f76b8cd',
  archiveSha256: 'a0d1edf391cf8433377f0885ba401f5c44bd09eaa08e032ca9c043b07b6c23d6',
  indexDigest: 'sha256:53fd94a7d55dec31e9e23d2a5ba8f6981d854750db70a9e4bf1aba5f1dd7fb63',
  platform: 'linux/amd64',
  platformDigest: 'sha256:40942e39ea4e7d9605549728c1bc1b488a327c3a2ac995b09948fa40eb2d3d0b',
});

const APP_REPOSITORY = Object.freeze({ name: 'scrolith-social/scrolith', id: '1154699949', ownerId: '343295105' });
const HEX_40 = /^[0-9a-f]{40}$/;
const HEX_64 = /^[0-9a-f]{64}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const RUN_ID = /^[1-9][0-9]{0,19}$/;
const ARTIFACT_ID = /^[1-9][0-9]{0,19}$/;
const TIME = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,3})?Z$/;

const shape = {
  root: ['schemaVersion', 'requestId', 'issuedAt', 'expiresAt', 'source', 'publication', 'promotion', 'target', 'mutation', 'requestSha256'],
  source: ['repository', 'repositoryId', 'ownerId', 'commit', 'frontendGitlink', 'controlWorkflowSha'],
  publication: ['runId', 'runAttempt', 'artifactId', 'artifactName', 'artifactZipSha256', 'archiveSha256', 'identitySha256', 'provenanceSha256', 'sbomSha256', 'scanReportSha256', 'scanSummarySha256', 'scan', 'image'],
  scan: ['status', 'scanner', 'databaseUpdatedAt', 'databaseFreshness', 'scanRunId', 'scanRunAttempt', 'scanArtifactId', 'scope', 'severityCounts', 'findingCount', 'suppressions'],
  image: ['registry', 'repository', 'indexDigest', 'platform', 'platformDigest'],
  promotion: ['workflowPath', 'workflowRef', 'workflowSha', 'runId', 'runAttempt', 'event', 'ref', 'environment', 'jobName', 'checkRunId'],
  target: ['resourceId', 'containerName', 'baselineSha256', 'currentImage'],
  mutation: ['kind', 'imageRef'],
};

function exactKeys(value, expected, label) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new TypeError(`${label} must be an object`);
  const keys = Object.keys(value).sort();
  const want = [...expected].sort();
  if (keys.length !== want.length || keys.some((key, i) => key !== want[i])) throw new TypeError(`${label} has missing or unknown fields`);
}
function text(value, pattern, label) {
  if (typeof value !== 'string' || !pattern.test(value)) throw new TypeError(`${label} is invalid`);
}
function safeInteger(value, min, max, label) {
  if (!Number.isSafeInteger(value) || value < min || value > max) throw new TypeError(`${label} is invalid`);
}
function time(value, label) {
  text(value, TIME, label);
  if (!Number.isFinite(Date.parse(value))) throw new TypeError(`${label} is invalid`);
}
function exact(a, b, label) { if (a !== b) throw new TypeError(`${label} does not match policy`); }

export function validatePromotionRequest(input, { now = Date.now(), maxLifetimeMs = 30 * 60_000, allowedPromotionWorkflowSha = null } = {}) {
  exactKeys(input, shape.root, 'request');
  safeInteger(input.schemaVersion, 1, 1, 'schemaVersion');
  text(input.requestId, UUID, 'requestId');
  time(input.issuedAt, 'issuedAt'); time(input.expiresAt, 'expiresAt');
  const issuedAt = Date.parse(input.issuedAt); const expiresAt = Date.parse(input.expiresAt);
  if (issuedAt > now + 60_000 || expiresAt <= now || expiresAt <= issuedAt || expiresAt - issuedAt > maxLifetimeMs) throw new TypeError('request time window is invalid or expired');

  exactKeys(input.source, shape.source, 'source');
  exact(input.source.repository, APP_REPOSITORY.name, 'source repository');
  exact(input.source.repositoryId, APP_REPOSITORY.id, 'source repository ID');
  exact(input.source.ownerId, APP_REPOSITORY.ownerId, 'source owner ID');
  text(input.source.commit, HEX_40, 'source commit');
  text(input.source.frontendGitlink, HEX_40, 'frontend gitlink');
  text(input.source.controlWorkflowSha, HEX_40, 'control workflow SHA');
  exact(input.source.commit, APPROVED_PUBLICATION.sourceCommit, 'approved source commit');
  exact(input.source.frontendGitlink, APPROVED_PUBLICATION.frontendGitlink, 'approved frontend gitlink');
  exact(input.source.controlWorkflowSha, APPROVED_PUBLICATION.controlWorkflowSha, 'approved control workflow SHA');

  exactKeys(input.publication, shape.publication, 'publication');
  text(input.publication.runId, RUN_ID, 'publication run ID');
  safeInteger(input.publication.runAttempt, 1, 100, 'publication attempt');
  text(input.publication.artifactId, ARTIFACT_ID, 'publication artifact ID');
  text(input.publication.artifactName, /^backend-api-release-[1-9][0-9]*-[1-9][0-9]*$/, 'artifact name');
  for (const key of ['runId', 'runAttempt', 'artifactId', 'artifactName', 'artifactZipSha256', 'archiveSha256']) {
    exact(input.publication[key], APPROVED_PUBLICATION[key], `approved publication ${key}`);
  }
  for (const key of ['artifactZipSha256', 'archiveSha256', 'identitySha256', 'provenanceSha256', 'sbomSha256', 'scanReportSha256', 'scanSummarySha256']) text(input.publication[key], HEX_64, key);
  exactKeys(input.publication.scan, shape.scan, 'scan evidence');
  exact(input.publication.scan.status, 'completed-no-findings', 'scan status');
  text(input.publication.scan.scanner, /^Trivy 0\.76\.2$/, 'scanner version');
  if (input.publication.scan.databaseUpdatedAt === 'UNAVAILABLE') {
    exact(input.publication.scan.databaseFreshness, 'not-recorded', 'scan database freshness');
  } else {
    time(input.publication.scan.databaseUpdatedAt, 'scan database timestamp');
    exact(input.publication.scan.databaseFreshness, 'recorded', 'scan database freshness');
  }
  text(input.publication.scan.scanRunId, RUN_ID, 'scan run ID');
  safeInteger(input.publication.scan.scanRunAttempt, 1, 100, 'scan run attempt');
  text(input.publication.scan.scanArtifactId, ARTIFACT_ID, 'scan artifact ID');
  exact(input.publication.scan.scope, 'vulnerability-only', 'scan scope');
  exactKeys(input.publication.scan.severityCounts, ['UNKNOWN', 'LOW', 'MEDIUM', 'HIGH', 'CRITICAL'], 'severity counts');
  for (const severity of ['UNKNOWN', 'LOW', 'MEDIUM', 'HIGH', 'CRITICAL']) safeInteger(input.publication.scan.severityCounts[severity], 0, 1_000_000, `scan ${severity}`);
  safeInteger(input.publication.scan.findingCount, 0, 0, 'scan finding count');
  exact(input.publication.scan.suppressions, 0, 'scan suppressions');
  for (const count of Object.values(input.publication.scan.severityCounts)) exact(count, 0, 'scan severity count');
  exactKeys(input.publication.image, shape.image, 'image identity');
  exact(input.publication.image.registry, TARGET.registry, 'registry');
  exact(input.publication.image.repository, TARGET.repository, 'repository');
  text(input.publication.image.indexDigest, /^sha256:[0-9a-f]{64}$/, 'OCI index digest');
  exact(input.publication.image.platform, 'linux/amd64', 'image platform');
  text(input.publication.image.platformDigest, /^sha256:[0-9a-f]{64}$/, 'platform manifest digest');
  exact(input.publication.image.indexDigest, APPROVED_PUBLICATION.indexDigest, 'approved OCI index digest');
  exact(input.publication.image.platform, APPROVED_PUBLICATION.platform, 'approved platform');
  exact(input.publication.image.platformDigest, APPROVED_PUBLICATION.platformDigest, 'approved platform digest');

  exactKeys(input.promotion, shape.promotion, 'promotion context');
  exact(input.promotion.workflowPath, '.github/workflows/api-promotion.yml', 'promotion workflow path');
  text(input.promotion.workflowSha, HEX_40, 'promotion workflow SHA');
  exact(input.promotion.workflowRef, 'scrolith-social/scrolith/.github/workflows/api-promotion.yml@refs/heads/main', 'promotion workflow ref');
  if (allowedPromotionWorkflowSha) exact(input.promotion.workflowSha, allowedPromotionWorkflowSha, 'promotion workflow SHA');
  text(input.promotion.runId, RUN_ID, 'promotion run ID');
  safeInteger(input.promotion.runAttempt, 1, 100, 'promotion run attempt');
  exact(input.promotion.event, 'workflow_dispatch', 'promotion event');
  exact(input.promotion.ref, 'refs/heads/main', 'promotion ref');
  exact(input.promotion.environment, 'production-api-promotion', 'promotion approval environment');
  exact(input.promotion.jobName, 'prepare-api-promotion', 'promotion preparation job');
  text(input.promotion.checkRunId, RUN_ID, 'promotion preparation check-run ID');
  if (input.promotion.runId === input.publication.runId) throw new TypeError('promotion run must be distinct from publication run');

  exactKeys(input.target, shape.target, 'target');
  exact(input.target.resourceId.toLowerCase(), TARGET.resourceId.toLowerCase(), 'target resource ID');
  exact(input.target.containerName, TARGET.containerName, 'target container');
  text(input.target.baselineSha256, HEX_64, 'baseline digest');
  text(input.target.currentImage, /^scrolithprodsea2026\.azurecr\.io\/scrolith-backend-runtime@sha256:[0-9a-f]{64}$/, 'current image');
  exactKeys(input.mutation, shape.mutation, 'mutation');
  exact(input.mutation.kind, 'replace-image-only', 'mutation kind');
  const imageRef = `${TARGET.registry}/${TARGET.repository}@${input.publication.image.indexDigest}`;
  exact(input.mutation.imageRef, imageRef, 'mutation image');

  text(input.requestSha256, HEX_64, 'request SHA-256');
  if (requestSha256(input) !== input.requestSha256) throw new TypeError('request hash mismatch');
  return Object.freeze({ request: input, requestSha256: input.requestSha256, targetKey: TARGET.resourceId.toLowerCase() });
}

export function buildPromotionRequest({ requestId, issuedAt, expiresAt, source, publication, promotion, baselineSha256, currentImage }) {
  const request = Object.assign(Object.create(null), {
    schemaVersion: 1,
    requestId,
    issuedAt,
    expiresAt,
    source,
    publication,
    promotion,
    target: { resourceId: TARGET.resourceId, containerName: TARGET.containerName, baselineSha256, currentImage },
    mutation: { kind: 'replace-image-only', imageRef: `${TARGET.registry}/${TARGET.repository}@${publication.image.indexDigest}` },
  });
  request.requestSha256 = requestSha256(request);
  return request;
}
