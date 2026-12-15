import { randomUUID } from 'node:crypto';
import { APPROVED_PUBLICATION, buildPromotionRequest, validatePromotionRequest, TARGET } from './contract.mjs';
import { appBaseline, assertImageOnlyBaselineTransition, assertImageOnlyMutation, buildImageOnlyPatch } from './image-update.mjs';
import { publicOperationStatus, transition } from './state-machine.mjs';

const ALLOWED_PREPARE_INPUT = ['publicationRunAttempt', 'publicationRunId'];
const ALLOWED_EXECUTE_INPUT = ['approvalAttestation', 'requestId', 'requestSha256'];
const WORKFLOW_REF = 'scrolith-social/scrolith/.github/workflows/api-promotion.yml@refs/heads/main';

function exactKeys(value, expected) {
  return value && typeof value === 'object' && !Array.isArray(value) &&
    Object.keys(value).sort().join(',') === [...expected].sort().join(',');
}

const AUDIT_EXTRA = new Set(['previousRevision', 'newRevision', 'failureCode']);

function auditFields(record, event, extra = {}, now = Date.now()) {
  if (!extra || typeof extra !== 'object' || Object.keys(extra).some(key => !AUDIT_EXTRA.has(key))) {
    throw new TypeError('Audit metadata contains an unsupported field');
  }
  const safeExtra = {};
  for (const [key, value] of Object.entries(extra)) {
    if (typeof value !== 'string' || value.length > 128 || !/^[A-Za-z0-9._:-]+$/.test(value)) {
      throw new TypeError('Audit metadata contains an unsupported value');
    }
    safeExtra[key] = value;
  }
  return {
    event,
    requestId: record.requestId,
    requestSha256: record.requestSha256 ?? null,
    targetResourceId: TARGET.resourceId,
    sourceCommit: record.sourceCommit ?? null,
    imageDigest: record.imageDigest ?? null,
    at: new Date(now).toISOString(),
    ...safeExtra,
  };
}

function validContext(context, route, expectedEnvironment, policy) {
  return context?.route === route && context?.event === 'workflow_dispatch' &&
    context?.environment === expectedEnvironment && context?.ref === 'refs/heads/main' &&
    context.runAttempt === 1 &&
    /^[1-9][0-9]{0,19}$/.test(String(context.runId ?? '')) &&
    /^[1-9][0-9]{0,19}$/.test(String(context.checkRunId ?? '')) &&
    context.repositoryId === '1154699949' && context.ownerId === '343295105' &&
    context.workflowSha === policy.expectedPromotionWorkflowSha &&
    context.workflowRef === WORKFLOW_REF;
}

function contextMatchesPromotion(context, promotion) {
  return String(context.runId) === String(promotion.runId) &&
    context.runAttempt === promotion.runAttempt &&
    context.workflowSha === promotion.workflowSha &&
    context.workflowRef === WORKFLOW_REF &&
    context.ref === promotion.ref &&
    context.event === promotion.event &&
    context.checkRunId !== promotion.checkRunId;
}

function exactApproval(approval, { context, requestSha256, policy }) {
  return approval?.requestSha256 === requestSha256 &&
    approval.runId === context.runId && approval.runAttempt === context.runAttempt &&
    approval.checkRunId === context.checkRunId && approval.approvalState === 'approved' &&
    approval.environment === 'production-api-promotion' &&
    String(approval.environmentId ?? '') === String(policy.expectedPromotionEnvironmentId ?? '') &&
    Array.isArray(policy.allowedReviewerIds) &&
    policy.allowedReviewerIds.map(String).includes(String(approval.reviewerId ?? '')) &&
    String(approval.reviewerId ?? '') !== String(approval.actorId ?? '');
}

function publicAccepted(record) {
  return {
    status: 202,
    requestId: record.requestId,
    requestSha256: record.requestSha256,
    state: record.state,
  };
}

