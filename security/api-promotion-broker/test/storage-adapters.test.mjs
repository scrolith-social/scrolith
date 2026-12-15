import test from 'node:test';
import assert from 'node:assert/strict';
import { ImmutableAuditBlobWriter, QueueWorker, TableOperationRepository, TableReplayStore } from '../src/storage-adapters.mjs';

function key(pk, rk) { return pk + '\0' + rk; }
class MemoryTable {
  rows = new Map();
  counter = 0;
  async getEntity(pk, rk) {
    const row = this.rows.get(key(pk, rk));
    if (!row) throw Object.assign(new Error('missing'), { statusCode: 404 });
    return structuredClone(row);
  }
  async createEntity(entity) {
    const id = key(entity.partitionKey, entity.rowKey);
    if (this.rows.has(id)) throw Object.assign(new Error('exists'), { statusCode: 409 });
    this.rows.set(id, { ...structuredClone(entity), etag: String(++this.counter) });
  }
  async updateEntity(entity, _mode, options = {}) {
    const id = key(entity.partitionKey, entity.rowKey);
    const current = this.rows.get(id);
    if (!current) throw Object.assign(new Error('missing'), { statusCode: 404 });
    if (options.etag !== current.etag) throw Object.assign(new Error('stale'), { statusCode: 412 });
    this.rows.set(id, { ...structuredClone(entity), etag: String(++this.counter) });
  }
  async submitTransaction(ops) {
    const previous = structuredClone(this.rows);
    try {
      for (const [action, entity, options] of ops) {
        if (action === 'create') await this.createEntity(entity);
        else if (action === 'update') await this.updateEntity(entity, options.mode, options);
        else throw new Error('unsupported op');
      }
    } catch (error) { this.rows = previous; throw error; }
  }
  listEntities() {
    const values = [...this.rows.values()].filter(row => row.outboxPending === true).map(row => structuredClone(row));
    return { async *[Symbol.asyncIterator]() { for (const value of values) yield value; } };
  }
}

function makeRecord(id, state = 'ACCEPTED', extras = {}) {
  return { requestId: id, requestSha256: 'a'.repeat(64), sourceCommit: 'b'.repeat(40), imageDigest: 'sha256:' + 'c'.repeat(64),
    targetKey: '/subscriptions/d256e51d-950a-4141-9209-462302844a14/resourcegroups/rg-scrolith-sea-prod/providers/microsoft.app/containerapps/ca-scrolith-api-sea-prod',
    state, outbox: state === 'ACCEPTED' ? 'preparation' : 'execution', outboxPending: true, patchMayHaveBeenSent: false, ...extras };
}
const id1 = '11111111-1111-4111-8111-111111111111';
const id2 = '22222222-2222-4222-8222-222222222222';

test('table reservation atomically owns the target and reuses an inactive lock with ETag', async () => {
  const table = new MemoryTable();
  const repo = new TableOperationRepository({ tableClient: table, auditWriter: { appendImmutable: async () => {} }, leaseId: () => 'lease-1' });
  const first = await repo.reservePreparation(makeRecord(id1), { idempotencyKey: 'run:check-1' });
  assert.equal(first.record.outboxPending, true);
  await assert.rejects(repo.reservePreparation(makeRecord(id2), { idempotencyKey: 'run:check-2' }), /active request/);
  await repo.releaseTargetLock(makeRecord(id1).targetKey, id1);
  const second = await repo.reservePreparation(makeRecord(id2), { idempotencyKey: 'run:check-2' });
  assert.equal(second.record.requestId, id2);
  assert.equal((await repo.getOperation(id2)).state, 'ACCEPTED');
});

