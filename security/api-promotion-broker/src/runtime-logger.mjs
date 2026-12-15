const EVENT_FIELDS = Object.freeze({
  broker_worker_cycle: new Set(['component', 'outcome']),
  broker_worker_cycle_failed: new Set(['component', 'outcome']),
  broker_worker_shutdown_timeout: new Set(['component', 'outcome']),
  broker_worker_stopped: new Set(['component', 'outcome']),
  broker_dependency_readiness_failed: new Set(['component']),
  broker_runtime_started: new Set(['component']),
  broker_runtime_stopped: new Set(['component']),
  broker_runtime_start_failed: new Set(['component']),
  broker_request_rejected: new Set(['method', 'route', 'code']),
});
const FIELD_VALUES = Object.freeze({
  component: new Set(['control-api', 'preparation-worker', 'execution-worker', 'control-outbox']),
  outcome: new Set([
    'empty', 'retry-after-visibility', 'not-armed-retry', 'lease-lost-reconciliation-required',
    'completed', 'dispatched', 'duplicate-or-not-armed', 'already-leased-or-stale',
    'awaiting-approval', 'failed-safe', 'complete', 'reconciliation-required',
    'not-reconcilable', 'observed-serving-image', 'DEPENDENCY_UNAVAILABLE',
  ]),
  method: new Set(['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS', 'OTHER']),
  route: new Set(['/v1/prepare', '/v1/execute', '/v1/status/:id', 'unmatched']),
  code: new Set(['BODY_TOO_LARGE', 'AUTH_REQUIRED', 'REQUEST_REJECTED']),
});

export function safeRuntimeRecord(record) {
  if (!record || typeof record.event !== 'string') return null;
  const allowed = EVENT_FIELDS[record.event];
  if (!allowed) return null;
  const output = { event: record.event };
  for (const key of allowed) {
    const value = record[key];
    if (FIELD_VALUES[key]?.has(value)) output[key] = value;
  }
  return output;
}

/** Emit only event names and enumerated low-risk values. Never serialize inputs. */
export const safeRuntimeLogger = Object.freeze({
  info(record) { emit('info', record); },
  warn(record) { emit('warn', record); },
});

function emit(level, record) {
  const output = safeRuntimeRecord(record);
  if (!output) return;
  const line = JSON.stringify(output);
  if (level === 'warn') process.stderr.write(line + '\n');
  else process.stdout.write(line + '\n');
}
