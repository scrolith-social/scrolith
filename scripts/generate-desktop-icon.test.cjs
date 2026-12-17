const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { generateDesktopIcon } = require('./generate-desktop-icon.cjs');

const projectRoot = path.resolve(__dirname, '..');
const sourcePng = path.join(projectRoot, 'public', 'icon-512.png');
const webFavicon = path.join(projectRoot, 'public', 'favicon.ico');

test('desktop icon generation yields a multi-size ICO with a 256px entry and preserves the web favicon', async () => {
  const fixtureRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'scrolith-desktop-icon-'));
  const fixturePublic = path.join(fixtureRoot, 'public');

  try {
    await fs.mkdir(fixturePublic, { recursive: true });
    await fs.copyFile(sourcePng, path.join(fixturePublic, 'icon-512.png'));
    await fs.copyFile(webFavicon, path.join(fixturePublic, 'favicon.ico'));
    const originalFavicon = await fs.readFile(path.join(fixturePublic, 'favicon.ico'));

    const outputPath = await generateDesktopIcon(fixtureRoot);
    const ico = await fs.readFile(outputPath);
    const count = ico.readUInt16LE(4);
    const dimensions = Array.from({ length: count }, (_, index) => {
      const offset = 6 + index * 16;
      return [ico.readUInt8(offset) || 256, ico.readUInt8(offset + 1) || 256];
    });

    assert.deepEqual(dimensions, [[48, 48], [32, 32], [16, 16], [256, 256]]);
    assert.equal(ico.readUInt16LE(0), 0);
    assert.equal(ico.readUInt16LE(2), 1);
    assert.ok(ico.length > 0);
    assert.deepEqual(await fs.readFile(path.join(fixturePublic, 'favicon.ico')), originalFavicon);
  } finally {
    await fs.rm(fixtureRoot, { recursive: true, force: true });
  }
});

test('desktop icon generation rejects a small source before writing an output', async () => {
  const fixtureRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'scrolith-desktop-icon-invalid-'));
  const fixturePublic = path.join(fixtureRoot, 'public');

  try {
    await fs.mkdir(fixturePublic, { recursive: true });
    await fs.copyFile(path.join(projectRoot, 'public', 'favicon.png'), path.join(fixturePublic, 'icon-512.png'));
    await assert.rejects(generateDesktopIcon(fixtureRoot), /square and at least 256px/);
    await assert.rejects(fs.access(path.join(fixtureRoot, 'desktop-build-assets', 'scrolith-win.ico')));
  } finally {
    await fs.rm(fixtureRoot, { recursive: true, force: true });
  }
});