test('reservation and execution idempotency return existing work without duplicate state', async () => {
  const table = new MemoryTable();
  const repo = new TableOperationRepository({ tableClient: table, auditWriter: { appendImmutable: async () => {} } });
  const first = await repo.reservePreparation(makeRecord(id1), { idempotencyKey: 'run:check' });
  const duplicate = await repo.reservePreparation(makeRecord(id2), { idempotencyKey: 'run:check' });
  assert.equal(duplicate.existing, true);
  assert.equal(duplicate.record.requestId, id1);
  await repo.armQueuedOperation(id1, first.record.etag, { ...first.record, state: 'PREPARING' }, 'preparation');
  await repo.releaseTargetLock(makeRecord(id1).targetKey, id1);
  const record = await repo.getOperation(id1);
  assert.equal(record.state, 'PREPARING');
  const awaiting = { ...record, state: 'AWAITING_APPROVAL' };
  const awaitingEtag = await repo.compareAndSetOperation(id1, record.etag, awaiting);
  const recordAfterReady = await repo.getOperation(id1);
  assert.equal(recordAfterReady.state, 'AWAITING_APPROVAL');
  const reserved = { ...recordAfterReady, state: 'EXECUTION_RESERVED', outbox: 'execution' };
  const etag = await repo.reserveExecution(id1, awaitingEtag, reserved, { idempotencyKey: 'run:exec-check' });
  await assert.rejects(repo.reserveExecution(id1, etag, reserved, { idempotencyKey: 'run:other' }), /not reservable/);
});

test('outbox cannot be re-armed after the operation entered a worker state', async () => {
  const table = new MemoryTable();
  const repo = new TableOperationRepository({ tableClient: table, auditWriter: { appendImmutable: async () => {} } });
  const first = await repo.reservePreparation(makeRecord(id1), { idempotencyKey: 'prepare' });
  await repo.armQueuedOperation(id1, first.record.etag, { ...first.record, state: 'PREPARING' }, 'preparation');
  await assert.rejects(repo.markOutboxPending(id1, 'preparation'), /cannot be re-queued/);
  assert.equal((await repo.getOperation(id1)).outboxPending, false);
});

test('PATCH fence and ETag compare-and-set allow only one submission marker', async () => {
  const table = new MemoryTable();
  const repo = new TableOperationRepository({ tableClient: table, auditWriter: { appendImmutable: async () => {} } });
  const first = await repo.reservePreparation(makeRecord(id1), { idempotencyKey: 'prepare' });
  await repo.armQueuedOperation(id1, first.record.etag, { ...first.record, state: 'PREPARING' }, 'preparation');
  let record = await repo.getOperation(id1);
  record = { ...record, state: 'AWAITING_APPROVAL' };
  const etag1 = await repo.compareAndSetOperation(id1, record.etag, record);
  record = await repo.getOperation(id1);
  const etag2 = await repo.reserveExecution(id1, record.etag, { ...record, state: 'EXECUTION_RESERVED', outbox: 'execution' }, { idempotencyKey: 'exec' });
  const etag3 = await repo.armQueuedOperation(id1, etag2, { ...(await repo.getOperation(id1)), state: 'EXECUTION_QUEUED' }, 'execution');
  const next = { ...(await repo.getOperation(id1)), state: 'PATCH_POSSIBLE', patchMayHaveBeenSent: true };
  const fence = await repo.markPatchPossibleOnce(id1, etag3, next);
  await assert.rejects(repo.markPatchPossibleOnce(id1, fence, next), /fence rejected/);
  await assert.rejects(repo.compareAndSetOperation(id1, etag3, next), /compare-and-set failed/);
});

test('OIDC replay records hash route/JTI and reject a duplicate', async () => {
  const table = new MemoryTable();
  const store = new TableReplayStore({ tableClient: table, clock: () => 1_900_000_000_000 });
  const record = { route: 'execute', jti: 'jti-safe-unique-000000000000001', expiresAt: 1_900_000_300 };
  await store.consume(record);
  await assert.rejects(store.consume(record), /replay/);
  assert.equal([...table.rows.values()].some(row => row.jti === record.jti), false);
});

