import test from 'node:test';
import assert from 'node:assert/strict';
import { clearUploadRetryKey, getOrCreateUploadRetryKey, rotateUploadRetryKey } from '../../src/services/uploadRetryKey';

test('upload retries reuse a UUID v4 per scope until success clears it', () => {
  const scope = `synthetic-profile:${Date.now()}`;
  const first = getOrCreateUploadRetryKey(scope);
  assert.match(first, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i);
  assert.equal(getOrCreateUploadRetryKey(scope), first);
  const rotated = rotateUploadRetryKey(scope);
  assert.notEqual(rotated, first);
  assert.equal(getOrCreateUploadRetryKey(scope), rotated);
  clearUploadRetryKey(scope);
  assert.notEqual(getOrCreateUploadRetryKey(scope), rotated);
});

test('different authenticated upload scopes never share retry keys', () => {
  const first = getOrCreateUploadRetryKey(`synthetic-user-a:${Date.now()}`);
  const second = getOrCreateUploadRetryKey(`synthetic-user-b:${Date.now()}`);
  assert.notEqual(first, second);
});
