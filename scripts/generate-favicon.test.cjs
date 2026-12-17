const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { generateFavicon } = require('./generate-favicon.cjs');

const trackedFavicon = path.resolve(__dirname, '../public/favicon.png');

test('favicon generator creates a valid ICO from the PNG source', async () => {
  const projectRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'scrolith-favicon-test-'));
  const publicDir = path.join(projectRoot, 'public');

  try {
    await fs.mkdir(publicDir, { recursive: true });
    await fs.copyFile(trackedFavicon, path.join(publicDir, 'favicon.png'));

    const outputPath = await generateFavicon(projectRoot);
    const ico = await fs.readFile(outputPath);

    assert.equal(ico.readUInt16LE(0), 0, 'ICO reserved field');
    assert.equal(ico.readUInt16LE(2), 1, 'ICO image type');
    assert.equal(ico.readUInt16LE(4), 1, 'one icon image');
    assert.equal(ico.readUInt8(6), 128, 'source width is preserved');
    assert.equal(ico.readUInt8(7), 128, 'source height is preserved');
    assert.equal(ico.readUInt32LE(18), 22, 'image data follows the directory entry');
    assert.equal(ico.readUInt32LE(22), 40, 'image data has a BITMAPINFOHEADER');
    assert.equal(ico.readInt32LE(26), 128, 'bitmap width is preserved');
    assert.equal(ico.readInt32LE(30), 256, 'ICO bitmap height includes color and mask planes');
  } finally {
    await fs.rm(projectRoot, { recursive: true, force: true });
  }
});