test('audit writes require a verified locked immutability policy and use create-only conditions', async () => {
  const uploads = [];
  const container = {
    async getProperties() { return { immutabilityPolicy: { state: 'Locked', immutabilityPeriodSinceCreationInDays: 400, allowProtectedAppendWrites: false } }; },
    getBlockBlobClient(name) { return { async uploadData(data, options) { uploads.push({ name, data: data.toString(), options }); } }; },
  };
  const writer = new ImmutableAuditBlobWriter({ containerClient: container, retentionDays: 365, clock: () => 1_900_000_000_000 });
  await assert.rejects(writer.appendImmutable({ event: 'safe_event' }), /not been verified/);
  await writer.verifyLockedRetentionPolicy();
  await writer.appendImmutable({ event: 'safe_event', requestId: id1, requestSha256: 'a'.repeat(64) });
  assert.equal(uploads.length, 1);
  assert.equal(uploads[0].options.conditions.ifNoneMatch, '*');
  assert.equal(Object.hasOwn(JSON.parse(uploads[0].data), 'password'), false);
  const unlocked = new ImmutableAuditBlobWriter({ containerClient: { getProperties: async () => ({ immutabilityPolicy: { state: 'Unlocked', immutabilityPeriodSinceCreationInDays: 400 } }) }, retentionDays: 365 });
  await assert.rejects(unlocked.verifyLockedRetentionPolicy(), /locked retention/);
});

test('queue worker renews the latest receipt and acknowledges only after processing', async () => {
  const events = [];
  const worker = new QueueWorker({
    queueClient: {
      async receiveMessages() { return { receivedMessageItems: [{ messageId: 'm1', popReceipt: 'receipt-0', messageText: JSON.stringify({ requestId: id1 }) }] }; },
      async updateMessage(_id, receipt) { events.push(['renew', receipt]); return { popReceipt: 'receipt-1' }; },
      async deleteMessage(_id, receipt) { events.push(['delete', receipt]); },
    },
    processMessage: async () => { await new Promise(resolve => setTimeout(resolve, 25)); return { outcome: 'done' }; },
    visibilityTimeoutSeconds: 60,
    renewEveryMs: 5,
  });
  assert.deepEqual(await worker.runOne(), { outcome: 'done' });
  assert.equal(events.some(([kind]) => kind === 'renew'), true);
  assert.deepEqual(events.at(-1), ['delete', 'receipt-1']);
});

test('queue lease loss leaves the message for reconciliation and never deletes it', async () => {
  let deleted = false;
  const worker = new QueueWorker({
    queueClient: {
      async receiveMessages() { return { receivedMessageItems: [{ messageId: 'm1', popReceipt: 'r0', messageText: JSON.stringify({ requestId: id1 }) }] }; },
      async updateMessage() { throw new Error('lost lease'); },
      async deleteMessage() { deleted = true; },
    },
    processMessage: async () => { await new Promise(resolve => setTimeout(resolve, 18)); return { outcome: 'done' }; },
    renewEveryMs: 2,
  });
  assert.deepEqual(await worker.runOne(), { outcome: 'lease-lost-reconciliation-required' });
  assert.equal(deleted, false);
});

test('malformed queue messages are not passed to the worker or acknowledged', async () => {
  let called = false;
  let deleted = false;
  const worker = new QueueWorker({
    queueClient: {
      async receiveMessages() { return { receivedMessageItems: [{ messageId: 'm1', popReceipt: 'r0', messageText: '{"requestId":"bad","command":"delete"}' }] }; },
      async updateMessage(_id, receipt) { return { popReceipt: receipt }; },
      async deleteMessage() { deleted = true; },
    },
    processMessage: async () => { called = true; },
  });
  assert.deepEqual(await worker.runOne(), { outcome: 'retry-after-visibility' });
  assert.equal(called, false);
  assert.equal(deleted, false);
});

test('queue message received before durable arming is not acknowledged', async () => {
  let deleted = false;
  const worker = new QueueWorker({
    queueClient: {
      async receiveMessages() { return { receivedMessageItems: [{ messageId: 'm1', popReceipt: 'r0', messageText: JSON.stringify({ requestId: id1 }) }] }; },
      async updateMessage(_id, receipt) { return { popReceipt: receipt }; },
      async deleteMessage() { deleted = true; },
    },
    processMessage: async () => ({ outcome: 'not-armed-retry' }),
    renewEveryMs: 60_000,
  });
  assert.deepEqual(await worker.runOne(), { outcome: 'not-armed-retry' });
  assert.equal(deleted, false);
});
