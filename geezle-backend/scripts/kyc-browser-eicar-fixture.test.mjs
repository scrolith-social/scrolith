import assert from 'node:assert/strict';
import { inflateSync } from 'node:zlib';
import { test } from 'node:test';
import { EICAR_TEST_SIGNATURE, KYC_ACCEPTANCE_TEST_MARKER, makeEicarUploadPayload, makeKycAcceptanceNdb } from './kyc-browser-eicar-fixture.mjs';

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

test('ClamAV acceptance signatures are fixed test-only extended signatures', () => {
  const lines = makeKycAcceptanceNdb().trimEnd().split('\n');
  assert.equal(lines.length, 2);
  assert.equal(lines[0], `Scrolith.Kyc.Acceptance.Eicar:0:*:${Buffer.from(EICAR_TEST_SIGNATURE, 'latin1').toString('hex').toUpperCase()}`);
  assert.equal(lines[1], `Scrolith.Kyc.Acceptance.DatabaseLoaded:0:*:${Buffer.from(KYC_ACCEPTANCE_TEST_MARKER, 'latin1').toString('hex').toUpperCase()}`);
  assert.ok(lines.every((line) => /^[A-Za-z0-9._-]+:0:\*:[A-F0-9]+$/.test(line)));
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

test('supported PDF EICAR fixture has a valid cross-reference and embedded test file', () => {
  const payload = makeEicarUploadPayload('pdf');
  assert.equal(payload.filename, 'synthetic-eicar.pdf');
  assert.equal(payload.mimeType, 'application/pdf');
  assert.ok(payload.buffer.subarray(0, 8).equals(Buffer.from('%PDF-1.4', 'ascii')));
  assert.ok(payload.buffer.subarray(-6).equals(Buffer.from('%%EOF\n', 'ascii')));
  const startXref = Number(payload.buffer.toString('ascii').match(/startxref\n(\d+)\n%%EOF/)[1]);
  assert.equal(payload.buffer.toString('ascii', startXref, startXref + 4), 'xref');
  const pdfText = payload.buffer.toString('latin1');
  const xrefRows = pdfText.slice(startXref).match(/^xref\n0 7\n([\s\S]*?)\ntrailer/)[1].split('\n');
  assert.equal(xrefRows.length, 7);
  for (let objectNumber = 1; objectNumber <= 6; objectNumber += 1) {
    const offset = Number(xrefRows[objectNumber].slice(0, 10));
    assert.equal(payload.buffer.toString('ascii', offset, offset + 7), `${objectNumber} 0 obj`);
  }
  assert.match(pdfText, /\/EmbeddedFiles << \/Names \[\(eicar\.com\) 5 0 R\] >>/);
  assert.match(pdfText, /5 0 obj\n<< \/Type \/Filespec \/F \(eicar\.com\) \/UF \(eicar\.com\) \/EF << \/F 6 0 R >> >>/);
  const embeddedHeader = /6 0 obj\n<< \/Type \/EmbeddedFile \/Subtype \/application#2Foctet-stream \/Params << \/Size (\d+) >> \/Length (\d+) >>\nstream\n/;
  const embeddedMatch = pdfText.match(embeddedHeader);
  assert.ok(embeddedMatch);
  assert.equal(Number(embeddedMatch[1]), 68);
  assert.equal(Number(embeddedMatch[2]), 68);
  const streamStart = embeddedMatch.index + embeddedMatch[0].length;
  const embeddedStream = payload.buffer.subarray(streamStart, streamStart + Number(embeddedMatch[2]));
  assert.deepEqual(embeddedStream, Buffer.from(EICAR_TEST_SIGNATURE, 'latin1'));
  assert.equal(pdfText.slice(streamStart + embeddedStream.length, streamStart + embeddedStream.length + 10), '\nendstream');
  const pageContent = pdfText.match(/4 0 obj\n<< \/Length (\d+) >>\nstream\n([\s\S]*?)endstream/)[2];
  assert.equal(pageContent.includes(EICAR_TEST_SIGNATURE), false, 'the detection target is the extracted attachment, not PDF text');
});

test('JPEG diagnostic probe retains its fixed name, MIME type, and raw signature', () => {
  const expected = ['synthetic-eicar.jpg', 'image/jpeg', Buffer.from([0xff, 0xd8, 0xff])];
  const [filename, mimeType, prefix] = expected;
  const payload = makeEicarUploadPayload('jpeg');
  assert.equal(payload.kind, 'jpeg');
  assert.equal(payload.filename, filename);
  assert.equal(payload.mimeType, mimeType);
  assert.deepEqual(payload.buffer.subarray(0, prefix.length), prefix);
  assert.deepEqual(payload.buffer.subarray(prefix.length), Buffer.from(EICAR_TEST_SIGNATURE, 'latin1'));
  assert.throws(() => makeEicarUploadPayload('unknown'), /Unsupported synthetic EICAR payload kind/);
});
