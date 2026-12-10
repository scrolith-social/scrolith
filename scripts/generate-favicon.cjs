const fs = require('fs');
const path = require('path');

async function generateFavicon({ projectRoot = path.join(__dirname, '..'), sourcePng, outputIco } = {}) {
  const outDir = path.join(projectRoot, 'public');
  const input = sourcePng || path.join(outDir, 'favicon.png');
  const output = outputIco || path.join(outDir, 'favicon.ico');

  if (!fs.existsSync(input)) {
    throw new Error('public/favicon.png not found. Generate the PNG favicon from public/logo.png first.');
  }

  const { default: pngToIco } = await import('png-to-ico');
  const icoBuffer = await pngToIco([input]);
  fs.writeFileSync(output, icoBuffer);
  return output;
}

if (require.main === module) {
  generateFavicon()
    .then((output) => console.log('Generated', output))
    .catch((error) => {
      console.error(error);
      process.exitCode = 1;
    });
}

module.exports = { generateFavicon };