export class PromotionService {
  constructor({ repository, queues, evidenceVerifier, arm, approvalVerifier, health, policy, clock = Date.now }) {
    for (const [name, fn] of [
      ['reservePreparation', repository?.reservePreparation],
      ['sendPreparation', queues?.sendPreparation],
      ['verifyApprovedPublication', evidenceVerifier?.verifyApprovedPublication],
      ['getApiApp', arm?.getApiApp],
      ['verifyExecutionApproval', approvalVerifier],
      ['verifyHealth', health?.verify],
    ]) if (typeof fn !== 'function') throw new TypeError('Promotion service dependency missing: ' + name);
    this.repository = repository;
    this.queues = queues;
    this.evidenceVerifier = evidenceVerifier;
    this.arm = arm;
    this.approvalVerifier = approvalVerifier;
    this.health = health;
    this.policy = policy;
    this.clock = clock;
  }

  async prepare(context, input) {
    if (!validContext(context, 'prepare', 'production-api-prepare', this.policy) ||
        context.workflowSha !== this.policy.expectedPromotionWorkflowSha ||
        this.policy.expectedPromotionWorkflowSha === 'UNVERIFIED' ||
        !exactKeys(input, ALLOWED_PREPARE_INPUT) ||
        input.publicationRunId !== APPROVED_PUBLICATION.runId ||
        input.publicationRunAttempt !== APPROVED_PUBLICATION.runAttempt) {
      throw new Error('Prepare request policy rejected');
    }

    // Evidence is fetched and verified server-side. The caller can select only the
    // already-approved run/attempt; it cannot provide evidence fields or URLs.
    const verified = await this.evidenceVerifier.verifyApprovedPublication({
      runId: APPROVED_PUBLICATION.runId,
      runAttempt: APPROVED_PUBLICATION.runAttempt,
    });
    assertApprovedEvidence(verified);

    const live = await this.arm.getApiApp();
    const baseline = appBaseline(live, { requiredCurrentImage: verified.target.currentImage });
    if (baseline.sha256 !== verified.target.baselineSha256) throw new Error('API baseline changed during preparation');

    const nowMs = this.clock();
    const now = new Date(nowMs);
    const request = buildPromotionRequest({
      requestId: randomUUID(),
      issuedAt: now.toISOString(),
      expiresAt: new Date(nowMs + this.policy.requestLifetimeMs).toISOString(),
      source: verified.source,
      publication: verified.publication,
      promotion: {
        workflowPath: '.github/workflows/api-promotion.yml',
        workflowRef: context.workflowRef,
        workflowSha: context.workflowSha,
        runId: context.runId,
        runAttempt: 1,
        event: context.event,
        ref: context.ref,
        environment: 'production-api-promotion',
        jobName: 'prepare-api-promotion',
        checkRunId: context.checkRunId,
      },
      baselineSha256: baseline.sha256,
      currentImage: baseline.image,
    });
    const checked = validatePromotionRequest(request, {
      now: nowMs,
      maxLifetimeMs: this.policy.requestLifetimeMs,
      allowedPromotionWorkflowSha: this.policy.expectedPromotionWorkflowSha,
    });
    const record = {
      requestId: request.requestId,
      requestSha256: checked.requestSha256,
      request,
      sourceCommit: request.source.commit,
      imageDigest: request.publication.image.indexDigest,
      state: 'ACCEPTED',
      expiresAt: request.expiresAt,
      targetKey: checked.targetKey,
      createdAt: now.toISOString(),
      preparationRunId: context.runId,
      preparationRunAttempt: 1,
      preparationCheckRunId: context.checkRunId,
      outbox: 'preparation',
    };
    const reservation = await this.repository.reservePreparation(record, {
      route: context.route,
      jti: context.jti,
      idempotencyKey: context.runId + ':' + context.checkRunId,
    });
    if (reservation?.existing) return publicAccepted(reservation.record ?? reservation);
    return this.#enqueueAndArm(reservation?.record ?? record, 'preparation');
  }

