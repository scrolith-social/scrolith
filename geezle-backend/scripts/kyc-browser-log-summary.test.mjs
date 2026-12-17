import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { classifyStartup } from './kyc-browser-log-summary.mjs';

for (const [text, label] of [
  ['Error: Cannot find module fake-secret', 'missing-module'],
  ['Failed to resolve import /synthetic/private/path', 'missing-module'],
  ['failed to load config from /private/runner/vite.config.ts', 'vite-config'],
  ['Refusing to build with credential-like environment variables: PRIVATE_KEY', 'private-browser-env-refused'],
  ['P1001: synthetic-secret-value', 'database-connection'],
  ['redis connection refused synthetic-token', 'redis-connection'],
  ['server EADDRINUSE /private/path', 'port-conflict'],
  ['opaque synthetic-secret-value', 'unclassified']
]) test('classifies safe category ' + label, () => {
  const result = classifyStartup(text);
  assert.equal(result, label);
  assert.doesNotMatch(result, /secret|token|path/);
});

test('CLI emits only a fixed category for an unreadable path', () => {
  const script = fileURLToPath(new URL('./kyc-browser-log-summary.mjs', import.meta.url));
  const r = spawnSync(process.execPath, [script, '/synthetic-secret-value/private'], { encoding: 'utf8' });
  assert.equal(r.status, 0);
  assert.equal(r.stdout, 'startup_failure_category=empty-log\n');
  assert.equal(r.stderr, '');
});

test('classifies empty startup output without exposing the path', () => {
  assert.equal(classifyStartup(''), 'empty-log');
});

test('acceptance failures expose only allowlisted check names and safe categories', async () => {
  const { classifyAcceptanceFailure, isKnownAcceptanceCheck } = await import('./kyc-browser-log-summary.mjs');
  const expected = Object.assign(new Error('clean_upload_accepted'), { name: 'AssertionError' });
  assert.equal(classifyAcceptanceFailure(expected), 'check_failed:clean_upload_accepted');
  assert.equal(isKnownAcceptanceCheck('clean_upload_accepted'), true);
  assert.equal(isKnownAcceptanceCheck('password=secret'), false);
  const unsafe = Object.assign(new Error('token=secret /private/path'), { name: 'AssertionError' });
  assert.equal(classifyAcceptanceFailure(unsafe), 'unclassified');
  assert.equal(classifyAcceptanceFailure(Object.assign(new Error('raw url'), { name: 'TimeoutError' })), 'browser_timeout');
  assert.equal(classifyAcceptanceFailure(Object.assign(new Error('secret'), { code: 'ECONNREFUSED' })), 'runtime_ECONNREFUSED');
  assert.equal(classifyAcceptanceFailure(new Error('Refusing a non-disposable KYC acceptance environment')), 'refused_environment');
});
