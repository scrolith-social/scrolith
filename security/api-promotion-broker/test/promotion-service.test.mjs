import test from 'node:test';
import assert from 'node:assert/strict';
import { PromotionService } from '../src/promotion-service.mjs';
import { makeApp, makeContext, makePublicationEvidence, PROMOTION_WORKFLOW_SHA, WORKFLOW_REF } from './fixtures.mjs';

function clone(value) { return structuredClone(value); }

class MemoryRepository {
  constructor({ auditFailure = false } = {}) {
    this.operations = new Map();
    this.lock = null;
    this.events = [];
    this.auditFailure = auditFailure;
    this.pending = [];
  }
  async reservePreparation(record) {
    if (this.lock?.active) throw new Error('target lock active');
    const saved = { ...clone(record), outboxPending: true, etag: '1' };
    this.operations.set(record.requestId, saved);
    this.lock = { requestId: record.requestId, active: true };
    this.pending = [{ record: clone(saved), kind: 'preparation' }];
    return { existing: false, record: clone(saved) };
  }
  async getOperation(id) { const item = this.operations.get(id); return item ? clone(item) : null; }
  async listPendingOutbox() { return clone(this.pending); }
  async markOutboxPending(id, kind) {
    const current = this.operations.get(id);
    if (!current || !['ACCEPTED', 'EXECUTION_RESERVED'].includes(current.state) || current.outbox !== kind || current.patchMayHaveBeenSent) throw new Error('cannot re-arm');
    current.outboxPending = true;
    this.pending = [{ record: clone(current), kind }];
  }
  async armQueuedOperation(id, etag, next, kind) {
    const current = this.#match(id, etag);
    assert.equal(current.outboxPending, true);
    assert.equal(current.outbox, kind);
    current.state = next.state;
    current.outboxPending = false;
    current.outbox = null;
    current.etag = String(Number(current.etag) + 1);
    this.pending = [];
    return current.etag;
  }
  async claimWorkerLease(id, etag, ms) {
    const current = this.#match(id, etag);
    current.leaseId = 'lease-1';
    current.workerLeaseExpiresAt = new Date(Date.now() + ms).toISOString();
    current.etag = String(Number(current.etag) + 1);
    return clone(current);
  }
  async releaseWorkerLease(id, leaseId) {
    const current = this.operations.get(id);
    if (current?.leaseId === leaseId) {
      current.leaseId = null;
      current.workerLeaseExpiresAt = null;
      current.etag = String(Number(current.etag) + 1);
    }
  }
  async compareAndSetOperation(id, etag, next) {
    const current = this.#match(id, etag);
    const saved = { ...clone(next), etag: String(Number(current.etag) + 1) };
    this.operations.set(id, saved);
    return saved.etag;
  }
  async reserveExecution(id, etag, next) {
    const current = this.#match(id, etag);
    if (current.state !== 'AWAITING_APPROVAL') throw new Error('wrong state');
    const saved = { ...clone(next), state: 'EXECUTION_RESERVED', outboxPending: true, outbox: 'execution', etag: String(Number(current.etag) + 1) };
    this.operations.set(id, saved);
    this.pending = [{ record: clone(saved), kind: 'execution' }];
    return saved.etag;
  }
  async markPatchPossibleOnce(id, etag, next) {
    const current = this.#match(id, etag);
    if (current.state !== 'EXECUTION_QUEUED' || current.patchMayHaveBeenSent) throw new Error('patch already fenced');
    return this.compareAndSetOperation(id, etag, next);
  }
  async markReconciliationRequired(id, etag, reason) {
    const current = this.#match(id, etag);
    current.state = 'RECONCILIATION_REQUIRED';
    current.failureCode = reason;
    current.etag = String(Number(current.etag) + 1);
    return clone(current);
  }
  async releaseTargetLock(_target, id) { if (this.lock?.requestId === id) this.lock.active = false; }
  async appendAudit(event) {
    if (this.auditFailure) throw new Error('simulated audit storage failure');
    this.events.push(clone(event));
  }
  async recordReadOnlyReconciliation() { throw new Error('not used in this case'); }
  #match(id, etag) {
    const current = this.operations.get(id);
    if (!current || current.etag !== etag) throw new Error('etag mismatch');
    return current;
  }
}

