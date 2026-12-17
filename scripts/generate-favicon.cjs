const fs = require('fs');
const path = require('path');
const pngToIcoModule = require('png-to-ico');
const pngToIco = pngToIcoModule.default ?? pngToIcoModule;

async function generateFavicon(projectRoot = path.join(__dirname, '..')) {
  const outDir = path.join(projectRoot, 'public');
  const sourcePng = path.join(outDir, 'favicon.png');
  const outIco = path.join(outDir, 'favicon.ico');

  if (!fs.existsSync(sourcePng)) {
    throw new Error('public/favicon.png not found. Generate the PNG favicon from public/logo.png first.');
  }

  const icoBuffer = await pngToIco([sourcePng]);
  fs.writeFileSync(outIco, icoBuffer);
  return outIco;
}

if (require.main === module) {
  generateFavicon()
    .then((outIco) => console.log('Generated', outIco))
    .catch((err) => {
      console.error(err);
      process.exitCode = 1;
    });
}

module.exports = { generateFavicon };