  async #enqueueAndArm(record, kind) {
    try {
      if (kind === 'preparation') await this.queues.sendPreparation({ requestId: record.requestId });
      else await this.queues.sendExecution({ requestId: record.requestId });
      // Persist an audit record before clearing the outbox fence. A queue message
      // may be duplicated, but an unarmed operation is never executable.
      await this.repository.appendAudit(auditFields(record, kind + '_queue_enqueued', {}, this.clock()));
      const next = kind === 'preparation'
        ? transition(record, 'PREPARING')
        : transition(record, 'EXECUTION_QUEUED');
      const etag = await this.repository.armQueuedOperation(record.requestId, record.etag, next, kind);
      next.etag = etag;
      return publicAccepted(next);
    } catch {
      await this.repository.markOutboxPending(record.requestId, kind);
      return {
        status: 202,
        requestId: record.requestId,
        requestSha256: record.requestSha256,
        state: record.state,
        reconciliation: 'durable-outbox-pending',
      };
    }
  }

  async dispatchPendingOutbox(limit = 10) {
    if (!Number.isInteger(limit) || limit < 1 || limit > 100) throw new TypeError('Outbox batch limit is invalid');
    const pending = await this.repository.listPendingOutbox(limit);
    const results = [];
    for (const item of pending) results.push(await this.#enqueueAndArm(item.record, item.kind));
    return results;
  }

  async runPreparation(message) {
    const current = await this.repository.getOperation(message.requestId);
    if (!current) return { outcome: 'duplicate-or-not-armed' };
    if (current.state === 'ACCEPTED' && current.outboxPending === true && current.outbox === 'preparation') {
      return { outcome: 'not-armed-retry' };
    }
    if (current.state !== 'PREPARING') return { outcome: 'duplicate-or-not-armed' };
    const record = await this.repository.claimWorkerLease(current.requestId, current.etag, this.policy.workerLeaseMs);
    if (!record) return { outcome: 'already-leased-or-stale' };
    try {
      const verified = await this.evidenceVerifier.verifyApprovedPublication({
        runId: APPROVED_PUBLICATION.runId,
        runAttempt: APPROVED_PUBLICATION.runAttempt,
      });
      assertApprovedEvidence(verified);
      const live = await this.arm.getApiApp();
      const baseline = appBaseline(live, { requiredCurrentImage: verified.target.currentImage });
      if (baseline.sha256 !== record.request.target.baselineSha256 ||
          baseline.image !== record.request.target.currentImage) throw new Error('API baseline drift');
      const ready = transition(record, 'AWAITING_APPROVAL', { updatedAt: new Date(this.clock()).toISOString() });
      await this.repository.appendAudit(auditFields(ready, 'request_prepared', {}, this.clock()));
      const etag = await this.repository.compareAndSetOperation(record.requestId, record.etag, ready);
      ready.etag = etag;
      return { outcome: 'awaiting-approval', ...publicOperationStatus(ready) };
    } catch {
      const failed = transition(record, 'FAILED_SAFE', { failureCode: 'PREPARATION_EVIDENCE_OR_BASELINE_REJECTED' });
      failed.etag = await this.repository.compareAndSetOperation(record.requestId, record.etag, failed);
      await this.repository.releaseTargetLock(record.targetKey, record.requestId);
      await this.repository.appendAudit(auditFields(failed, 'preparation_failed', {}, this.clock()));
      return { outcome: 'failed-safe', requestId: record.requestId };
    } finally {
      await this.repository.releaseWorkerLease(record.requestId, record.leaseId);
    }
  }

  async execute(context, input) {
    if (!validContext(context, 'execute', 'production-api-promotion', this.policy) ||
        this.policy.expectedPromotionWorkflowSha === 'UNVERIFIED' ||
        !exactKeys(input, ALLOWED_EXECUTE_INPUT) ||
        !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(input.requestId ?? '') ||
        !/^[0-9a-f]{64}$/.test(input.requestSha256 ?? '')) {
      throw new Error('Execution request policy rejected');
    }
    const record = await this.repository.getOperation(input.requestId);
    if (!record || record.state !== 'AWAITING_APPROVAL' ||
        record.expiresAt <= new Date(this.clock()).toISOString()) throw new Error('Promotion request is not executable');
    if (record.requestSha256 !== input.requestSha256 ||
        record.request.requestSha256 !== input.requestSha256) throw new Error('Promotion request hash mismatch');
    if (!contextMatchesPromotion(context, record.request.promotion)) throw new Error('Execution run differs from the frozen request');

    const approval = await this.approvalVerifier({
      context,
      request: record,
      approvalAttestation: input.approvalAttestation,
      expectedWorkflowPath: '.github/workflows/api-promotion.yml',
      expectedWorkflowSha: this.policy.expectedPromotionWorkflowSha,
      expectedEnvironmentId: this.policy.expectedPromotionEnvironmentId,
      allowedReviewerIds: this.policy.allowedReviewerIds,
      attestationPublicKeyPem: this.policy.requestApprovalVerificationPublicKey,
      attestationKeyId: this.policy.requestApprovalVerificationKeyId,
      now: this.clock(),
      github: this.policy.github,
    });
    if (!exactApproval(approval, { context, requestSha256: record.requestSha256, policy: this.policy })) {
      throw new Error('Request-specific independent approval validation failed');
    }

    const live = await this.arm.getApiApp();
    const baseline = appBaseline(live, { requiredCurrentImage: record.request.target.currentImage });
    if (baseline.sha256 !== record.request.target.baselineSha256) throw new Error('Production configuration drift blocks execution');
    const reserved = transition(record, 'EXECUTION_RESERVED', {
      approval,
      executionRunId: context.runId,
      executionRunAttempt: 1,
      executionCheckRunId: context.checkRunId,
      outbox: 'execution',
    });
    reserved.etag = await this.repository.reserveExecution(record.requestId, record.etag, reserved, {
      route: context.route,
      jti: context.jti,
      idempotencyKey: context.runId + ':' + context.checkRunId,
    });
    return this.#enqueueAndArm(reserved, 'execution');
  }

  async runExecution(message) {
    const initial = await this.repository.getOperation(message.requestId);
    if (!initial) return { outcome: 'duplicate-or-not-armed' };
    if (initial.state === 'EXECUTION_RESERVED' && initial.outboxPending === true && initial.outbox === 'execution') {
      return { outcome: 'not-armed-retry' };
    }
    if (initial.state !== 'EXECUTION_QUEUED') return { outcome: 'duplicate-or-not-armed' };
    const record = await this.repository.claimWorkerLease(initial.requestId, initial.etag, this.policy.workerLeaseMs);
    if (!record) return { outcome: 'already-leased-or-stale' };

    try {
      const live = await this.arm.getApiApp();
      const baseline = appBaseline(live, { requiredCurrentImage: record.request.target.currentImage });
      if (baseline.sha256 !== record.request.target.baselineSha256) {
        const failed = transition(record, 'FAILED_SAFE', { failureCode: 'BASELINE_DRIFT' });
        failed.etag = await this.repository.compareAndSetOperation(record.requestId, record.etag, failed);
        await this.repository.releaseTargetLock(record.targetKey, record.requestId);
        await this.repository.appendAudit(auditFields(failed, 'execution_rejected_drift', {}, this.clock()));
        return { outcome: 'failed-safe', requestId: record.requestId };
      }
      if (!record.approval || record.approval.requestSha256 !== record.requestSha256 ||
          record.approval.environment !== 'production-api-promotion' ||
          String(record.approval.environmentId ?? '') !== String(this.policy.expectedPromotionEnvironmentId) ||
          !this.policy.allowedReviewerIds.map(String).includes(String(record.approval.reviewerId ?? '')) ||
          String(record.approval.reviewerId ?? '') === String(record.approval.actorId ?? '') ||
          record.approval.approvalState !== 'approved') throw new Error('Durable exact-request approval missing');

      const patch = buildImageOnlyPatch(live, record.request.mutation.imageRef, record.request.target.baselineSha256);
      assertImageOnlyMutation(live, patch);
      const possible = transition(record, 'PATCH_POSSIBLE', {
        previousImage: baseline.image,
        previousRevision: baseline.latestReadyRevisionName,
        patchStartedAt: new Date(this.clock()).toISOString(),
        patchMayHaveBeenSent: true,
      });
      possible.etag = await this.repository.markPatchPossibleOnce(record.requestId, record.etag, possible);
      await this.repository.appendAudit(auditFields(possible, 'arm_patch_attempt_fenced', {}, this.clock()));

      let operation;
      try {
        operation = await this.arm.patchApiImageOnce({
          patch,
          requestId: record.requestId,
          expectedBaselineSha256: record.request.target.baselineSha256,
        });
      } catch {
        const uncertain = transition(possible, 'RECONCILIATION_REQUIRED', { failureCode: 'ARM_PATCH_OUTCOME_UNKNOWN' });
        uncertain.etag = await this.repository.compareAndSetOperation(record.requestId, possible.etag, uncertain);
        await this.repository.appendAudit(auditFields(uncertain, 'arm_patch_outcome_unknown', {}, this.clock()));
        return { outcome: 'reconciliation-required', requestId: record.requestId };
      }

      let current = transition(possible, 'ARM_OPERATION', {
        armOperation: operation.operationRef ?? null,
        armStatus: operation.status,
      });
      current.etag = await this.repository.compareAndSetOperation(record.requestId, possible.etag, current);
      return await this.#verifyAcceptedOperation(current, record, operation);
    } catch {
      const latest = await this.repository.getOperation(record.requestId);
      if (latest && ['EXECUTION_QUEUED', 'EXECUTION_RESERVED'].includes(latest.state)) {
        const failed = transition(latest, 'FAILED_SAFE', { failureCode: 'PRE_PATCH_GUARD_REJECTED' });
        failed.etag = await this.repository.compareAndSetOperation(latest.requestId, latest.etag, failed);
        await this.repository.releaseTargetLock(latest.targetKey, latest.requestId);
        await this.repository.appendAudit(auditFields(failed, 'execution_failed_before_patch', {}, this.clock()));
        return { outcome: 'failed-safe', requestId: record.requestId };
      }
      if (latest && ['PATCH_POSSIBLE', 'ARM_OPERATION', 'REVISION_READY', 'SERVING_DIGEST', 'APP_HEALTHY'].includes(latest.state)) {
        await this.repository.markReconciliationRequired(latest.requestId, latest.etag, 'POST_PATCH_EXCEPTION');
        await this.repository.appendAudit(auditFields(latest, 'reconciliation_required', {}, this.clock()));
        return { outcome: 'reconciliation-required', requestId: record.requestId };
      }
      throw new Error('Execution state requires operator reconciliation');
    } finally {
      await this.repository.releaseWorkerLease(record.requestId, record.leaseId);
    }
  }

  async #verifyAcceptedOperation(current, record, operation) {
    try {
      const result = await this.arm.waitForOperation(operation, this.policy.armOperationTimeoutMs);
      if (result.status !== 'Succeeded' || result.revisionName !== result.app?.properties?.latestReadyRevisionName) {
        throw new Error('ARM operation or revision readiness incomplete');
      }
      current = transition(current, 'REVISION_READY', { armStatus: result.status, newRevision: result.revisionName });
      current.etag = await this.repository.compareAndSetOperation(record.requestId, current.etag, current);
      const serving = await this.arm.verifyServingDigest(record.request.mutation.imageRef, result.revisionName);
      if (!serving.ok) throw new Error('Serving image or traffic verification failed');
      const servedApp = await this.arm.getApiApp();
      assertImageOnlyBaselineTransition(servedApp, record.request.target.baselineSha256,
        record.request.target.currentImage, record.request.mutation.imageRef);
      current = transition(current, 'SERVING_DIGEST', { servingImageRef: record.request.mutation.imageRef });
      current.etag = await this.repository.compareAndSetOperation(record.requestId, current.etag, current);
      const health = await this.health.verify({
        resourceId: TARGET.resourceId,
        revisionName: result.revisionName,
        imageRef: record.request.mutation.imageRef,
      });
      if (health?.ready !== true || health?.healthy !== true ||
          health.imageRef !== record.request.mutation.imageRef) throw new Error('Application health contract incomplete');
      current = transition(current, 'APP_HEALTHY', { health: { ready: true, healthy: true }, updatedAt: new Date(this.clock()).toISOString() });
      current.etag = await this.repository.compareAndSetOperation(record.requestId, current.etag, current);
      await this.repository.appendAudit(auditFields(current, 'promotion_verification_complete', {
        previousRevision: current.previousRevision,
        newRevision: result.revisionName,
      }, this.clock()));
      current = transition(current, 'COMPLETE');
      current.etag = await this.repository.compareAndSetOperation(record.requestId, current.etag, current);
      await this.repository.releaseTargetLock(record.targetKey, record.requestId);
      return { outcome: 'complete', ...publicOperationStatus(current) };
    } catch {
      const latest = await this.repository.getOperation(record.requestId);
      if (latest && latest.state !== 'RECONCILIATION_REQUIRED' && latest.state !== 'COMPLETE') {
        await this.repository.markReconciliationRequired(latest.requestId, latest.etag, 'READINESS_OR_HEALTH_INCOMPLETE');
        await this.repository.appendAudit(auditFields(latest, 'readiness_requires_reconciliation', {}, this.clock()));
      }
      return { outcome: 'reconciliation-required', requestId: record.requestId };
    }
  }

  /** Read-only reconciliation. It never reissues PATCH and never triggers rollback. */
  async reconcile(requestId) {
    const record = await this.repository.getOperation(requestId);
    if (!record || !['PATCH_POSSIBLE', 'ARM_OPERATION', 'RECONCILIATION_REQUIRED', 'REVISION_READY', 'SERVING_DIGEST'].includes(record.state)) {
      return { outcome: 'not-reconcilable', requestId };
    }
    const live = await this.arm.getApiApp();
    const baseline = appBaseline(live);
    const apiImage = baseline.image;
    if (apiImage !== record.request.mutation.imageRef) {
      await this.repository.markReconciliationRequired(record.requestId, record.etag, 'SERVING_IMAGE_NOT_PROVEN');
      return { outcome: 'reconciliation-required', requestId };
    }
    const revisionName = live.properties?.latestReadyRevisionName;
    if (!revisionName || live.properties?.latestRevisionName !== revisionName) {
      await this.repository.markReconciliationRequired(record.requestId, record.etag, 'REVISION_NOT_STABLE');
      return { outcome: 'reconciliation-required', requestId };
    }
    const serving = await this.arm.verifyServingDigest(record.request.mutation.imageRef, revisionName);
    const health = await this.health.verify({ resourceId: TARGET.resourceId, revisionName, imageRef: record.request.mutation.imageRef });
    try {
      assertImageOnlyBaselineTransition(live, record.request.target.baselineSha256,
        record.request.target.currentImage, record.request.mutation.imageRef);
    } catch {
      await this.repository.markReconciliationRequired(record.requestId, record.etag, 'SERVING_IMAGE_NOT_PROVEN');
      return { outcome: 'reconciliation-required', requestId };
    }
    if (!serving.ok || health?.ready !== true || health?.healthy !== true || health.imageRef !== record.request.mutation.imageRef) {
      await this.repository.markReconciliationRequired(record.requestId, record.etag, 'HEALTH_OR_TRAFFIC_NOT_PROVEN');
      return { outcome: 'reconciliation-required', requestId };
    }
    await this.repository.recordReadOnlyReconciliation(record.requestId, record.etag, {
      observedImageRef: apiImage,
      observedRevision: revisionName,
      healthSummary: 'healthy',
      action: 'verified-serving-state-no-patch',
    });
    return { outcome: 'observed-serving-image', requestId, revisionName, imageRef: apiImage };
  }

  async status(context, requestId) {
    if (!validContext(context, 'status', 'production-api-status', this.policy) ||
        this.policy.expectedPromotionWorkflowSha === 'UNVERIFIED' ||
        !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(requestId)) throw new Error('Status route policy rejected');
    const record = await this.repository.getOperation(requestId);
    return record ? publicOperationStatus(record) : null;
  }
}

function assertApprovedEvidence(value) {
  if (!value || value.source?.commit !== APPROVED_PUBLICATION.sourceCommit ||
      value.source?.frontendGitlink !== APPROVED_PUBLICATION.frontendGitlink ||
      value.source?.controlWorkflowSha !== APPROVED_PUBLICATION.controlWorkflowSha ||
      value.publication?.image?.indexDigest !== APPROVED_PUBLICATION.indexDigest ||
      value.publication?.image?.platformDigest !== APPROVED_PUBLICATION.platformDigest ||
      value.publication?.scan?.findingCount !== 0 || value.publication?.scan?.suppressions !== 0 ||
      value.target?.resourceId?.toLowerCase() !== TARGET.resourceId.toLowerCase() ||
      !/^scrolithprodsea2026\.azurecr\.io\/scrolith-backend-runtime@sha256:[0-9a-f]{64}$/.test(value.target?.currentImage ?? '') ||
      !/^[0-9a-f]{64}$/.test(value.target?.baselineSha256 ?? '')) {
    throw new Error('Server-side publication evidence is not the approved immutable record');
  }
}
