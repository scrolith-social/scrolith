import test from 'node:test';
import assert from 'node:assert/strict';
import { WorkerHost, createOutboxWorkerHost, createQueueWorkerHost } from '../src/worker-host.mjs';

const tick = () => new Promise(resolve => setImmediate(resolve));

test('retries with bounded exponential backoff and logs only allowlisted outcomes', async () => {
  const waits = [];
  const logs = [];
  let calls = 0;
  const host = new WorkerHost({
    component: 'preparation-worker',
    initialRetryMs: 50,
    maxRetryMs: 200,
    pollIntervalMs: 1000,
    wait(ms, signal) {
      return new Promise(resolve => {
        waits.push({ ms, resolve });
        signal.addEventListener('abort', resolve, { once: true });
      });
    },
    async runOnce() {
      calls++;
      if (calls === 1) throw new Error('credential-like-value-must-not-be-logged');
      if (calls < 5) return { outcome: 'empty' };
      return { outcome: 'completed' };
    },
    logger: { info: event => logs.push(event), warn: event => logs.push(event) },
  });
  host.start();
  while (waits.length < 1) await tick();
  assert.equal(waits[0].ms, 50);
  waits[0].resolve();
  while (waits.length < 2) await tick();
  assert.equal(waits[1].ms, 100);
  waits[1].resolve();
  while (waits.length < 3) await tick();
  assert.equal(waits[2].ms, 200);
  waits[2].resolve();
  while (waits.length < 4) await tick();
  assert.equal(waits[3].ms, 200);
  assert.equal(await host.stop(), true);
  assert.equal(host.state, 'stopped');
  assert.equal(JSON.stringify(logs).includes('credential-like-value'), false);
  assert.ok(logs.every(item => item.component === 'preparation-worker'));
});

test('an unrecognized worker outcome is retried and never written to logs', async () => {
  const logs = [];
  let resolveWait;
  const host = new WorkerHost({
    component: 'execution-worker',
    wait(_ms, signal) { return new Promise(resolve => { resolveWait = resolve; if (signal.aborted) resolve(); else signal.addEventListener('abort', resolve, { once: true }); }); },
    async runOnce() { return { outcome: 'attacker-controlled-secret-string' }; },
    logger: { info: item => logs.push(item), warn: item => logs.push(item) },
  });
  resolveWait = null;
  host.start();
  while (!resolveWait) await tick();
  assert.equal(logs.some(item => item.event === 'broker_worker_cycle_failed'), true);
  assert.equal(JSON.stringify(logs).includes('attacker-controlled'), false);
  assert.equal(await host.stop(), true);
});

test('shutdown aborts polling, is idempotent, and prevents a second start while stopping', async () => {
  let release;
  const host = new WorkerHost({
    component: 'preparation-worker',
    wait(_ms, signal) { return new Promise(resolve => { release = resolve; if (signal.aborted) resolve(); else signal.addEventListener('abort', resolve, { once: true }); }); },
    async runOnce() { return { outcome: 'empty' }; },
  });
  release = null;
  host.start();
  while (!release) await tick();
  assert.throws(() => host.start(), /already active/);
  assert.equal(await host.stop(), true);
  assert.equal(host.state, 'stopped');
  assert.equal(await host.stop(), undefined);
  release = null;
  host.start();
  while (!release) await tick();
  assert.equal(await host.stop(), true);
});

test('shutdown timeout leaves the host fail-closed in stopping state until its active operation settles', async () => {
  let complete;
  const host = new WorkerHost({
    component: 'execution-worker',
    shutdownTimeoutMs: 100,
    async runOnce() { await new Promise(resolve => { complete = resolve; }); return { outcome: 'completed' }; },
  });
  host.start();
  while (!complete) await tick();
  assert.equal(await host.stop(), false);
  assert.equal(host.state, 'stopping');
  assert.throws(() => host.start(), /already active/);
  complete();
  while (host.state !== 'stopped') await tick();
});

test('worker factories expose only their fixed queue and service operations', async () => {
  assert.throws(() => createQueueWorkerHost({ kind: 'other', service: {}, queueClients: {} }), /capability/);
  assert.throws(() => createOutboxWorkerHost({ service: {} }), /capability/);
  let queueCalls = 0;
  const queue = { async receiveMessages() { queueCalls++; return { receivedMessageItems: [] }; } };
  const queueHost = createQueueWorkerHost({ kind: 'preparation', service: { async runPreparation() {} }, queueClients: { preparation: queue } });
  assert.equal(queueHost.component, 'preparation-worker');
  assert.deepEqual(await queueHost.runOnce(), { outcome: 'empty' });
  assert.equal(queueCalls, 1);
  const outbox = createOutboxWorkerHost({ service: { async dispatchPendingOutbox() { return []; } } });
  assert.equal(outbox.component, 'control-outbox');
  assert.deepEqual(await outbox.runOnce(), { outcome: 'empty' });
});
