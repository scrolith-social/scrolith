import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { deflateSync, inflateSync } from 'node:zlib';
import test from 'node:test';

const require = createRequire(import.meta.url);
const { generateFavicon } = require('./generate-favicon.cjs');

function crc32(buffer) {
  let crc = 0xffffffff;
  for (const byte of buffer) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit += 1) crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const name = Buffer.from(type, 'ascii');
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const checksum = Buffer.alloc(4);
  checksum.writeUInt32BE(crc32(Buffer.concat([name, data])));
  return Buffer.concat([length, name, data, checksum]);
}

function makePng(width, height) {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = 6;
  const rows = [];
  for (let y = 0; y < height; y += 1) {
    const row = Buffer.alloc(1 + width * 4);
    row[0] = 0;
    for (let x = 1; x < row.length; x += 4) {
      row[x] = 40;
      row[x + 1] = 100;
      row[x + 2] = 220;
      row[x + 3] = 255;
    }
    rows.push(row);
  }
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    pngChunk('IHDR', header),
    pngChunk('IDAT', deflateSync(Buffer.concat(rows))),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

test('synthetic PNG fixture has valid chunk checksums and pixel rows', () => {
  const png = makePng(32, 32);
  assert.deepEqual([...png.subarray(0, 8)], [137, 80, 78, 71, 13, 10, 26, 10]);

  const imageData = [];
  let offset = 8;
  while (offset < png.length) {
    const size = png.readUInt32BE(offset);
    const type = png.subarray(offset + 4, offset + 8);
    const data = png.subarray(offset + 8, offset + 8 + size);
    const actualCrc = png.readUInt32BE(offset + 8 + size);
    assert.equal(actualCrc, crc32(Buffer.concat([type, data])), `invalid ${type.toString('ascii')} checksum`);
    if (type.toString('ascii') === 'IHDR') {
      assert.equal(data.readUInt32BE(0), 32);
      assert.equal(data.readUInt32BE(4), 32);
    }
    if (type.toString('ascii') === 'IDAT') imageData.push(data);
    offset += 12 + size;
  }

  const rows = inflateSync(Buffer.concat(imageData));
  assert.equal(rows.length, 32 * (1 + 32 * 4));
  for (let y = 0; y < 32; y += 1) assert.equal(rows[y * 129], 0, `row ${y} uses PNG filter 0`);
});

test('favicon generator converts a PNG into a valid ICO without touching repository assets', async (t) => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'scrolith-favicon-test-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const input = path.join(directory, 'source.png');
  const output = path.join(directory, 'favicon.ico');
  await writeFile(input, makePng(32, 32));

  assert.equal(await generateFavicon({ sourcePng: input, outputIco: output }), output);
  const ico = await readFile(output);
  assert.ok(ico.length > 22);
  assert.equal(ico.readUInt16LE(0), 0);
  assert.equal(ico.readUInt16LE(2), 1);
  assert.equal(ico.readUInt16LE(4), 1);
  assert.equal(ico[6], 32);
  assert.equal(ico[7], 32);
});

test('favicon generator rejects a missing source without creating an output', async (t) => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'scrolith-favicon-missing-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const output = path.join(directory, 'favicon.ico');

  await assert.rejects(generateFavicon({ sourcePng: path.join(directory, 'missing.png'), outputIco: output }), /favicon\.png not found/);
  await assert.rejects(readFile(output), { code: 'ENOENT' });
});
