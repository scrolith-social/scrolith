import { appBaseline } from './image-update.mjs';

const TABLE_PROBE_PARTITION = '__broker_readiness__';
const TABLE_PROBE_ROW = '__not_a_record__';

async function probeTable(table) {
  if (typeof table?.listEntities !== 'function') throw new Error('table capability unavailable');
  // An empty, fixed partition query distinguishes a reachable table from a
  // missing entity without writing a sentinel row. A missing table is an error.
  const iterator = table.listEntities({
    queryOptions: { filter: "PartitionKey eq '" + TABLE_PROBE_PARTITION + "' and RowKey eq '" + TABLE_PROBE_ROW + "'" },
  });
  for await (const _entity of iterator) break;
}

async function probeQueue(queue) {
  if (typeof queue?.getProperties !== 'function') throw new Error('queue capability unavailable');
  await queue.getProperties();
}

/**
 * Bounded, cached readiness checks. Probe requests are fixed and read-only;
 * caught exceptions, response bodies, URLs, and identifiers are never logged.
 */
export function createBrokerReadiness({ component, auditWriter, tables, queues, github, githubProbe,
  environmentIds = {}, arm, apiHealth,
  clock = Date.now, cacheMs = 5000, logger = { warn() {} } }) {
  let cachedUntil = 0;
  let cachedReady = false;
  let pending = null;

  async function probe() {
    try {
      await auditWriter.verifyLockedRetentionPolicy();
      await probeTable(tables?.operations);
      if (component === 'control-api') await probeTable(tables?.replay);
      for (const queue of Object.values(queues ?? {})) await probeQueue(queue);
      if (component === 'preparation-worker') {
        if (typeof githubProbe !== 'function' || await githubProbe() !== true) {
          throw new Error('GitHub publication evidence service unavailable');
        }
      }
      if (component === 'control-api') {
        if (typeof github?.getEnvironment !== 'function') throw new Error('GitHub environment reader unavailable');
        const environments = [
          ['production-api-prepare', environmentIds.prepare],
          ['production-api-promotion', environmentIds.execute],
          ['production-api-status', environmentIds.status],
        ];
        for (const [name, expectedId] of environments) {
          if (!/^[1-9][0-9]{0,17}$/.test(String(expectedId ?? ''))) throw new Error('GitHub environment identity is not pinned');
          const actual = await github.getEnvironment('scrolith-social/scrolith', name);
          if (actual?.name !== name || String(actual.id ?? '') !== String(expectedId)) {
            throw new Error('GitHub production environment identity changed');
          }
        }
      }
      if (!arm?.getApiApp || !apiHealth?.verify) throw new Error('health capability unavailable');
      const app = await arm.getApiApp();
      const baseline = appBaseline(app);
      if (!baseline.latestRevisionName || !baseline.latestReadyRevisionName ||
          baseline.latestRevisionName !== baseline.latestReadyRevisionName) {
        throw new Error('API revision is not stably ready');
      }
      const health = await apiHealth.verify({
        resourceId: app.id,
        revisionName: baseline.latestReadyRevisionName,
        imageRef: baseline.image,
      });
      if (health?.ready !== true || health?.healthy !== true || health?.imageRef !== baseline.image) {
        throw new Error('API health check failed');
      }
      cachedReady = true;
      cachedUntil = clock() + cacheMs;
      return true;
    } catch {
      try { logger.warn({ event: 'broker_dependency_readiness_failed', component }); } catch { /* telemetry is best effort */ }
      cachedReady = false;
      cachedUntil = clock() + cacheMs;
      return false;
    }
  }

  return async function readiness() {
    if (clock() < cachedUntil) return cachedReady;
    if (!pending) pending = probe().finally(() => { pending = null; });
    return pending;
  };
}
