import assert from 'node:assert/strict';
import { inflateSync } from 'node:zlib';
import { test } from 'node:test';
import { EICAR_TEST_SIGNATURE, makeEicarUploadPayload } from './kyc-browser-eicar-fixture.mjs';

const crc32Table = Uint32Array.from({ length: 256 }, (_, value) => {
  let crc = value;
  for (let bit = 0; bit < 8; bit += 1) crc = crc & 1 ? 0xedb88320 ^ (crc >>> 1) : crc >>> 1;
  return crc >>> 0;
});
const crc32 = (bytes) => {
  let crc = 0xffffffff;
  for (const byte of bytes) crc = crc32Table[(crc ^ byte) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
};

const parsePng = (buffer) => {
  assert.deepEqual(buffer.subarray(0, 8), Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
  const chunks = [];
  let offset = 8;
  while (offset < buffer.length) {
    const length = buffer.readUInt32BE(offset);
    const type = buffer.toString('ascii', offset + 4, offset + 8);
    const data = buffer.subarray(offset + 8, offset + 8 + length);
    const expectedCrc = buffer.readUInt32BE(offset + 8 + length);
    assert.equal(crc32(buffer.subarray(offset + 4, offset + 8 + length)), expectedCrc, `${type} CRC`);
    chunks.push({ type, data });
    offset += 12 + length;
    if (type === 'IEND') break;
  }
  assert.equal(offset, buffer.length, 'PNG ends after IEND');
  return chunks;
};

test('EICAR probe is the standard fixed synthetic signature', () => {
  assert.equal(EICAR_TEST_SIGNATURE, 'X5O!P%@AP[4\\PZX54(P^)7CC)7}$EICAR-STANDARD-ANTIVIRUS-TEST-FILE!$H+H*');
  assert.equal(Buffer.from(EICAR_TEST_SIGNATURE, 'latin1').length, 68);
});

test('supported PNG EICAR variants are structurally valid and preserve valid chunk CRCs', () => {
  const metadataPayload = makeEicarUploadPayload('png');
  assert.equal(metadataPayload.filename, 'synthetic-eicar.png');
  assert.equal(metadataPayload.mimeType, 'image/png');
  const metadataChunks = parsePng(metadataPayload.buffer);
  assert.deepEqual(metadataChunks.map(({ type }) => type), ['IHDR', 'tEXt', 'IDAT', 'IEND']);
  assert.equal(metadataChunks[0].data.readUInt32BE(0), 1);
  assert.equal(metadataChunks[0].data.readUInt32BE(4), 1);
  assert.equal(metadataChunks[0].data[8], 8);
  assert.equal(metadataChunks[0].data[9], 6);
  assert.equal(metadataChunks[1].data.toString('latin1'), `Comment\0${EICAR_TEST_SIGNATURE}`);
  assert.deepEqual(inflateSync(metadataChunks[2].data), Buffer.from([0, 0x7c, 0xa0, 0xbc, 0xff]));

  const pixelPayload = makeEicarUploadPayload('png-pixels');
  assert.equal(pixelPayload.filename, 'synthetic-eicar-pixels.png');
  assert.equal(pixelPayload.mimeType, 'image/png');
  const pixelChunks = parsePng(pixelPayload.buffer);
  assert.deepEqual(pixelChunks.map(({ type }) => type), ['IHDR', 'IDAT', 'IEND']);
  assert.equal(pixelChunks[0].data.readUInt32BE(0), 17);
  assert.equal(pixelChunks[0].data.readUInt32BE(4), 1);
  assert.deepEqual(inflateSync(pixelChunks[1].data), Buffer.concat([Buffer.from([0]), Buffer.from(EICAR_TEST_SIGNATURE, 'latin1')]));
  assert.ok(pixelChunks[1].data.includes(Buffer.from(EICAR_TEST_SIGNATURE, 'latin1')), 'stored DEFLATE block retains the signature bytes in IDAT');
});

test('JPEG and PDF probes retain fixed diagnostic names, MIME types, and raw signatures', () => {
  const expected = {
    jpeg: ['synthetic-eicar.jpg', 'image/jpeg', Buffer.from([0xff, 0xd8, 0xff])],
    pdf: ['synthetic-eicar.pdf', 'application/pdf', Buffer.from('%PDF-1.4\n', 'ascii')]
  };
  for (const [kind, [filename, mimeType, prefix]] of Object.entries(expected)) {
    const payload = makeEicarUploadPayload(kind);
    assert.equal(payload.kind, kind);
    assert.equal(payload.filename, filename);
    assert.equal(payload.mimeType, mimeType);
    assert.deepEqual(payload.buffer.subarray(0, prefix.length), prefix);
    assert.deepEqual(payload.buffer.subarray(prefix.length), Buffer.from(EICAR_TEST_SIGNATURE, 'latin1'));
  }
  assert.throws(() => makeEicarUploadPayload('unknown'), /Unsupported synthetic EICAR payload kind/);
});
