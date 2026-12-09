import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const PNG_SIGNATURE = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

export function validateWindowsIcon(input) {
  const bytes = Buffer.from(input);
  if (bytes.length < 55) throw new Error('validation icon is truncated');
  if (bytes.readUInt16LE(0) !== 0 || bytes.readUInt16LE(2) !== 1 || bytes.readUInt16LE(4) !== 1) {
    throw new Error('validation icon must contain exactly one ICO image');
  }
  const entry = 6;
  if (bytes[entry] !== 0 || bytes[entry + 1] !== 0 || bytes[entry + 2] !== 0 || bytes[entry + 3] !== 0) {
    throw new Error('ICO entry must declare a 256 by 256 image');
  }
  if (bytes.readUInt16LE(entry + 4) !== 1 || bytes.readUInt16LE(entry + 6) !== 32) {
    throw new Error('ICO entry must use 32-bit color');
  }
  const payloadLength = bytes.readUInt32LE(entry + 8);
  const payloadOffset = bytes.readUInt32LE(entry + 12);
  if (payloadOffset !== 22 || payloadLength !== bytes.length - payloadOffset || payloadLength < 33) {
    throw new Error('ICO PNG payload bounds are invalid');
  }
  const png = bytes.subarray(payloadOffset);
  if (!png.subarray(0, 8).equals(PNG_SIGNATURE) || png.toString('ascii', 12, 16) !== 'IHDR') {
    throw new Error('ICO payload is not a PNG image');
  }
  if (png.readUInt32BE(16) !== 256 || png.readUInt32BE(20) !== 256) {
    throw new Error('ICO PNG payload must be exactly 256 by 256 pixels');
  }
  return { format: 'ico', width: 256, height: 256, bitDepth: 32, payloadBytes: payloadLength };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [, , command, iconPath] = process.argv;
  if (command !== 'validate' || !iconPath) {
    console.error('usage: windows-validation-icon.mjs validate <icon-path>');
    process.exitCode = 2;
  } else {
    try {
      const result = validateWindowsIcon(await readFile(iconPath));
      console.log(`windows_validation_icon=pass ${result.width}x${result.height} bit_depth=${result.bitDepth} payload_bytes=${result.payloadBytes}`);
    } catch (error) {
      console.error(`windows_validation_icon=fail ${error.message}`);
      process.exitCode = 1;
    }
  }
}
