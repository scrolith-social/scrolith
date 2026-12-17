import assert from 'node:assert/strict';
import { deflateSync } from 'node:zlib';
import { test } from 'node:test';
import { EICAR_TEST_SIGNATURE, embedEicarInPng, makeEicarPngMagicPayload, makeEicarUploadPayload } from './kyc-browser-eicar-fixture.mjs';

const crc32 = (buffer) => {
  let crc = 0xffffffff;
  for (const byte of buffer) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit += 1) crc = crc & 1 ? 0xedb88320 ^ (crc >>> 1) : crc >>> 1;
  }
  return (crc ^ 0xffffffff) >>> 0;
};

const makeChunk = (type, data) => {
  const typeAndData = Buffer.concat([Buffer.from(type), data]);
  const chunk = Buffer.alloc(typeAndData.length + 8);
  chunk.writeUInt32BE(data.length, 0);
  typeAndData.copy(chunk, 4);
  chunk.writeUInt32BE(crc32(typeAndData), typeAndData.length + 4);
  return chunk;
};

const onePixelPng = Buffer.concat([
  Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
  makeChunk('IHDR', Buffer.from([0, 0, 0, 1, 0, 0, 0, 1, 8, 6, 0, 0, 0])),
  makeChunk('IDAT', deflateSync(Buffer.from([0, 124, 160, 188, 255]))),
  makeChunk('IEND', Buffer.alloc(0))
]);

test('EICAR fixture embeds the exact signature in a checksummed PNG text chunk before IEND', () => {
  const result = embedEicarInPng(onePixelPng);
  assert.deepEqual(result.subarray(0, 8), onePixelPng.subarray(0, 8));
  assert.ok(result.includes(Buffer.from(EICAR_TEST_SIGNATURE, 'latin1')));

  let offset = 8;
  let sawText = false;
  let sawIend = false;
  while (offset < result.length) {
    const length = result.readUInt32BE(offset);
    const type = result.toString('ascii', offset + 4, offset + 8);
    const data = result.subarray(offset + 8, offset + 8 + length);
    const expectedCrc = result.readUInt32BE(offset + 8 + length);
    assert.equal(crc32(result.subarray(offset + 4, offset + 8 + length)), expectedCrc, `${type} CRC`);
    if (type === 'tEXt') {
      sawText = true;
      assert.equal(data.subarray(0, 8).toString('latin1'), 'Comment\0');
      assert.equal(data.subarray(8).toString('latin1'), EICAR_TEST_SIGNATURE);
    }
    offset += length + 12;
    if (type === 'IEND') {
      sawIend = true;
      assert.equal(length, 0);
      assert.equal(offset, result.length);
    }
  }
  assert.equal(sawText, true);
  assert.equal(sawIend, true);
});

test('EICAR fixture rejects malformed or non-PNG input', () => {
  assert.throws(() => embedEicarInPng(Buffer.from('not a png')), /Expected a PNG buffer/);
  const truncated = Buffer.from(onePixelPng.subarray(0, -12));
  assert.throws(() => embedEicarInPng(truncated), /IEND/);
});

test('scanner-path EICAR payload has only the PNG magic prefix needed to reach pre-persistence scanning', () => {
  const payload = makeEicarPngMagicPayload();
  assert.deepEqual(payload.subarray(0, 8), Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
  assert.deepEqual(payload.subarray(8), Buffer.from(EICAR_TEST_SIGNATURE, 'latin1'));
  assert.equal(payload.length, 8 + Buffer.byteLength(EICAR_TEST_SIGNATURE, 'latin1'));
});

test('EICAR scan variants use only supported file magic and fixed synthetic filenames and MIME types', () => {
  const expected = {
    png: ['synthetic-eicar.png', 'image/png', Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])],
    jpeg: ['synthetic-eicar.jpg', 'image/jpeg', Buffer.from([0xff, 0xd8, 0xff])],
    pdf: ['synthetic-eicar.pdf', 'application/pdf', Buffer.from('%PDF-1.4\n', 'ascii')]
  };
  for (const [kind, [filename, mimeType, prefix]] of Object.entries(expected)) {
    const payload = makeEicarUploadPayload(kind);
    assert.equal(payload.filename, filename);
    assert.equal(payload.mimeType, mimeType);
    assert.deepEqual(payload.buffer.subarray(0, prefix.length), prefix);
    assert.deepEqual(payload.buffer.subarray(prefix.length), Buffer.from(EICAR_TEST_SIGNATURE, 'latin1'));
  }
  assert.throws(() => makeEicarUploadPayload('unknown'), /Unsupported synthetic EICAR payload kind/);
});
