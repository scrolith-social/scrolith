import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import test from 'node:test';

const require = createRequire(import.meta.url);
const { generateFavicon } = require('./generate-favicon.cjs');
const onePixelPng = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+n2N8AAAAASUVORK5CYII=',
  'base64',
);

test('favicon generator converts a PNG into a valid ICO without touching repository assets', async (t) => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'scrolith-favicon-test-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const input = path.join(directory, 'source.png');
  const output = path.join(directory, 'favicon.ico');
  await writeFile(input, onePixelPng);

  assert.equal(await generateFavicon({ sourcePng: input, outputIco: output }), output);
  const ico = await readFile(output);
  assert.ok(ico.length > 22);
  assert.equal(ico.readUInt16LE(0), 0);
  assert.equal(ico.readUInt16LE(2), 1);
  assert.equal(ico.readUInt16LE(4), 1);
});

test('favicon generator rejects a missing source without creating an output', async (t) => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'scrolith-favicon-missing-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const output = path.join(directory, 'favicon.ico');

  await assert.rejects(generateFavicon({ sourcePng: path.join(directory, 'missing.png'), outputIco: output }), /favicon\.png not found/);
  await assert.rejects(readFile(output), { code: 'ENOENT' });
});
