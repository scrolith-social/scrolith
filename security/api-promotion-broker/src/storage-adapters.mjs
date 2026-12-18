import { createHash, randomUUID } from 'node:crypto';

const PARTITION = 'production-api-promotion';
const LOCK_ROW = 'target-api';
const TERMINAL_STATES = new Set(['COMPLETE', 'FAILED_SAFE', 'RECONCILIATION_REQUIRED', 'EXPIRED']);

function digest(text) { return createHash('sha256').update(text, 'utf8').digest('hex'); }
function rowKey(prefix, id) { return prefix + '-' + id; }
function statusCode(error) { return Number(error?.statusCode ?? error?.status ?? error?.code); }
function parseRow(entity) {
  let record;
  try { record = JSON.parse(entity.recordJson); } catch { throw new Error('Durable operation record is corrupt'); }
  return { ...record, etag: entity.etag };
}
function toEntity(record, row, extra = {}) {
  return {
    partitionKey: PARTITION,
    rowKey: row,
    recordJson: JSON.stringify({ ...record, etag: undefined }),
    ...(record.requestId ? { requestId: record.requestId } : {}),
    ...(record.outboxPending === true ? { outboxPending: true } : { outboxPending: false }),
    ...(record.outbox ? { outbox: record.outbox } : {}),
    ...extra,
  };
}
function etagOptions(etag) {
  if (typeof etag !== 'string' || !etag || etag === '*') throw new Error('Durable compare-and-set token is missing');
  return { etag };
}

export class TableReplayStore {
  constructor({ tableClient, clock = Date.now }) {
    this.table = tableClient;
    this.clock = clock;
  }

  async consume({ route, jti, expiresAt }) {
    if (!['prepare', 'execute', 'status'].includes(route) ||
        typeof jti !== 'string' || !/^[A-Za-z0-9._:-]{16,200}$/.test(jti) ||
        !Number.isSafeInteger(expiresAt) || expiresAt <= Math.floor(this.clock() / 1000)) {
      throw new Error('Invalid replay reservation');
    }
    const hashed = digest(route + ':' + jti);
    try {
      await this.table.createEntity({
        partitionKey: 'github-oidc-replay',
        rowKey: hashed,
        route,
        expiresAt,
        createdAt: new Date(this.clock()).toISOString(),
      });
    } catch (error) {
      if (statusCode(error) === 409) throw new Error('OIDC replay rejected');
      throw new Error('Replay storage unavailable');
    }
  }
}

export class TableOperationRepository {
  constructor({ tableClient, replayStore, auditWriter, clock = Date.now, leaseId = randomUUID }) {
    this.table = tableClient;
    this.replayStore = replayStore;
    this.auditWriter = auditWriter;
    this.clock = clock;
    this.leaseId = leaseId;
  }

