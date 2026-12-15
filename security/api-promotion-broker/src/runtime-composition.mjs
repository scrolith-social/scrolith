import { once } from 'node:events';
import { pathToFileURL } from 'node:url';
import { APPROVED_PUBLICATION } from './contract.mjs';
import { ArmContainerAppClient } from './arm-client.mjs';
import { createAzureClientBundle, readPinnedSecret } from './azure-client-factory.mjs';
import { createApiHealthVerifier } from './health-adapters.mjs';
import { GitHubReadClient } from './github-read-client.mjs';
import { GitHubPublicationEvidenceVerifier } from './publication-evidence.mjs';
import { createBrokerHttpServer } from './http-server.mjs';
import { createWorkerHealthServer } from './health-server.mjs';
import { verifyExecutionApproval } from './github-approval.mjs';
import { createGithubJwksProvider, ROUTE_POLICIES, ROUTE_AUDIENCES, verifyGithubActionsToken } from './oidc.mjs';
import { loadRuntimeConfig } from './runtime-config.mjs';
import { RUNTIME_PINS } from './runtime-pins.mjs';
import { safeRuntimeLogger } from './runtime-logger.mjs';
import { createBrokerReadiness } from './runtime-readiness.mjs';
import { ImmutableAuditBlobWriter, QueueAdapter, TableOperationRepository, TableReplayStore } from './storage-adapters.mjs';
import { PromotionService } from './promotion-service.mjs';
import { createOutboxWorkerHost, createQueueWorkerHost } from './worker-host.mjs';

const CHECK_INTERVAL_MS = 5_000;

function verifiedConfig(config) {
  if (!config || !config.pins) throw new Error('Broker runtime configuration is not verified');
  return loadRuntimeConfig({
    env: {
      NODE_ENV: 'production',
      PORT: String(config.port),
      BROKER_COMPONENT: config.component,
      BROKER_MANAGED_IDENTITY_CLIENT_ID: config.identityClientId,
    },
    pins: config.pins,
  });
}

function listen(server, port, host) {
  server.listen(port, host);
  return once(server, 'listening');
}

function closeServer(server) {
  if (!server.listening) return Promise.resolve();
  return new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
}

function publicationRunIsHealthy(run) {
  return String(run?.id) === APPROVED_PUBLICATION.runId &&
    Number(run?.run_attempt) === APPROVED_PUBLICATION.runAttempt &&
    run?.event === 'workflow_dispatch' && run?.head_branch === 'main' &&
    run?.head_sha === APPROVED_PUBLICATION.controlWorkflowSha &&
    run?.path === '.github/workflows/backend-api-production-release.yml' &&
    run?.status === 'completed' && run?.conclusion === 'success' &&
    run?.repository?.full_name === 'scrolith-social/scrolith' &&
    String(run?.repository?.id) === '1154699949';
}

/**
 * Compose one least-privilege ACA component from already validated source pins.
 * No caller-supplied endpoint, role, credential, or workflow policy is accepted.
 */
