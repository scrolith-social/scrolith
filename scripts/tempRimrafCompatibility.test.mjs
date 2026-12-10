import assert from 'node:assert/strict';
import { closeSync, existsSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import test from 'node:test';

const require = createRequire(import.meta.url);
const temp = require('temp');

const withTimeout = (promise, label) => Promise.race([
  promise,
  new Promise((_, reject) => setTimeout(() => reject(new Error(`${label} timed out`)), 10_000)),
]);

test('temp async cleanup completes with rimraf 6 and removes tracked files and directories', async () => {
  temp.track();
  const directory = await temp.mkdir('scrolith-rimraf-compat-async');
  const file = await temp.open('scrolith-rimraf-compat-async');
  closeSync(file.fd);
  writeFileSync(file.path, 'synthetic');
  const nestedFile = path.join(directory, 'nested.txt');
  writeFileSync(nestedFile, 'synthetic');

  const result = await withTimeout(temp.cleanup(), 'temp.cleanup');
  assert.deepEqual(result, { files: 1, dirs: 1 });
  assert.equal(existsSync(file.path), false);
  assert.equal(existsSync(directory), false);
  assert.equal(existsSync(nestedFile), false);
});

test('temp sync cleanup completes with rimraf 6 and removes tracked files and directories', () => {
  temp.track();
  const directory = temp.mkdirSync('scrolith-rimraf-compat-sync');
  const file = temp.openSync('scrolith-rimraf-compat-sync');
  closeSync(file.fd);
  writeFileSync(file.path, 'synthetic');
  const nestedFile = path.join(directory, 'nested.txt');
  writeFileSync(nestedFile, 'synthetic');

  assert.deepEqual(temp.cleanupSync(), { files: 1, dirs: 1 });
  assert.equal(existsSync(file.path), false);
  assert.equal(existsSync(directory), false);
  assert.equal(existsSync(nestedFile), false);
});