function setup({ auditFailure = false, patchFailure = false, healthReady = true, drift = false, afterPatch } = {}) {
  let app = makeApp();
  let failWorkerPreflight = false;
  const repository = new MemoryRepository({ auditFailure });
  const calls = { evidence: 0, patches: 0, queues: [], audit: repository.events };
  const evidence = makePublicationEvidence(app);
  const arm = {
    async getApiApp() {
      if (failWorkerPreflight) throw new Error('synthetic read failure');
      return clone(app);
    },
    async patchApiImageOnce({ patch }) {
      calls.patches++;
      if (patchFailure) throw new Error('lost response');
      const image = patch.properties.template.containers.find(c => c.name === 'api').image;
      app = { ...app, properties: { ...app.properties, latestRevisionName: 'api--new', latestReadyRevisionName: 'api--new', template: { ...app.properties.template, containers: patch.properties.template.containers } } };
      afterPatch?.(app);
      return { status: 'accepted', operationRef: 'https://management.azure.com/operations/1' };
    },
    async waitForOperation() { return { status: 'Succeeded', revisionName: 'api--new', app: clone(app) }; },
    async verifyServingDigest(imageRef) { return { ok: app.properties.template.containers.find(c => c.name === 'api').image === imageRef }; },
  };
  const queues = {
    async sendPreparation(message) { calls.queues.push(['prepare', message.requestId]); },
    async sendExecution(message) { calls.queues.push(['execute', message.requestId]); },
  };
  const service = new PromotionService({
    repository,
    queues,
    evidenceVerifier: { async verifyApprovedPublication() { calls.evidence++; return clone(evidence); } },
    arm,
    approvalVerifier: async ({ context, request }) => ({
      reviewerId: '12345', actorId: '55667', environmentId: '98765', environment: 'production-api-promotion',
      runId: context.runId, runAttempt: context.runAttempt, checkRunId: context.checkRunId,
      requestSha256: request.requestSha256, approvalState: 'approved',
    }),
    health: { async verify({ imageRef }) { return { ready: healthReady, healthy: healthReady, imageRef, summary: 'synthetic readiness contract' }; } },
    policy: {
      expectedPromotionWorkflowSha: PROMOTION_WORKFLOW_SHA,
      expectedPromotionEnvironmentId: '98765',
      allowedReviewerIds: ['12345'],
      github: {},
      requestLifetimeMs: 10 * 60_000,
      workerLeaseMs: 30_000,
      armOperationTimeoutMs: 500,
    },
    clock: () => Date.now(),
  });
    if (drift) {
    const originalGet = arm.getApiApp;
    let reads = 0;
    arm.getApiApp = async () => {
      reads++;
      if (reads > 2) app = { ...app, tags: { service: 'drifted' } };
      return originalGet();
    };
  }
  return { service, repository, calls, failWorkerPreflight(value) { failWorkerPreflight = value; } };
}

async function prepareToApproval(system) {
  const accepted = await system.service.prepare(makeContext('prepare'), {
    publicationRunId: '49266663948', publicationRunAttempt: 1,
  });
  assert.equal(accepted.status, 202);
  assert.equal(accepted.state, 'PREPARING');
  const prepared = await system.service.runPreparation({ requestId: accepted.requestId });
  assert.equal(prepared.outcome, 'awaiting-approval');
  return { accepted, prepared };
}

test('UNVERIFIED workflow pin blocks before evidence lookup or queueing', async () => {
  const system = setup();
  system.service.policy.expectedPromotionWorkflowSha = 'UNVERIFIED';
  await assert.rejects(system.service.prepare(makeContext('prepare'), { publicationRunId: '49266663948', publicationRunAttempt: 1 }), /Prepare request/);
  assert.equal(system.calls.evidence, 0);
  assert.equal(system.calls.queues.length, 0);
});

test('preparation rejects caller evidence fields and mismatched server-side publication', async () => {
  const system = setup();
  await assert.rejects(system.service.prepare(makeContext('prepare'), { publicationRunId: '49266663948', publicationRunAttempt: 1, image: 'attacker' }), /Prepare request/);
  system.service.evidenceVerifier.verifyApprovedPublication = async () => ({ ...makePublicationEvidence(), source: { ...makePublicationEvidence().source, commit: '0'.repeat(40) } });
  await assert.rejects(system.service.prepare(makeContext('prepare'), { publicationRunId: '49266663948', publicationRunAttempt: 1 }), /approved immutable/);
  assert.equal(system.calls.queues.length, 0);
});