export async function createBrokerRuntime(config, {
  clients,
  secretReader = readPinnedSecret,
  GithubClient = GitHubReadClient,
  ArmClient = ArmContainerAppClient,
  fetchImpl = fetch,
  logger = safeRuntimeLogger,
} = {}) {
  const active = verifiedConfig(config);
  const { component, pins } = active;
  if (!clients || clients.component !== component || typeof clients.close !== 'function') {
    throw new Error('Broker cloud client bundle does not match component');
  }

  let privateKeyPem;
  let approvalPublicKey;
  let github = null;
  try {
    if (component === 'control-api' || component === 'preparation-worker') {
      privateKeyPem = await secretReader(clients.keyVault, pins.githubAppCredentialVersionUri, pins.keyVaultUrl);
      github = new GithubClient({ appId: pins.githubAppId, installationId: pins.githubAppInstallationId, privateKeyPem, fetchImpl });
    }
    if (component === 'control-api') {
      approvalPublicKey = await secretReader(clients.keyVault,
        pins.requestApprovalVerificationKeyVersionUri, pins.keyVaultUrl);
    }

    const arm = new ArmClient({ credential: clients.credential, subscriptionId: pins.productionSubscriptionId, fetchImpl });
    const evidenceVerifier = github
      ? new GitHubPublicationEvidenceVerifier({ github, arm })
      : { async verifyApprovedPublication() { throw new Error('Publication evidence capability unavailable'); } };
    const replayStore = component === 'control-api'
      ? new TableReplayStore({ tableClient: clients.tables.replay })
      : { async consume() { throw new Error('OIDC route is unavailable in this component'); } };
    const auditWriter = new ImmutableAuditBlobWriter({
      containerClient: clients.auditContainer,
      retentionDays: Number(pins.auditRetentionDays),
    });
    const repository = new TableOperationRepository({
      tableClient: clients.tables.operations,
      replayStore,
      auditWriter,
    });
    const queues = new QueueAdapter({
      preparationQueue: clients.queues.preparation,
      executionQueue: clients.queues.execution,
    });
    const health = createApiHealthVerifier({ endpoint: pins.apiHealthEndpoint, fetchImpl });
    const policy = {
      ...active.policy,
      ...(github ? { github } : {}),
      ...(approvalPublicKey ? { requestApprovalVerificationPublicKey: approvalPublicKey } : {}),
    };
    const approvalVerifier = component === 'control-api'
      ? verifyExecutionApproval
      : async () => { throw new Error('Execution approval capability unavailable in this component'); };
    const service = new PromotionService({ repository, queues, evidenceVerifier, arm,
      approvalVerifier, health, policy });

    const githubProbe = component === 'preparation-worker'
      ? async () => publicationRunIsHealthy(await github.getRunAttempt(APPROVED_PUBLICATION.runId, APPROVED_PUBLICATION.runAttempt))
      : undefined;
    const readiness = createBrokerReadiness({
      component,
      auditWriter,
      tables: clients.tables,
      queues: clients.queues,
      github,
      githubProbe,
      environmentIds: {
        prepare: pins.prepareEnvironmentId,
        execute: pins.productionEnvironmentId,
        status: pins.statusEnvironmentId,
      },
      arm,
      apiHealth: health,
      logger,
    });

    let server;
    let worker;
    if (component === 'control-api') {
      const jwksProvider = createGithubJwksProvider({ fetchImpl });
      const oidcVerifier = (token, route) => {
        const routePolicy = ROUTE_POLICIES[route];
        if (!routePolicy) throw new Error('OIDC route is unavailable');
        const environmentId = route === 'prepare' ? pins.prepareEnvironmentId :
          route === 'execute' ? pins.productionEnvironmentId : pins.statusEnvironmentId;
        const subject = route === 'prepare' ? pins.prepareOidcSubject :
          route === 'execute' ? pins.executeOidcSubject : pins.statusOidcSubject;
        const workflowRef = route === 'prepare' ? pins.prepareOidcWorkflowRef :
          route === 'execute' ? pins.executeOidcWorkflowRef : pins.statusOidcWorkflowRef;
        return verifyGithubActionsToken(token, route, {
          policy: {
            expectedSubject: subject,
            expectedWorkflowRef: workflowRef,
            expectedWorkflowSha: pins.expectedPromotionWorkflowSha,
            expectedEnvironmentId: environmentId,
            expectedEnvironment: routePolicy.environment,
            expectedAudience: ROUTE_AUDIENCES[route],
          },
          jwksProvider,
          replayStore,
          environmentVerifier: name => github.getEnvironment('scrolith-social/scrolith', name),
        });
      };
      server = createBrokerHttpServer({ service, oidcVerifier, readiness, logger });
      worker = createOutboxWorkerHost({ service, logger, pollIntervalMs: 1000,
        initialRetryMs: 1000, maxRetryMs: 30_000, shutdownTimeoutMs: 25_000 });
    } else {
      server = createWorkerHealthServer({ readiness });
      worker = createQueueWorkerHost({ kind: component === 'preparation-worker' ? 'preparation' : 'execution',
        service, queueClients: clients.queues,
        workerOptions: { logger, pollIntervalMs: 1000, initialRetryMs: 1000,
          maxRetryMs: 30_000, shutdownTimeoutMs: 25_000 } });
    }

    let started = false;
    let stopping = false;
    let syncPromise = null;
    let timer = null;
    async function synchronizeWorker() {
      if (syncPromise) return syncPromise;
      syncPromise = (async () => {
        if (stopping) return;
        let ready = false;
        try { ready = await readiness(); } catch { ready = false; }
        if (stopping) return;
        if (ready && worker.state === 'stopped') worker.start();
        else if (!ready && worker.state === 'running') await worker.stop();
      })().finally(() => { syncPromise = null; });
      return syncPromise;
    }

    return Object.freeze({
      component,
      service,
      readiness,
      worker,
      server,
      async start({ host = '0.0.0.0' } = {}) {
        if (started) throw new Error('Broker runtime is already started');
        await listen(server, active.port, host);
        started = true;
        await synchronizeWorker();
        timer = setInterval(() => { void synchronizeWorker(); }, CHECK_INTERVAL_MS);
        timer.unref?.();
        try { logger.info({ event: 'broker_runtime_started', component }); } catch { /* safe telemetry only */ }
        return this;
      },
      async stop() {
        if (stopping) return worker.state === 'stopped';
        stopping = true;
        if (timer) clearInterval(timer);
        let drained = true;
        if (worker.state !== 'stopped') drained = await worker.stop();
        await closeServer(server).catch(() => {});
        if (drained) {
          await clients.close();
          try { logger.info({ event: 'broker_runtime_stopped', component }); } catch { /* safe telemetry only */ }
        } else {
          // Keep the managed-identity clients alive until an in-flight operation
          // settles; closing a client during an ARM mutation would obscure outcome.
          void worker.waitUntilStopped().then(() => clients.close()).catch(() => {});
        }
        return drained;
      },
    });
  } catch {
    await clients.close().catch(() => {});
    throw new Error('Broker runtime composition failed');
  } finally {
    privateKeyPem = undefined;
    approvalPublicKey = undefined;
  }
}

/** Fail before SDK import, secret read, socket creation, or Azure traffic if pins are unresolved. */
export async function startBrokerRuntime({ env = process.env, pins = RUNTIME_PINS,
  createClients = createAzureClientBundle, createRuntime = createBrokerRuntime,
  logger = safeRuntimeLogger } = {}) {
  const config = loadRuntimeConfig({ env, pins });
  let clients;
  try {
    clients = await createClients(config);
    const runtime = await createRuntime(config, { clients, logger });
    return await runtime.start();
  } catch {
    await clients?.close?.().catch(() => {});
    throw new Error('Broker runtime could not start with verified source configuration');
  }
}

export async function runBrokerEntrypoint() {
  try {
    const runtime = await startBrokerRuntime();
    let stopping = false;
    const stop = async () => {
      if (stopping) return;
      stopping = true;
      const drained = await runtime.stop();
      if (!drained) process.exitCode = 1;
    };
    process.once('SIGTERM', stop);
    process.once('SIGINT', stop);
  } catch {
    try { safeRuntimeLogger.warn({ event: 'broker_runtime_start_failed', component: process.env.BROKER_COMPONENT }); } catch { /* no error details */ }
    process.exitCode = 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await runBrokerEntrypoint();
}
