import {
  createUploadIdempotencyConflict,
  createUploadIdempotencyIdentity,
  isSameIdempotentUpload
} from '../uploadIdempotency';

const requestKey = '123e4567-e89b-42d3-a456-426614174000';
const hashA = 'a'.repeat(64);
const hashB = 'b'.repeat(64);

describe('generic upload idempotency identity', () => {
  test('binds deterministic file and storage identities to the account, key, and content', () => {
    const first = createUploadIdempotencyIdentity({ userId: 'synthetic-user-a', requestKey, contentSha256: hashA });
    expect(createUploadIdempotencyIdentity({ userId: 'synthetic-user-a', requestKey, contentSha256: hashA })).toEqual(first);
    expect(createUploadIdempotencyIdentity({ userId: 'synthetic-user-b', requestKey, contentSha256: hashA })).not.toEqual(first);
    expect(createUploadIdempotencyIdentity({ userId: 'synthetic-user-a', requestKey, contentSha256: hashB }).fileId).toBe(first.fileId);
    expect(createUploadIdempotencyIdentity({ userId: 'synthetic-user-a', requestKey, contentSha256: hashB }).storageKey).not.toBe(first.storageKey);
    expect(first.fileId).not.toContain('synthetic-user-a');
    expect(first.fileId).not.toContain(requestKey);
  });

  test('rejects missing authentication, malformed keys, and malformed fingerprints', () => {
    expect(() => createUploadIdempotencyIdentity({ userId: '', requestKey, contentSha256: hashA }))
      .toThrow(expect.objectContaining({ status: 401, code: 'UPLOAD_AUTH_REQUIRED' }));
    expect(() => createUploadIdempotencyIdentity({ userId: 'synthetic-user', requestKey: 'bad', contentSha256: hashA }))
      .toThrow(expect.objectContaining({ status: 400, code: 'UPLOAD_REQUEST_ID_INVALID' }));
    expect(() => createUploadIdempotencyIdentity({ userId: 'synthetic-user', requestKey, contentSha256: 'invalid' }))
      .toThrow(expect.objectContaining({ status: 400, code: 'UPLOAD_CONTENT_INVALID' }));
  });

  test('accepts only the same owner, content path, MIME, size, and visibility on replay', () => {
    const identity = createUploadIdempotencyIdentity({ userId: 'synthetic-user', requestKey, contentSha256: hashA });
    const record = { ownerId: 'synthetic-user', storageKey: identity.storageKey, mimeType: 'image/png', size: 20, visibility: 'PUBLIC' };
    const expected = { userId: 'synthetic-user', identity, mimeType: 'image/png', sizeBytes: 20, visibility: 'PUBLIC' };
    expect(isSameIdempotentUpload(record, expected)).toBe(true);
    expect(isSameIdempotentUpload({ ...record, ownerId: 'other-user' }, expected)).toBe(false);
    expect(isSameIdempotentUpload({ ...record, mimeType: 'application/pdf' }, expected)).toBe(false);
    expect(isSameIdempotentUpload({ ...record, visibility: 'PRIVATE' }, expected)).toBe(false);
  });

  test('provides a conflict without revealing request keys or content hashes', () => {
    const error = createUploadIdempotencyConflict();
    expect(error).toMatchObject({ status: 409, code: 'UPLOAD_IDEMPOTENCY_CONFLICT' });
    expect(error.message).not.toContain(requestKey);
    expect(error.message).not.toContain(hashA);
  });
});
