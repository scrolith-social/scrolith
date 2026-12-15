import test from 'node:test';
import assert from 'node:assert/strict';
import { canonicalize, decodeUtf8Strict, parseStrictJson, requestSha256, sha256Canonical } from '../src/canonical-json.mjs';

test('canonical JSON is stable across member ordering and hashes exact UTF-8 bytes', () => {
  const a = parseStrictJson('{"b":2,"a":"é"}');
  const b = parseStrictJson('{"a":"é","b":2}');
  assert.equal(canonicalize(a), '{"a":"é","b":2}');
  assert.equal(sha256Canonical(a), sha256Canonical(b));
});

test('duplicate object members and invalid UTF-8 are rejected', () => {
  assert.throws(() => parseStrictJson('{"a":1,"a":2}'), /Duplicate/);
  assert.throws(() => decodeUtf8Strict(Buffer.from([0xc3, 0x28])), /UTF-8/);
});

test('parser rejects oversized, over-deep, and trailing input', () => {
  assert.throws(() => parseStrictJson('{"x":1}', { maxBytes: 3 }), /size/);
  assert.throws(() => parseStrictJson('{"x":1} trailing'), /Malformed/);
  assert.throws(() => parseStrictJson('['.repeat(34) + '0' + ']'.repeat(34)), /Malformed/);
});

test('canonicalizer rejects unsupported values and non-finite numbers', () => {
  assert.throws(() => canonicalize(Number.NaN), /Non-finite/);
  assert.throws(() => canonicalize(new Date()), /Unsupported/);
  assert.throws(() => canonicalize('\ud800'), /Unicode/);
});

test('canonicalizer rejects lone surrogate code units in object keys', () => {
  assert.throws(() => canonicalize({ ['\ud800']: 'value' }), /Unicode/);
});

test('request hash excludes only the outer request hash', () => {
  const a = { requestId: 'x', nested: { requestSha256: 'kept' }, requestSha256: 'first' };
  const b = { requestId: 'x', nested: { requestSha256: 'kept' }, requestSha256: 'second' };
  assert.equal(requestSha256(a), requestSha256(b));
});
