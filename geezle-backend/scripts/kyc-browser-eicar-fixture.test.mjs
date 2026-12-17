import assert from 'node:assert/strict';
import { test } from 'node:test';
import { EICAR_TEST_SIGNATURE, makeEicarUploadPayload } from './kyc-browser-eicar-fixture.mjs';

test('EICAR probe is the standard fixed synthetic signature', () => {
  assert.equal(EICAR_TEST_SIGNATURE, 'X5O!P%@AP[4\\PZX54(P^)7CC)7}$EICAR-STANDARD-ANTIVIRUS-TEST-FILE!$H+H*');
  assert.equal(Buffer.from(EICAR_TEST_SIGNATURE, 'latin1').length, 68);
});

test('scanner diagnostic variants use supported file magic and fixed names and MIME types', () => {
  const expected = {
    png: ['synthetic-eicar.png', 'image/png', Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])],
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
