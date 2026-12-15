import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { deflateRawSync } from 'node:zlib';
import { extractGitHubArtifactZip, sha256Buffer } from '../src/github-artifact-zip.mjs';

function crc32(buffer) {
  let crc = 0xffffffff;
  for (const byte of buffer) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function makeZip(entries, { compress = false } = {}) {
  const locals = [];
  const centrals = [];
  let offset = 0;
  for (const entry of entries) {
    const name = Buffer.from(entry.name, 'utf8');
    const input = Buffer.from(entry.data ?? '');
    const method = compress && input.length ? 8 : 0;
    const compressed = method === 8 ? deflateRawSync(input) : input;
    const crc = crc32(input);
    const local = Buffer.alloc(30 + name.length);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6);
    local.writeUInt16LE(method, 8);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(compressed.length, 18);
    local.writeUInt32LE(input.length, 22);
    local.writeUInt16LE(name.length, 26);
    name.copy(local, 30);
    locals.push(local, compressed);

    const central = Buffer.alloc(46 + name.length);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE((3 << 8) | 20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0x0800, 8);
    central.writeUInt16LE(method, 10);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(compressed.length, 20);
    central.writeUInt32LE(input.length, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt32LE(((entry.mode ?? (entry.name.endsWith('/') ? 0o040755 : 0o100644)) * 0x10000) >>> 0, 38);
    central.writeUInt32LE(offset, 42);
    name.copy(central, 46);
    centrals.push(central);
    offset += local.length + compressed.length;
  }
  const centralBytes = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(centralBytes.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, centralBytes, end]);
}

test('extracts verified files from a compressed GitHub artifact ZIP and ignores directory records', () => {
  const zip = makeZip([
    { name: 'evidence/', data: '' },
    { name: 'evidence/scan.json', data: '{"findings":0}' },
  ], { compress: true });
  const result = extractGitHubArtifactZip(zip);
  assert.equal(result.size, 1);
  assert.equal(result.get('evidence/scan.json').toString(), '{"findings":0}');
  assert.equal(sha256Buffer(Buffer.from('hello')), createHash('sha256').update('hello').digest('hex'));
});

test('rejects unsafe paths, duplicate paths, and symlink entries', () => {
  assert.throws(() => extractGitHubArtifactZip(makeZip([{ name: '../escape', data: 'x' }])), /unsafe path/);
  assert.throws(() => extractGitHubArtifactZip(makeZip([{ name: 'same', data: 'a' }, { name: 'same', data: 'b' }])), /duplicate/);
  assert.throws(() => extractGitHubArtifactZip(makeZip([{ name: 'link', data: 'target', mode: 0o120777 }])), /symlinks/);
});

test('rejects corrupt entry contents and mismatched local metadata', () => {
  const crc = makeZip([{ name: 'a', data: 'abc' }]);
  crc[30 + 3] ^= 1;
  assert.throws(() => extractGitHubArtifactZip(crc), /integrity/);
  const local = makeZip([{ name: 'a', data: 'abc' }]);
  local[30] = 'b'.charCodeAt(0);
  assert.throws(() => extractGitHubArtifactZip(local), /local and central/);
});

test('rejects encryption, unsupported compression, and malformed EOCD', () => {
  const encrypted = makeZip([{ name: 'a', data: 'x' }]);
  encrypted.writeUInt16LE(1, 6);
  encrypted.writeUInt16LE(1, 40);
  assert.throws(() => extractGitHubArtifactZip(encrypted), /unsupported entry/);
  const method = makeZip([{ name: 'a', data: 'x' }]);
  method.writeUInt16LE(99, 8);
  method.writeUInt16LE(99, 42);
  assert.throws(() => extractGitHubArtifactZip(method), /unsupported entry/);
  assert.throws(() => extractGitHubArtifactZip(Buffer.from('not a zip')), /size is invalid/);
});