test('queue and audit are durable before preparation is armed', async () => {
  const system = setup({ auditFailure: true });
  const accepted = await system.service.prepare(makeContext('prepare'), { publicationRunId: '49266663948', publicationRunAttempt: 1 });
  assert.equal(accepted.reconciliation, 'durable-outbox-pending');
  assert.equal((await system.repository.getOperation(accepted.requestId)).state, 'ACCEPTED');
  await assert.rejects(system.repository.markOutboxPending(accepted.requestId, 'execution'), /cannot re-arm/);
});

test('unarmed preparation and execution messages remain available for retry', async () => {
  const system = setup();
  const { accepted, prepared } = await prepareToApproval(system);
  const record = await system.repository.getOperation(accepted.requestId);
  record.state = 'ACCEPTED';
  record.outboxPending = true;
  record.outbox = 'preparation';
  system.repository.operations.set(accepted.requestId, record);
  assert.deepEqual(await system.service.runPreparation({ requestId: accepted.requestId }), { outcome: 'not-armed-retry' });
  assert.equal((await system.repository.getOperation(accepted.requestId)).outboxPending, true);
  const operation = await system.repository.getOperation(accepted.requestId);
  operation.state = 'EXECUTION_RESERVED';
  operation.outboxPending = true;
  operation.outbox = 'execution';
  system.repository.operations.set(accepted.requestId, operation);
  assert.deepEqual(await system.service.runExecution({ requestId: accepted.requestId }), { outcome: 'not-armed-retry' });
  assert.equal((await system.repository.getOperation(accepted.requestId)).outboxPending, true);
  assert.equal(prepared.outcome, 'awaiting-approval');
});

test('approved flow changes only the API image and completes readiness without a second patch', async () => {
  const system = setup();
  const { accepted, prepared } = await prepareToApproval(system);
  const result = await system.service.execute(makeContext('execute'), { approvalAttestation: { payload: {}, signature: "A".repeat(86) }, requestId: accepted.requestId, requestSha256: prepared.requestSha256 });
  assert.equal(result.state, 'EXECUTION_QUEUED');
  assert.equal((await system.service.runExecution({ requestId: accepted.requestId })).outcome, 'complete');
  assert.equal(system.calls.patches, 1);
  const record = await system.repository.getOperation(accepted.requestId);
  assert.equal(record.state, 'COMPLETE');
  assert.equal(record.request.target.currentImage !== record.request.mutation.imageRef, true);
  assert.deepEqual(system.calls.audit.map(x => x.event), [
    'preparation_queue_enqueued', 'request_prepared', 'execution_queue_enqueued',
    'arm_patch_attempt_fenced', 'promotion_verification_complete',
  ]);
  assert.deepEqual(record.health, { ready: true, healthy: true });
});

test('health details supplied by an adapter never enter durable status or audit', async () => {
  const system = setup();
  system.service.health.verify = async ({ imageRef }) => ({
    ready: true, healthy: true, imageRef, summary: 'secret-token-do-not-persist',
  });
  const { accepted, prepared } = await prepareToApproval(system);
  await system.service.execute(makeContext('execute'), { approvalAttestation: { payload: {}, signature: "A".repeat(86) }, requestId: accepted.requestId, requestSha256: prepared.requestSha256 });
  assert.equal((await system.service.runExecution({ requestId: accepted.requestId })).outcome, 'complete');
  const record = await system.repository.getOperation(accepted.requestId);
  assert.equal(JSON.stringify(record).includes('secret-token-do-not-persist'), false);
  assert.equal(JSON.stringify(system.repository.events).includes('secret-token-do-not-persist'), false);
});

test('duplicate queue delivery cannot submit a second PATCH', async () => {
  const system = setup();
  const { accepted, prepared } = await prepareToApproval(system);
  await system.service.execute(makeContext('execute'), { approvalAttestation: { payload: {}, signature: "A".repeat(86) }, requestId: accepted.requestId, requestSha256: prepared.requestSha256 });
  await system.service.runExecution({ requestId: accepted.requestId });
  assert.equal((await system.service.runExecution({ requestId: accepted.requestId })).outcome, 'duplicate-or-not-armed');
  assert.equal(system.calls.patches, 1);
});

