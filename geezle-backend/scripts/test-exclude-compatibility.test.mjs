import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import test from 'node:test';

const require = createRequire(import.meta.url);
const TestExclude = require('test-exclude');
const exclude = new TestExclude({ cwd: process.cwd() });

test('coverage file-selection library includes production TypeScript source', () => {
  assert.equal(exclude.shouldInstrument('src/server.ts'), true);
});

test('coverage file-selection library excludes tests and installed dependencies', () => {
  assert.equal(exclude.shouldInstrument('src/__tests__/sample.test.ts'), false);
  assert.equal(exclude.shouldInstrument('node_modules/test-exclude/index.js'), false);
});
