import assert from 'node:assert/strict';
import test from 'node:test';
import { safeRuntimeRecord } from '../src/runtime-logger.mjs';

test('runtime logger accepts only enumerated components and operational outcomes', () => {
  assert.deepEqual(safeRuntimeRecord({ event: 'broker_runtime_started', component: 'control-api' }), {
    event: 'broker_runtime_started', component: 'control-api',
  });
  assert.deepEqual(safeRuntimeRecord({ event: 'broker_worker_cycle', component: 'execution-worker', outcome: 'empty' }), {
    event: 'broker_worker_cycle', component: 'execution-worker', outcome: 'empty',
  });
  assert.deepEqual(safeRuntimeRecord({ event: 'broker_runtime_start_failed', component: 'ghp_not-a-safe-field' }), {
    event: 'broker_runtime_start_failed',
  });
  assert.deepEqual(safeRuntimeRecord({ event: 'broker_request_rejected', method: 'GET', route: 'token-value', code: 'REQUEST_REJECTED' }), {
    event: 'broker_request_rejected', method: 'GET', code: 'REQUEST_REJECTED',
  });
  assert.equal(safeRuntimeRecord({ event: 'unrecognized', token: 'secret' }), null);
});
