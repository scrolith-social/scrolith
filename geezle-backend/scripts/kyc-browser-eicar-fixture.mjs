export const EICAR_TEST_SIGNATURE = 'X5O!P%@AP[4\\PZX54(P^)7CC)7}$EICAR-STANDARD-ANTIVIRUS-TEST-FILE!$H+H*';

export function makeEicarUploadPayload(kind) {
  const prefixes = {
    png: { bytes: Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), filename: 'synthetic-eicar.png', mimeType: 'image/png' },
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
