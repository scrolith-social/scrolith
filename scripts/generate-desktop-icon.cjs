const fs = require('node:fs');
const path = require('node:path');
const pngToIcoModule = require('png-to-ico');
const pngToIco = pngToIcoModule.default ?? pngToIcoModule;

async function generateDesktopIcon(projectRoot = path.join(__dirname, '..')) {
  const sourcePng = path.join(projectRoot, 'public', 'icon-512.png');
  const outputDir = path.join(projectRoot, 'desktop-build-assets');
  const outputIco = path.join(outputDir, 'scrolith-win.ico');

  if (!fs.existsSync(sourcePng)) {
    throw new Error('The tracked 512px desktop icon source is missing.');
  }

  const png = fs.readFileSync(sourcePng);
  const pngSignature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  if (png.length < 24 || !png.subarray(0, 8).equals(pngSignature)) {
    throw new Error('The desktop icon source is not a valid PNG.');
  }

  const width = png.readUInt32BE(16);
  const height = png.readUInt32BE(20);
  if (width < 256 || height < 256 || width !== height) {
    throw new Error('The desktop icon source must be square and at least 256px.');
  }

  const ico = await pngToIco(sourcePng);
  if (ico.readUInt16LE(0) !== 0 || ico.readUInt16LE(2) !== 1) {
    throw new Error('The generated desktop icon has an invalid ICO header.');
  }

  const imageCount = ico.readUInt16LE(4);
  const has256pxImage = Array.from({ length: imageCount }, (_, index) => {
    const entryOffset = 6 + index * 16;
    return ico.readUInt8(entryOffset) === 0 && ico.readUInt8(entryOffset + 1) === 0;
  }).some(Boolean);
  if (imageCount < 1 || !has256pxImage) {
    throw new Error('The generated desktop icon does not contain a 256px image.');
  }

  fs.mkdirSync(outputDir, { recursive: true });
  const temporaryIco = `${outputIco}.tmp`;
  try {
    fs.writeFileSync(temporaryIco, ico, { flag: 'wx' });
    fs.renameSync(temporaryIco, outputIco);
  } catch (error) {
    try {
      fs.rmSync(temporaryIco, { force: true });
    } catch {
      // Preserve the original write/rename error.
    }
    throw error;
  }

  return outputIco;
}

if (require.main === module) {
  generateDesktopIcon()
    .then(() => console.log('Generated validated 256px Windows packaging icon.'))
    .catch((error) => {
      console.error(error.message);
      process.exitCode = 1;
    });
}

module.exports = { generateDesktopIcon };
