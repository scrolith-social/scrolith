import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { classifyStartup } from './kyc-browser-log-summary.mjs';

for (const [text, label] of [
  ['Error: Cannot find module fake-secret', 'missing-module'],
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
  assert.equal(r.stdout, 'startup_failure_category=unclassified\n');
  assert.equal(r.stderr, '');
});