test('lost PATCH response is fenced into reconciliation and is never retried', async () => {
  const system = setup({ patchFailure: true });
  const { accepted, prepared } = await prepareToApproval(system);
  await system.service.execute(makeContext('execute'), { approvalAttestation: { payload: {}, signature: "A".repeat(86) }, requestId: accepted.requestId, requestSha256: prepared.requestSha256 });
  const result = await system.service.runExecution({ requestId: accepted.requestId });
  assert.equal(result.outcome, 'reconciliation-required');
  assert.equal((await system.repository.getOperation(accepted.requestId)).state, 'RECONCILIATION_REQUIRED');
  assert.equal(system.calls.patches, 1);
  await system.service.runExecution({ requestId: accepted.requestId });
  assert.equal(system.calls.patches, 1);
});

test('worker pre-PATCH failure is terminal-safe and does not submit a PATCH', async () => {
  const system = setup();
  const { accepted, prepared } = await prepareToApproval(system);
  await system.service.execute(makeContext('execute'), { approvalAttestation: { payload: {}, signature: "A".repeat(86) }, requestId: accepted.requestId, requestSha256: prepared.requestSha256 });
  system.failWorkerPreflight(true);
  assert.equal((await system.service.runExecution({ requestId: accepted.requestId })).outcome, 'failed-safe');
  assert.equal(system.calls.patches, 0);
  assert.equal((await system.repository.getOperation(accepted.requestId)).state, 'FAILED_SAFE');
});

test('out-of-band app writer drift after PATCH is detected and requires reconciliation', async () => {
  const system = setup({ afterPatch(app) {
    app.properties.template.containers.find(container => container.name === 'api').env.push({ name: 'OUT_OF_BAND_CHANGE', value: 'synthetic' });
  } });
  const { accepted, prepared } = await prepareToApproval(system);
  await system.service.execute(makeContext('execute'), { approvalAttestation: { payload: {}, signature: "A".repeat(86) }, requestId: accepted.requestId, requestSha256: prepared.requestSha256 });
  assert.equal((await system.service.runExecution({ requestId: accepted.requestId })).outcome, 'reconciliation-required');
  assert.equal(system.calls.patches, 1);
  assert.equal((await system.repository.getOperation(accepted.requestId)).state, 'RECONCILIATION_REQUIRED');
});

test('health failure after an accepted PATCH requires read-only reconciliation', async () => {
  const system = setup({ healthReady: false });
  const { accepted, prepared } = await prepareToApproval(system);
  await system.service.execute(makeContext('execute'), { approvalAttestation: { payload: {}, signature: "A".repeat(86) }, requestId: accepted.requestId, requestSha256: prepared.requestSha256 });
  assert.equal((await system.service.runExecution({ requestId: accepted.requestId })).outcome, 'reconciliation-required');
  assert.equal((await system.repository.getOperation(accepted.requestId)).state, 'RECONCILIATION_REQUIRED');
  assert.equal(system.calls.patches, 1);
});

test('baseline drift before PATCH fails safely without mutation', async () => {
  const system = setup({ drift: true });
  const { accepted, prepared } = await prepareToApproval(system);
  await assert.rejects(system.service.execute(makeContext('execute'), { approvalAttestation: { payload: {}, signature: "A".repeat(86) }, requestId: accepted.requestId, requestSha256: prepared.requestSha256 }), /configuration drift/);
  assert.equal(system.calls.patches, 0);
});

test('execution rejects absent or mismatched approval before reservation', async () => {
  const system = setup();
  const { accepted, prepared } = await prepareToApproval(system);
  system.service.approvalVerifier = async () => { throw new Error('approval unavailable'); };
  await assert.rejects(system.service.execute(makeContext('execute'), { approvalAttestation: { payload: {}, signature: "A".repeat(86) }, requestId: accepted.requestId, requestSha256: prepared.requestSha256 }), /approval unavailable/);
  assert.equal((await system.repository.getOperation(accepted.requestId)).state, 'AWAITING_APPROVAL');
  assert.equal(system.calls.patches, 0);
});
