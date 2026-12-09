import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { validateWindowsIcon } from './windows-validation-icon.mjs';

function png256(width = 256, height = 256) {
  const png = Buffer.alloc(33);
  Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]).copy(png, 0);
  png.writeUInt32BE(13, 8);
  png.write('IHDR', 12, 'ascii');
  png.writeUInt32BE(width, 16);
  png.writeUInt32BE(height, 20);
  return png;
}

function ico({ width = 256, height = 256, payload = png256(), offset = 22, count = 1 } = {}) {
  const header = Buffer.alloc(22);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(count, 4);
  header[6] = width === 256 ? 0 : width;
  header[7] = height === 256 ? 0 : height;
  header.writeUInt16LE(1, 10);
  header.writeUInt16LE(32, 12);
  header.writeUInt32LE(payload.length, 14);
  header.writeUInt32LE(offset, 18);
  return Buffer.concat([header, payload]);
}

test('Windows validation icon accepts a single 256px 32-bit ICO containing a PNG payload', () => {
  assert.deepEqual(validateWindowsIcon(ico()), {
    format: 'ico', width: 256, height: 256, bitDepth: 32, payloadBytes: 33,
  });
});

test('Windows validation icon rejects old-size, malformed, truncated, and multi-image ICO files', () => {
  for (const candidate of [
    Buffer.alloc(12),
    ico({ width: 128 }),
    ico({ height: 128 }),
    ico({ payload: png256(128, 128) }),
    ico({ offset: 21 }),
    ico({ count: 2 }),
  ]) assert.throws(() => validateWindowsIcon(candidate));
});

test('Windows validation icon generator is temporary-only and uses the tracked 512px brand asset', async () => {
  const source = await readFile(new URL('./make-windows-validation-icon.ps1', import.meta.url), 'utf8');
  assert.match(source, /RUNNER_TEMP/);
  assert.match(source, /public\\icon-512\.png/);
  assert.match(source, /CreateNew/);
  assert.match(source, /256, 256/);
  assert.match(source, /LongLength -gt \[long\]\(\[uint32\]::MaxValue\)/);
});