  async #get(row) {
    try { return await this.table.getEntity(PARTITION, row); }
    catch (error) { if (statusCode(error) === 404) return null; throw new Error('Durable operation storage unavailable'); }
  }

  async getOperation(requestId) {
    const entity = await this.#get(rowKey('op', requestId));
    return entity ? parseRow(entity) : null;
  }

  async reservePreparation(record, { idempotencyKey }) {
    if (typeof idempotencyKey !== 'string' || idempotencyKey.length > 200) throw new Error('Invalid preparation idempotency key');
    const idemRow = rowKey('prep', digest(idempotencyKey));
    const existingIdem = await this.#get(idemRow);
    if (existingIdem) {
      const existing = await this.getOperation(existingIdem.requestId);
      if (!existing) throw new Error('Preparation idempotency record is inconsistent');
      return { existing: true, record: existing };
    }
    const currentLock = await this.#get(LOCK_ROW);
    if (currentLock && parseRow(currentLock).active === true) throw new Error('API promotion target already has an active request');
    const lock = toEntity({ requestId: record.requestId, active: true }, LOCK_ROW, { requestId: record.requestId, active: true });
    const operation = toEntity({ ...record, outboxPending: true }, rowKey('op', record.requestId));
    const idem = { partitionKey: PARTITION, rowKey: idemRow, requestId: record.requestId, kind: 'prepare' };
    try {
      await this.table.submitTransaction([
        ['create', operation],
        currentLock
          ? ['update', { ...lock, etag: currentLock.etag }, { mode: 'Replace', etag: currentLock.etag }]
          : ['create', lock],
        ['create', idem],
      ]);
    } catch (error) {
      if (statusCode(error) === 409) {
        const secondCheck = await this.#get(idemRow);
        if (secondCheck) {
          const existing = await this.getOperation(secondCheck.requestId);
          if (existing) return { existing: true, record: existing };
        }
        throw new Error('API promotion target already has an active request');
      }
      throw new Error('Atomic request reservation failed');
    }
    const saved = await this.getOperation(record.requestId);
    if (!saved) throw new Error('Reserved operation could not be read back');
    return { existing: false, record: saved };
  }

  async armQueuedOperation(requestId, expectedEtag, next, kind) {
    const record = await this.#cas(requestId, expectedEtag, current => {
      const expectedState = kind === 'preparation' ? 'ACCEPTED' : kind === 'execution' ? 'EXECUTION_RESERVED' : null;
      const nextState = kind === 'preparation' ? 'PREPARING' : kind === 'execution' ? 'EXECUTION_QUEUED' : null;
      if (!expectedState || current.state !== expectedState || next.state !== nextState ||
          !current.outboxPending || current.outbox !== kind || current.patchMayHaveBeenSent === true) {
        throw new Error('Durable outbox state mismatch');
      }
      return { ...next, outboxPending: false, outbox: null };
    });
    return record.etag;
  }

  async markOutboxPending(requestId, kind) {
    const entity = await this.#get(rowKey('op', requestId));
    if (!entity) throw new Error('Outbox operation missing');
    const record = parseRow(entity);
    const expectedState = kind === 'preparation' ? 'ACCEPTED' : kind === 'execution' ? 'EXECUTION_RESERVED' : null;
    if (!expectedState || record.state !== expectedState || record.patchMayHaveBeenSent === true ||
        record.outboxPending !== true || record.outbox !== kind) {
      throw new Error('Armed operation cannot be re-queued');
    }
    try {
      await this.table.updateEntity(toEntity({ ...record, outboxPending: true, outbox: kind }, rowKey('op', requestId)), 'Replace', etagOptions(entity.etag));
    } catch { throw new Error('Durable outbox update failed'); }
  }

  async listPendingOutbox(limit = 10) {
    const items = [];
    const iterator = this.table.listEntities({
      queryOptions: { filter: "PartitionKey eq '" + PARTITION + "' and outboxPending eq true" },
    });
    for await (const entity of iterator) {
      if (items.length >= limit) break;
      items.push({ record: parseRow(entity), kind: entity.outbox });
    }
    return items;
  }

  async reserveExecution(requestId, expectedEtag, next, { idempotencyKey }) {
    if (typeof idempotencyKey !== 'string' || idempotencyKey.length > 200 ||
        next?.state !== 'EXECUTION_RESERVED' || next?.requestId !== requestId) {
      throw new Error('Invalid execution reservation');
    }
    const idemRow = rowKey('exec', digest(idempotencyKey));
    const already = await this.#get(idemRow);
    if (already) {
      const existing = await this.getOperation(requestId);
      if (!existing || already.requestId !== requestId) throw new Error('Execution idempotency conflict');
      if (existing.state === 'EXECUTION_QUEUED') return existing.etag;
      throw new Error('Execution has already been reserved');
    }
    const current = await this.#get(rowKey('op', requestId));
    if (!current || current.etag !== expectedEtag) throw new Error('Execution reservation lost its compare-and-set race');
    const currentRecord = parseRow(current);
    if (currentRecord.state !== 'AWAITING_APPROVAL' || currentRecord.patchMayHaveBeenSent === true) {
      throw new Error('Execution is not reservable from the current operation state');
    }
    const op = toEntity({ ...next, outboxPending: true, outbox: 'execution' }, rowKey('op', requestId));
    const idem = { partitionKey: PARTITION, rowKey: idemRow, requestId, kind: 'execute' };
    try {
      await this.table.submitTransaction([
        ['update', op, { mode: 'Replace', etag: current.etag }],
        ['create', idem],
      ]);
    } catch { throw new Error('Atomic execution reservation failed'); }
    return (await this.getOperation(requestId))?.etag;
  }

  async compareAndSetOperation(requestId, expectedEtag, next) {
    return (await this.#cas(requestId, expectedEtag, () => next)).etag;
  }

  async markPatchPossibleOnce(requestId, expectedEtag, next) {
    const latest = await this.getOperation(requestId);
    if (!latest || latest.state !== 'EXECUTION_QUEUED' ||
        latest.patchMayHaveBeenSent === true || latest.etag !== expectedEtag ||
        next.state !== 'PATCH_POSSIBLE' || next.patchMayHaveBeenSent !== true) {
      throw new Error('Single-submission patch fence rejected');
    }
    return (await this.#cas(requestId, expectedEtag, () => next)).etag;
  }

  async claimWorkerLease(requestId, expectedEtag, leaseMs) {
    if (!Number.isSafeInteger(leaseMs) || leaseMs < 1000 || leaseMs > 5 * 60_000) return null;
    const current = await this.getOperation(requestId);
    if (!current || current.etag !== expectedEtag ||
        current.workerLeaseExpiresAt && Date.parse(current.workerLeaseExpiresAt) > this.clock()) return null;
    const id = this.leaseId();
    const next = {
      ...current,
      leaseId: id,
      workerLeaseExpiresAt: new Date(this.clock() + leaseMs).toISOString(),
    };
    try {
      const updated = await this.#cas(requestId, expectedEtag, () => next);
      return { ...updated, leaseId: id };
    } catch { return null; }
  }

  async releaseWorkerLease(requestId, leaseId) {
    const current = await this.getOperation(requestId);
    if (!current || current.leaseId !== leaseId) return;
    await this.#cas(requestId, current.etag, record => ({
      ...record, leaseId: null, workerLeaseExpiresAt: null,
    }));
  }

  async releaseTargetLock(targetKey, requestId) {
    if (targetKey.toLowerCase() !== '/subscriptions/d256e51d-950a-4141-9209-462302844a14/resourcegroups/rg-scrolith-sea-prod/providers/microsoft.app/containerapps/ca-scrolith-api-sea-prod'.toLowerCase()) {
      throw new Error('Target lock scope mismatch');
    }
    const lock = await this.#get(LOCK_ROW);
    if (!lock || parseRow(lock).requestId !== requestId || parseRow(lock).active !== true) return;
    try {
      const unlocked = toEntity({ requestId: null, active: false }, LOCK_ROW, { requestId: null, active: false });
      await this.table.updateEntity(unlocked, 'Replace', etagOptions(lock.etag));
    } catch { throw new Error('Target lock release failed'); }
  }

  async markReconciliationRequired(requestId, expectedEtag, reason) {
    const allowed = new Set([
      'POST_PATCH_EXCEPTION', 'PATCH_BOUNDARY_ALREADY_RECORDED', 'ARM_PATCH_OUTCOME_UNKNOWN',
      'READINESS_OR_HEALTH_INCOMPLETE', 'SERVING_IMAGE_NOT_PROVEN', 'REVISION_NOT_STABLE',
      'HEALTH_OR_TRAFFIC_NOT_PROVEN',
    ]);
    if (!allowed.has(reason)) throw new Error('Reconciliation reason is not allowlisted');
    return this.#cas(requestId, expectedEtag, record => ({
      ...record,
      state: 'RECONCILIATION_REQUIRED',
      failureCode: reason,
      reconciliationRequiredAt: new Date(this.clock()).toISOString(),
    }));
  }

  async recordReadOnlyReconciliation(requestId, expectedEtag, observation) {
    const record = await this.getOperation(requestId);
    if (!record || record.etag !== expectedEtag || record.patchMayHaveBeenSent !== true) {
      throw new Error('Read-only reconciliation does not match the fenced operation');
    }
    return this.#cas(requestId, expectedEtag, current => ({
      ...current,
      reconciliationObservation: observation,
      reconciliationObservedAt: new Date(this.clock()).toISOString(),
    }));
  }

  async appendAudit(event) {
    if (typeof this.auditWriter?.appendImmutable !== 'function') throw new Error('Immutable audit writer unavailable');
    const safe = sanitizeAudit(event);
    await this.auditWriter.appendImmutable(safe);
  }

  async #cas(requestId, expectedEtag, mutate) {
    const row = rowKey('op', requestId);
    const entity = await this.#get(row);
    if (!entity || entity.etag !== expectedEtag) throw new Error('Durable operation compare-and-set failed');
    const current = parseRow(entity);
    const next = mutate(current);
    try {
      await this.table.updateEntity(toEntity(next, row), 'Replace', etagOptions(expectedEtag));
    } catch { throw new Error('Durable operation compare-and-set failed'); }
    const saved = await this.getOperation(requestId);
    if (!saved) throw new Error('Durable operation update could not be read back');
    return saved;
  }
}

