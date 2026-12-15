import { inflateRawSync } from 'node:zlib';
import { createHash } from 'node:crypto';

const EOCD = 0x06054b50;
const CENTRAL = 0x02014b50;
const LOCAL = 0x04034b50;
const MAX_ENTRIES = 128;
const MAX_ENTRY_BYTES = 300 * 1024 * 1024;
const MAX_TOTAL_BYTES = 700 * 1024 * 1024;

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let index = 0; index < table.length; index++) {
    let value = index;
    for (let bit = 0; bit < 8; bit++) value = (value >>> 1) ^ ((value & 1) ? 0xedb88320 : 0);
    table[index] = value >>> 0;
  }
  return table;
})();

function crc32(buffer) {
  let crc = 0xffffffff;
  for (const byte of buffer) crc = CRC_TABLE[(crc ^ byte) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

function fail(message) { throw new Error(message); }

function safePath(bytes, flags) {
  let name;
  try {
    name = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch { fail('Artifact archive has an invalid path encoding'); }
  if (!(flags & 0x0800) && /[^\x20-\x7e]/.test(name)) fail('Artifact archive path encoding is ambiguous');
  const isDirectory = name.endsWith('/');
  const normalized = isDirectory ? name.slice(0, -1) : name;
  if (!normalized || normalized.includes('\\') || normalized.startsWith('/') || /^[A-Za-z]:/.test(normalized) ||
      normalized.split('/').some(part => part === '..' || part === '.' || part === '') || /[\u0000-\u001f\u007f]/.test(name)) {
    fail('Artifact archive contains an unsafe path');
  }
  return { name: normalized, isDirectory };
}

/** Parse a bounded ZIP in memory without extracting paths onto the filesystem. */
export function extractGitHubArtifactZip(archive, { maxArchiveBytes = 512 * 1024 * 1024 } = {}) {
  if (!Buffer.isBuffer(archive) || archive.length < 22 || archive.length > maxArchiveBytes) fail('Artifact archive size is invalid');
  const floor = Math.max(0, archive.length - 65_557);
  let eocd = -1;
  for (let cursor = archive.length - 22; cursor >= floor; cursor--) {
    if (archive.readUInt32LE(cursor) === EOCD) { eocd = cursor; break; }
  }
  if (eocd < 0) fail('Artifact archive directory is missing');
  const disk = archive.readUInt16LE(eocd + 4);
  const directoryDisk = archive.readUInt16LE(eocd + 6);
  const diskEntries = archive.readUInt16LE(eocd + 8);
  const entryCount = archive.readUInt16LE(eocd + 10);
  const directorySize = archive.readUInt32LE(eocd + 12);
  const directoryOffset = archive.readUInt32LE(eocd + 16);
  const commentLength = archive.readUInt16LE(eocd + 20);
  if (disk !== 0 || directoryDisk !== 0 || diskEntries !== entryCount || entryCount > MAX_ENTRIES ||
      entryCount === 0xffff || directorySize === 0xffffffff || directoryOffset === 0xffffffff ||
      eocd + 22 + commentLength !== archive.length || directoryOffset + directorySize !== eocd) {
    fail('Artifact archive format is unsupported or inconsistent');
  }

  const parsed = new Map();
  const names = new Set();
  const localOffsets = new Set();
  let offset = directoryOffset;
  let total = 0;
  for (let index = 0; index < entryCount; index++) {
    if (offset + 46 > eocd || archive.readUInt32LE(offset) !== CENTRAL) fail('Artifact archive directory entry is malformed');
    const flags = archive.readUInt16LE(offset + 8);
    const method = archive.readUInt16LE(offset + 10);
    const expectedCrc = archive.readUInt32LE(offset + 16);
    const compressedSize = archive.readUInt32LE(offset + 20);
    const uncompressedSize = archive.readUInt32LE(offset + 24);
    const nameLength = archive.readUInt16LE(offset + 28);
    const extraLength = archive.readUInt16LE(offset + 30);
    const entryCommentLength = archive.readUInt16LE(offset + 32);
    const externalAttributes = archive.readUInt32LE(offset + 38);
    const localOffset = archive.readUInt32LE(offset + 42);
    const end = offset + 46 + nameLength + extraLength + entryCommentLength;
    if (end > eocd || (flags & 1) !== 0 || ![0, 8].includes(method) ||
        compressedSize === 0xffffffff || uncompressedSize === 0xffffffff || localOffset === 0xffffffff ||
        uncompressedSize > MAX_ENTRY_BYTES) fail('Artifact archive contains an unsupported entry');
    const path = safePath(archive.subarray(offset + 46, offset + 46 + nameLength), flags);
    const name = path.name;
    const mode = externalAttributes >>> 16;
    const modeType = mode & 0o170000;
    if (modeType === 0o120000) fail('Artifact archive symlinks are rejected');
    if (modeType !== 0 && modeType !== 0o100000 && modeType !== 0o040000) fail('Artifact archive special files are rejected');
    const isDirectory = path.isDirectory || modeType === 0o040000;
    if ((path.isDirectory && modeType === 0o100000) || (!path.isDirectory && modeType === 0o040000) ||
        names.has(name) || localOffsets.has(localOffset)) {
      fail('Artifact archive contains a duplicate or ambiguous path');
    }
    if (isDirectory && (uncompressedSize !== 0 || compressedSize !== 0)) fail('Artifact archive directory contains data');
    names.add(name);
    localOffsets.add(localOffset);
    if (localOffset + 30 > directoryOffset || archive.readUInt32LE(localOffset) !== LOCAL) fail('Artifact archive local entry is malformed');
    const localFlags = archive.readUInt16LE(localOffset + 6);
    const localMethod = archive.readUInt16LE(localOffset + 8);
    const localNameLength = archive.readUInt16LE(localOffset + 26);
    const localExtraLength = archive.readUInt16LE(localOffset + 28);
    const localPath = safePath(archive.subarray(localOffset + 30, localOffset + 30 + localNameLength), localFlags);
    const localName = localPath.name;
    const dataOffset = localOffset + 30 + localNameLength + localExtraLength;
    const dataEnd = dataOffset + compressedSize;
    if (localName !== name || localPath.isDirectory !== path.isDirectory || localFlags !== flags || localMethod !== method ||
        dataOffset > directoryOffset || dataEnd > directoryOffset) fail('Artifact archive local and central entries differ');

    const compressed = archive.subarray(dataOffset, dataEnd);
    let contents;
    try {
      contents = method === 0 ? Buffer.from(compressed) : inflateRawSync(compressed, { maxOutputLength: MAX_ENTRY_BYTES });
    } catch { fail('Artifact archive entry could not be safely decompressed'); }
    if (contents.length !== uncompressedSize || crc32(contents) !== expectedCrc) fail('Artifact archive entry integrity check failed');
    total += contents.length;
    if (total > MAX_TOTAL_BYTES) fail('Artifact archive uncompressed size exceeds policy');
    if (!isDirectory) parsed.set(name, contents);
    offset = end;
  }
  if (offset !== directoryOffset + directorySize) fail('Artifact archive directory length is inconsistent');
  return parsed;
}

export function sha256Buffer(buffer) {
  return createHash('sha256').update(buffer).digest('hex');
}
