import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const manifest = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
const lock = JSON.parse(readFileSync(new URL('../package-lock.json', import.meta.url), 'utf8'));
const workflow = readFileSync(new URL('../.github/workflows/ci.yml', import.meta.url), 'utf8');

const compareVersions = (left, right) => {
  const a = left.split('.').map(Number);
  const b = right.split('.').map(Number);
  for (let index = 0; index < Math.max(a.length, b.length); index += 1) {
    const difference = (a[index] || 0) - (b[index] || 0);
    if (difference !== 0) return difference;
  }
  return 0;
};

const packageEntries = (name) => Object.entries(lock.packages)
  .filter(([key]) => key === `node_modules/${name}` || key.endsWith(`/node_modules/${name}`));

const assertEveryCopyAtLeast = (name, minimum) => {
  const entries = packageEntries(name);
  assert.ok(entries.length > 0, `package-lock.json must contain ${name}`);
  for (const [key, entry] of entries) {
    assert.ok(compareVersions(entry.version, minimum) >= 0, `${key} must be >= ${minimum}; found ${entry.version}`);
    assert.ok(entry.integrity?.startsWith('sha512-'), `${key} must retain its SHA-512 integrity`);
    assert.match(entry.resolved, /^https:\/\/registry\.npmjs\.org\//, `${key} must resolve from the canonical npm registry`);
  }
};

test('Socket.IO direct dependencies stay on the reviewed compatible patch line', () => {
  assert.equal(manifest.dependencies['socket.io'], '^4.8.4');
  assert.equal(manifest.dependencies['socket.io-client'], '^4.8.4');
  assert.equal(lock.packages['node_modules/socket.io'].version, '4.8.4');
  assert.equal(lock.packages['node_modules/socket.io-client'].version, '4.8.4');
});

test('every locked realtime transport copy meets the reviewed security floor', () => {
  assert.equal(manifest.overrides['engine.io-client'], '^6.6.8');
  assert.equal(manifest.overrides['socket.io-adapter'], '^2.5.9');
  assert.equal(manifest.overrides.ws, '^8.23.1');

  assertEveryCopyAtLeast('engine.io-client', '6.6.8');
  assertEveryCopyAtLeast('socket.io-adapter', '2.5.9');
  assertEveryCopyAtLeast('ws', '8.23.0');
});

test('Socket.IO transport dependency edges remain present in the lockfile', () => {
  assert.ok(lock.packages['node_modules/socket.io'].dependencies['socket.io-adapter']);
  assert.ok(lock.packages['node_modules/socket.io'].dependencies['engine.io']);
  assert.ok(lock.packages['node_modules/socket.io-client'].dependencies['engine.io-client']);
  assert.ok(lock.packages['node_modules/engine.io-client'].dependencies.ws);
  assert.ok(lock.packages['node_modules/socket.io-adapter'].dependencies.ws);
});

test('CI retains a full-tree audit report and keeps the production audit gate intact', () => {
  assert.match(workflow, /npm audit --omit=dev --audit-level=high --registry=https:\/\/registry\.npmjs\.org/);
  assert.match(workflow, /npm audit --json --registry=https:\/\/registry\.npmjs\.org > "\$RUNNER_TEMP\/frontend-audit-full\.json"/);
  assert.match(workflow, /echo "full_tree_audit_exit=\$audit_status"/);
  assert.match(workflow, /full_tree_audit_counts=/);
  assert.match(workflow, /finding=\$\{item\.name\}\|\$\{item\.severity\}/);
  assert.match(workflow, /if: always\(\)[\s\S]*?name: frontend-full-audit-\$\{\{ github\.sha \}\}[\s\S]*?retention-days: 14/);
  assert.match(workflow, /if-no-files-found: error/);
  assert.match(workflow, /exit "\$audit_status"/);
  assert.doesNotMatch(workflow, /npm audit fix|--force/);
  assert.match(workflow, /permissions:\r?\n  contents: read/);
  assert.doesNotMatch(workflow, /id-token:\s*write/);
});