function sanitizeAudit(event) {
  const allowed = new Set([
    'event', 'requestId', 'requestSha256', 'targetResourceId', 'sourceCommit',
    'imageDigest', 'at', 'previousRevision', 'newRevision', 'failureCode',
  ]);
  const output = {};
  for (const [key, value] of Object.entries(event ?? {})) {
    if (!allowed.has(key)) continue;
    if (typeof value === 'string' && /(?:secret|token|password|credential|connectionstring)/i.test(value)) {
      throw new Error('Audit field rejected by safe-value policy');
    }
    output[key] = value;
  }
  return output;
}

export class QueueAdapter {
  constructor({ preparationQueue, executionQueue }) {
    this.preparationQueue = preparationQueue;
    this.executionQueue = executionQueue;
  }
  async sendPreparation(message) { await this.#send(this.preparationQueue, message); }
  async sendExecution(message) { await this.#send(this.executionQueue, message); }
  async #send(queue, message) {
    if (!queue || !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(message?.requestId ?? '')) throw new Error('Queue message rejected');
    try { await queue.sendMessage(JSON.stringify({ requestId: message.requestId })); }
    catch { throw new Error('Promotion queue unavailable'); }
  }
}

export class ImmutableAuditBlobWriter {
  constructor({ containerClient, retentionDays, clock = Date.now }) {
    this.container = containerClient;
    this.retentionDays = retentionDays;
    this.clock = clock;
    this.lockedPolicyVerified = false;
  }
  async verifyLockedRetentionPolicy() {
    if (!Number.isSafeInteger(this.retentionDays) || this.retentionDays < 1 || this.retentionDays > 36500) {
      throw new Error('Audit retention policy is not configured');
    }
    let properties;
    try { properties = await this.container.getProperties(); }
    catch { throw new Error('Audit immutability policy could not be verified'); }
    const policy = properties?.immutabilityPolicy;
    if (!policy || policy.state !== 'Locked' ||
        policy.immutabilityPeriodSinceCreationInDays < this.retentionDays ||
        policy.allowProtectedAppendWrites === true || policy.allowProtectedAppendWritesAll === true) {
      throw new Error('Audit container is not protected by the required locked retention policy');
    }
    this.lockedPolicyVerified = true;
    return true;
  }
  async appendImmutable(event) {
    if (!this.lockedPolicyVerified) throw new Error('Audit immutability policy has not been verified');
    const safe = sanitizeAudit(event);
    const name = new Date(this.clock()).toISOString().replaceAll(':', '-') + '-' + randomUUID() + '.json';
    const blob = this.container.getBlockBlobClient(name);
    try {
      await blob.uploadData(Buffer.from(JSON.stringify(safe)), {
        conditions: { ifNoneMatch: '*' },
        blobHTTPHeaders: { blobContentType: 'application/json' },
      });
    } catch { throw new Error('Immutable audit append failed'); }
  }
}

export class QueueWorker {
  constructor({ queueClient, processMessage, visibilityTimeoutSeconds = 60, renewEveryMs = 20_000 }) {
    this.queue = queueClient;
    this.processMessage = processMessage;
    this.visibilityTimeoutSeconds = visibilityTimeoutSeconds;
    this.renewEveryMs = renewEveryMs;
  }

