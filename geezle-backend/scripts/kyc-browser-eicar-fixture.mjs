export const EICAR_TEST_SIGNATURE = 'X5O!P%@AP[4\\PZX54(P^)7CC)7}$EICAR-STANDARD-ANTIVIRUS-TEST-FILE!$H+H*';

const PNG_SIGNATURE = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
const CRC_TABLE = new Uint32Array(256);
for (let n = 0; n < CRC_TABLE.length; n += 1) {
  let value = n;
  for (let bit = 0; bit < 8; bit += 1) value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
  CRC_TABLE[n] = value >>> 0;
}

const crc32 = (buffer) => {
  let crc = 0xffffffff;
  for (const byte of buffer) crc = CRC_TABLE[(crc ^ byte) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
};

const makeChunk = (type, data) => {
  const typeBytes = Buffer.from(type, 'ascii');
  const body = Buffer.concat([typeBytes, data]);
  const chunk = Buffer.alloc(12 + data.length);
  chunk.writeUInt32BE(data.length, 0);
  body.copy(chunk, 4);
  chunk.writeUInt32BE(crc32(body), 8 + data.length);
  return chunk;
};

export function embedEicarInPng(png) {
  if (!Buffer.isBuffer(png) || png.length < PNG_SIGNATURE.length + 12 || !png.subarray(0, 8).equals(PNG_SIGNATURE)) {
    throw new TypeError('Expected a PNG buffer');
  }

  let offset = PNG_SIGNATURE.length;
  let iendOffset = -1;
  while (offset + 12 <= png.length) {
    const length = png.readUInt32BE(offset);
    const end = offset + 12 + length;
    if (end > png.length) throw new TypeError('Malformed PNG chunk length');
    const type = png.toString('ascii', offset + 4, offset + 8);
    if (type === 'IEND') {
      if (length !== 0 || end !== png.length) throw new TypeError('Malformed PNG IEND chunk');
      iendOffset = offset;
      break;
    }
    offset = end;
  }
  if (iendOffset < 0) throw new TypeError('PNG is missing a terminal IEND chunk');

  // PNG tEXt uses a NUL-separated keyword and text. The test signature stays
  // inside a valid image chunk so both the UI and API exercise the real file.
  const text = Buffer.from(`Comment\0${EICAR_TEST_SIGNATURE}`, 'latin1');
  const chunk = makeChunk('tEXt', text);
  return Buffer.concat([png.subarray(0, iendOffset), chunk, png.subarray(iendOffset)]);
}

// The KYC service currently identifies supported upload types by their magic
// prefix and scans before image decoding. This deliberately malformed PNG-like
// synthetic payload lets the API's scanner path be exercised without retaining
// or decoding an infected sample. It is never presented as a clean image.
export function makeEicarPngMagicPayload() {
  return Buffer.concat([PNG_SIGNATURE, Buffer.from(EICAR_TEST_SIGNATURE, 'latin1')]);
}

export function makeEicarUploadPayload(kind) {
  const prefixes = {
    png: { bytes: PNG_SIGNATURE, filename: 'synthetic-eicar.png', mimeType: 'image/png' },
    jpeg: { bytes: Buffer.from([0xff, 0xd8, 0xff]), filename: 'synthetic-eicar.jpg', mimeType: 'image/jpeg' },
    pdf: { bytes: Buffer.from('%PDF-1.4\n', 'ascii'), filename: 'synthetic-eicar.pdf', mimeType: 'application/pdf' }
  };
  const prefix = prefixes[kind];
  if (!prefix) throw new TypeError('Unsupported synthetic EICAR payload kind');
  return {
    kind,
    ...prefix,
    buffer: Buffer.concat([prefix.bytes, Buffer.from(EICAR_TEST_SIGNATURE, 'latin1')])
  };
}
