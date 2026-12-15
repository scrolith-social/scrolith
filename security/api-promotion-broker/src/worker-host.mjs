import { QueueWorker } from './storage-adapters.mjs';

const COMPONENTS = new Set(['preparation-worker', 'execution-worker', 'control-outbox']);
const SAFE_OUTCOMES = new Set([
  'empty', 'retry-after-visibility', 'not-armed-retry', 'lease-lost-reconciliation-required',
  'completed', 'dispatched', 'duplicate-or-not-armed', 'already-leased-or-stale',
  'awaiting-approval', 'failed-safe', 'complete', 'reconciliation-required',
  'not-reconcilable', 'observed-serving-image',
]);

function sleep(ms, signal) {
  if (signal.aborted) return Promise.resolve();
  return new Promise(resolve => {
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal.removeEventListener('abort', finish);
      resolve();
    };
    const timer = setTimeout(finish, ms);
    signal.addEventListener('abort', finish, { once: true });
  });
}

function safeLogger(logger, level, event, component, outcome) {
  try { logger?.[level]?.({ event, component, ...(SAFE_OUTCOMES.has(outcome) ? { outcome } : {}) }); }
  catch { /* Logging must not change queue acknowledgement or retry behavior. */ }
}

/**
 * Single-flight poll loop for one queue or the durable outbox dispatcher.
 * Exceptions and queue payloads are intentionally never logged.
 */
export class WorkerHost {
  constructor({ component, runOnce, logger = { info() {}, warn() {} }, pollIntervalMs = 1000,
    initialRetryMs = 1000, maxRetryMs = 30_000, shutdownTimeoutMs = 25_000, wait = sleep }) {
    if (!COMPONENTS.has(component) || typeof runOnce !== 'function' || typeof wait !== 'function') {
      throw new TypeError('Worker host configuration is invalid');
    }
    if (![pollIntervalMs, initialRetryMs, maxRetryMs, shutdownTimeoutMs].every(Number.isSafeInteger) ||
        pollIntervalMs < 50 || initialRetryMs < 50 || maxRetryMs < initialRetryMs || maxRetryMs > 300_000) {
      throw new TypeError('Worker host timing policy is invalid');
    }
    if (shutdownTimeoutMs < 100 || shutdownTimeoutMs > 120_000) throw new TypeError('Worker shutdown timeout is invalid');
    this.component = component;
    this.runOnce = runOnce;
    this.logger = logger;
    this.pollIntervalMs = pollIntervalMs;
    this.initialRetryMs = initialRetryMs;
    this.maxRetryMs = maxRetryMs;
    this.shutdownTimeoutMs = shutdownTimeoutMs;
    this.wait = wait;
    this.state = 'stopped';
    this.controller = null;
    this.loopPromise = null;
  }

  start() {
    if (this.state !== 'stopped') throw new Error('Worker host is already active');
    this.controller = new AbortController();
    this.state = 'running';
    this.loopPromise = this.#run(this.controller.signal);
    return this;
  }

  waitUntilStopped() {
    const active = this.loopPromise;
    return active ? active.then(() => this.state === 'stopped') : Promise.resolve(this.state === 'stopped');
  }

  async stop() {
    if (this.state === 'stopped') return;
    this.state = 'stopping';
    this.controller?.abort();
    let timer;
    const completed = await Promise.race([
      this.loopPromise.then(() => true),
      new Promise(resolve => {
        timer = setTimeout(() => resolve(false), this.shutdownTimeoutMs);
      }),
    ]);
    clearTimeout(timer);
    if (!completed) {
      safeLogger(this.logger, 'warn', 'broker_worker_shutdown_timeout', this.component, 'DEPENDENCY_UNAVAILABLE');
      return false;
    }
    this.loopPromise = null;
    this.controller = null;
    this.state = 'stopped';
    return true;
  }

  async #run(signal) {
    let retryMs = this.initialRetryMs;
    while (!signal.aborted) {
      let delayMs = this.pollIntervalMs;
      try {
        const result = await this.runOnce();
        const outcome = result?.outcome;
        if (!SAFE_OUTCOMES.has(outcome)) throw new Error('Worker returned an unsupported outcome');
        if (outcome === 'empty' || outcome === 'retry-after-visibility' ||
            outcome === 'not-armed-retry' || outcome === 'lease-lost-reconciliation-required') {
          delayMs = retryMs;
          retryMs = Math.min(this.maxRetryMs, retryMs * 2);
        } else {
          retryMs = this.initialRetryMs;
        }
        safeLogger(this.logger, 'info', 'broker_worker_cycle', this.component, outcome);
      } catch {
        safeLogger(this.logger, 'warn', 'broker_worker_cycle_failed', this.component, 'DEPENDENCY_UNAVAILABLE');
        delayMs = retryMs;
        retryMs = Math.min(this.maxRetryMs, retryMs * 2);
      }
      if (!signal.aborted) await this.wait(delayMs, signal);
    }
    safeLogger(this.logger, 'info', 'broker_worker_stopped', this.component, 'completed');
    if (this.state === 'stopping' && this.controller?.signal === signal) {
      this.loopPromise = null;
      this.controller = null;
      this.state = 'stopped';
    }
  }
}

export function createQueueWorkerHost({ kind, service, queueClients, workerOptions = {} }) {
  const supported = kind === 'preparation' || kind === 'execution';
  const method = kind === 'preparation' ? 'runPreparation' : 'runExecution';
  const queueName = kind === 'preparation' ? 'preparation' : 'execution';
  if (!supported || typeof service?.[method] !== 'function' || typeof queueClients?.[queueName]?.receiveMessages !== 'function') {
    throw new TypeError('Queue worker capability is unavailable');
  }
  const worker = new QueueWorker({
    queueClient: queueClients[queueName],
    processMessage: message => service[method](message),
  });
  return new WorkerHost({
    ...workerOptions,
    component: kind === 'preparation' ? 'preparation-worker' : 'execution-worker',
    runOnce: () => worker.runOne(),
  });
}

export function createOutboxWorkerHost({ service, logger, ...options }) {
  if (typeof service?.dispatchPendingOutbox !== 'function') {
    throw new TypeError('Outbox dispatcher capability is unavailable');
  }
  return new WorkerHost({
    ...options,
    component: 'control-outbox',
    logger,
    async runOnce() {
      const results = await service.dispatchPendingOutbox(10);
      return { outcome: results.length === 0 ? 'empty' : 'dispatched' };
    },
  });
}
