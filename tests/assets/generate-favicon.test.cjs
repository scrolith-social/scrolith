const assert = require('node:assert/strict');
const path = require('node:path');
const { test } = require('node:test');
const pngToIco = require('png-to-ico').default;

test('the committed favicon PNG converts to a valid ICO directory without writing files', async () => {
  const source = path.join(__dirname, '..', '..', 'public', 'favicon.png');
  const ico = await pngToIco([source]);
  assert.ok(Buffer.isBuffer(ico));
  assert.equal(ico.readUInt16LE(0), 0);
  assert.equal(ico.readUInt16LE(2), 1);
  assert.ok(ico.readUInt16LE(4) > 0);
});
