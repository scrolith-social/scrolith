import { deflateSync } from 'node:zlib';

export const EICAR_TEST_SIGNATURE = 'X5O!P%@AP[4\\PZX54(P^)7CC)7}$EICAR-STANDARD-ANTIVIRUS-TEST-FILE!$H+H*';
export const KYC_ACCEPTANCE_TEST_MARKER = 'SCROLITH_KYC_CLAMAV_TEST_DATABASE_LOADED';

const ndbLine = (name, bytes) => `${name}:0:*:${Buffer.from(bytes, 'latin1').toString('hex').toUpperCase()}`;
export const makeKycAcceptanceNdb = () => [
  ndbLine('Scrolith.Kyc.Acceptance.Eicar', EICAR_TEST_SIGNATURE),
  ndbLine('Scrolith.Kyc.Acceptance.DatabaseLoaded', KYC_ACCEPTANCE_TEST_MARKER),
  ''
].join('\n');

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

const makeSupportedEicarPdf = () => {
  // ClamAV's PDF scanner extracts embedded objects; it does not scan PDF page
  // text as an arbitrary byte stream. Keep the page content clean and attach
  // the exact harmless EICAR test file as a PDF EmbeddedFile object.
  const pageStream = Buffer.from('q\n0 0 1 1 re\nf\nQ\n', 'ascii');
  const embeddedEicar = Buffer.from(EICAR_TEST_SIGNATURE, 'latin1');
  const objects = [
    Buffer.from('<< /Type /Catalog /Pages 2 0 R /Names << /EmbeddedFiles << /Names [(eicar.com) 5 0 R] >> >> >>', 'ascii'),
    Buffer.from('<< /Type /Pages /Kids [3 0 R] /Count 1 >>', 'ascii'),
    Buffer.from('<< /Type /Page /Parent 2 0 R /MediaBox [0 0 1 1] /Resources << >> /Contents 4 0 R >>', 'ascii'),
    Buffer.concat([
      Buffer.from(`<< /Length ${pageStream.length} >>\nstream\n`, 'ascii'),
      pageStream,
      Buffer.from('endstream', 'ascii')
    ]),
    Buffer.from('<< /Type /Filespec /F (eicar.com) /UF (eicar.com) /EF << /F 6 0 R >> >>', 'ascii'),
    Buffer.concat([
      Buffer.from(`<< /Type /EmbeddedFile /Subtype /application#2Foctet-stream /Params << /Size ${embeddedEicar.length} >> /Length ${embeddedEicar.length} >>\nstream\n`, 'ascii'),
      embeddedEicar,
      Buffer.from('\nendstream', 'ascii')
    ])
  ];
  let output = Buffer.from('%PDF-1.4\n', 'ascii');
  const offsets = [0];
  for (let index = 0; index < objects.length; index += 1) {
    offsets.push(output.length);
    output = Buffer.concat([output, Buffer.from(`${index + 1} 0 obj\n`, 'ascii'), objects[index], Buffer.from('\nendobj\n', 'ascii')]);
  }
  const xrefOffset = output.length;
  const xrefRows = ['0000000000 65535 f ', ...offsets.slice(1).map((offset) => `${String(offset).padStart(10, '0')} 00000 n `)];
  output = Buffer.concat([
    output,
    Buffer.from(`xref\n0 ${offsets.length}\n${xrefRows.join('\n')}\ntrailer\n<< /Size ${offsets.length} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`, 'ascii')
  ]);
  return output;
};

export function makeEicarUploadPayload(kind) {
  const diagnostics = {
    jpeg: { bytes: Buffer.from([0xff, 0xd8, 0xff]), filename: 'synthetic-eicar.jpg', mimeType: 'image/jpeg' }
  };
  if (kind === 'png' || kind === 'png-pixels') {
    return {
      kind,
      filename: kind === 'png' ? 'synthetic-eicar.png' : 'synthetic-eicar-pixels.png',
      mimeType: 'image/png',
      buffer: makeSupportedEicarPng(kind === 'png-pixels' ? 'pixels' : 'metadata')
    };
  }
  if (kind === 'pdf') {
    return {
      kind,
      filename: 'synthetic-eicar.pdf',
      mimeType: 'application/pdf',
      buffer: makeSupportedEicarPdf()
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
