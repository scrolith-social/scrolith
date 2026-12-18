import { deflateSync } from 'node:zlib';

export const EICAR_TEST_SIGNATURE = 'X5O!P%@AP[4\\PZX54(P^)7CC)7}$EICAR-STANDARD-ANTIVIRUS-TEST-FILE!$H+H*';

const pngSignature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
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

const pngChunk = (type, data) => {
  const typeBytes = Buffer.from(type, 'ascii');
  const checksumInput = Buffer.concat([typeBytes, data]);
  const chunk = Buffer.alloc(12 + data.length);
  chunk.writeUInt32BE(data.length, 0);
  typeBytes.copy(chunk, 4);
  data.copy(chunk, 8);
  chunk.writeUInt32BE(crc32(checksumInput), 8 + data.length);
  return chunk;
};

const makeSupportedEicarPng = (placement) => {
  const ihdr = Buffer.alloc(13);
  const pixelPayload = placement === 'pixels';
  ihdr.writeUInt32BE(pixelPayload ? 17 : 1, 0);
  ihdr.writeUInt32BE(1, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  const signature = Buffer.from(EICAR_TEST_SIGNATURE, 'latin1');
  const text = Buffer.concat([Buffer.from('Comment\0', 'latin1'), signature]);
  const scanline = pixelPayload
    ? Buffer.concat([Buffer.from([0]), signature]) // filter byte followed by 17 RGBA pixels
    : Buffer.from([0, 0x7c, 0xa0, 0xbc, 0xff]); // filter byte followed by one opaque pixel
  return Buffer.concat([
    pngSignature,
    pngChunk('IHDR', ihdr),
    ...(!pixelPayload ? [pngChunk('tEXt', text)] : []),
    pngChunk('IDAT', pixelPayload ? deflateSync(scanline, { level: 0 }) : deflateSync(scanline)),
    pngChunk('IEND', Buffer.alloc(0))
  ]);
};

export function makeEicarUploadPayload(kind) {
  const diagnostics = {
    jpeg: { bytes: Buffer.from([0xff, 0xd8, 0xff]), filename: 'synthetic-eicar.jpg', mimeType: 'image/jpeg' },
    pdf: { bytes: Buffer.from('%PDF-1.4\n', 'ascii'), filename: 'synthetic-eicar.pdf', mimeType: 'application/pdf' }
  };
  if (kind === 'png' || kind === 'png-pixels') {
    return {
      kind,
      filename: kind === 'png' ? 'synthetic-eicar.png' : 'synthetic-eicar-pixels.png',
      mimeType: 'image/png',
      buffer: makeSupportedEicarPng(kind === 'png-pixels' ? 'pixels' : 'metadata')
    };
  }
  const diagnostic = diagnostics[kind];
  if (!diagnostic) throw new TypeError('Unsupported synthetic EICAR payload kind');
  return {
    kind,
    ...diagnostic,
    buffer: Buffer.concat([diagnostic.bytes, Buffer.from(EICAR_TEST_SIGNATURE, 'latin1')])
  };
}