  async runOne() {
    const result = await this.queue.receiveMessages({ numberOfMessages: 1, visibilityTimeout: this.visibilityTimeoutSeconds });
    const message = result.receivedMessageItems?.[0];
    if (!message) return { outcome: 'empty' };
    let lostLease = false;
    let popReceipt = message.popReceipt;
    let renewal = Promise.resolve();
    let heartbeatBusy = false;
    const timer = setInterval(() => {
      if (heartbeatBusy || lostLease) return;
      heartbeatBusy = true;
      renewal = (async () => {
        try {
          const updated = await this.queue.updateMessage(message.messageId, popReceipt,
            message.messageText, this.visibilityTimeoutSeconds);
          if (typeof updated?.popReceipt !== 'string' || !updated.popReceipt) throw new Error('lease');
          popReceipt = updated.popReceipt;
        } catch { lostLease = true; }
        finally { heartbeatBusy = false; }
      })();
    }, this.renewEveryMs);
    timer.unref?.();
    try {
      const input = JSON.parse(message.messageText);
      if (!input || Object.keys(input).join(',') !== 'requestId' || !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(input.requestId ?? '')) {
        throw new Error('Queue message malformed');
      }
      const outcome = await this.processMessage(input);
      clearInterval(timer);
      await renewal;
      if (lostLease) return { outcome: 'lease-lost-reconciliation-required' };
      if (outcome?.outcome === 'not-armed-retry') return outcome;
      await this.queue.deleteMessage(message.messageId, popReceipt);
      return outcome;
    } catch {
      // Leave the message to reappear after its visibility lease; no exception text is logged.
      return { outcome: 'retry-after-visibility' };
    } finally {
      clearInterval(timer);
      await renewal;
    }
  }
}
