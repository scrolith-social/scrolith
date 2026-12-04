import crypto from 'crypto';

export type UploadIdempotencyIdentity = {
  fileId: string;
  storageKey: string;
};

export const createUploadIdempotencyIdentity = (input: {
  userId: string;
  requestKey: string;
  contentSha256: string;
}) : UploadIdempotencyIdentity => {
  const requestKey = String(input.requestKey || '').trim().toLowerCase();
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(requestKey)) {
    throw Object.assign(new Error('A valid upload retry identifier is required.'), {
      status: 400,
      code: 'UPLOAD_REQUEST_ID_INVALID'
    });
  }
  if (!input.userId) {
    throw Object.assign(new Error('Authentication is required for retry-safe uploads.'), {
      status: 401,
      code: 'UPLOAD_AUTH_REQUIRED'
    });
  }
  if (!/^[0-9a-f]{64}$/i.test(input.contentSha256)) {
    throw Object.assign(new Error('Upload content could not be verified.'), {
      status: 400,
      code: 'UPLOAD_CONTENT_INVALID'
    });
  }

  const requestHash = crypto.createHash('sha256')
    .update(`${input.userId}\0${requestKey}`, 'utf8')
    .digest('hex');
  const contentHash = input.contentSha256.toLowerCase();
  return {
    // File IDs and storage paths contain hashes only, never user IDs or retry keys.
    fileId: `upload_${requestHash}`,
    storageKey: `media/idempotency/${requestHash}/${contentHash}`
  };
};

export const isSameIdempotentUpload = (record: any, input: {
  userId: string;
  mimeType: string;
  sizeBytes: number;
  identity: UploadIdempotencyIdentity;
  visibility: string;
}) => Boolean(
  record &&
  record.ownerId === input.userId &&
  record.storageKey === input.identity.storageKey &&
  String(record.mimeType || '').toLowerCase() === input.mimeType.toLowerCase() &&
  Number(record.size || 0) === input.sizeBytes &&
  String(record.visibility || '').toUpperCase() === input.visibility.toUpperCase()
);

export const createUploadIdempotencyConflict = () => Object.assign(
  new Error('This upload retry identifier was already used for different content.'),
  { status: 409, code: 'UPLOAD_IDEMPOTENCY_CONFLICT' }
);
