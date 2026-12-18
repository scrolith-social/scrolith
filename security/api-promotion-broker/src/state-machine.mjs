export const STATES = Object.freeze([
  'ACCEPTED', 'PREPARING', 'AWAITING_APPROVAL', 'EXECUTION_RESERVED', 'EXECUTION_QUEUED',
  'PATCH_POSSIBLE', 'ARM_OPERATION', 'REVISION_READY', 'SERVING_DIGEST', 'APP_HEALTHY',
  'COMPLETE', 'FAILED_SAFE', 'RECONCILIATION_REQUIRED', 'EXPIRED',
]);

const EDGES = Object.freeze({
  ACCEPTED: ['PREPARING', 'FAILED_SAFE', 'EXPIRED'],
  PREPARING: ['AWAITING_APPROVAL', 'FAILED_SAFE', 'EXPIRED'],
  AWAITING_APPROVAL: ['EXECUTION_RESERVED', 'FAILED_SAFE', 'EXPIRED'],
  EXECUTION_RESERVED: ['EXECUTION_QUEUED', 'FAILED_SAFE'],
  EXECUTION_QUEUED: ['PATCH_POSSIBLE', 'FAILED_SAFE'],
  PATCH_POSSIBLE: ['ARM_OPERATION', 'RECONCILIATION_REQUIRED'],
  ARM_OPERATION: ['REVISION_READY', 'RECONCILIATION_REQUIRED'],
  REVISION_READY: ['SERVING_DIGEST', 'RECONCILIATION_REQUIRED'],
  SERVING_DIGEST: ['APP_HEALTHY', 'RECONCILIATION_REQUIRED'],
  APP_HEALTHY: ['COMPLETE', 'RECONCILIATION_REQUIRED'],
  COMPLETE: [], FAILED_SAFE: [], RECONCILIATION_REQUIRED: [], EXPIRED: [],
});

export function transition(record, next, details = {}) {
  if (!STATES.includes(record.state) || !EDGES[record.state]?.includes(next)) {
    throw new Error('Illegal promotion transition ' + record.state + ' -> ' + next);
  }
  if (['PATCH_POSSIBLE', 'ARM_OPERATION', 'REVISION_READY', 'SERVING_DIGEST', 'APP_HEALTHY', 'RECONCILIATION_REQUIRED'].includes(record.state) &&
      next !== 'RECONCILIATION_REQUIRED' && next !== 'ARM_OPERATION' && next !== 'REVISION_READY' &&
      next !== 'SERVING_DIGEST' && next !== 'APP_HEALTHY' && next !== 'COMPLETE') {
    throw new Error('A possibly submitted patch cannot return to a retryable state');
  }
  return { ...record, ...details, state: next, stateChangedAt: new Date().toISOString() };
}

export function publicOperationStatus(record) {
  const allowed = [
    'requestId', 'requestSha256', 'state', 'sourceCommit', 'imageDigest',
    'previousRevision', 'newRevision', 'health', 'updatedAt', 'failureCode',
  ];
  return Object.fromEntries(allowed.filter(key => Object.hasOwn(record, key)).map(key => [key, record[key]]));
}
