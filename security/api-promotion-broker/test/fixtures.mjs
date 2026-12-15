import { APPROVED_PUBLICATION, TARGET, buildPromotionRequest } from '../src/contract.mjs';
import { appBaseline } from '../src/image-update.mjs';

export const PROMOTION_WORKFLOW_SHA = 'a'.repeat(40);
export const WORKFLOW_REF = 'scrolith-social/scrolith/.github/workflows/api-promotion.yml@refs/heads/main';
export const CURRENT_IMAGE = TARGET.registry + '/' + TARGET.repository + '@sha256:' + '1'.repeat(64);

export function makeApp(overrides = {}) {
  const base = {
    id: TARGET.resourceId,
    name: 'ca-scrolith-api-sea-prod',
    type: 'Microsoft.App/containerApps',
    location: 'southeastasia',
    tags: { service: 'api' },
    identity: { type: 'UserAssigned', userAssignedIdentities: { '/subscriptions/x/resourceGroups/r/providers/Microsoft.ManagedIdentity/userAssignedIdentities/api': {} } },
    properties: {
      provisioningState: 'Succeeded',
      latestRevisionName: 'api--current',
      latestReadyRevisionName: 'api--current',
      managedEnvironmentId: '/subscriptions/x/resourceGroups/r/providers/Microsoft.App/managedEnvironments/e',
      workloadProfileName: 'Consumption',
      configuration: {
        activeRevisionsMode: 'Single',
        ingress: { external: true, targetPort: 8080, transport: 'auto', allowInsecure: false, traffic: [{ latestRevision: true, weight: 100 }] },
        registries: [{ server: TARGET.registry, identity: 'system' }],
        secrets: [{ name: 'db', keyVaultUrl: 'https://vault.vault.azure.net/secrets/db/version', identity: 'system' }],
      },
      template: {
        containers: [
          { name: 'api', image: CURRENT_IMAGE, resources: { cpu: 1, memory: '2Gi' }, env: [{ name: 'NODE_ENV', value: 'production' }, { name: 'DATABASE_URL', secretRef: 'db' }], probes: [{ type: 'Readiness', httpGet: { path: '/api/readyz', port: 8080 } }] },
          { name: 'sidecar', image: 'example.invalid/metrics@sha256:' + '2'.repeat(64), resources: { cpu: 0.1, memory: '128Mi' }, env: [], probes: [] },
        ],
        scale: { minReplicas: 1, maxReplicas: 3, rules: [] },
        volumes: [],
        initContainers: [],
        revisionSuffix: 'current',
      },
    },
    etag: 'W/"opaque"',
    systemData: { createdAt: '2026-01-01T00:00:00Z' },
  };
  return { ...base, ...overrides, properties: { ...base.properties, ...(overrides.properties ?? {}) } };
}

export function makePublicationEvidence(app = makeApp()) {
  const zeros = { UNKNOWN: 0, LOW: 0, MEDIUM: 0, HIGH: 0, CRITICAL: 0 };
  return {
    source: {
      repository: 'scrolith-social/scrolith',
      repositoryId: '1154699949',
      ownerId: '343295105',
      commit: APPROVED_PUBLICATION.sourceCommit,
      frontendGitlink: APPROVED_PUBLICATION.frontendGitlink,
      controlWorkflowSha: APPROVED_PUBLICATION.controlWorkflowSha,
    },
    publication: {
      runId: APPROVED_PUBLICATION.runId,
      runAttempt: APPROVED_PUBLICATION.runAttempt,
      artifactId: APPROVED_PUBLICATION.artifactId,
      artifactName: APPROVED_PUBLICATION.artifactName,
      artifactZipSha256: APPROVED_PUBLICATION.artifactZipSha256,
      archiveSha256: APPROVED_PUBLICATION.archiveSha256,
      identitySha256: '2'.repeat(64),
      provenanceSha256: '3'.repeat(64),
      sbomSha256: '4'.repeat(64),
      scanReportSha256: '5'.repeat(64),
      scanSummarySha256: '6'.repeat(64),
      scan: {
        status: 'completed-no-findings',
        scanner: 'Trivy 0.76.2',
        databaseUpdatedAt: 'UNAVAILABLE',
        databaseFreshness: 'not-recorded',
        scanRunId: '49266663948',
        scanRunAttempt: 1,
        scanArtifactId: APPROVED_PUBLICATION.artifactId,
        scope: 'vulnerability-only',
        severityCounts: zeros,
        findingCount: 0,
        suppressions: 0,
      },
      image: {
        registry: APPROVED_PUBLICATION.registry ?? TARGET.registry,
        repository: APPROVED_PUBLICATION.repository ?? TARGET.repository,
        indexDigest: APPROVED_PUBLICATION.indexDigest,
        platform: APPROVED_PUBLICATION.platform,
        platformDigest: APPROVED_PUBLICATION.platformDigest,
      },
    },
    target: {
      resourceId: TARGET.resourceId,
      currentImage: CURRENT_IMAGE,
      baselineSha256: appBaseline(app).sha256,
    },
  };
}

export function makeRequest(app = makeApp(), now = Date.now()) {
  const evidence = makePublicationEvidence(app);
  return buildPromotionRequest({
    requestId: '4a1e66d5-8d41-46f3-9564-438e19a862a1',
    issuedAt: new Date(now).toISOString(),
    expiresAt: new Date(now + 10 * 60_000).toISOString(),
    source: evidence.source,
    publication: evidence.publication,
    promotion: {
      workflowPath: '.github/workflows/api-promotion.yml',
      workflowRef: WORKFLOW_REF,
      workflowSha: PROMOTION_WORKFLOW_SHA,
      runId: '60000000001',
      runAttempt: 1,
      event: 'workflow_dispatch',
      ref: 'refs/heads/main',
      environment: 'production-api-promotion',
      jobName: 'prepare-api-promotion',
      checkRunId: '70000000001',
    },
    baselineSha256: evidence.target.baselineSha256,
    currentImage: evidence.target.currentImage,
  });
}

export function makeContext(route, patch = {}) {
  const environment = route === 'prepare' ? 'production-api-prepare' :
    route === 'execute' ? 'production-api-promotion' : 'production-api-status';
  return {
    route,
    environment,
    event: 'workflow_dispatch',
    ref: 'refs/heads/main',
    runId: '60000000001',
    runAttempt: 1,
    checkRunId: route === 'prepare' ? '70000000001' : '70000000002',
    workflowSha: PROMOTION_WORKFLOW_SHA,
    workflowRef: WORKFLOW_REF,
    repositoryId: '1154699949',
    ownerId: '343295105',
    jti: 'jti-00000000000000000000000000000001',
    ...patch,
  };
}
